/**
 * 公共资源池直装与独立托管统一引擎（`lib/pool-installer.js`）。
 *
 * 覆盖 D16 全部 19 项边界定案（Q1–Q9、B1–B6、C1–C4）：
 * - 全 6 类资源（plugin / mcp / skill / tool / preset / prompt）直接装入公共资源池，
 *   0 绑定存在、始终公开共享（与主界面同构）、完全脱离任何工作空间目录；
 * - 全 4 种装入途径：在线（市场/npm/MCP Registry/GitHub）、本地导入（拷贝+缺依赖联网 `--ignore-scripts` / `devLink`）、
 *   表单直填（MCP / 提示词等）、专用 AI 工具 `workspaces_pool_install`；
 * - 规范血统指纹（`lineage`）：同源走版本升级与闲时切换，同名异物返回 `LINEAGE_CONFLICT` 硬拒绝覆盖；
 * - 独立 0600 凭据（`mcp-secrets.json`，AI 仅可走盲输 `secretHandle`）+ 独立 0600 交互式 OAuth（`mcp-oauth.json`）；
 * - 脱敏池清单导出（永不含凭据、Token 或 `devLink` 本机路径）与新机预览重建。
 */
import fs from 'node:fs'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { createResourceCenter, SCOPED_PROTOCOL_PROOF } from './resource-center.js'
import { resourceId, isSensitiveText } from './resource-inventory.js'
import { writeDirectPoolSnapshot } from './center-assets.js'
import {
  lineageForNpm, lineageForHttp, lineageForCommand, lineageForGithub,
  lineageForLocalPlugin, lineageForLocalAsset, lineageForPrompt,
  lineageFromPoolEntry, compareLineage, describeLineage, checkLocalImportPathBoundary,
} from './pool-lineage.js'
import {
  getSecretSummary, setSecrets, clearSecrets, deleteSecretsForEntry,
} from './pool-secrets.js'
import {
  normalizeOAuthConfig, getOAuthStatus, startPoolOAuthLogin, revokePoolOAuth, assertOAuthUrl,
} from './pool-oauth.js'
import {
  stagePoolPackageVersion, registerPoolDevLink, getPoolPackageEntry, gcUnusedPoolVersions, ensurePoolRuntimeDir,
} from './pool-store.js'
import { validatePoolPluginPackage, validPoolPluginName } from './pool-plugin.js'
import {
  extractArchiveToTemp, copyDirClean, installLocalPackageDeps, parseMcpServersSnippet,
  collectLocalSkillFiles, collectLocalToolFile, collectLocalPresetFiles,
} from './pool-local-import.js'
import { compare, version as semver } from './hall/updates-package.js'
import { policyOf } from './instance-policy.js'
import { resolveSecretInput } from './secret-vault.js'

const ALL_KINDS = new Set(['plugin', 'mcp', 'skill', 'tool', 'preset', 'prompt'])
const ONLINE_KINDS = new Set(['plugin', 'mcp', 'skill', 'tool'])
const NPM_NAME_RE = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/
const REGISTRY_URL_RE = /^https:\/\/(?:registry\.npmjs\.org|registry\.npmmirror\.com|(?:www\.)?npmjs\.com\/package)\//i
const GITHUB_REPO_RE = /^https:\/\/github\.com\//i
const MCP_NAME_RE = /^[A-Za-z0-9_-]{1,32}$/

const plain = v => v !== null && typeof v === 'object' && !Array.isArray(v)
const normKind = k => (k === 'local_tool' ? 'tool' : k)

export class PoolInstallError extends Error {
  constructor(code, message, extra = {}) {
    super(message)
    this.code = code
    this.extra = extra
  }
}

function fail(code, message, extra = {}) {
  throw new PoolInstallError(code, message, extra)
}

function check(ok, code, message, extra) {
  if (!ok) fail(code, message, extra)
}

function normalizeMcpName(value, fallback = '') {
  const name = (typeof value === 'string' && value.trim())
    ? value.trim()
    : String(fallback || '').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32)
  check(MCP_NAME_RE.test(name) && !name.includes('__') && !name.endsWith('_') && !Object.hasOwn(Object.prototype, name),
    'INVALID_ARGUMENT', '请指定有效的 MCP 名称（1–32 位字母/数字/连字符/下划线） / Invalid MCP server name')
  return name
}

