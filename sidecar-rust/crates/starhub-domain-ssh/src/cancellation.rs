//! Request-scoped cancellation shared by queued and running domain work.

/// Sticky cancellation: late subscribers also observe an earlier stop.
pub use tokio_util::sync::CancellationToken as Cancellation;

/// 「停止生成」取消时回给宿主/模型的统一错误文本。
///
/// 三个域(SSH / DB / Android)与 sidecar 派发前的排队检查必须逐字一致:
/// 桥、面板与验收脚本都按这个前缀判断「这是用户停止,不是执行失败」。
pub const EXEC_ABORTED_MESSAGE: &str = "[EXEC_ABORTED] Operation cancelled by user";
