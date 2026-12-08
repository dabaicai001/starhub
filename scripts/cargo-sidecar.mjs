#!/usr/bin/env node
/**
 * cargo-sidecar.mjs — 跨平台跑 sidecar-rust 的 cargo。
 *
 * 为什么需要它:`scripts/cargo-sidecar.bat` 是 Windows 专用的(它负责加载 MSVC
 * 并把 rustup 工具链 bin 送上 PATH)。`npm run sidecar-rust:build` 原先直接指向
 * 那个 .bat,于是 CI 的 ubuntu matrix 一执行就 `sh: 1: scriptscargo-sidecar.bat:
 * not found`(exit 127)——Linux 上没有 cmd,也没法用 sh 跑 .bat。
 *
 * 分工:
 * - Windows:仍然走 .bat(MSVC 加载 + 工具链 PATH 是 Windows 上的刚需);
 * - 其它平台:直接调 cargo,只补 `--manifest-path sidecar-rust/Cargo.toml`。
 *   Linux/macOS 上 cargo 由 rustup 装在 PATH 里,不需要额外准备。
 * - Linux 的 `build` 一律注入 musl 静态目标(踩坑 #85):gnu 目标会把构建机的
 *   glibc 焊进二进制(ubuntu-24.04 上就是 GLIBC_2.39,Ubuntu 22.04 起不来),
 *   musl 静态与 Go sidecar 的 CGO_ENABLED=0 对齐,发布物不绑任何发行版 glibc。
 *   `test`/`fmt`/`clippy` 仍走宿主目标——测试不进发布物,宿主目标跑得快。
 *
 * 用法(与 .bat 一致):`node scripts/cargo-sidecar.mjs build [--release]`
 */
import { spawnSync } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const manifest = join(root, 'sidecar-rust', 'Cargo.toml')
const args = process.argv.slice(2)

if (args.length === 0) {
  console.error('用法: node scripts/cargo-sidecar.mjs <cargo 子命令> [参数...]')
  console.error('例:  node scripts/cargo-sidecar.mjs build --release')
  process.exit(1)
}

/** Linux 上 build 的静态目标(与 Go sidecar 的 CGO_ENABLED=0 同等「零 libc 依赖」)。 */
const MUSL_TARGETS = {
  x64: 'x86_64-unknown-linux-musl',
  arm64: 'aarch64-unknown-linux-musl',
}

let command
let commandArgs

if (process.platform === 'win32') {
  command = process.env.COMSPEC ?? 'cmd.exe'
  commandArgs = ['/d', '/c', join('scripts', 'cargo-sidecar.bat'), ...args]
} else {
  // cargo 的全局选项要放在子命令**之后**:`cargo build --manifest-path ...`,
  // 写在前面会报 "unexpected argument '--manifest-path'"。
  command = 'cargo'
  commandArgs = [...args, '--manifest-path', manifest]
  if (process.platform === 'linux' && args[0] === 'build') {
    const muslTarget = MUSL_TARGETS[process.arch]
    if (muslTarget === undefined) {
      console.error(
        `cargo-sidecar: Linux ${process.arch} 没有对应的 musl 目标,拒绝静默回退 gnu`
        + '(那会把构建机的 glibc 重新焊进发布物,见踩坑 #85)')
      process.exit(1)
    }
    // 幂等预装目标(已装时秒回);rustup 不在时只提示,cargo 自己会报准确的错。
    const probe = spawnSync('rustup', ['target', 'add', muslTarget], { cwd: root, stdio: 'ignore' })
    if (probe.status !== 0) {
      console.warn(
        `cargo-sidecar: rustup target add ${muslTarget} 未成功,继续交给 cargo 报准确错误`
        + '(ring 的 C 汇编需要 musl-gcc: sudo apt-get install musl-tools)')
    }
    commandArgs.push('--target', muslTarget)
  }
}

const result = spawnSync(command, commandArgs, { cwd: root, stdio: 'inherit' })

if (result.error) {
  console.error(`cargo-sidecar: 启动 ${command} 失败: ${result.error.message}`)
  process.exit(1)
}
process.exit(result.status ?? 1)
