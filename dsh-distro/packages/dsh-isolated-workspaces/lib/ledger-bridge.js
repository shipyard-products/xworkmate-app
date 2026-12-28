/**
 * 项目台账双轨融合模块（Q8 + Q45 + Q55 + Q56 + Q57）。
 *
 * 核心策略：
 * 1. 外置优先、内置兜底（Q56）：
 *    - 若当前空间 Host 白名单已挂载外部 `dsh-ledger-memory`，则绝不重复注册 23 个 `ledger_*` 工具与 HTTP 路由，
 *      只做协同联动；
 *    - 若未装外部插件，自动动态加载打包在 `vendor/ledger/lib/` 中的完整台账引擎，保障社区开源用户开箱即得全套台账能力！
 * 2. 第 0 判据（根提供者）：
 *    - 经 `vendor/ledger/lib/part2.js` 中 `sync-vendor.mjs` 织入的 `registerRootProvider` 注入空间唯一台账根：
 *      - `ledger.mode === 'shared-primary'`：永远锁死空间 `primaryDir`（屏蔽附加目录 `.dsh-ledger.json` 干扰，Q45）；
 *      - `ledger.mode === 'isolated-subdir'`（同主目录多空间分家，Q55）：锁死在 `<primaryDir>/<customMemoryRoot>`，实现同仓库多空间台账 100% 物理分家。
 * 3. 创建向导一键初始化与大厅六维详情概览读取（Q9 + Q57）。
 */

import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { ensureDir, lossless, readJsonSafe, readTextSafe, writeFileAtomic, writeJsonAtomic } from './fs-utils.js'
import { PLUGIN_ROOT } from './paths.js'
import { isSpacePluginEnabled } from './session-hub-bridge.js'

const VENDOR_LEDGER_DIR = path.join(PLUGIN_ROOT, 'vendor', 'ledger')

/**
 * 计算某个空间对应的真实台账项目根路径。
 * - `shared-primary`: 空间 `primaryDir`
 * - `isolated-subdir`: `<primaryDir>/<customMemoryRoot>`（同主目录建多个空间时各自独立分家）
 * @param {object} space 空间记录
 * @returns {string}
 */
function child(root,rel) {
  if(typeof rel!=='string'||!rel.trim()||path.isAbsolute(rel)||rel.includes(':')||rel.split(/[\\/]/).includes('..')) throw Error('Invalid ledger path')
  const dest=path.resolve(root,rel), sub=path.relative(root,dest)
  if(!sub||path.isAbsolute(sub)||sub==='..'||sub.startsWith('..'+path.sep))throw Error('Invalid ledger path')
  let current=root
  for(const segment of sub.split(path.sep)){
    current=path.join(current,segment)
    const st=fs.lstatSync(current,{throwIfNoEntry:false})
    if(st && (st.isSymbolicLink() || (!st.isDirectory() && (!st.isFile() || st.nlink!==1)))) throw Error('Unsafe ledger path')
  }
  return dest
}
export function resolveSpaceLedgerRoot(space) {
  if(!space?.primaryDir || !path.isAbsolute(space.primaryDir))throw Error('Invalid workspace root')
  const primaryDir = path.resolve(space.primaryDir)
  if(fs.lstatSync(primaryDir,{throwIfNoEntry:false})?.isSymbolicLink()) throw Error('Redirected workspace root')
  if (space?.ledger?.mode === 'isolated-subdir') {
    const sub = String(space.ledger.customMemoryRoot || `.dsh-workspace-ledger-${space.id}`).trim()
    return child(primaryDir,sub)
  }
  return primaryDir
}

/**
 * 探测目标台账根目录下是否已存在台账清单（优先 V4 `.ledger-memory.json`，回退 V3 `.dsh-ledger.json`）。
 * @param {string} ledgerRoot 台账根目录
 */
export function detectLedgerManifest(ledgerRoot) {
  if (!ledgerRoot || !fs.existsSync(ledgerRoot)) {
    return { exists: false, manifestFile: null, manifestPath: null, manifest: null }
  }
  for (const fname of ['.ledger-memory.json', '.dsh-ledger.json']) {
    const abs = child(ledgerRoot, fname)
    if (fs.existsSync(abs)) {
      const parsed = readJsonSafe(abs, null)
      if (parsed && typeof parsed === 'object' && typeof parsed.active === 'string') {
        const mem=parsed.memoryRoot && parsed.memoryRoot!=='.'?child(ledgerRoot,parsed.memoryRoot):ledgerRoot
        for(const key of ['active','decisionsDir','goalsDir','lessonsDir','journal','archiveDir','logDir']) if(parsed[key]!=null)child(mem,parsed[key])
        return { exists: true, manifestFile: fname, manifestPath: abs, manifest: parsed }
      }
      throw Error('Invalid ledger manifest; preserved without changes')
    }
  }
  return { exists: false, manifestFile: null, manifestPath: null, manifest: null }
}

