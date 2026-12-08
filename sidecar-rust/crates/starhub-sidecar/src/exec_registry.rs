//! 请求级取消登记(全域共享):`exec_id → Cancellation`。
//!
//! 「停止生成」是一条**一等帧**(见 docs/踩坑记录.md §79):桥把宿主生成的
//! `execId` 随请求下发(`_starhubExecId`),sidecar 的读帧线程在**派发前**就把
//! 取消令牌登记好——这样「排队中还没开始执行」的调用同样能被停掉,而不是等
//! 到真正跑起来才发现没人管。
//!
//! 这份登记必须由**所有域共享同一份**:SSH/SFTP 域自己 select 令牌中断在途
//! 命令;DB/Redis/ES/Docker 域把它交给 Go sidecar 客户端,让 await 也能被
//! 令牌打断;Android 域把它交给 adb 执行器(取消时杀掉子进程)。各域各持一份
//! 的话,停止信号只对「登记它的那个域」有效——ES 就是这样在 v0.153.x 之前
//! 一直停不下来的。

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use serde_json::Value;
use starhub_domain_ssh::cancellation::Cancellation;

/// 全域共享的取消登记表。
#[derive(Default)]
pub struct ExecRegistry {
    /// std 锁:登记/取出都是瞬时操作,持锁期间不 await。
    requests: Mutex<HashMap<String, Cancellation>>,
}

/// 一次请求的登记句柄:随工作线程结束自动回收(不泄漏 map 条目)。
pub struct PendingExec {
    registry: Arc<ExecRegistry>,
    id: String,
}

impl Drop for PendingExec {
    fn drop(&mut self) {
        self.registry.requests.lock().unwrap().remove(&self.id);
    }
}

impl ExecRegistry {
    /// 新建空登记表(生产装配里 SSH / DB / Android 三个域共用同一个实例)。
    pub fn new() -> Arc<Self> {
        Arc::new(Self::default())
    }

    /// 派发前登记一次请求;同 id 重复登记覆盖旧令牌(旧调用已随句柄回收)。
    pub fn prepare(self: &Arc<Self>, id: &str) -> PendingExec {
        self.requests
            .lock()
            .unwrap()
            .insert(id.to_string(), Cancellation::default());
        PendingExec {
            registry: Arc::clone(self),
            id: id.to_string(),
        }
    }

    /// 取这次请求的取消令牌;没有 `_starhubExecId`(旧宿主 / UI 面调用)时返回
    /// 一个永不被取消的默认令牌——未接入取消的调用照常执行。
    pub fn token(&self, args: &Value) -> Cancellation {
        args.get("_starhubExecId")
            .and_then(Value::as_str)
            .and_then(|id| self.requests.lock().unwrap().get(id).cloned())
            .unwrap_or_default()
    }

    /// 取消一次请求;未知 id(已结束 / 从未登记)按未中断返回 false。
    pub fn cancel(&self, id: &str) -> bool {
        match self.requests.lock().unwrap().get(id) {
            Some(cancellation) => {
                cancellation.cancel();
                true
            }
            None => false,
        }
    }

    /// 当前登记数(测试断言句柄回收用)。
    #[cfg(test)]
    pub fn len(&self) -> usize {
        self.requests.lock().unwrap().len()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn prepare_registers_a_token_by_the_host_exec_id() {
        let registry = ExecRegistry::new();
        let _pending = registry.prepare("exec-1");
        assert!(!registry
            .token(&json!({ "_starhubExecId": "exec-1" }))
            .is_cancelled());
        assert!(registry.cancel("exec-1"));
        assert!(registry
            .token(&json!({ "_starhubExecId": "exec-1" }))
            .is_cancelled());
    }

    #[test]
    fn unknown_and_unprefixed_calls_are_never_cancelled() {
        let registry = ExecRegistry::new();
        assert!(!registry.token(&json!({})).is_cancelled());
        assert!(!registry
            .token(&json!({ "_starhubExecId": "ghost" }))
            .is_cancelled());
        assert!(!registry.cancel("ghost"));
    }

    #[test]
    fn dropping_the_pending_handle_frees_the_registration() {
        let registry = ExecRegistry::new();
        let pending = registry.prepare("exec-2");
        assert_eq!(registry.len(), 1);
        drop(pending);
        assert_eq!(registry.len(), 0);
        // 回收后不再接受中断:已结束的 exec 不能被「停」
        assert!(!registry.cancel("exec-2"));
    }

    #[test]
    fn one_stop_cancels_only_its_own_call() {
        let registry = ExecRegistry::new();
        let first = registry.prepare("first");
        let second = registry.prepare("second");
        assert!(registry.cancel("first"));
        assert!(registry
            .token(&json!({ "_starhubExecId": "first" }))
            .is_cancelled());
        assert!(!registry
            .token(&json!({ "_starhubExecId": "second" }))
            .is_cancelled());
        drop(first);
        drop(second);
    }
}
