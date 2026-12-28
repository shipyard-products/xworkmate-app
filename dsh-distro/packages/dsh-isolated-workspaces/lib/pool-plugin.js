/**
 * 公共资源池插件校验、目标空间挂载（普通空间 shared 只读联接 / independent 物理独立复制）
 * 与严格一致性 fail-closed 启动校验。
 *
 * 规则（对齐 D16 Q5 / B3 / Q6）：
 * - 普通空间 `shared` 绑定池插件：在 `profiles/web/package.json` 登记 `dshPoolPlugins[name]`，
 *   `dependencies[name]` 指向 `link:<poolPackageDir>`，并在 `profiles/web/node_modules/<name>` 建 junction；
 *   代码共享，插件配置（`cordis.patch.yml`）与业务数据（`spaceHome/plugin-data/<pkg>`）按空间独立。
 * - `independent` 绑定或隔离空间：完整物理复制已校验版本目录到目标空间独立目录，彻底解耦。
 * - fail-closed：启动或预检时若池插件版本目录缺失、哈希被篡改或 `devLink` 目标丢失，
 *   抛出 `POOL_PLUGIN_CORRUPT` 阻断该空间启动并指明受损插件。
 * - 维持 D12/D14：严禁向主端 `profiles/desktop/package.json` 挂载池插件。
 */
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { isBuiltin } from 'node:module'
import { parseDocument } from 'yaml'
import { resolveDshInstall, resolveSpaceHome, importCorePackage } from './paths.js'
import { safeRemoveDir } from './fs-utils.js'
import { ensurePoolRoot, getPoolPackageEntry, verifyPoolVersion, verifyPoolDevLink, versionDirOf } from './pool-store.js'
import { digestVersion } from './online-store.js'