/**
 * 为工作空间初始化项目台账（Q57：若目标目录已有台账则直接接管复用，绝不覆盖）。
 * 支持 V3（`.dsh-ledger.json`）与跨平台中立 V4（`.ledger-memory.json`）布局。
 * @param {object} space 空间记录
 * @param {object} [opts]
 * @param {'v3' | 'v4'} [opts.protocol] 协议版本
 */
export function ensureSpaceLedgerInitialized(space, opts = {}) {
  const ledgerRoot = resolveSpaceLedgerRoot(space)
  ensureDir(ledgerRoot)

  const existing = detectLedgerManifest(ledgerRoot)
  if (existing.exists) {
    return {
      ok: true,
      action: 'reused',
      ledgerRoot,
      manifestPath: existing.manifestPath,
      protocolVersion: existing.manifest.protocolVersion || 3,
    }
  }

  const proto = (opts.protocol || space?.ledger?.protocol) === 'v4' ? 'v4' : 'v3'
  const baseName = path.basename(ledgerRoot).replace(/^\.+/, '') || space.id
  const memoryRootRel = `${baseName}-ledger-memory`
  const memoryAbs = child(ledgerRoot, memoryRootRel)
  for(const name of ['decisions','goals','lessons','_ledger-archive','_ledger-log','LEDGER.md','.ledger-memory.json','.dsh-ledger.json'])child(memoryAbs,name)
  if(detectLedgerManifest(memoryAbs).exists)throw Error('Existing ledger mirror requires review')
  ensureDir(memoryAbs)
  ensureDir(path.join(memoryAbs, 'decisions'))
  ensureDir(path.join(memoryAbs, 'goals'))
  ensureDir(path.join(memoryAbs, 'lessons'))
  ensureDir(path.join(memoryAbs, '_ledger-archive'))
  ensureDir(path.join(memoryAbs, '_ledger-log'))

  const manifestFile = proto === 'v4' ? '.ledger-memory.json' : '.dsh-ledger.json'
  const manifest = {
    protocolVersion: proto === 'v4' ? 4 : 3,
    memoryRoot: memoryRootRel,
    active: 'LEDGER.md',
    decisionsDir: 'decisions',
    goalsDir: 'goals',
    lessonsDir: 'lessons',
    journal: 'JOURNAL.md',
    archiveDir: '_ledger-archive',
    logDir: '_ledger-log',
    workspaceId: space.id,
    createdAt: new Date().toISOString(),
  }

  const ledgerMd = [
    `# 活跃台账 — ${space.name}`,
    '',
    `> 工作空间 ID：\`${space.id}\` ｜ 主目录：\`${space.primaryDir}\``,
    '',
    '## 现状',
    '',
    '- 工作空间台账已初始化。',
    '',
    '## 下一步',
    '',
    '- 在此记录当前阶段目标与推进进展。',
    '',
  ].join('\n')

  const ledgerPath = path.join(memoryAbs, 'LEDGER.md')
  if (!fs.existsSync(ledgerPath)) {
    writeFileAtomic(ledgerPath, ledgerMd)
  }

  // 同时写根目录清单与 memoryRoot 内镜像清单（符合 V3/V4 镜像规范）
  const rootManifestPath = path.join(ledgerRoot, manifestFile)
  writeJsonAtomic(rootManifestPath, manifest)
  writeJsonAtomic(path.join(memoryAbs, manifestFile), manifest)

  return {
    ok: true,
    action: 'initialized',
    ledgerRoot,
    manifestPath: rootManifestPath,
    memoryRoot: memoryAbs,
    protocolVersion: manifest.protocolVersion,
  }
}

/**
 * 读取指定空间的台账概览（供工作空间大厅详情页与空间设置「记忆」页展示，Q9）。
 * @param {object} space 空间记录
 */
