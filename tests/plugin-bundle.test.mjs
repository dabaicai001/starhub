/**
 * StarHub 纯插件化(bundle 形态)组装逻辑单测。
 *
 * 守的是三条**安装能不能成功**的硬约束(每一条都踩过或差点踩到,见
 * docs/纯插件化-适配清单.md):
 *
 * 1. 包必须**自包含**:唯一的依赖是随 tarball 交付的 AI 用户画像;
 * 2. 行名必须落在 exports 上,且**有一个裸包名行**承载客户端半边——dsh 的
 *    client-modules 只把「裸包名」行当客户端行(`exactPackageSpecifier` 对子路径
 *    返回 undefined),客户端半边挂在纯子路径行上会静默不加载;
 * 3. 行的 id 与 provisioning 那份模板一致——id 是公共标识,用户覆盖与插件页
 *    开关都按 id 认;
 * 4. 产物里客户端半边的注册 id 必须被改写成**安装包名**——tsdown 构建期烙的是
 *    源包名,而宿主 boot 图按安装包名建行,加载器只认同一个 id,不一致就是
 *    "loaded without registering",插件启用被整体回滚(实测踩到)。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const {
  PLUGINS,
  USER_PROFILE,
  CLIENT_PLUGIN,
  ICON_SVG,
  DSH_ENGINE_RANGE,
  renderManifest,
  renderPatch,
  renderBundleReadme,
  assessUpdateEligibility,
  publishabilityProblems,
  rewriteClientRegistrationId,
} = await import('../scripts/build-plugin-bundle.mjs')
const require = createRequire(import.meta.url)

const PACKAGE_NAME = '@starhub/dsh-plugin'
const VERSION = '1.2.3'

/** 铺出产物必备的插件布局(入口 + locale):发布校验会逐个核对。 */
function writePluginLayout(dir) {
  for (const plugin of PLUGINS) {
    const entry = join(dir, plugin.short, plugin.entry)
    mkdirSync(dirname(entry), { recursive: true })
    writeFileSync(entry, 'export {}\n')
    mkdirSync(join(dir, plugin.short, 'locale'), { recursive: true })
    for (const locale of Object.keys(plugin.title)) {
      writeFileSync(join(dir, plugin.short, 'locale', `${locale}.json`), '{}\n')
    }
  }
}

/** 读 provisioning 那份模板里的行 id(单一事实来源比对)。
 *  模板含未填的 `@@STARHUB_SIDECAR_COMMAND@@` 占位,YAML 解析必然失败,所以按行取 id。
 */
function templateRowIds() {
  const text = readFileSync(
    join(repoRoot, 'profiles', 'starhub-desktop', 'cordis.patch.yml'),
    'utf8',
  )
  return [...text.matchAll(/^\s*- id: (\S+)$/gm)].map(match => match[1])
}

test('bundle 清单自包含:唯一依赖随包交付，且无 peerDependencies / scripts', () => {
  const manifest = renderManifest(PACKAGE_NAME, VERSION)
  assert.deepEqual(manifest.dependencies, { [USER_PROFILE.name]: USER_PROFILE.version })
  assert.deepEqual(manifest.bundleDependencies, [USER_PROFILE.name])
  assert.equal(manifest.peerDependencies, undefined)
  assert.equal(manifest.devDependencies, undefined)
  assert.equal(manifest.scripts, undefined)
  assert.equal(manifest.dsh.bundle.patch, './cordis.patch.yml')
})

test('清单可按注册表发布(去掉 private,补齐更新/平台/许可字段)', () => {
  const manifest = renderManifest(PACKAGE_NAME, VERSION)
  assert.equal(manifest.private, undefined)
  assert.equal(manifest.license, 'MIT')
  assert.equal(manifest.publishConfig.access, 'public')
  assert.equal(manifest.engines.dsh, DSH_ENGINE_RANGE)
  assert.deepEqual(manifest.os, [process.platform])
  assert.deepEqual(manifest.dsh.bundle.platforms, [process.platform])
  assert.ok(Array.isArray(manifest.cpu) && manifest.cpu.length === 1)
  assert.ok(manifest.files.includes('README.md'))
  assert.ok(manifest.files.includes('cordis.patch.yml'))
  assert.ok(manifest.files.includes('bridge/sidecar/**'))
  assert.ok(manifest.files.includes('host-static/dist/**'))
})

