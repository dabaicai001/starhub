#!/usr/bin/env node
/**
 * check-lockfile-integrity.mjs — 拦住「lockfile 里的 URL/tarball 依赖没有 integrity」这类条目。
 *
 * 为什么需要这道门:
 *   pnpm 10.x 给 `https://…tgz` 依赖只写 `resolution: {tarball: …}`,**不写 integrity**;
 *   pnpm 11/12 新增的供应链校验会直接拒绝这种条目(`ERR_PNPM_MISSING_TARBALL_INTEGRITY`),
 *   连非 frozen 的 `pnpm install` 都过不去。也就是说同一份 lockfile 在
 *   「Windows + pnpm 10.15」上是绿的、在「Linux/macOS + pnpm 11+」上是红的,
 *   而 CI 钉的正好是 10.15.0 —— 整条链路没人会发现,直到用户装不上。
 *
 * 用法:
 *   node scripts/check-lockfile-integrity.mjs [--lockfile <path>]
 *
 * 退出码:0 = 全部条目都带 integrity;1 = 有条目缺 integrity(打印修法)。
 */
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')

function parseArgs(argv) {
  let lockfile = resolve(repoRoot, 'pnpm-lock.yaml')
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--lockfile') {
      index += 1
      const value = argv[index]
      if (value === undefined) throw new Error('--lockfile 需要一个值')
      lockfile = resolve(value)
    } else if (arg === '--help') {
      console.log('Usage: node scripts/check-lockfile-integrity.mjs [--lockfile <path>]')
      process.exit(0)
    } else {
      throw new Error(`未知参数 ${arg}`)
    }
  }
  return { lockfile }
}

/**
 * 扫 `packages:` 段里每条 `resolution:` 行,挑出带 tarball 却没有 integrity 的条目。
 * @param text - lockfile 全文。
 * @returns 缺 integrity 的条目(包键、行号、tarball 地址)。
 */
export function findTarballsWithoutIntegrity(text) {
  const lines = text.split(/\r?\n/)
  const offenders = []
  let currentKey = null
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    // `packages:` 下的包键是两空格缩进;`snapshots:` 里同名的键不会带 resolution 行。
    const key = /^ {2}(\S.*):$/.exec(line)
    if (key !== null) {
      currentKey = key[1]
      continue
    }
    if (currentKey === null || !/^ {4}resolution:/.test(line)) continue
    const tarball = /\btarball: (\S+?)\}/.exec(line)
    if (tarball === null) continue
    if (line.includes('integrity:')) continue
    offenders.push({ key: currentKey, line: index + 1, tarball: tarball[1] })
  }
  return offenders
}

/** @returns 给 offender 补 integrity 的一行命令(Linux/macOS 可直接跑)。 */
function repairHint(offender) {
  return [
    `  url='${offender.tarball}'`,
    '  integ="sha512-$(curl -fsSL "$url" | openssl dgst -sha512 -binary | openssl base64 -A)"',
    `  # 把第 ${offender.line} 行的 {tarball: $url} 改成 {integrity: $integ, tarball: $url}`,
  ].join('\n')
}

function main() {
  const { lockfile } = parseArgs(process.argv.slice(2))
  const text = readFileSync(lockfile, 'utf8')
  const offenders = findTarballsWithoutIntegrity(text)
  if (offenders.length === 0) {
    console.log(`✓ lockfile 里所有 tarball 依赖都带 integrity(${lockfile})`)
    return
  }
  console.error(`✗ ${offenders.length} 条 tarball 依赖缺 integrity,在 pnpm 11+ 上会整棵树装不上:`)
  for (const offender of offenders) {
    console.error(`\n  ${lockfile}:${offender.line}`)
    console.error(`  ${offender.key}`)
    console.error(repairHint(offender))
  }
  console.error('\n  补完跑 `pnpm install --frozen-lockfile` 验证。')
  process.exit(1)
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main()
}