export function readSpaceLedgerSummary(space) {
  try {return readSummary(space)} catch {return {initialized:false,unavailable:true,preview:'',activeLines:0,decisionsCount:0,goalsCount:0,lessonsCount:0,updatedAt:null}}
}
function readSummary(space) {
  const ledgerRoot = resolveSpaceLedgerRoot(space)
  const detected = detectLedgerManifest(ledgerRoot)
  if (!detected.exists) {
    return lossless({
      initialized: false,
      ledgerRoot,
      mode: space?.ledger?.mode || 'shared-primary',
      protocolVersion: null,
      activeLines: 0,
      decisionsCount: 0,
      goalsCount: 0,
      lessonsCount: 0,
      updatedAt: null,
      preview: '',
    })
  }

  const m = detected.manifest
  const memBase = m.memoryRoot ? path.join(ledgerRoot, m.memoryRoot) : ledgerRoot
  const activeAbs = path.join(memBase, m.active || 'LEDGER.md')
  if((fs.lstatSync(activeAbs,{throwIfNoEntry:false})?.size||0)>8*1024*1024)throw Error('Oversized ledger')
  const activeText = readTextSafe(activeAbs) || ''
  const activeLines = activeText ? activeText.split(/\r?\n/).length : 0

  let updatedAt = null
  try {
    if (fs.existsSync(activeAbs)) {
      updatedAt = fs.statSync(activeAbs).mtime.toISOString()
    }
  } catch {}

  const countMd = (relDir) => {
    if (!relDir) return 0
    const abs = child(memBase, relDir)
    if (!fs.existsSync(abs)) return 0
    try {
      return fs.readdirSync(abs,{withFileTypes:true}).filter(f=>f.isFile() && /\.md$/i.test(f.name) && !/^index\.md$/i.test(f.name)).length
    } catch {
      return 0
    }
  }

  return lossless({
    initialized: true,
    ledgerRoot,
    manifestFile: detected.manifestFile,
    mode: space?.ledger?.mode || 'shared-primary',
    protocolVersion: m.protocolVersion || 3,
    memoryBase: memBase,
    activeLines,
    decisionsCount: countMd(m.decisionsDir || 'decisions'),
    goalsCount: countMd(m.goalsDir || 'goals'),
    lessonsCount: countMd(m.lessonsDir || 'lessons'),
    updatedAt,
    preview: activeText.split(/\r?\n/).slice(0, 14).join('\n'),
  })
}

/**
 * 在空间 Host 上激活项目台账双轨融合（外置优先、内置兜底 + 第 0 判据根提供者）。
 * @param {object} opts
 * @param {object} opts.ctx 空间 Host Cordis Context
 * @param {() => object | null} opts.getSpaceRecord 读取最新空间配置
 */
const LEDGER_SELECTIONS = Object.freeze(['off', 'builtin', 'external', 'auto'])
/** Optional provider choice from instance policy: off | builtin | external | auto (default, legacy). */
export function normalizeLedgerSelection(value) {
  return LEDGER_SELECTIONS.includes(value) ? value : 'auto'
}