test('DSH 0.2.2 更新准入:注册表 spec 可更新,路径/git/tarball/别名都不可', () => {
  const manifest = renderManifest(PACKAGE_NAME, VERSION)
  assert.deepEqual(assessUpdateEligibility(manifest, `${PACKAGE_NAME}@${VERSION}`), { updatable: true })
  assert.deepEqual(assessUpdateEligibility(manifest, PACKAGE_NAME), { updatable: true })
  assert.equal(assessUpdateEligibility(manifest, 'https://github.com/dabaicai001/starhub/releases/download/v1/starhub.tgz').updatable, false)
  assert.equal(assessUpdateEligibility(manifest, 'git+https://github.com/dabaicai001/starhub.git').updatable, false)
  assert.equal(assessUpdateEligibility(manifest, 'file:../dist-plugin').updatable, false)
  assert.equal(assessUpdateEligibility(manifest, `npm:${PACKAGE_NAME}@${VERSION}`).updatable, false)
  assert.equal(assessUpdateEligibility(manifest, `@other/dsh-plugin@${VERSION}`).updatable, false)
})

test('发布校验能拦住 private 包、缺失 README 与缺失插件入口', () => {
  const manifest = renderManifest(PACKAGE_NAME, VERSION)
  const dir = mkdtempSync(join(tmpdir(), 'starhub-bundle-publish-'))
  try {
    writeFileSync(join(dir, 'README.md'), '# x\n')
    writePluginLayout(dir)
    assert.deepEqual(publishabilityProblems(manifest, dir), [])
    assert.ok(publishabilityProblems({ ...manifest, private: true }, dir).some(problem => problem.includes('private')))
    rmSync(join(dir, 'bridge', 'lib', 'types', 'index.js'))
    assert.ok(publishabilityProblems(manifest, dir).some(problem => problem.includes('bridge 缺少入口')))
    writePluginLayout(dir)
    rmSync(join(dir, 'README.md'))
    assert.ok(publishabilityProblems(manifest, dir).some(problem => problem.includes('README')))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('包内 README 讲清注册表安装与原地更新的前提', () => {
  const readme = renderBundleReadme(PACKAGE_NAME, VERSION)
  assert.ok(readme.includes(`${PACKAGE_NAME}@${VERSION}`))
  assert.ok(readme.includes('Update'))
  assert.ok(readme.includes('0.2.2'))
  assert.ok(readme.includes('tarball'))
})

test('客户端半边挂在裸包名行上(子路径行不会被当作客户端行)', () => {
  const manifest = renderManifest(PACKAGE_NAME, VERSION)
  assert.equal(manifest.dsh.client.platform, 'web')
  assert.equal(manifest.exports['./client'], `./${CLIENT_PLUGIN}/lib/client.js`)
  assert.equal(manifest.exports['.'], `./${CLIENT_PLUGIN}/lib/index.js`)

  const document = require(join(repoRoot, 'node_modules', 'js-yaml'))
    .load(renderPatch(PACKAGE_NAME))
  const rows = document.flatMap(entry => entry.insert)
  const bare = rows.filter(row => row.name === PACKAGE_NAME)
  assert.equal(bare.length, 1, '必须恰好有一个裸包名行')
  assert.equal(bare[0].id, 'client-nav')
})

test('每个 insert 行都有对应 exports / package.json(缺一个就 failed to import)', () => {
  const manifest = renderManifest(PACKAGE_NAME, VERSION)
  const document = require(join(repoRoot, 'node_modules', 'js-yaml'))
    .load(renderPatch(PACKAGE_NAME))
  const rows = document.flatMap(entry => entry.insert)
  assert.equal(rows.length, PLUGINS.length + 1)
  for (const row of rows.filter(row => row.id !== USER_PROFILE.row)) {
    const subpath = row.name === PACKAGE_NAME ? '.' : `./${row.name.slice(PACKAGE_NAME.length + 1)}`
    const target = manifest.exports[subpath]
    assert.ok(typeof target === 'string', `行 ${row.id} 缺 exports["${subpath}"]`)
    assert.ok(target.startsWith('./') && target.endsWith('.js'))
    // 子路径插件各自带一份 manifest(展示元数据与解析都按最近祖先 manifest 找)
    if (subpath !== '.') assert.ok(manifest.exports[`${subpath}/package.json`] !== undefined)
  }
})

test('组合包的画像行与独立发布包一致，共用 settings 命名空间', () => {
  const yaml = require('js-yaml')
  const manifestPath = require.resolve(`${USER_PROFILE.name}/package.json`)
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  const standalone = yaml.load(readFileSync(join(dirname(manifestPath), manifest.dsh.bundle.patch), 'utf8'))
  const bundled = yaml.load(renderPatch(PACKAGE_NAME)).flatMap(entry => entry.insert)
    .filter(row => row.id === USER_PROFILE.row)
  assert.deepEqual(bundled, standalone.flatMap(entry => entry.insert))
  assert.equal(manifest.version, USER_PROFILE.version)
})

test('bundle 是纯 insert:不覆盖 webserver / permission / session-query-sqlite 等上游行', () => {
  const document = require(join(repoRoot, 'node_modules', 'js-yaml'))
    .load(renderPatch(PACKAGE_NAME))
  assert.equal(document.length, 1)
  assert.ok(Array.isArray(document[0].insert))
  assert.equal(document[0].id, undefined)
})

test('行 id 与 provisioning 模板一致(id 是用户覆盖与开关的公共标识)', () => {
  const document = require(join(repoRoot, 'node_modules', 'js-yaml'))
    .load(renderPatch(PACKAGE_NAME))
  const ids = document.flatMap(entry => entry.insert).map(row => row.id).filter(id => id !== USER_PROFILE.row)
  for (const id of ids) {
    // tool-session-query / mcp-client 是随 dsh 出货的行,不进 bundle(避免解析不到)
    assert.ok(templateRowIds().includes(id), `${id} 不在 provisioning 模板里`)
  }
  assert.deepEqual(ids, PLUGINS.map(plugin => plugin.row))
})

test('图标是内嵌 SVG 且远小于 256 KiB 上限', () => {
  assert.ok(ICON_SVG.startsWith('<svg'))
  // 只允许内联形状:不得引用外部图片/样式(命名空间声明里的 http:// 不算引用)
  assert.ok(!/\b(?:href|src)\s*=/.test(ICON_SVG), '图标不得引用外部资源')
  assert.ok(!/url\(\s*['"]?https?:/i.test(ICON_SVG), '图标不得引用外部样式')
  assert.ok(!/<image\b/i.test(ICON_SVG), '图标不得内嵌位图')
  assert.ok(Buffer.byteLength(ICON_SVG) < 256 * 1024)
})

test('客户端注册 id 从源包名改写成安装包名(否则 loaded without registering)', async () => {
  const sourceName = createRequire(import.meta.url)(
    join(repoRoot, 'packages', 'starhub', CLIENT_PLUGIN, 'package.json'),
  ).name
  assert.notEqual(sourceName, PACKAGE_NAME, '前提:源包名与安装包名不同,改写才有意义')

  const out = mkdtempSync(join(tmpdir(), 'starhub-bundle-rewrite-'))
  try {
    const clientDir = join(out, CLIENT_PLUGIN, 'lib')
    mkdirSync(clientDir, { recursive: true })
    const clientFile = join(clientDir, 'client.js')
    writeFileSync(clientFile, [
      'window.__ModuleLoader__.load({',
      `\tid: "${sourceName}",`,
      '\tfactory: (require) => {},',
      '})',
      `tag.dataset.plugin = "${sourceName}"`,
    ].join('\n'), 'utf8')

    await rewriteClientRegistrationId(out, PACKAGE_NAME)

    const rewritten = readFileSync(clientFile, 'utf8')
    assert.ok(rewritten.includes(`id: "${PACKAGE_NAME}"`), '注册 id 必须是安装包名')
    assert.ok(rewritten.includes(`dataset.plugin = "${PACKAGE_NAME}"`), '样式标签一并改写(HMR 清理按行 id 认)')
    assert.ok(!rewritten.includes(sourceName), '产物里不得残留源包名')
  } finally {
    rmSync(out, { recursive: true, force: true })
  }
})

test('源包名在 client.js 里找不到时 fail loud(上游构建格式变了要跟进)', async () => {
  const out = mkdtempSync(join(tmpdir(), 'starhub-bundle-rewrite-'))
  try {
    const clientDir = join(out, CLIENT_PLUGIN, 'lib')
    mkdirSync(clientDir, { recursive: true })
    writeFileSync(join(clientDir, 'client.js'), 'window.__ModuleLoader__.load({ id: "something-else" })', 'utf8')
    await assert.rejects(() => rewriteClientRegistrationId(out, PACKAGE_NAME), /未含源包名/)
  } finally {
    rmSync(out, { recursive: true, force: true })
  }
})