const object = x => !!x && typeof x === 'object' && !Array.isArray(x)
const stat = f => fs.lstatSync(f, { throwIfNoEntry: false })
const same = (a, b) => path.relative(a, b) === ''
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const VERSION_RE = /^\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?$/
const RESERVED_SEG = /^(?:constructor|prototype|node_modules|con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i
const CORE_PKG = /^(?:@deepseek-ai\/|workspaces-|mcp-server-|(?:dsh-workspaces|dsh-isolated-workspaces|dsh-session-hub|dsh-opencode-pool|mcp-manager|credentials|sandbox|sandbox-policy|approval|skill-filesystem|llm-pi-ai|dsh-base|dsh-web-app)$)/i

export class PoolPluginError extends Error {
  constructor(code, message, extra = {}) {
    super(message)
    this.code = code
    this.extra = extra
  }
}

function fail(code, message, extra) {
  throw new PoolPluginError(code, message, extra)
}

function check(ok, code, message, extra) {
  if (!ok) fail(code, message, extra)
}

export function validPoolPluginName(name) {
  return typeof name === 'string' && name.length <= 214 &&
    /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(name) &&
    !isBuiltin(name) && !CORE_PKG.test(name) &&
    name.replace(/^@/, '').split('/').every(n => !n.endsWith('.') && !RESERVED_SEG.test(n))
}

export function poolPluginSpec(packageDir) {
  return `link:${String(packageDir).replace(/\\/g, '/')}`
}

export function isPoolSpec(value) {
  return typeof value === 'string' && /^(?:link|file):(?:.*[\\/])?resource-pool[\\/]versions[\\/]/i.test(value)
}

export function validPoolMetadata(pkg) {
  const rows = pkg?.dshPoolPlugins ?? {}
  if (pkg?.dshPoolPlugins === null || !object(rows)) return false
  const deps = [pkg.dependencies, pkg.dshWorkspacesSuspended?.dependencies]
  for (const [name, row] of Object.entries(rows)) {
    if (!validPoolPluginName(name) || !object(row)) return false
    if (typeof row.poolId !== 'string' || !row.poolId.startsWith('pool:plugin:')) return false
    if (row.devLink === true) {
      if (typeof row.targetPath !== 'string' || !path.isAbsolute(row.targetPath)) return false
      if (!deps.some(map => map?.[name] === poolPluginSpec(row.targetPath))) return false
    } else {
      if (typeof row.versionId !== 'string' || !UUID_RE.test(row.versionId)) return false
      if (typeof row.hash !== 'string' || !/^[a-f0-9]{64}$/.test(row.hash)) return false
      if (!deps.some(map => typeof map?.[name] === 'string' && isPoolSpec(map[name]))) return false
    }
  }
  for (const map of deps) {
    for (const [name, value] of Object.entries(map || {})) {
      if (Object.hasOwn(rows, name.toLowerCase())) {
        if (name !== name.toLowerCase()) return false
      } else if (isPoolSpec(value)) {
        return false
      }
    }
  }
  return true
}

function dropPoolFromPkg(pkg, name) {
  if (pkg.dshPoolPlugins) {
    delete pkg.dshPoolPlugins[name]
    if (!Object.keys(pkg.dshPoolPlugins).length) delete pkg.dshPoolPlugins
  }
  if (pkg.dependencies) delete pkg.dependencies[name]
  const p = pkg.dsh?.profile
  const s = pkg.dshWorkspacesSuspended
  if (p?.bundles) p.bundles = p.bundles.filter(n => n !== name)
  if (s?.dependencies) delete s.dependencies[name]
  if (s?.bundles) s.bundles = s.bundles.filter(n => n !== name)
}

export function reconcilePoolSnapshot(doc, current) {
  const past = Object.keys(doc?.dshPoolPlugins || {})
  const live = Object.entries(current?.dshPoolPlugins || {})
  if (!past.length && !live.length) return false
  for (const name of past) dropPoolFromPkg(doc, name)
  for (const [name, row] of live) {
    const s = doc.dshWorkspacesSuspended
    const existingNames = [
      ...Object.keys(doc.dependencies || {}),
      ...Object.keys(s?.dependencies || {}),
      ...(doc.dsh?.profile?.bundles || []),
      ...(s?.bundles || []),
    ]
    check(!existingNames.some(n => n.toLowerCase() === name), 'CONFLICT', `插件名称已被占用：${name} / Plugin name already in use`)
    doc.dshPoolPlugins ??= {}
    doc.dshPoolPlugins[name] = { ...row }
    const storage = s || doc
    storage.dependencies ??= {}
    const spec = current.dependencies?.[name] || current.dshWorkspacesSuspended?.dependencies?.[name]
    if (spec) storage.dependencies[name] = spec
    if (current.dsh?.profile?.bundles?.includes(name) || current.dshWorkspacesSuspended?.bundles?.includes(name)) {
      const p = s || ((doc.dsh ??= {}).profile ??= {})
      ;(p.bundles ??= []).push(name)
    }
  }
  return true
}

function memberFile(target, relative) {
  check(typeof relative === 'string' && relative.length && !/[\\:\0]/.test(relative) && !relative.startsWith('/') &&
    relative.replace(/^\.\//, '').split('/').every(s => s && s !== '.' && s !== '..' && !/[. ]$/.test(s) && !/^node_modules$/i.test(s)),
  'INVALID_PLUGIN', '插件入口或补丁路径无效 / Invalid plugin entry or patch path')
  const file = path.join(target, relative)
  const s = stat(file)
  check(s?.isFile() && !s.isSymbolicLink() && s.nlink === 1 && s.size > 0 && same(file, fs.realpathSync.native(file)),
    'INVALID_PLUGIN', `插件文件缺失或含链接 (${relative}) / Plugin file missing or linked`)
  return file
}

function hostEntryOf(value) {
  if (typeof value === 'string') return value
  if (object(value)) {
    for (const key of Object.keys(value)) {
      if (['node', 'import', 'default', 'node-addons', 'module-sync'].includes(key)) return hostEntryOf(value[key])
    }
  }
  return null
}

/**
 * 复用官方 `@deepseek-ai/dsh-app-boot` 对池插件目录做完整校验（支持带依赖、@scope、dsh.client Web 前端入口），
 * 并返回 `{ name, version, description, patchIds }` 供血统指纹与预览展示使用。
 */
export async function validatePoolPluginPackage({ packageDir, expectedName = null, installAnchor = null, ctx = null }) {
  const realTarget = fs.realpathSync.native(path.resolve(packageDir))
  const pkgFile = memberFile(realTarget, 'package.json')
  let pkg
  try { pkg = JSON.parse(fs.readFileSync(pkgFile, 'utf8').replace(/^\uFEFF/, '')) } catch {
    fail('INVALID_PLUGIN', '插件 package.json 损坏 / Invalid plugin package.json')
  }
  const name = typeof pkg?.name === 'string' ? pkg.name.trim() : ''
  check(validPoolPluginName(name), 'INVALID_PLUGIN', `插件包名无效或为核心保留包：${name || '(空)'} / Invalid or reserved plugin name`)
  if (expectedName) {
    check(name.toLowerCase() === String(expectedName).toLowerCase(), 'INVALID_PLUGIN', '插件包名与预期不一致 / Plugin package name mismatch')
  }
  const ver = typeof pkg.version === 'string' && VERSION_RE.test(pkg.version) ? pkg.version : ''
  check(ver, 'INVALID_PLUGIN', '插件缺少合法 semver 版本号 / Plugin missing valid semver version')
  check(object(pkg.dsh?.bundle), 'INVALID_PLUGIN', '该包未声明 dsh.bundle，不是有效的 DSH 插件 / Missing dsh.bundle declaration')

  const entry = pkg.exports == null ? (pkg.main || 'index.js') : hostEntryOf(pkg.exports['.'] ?? pkg.exports)
  check(entry, 'INVALID_PLUGIN', '插件缺少可解析的宿主入口 / Missing host entry')
  memberFile(realTarget, entry)

  if (pkg.dsh.client !== undefined) {
    const client = pkg.dsh.client
    check(object(client) && client.platform === 'web' &&
      [client.external, client.inject].every(a => a === undefined || (Array.isArray(a) && a.every(x => typeof x === 'string' && x.trim()))) &&
      (client.immediately === undefined || typeof client.immediately === 'boolean'),
    'INVALID_PLUGIN', '插件 dsh.client 前端声明无效（仅支持 web 平台） / Invalid dsh.client declaration')
    check(!client.inject?.some(n => /^@deepseek-ai\/dsh-client-(?:ui-settings-plugins|runtime|store)(?:\/client)?$/.test(n)),
      'INCOMPATIBLE', '插件依赖已被 DSH 移除的前端模块 / Plugin requires a retired DSH client module')
    const exported = pkg.exports?.['./client']
    const clientEntry = typeof exported === 'string' ? exported : exported?.default
    check(clientEntry, 'INVALID_PLUGIN', '插件声明了 dsh.client 但缺少 ./client 导出 / Missing ./client export')
    memberFile(realTarget, clientEntry)
  }

  let anchor = installAnchor
  if (!anchor) {
    try { anchor = resolveDshInstall({ ctx, installAnchor }).installAnchor } catch { anchor = null }
  }
  const boot = anchor ? await importCorePackage(anchor, '@deepseek-ai/dsh-app-boot').catch(() => null) : null
  const bundle = pkg.dsh.bundle
  if (boot) {
    try { check(!boot.evaluatePluginCompatibility(pkg), 'INCOMPATIBLE', '插件与当前 DSH 版本不兼容 / Incompatible with current DSH version') }
    catch (e) { if (e instanceof PoolPluginError) throw e; fail('INCOMPATIBLE', '插件与当前 DSH 版本不兼容 / Incompatible with current DSH version') }
    try { boot.assertBundlePlatform(bundle.platforms, process.platform) }
    catch { fail('INCOMPATIBLE', '插件不支持当前操作系统平台 / Unsupported host platform') }
    try { boot.readProfileManifest('dsh', realTarget) }
    catch { fail('INVALID_PLUGIN', '插件清单未通过官方 DSH 校验 / Plugin failed official DSH manifest validation') }
  }

  const patchFiles = Array.isArray(bundle.patch) ? bundle.patch : [bundle.patch]
  check(patchFiles.length > 0 && patchFiles.length <= 64, 'INVALID_PLUGIN', '插件缺少 cordis.patch.yml / Plugin missing cordis.patch.yml')
  const patchIds = new Set()
  let inserted = false
  for (const rel of patchFiles) {
    const patchFile = memberFile(realTarget, rel)
    check(stat(patchFile).size <= 1024 * 1024, 'INVALID_PLUGIN', '插件补丁文件超过 1 MiB / Plugin patch exceeds 1 MiB')
    let rows
    if (boot) {
      try { rows = boot.loadOverlayPatches('dsh', patchFile) } catch { fail('INVALID_PLUGIN', '插件补丁解析失败 / Invalid plugin overlay patch') }
    } else {
      const doc = parseDocument(fs.readFileSync(patchFile, 'utf8'), { logLevel: 'silent' })
      check(!doc.errors.length && !doc.warnings.length, 'INVALID_PLUGIN', '插件补丁 YAML 无效 / Invalid plugin patch YAML')
      rows = doc.toJS({ maxAliasCount: 0 })
    }
    check(Array.isArray(rows), 'INVALID_PLUGIN', '插件补丁格式无效 / Invalid plugin patch rows')
    for (const row of rows) {
      check(object(row) && Array.isArray(row.insert) && Object.keys(row).every(k => ['insert', 'before', 'after'].includes(k)),
        'INVALID_PLUGIN', '插件补丁仅允许标准 insert/before/after / Invalid patch directive')
      for (const item of row.insert) {
        check(item?.name === name && !item.group &&
          (item.id === undefined || (typeof item.id === 'string' && item.id.trim() && !patchIds.has(item.id) && !CORE_PKG.test(item.id.toLowerCase()))),
        'INVALID_PLUGIN', '插件补丁只能插入本包条目 / Patch may only insert entries for this package')
        if (item.id) patchIds.add(item.id)
        inserted = true
      }
    }
  }
  check(inserted, 'INVALID_PLUGIN', '插件补丁未声明任何插入项 / Plugin patch inserts nothing')
  return {
    name,
    version: ver,
    description: typeof pkg.description === 'string' ? pkg.description.trim().slice(0, 320) : '',
    patchIds: [...patchIds].sort(),
    hasClient: Boolean(pkg.dsh.client),
    dependencies: object(pkg.dependencies) ? Object.keys(pkg.dependencies) : [],
  }
}

function resolvePoolPluginDir(mainHome, poolId) {
  const pkgEntry = getPoolPackageEntry(mainHome, poolId)
  check(pkgEntry && pkgEntry.kind === 'plugin', 'POOL_PLUGIN_MISSING', `公共池中找不到插件包记录 (${poolId}) / Pool plugin package missing`)
  if (pkgEntry.devLink) {
    const verified = verifyPoolDevLink(mainHome, poolId)
    return {
      devLink: true,
      targetPath: verified.targetPath,
      packageDir: verified.targetPath,
      versionId: null,
      version: pkgEntry.version || 'dev',
      hash: null,
      packageName: pkgEntry.packageName || pkgEntry.name,
    }
  }
  const versionId = pkgEntry.currentVersionId
  check(versionId, 'POOL_PLUGIN_MISSING', `公共池插件缺少活跃版本 (${poolId}) / Pool plugin missing active version`)
  const verified = verifyPoolVersion(mainHome, versionId)
  const pkgName = verified.record.packageName || pkgEntry.name
  const packageDir = path.join(verified.dir, 'node_modules', ...pkgName.split('/'))
  check(stat(packageDir)?.isDirectory() && !stat(packageDir).isSymbolicLink(), 'POOL_PLUGIN_CORRUPT', `公共池插件包目录缺失 (${pkgName}) / Pool plugin package dir missing`)
  return {
    devLink: false,
    versionId,
    versionDir: verified.dir,
    packageDir,
    version: verified.record.version,
    hash: verified.hash,
    packageName: pkgName,
  }
}

function ensureJunction(linkPath, targetDir) {
  fs.mkdirSync(path.dirname(linkPath), { recursive: true })
  const existing = stat(linkPath)
  if (existing) {
    if (existing.isSymbolicLink()) {
      try {
        const cur = path.resolve(path.dirname(linkPath), fs.readlinkSync(linkPath))
        if (same(cur, targetDir)) return false
      } catch {}
      fs.unlinkSync(linkPath)
    } else {
      fail('CONFLICT', `目标空间 node_modules 中已存在非链接同名目录：${path.basename(linkPath)} / Existing directory conflict in node_modules`)
    }
  }
  fs.symlinkSync(targetDir, linkPath, process.platform === 'win32' ? 'junction' : 'dir')
  return true
}

/**
 * 在普通空间以 `shared` 档位只读联接池插件（写 `dshPoolPlugins` + junction）。
 */
export async function attachPoolPluginShared({ mainHome, spaceId, installAnchor, poolId, name }) {
  check(spaceId && spaceId !== 'main', 'FORBIDDEN', '主端不挂载池插件，请按主端官方路径安装 / Main app does not mount pool plugins')
  const resolved = resolvePoolPluginDir(mainHome, poolId)
  const pkgName = resolved.packageName || name
  await validatePoolPluginPackage({ packageDir: resolved.packageDir, expectedName: pkgName, installAnchor })

  const g = await import('./generator.js')
  const spaceHome = resolveSpaceHome(mainHome, spaceId)
  const profile = path.join(spaceHome, 'profiles', 'web')
  const file = path.join(profile, 'package.json')
  return g.withSettingLock(spaceHome, () => {
    const before = g.readSettingFile(mainHome, file)
    check(before !== null, 'PROFILE_NOT_READY', '目标空间档案未就绪 / Target workspace profile not ready')
    const { pkg } = g.preflightProfile(mainHome, spaceHome, installAnchor)
    check(object(pkg?.dependencies) && Array.isArray(pkg.dsh?.profile?.bundles), 'PROFILE_INVALID', '目标空间档案无效 / Invalid target profile')
    check(!pkg.dshWorkspacesSuspended, 'SAFE_MODE', '空间处于挂起/安全模式，未挂载 / Workspace is suspended')

    const lower = pkgName.toLowerCase()
    const existingPool = pkg.dshPoolPlugins?.[lower]
    if (!existingPool) {
      const taken = [
        ...Object.keys(pkg.dependencies || {}),
        ...(pkg.dsh?.profile?.bundles || []),
        ...Object.keys(pkg.dshPrivatePlugins || {}),
        ...Object.keys(pkg.dshOnlinePlugins || {}),
      ]
      check(!taken.some(n => n.toLowerCase() === lower), 'CONFLICT', `目标空间已安装同名插件：${pkgName} / Plugin already installed in target workspace`)
    }
    const nmLink = path.join(profile, 'node_modules', ...pkgName.split('/'))
    ensureJunction(nmLink, resolved.packageDir)

    pkg.dshPoolPlugins ??= {}
    pkg.dshPoolPlugins[lower] = resolved.devLink
      ? { poolId, devLink: true, targetPath: resolved.targetPath, version: resolved.version }
      : { poolId, versionId: resolved.versionId, version: resolved.version, hash: resolved.hash }
    pkg.dependencies[lower] = poolPluginSpec(resolved.packageDir)
    if (!pkg.dsh.profile.bundles.includes(lower)) pkg.dsh.profile.bundles.push(lower)

    g.writeProfileSnapshot(spaceHome, profile)
    g.commitSettingFiles(spaceHome, [{ file, before, after: Buffer.from(JSON.stringify(pkg, null, 2) + '\n') }])
    return {
      ok: true,
      action: 'attach-shared',
      kind: 'plugin',
      name: pkgName,
      poolId,
      version: resolved.version,
      devLink: resolved.devLink,
      needsReload: true,
      changed: true,
    }
  })
}

/**
 * 从目标空间撤下 `shared` 联接的池插件（仅移除联接与登记，不删空间自身业务数据与池包）。
 */
export async function detachPoolPluginShared({ mainHome, spaceId, installAnchor, name }) {
  if (!spaceId || spaceId === 'main') return { ok: true, removed: false, absent: true, needsReload: false }
  const g = await import('./generator.js')
  const spaceHome = resolveSpaceHome(mainHome, spaceId)
  const profile = path.join(spaceHome, 'profiles', 'web')
  const file = path.join(profile, 'package.json')
  if (!stat(file)) return { ok: true, removed: false, absent: true, needsReload: false }
  const lower = String(name || '').toLowerCase()
  return g.withSettingLock(spaceHome, () => {
    const before = g.readSettingFile(mainHome, file)
    if (before === null) return { ok: true, removed: false, absent: true, needsReload: false }
    const pkg = JSON.parse(before.toString('utf8'))
    if (!pkg?.dshPoolPlugins || !Object.hasOwn(pkg.dshPoolPlugins, lower)) {
      return { ok: true, removed: false, absent: true, needsReload: false }
    }
    dropPoolFromPkg(pkg, lower)
    const nmLink = path.join(profile, 'node_modules', ...lower.split('/'))
    if (stat(nmLink)?.isSymbolicLink()) {
      try { fs.unlinkSync(nmLink) } catch {}
    }
    g.writeProfileSnapshot(spaceHome, profile)
    g.commitSettingFiles(spaceHome, [{ file, before, after: Buffer.from(JSON.stringify(pkg, null, 2) + '\n') }])
    return { ok: true, removed: true, absent: false, needsReload: true, changed: true }
  })
}

function copyTreeNoSymlinks(srcDir, dstDir) {
  fs.mkdirSync(dstDir, { recursive: true, mode: 0o700 })
  for (const name of fs.readdirSync(srcDir)) {
    const src = path.join(srcDir, name)
    const dst = path.join(dstDir, name)
    const st = stat(src)
    check(st && !st.isSymbolicLink(), 'TAMPERED', `源目录含符号链接，拒绝复制 (${name}) / Source contains symlink`)
    if (st.isDirectory()) copyTreeNoSymlinks(src, dst)
    else if (st.isFile()) fs.copyFileSync(src, dst)
  }
}

/**
 * 以 `independent` 档位（或隔离空间默认）将池插件物理复制到目标空间独立版本目录，彻底解耦。
 * （即使池条目是 `devLink`，也强制打当时状态的物理快照副本，不把外部开发目录直接联接进隔离空间。）
 */
export async function copyPoolPluginIndependent({ mainHome, spaceId, installAnchor, poolId, name }) {
  check(spaceId && spaceId !== 'main', 'FORBIDDEN', '主端不创建池插件独立副本 / Main app does not create independent pool plugin copies')
  const resolved = resolvePoolPluginDir(mainHome, poolId)
  const pkgName = resolved.packageName || name
  const validated = await validatePoolPluginPackage({ packageDir: resolved.packageDir, expectedName: pkgName, installAnchor })

  const g = await import('./generator.js')
  const spaceHome = resolveSpaceHome(mainHome, spaceId)
  const profile = path.join(spaceHome, 'profiles', 'web')
  const file = path.join(profile, 'package.json')
  const lower = pkgName.toLowerCase()
  const versionsRoot = path.join(spaceHome, 'online-assets', 'versions')
  fs.mkdirSync(versionsRoot, { recursive: true, mode: 0o700 })
  const newUuid = randomUUID()
  const destVersionDir = path.join(versionsRoot, newUuid)

  try {
    if (resolved.devLink) {
      const destPkgDir = path.join(destVersionDir, 'node_modules', ...lower.split('/'))
      copyTreeNoSymlinks(resolved.packageDir, destPkgDir)
    } else {
      copyTreeNoSymlinks(resolved.versionDir, destVersionDir)
    }
    const destPkgDir = path.join(destVersionDir, 'node_modules', ...lower.split('/'))
    const hash = digestVersion(destVersionDir)

    return g.withSettingLock(spaceHome, () => {
      const before = g.readSettingFile(mainHome, file)
      check(before !== null, 'PROFILE_NOT_READY', '目标空间档案未就绪 / Target workspace profile not ready')
      const { pkg } = g.preflightProfile(mainHome, spaceHome, installAnchor)
      check(object(pkg?.dependencies) && Array.isArray(pkg.dsh?.profile?.bundles), 'PROFILE_INVALID', '目标空间档案无效 / Invalid target profile')
      check(!pkg.dshWorkspacesSuspended, 'SAFE_MODE', '空间处于挂起/安全模式，未安装 / Workspace is suspended')

      const taken = [
        ...Object.keys(pkg.dependencies || {}),
        ...(pkg.dsh?.profile?.bundles || []),
        ...Object.keys(pkg.dshPrivatePlugins || {}),
        ...Object.keys(pkg.dshOnlinePlugins || {}),
        ...Object.keys(pkg.dshPoolPlugins || {}),
      ]
      check(!taken.some(n => n.toLowerCase() === lower), 'CONFLICT', `目标空间已安装同名插件：${pkgName} / Plugin already installed in target workspace`)

      const nmLink = path.join(profile, 'node_modules', ...lower.split('/'))
      ensureJunction(nmLink, destPkgDir)

      pkg.dshOnlinePlugins ??= {}
      pkg.dshOnlinePlugins[lower] = { id: newUuid, version: validated.version, hash, copiedFromPool: poolId }
      pkg.dependencies[lower] = `link:../../online-assets/versions/${newUuid}/node_modules/${lower}`
      if (!pkg.dsh.profile.bundles.includes(lower)) pkg.dsh.profile.bundles.push(lower)

      g.writeProfileSnapshot(spaceHome, profile)
      g.commitSettingFiles(spaceHome, [{ file, before, after: Buffer.from(JSON.stringify(pkg, null, 2) + '\n') }])
      return {
        ok: true,
        action: 'install-independent',
        kind: 'plugin',
        name: pkgName,
        poolId,
        version: validated.version,
        versionId: newUuid,
        needsReload: true,
        changed: true,
      }
    })
  } catch (err) {
    try { safeRemoveDir(destVersionDir) } catch {}
    throw err
  }
}

export async function removePoolPluginIndependent({ mainHome, spaceId, installAnchor, name }) {
  if (!spaceId || spaceId === 'main') return { ok: true, removed: false, absent: true, needsReload: false }
  const g = await import('./generator.js')
  const spaceHome = resolveSpaceHome(mainHome, spaceId)
  const profile = path.join(spaceHome, 'profiles', 'web')
  const file = path.join(profile, 'package.json')
  if (!stat(file)) return { ok: true, removed: false, absent: true, needsReload: false }
  const lower = String(name || '').toLowerCase()
  return g.withSettingLock(spaceHome, () => {
    const before = g.readSettingFile(mainHome, file)
    if (before === null) return { ok: true, removed: false, absent: true, needsReload: false }
    const pkg = JSON.parse(before.toString('utf8'))
    const row = pkg?.dshOnlinePlugins?.[lower]
    if (!row || !row.copiedFromPool) return { ok: true, removed: false, absent: true, needsReload: false }
    delete pkg.dshOnlinePlugins[lower]
    if (!Object.keys(pkg.dshOnlinePlugins).length) delete pkg.dshOnlinePlugins
    if (pkg.dependencies) delete pkg.dependencies[lower]
    if (pkg.dsh?.profile?.bundles) pkg.dsh.profile.bundles = pkg.dsh.profile.bundles.filter(n => n !== lower)
    const nmLink = path.join(profile, 'node_modules', ...lower.split('/'))
    if (stat(nmLink)?.isSymbolicLink()) { try { fs.unlinkSync(nmLink) } catch {} }
    g.writeProfileSnapshot(spaceHome, profile)
    g.commitSettingFiles(spaceHome, [{ file, before, after: Buffer.from(JSON.stringify(pkg, null, 2) + '\n') }])
    try {
      const vDir = path.join(spaceHome, 'online-assets', 'versions', row.id)
      if (stat(vDir)) safeRemoveDir(vDir)
    } catch {}
    return { ok: true, removed: true, absent: false, needsReload: true, changed: true }
  })
}

/**
 * 严格一致性（fail-closed）启动校验（落实 B3）：
 * 空间启动或生成配置时，逐项核验 `dshPoolPlugins` 指向的池版本未丢失、未篡改，或 `devLink` 仍存在；
 * 同时若池已闲时升级到新版 `versionId`，自动平滑更新 junction 与记录。
 * 任意受损直接抛 `POOL_PLUGIN_CORRUPT` 阻断启动！
 */
export function verifyAndSyncSpacePoolPlugins({ mainHome, spaceHome, pkg }) {
  const rows = pkg?.dshPoolPlugins
  if (!object(rows) || !Object.keys(rows).length) return { ok: true, synced: false, checked: 0 }
  const profile = path.join(spaceHome, 'profiles', 'web')
  let synced = false
  let checked = 0
  for (const [name, row] of Object.entries(rows)) {
    checked++
    if (!object(row) || typeof row.poolId !== 'string') {
      fail('POOL_PLUGIN_CORRUPT', `公共池插件登记损坏 (${name})，已阻断启动；请在资源中心重新绑定或解绑 / Corrupt pool plugin entry (${name})`, { plugin: name })
    }
    const poolEntry = getPoolPackageEntry(mainHome, row.poolId)
    if (!poolEntry) {
      fail('POOL_PLUGIN_CORRUPT', `公共池插件已缺失 (${name})，已阻断启动；请在资源中心重新安装或解绑 / Pool plugin missing (${name})`, { plugin: name, poolId: row.poolId })
    }
    if (poolEntry.devLink) {
      try {
        const verified = verifyPoolDevLink(mainHome, row.poolId)
        const expectedSpec = poolPluginSpec(verified.targetPath)
        const nmLink = path.join(profile, 'node_modules', ...name.split('/'))
        ensureJunction(nmLink, verified.targetPath)
        if (pkg.dependencies?.[name] !== expectedSpec || row.targetPath !== verified.targetPath) {
          pkg.dependencies ??= {}
          pkg.dependencies[name] = expectedSpec
          row.devLink = true
          row.targetPath = verified.targetPath
          synced = true
        }
      } catch (err) {
        fail('POOL_PLUGIN_CORRUPT', `公共池开发联接插件不可用 (${name})：${err instanceof Error ? err.message : '目录缺失'}；已阻断启动 / Pool devLink plugin unavailable (${name})`, { plugin: name, poolId: row.poolId })
      }
      continue
    }
    const activeVersionId = poolEntry.currentVersionId || row.versionId
    try {
      const expectedHash = activeVersionId === row.versionId ? row.hash : null
      const verified = verifyPoolVersion(mainHome, activeVersionId, expectedHash)
      const pkgName = verified.record.packageName || name
      const targetDir = path.join(verified.dir, 'node_modules', ...pkgName.split('/'))
      if (!stat(targetDir)?.isDirectory() || stat(targetDir).isSymbolicLink()) {
        throw new Error('package dir missing')
      }
      const expectedSpec = poolPluginSpec(targetDir)
      const nmLink = path.join(profile, 'node_modules', ...name.split('/'))
      ensureJunction(nmLink, targetDir)
      if (row.versionId !== activeVersionId || row.hash !== verified.hash || pkg.dependencies?.[name] !== expectedSpec) {
        row.versionId = activeVersionId
        row.version = verified.record.version
        row.hash = verified.hash
        delete row.devLink
        delete row.targetPath
        pkg.dependencies ??= {}
        pkg.dependencies[name] = expectedSpec
        synced = true
      }
    } catch (err) {
      fail('POOL_PLUGIN_CORRUPT', `公共池插件损坏或已被篡改 (${name})：${err instanceof Error ? err.message : '校验失败'}；已按 fail-closed 策略阻断启动，请在资源中心修复、回退或解绑 / Pool plugin damaged or tampered (${name})`, { plugin: name, poolId: row.poolId })
    }
  }
  return { ok: true, synced, checked }
}