export async function mountSpaceLedgerBridge(opts) {
  const { ctx, getSpaceRecord } = opts
  const rec = getSpaceRecord?.()
  if (opts.safeMode) return {mode:'safe-mode',selection:'off',provider:'off',status:'safe-mode',vendorVersion:null,dispose(){}}
  const selection = normalizeLedgerSelection(opts.selection)
  // Explicitly off: no probing, no mount, no initialization and no writes.
  // An external ledger plugin stays exactly as the space host itself loaded it.
  if (selection === 'off') {
    return { mode: 'off', selection, provider: 'off', status: 'off', vendorVersion: null, dispose() {} }
  }
  const externalInstalled = Boolean(opts.spaceHome ? isSpacePluginEnabled(ctx,opts.spaceHome,'dsh-ledger-memory') : rec?.plugins?.includes('dsh-ledger-memory'))
  const externalRowDisabled = () => {
    if (!rec?.plugins?.includes('dsh-ledger-memory')) return false
    try {
      const entries=ctx?.get?.('loader')?.entries?.() || []
      return [...entries].some(row=>(row?.options?.name??row?.name)==='dsh-ledger-memory' &&
          (row.disabled || row.options?.disabled || row.options?.config?.enabled===false))
    } catch { return false }
  }
  // Explicit external: never start the vendor engine, never fall back silently and
  // never initialize data behind the external owner's back. Missing/disabled is a state.
  if (selection === 'external') {
    const disabled = !externalInstalled && externalRowDisabled()
    return {
      mode: 'external', selection, provider: 'external',
      status: externalInstalled ? 'ready' : (disabled ? 'disabled' : 'missing'),
      available: externalInstalled, externalAlsoInstalled: false, vendorVersion: null, dispose() {},
    }
  }
  if (selection === 'auto' && !externalInstalled && externalRowDisabled()) {
    return {mode:'disabled',selection,provider:'external',status:'disabled',vendorVersion:null,dispose(){}}
  }
  const disposers = []

  // 若创建时勾选了 autoInit，确保空间台账目录已就绪（已有则无损接管）
  if (rec && rec.ledger?.autoInit !== false) {
    try {
      ensureSpaceLedgerInitialized(rec)
    } catch (err) {
      ctx?.logger?.warn?.('[dsh-workspaces/ledger-bridge] 自动初始化台账跳过: %s', err?.message || err)
    }
  }

  if (selection === 'auto' && externalInstalled) {
    ctx?.logger?.info?.('[dsh-workspaces/ledger-bridge] 检测到外部 dsh-ledger-memory，采用外置优先模式')
    return {
      mode: 'external',
      selection,
      provider: 'external',
      status: 'ready',
      vendorVersion: null,
      dispose() {
        for (const off of disposers.reverse()) try { off() } catch {}
      },
    }
  }

  // Explicit builtin: the vendor engine is mounted even when an external ledger
  // plugin is also enabled by the space profile. We never disable that official
  // plugin list; the overlap is reported as a conflict instead of hidden.
  const conflict = selection === 'builtin' && externalInstalled
  if (conflict) {
    ctx?.logger?.warn?.('[dsh-workspaces/ledger-bridge] 已选内置台账，但空间同时启用了外部 dsh-ledger-memory（冲突）')
  }

  // 外置未安装：激活内置同步打包的 vendor/ledger 完整引擎并注册第 0 判据根提供者
  const part2Path = path.join(VENDOR_LEDGER_DIR, 'lib', 'part2.js')
  const indexPath = path.join(VENDOR_LEDGER_DIR, 'lib', 'index.js')
  const pkgPath = path.join(VENDOR_LEDGER_DIR, 'package.json')

  if (!fs.existsSync(part2Path) || !fs.existsSync(indexPath)) {
    ctx?.logger?.warn?.('[dsh-workspaces/ledger-bridge] 未找到 vendor/ledger，内置台账兜底未激活')
    return {
      mode: 'unavailable',
      selection,
      provider: 'builtin',
      status: 'unavailable',
      externalAlsoInstalled: Boolean(conflict),
      vendorVersion: null,
      dispose() {},
    }
  }

  const vendorPkg = readJsonSafe(pkgPath, {})
  const part2Mod = await import(pathToFileURL(part2Path).href)
  if (typeof part2Mod.registerRootProvider === 'function') {
    const offRoot = part2Mod.registerRootProvider(() => {
      const latest = getSpaceRecord?.()
      return latest ? resolveSpaceLedgerRoot(latest) : undefined
    })
    if (typeof offRoot === 'function') disposers.push(offRoot)
  }

  // 若当前上下文具备 `tools` 服务（完整空间 Host），直接挂载内置完整 23 工具 + pre-step 台账引擎
  if (ctx?.get?.('tools')) {
    try {
      const ledgerMod = await import(pathToFileURL(indexPath).href)
      if (typeof ledgerMod.apply === 'function') {
        const offApply = await ledgerMod.apply(ctx, {})
        if (typeof offApply === 'function') disposers.push(offApply)
      }
    } catch (err) {
      ctx?.logger?.warn?.('[dsh-workspaces/ledger-bridge] 挂载内置 vendor/ledger 失败: %s', err?.message || err)
      for(const off of disposers.reverse()) try {off()} catch {}
      throw err
    }
  }

  ctx?.logger?.info?.(
    '[dsh-workspaces/ledger-bridge] 内置融合台账引擎已激活 (vendor=%s@%s, rootProvider=active)',
    vendorPkg.name || 'dsh-ledger-memory',
    vendorPkg.version || 'unknown',
  )

  return {
    mode: 'builtin-vendor',
    selection,
    provider: 'builtin',
    status: conflict ? 'conflict' : 'ready',
    externalAlsoInstalled: Boolean(conflict),
    vendorVersion: vendorPkg.version || null,
    resolveProjectRoot: part2Mod.resolveProjectRoot,
    dispose() {
      for (const off of disposers.reverse()) try { off() } catch {}
    },
  }
}