function normalizeArgs(input) {
  const arr = input == null ? [] : input
  check(Array.isArray(arr) && arr.length <= 64, 'INVALID_ARGUMENT', '启动参数必须是数组且最多 64 项 / args must be an array (max 64)')
  return arr.map(s => {
    check(typeof s === 'string' && s.length <= 1024 && !/[\x00-\x1f\x7f]/.test(s), 'INVALID_ARGUMENT', '启动参数含非法控制字符 / Invalid arg')
    check(!/\$\{|(?:token|secret|password|authorization|api[-_]?key|cookie|credential|bearer\s|basic\s)|:\/\/[^/\s:@]+:[^/\s@]+@/i.test(s),
      'SENSITIVE_ARGUMENT', '启动参数不能包含凭据、密钥或模板表达式；敏感值请存入池隔离凭据库 / Do not place secrets in args; use pool secrets instead')
    return s
  })
}

function parseNpmSpec(input, requested) {
  let source = String(input || '').trim().replace(REGISTRY_URL_RE, '').replace(/%2f/gi, '/').replace(/\/$/, '')
  if (REGISTRY_URL_RE.test(String(input || ''))) source = source.replace(/\/v\/(\d+\.\d+\.\d+[\w.+-]*)$/, '@$1')
  const tgz = source.match(/^(.+)\/-\/([^/]+)\.tgz$/)
  if (tgz) {
    const stem = `${tgz[1].split('/').at(-1)}-`
    check(tgz[2].startsWith(stem), 'INVALID_ARGUMENT', '无效的 npm 包地址 / Invalid npm tarball URL')
    source = `${tgz[1]}@${tgz[2].slice(stem.length)}`
  }
  const at = source.lastIndexOf('@')
  let ver = requested
  if (at > 0) {
    const v = source.slice(at + 1)
    check(!ver || ver === v || ver === 'latest', 'INVALID_ARGUMENT', '版本号与包地址冲突 / Version conflicts with package spec')
    ver = v
    source = source.slice(0, at)
  }
  check(NPM_NAME_RE.test(source) && source.length <= 214 && (!ver || ver === 'latest' || semver(ver)),
    'INVALID_ARGUMENT', '请输入合法的 npm 包名与可选准确版本 / Enter a valid npm package name and optional version')
  return { source, version: ver || 'latest' }
}

async function resolvePackageSource(input, requested, deps, signal) {
  const raw = String(input || '').trim()
  if (!GITHUB_REPO_RE.test(raw)) return parseNpmSpec(raw, requested)
  const m = /^https:\/\/github\.com\/([a-z0-9-]+\/[a-z0-9_.-]+?)(?:\.git)?(?:\/releases\/tag\/(v?\d+\.\d+\.\d+[a-z0-9.+-]*))?\/?$/i.exec(raw)
  check(m, 'INVALID_ARGUMENT', '请提供公开 GitHub 仓库首页或版本标签链接 / Provide a public GitHub repo or release tag URL')
  const [, repository, tag] = m
  const { sha } = await deps.getJson(`https://api.github.com/repos/${repository}/commits/${tag || 'HEAD'}`, { signal })
  check(/^[a-f0-9]{40}$/.test(sha), 'INVALID_SOURCE', '无法解析 GitHub 提交号 / Could not resolve GitHub commit')
  const manifest = await deps.getJson(`https://raw.githubusercontent.com/${repository}/${sha}/package.json`, { signal, maxBytes: 1024 * 1024 })
  check(typeof manifest?.name === 'string' && NPM_NAME_RE.test(manifest.name), 'INVALID_SOURCE', '仓库根目录缺少有效 npm 包名 / No npm package name at repository root')
  const targetVer = tag?.replace(/^v/, '')
  check(!targetVer || ((!requested || requested === targetVer) && manifest.version === targetVer), 'INVALID_SOURCE', '标签版本与 package.json 不一致 / Tag version mismatch')
  return { ...parseNpmSpec(manifest.name, targetVer || requested), repository }
}

async function defaultDeps() {
  const [net, git, npm, conn] = await Promise.all([
    import('./online-net.js'),
    import('./online-git.js'),
    import('./online-npm.js'),
    import('./connector-actions.js'),
  ])
  return {
    getJson: net.getJson,
    searchMarket: net.searchMarket,
    npmInfo: net.npmInfo,
    npmVersions: net.npmVersions,
    searchGithub: git.searchGithub,
    previewGithub: git.previewGithub,
    downloadGithub: git.downloadGithub,
    stageNpm: npm.stageNpm,
    inspectNpm: npm.inspectNpm,
    probeScopedProtocol: conn.probeScopedProtocol,
  }
}

function hiddenSpacesOf(registry) {
  const out = []
  try {
    const list = typeof registry?.list === 'function' ? registry.list({ includeArchived: true }) : []
    for (const rec of Array.isArray(list) ? list : []) {
      if (!rec?.id) continue
      try { if (policyOf(rec).inbound === 'hidden') out.push(rec.id) } catch {}
    }
  } catch {}
  return out
}

function collectReferencedVersionIds(center) {
  const keep = new Set()
  try {
    const list = center.internal?.poolList?.() || []
    for (const entry of list) {
      if (entry?.payload?.poolPackage?.versionId) keep.add(entry.payload.poolPackage.versionId)
      if (entry?.pendingUpdate?.payload?.poolPackage?.versionId) keep.add(entry.pendingUpdate.payload.poolPackage.versionId)
      for (const v of Array.isArray(entry?.versions) ? entry.versions : []) {
        if (v?.payload?.poolPackage?.versionId) keep.add(v.payload.poolPackage.versionId)
      }
    }
  } catch {}
  return keep
}

function buildLineageConflictError(existingEntry, cmp) {
  const id = existingEntry.id
  return new PoolInstallError(
    'LINEAGE_CONFLICT',
    `公共池中已存在同名但来源不同的资源“${existingEntry.name}”（同名异物），已拒绝覆盖。请换一个新名称安装，或先解绑并移除旧条目后再安装。 / A different resource named "${existingEntry.name}" already exists in the pool. Rename the new entry, or unbind and remove the existing entry first.`,
    {
      id,
      kind: existingEntry.kind,
      name: existingEntry.name,
      existing: {
        version: existingEntry.version || '',
        lineage: cmp.existing,
        summary: describeLineage(cmp.existing),
      },
      incoming: {
        lineage: cmp.incoming,
        summary: describeLineage(cmp.incoming),
      },
      options: ['rename', 'unbind_and_remove_first'],
    },
  )
}

function callerKey(ctx) {
  const sid = ctx?.sessionId || ctx?.agent?.session?.id || ctx?.agent?.session?.header?.id
  return sid ? `session:${sid}` : (ctx?.caller || 'hall')
}

export function createPoolInstaller(env = {}) {
  const mainHome = typeof env.mainHome === 'string' && env.mainHome.trim() ? path.resolve(env.mainHome) : ''
  const registry = env.registry || null
  const hostManager = env.hostManager || null
  const installAnchor = env.installAnchor || null
  const center = env.center || (mainHome ? createResourceCenter({ registry, mainHome, installAnchor, hostManager }) : null)
  const loadDeps = typeof env.loadDeps === 'function' ? env.loadDeps : defaultDeps
  let depsPromise = null
  const getDeps = () => (depsPromise ??= Promise.resolve(loadDeps()))
  const previews = new Map()

  function prunePreviews() {
    const t = Date.now()
    for (const [k, v] of previews) if (v.expiresAt <= t) previews.delete(k)
  }

  function existingEntryOf(kind, name) {
    const id = resourceId('pool', kind, name)
    return center?.internal?.getPoolEntry?.(id) || null
  }

  function assertLineageCompatible(kind, name, incomingLineage) {
    const existing = existingEntryOf(kind, name)
    const cmp = compareLineage(existing, incomingLineage)
    if (!cmp.match) throw buildLineageConflictError(existing, cmp)
    return { existing, cmp }
  }

  async function search(input = {}, ctx = {}) {
    const kind = normKind(input.kind)
    check(ONLINE_KINDS.has(kind), 'INVALID_ARGUMENT', '在线搜索仅支持 plugin / mcp / skill / tool / Online search supports plugin, mcp, skill and tool')
    const deps = await getDeps()
    const opts = { signal: ctx.signal }
    if (kind === 'skill' || kind === 'tool') {
      return await deps.searchGithub({
        kind: kind === 'tool' ? 'local_tool' : 'skill',
        source: input.source,
        path: input.path || '',
        query: input.query || '',
        version: input.version,
        page: input.page || 1,
      }, opts)
    }
    return await deps.searchMarket({
      kind,
      query: input.query || '',
      page: input.page || 1,
      lang: input.lang,
    }, opts)
  }

  async function versions(input = {}, ctx = {}) {
    const kind = normKind(input.kind)
    check(kind === 'plugin' || kind === 'mcp', 'INVALID_ARGUMENT', '仅 npm 类型的插件和 MCP 支持查询版本清单 / Only npm plugins and MCPs support version listing')
    check(typeof input.source === 'string' && input.source.trim(), 'INVALID_ARGUMENT', '请提供 npm 包名或仓库地址 / Provide npm package name or repo URL')
    const deps = await getDeps()
    const spec = await resolvePackageSource(input.source, undefined, deps, ctx.signal)
    return { source: spec.source, versions: await deps.npmVersions(spec.source, { signal: ctx.signal }) }
  }

  /**
   * 在线安装预览：拉取真实元数据、计算血统并检测同名异物冲突、签发 10 分钟一次性 token。
   */
  async function preview(input = {}, ctx = {}) {
    prunePreviews()
    const kind = normKind(input.kind)
    check(ONLINE_KINDS.has(kind), 'INVALID_ARGUMENT', '在线预览仅支持 plugin / mcp / skill / tool')
    check(typeof input.source === 'string' && input.source.trim(), 'INVALID_ARGUMENT', '请提供在线来源 / Provide online source')
    const deps = await getDeps()
    const opts = { signal: ctx.signal }

    let plan
    let lineage
    if (kind === 'skill' || kind === 'tool') {
      const gh = await deps.previewGithub({
        kind: kind === 'tool' ? 'local_tool' : 'skill',
        source: input.source,
        path: input.path || '',
        version: input.version,
        name: input.name,
      }, opts)
      plan = {
        kind,
        sourceType: 'github',
        name: gh.name,
        source: gh.source,
        path: gh.path,
        version: gh.version,
        ref: gh.ref,
        integrity: gh.integrity,
        fileCount: gh.fileCount,
        description: gh.description || '',
        warnings: Array.isArray(gh.warnings) ? gh.warnings : [],
      }
      lineage = lineageForGithub({ source: gh.source, path: gh.path, kind })
    } else if (kind === 'mcp' && /^https?:\/\//i.test(input.source.trim()) && !REGISTRY_URL_RE.test(input.source.trim()) && !GITHUB_REPO_RE.test(input.source.trim())) {
      const u = assertOAuthUrl(input.source.trim())
      check(!u.search && !u.hash, 'INVALID_ARGUMENT', '远程 MCP 地址不能含查询参数或片段 / Remote MCP URL must not contain query or hash')
      const name = normalizeMcpName(input.name, u.hostname)
      const oauth = normalizeOAuthConfig(input.oauth)
      plan = {
        kind: 'mcp',
        sourceType: 'remote-http',
        name,
        source: u.href,
        version: typeof input.version === 'string' && input.version.trim() ? input.version.trim() : 'remote',
        transport: 'streamable-http',
        description: typeof input.description === 'string' ? input.description.trim().slice(0, 320) : u.hostname,
        oauth,
        scopedProtocol: input.scopedProtocol === true,
        warnings: oauth ? ['启用了 OAuth：入池后需由用户本人打开浏览器完成登录授权 / OAuth enabled: user sign-in via browser is required after adding to pool'] : [],
      }
      lineage = lineageForHttp({ url: u.href, kind: 'mcp' })
    } else {
      const spec = await resolvePackageSource(input.source, input.version, deps, ctx.signal)
      if (kind === 'plugin') {
        check(validPoolPluginName(spec.source), 'INVALID_ARGUMENT', '不允许安装核心插件包或非法包名 / Core or invalid plugin package name')
      }
      const info = await deps.npmInfo(spec.source, spec.version, opts)
      check(info?.source === spec.source && semver(info.version) && info.integrity && info.tarball, 'INVALID_SOURCE', 'npm 元数据校验失败 / Invalid npm metadata')
      if (spec.repository) {
        check(spec.repository.toLowerCase() === info.repository?.toLowerCase(), 'INVALID_SOURCE', 'npm 未声明同一 GitHub 仓库，请核实来源 / npm repository does not match GitHub source')
      }
      const warnings = []
      if (kind === 'plugin') {
        check(info.dsh?.bundle?.patch, 'INVALID_PLUGIN', '该 npm 包未声明 DSH 插件组合包（dsh.bundle.patch） / Not a DSH plugin bundle')
        plan = {
          kind: 'plugin',
          sourceType: 'npm',
          name: info.source,
          packageName: info.source,
          source: info.source,
          version: info.version,
          description: info.description || '',
          integrity: info.integrity,
          registry: info.registry,
          tarball: info.tarball,
          dependencies: info.dependencies || 0,
          engines: info.engines,
          repository: spec.repository || info.repository || '',
          warnings,
        }
        lineage = lineageForNpm({ registry: info.registry, packageName: info.source, kind: 'plugin', repository: plan.repository })
      } else {
        check(Array.isArray(info.bins) && info.bins.length > 0, 'INVALID_SOURCE', '此 npm 包没有声明可执行入口（bin） / No executable bin declared by this npm package')
        const name = normalizeMcpName(input.name, info.source.split('/').at(-1))
        const args = normalizeArgs(input.args)
        const bin = input.bin ? (check(info.bins.includes(input.bin), 'INVALID_ARGUMENT', '启动入口 bin 不匹配 / Selected bin does not match package'), input.bin) : (info.bins.length === 1 ? info.bins[0] : null)
        plan = {
          kind: 'mcp',
          sourceType: 'npm',
          name,
          packageName: info.source,
          source: info.source,
          version: info.version,
          description: info.description || '',
          integrity: info.integrity,
          registry: info.registry,
          tarball: info.tarball,
          bins: info.bins,
          bin,
          args,
          transport: 'stdio',
          cwd: typeof input.cwd === 'string' && input.cwd.trim() ? input.cwd.trim() : '',
          scopedProtocol: input.scopedProtocol === true,
          repository: spec.repository || info.repository || '',
          warnings,
        }
        lineage = lineageForNpm({ registry: info.registry, packageName: info.source, kind: 'mcp', transport: 'stdio', repository: plan.repository })
      }
    }

    const { existing, cmp } = assertLineageCompatible(kind, plan.name, lineage)
    if (existing && plan.sourceType === 'npm' && semver(existing.version) && semver(plan.version)) {
      if (compare(plan.version, existing.version) < 0) {
        plan.warnings.push(`所选版本 (${plan.version}) 低于池中当前版本 (${existing.version}) / Selected version is older than current pool version`)
      }
    }
    if (plan.kind === 'mcp' && plan.sourceType === 'npm' && !plan.bin) {
      return {
        ok: true,
        preview: { ...plan, lineageSummary: describeLineage(lineage) },
        lineageCheck: { relation: cmp.relation, existingVersion: existing?.version || null },
        token: null,
        needsBinSelection: true,
      }
    }
    while (previews.size >= 64) previews.delete(previews.keys().next().value)
    const token = randomBytes(24).toString('hex')
    previews.set(token, {
      caller: callerKey(ctx),
      plan,
      lineage,
      relation: cmp.relation,
      expiresAt: Date.now() + 10 * 60 * 1000,
    })
    return {
      ok: true,
      preview: { ...plan, lineageSummary: describeLineage(lineage) },
      lineageCheck: { relation: cmp.relation, existingVersion: existing?.version || null },
      token,
      isUpdate: Boolean(existing),
    }
  }

  /**
   * 消费一次性 preview token 将在线资源安装或升级进公共资源池。
   */
  async function installFromPreview(input = {}, ctx = {}) {
    prunePreviews()
    const token = typeof input.token === 'string' ? input.token : ''
    const ticket = previews.get(token)
    check(ticket && ticket.caller === callerKey(ctx) && ticket.expiresAt > Date.now(),
      'INVALID_TOKEN', '预览令牌已过期或会话不匹配，请重新预览 / Preview token expired or mismatched; preview again')
    previews.delete(token)
    const { plan, lineage } = ticket
    assertLineageCompatible(plan.kind, plan.name, lineage)

    const deps = await getDeps()
    const id = resourceId('pool', plan.kind, plan.name)

    if (plan.sourceType === 'github') {
      const downloaded = await deps.downloadGithub({
        kind: plan.kind === 'tool' ? 'local_tool' : 'skill',
        source: plan.source,
        path: plan.path,
        version: plan.version,
        ref: plan.ref,
        name: plan.name,
        integrity: plan.integrity,
      }, { signal: ctx.signal })
      const files = plan.kind === 'tool'
        ? new Map([['tool.mjs', Buffer.from(downloaded.code, 'utf8')]])
        : new Map([['SKILL.md', Buffer.from(downloaded.content, 'utf8')], ...Object.entries(downloaded.resources || {})])
      const snap = writeDirectPoolSnapshot({
        mainHome,
        kind: plan.kind,
        name: plan.name,
        version: plan.version.slice(0, 12),
        description: plan.description || '',
        files,
      })
      const published = center.apply({
        action: 'publish',
        managedBy: 'pool-install',
        visibility: 'public',
        lineage,
        resource: {
          kind: plan.kind,
          name: plan.name,
          version: plan.version.slice(0, 12),
          description: snap.description || plan.description || '',
          managedBy: 'pool-install',
          devLink: false,
          poolId: snap.poolId,
          snapshotId: snap.snapshotId,
          digest: snap.digest,
          asset: snap.asset,
          payload: { sourceMeta: { sourceType: 'github', source: plan.source, path: plan.path, ref: plan.ref, commit: plan.version, integrity: plan.integrity } },
        },
      })
      check(published?.ok === true, published?.code || 'STORAGE_ERROR', published?.error || '写入资源池失败')
      return { ok: true, action: ticket.relation === 'new' ? 'install' : 'update', id, ...published }
    }

    if (plan.sourceType === 'remote-http') {
      const mcpConfig = {
        serverName: plan.name,
        transport: 'streamable-http',
        url: plan.source,
        ...(plan.oauth ? { oauth: plan.oauth } : {}),
      }
      const applyInput = {
        action: 'publish',
        managedBy: 'pool-install',
        visibility: 'public',
        lineage,
        resource: {
          kind: 'mcp',
          name: plan.name,
          version: plan.version,
          description: plan.description || '',
          managedBy: 'pool-install',
          devLink: false,
          mcpConfig,
          payload: {
            explicitConfig: true,
            mcpConfig,
            ...(plan.oauth ? { oauth: plan.oauth } : {}),
            sourceMeta: { sourceType: 'remote-http', url: plan.source },
          },
        },
      }
      if (plan.scopedProtocol === true) {
        const probe = await deps.probeScopedProtocol({ mainHome, installAnchor, registry, center }, plan.name, mcpConfig)
        check(probe?.ok === true && probe?.declared === true, probe?.code || 'SCOPED_UNSUPPORTED', probe?.error || '服务端未声明 dsh/instance-scope v1')
        applyInput[SCOPED_PROTOCOL_PROOF] = true
      }
      const published = center.apply(applyInput)
      check(published?.ok === true, published?.code || 'STORAGE_ERROR', published?.error || '写入资源池失败')
      return {
        ok: true,
        action: ticket.relation === 'new' ? 'install' : 'update',
        id,
        oauthRequired: Boolean(plan.oauth),
        ...published,
      }
    }

    // npm plugin 或 npm MCP：先独立 stage 到 resource-pool/versions/<uuid>
    const staged = await stagePoolPackageVersion({
      mainHome,
      entryId: id,
      kind: plan.kind,
      name: plan.name,
      version: plan.version,
      packageName: plan.packageName,
      bin: plan.bin || null,
      args: plan.args || [],
      sourceMeta: {
        sourceType: 'npm',
        source: plan.source,
        registry: plan.registry,
        tarball: plan.tarball,
        integrity: plan.integrity,
        repository: plan.repository || '',
      },
      async stageFn(dir) {
        const { packageDir } = await deps.stageNpm({
          source: plan.source,
          version: plan.version,
          integrity: plan.integrity,
          registry: plan.registry,
          tarball: plan.tarball,
        }, dir, { signal: ctx.signal })
        if (plan.kind === 'plugin') {
          await validatePoolPluginPackage({ packageDir, expectedName: plan.packageName, installAnchor, ctx: env.ctx })
        } else {
          const inspected = deps.inspectNpm({
            source: plan.source,
            version: plan.version,
            integrity: plan.integrity,
            registry: plan.registry,
            tarball: plan.tarball,
          }, dir)
          check(Object.hasOwn(inspected.binPaths || {}, plan.bin), 'INVALID_SOURCE', 'npm MCP 启动入口校验失败 / Missing MCP bin')
        }
        return { packageName: plan.packageName, bin: plan.bin || null, args: plan.args || [] }
      },
    })

    const applyInput = {
      action: 'publish',
      managedBy: 'pool-install',
      visibility: 'public',
      lineage,
      resource: {
        kind: plan.kind,
        name: plan.name,
        version: plan.version,
        description: plan.description || '',
        managedBy: 'pool-install',
        devLink: false,
        digest: staged.hash,
        payload: {
          explicitConfig: plan.kind === 'mcp',
          poolPackage: {
            kind: plan.kind,
            source: 'npm',
            versionId: staged.versionId,
            packageName: plan.packageName,
            hash: staged.hash,
            ...(plan.kind === 'mcp' ? { bin: plan.bin, args: plan.args || [], transport: 'stdio', ...(plan.cwd ? { cwd: plan.cwd } : {}) } : {}),
          },
          sourceMeta: staged.sourceMeta,
        },
      },
    }
    if (plan.kind === 'mcp' && plan.scopedProtocol === true) {
      const inspected = deps.inspectNpm({
        source: plan.source, version: plan.version, integrity: plan.integrity, registry: plan.registry, tarball: plan.tarball,
      }, staged.dir)
      const probeCfg = {
        serverName: plan.name,
        transport: 'stdio',
        command: inspected.node,
        args: [inspected.binPaths[plan.bin], ...(plan.args || [])],
        cwd: plan.cwd || ensurePoolRuntimeDir(mainHome, plan.name),
      }
      const probe = await deps.probeScopedProtocol({ mainHome, installAnchor, registry, center }, plan.name, probeCfg)
      check(probe?.ok === true && probe?.declared === true, probe?.code || 'SCOPED_UNSUPPORTED', probe?.error || '服务端未声明 dsh/instance-scope v1')
      applyInput[SCOPED_PROTOCOL_PROOF] = true
    }

    const published = center.apply(applyInput)
    check(published?.ok === true, published?.code || 'STORAGE_ERROR', published?.error || '写入资源池失败')
    try { gcUnusedPoolVersions(mainHome, collectReferencedVersionIds(center)) } catch {}
    return {
      ok: true,
      action: ticket.relation === 'new' ? 'install' : 'update',
      id,
      versionId: staged.versionId,
      ...published,
    }
  }

  /**
   * 本地导入（物理拷贝默认 / devLink 只读开发联接可选），覆盖全 6 类资源。
   */
  async function importLocal(input = {}, ctx = {}) {
    const kind = normKind(input.kind)
    check(ALL_KINDS.has(kind), 'INVALID_ARGUMENT', '不支持的资源类型 / Unsupported resource kind')
    const mode = input.mode === 'devLink' ? 'devLink' : 'copy'
    const hiddenSpaceIds = hiddenSpacesOf(registry)

    // 1. 提示词本地导入（prompts.json 或正文）
    if (kind === 'prompt') {
      check(mode !== 'devLink', 'INVALID_ARGUMENT', '提示词不支持 devLink，请直接导入正文 / Prompts do not use devLink')
      if (typeof input.paste === 'string' && input.paste.trim()) {
        return definePrompt({ name: input.name, text: input.paste, version: input.version, description: input.description })
      }
      const bound = checkLocalImportPathBoundary(input.localPath, { mainHome, hiddenSpaceIds })
      check(!bound.forbidden, 'FORBIDDEN_PATH', bound.reason)
      const doc = JSON.parse(fs.readFileSync(bound.realPath, 'utf8').replace(/^\uFEFF/, ''))
      const list = Array.isArray(doc?.items) ? doc.items : (Array.isArray(doc) ? doc : [])
      check(list.length > 0, 'INVALID_ARGUMENT', '提示词文件中没有有效条目 / No valid prompt items found')
      const targetName = typeof input.name === 'string' && input.name.trim() ? input.name.trim() : null
      const selected = targetName
        ? list.filter(it => (it?.name || it?.title) === targetName)
        : list.slice(0, 50)
      check(selected.length > 0, 'NOT_FOUND', '未在文件中找到指定名称的提示词 / Named prompt not found in file')
      const results = []
      for (const it of selected) {
        const pName = String(it.name || it.title || `prompt-${it.n || results.length + 1}`).trim()
        const res = definePrompt({ name: pName, text: String(it.text || ''), version: input.version, description: input.description })
        results.push(res)
      }
      return results.length === 1 ? results[0] : { ok: true, action: 'import_local', kind: 'prompt', count: results.length, items: results }
    }

    // 2. 技能 / 轻量工具 / 预设
    if (kind === 'skill' || kind === 'tool' || kind === 'preset') {
      if (mode === 'devLink') {
        const bound = checkLocalImportPathBoundary(input.localPath, { mainHome, hiddenSpaceIds })
        check(!bound.forbidden, 'FORBIDDEN_PATH', bound.reason)
        const collected = kind === 'skill'
          ? collectLocalSkillFiles({ localPath: bound.realPath, mainHome, hiddenSpaceIds })
          : (kind === 'tool'
            ? collectLocalToolFile({ localPath: bound.realPath, name: input.name, mainHome, hiddenSpaceIds })
            : collectLocalPresetFiles({ localPath: bound.realPath, name: input.name, mainHome, hiddenSpaceIds }))
        const lineage = lineageForLocalAsset({ kind, sourcePath: bound.realPath, name: collected.name, mode: 'devLink' })
        assertLineageCompatible(kind, collected.name, lineage)
        const snap = writeDirectPoolSnapshot({
          mainHome,
          kind,
          name: collected.name,
          version: input.version || 'dev',
          description: input.description || collected.description || '',
          files: collected.files,
        })
        const id = resourceId('pool', kind, collected.name)
        registerPoolDevLink({
          mainHome,
          entryId: id,
          kind,
          name: collected.name,
          version: input.version || 'dev',
          targetDir: bound.realPath,
          hiddenSpaceIds,
          sourceMeta: { sourceType: 'devLink' },
        })
        const published = center.apply({
          action: 'publish',
          managedBy: 'pool-install',
          visibility: 'public',
          lineage,
          resource: {
            kind,
            name: collected.name,
            version: input.version || 'dev',
            description: snap.description || input.description || '',
            managedBy: 'pool-install',
            devLink: true,
            poolId: snap.poolId,
            snapshotId: snap.snapshotId,
            digest: snap.digest,
            asset: snap.asset,
            payload: { devLink: true, sourceMeta: { sourceType: 'devLink' } },
          },
        })
        check(published?.ok === true, published?.code || 'STORAGE_ERROR', published?.error || '登记开发联接失败')
        return { ok: true, action: 'import_local', mode: 'devLink', id, ...published }
      }

      const collected = kind === 'skill'
        ? collectLocalSkillFiles({ localPath: input.localPath, paste: input.paste, mainHome, hiddenSpaceIds })
        : (kind === 'tool'
          ? collectLocalToolFile({ localPath: input.localPath, paste: input.paste, name: input.name, mainHome, hiddenSpaceIds })
          : collectLocalPresetFiles({ localPath: input.localPath, paste: input.paste, name: input.name, filename: input.filename, mainHome, hiddenSpaceIds }))
      const lineage = lineageForLocalAsset({ kind, sourcePath: input.localPath || '', name: collected.name, paste: Boolean(input.paste), mode: 'copy' })
      assertLineageCompatible(kind, collected.name, lineage)
      const snap = writeDirectPoolSnapshot({
        mainHome,
        kind,
        name: collected.name,
        version: input.version || '',
        description: input.description || collected.description || '',
        files: collected.files,
      })
      const id = resourceId('pool', kind, collected.name)
      const published = center.apply({
        action: 'publish',
        managedBy: 'pool-install',
        visibility: 'public',
        lineage,
        resource: {
          kind,
          name: collected.name,
          version: snap.version,
          description: snap.description || input.description || '',
          managedBy: 'pool-install',
          devLink: false,
          poolId: snap.poolId,
          snapshotId: snap.snapshotId,
          digest: snap.digest,
          asset: snap.asset,
          payload: { sourceMeta: { sourceType: input.paste ? 'paste' : 'local-copy' } },
        },
      })
      check(published?.ok === true, published?.code || 'STORAGE_ERROR', published?.error || '写入资源池失败')
      return { ok: true, action: 'import_local', mode: 'copy', id, ...published }
    }

    // 3. 本地插件（目录 / .tgz / .zip / devLink）
    if (kind === 'plugin') {
      const bound = checkLocalImportPathBoundary(input.localPath, { mainHome, hiddenSpaceIds })
      check(!bound.forbidden, 'FORBIDDEN_PATH', bound.reason)
      const real = bound.realPath
      const st = fs.lstatSync(real)

      if (mode === 'devLink') {
        check(st.isDirectory(), 'INVALID_ARGUMENT', '插件开发联接模式须指向插件目录 / Plugin devLink requires a directory')
        const info = await validatePoolPluginPackage({ packageDir: real, expectedName: input.name || null, installAnchor, ctx: env.ctx })
        const lineage = lineageForLocalPlugin({ packageName: info.name, patchIds: info.patchIds, mode: 'devLink' })
        assertLineageCompatible('plugin', info.name, lineage)
        const id = resourceId('pool', 'plugin', info.name)
        registerPoolDevLink({
          mainHome,
          entryId: id,
          kind: 'plugin',
          name: info.name,
          packageName: info.name,
          version: info.version,
          targetDir: real,
          hiddenSpaceIds,
          sourceMeta: { sourceType: 'devLink', patchIds: info.patchIds },
        })
        const published = center.apply({
          action: 'publish',
          managedBy: 'pool-install',
          visibility: 'public',
          lineage,
          resource: {
            kind: 'plugin',
            name: info.name,
            version: info.version,
            description: input.description || info.description || '',
            managedBy: 'pool-install',
            devLink: true,
            payload: { devLink: true, poolPackage: { kind: 'plugin', packageName: info.name, devLink: true }, sourceMeta: { sourceType: 'devLink' } },
          },
        })
        check(published?.ok === true, published?.code || 'STORAGE_ERROR', published?.error || '登记插件开发联接失败')
        return { ok: true, action: 'import_local', mode: 'devLink', id, ...published }
      }

      let extracted = null
      let sourceDir = real
      if (st.isFile()) {
        extracted = extractArchiveToTemp(real)
        sourceDir = extracted.contentDir
      }
      try {
        const info = await validatePoolPluginPackage({ packageDir: sourceDir, expectedName: input.name || null, installAnchor, ctx: env.ctx })
        const lineage = lineageForLocalPlugin({ packageName: info.name, patchIds: info.patchIds, mode: 'copy' })
        assertLineageCompatible('plugin', info.name, lineage)
        const id = resourceId('pool', 'plugin', info.name)
        const needsDeps = info.dependencies.length > 0 && !fs.existsSync(path.join(sourceDir, 'node_modules'))
        if (needsDeps && input.installDeps !== true) {
          return {
            ok: false,
            code: 'NEEDS_DEPS_CONFIRMATION',
            error: `本地插件 "${info.name}" 声明了 ${info.dependencies.length} 个第三方依赖但目录缺少 node_modules；请确认允许池执行 npm install --ignore-scripts 补齐依赖 / Local plugin declares dependencies without node_modules; confirm installDeps:true to resolve via npm --ignore-scripts`,
            dependencies: info.dependencies,
            name: info.name,
            version: info.version,
          }
        }
        const staged = await stagePoolPackageVersion({
          mainHome,
          entryId: id,
          kind: 'plugin',
          name: info.name,
          version: info.version,
          packageName: info.name,
          sourceMeta: { sourceType: 'local-copy', patchIds: info.patchIds },
          async stageFn(dir) {
            const destPkg = path.join(dir, 'node_modules', ...info.name.split('/'))
            copyDirClean(sourceDir, destPkg)
            if (needsDeps && input.installDeps === true) {
              await installLocalPackageDeps(destPkg, { signal: ctx.signal })
            }
            await validatePoolPluginPackage({ packageDir: destPkg, expectedName: info.name, installAnchor, ctx: env.ctx })
            return { packageName: info.name }
          },
        })
        const published = center.apply({
          action: 'publish',
          managedBy: 'pool-install',
          visibility: 'public',
          lineage,
          resource: {
            kind: 'plugin',
            name: info.name,
            version: info.version,
            description: input.description || info.description || '',
            managedBy: 'pool-install',
            devLink: false,
            digest: staged.hash,
            payload: {
              poolPackage: { kind: 'plugin', source: 'local-copy', versionId: staged.versionId, packageName: info.name, hash: staged.hash },
              sourceMeta: staged.sourceMeta,
            },
          },
        })
        check(published?.ok === true, published?.code || 'STORAGE_ERROR', published?.error || '写入资源池失败')
        try { gcUnusedPoolVersions(mainHome, collectReferencedVersionIds(center)) } catch {}
        return { ok: true, action: 'import_local', mode: 'copy', id, versionId: staged.versionId, ...published }
      } finally {
        extracted?.cleanup?.()
      }
    }

    // 4. 本地 MCP（粘贴 mcpServers JSON 或本地 .tgz / 目录）
    if (kind === 'mcp') {
      if (typeof input.paste === 'string' && input.paste.trim()) {
        const parsedList = parseMcpServersSnippet(input.paste)
        const results = []
        for (const item of parsedList) {
          const res = await defineMcp({
            name: item.name,
            version: input.version || '1.0.0',
            description: input.description || '',
            transport: item.config.transport,
            command: item.config.command,
            args: item.config.args,
            url: item.config.url,
            cwd: item.config.cwd,
            oauth: item.config.oauth,
          }, ctx)
          results.push({
            ...res,
            detectedEnvKeys: item.detectedEnvKeys,
            detectedHeaderKeys: item.detectedHeaderKeys,
            ...(item.detectedEnvKeys.length || item.detectedHeaderKeys.length
              ? { secretNotice: '已自动剥离 JSON 中的 env/headers，请通过池凭据管理区或盲输保险箱单独录入 / Stripped env/headers from JSON; enter them via Pool Secrets or Secret Vault' }
              : {}),
          })
        }
        return results.length === 1 ? results[0] : { ok: true, action: 'import_local', kind: 'mcp', count: results.length, items: results }
      }

      const bound = checkLocalImportPathBoundary(input.localPath, { mainHome, hiddenSpaceIds })
      check(!bound.forbidden, 'FORBIDDEN_PATH', bound.reason)
      const real = bound.realPath
      const st = fs.lstatSync(real)
      let extracted = null
      let sourceDir = real
      if (st.isFile()) {
        extracted = extractArchiveToTemp(real)
        sourceDir = extracted.contentDir
      }
      try {
        const pkgFile = path.join(sourceDir, 'package.json')
        check(fs.existsSync(pkgFile), 'INVALID_SOURCE', '本地 MCP 包缺少 package.json / Local MCP package missing package.json')
        const pkg = JSON.parse(fs.readFileSync(pkgFile, 'utf8').replace(/^\uFEFF/, ''))
        const pkgName = String(pkg.name || '').trim()
        check(NPM_NAME_RE.test(pkgName), 'INVALID_SOURCE', '本地 MCP package.json 包名无效')
        const bins = typeof pkg.bin === 'string'
          ? { [pkgName.split('/').at(-1)]: pkg.bin }
          : (plain(pkg.bin) ? pkg.bin : {})
        const binKeys = Object.keys(bins)
        check(binKeys.length > 0, 'INVALID_SOURCE', '本地 MCP 包未声明 bin 入口 / Local MCP package has no bin entry')
        const bin = input.bin ? (check(binKeys.includes(input.bin), 'INVALID_ARGUMENT', '指定的 bin 入口不存在'), input.bin) : binKeys[0]
        const name = normalizeMcpName(input.name, pkgName.split('/').at(-1))
        const args = normalizeArgs(input.args)
        const lineage = lineageForNpm({ registry: 'local', packageName: pkgName, kind: 'mcp', transport: 'stdio' })
        assertLineageCompatible('mcp', name, lineage)
        const id = resourceId('pool', 'mcp', name)
        const ver = typeof pkg.version === 'string' && pkg.version ? pkg.version : '1.0.0'

        if (mode === 'devLink') {
          check(st.isDirectory(), 'INVALID_ARGUMENT', 'MCP devLink 须指向本地目录')
          const entryFile = path.resolve(sourceDir, bins[bin])
          check(fs.existsSync(entryFile), 'INVALID_SOURCE', 'MCP bin 入口文件不存在')
          registerPoolDevLink({
            mainHome, entryId: id, kind: 'mcp', name, packageName: pkgName, version: ver, targetDir: real, hiddenSpaceIds,
            sourceMeta: { sourceType: 'devLink', bin },
          })
          const mcpConfig = { serverName: name, transport: 'stdio', command: process.execPath, args: [entryFile, ...args], cwd: input.cwd || real }
          const published = center.apply({
            action: 'publish', managedBy: 'pool-install', visibility: 'public', lineage,
            resource: {
              kind: 'mcp', name, version: ver, description: input.description || pkg.description || '',
              managedBy: 'pool-install', devLink: true, mcpConfig,
              payload: { explicitConfig: true, devLink: true, mcpConfig, sourceMeta: { sourceType: 'devLink' } },
            },
          })
          check(published?.ok === true, published?.code || 'STORAGE_ERROR', published?.error || '登记 MCP 开发联接失败')
          return { ok: true, action: 'import_local', mode: 'devLink', id, ...published }
        }

        const depsCount = plain(pkg.dependencies) ? Object.keys(pkg.dependencies).length : 0
        const needsDeps = depsCount > 0 && !fs.existsSync(path.join(sourceDir, 'node_modules'))
        if (needsDeps && input.installDeps !== true) {
          return {
            ok: false,
            code: 'NEEDS_DEPS_CONFIRMATION',
            error: `本地 MCP "${pkgName}" 声明了 ${depsCount} 个第三方依赖但目录缺少 node_modules；请确认 installDeps:true 补齐依赖`,
            dependencies: Object.keys(pkg.dependencies),
            name, version: ver,
          }
        }
        const staged = await stagePoolPackageVersion({
          mainHome, entryId: id, kind: 'mcp', name, version: ver, packageName: pkgName, bin, args,
          sourceMeta: { sourceType: 'local-copy' },
          async stageFn(dir) {
            const destPkg = path.join(dir, 'node_modules', ...pkgName.split('/'))
            copyDirClean(sourceDir, destPkg)
            if (needsDeps && input.installDeps === true) {
              await installLocalPackageDeps(destPkg, { signal: ctx.signal })
            }
            return { packageName: pkgName, bin, args }
          },
        })
        const published = center.apply({
          action: 'publish', managedBy: 'pool-install', visibility: 'public', lineage,
          resource: {
            kind: 'mcp', name, version: ver, description: input.description || pkg.description || '',
            managedBy: 'pool-install', devLink: false, digest: staged.hash,
            payload: {
              explicitConfig: true,
              poolPackage: { kind: 'mcp', source: 'local-copy', versionId: staged.versionId, packageName: pkgName, bin, args, transport: 'stdio', hash: staged.hash, ...(input.cwd ? { cwd: input.cwd } : {}) },
              sourceMeta: staged.sourceMeta,
            },
          },
        })
        check(published?.ok === true, published?.code || 'STORAGE_ERROR', published?.error || '写入资源池失败')
        try { gcUnusedPoolVersions(mainHome, collectReferencedVersionIds(center)) } catch {}
        return { ok: true, action: 'import_local', mode: 'copy', id, versionId: staged.versionId, ...published }
      } finally {
        extracted?.cleanup?.()
      }
    }
  }

  /**
   * 表单直填/AI 定义池自有 MCP（支持 stdio 命令、远程 HTTPS、OAuth 配置、隔离 cwd、scopedProtocol 握手校验）。
   */
  async function defineMcp(input = {}, ctx = {}) {
    const name = normalizeMcpName(input.name)
    const version = typeof input.version === 'string' && input.version.trim() ? input.version.trim().slice(0, 60) : '1.0.0'
    const description = typeof input.description === 'string' ? input.description.trim().slice(0, 400) : ''
    const isHttp = input.transport === 'streamable-http' || input.transport === 'url' || (typeof input.url === 'string' && input.url.trim().length > 0)
    let mcpConfig
    let lineage
    let oauth = null

    if (isHttp) {
      const u = assertOAuthUrl(String(input.url || '').trim())
      check(!u.search && !u.hash, 'INVALID_ARGUMENT', '远程 MCP URL 不能包含查询参数或片段 / URL must not contain query or hash')
      oauth = normalizeOAuthConfig(input.oauth)
      mcpConfig = { serverName: name, transport: 'streamable-http', url: u.href, ...(oauth ? { oauth } : {}) }
      lineage = lineageForHttp({ url: u.href, kind: 'mcp' })
    } else {
      const command = typeof input.command === 'string' ? input.command.trim() : ''
      check(command.length > 0 && command.length <= 512 && !/[\r\n\0]/.test(command), 'INVALID_ARGUMENT', '请填写有效的启动命令 / Provide a valid command')
      const args = normalizeArgs(input.args)
      let cwd = ''
      if (typeof input.cwd === 'string' && input.cwd.trim()) {
        check(path.isAbsolute(input.cwd.trim()) && !input.cwd.includes('\0'), 'INVALID_ARGUMENT', '工作目录须为本机绝对路径 / cwd must be an absolute path')
        cwd = path.resolve(input.cwd.trim())
      }
      mcpConfig = { serverName: name, transport: 'stdio', command, args, ...(cwd ? { cwd } : {}) }
      lineage = lineageForCommand({ command, args, kind: 'mcp' })
    }

    assertLineageCompatible('mcp', name, lineage)
    const applyInput = {
      action: 'publish',
      managedBy: 'pool-install',
      visibility: 'public',
      lineage,
      resource: {
        kind: 'mcp',
        name,
        version,
        description,
        managedBy: 'pool-install',
        devLink: false,
        mcpConfig,
        payload: {
          explicitConfig: true,
          mcpConfig,
          ...(oauth ? { oauth } : {}),
          sourceMeta: { sourceType: isHttp ? 'remote-http' : 'local-command' },
        },
      },
    }
    if (input.scopedProtocol === true) {
      const deps = await getDeps()
      const probeCfg = { ...mcpConfig, ...(mcpConfig.transport === 'stdio' && !mcpConfig.cwd ? { cwd: ensurePoolRuntimeDir(mainHome, name) } : {}) }
      const probe = await deps.probeScopedProtocol({ mainHome, installAnchor, registry, center }, name, probeCfg)
      check(probe?.ok === true && probe?.declared === true, probe?.code || 'SCOPED_UNSUPPORTED', probe?.error || '服务端未声明 dsh/instance-scope v1')
      applyInput[SCOPED_PROTOCOL_PROOF] = true
    }
    const published = center.apply(applyInput)
    check(published?.ok === true, published?.code || 'STORAGE_ERROR', published?.error || '写入资源池失败')
    return {
      ok: true,
      action: 'define_mcp',
      id: resourceId('pool', 'mcp', name),
      oauthRequired: Boolean(oauth),
      ...published,
    }
  }

  /**
   * 表单直填/AI 定义池自有提示词（同名覆盖先支持 Diff 对比）。
   */
  function definePrompt(input = {}) {
    const name = typeof input.name === 'string' ? input.name.trim() : ''
    check(name.length > 0 && name.length <= 120 && !/[\x00-\x1f\x7f]/.test(name) && !isSensitiveText(name),
      'INVALID_ARGUMENT', '提示词名称无效 / Invalid prompt name')
    const text = typeof input.text === 'string' ? input.text : ''
    check(text.trim().length > 0 && text.length <= 20000 && !text.includes('\0'),
      'INVALID_ARGUMENT', '提示词正文须为 1–20000 字符有效文本 / Prompt text must be 1–20000 chars')
    check(!isSensitiveText(text), 'SENSITIVE_CONTENT', '提示词正文疑似包含凭据或私钥，已拒绝 / Prompt text appears to contain credentials')
    const lineage = lineageForPrompt({ name, text })
    const existing = existingEntryOf('prompt', name)
    if (existing && input.previewDiffOnly === true) {
      return {
        ok: true,
        action: 'prompt_diff',
        id: existing.id,
        previousText: existing.payload?.prompt?.text || '',
        incomingText: text,
        changed: (existing.payload?.prompt?.text || '').replace(/\r\n?/g, '\n') !== text.replace(/\r\n?/g, '\n'),
      }
    }
    const version = typeof input.version === 'string' && input.version.trim()
      ? input.version.trim().slice(0, 60)
      : `sha256-${lineage.detail.contentHash.slice(0, 12)}`
    const published = center.apply({
      action: 'publish',
      managedBy: 'pool-install',
      visibility: 'public',
      lineage,
      resource: {
        kind: 'prompt',
        name,
        version,
        description: typeof input.description === 'string' ? input.description.trim().slice(0, 320) : '',
        managedBy: 'pool-install',
        devLink: false,
        digest: lineage.detail.contentHash,
        payload: { prompt: { name, text }, sourceMeta: { sourceType: 'form' } },
      },
    })
    check(published?.ok === true, published?.code || 'STORAGE_ERROR', published?.error || '写入提示词失败')
    return { ok: true, action: 'define_prompt', id: resourceId('pool', 'prompt', name), ...published }
  }

  /**
   * 写入池自有 MCP 的隔离凭据：UI 可传掩码表单值，AI (`fromAi: true`) 严禁明文、仅消费 `secretHandle`。
   */
  function setMcpSecrets(input = {}, { fromAi = false, secretVault: callVault = null } = {}) {
    const id = typeof input.id === 'string' && input.id.startsWith('pool:mcp:')
      ? input.id
      : (typeof input.name === 'string' ? resourceId('pool', 'mcp', input.name.trim()) : '')
    const entry = center?.internal?.getPoolEntry?.(id)
    check(entry && entry.kind === 'mcp', 'NOT_FOUND', '找不到对应的池 MCP 条目 / Pool MCP entry not found')

    let envObj
    let headersObj
    let oauthClientSecret

    if (fromAi) {
      check(input.env === undefined && input.headers === undefined && input.oauthClientSecret === undefined,
        'FORBIDDEN_PLAINTEXT', 'AI 工具禁止直接传明文密钥；请先调用盲输密钥保险箱获取 secretHandle 再传入 envSecretHandles / headerSecretHandles / oauthClientSecretHandle / AI must use secretHandle from secret vault instead of plaintext')
      const vault = callVault || env.secretVault
      if (plain(input.envSecretHandles)) {
        envObj = {}
        for (const [k, handle] of Object.entries(input.envSecretHandles)) {
          envObj[k] = resolveSecretInput({ secretHandle: handle, vault, shredAfter: true }).value
        }
      }
      if (plain(input.headerSecretHandles)) {
        headersObj = {}
        for (const [k, handle] of Object.entries(input.headerSecretHandles)) {
          headersObj[k] = resolveSecretInput({ secretHandle: handle, vault, shredAfter: true }).value
        }
      }
      if (typeof input.oauthClientSecretHandle === 'string' && input.oauthClientSecretHandle) {
        oauthClientSecret = resolveSecretInput({ secretHandle: input.oauthClientSecretHandle, vault, shredAfter: true }).value
      }
    } else {
      envObj = input.env
      headersObj = input.headers
      oauthClientSecret = input.oauthClientSecret
    }
    return setSecrets(mainHome, id, { env: envObj, headers: headersObj, oauthClientSecret })
  }

  function clearMcpSecrets(input = {}) {
    const id = typeof input.id === 'string' && input.id.startsWith('pool:mcp:')
      ? input.id
      : (typeof input.name === 'string' ? resourceId('pool', 'mcp', input.name.trim()) : '')
    const entry = center?.internal?.getPoolEntry?.(id)
    check(entry && entry.kind === 'mcp', 'NOT_FOUND', '找不到对应的池 MCP 条目 / Pool MCP entry not found')
    return clearSecrets(mainHome, id, {
      envKeys: input.envKeys,
      headerKeys: input.headerKeys,
      clearOAuthClientSecret: input.clearOAuthClientSecret === true,
      all: input.all === true,
    })
  }

  function secretKeys(input = {}) {
    const id = typeof input.id === 'string' && input.id.startsWith('pool:mcp:')
      ? input.id
      : (typeof input.name === 'string' ? resourceId('pool', 'mcp', input.name.trim()) : '')
    const entry = center?.internal?.getPoolEntry?.(id)
    check(entry && entry.kind === 'mcp', 'NOT_FOUND', '找不到对应的池 MCP 条目 / Pool MCP entry not found')
    const oauthCfg = entry.payload?.mcpConfig?.oauth || entry.payload?.oauth || null
    return {
      ok: true,
      id,
      name: entry.name,
      secrets: getSecretSummary(mainHome, id),
      oauth: getOAuthStatus(mainHome, id, oauthCfg),
    }
  }

  async function oauthLogin(input = {}, ctx = {}) {
    const id = typeof input.id === 'string' && input.id.startsWith('pool:mcp:')
      ? input.id
      : (typeof input.name === 'string' ? resourceId('pool', 'mcp', input.name.trim()) : '')
    const entry = center?.internal?.getPoolEntry?.(id)
    check(entry && entry.kind === 'mcp', 'NOT_FOUND', '找不到对应的池 MCP 条目 / Pool MCP entry not found')
    const cfg = entry.payload?.mcpConfig || entry.payload?.config || null
    const oauthCfg = cfg?.oauth || entry.payload?.oauth || null
    check(cfg?.transport === 'streamable-http' && typeof cfg.url === 'string' && oauthCfg,
      'INVALID_ARGUMENT', '该池 MCP 未配置远程 OAuth / This pool MCP is not configured for OAuth')
    return await startPoolOAuthLogin({
      mainHome,
      entryId: id,
      serverUrl: cfg.url,
      oauthConfig: oauthCfg,
      installAnchor,
      loadSdk: env.loadOAuthSdk,
      openBrowser: input.openBrowser || env.openBrowser,
      signal: ctx.signal,
    })
  }

  function oauthRevoke(input = {}) {
    const id = typeof input.id === 'string' && input.id.startsWith('pool:mcp:')
      ? input.id
      : (typeof input.name === 'string' ? resourceId('pool', 'mcp', input.name.trim()) : '')
    const entry = center?.internal?.getPoolEntry?.(id)
    check(entry && entry.kind === 'mcp', 'NOT_FOUND', '找不到对应的池 MCP 条目 / Pool MCP entry not found')
    return revokePoolOAuth(mainHome, id)
  }

  async function checkUpdates(input = {}, ctx = {}) {
    const deps = await getDeps()
    const entries = (center?.internal?.poolList?.() || []).filter(e => e.managedBy === 'pool-install' && (!input.id || e.id === input.id))
    const items = []
    for (const entry of entries) {
      const meta = entry.payload?.sourceMeta || {}
      if (meta.sourceType === 'npm' && meta.source) {
        try {
          const latest = await deps.npmInfo(meta.source, 'latest', { signal: ctx.signal })
          items.push({
            id: entry.id, kind: entry.kind, name: entry.name, current: entry.version || '',
            latest: latest.version, updateAvailable: Boolean(semver(entry.version) && semver(latest.version) && compare(latest.version, entry.version) > 0),
            sourceType: 'npm', source: meta.source,
          })
        } catch {
          items.push({ id: entry.id, kind: entry.kind, name: entry.name, current: entry.version || '', updateAvailable: false, error: '查询失败 / Lookup failed' })
        }
      } else if (meta.sourceType === 'github' && meta.source) {
        try {
          const next = await deps.previewGithub({
            kind: entry.kind === 'tool' ? 'local_tool' : 'skill',
            source: meta.source, path: meta.path || '', version: meta.ref || 'HEAD', name: entry.name,
          }, { signal: ctx.signal })
          items.push({
            id: entry.id, kind: entry.kind, name: entry.name, current: entry.version || '',
            latest: next.version.slice(0, 12), updateAvailable: next.version !== meta.commit,
            sourceType: 'github', source: meta.source, path: meta.path || '', ref: meta.ref || 'HEAD',
          })
        } catch {
          items.push({ id: entry.id, kind: entry.kind, name: entry.name, current: entry.version || '', updateAvailable: false, error: '查询失败 / Lookup failed' })
        }
      }
    }
    return { ok: true, items }
  }

  function list() {
    const rows = (center?.list?.({ viewerId: 'main', human: true }) || []).filter(r => r.sourceId === 'pool')
    return {
      ok: true,
      items: rows.map(r => {
        const pkg = getPoolPackageEntry(mainHome, r.id)
        const versionsInfo = center.internal?.versions?.(r.id)
        return {
          ...r,
          ...(pkg ? { packageMode: pkg.mode, devLink: Boolean(pkg.devLink) } : {}),
          ...(versionsInfo?.ok ? { archivedVersions: versionsInfo.archived, pendingUpdate: versionsInfo.pendingUpdate } : {}),
        }
      }),
    }
  }

  function rollback(input = {}) {
    const id = typeof input.id === 'string' ? input.id : ''
    check(id.startsWith('pool:'), 'INVALID_ARGUMENT', '请指定池条目 ID / Specify pool entry id')
    const versionsInfo = center.internal?.versions?.(id)
    check(versionsInfo?.ok && Array.isArray(versionsInfo.archived) && versionsInfo.archived.length > 0,
      'NOT_FOUND', '该池条目没有可回退的历史归档版本 / No archived release available for rollback')
    const archiveId = input.archiveId || versionsInfo.archived.at(-1).archiveId
    const res = center.apply({ action: 'restoreVersion', id, archiveId })
    check(res?.ok === true, res?.code || 'STORAGE_ERROR', res?.error || '回退失败')
    try { gcUnusedPoolVersions(mainHome, collectReferencedVersionIds(center)) } catch {}
    return res
  }

  function remove(input = {}) {
    const id = typeof input.id === 'string' ? input.id : ''
    check(id.startsWith('pool:'), 'INVALID_ARGUMENT', '请指定池条目 ID / Specify pool entry id')
    const res = center.apply({ action: 'remove', id })
    check(res?.ok === true, res?.code || 'STORAGE_ERROR', res?.error || '移除失败', res?.bindings ? { bindings: res.bindings } : {})
    try { deleteSecretsForEntry(mainHome, id) } catch {}
    try { revokePoolOAuth(mainHome, id) } catch {}
    try { gcUnusedPoolVersions(mainHome, collectReferencedVersionIds(center)) } catch {}
    return res
  }

  /**
   * 导出脱敏资源池清单 JSON（绝对不含 mcp-secrets.json、mcp-oauth.json 与 devLink 本机路径）。
   */
  function exportManifest() {
    const entries = center?.internal?.poolList?.() || []
    const items = []
    const skipped = []
    for (const entry of entries) {
      if (entry.devLink || entry.payload?.devLink) {
        skipped.push({ id: entry.id, kind: entry.kind, name: entry.name, reason: 'dev-link' })
        continue
      }
      const lin = lineageFromPoolEntry(entry)
      const meta = entry.payload?.sourceMeta || {}
      if (meta.sourceType === 'npm' && meta.source) {
        items.push({
          kind: entry.kind, name: entry.name, version: entry.version || '', sourceType: 'npm',
          source: meta.source, lineage: lin,
          ...(entry.kind === 'mcp' ? { bin: entry.payload?.poolPackage?.bin || null, args: entry.payload?.poolPackage?.args || [] } : {}),
        })
      } else if (meta.sourceType === 'github' && meta.source) {
        items.push({
          kind: entry.kind, name: entry.name, version: meta.commit || entry.version || '', sourceType: 'github',
          source: meta.source, path: meta.path || '', ref: meta.ref || 'HEAD', lineage: lin,
        })
      } else if (meta.sourceType === 'remote-http' && entry.payload?.mcpConfig?.url) {
        const oauth = entry.payload?.mcpConfig?.oauth || entry.payload?.oauth || null
        items.push({
          kind: 'mcp', name: entry.name, version: entry.version || 'remote', sourceType: 'remote-http',
          url: entry.payload.mcpConfig.url,
          ...(oauth ? { oauth: { enabled: true, ...(oauth.clientId ? { clientId: oauth.clientId } : {}), ...(oauth.scope ? { scope: oauth.scope } : {}), ...(oauth.redirectPort ? { redirectPort: oauth.redirectPort } : {}) } } : {}),
          lineage: lin,
        })
      } else if (entry.kind === 'prompt' && entry.payload?.prompt?.text) {
        items.push({ kind: 'prompt', name: entry.name, version: entry.version || '', sourceType: 'form', text: entry.payload.prompt.text, lineage: lin })
      } else {
        skipped.push({ id: entry.id, kind: entry.kind, name: entry.name, reason: 'local-or-non-portable' })
      }
    }
    return {
      ok: true,
      manifest: {
        schema: 1,
        format: 'dsh-resource-pool-manifest',
        exportedAt: new Date().toISOString(),
        redacted: true,
        items,
        skipped,
      },
    }
  }

  return {
    list,
    search,
    versions,
    preview,
    install: installFromPreview,
    update: installFromPreview,
    importLocal,
    defineMcp,
    definePrompt,
    setMcpSecrets,
    clearMcpSecrets,
    secretKeys,
    oauthLogin,
    oauthRevoke,
    checkUpdates,
    rollback,
    remove,
    exportManifest,
    parseMcpServersSnippet,
  }
}

export default { createPoolInstaller }
