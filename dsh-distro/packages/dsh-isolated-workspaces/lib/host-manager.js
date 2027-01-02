/**
 * 空间 `web` Host 子进程生命周期管理器。
 *
 * 严格落实 P0-02 实测结论与架构 v1（Q37/Q40/Q41/Q63）：
 * 1. 每个空间独立拉起 `DeepSeek Harness.exe --expose-internals <dsh/lib/bin.js> --profile web --no-open --host 127.0.0.1 --port 0`；
 * 2. 进程级严格隔离 `DSH_HOME=<spaceHome>` 与 `DSH_AGENTS_HOME=<spaceHome>/.agents`（绝不触碰全局环境变量）；
 * 3. 解析 stdout `dsh web: http://127.0.0.1:<port>/?token=<token>` 拿到独立端口与登录 URL；
 * 4. 关闭标签页时若无任务：延迟保活（默认 3 分钟）防误关，期间重进秒开；超时自动优雅停机；
 * 5. 有任务在跑时提供 `isBusy` 状态供前端弹窗保护（Q40）；
 * 6. 捕获启动崩溃/stderr，支持 `safeMode: true` 安全模式重启与配置快照一键回滚（Q63）；
 * 7. 主 host 退出时 `stopAll()` 统一回收全部子空间 host，防止残留僵尸进程。
 */

import { execFile, spawn } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)
import { readJsonSafe } from './fs-utils.js'
import { assertNoResident } from './studio/portable-guard.js'
import { generateSpaceProfile } from './generator.js'
import { hasBlankAccountCreation } from './registry.js'
import {
  getYamlModule,
  isValidSpaceId,
  resolveDshInstall,
  resolveSpaceAgentsHome,
  resolveSpaceHome,
} from './paths.js'

const LITELLM_KEY_ENV = 'DSH_LITELLM_KEY'
const MAX_HOST_CRED_BYTES = 2 * 1024 * 1024
const MAX_LITELLM_KEY_BYTES = 4096

function readRegularHostFile(hostMainHome, relParts, maxBytes) {
  try {
    let cur = path.resolve(hostMainHome)
    const rootSt = fs.lstatSync(cur, { throwIfNoEntry: false })
    if (!rootSt?.isDirectory() || rootSt.isSymbolicLink()) return null
    for (let i = 0; i < relParts.length; i++) {
      cur = path.join(cur, relParts[i])
      const st = fs.lstatSync(cur, { throwIfNoEntry: false })
      if (!st || st.isSymbolicLink()) return null
      if (i === relParts.length - 1) {
        if (!st.isFile() || st.nlink !== 1 || st.size > maxBytes) return null
        return fs.readFileSync(cur, 'utf8')
      }
      if (!st.isDirectory()) return null
    }
  } catch (err) {
    console.debug('[dsh-isolated-workspaces] readRegularHostFile skipped:', err?.message || err)
  }
  return null
}

/**
 * 最小权限白名单解析子空间所需的 LiteLLM 网关密钥（仅解析 `DSH_LITELLM_KEY` 单一引用，绝不读取或透传其他宿主凭据）。
 * 优先级：env.DSH_LITELLM_KEY > env.XWORKMATE_TENANT_VIRTUAL_KEY > hostMainHome/.credentials.yaml(refs.DSH_LITELLM_KEY) > hostMainHome/resource-center/litellm.key
 */
export function resolveChildLitellmKey({ hostMainHome = null, env = process.env, installAnchor = null } = {}) {
  const fromDirectEnv = typeof env?.[LITELLM_KEY_ENV] === 'string' ? env[LITELLM_KEY_ENV].trim() : ''
  if (fromDirectEnv) return fromDirectEnv

  const fromTenantVirtualKey = typeof env?.XWORKMATE_TENANT_VIRTUAL_KEY === 'string'
    ? env.XWORKMATE_TENANT_VIRTUAL_KEY.trim()
    : ''
  if (fromTenantVirtualKey) return fromTenantVirtualKey

  if (typeof hostMainHome === 'string' && hostMainHome.trim()) {
    const rawCred = readRegularHostFile(hostMainHome, ['.credentials.yaml'], MAX_HOST_CRED_BYTES)
    if (rawCred && rawCred.trim()) {
      try {
        const yamlMod = getYamlModule(installAnchor)
        const parse = yamlMod?.parse || yamlMod?.default?.parse
        if (typeof parse === 'function') {
          const doc = parse(rawCred, { logLevel: 'silent' })
          const refVal = doc?.refs && typeof doc.refs === 'object' ? doc.refs[LITELLM_KEY_ENV] : null
          if (typeof refVal === 'string' && refVal.trim()) return refVal.trim()
        }
      } catch (err) {
        console.debug('[dsh-isolated-workspaces] resolveChildLitellmKey .credentials.yaml parse skipped:', err?.message || err)
      }
    }

    const rawKeyFile = readRegularHostFile(hostMainHome, ['resource-center', 'litellm.key'], MAX_LITELLM_KEY_BYTES)
    if (rawKeyFile && rawKeyFile.trim() && !rawKeyFile.includes('\0')) {
      return rawKeyFile.trim()
    }
  }

  return null
}

// 就绪行可能恰好是 stdout 的最后一段（尚无尾随换行/空格），因此结尾允许是字符串末尾；
// 否则最后一行无换行时永远匹配不到，会一直等到启动超时再被 SIGKILL，并误报成「意外退出」。
const WEB_URL_RE = /dsh web:\s*(http:\/\/127\.0\.0\.1:(\d+)\/\?token=([^\s]+))(?=\s|$)/

// Official rescue / unadapted hosts may coexist with an enhanced shell. A
// marker is a reason to block, never authority to adopt or terminate a process.
export function assertNoOwnedHost(mainHome, id) {
  if (!isValidSpaceId(id)) throw new Error('空间标识无效')
  const dir = path.join(mainHome, '.workspace-runtime')
  const file = path.join(dir, `space-${id}.json`)
  const conflict = () => new Error('独立大厅空间可能仍在运行或状态未确认，拒绝重复启动')
  try {
    const root = fs.lstatSync(dir)
    if (!root.isDirectory() || root.isSymbolicLink()) throw conflict()
    const stat = fs.lstatSync(file)
    if (!stat.isFile() || stat.size > 512) throw conflict()
    const { pid } = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (!Number.isSafeInteger(pid) || pid <= 0) throw conflict()
    try { process.kill(pid, 0) } catch (e) { if (e.code === 'ESRCH') return; throw conflict() }
  } catch (e) {
    if (e.code === 'ENOENT') return
  }
  throw conflict()
}

// jobs.list() 只返回无主任务；按会话查询时还会重复返回这些任务。
export async function collectHostActivity(ctx) {
  const agents = ctx.get?.('agents')
  const jobs = ctx.get?.('jobs')
  const owners = new Set([undefined])
  let activeTurns = 0
  for (const agent of await agents?.list?.() || []) {
    if (agent?.id) owners.add(agent.id)
    const boundary = agent?.session && agents.turnBoundaryOf?.(agent.session)
    if (boundary?.openTurnStartSeq != null || agent?.running === true || agent?.busy === true ||
        agent?.turnRunning === true || agent?.state === 'running') activeTurns++
  }
  const active = new Map()
  for (const owner of owners) {
    for (const job of await jobs?.list?.(owner) || []) {
      if (job && (['running', 'pending', 'stopping'].includes(job.status) || job.running === true)) {
        active.set(job.id, { id: String(job.id || ''), label: String(job.label || job.title || job.id || '后台任务').slice(0, 80) })
      }
    }
  }
  return { activeTurns, activeJobs: [...active.values()], busy: activeTurns > 0 || active.size > 0 }
}

/**
 * 读取指定空间 `$spaceHome/storages/schedule.json` 中所有已启用的定时/自动化任务（Q11）。
 * @param {string} mainHome 主 DSH Home
 * @param {string} spaceId 空间 ID
 * @returns {Array<{ id: string, title: string, cron?: string, nextRunAt?: string | null }>}
 */
export function readSpaceScheduledTasks(mainHome, spaceId) {
  try {
    const spaceHome = resolveSpaceHome(mainHome, spaceId)
    const schedPath = path.join(spaceHome, 'storages', 'schedule.json')
    if (!fs.existsSync(schedPath)) return []
    const doc = readJsonSafe(schedPath, null)
    if (!doc || typeof doc !== 'object') return []
    const tables = doc.tables && typeof doc.tables === 'object' ? doc.tables : {}
    const candidates = []
    for (const table of Object.values(tables)) {
      if (!table || typeof table !== 'object') continue
      for (const [id, row] of Object.entries(table)) {
        if (!row || typeof row !== 'object') continue
        const isTask = [row.rrule, row.cron, row.schedule, row.prompt, row.expression].some(value => typeof value === 'string')
        if (!isTask) continue
        if (row.active === false || row.enabled === false || row.paused === true ||
            ['disabled', 'paused', 'ended', 'completed'].includes(row.status) || row.deletedAt) continue
        candidates.push({
          id: String(row.id || id),
          title: String(row.title || row.name || row.prompt || id).slice(0, 80),
          cron: String(row.rrule || row.cron || row.expression || row.schedule || ''),
          nextRunAt: row.nextRunAt || row.scheduledAt || null,
        })
      }
    }
    return candidates
  } catch {
    return []
  }
}

/**
 * 单个空间运行态管理器。
 */
export class SpaceHostManager extends EventEmitter {
  /**
   * @param {object} opts
   * @param {import('./registry.js').WorkspaceRegistry} opts.registry 空间注册表
   * @param {string} [opts.installAnchor] DSH 安装锚点
   * @param {string} [opts.executablePath] DeepSeek Harness.exe 路径
   * @param {number} [opts.keepAliveMs=180000] 关标签后默认保活毫秒数（默认 3 分钟）
   * @param {number} [opts.bootTimeoutMs=90000] 空间 host 启动超时毫秒数（就绪前最多等待；超时后由管理器强制结束并保留真实原因）
   * @param {() => string} [opts.getMcpProxyUrl] 获取主 host 共享 MCP 代理 URL 的回调
   * @param {object} [opts.logger] 日志器
   */
  constructor(opts) {
    super()
    this.registry = opts.registry
    this._installOpts = {
      ctx: opts.ctx,
      installAnchor: opts.installAnchor,
      executablePath: opts.executablePath,
    }
    this.install = resolveDshInstall(this._installOpts)
    this.keepAliveMs = typeof opts.keepAliveMs === 'number' && opts.keepAliveMs >= 0 ? opts.keepAliveMs : 180_000
    this.bootTimeoutMs = typeof opts.bootTimeoutMs === 'number' && opts.bootTimeoutMs > 0 ? opts.bootTimeoutMs : 90_000
    this.getMcpProxyUrl = typeof opts.getMcpProxyUrl === 'function' ? opts.getMcpProxyUrl : () => ''
    this.getHallOrigin = typeof opts.getHallOrigin === 'function' ? opts.getHallOrigin : () => ''
    this.supportsDoctorLease = true
    this.logger = opts.logger || console

    /**
     * @type {Map<string, {
     *   spaceId: string,
     *   state: 'starting'|'running'|'keepalive'|'stopping'|'crashed'|'stopped',
     *   safeMode: boolean,
     *   proc: import('node:child_process').ChildProcess | null,
     *   pid: number | null,
     *   port: number | null,
     *   origin: string | null,
     *   launchUrl: string | null,
     *   mcpProxyToken: string,
     *   startedAt: number | null,
     *   readyMs: number | null,
     *   keepAliveTimer: NodeJS.Timeout | null,
     *   lastError: string | null,
     *   stderrTail: string[],
     *   busy: boolean,
     *   startPromise: Promise<object> | null,
     * }>}
     */
    this.instances = new Map()
    /** 硬件指标采样缓存（3 秒节流 + 上次 CPU 累计时间用于计算瞬时 CPU%） */
    this._metricsCache = { ts: 0, data: {} }
    this._cpuPrev = new Map()
    this._diskCache = new Map()
  }

  /**
   * 获取指定空间的当前运行态摘要（脱敏，不包含完整 launchToken 以外的敏感细节）。
   * @param {string} spaceId 空间 ID
   */
  getStatus(spaceId) {
    const inst = this.instances.get(spaceId)
    if (!inst) {
      const rec = this.registry?.get?.(spaceId)
      return {
        spaceId,
        isolationMode: rec?.isolationMode === 'isolated' ? 'isolated' : 'normal',
        controlPlaneScope: rec?.isolationOptions?.controlPlaneScope === 'minimal' ? 'minimal' : 'full',
        state: 'stopped',
        safeMode: false,
        pid: null,
        port: null,
        origin: null,
        startedAt: null,
        readyMs: null,
        busy: false,
        lastError: null,
        terminationReason: null,
      }
    }
    return {
      spaceId: inst.spaceId,
      isolationMode: inst.isolationMode || 'normal',
      controlPlaneScope: inst.controlPlaneScope || 'full',
      state: inst.state,
      safeMode: inst.safeMode,
      pid: inst.pid,
      port: inst.port,
      origin: inst.origin,
      launchUrl: inst.launchUrl,
      startedAt: inst.startedAt,
      readyMs: inst.readyMs,
      busy: Boolean(inst.busy || inst.remoteBusy),
      lastError: inst.lastError,
      terminationReason: inst.terminationReason || null,
      stderrTail: Array.isArray(inst.stderrTail) ? inst.stderrTail.slice(-10) : [],
    }
  }

  /**
   * 列出所有已跟踪空间的运行态摘要。
   */
  listStatuses() {
    const map = {}
    for (const spaceId of this.instances.keys()) {
      map[spaceId] = this.getStatus(spaceId)
    }
    return map
  }

  /**
   * 校验空间侧发来的共享 MCP 代理令牌是否匹配正在运行的空间实例。
   * @param {string} spaceId 空间 ID
   * @param {string} token 请求头携带的令牌
   * @returns {boolean}
   */
  verifyMcpProxyToken(spaceId, token, { reloadSelf = false } = {}) {
    const inst = this.instances.get(spaceId)
    if ((inst?.safeMode && !reloadSelf) || ['stopped', 'crashed', 'stopping'].includes(inst?.state)) return false
    // 隔离模式严禁接入主 Host 共享业务 MCP 代理或插件从属桥（Q2/Q5 零业务进程共享硬红线）
    if (!inst || inst.isolationMode === 'isolated' || !inst.mcpProxyToken || typeof token !== 'string') return false
    const expected = Buffer.from(inst.mcpProxyToken, 'utf8')
    const actual = Buffer.from(token, 'utf8')
    if (expected.length !== actual.length) return false
    return crypto.timingSafeEqual(expected, actual)
  }

  /**
   * 更新某空间是否正在执行 Agent 任务（供关标签页保护弹窗使用）。
   * @param {string} spaceId
   * @param {boolean} busy
   */
  setBusy(spaceId, busy) {
    const inst = this.instances.get(spaceId)
    if (!inst) return
    const next = Boolean(busy)
    if (inst.busy !== next) {
      inst.busy = next
      this.emit('status', this.getStatus(spaceId))
    }
  }

  /**
   * 启动（或秒切回保活中的）空间 host 子进程。
   * @param {string} spaceId 空间 ID
   * @param {object} [opts]
   * @param {boolean} [opts.safeMode=false] 是否启用安全模式（禁用全部第三方插件）
   * @param {number} [opts.port=0] 指定端口（默认 0 由 OS 分配）
   * @param {boolean} [opts.regenerate=true] 启动前是否刷新配置生成器
   */
  async start(spaceId, opts = {}) {
    const { safeMode = false, port = 0, regenerate = true } = opts
    if (this.closing) throw new Error('空间管理器正在退出')
    const space = this.registry.get(spaceId)
    if (!space) throw new Error(`未找到工作空间: ${spaceId}`)
    if (space.archived) throw new Error(`工作空间 "${space.name}" 已归档，请先取消归档再启动`)

    const existing = this.instances.get(spaceId)
    if (existing) {
      if (opts.doctorLease && (existing.proc || !['stopped', 'crashed'].includes(existing.state))) {
        throw new Error('空间已在使用，跳过体检唤醒')
      }
      // 体检唤醒后若有其他调用者使用该空间，体检结束时不得再将其关闭。
      existing.doctorLease = null
      // 如果已在运行或保活中，且安全模式要求一致，直接取消保活倒计时并秒切回
      if ((existing.state === 'running' || existing.state === 'keepalive') && existing.safeMode === Boolean(safeMode)) {
        existing.activation = (existing.activation || 0) + 1
        if (existing.keepAliveTimer) {
          clearTimeout(existing.keepAliveTimer)
          existing.keepAliveTimer = null
        }
        existing.state = 'running'
        this.emit('status', this.getStatus(spaceId))
        return {
          ...this.getStatus(spaceId),
          launchUrl: existing.launchUrl,
          reused: true,
        }
      }
      if (existing.state === 'starting' && existing.startPromise && existing.safeMode === Boolean(safeMode)) {
        existing.activation = (existing.activation || 0) + 1
        return { ...await existing.startPromise, reused: true }
      }
      // 旧实例已进入停止流程（如「重载」：先 stop 再 start）时，stop 会自行等待旧进程真正退出；
      // 此处不得再调用 assertInterruptible —— 那会把「管理器正在停止」误判为「空间无法确认空闲」而阻断重载。
      if (existing.stopPromise) {
        await existing.stopPromise
        return this.start(spaceId, opts)
      } else if (existing.proc || !['stopped', 'crashed'].includes(existing.state)) {
        // 否则先停旧实例（如从崩溃或普通模式切到安全模式）
        await this.assertInterruptible(spaceId)
        if (this.instances.get(spaceId) !== existing) return this.start(spaceId, opts)
        await this.stop(spaceId, { force: true })
        // Registry settings (including archive and isolation) can change while waiting for exit.
        if (!existing.proc) return this.start(spaceId, opts)
      }
      if (this.instances.get(spaceId) !== existing) return this.start(spaceId, opts)
      if (this.closing || existing.proc) throw new Error('旧实例尚未确认退出或管理器正在关闭')
    }

    if (this.registry.mainHome) {
      assertNoResident(this.registry.mainHome,spaceId)
      assertNoOwnedHost(this.registry.mainHome,spaceId)
    }
    if (!this.install.executablePath || !this.install.dshBinPath || !fs.existsSync(this.install.dshBinPath)) {
      this.install = resolveDshInstall(this._installOpts || {})
    }
    if (!this.install.executablePath || !this.install.dshBinPath) {
      throw new Error(
        `未找到 DSH 可执行文件或 @deepseek-ai/dsh/lib/bin.js，无法启动空间 host`
        + ` (exe=${this.install.executablePath || 'null'}, anchor=${this.install.installAnchor || 'null'})`,
      )
    }

    const isIsolated = space.isolationMode === 'isolated'
    const controlPlaneScope = space.isolationOptions?.controlPlaneScope === 'minimal' ? 'minimal' : 'full'
    const mcpProxyToken = crypto.randomBytes(24).toString('hex')
    const mcpProxyUrl = isIsolated ? '' : (this.getMcpProxyUrl() || '')

    let mainProfileDegraded = false
    if (regenerate) {
      let genRes = null
      try {
        genRes = generateSpaceProfile({
          space,
          mainHome: this.registry.mainHome,
          hostMainHome: this.registry.hostMainHome || this.registry.mainHome,
          safeMode,
          mcpProxyUrl,
          mcpProxyToken,
          installAnchor: this.install.installAnchor,
          createSnapshot: !safeMode,
          allSpaces: this.registry.list({ includeArchived: true }),
        })
      } catch (err) {
        // 主界面 profiles/desktop/package.json 损坏时不得连坐阻断既有空间启动：
        // 若本空间已存在完好的 profiles/web/package.json，跳过重新生成（零覆写、零快照污染）直接沿用原档案启动。
        const existingWebPkg = path.join(resolveSpaceHome(this.registry.mainHome, spaceId), 'profiles', 'web', 'package.json')
        const parsedExisting = err?.code === 'MAIN_PROFILE_CORRUPT' ? readJsonSafe(existingWebPkg, null) : null
        if (!safeMode && err?.code === 'MAIN_PROFILE_CORRUPT' && Array.isArray(parsedExisting?.dsh?.profile?.bundles)) {
          mainProfileDegraded = true
          this.logger?.warn?.('[dsh-isolated-workspaces] 主界面配置档案损坏，空间 %s 降级沿用既有完好档案启动: %s', spaceId, err?.message || err)
        } else {
          throw err
        }
      }
      if (genRes) {
        const regPatch = {}
        if (genRes.isolatedPortsChanged && genRes.isolatedPorts) {
          regPatch.isolatedPorts = genRes.isolatedPorts
        }
        if (genRes.officialProvidersSynced?.changed && genRes.officialProvidersSynced.nextModels) {
          regPatch.models = genRes.officialProvidersSynced.nextModels
        }
        if (Object.keys(regPatch).length > 0) {
          try {
            this.registry.update(spaceId, regPatch)
          } catch {}
        }
      }
    }

    const spaceHome = resolveSpaceHome(this.registry.mainHome, spaceId)
    const agentsHome = resolveSpaceAgentsHome(spaceHome)
    const startedAt = Date.now()

    const inst = {
      spaceId,
      doctorLease: typeof opts.doctorLease === 'string' && opts.doctorLease.length <= 100 ? opts.doctorLease : null,
      isolationMode: isIsolated ? 'isolated' : 'normal',
      controlPlaneScope,
      state: 'starting',
      safeMode: Boolean(safeMode),
      proc: null,
      pid: null,
      port: null,
      origin: null,
      launchUrl: null,
      mcpProxyToken,
      startedAt,
      readyMs: null,
      keepAliveTimer: null,
      lastError: null,
      stderrTail: [],
      busy: false,
      startPromise: null,
      /** 管理器自身终止子进程的原因（boot-timeout / spawn-error / stopping）；非空时 exit 回调不得把它改写为「意外退出」 */
      terminationReason: null,
    }
    this.instances.set(spaceId, inst)
    const startPromise = new Promise((resolve, reject) => {
      // 构建隔离的子进程环境（仅作用于本空间进程，绝不污染系统环境）
      const childEnv = {
        ...process.env,
        ...(space.env || {}),
        ELECTRON_RUN_AS_NODE: '1',
        DSH_HOME: spaceHome,
        DSH_AGENTS_HOME: agentsHome,
        DSH_WORKSPACE_ID: spaceId,
        DSH_MAIN_HOME: this.registry.mainHome,
        DSH_INSTALL_ANCHOR: this.install.installAnchor || '',
        DSH_WORKSPACES_MODE: 'space',
        DSH_WORKSPACES_ISOLATION: isIsolated ? 'isolated' : 'normal',
        DSH_WORKSPACES_CONTROL_SCOPE: controlPlaneScope,
        DSH_WORKSPACES_SPACE_ID: spaceId,
        DSH_WORKSPACES_MAIN_HOME: this.registry.mainHome,
        DSH_FRAME_ANCESTORS: process.env.DSH_FRAME_ANCESTORS || "'self' http://127.0.0.1:* http://localhost:*",
      }
      // 最小权限注入 Cloud-Web/宿主 LiteLLM 网关密钥（仅 DSH_LITELLM_KEY 单一引用，绝不挂载宿主 .credentials.yaml 给租户子空间）
      if (!safeMode && !hasBlankAccountCreation(space) && !String(childEnv[LITELLM_KEY_ENV] || '').trim()) {
        const resolvedLitellmKey = resolveChildLitellmKey({
          hostMainHome: this.registry.hostMainHome || this.registry.mainHome,
          env: childEnv,
          installAnchor: this.install.installAnchor,
        })
        if (resolvedLitellmKey) {
          childEnv[LITELLM_KEY_ENV] = resolvedLitellmKey
        }
      }
      // 不继承管理端标记或上一个大厅地址；控制通道与共享业务桥互相独立。
      for (const key of Object.keys(childEnv)) {
        if (/^DSH_HALL_|^DSH_WORKSPACES_(?:DOCTOR_TOKEN|BRIDGE_URL|BRIDGE_TOKEN)$/i.test(key)) delete childEnv[key]
      }
      if (inst.doctorLease && !safeMode && controlPlaneScope !== 'minimal') childEnv.DSH_WORKSPACES_DOCTOR_TOKEN = mcpProxyToken
      const hallOrigin = this.getHallOrigin()
      if (hallOrigin && !safeMode && controlPlaneScope !== 'minimal') {
        childEnv.DSH_HALL_ORIGIN = hallOrigin
        childEnv.DSH_HALL_TOKEN = mcpProxyToken
      }
      if (isIsolated) {
        // 隔离模式彻底不注入主 Host 业务桥接环境变量，保证所有插件（如 dsh-opencode-pool）完全单开、零共享业务进程
        delete childEnv.DSH_WORKSPACES_BRIDGE_URL
        delete childEnv.DSH_WORKSPACES_BRIDGE_TOKEN
      } else {
        // 普通模式：注入标准桥接环境变量供从属插件复用主 Host 服务（Q79/Q84）
        childEnv.DSH_WORKSPACES_BRIDGE_URL = mcpProxyUrl || ''
        childEnv.DSH_WORKSPACES_BRIDGE_TOKEN = mcpProxyToken || ''
      }
      if (this.install.runtimeBinDir) {
        const curPath = childEnv.PATH || childEnv.Path || ''
        childEnv.PATH = `${this.install.runtimeBinDir}${path.delimiter}${curPath}`
      }

      const args = [
        '--expose-internals',
        this.install.dshBinPath,
        '--profile', 'web',
        '--no-open',
        '--host', '127.0.0.1',
        '--port', String(port),
      ]

      const child = this.spawnChild(this.install.executablePath, args, {
        cwd: space.primaryDir,
        env: childEnv,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      })

      inst.proc = child
      inst.pid = child.pid ?? null

      let settled = false
      let stdoutBuf = ''

      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        inst.terminationReason = 'boot-timeout'
        inst.state = 'crashed'
        inst.lastError = `空间 host 启动超时（>${this.bootTimeoutMs}ms）`
        inst.startPromise = null
        this.killChild(child)
        this.emit('status', this.getStatus(spaceId))
        reject(new Error(`${inst.lastError}；stderr: ${inst.stderrTail.slice(-5).join(' | ')}`))
      }, this.bootTimeoutMs)

      inst.cancelStart = () => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        inst.startPromise = null
        reject(new Error('空间 host 启动已被停止'))
      }

      child.stdout.on('data', (chunk) => {
        if (settled || inst.state !== 'starting') return
        stdoutBuf = (stdoutBuf + chunk.toString('utf8')).slice(-65536)
        const match = WEB_URL_RE.exec(stdoutBuf)
        if (match) {
          stdoutBuf = ''
          settled = true
          clearTimeout(timer)
          inst.launchUrl = match[1]
          inst.port = Number(match[2])
          inst.origin = `http://127.0.0.1:${inst.port}`
          inst.readyMs = Date.now() - startedAt
          inst.state = 'running'
          inst.startPromise = null
          this.emit('status', this.getStatus(spaceId))
          resolve({
            ...this.getStatus(spaceId),
            launchUrl: inst.launchUrl,
            reused: false,
          })
        }
      })

      child.stderr.on('data', (chunk) => {
        const lines = chunk.toString('utf8').split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
        for (const line of lines) {
          inst.stderrTail.push(line)
          if (inst.stderrTail.length > 50) inst.stderrTail.shift()
        }
      })

      child.on('error', (err) => {
        if (inst.terminationReason === 'boot-timeout') return
        if (!settled) {
          settled = true
          clearTimeout(timer)
          inst.terminationReason = 'spawn-error'
          inst.state = 'crashed'
          if (!child.pid) { inst.proc = null; inst.mcpProxyToken = '' }
          inst.lastError = `子进程启动失败: ${err?.message || err}`
          inst.startPromise = null
          this.emit('status', this.getStatus(spaceId))
          reject(err)
        }
      })

      child.on('exit', (code, signal) => {
        clearTimeout(timer)
        if (inst.keepAliveTimer) {
          clearTimeout(inst.keepAliveTimer)
          inst.keepAliveTimer = null
        }
        const wasStopping = inst.state === 'stopping'
        inst.proc = null
        inst.pid = null
        inst.port = inst.origin = inst.launchUrl = null
        inst.mcpProxyToken = ''
        inst._internalCookie = ''
        inst.busy = false
        inst.remoteBusy = false
        // 管理器因启动超时主动强杀子进程时，exit 回调不得把「启动超时」改写成误导性的「意外退出 (signal=SIGKILL)」
        if (inst.terminationReason === 'boot-timeout') {
          inst.state = 'crashed'
          this.emit('status', this.getStatus(spaceId))
          return
        }
        if (inst.terminationReason === 'spawn-error') {
          inst.state = 'crashed'
          inst.startPromise = null
          this.emit('status', this.getStatus(spaceId))
          return
        }
        // 启动尚未完成就被用户/管理器正常停止（如启动中途关闭或重载）：属于正常停止，不是崩溃
        if (wasStopping) {
          const wasSettled = settled
          settled = true
          inst.state = 'stopped'
          inst.terminationReason = null
          inst.port = null
          inst.origin = null
          inst.launchUrl = null
          if (!wasSettled) {
            inst.startPromise = null
            this.emit('status', this.getStatus(spaceId))
            reject(new Error('空间 host 启动已被停止'))
            return
          }
          this.emit('status', this.getStatus(spaceId))
          return
        }
        if (!settled) {
          settled = true
          inst.state = 'crashed'
          inst.lastError = `空间 host 提前退出 (code=${code}, signal=${signal})`
          inst.startPromise = null
          this.emit('status', this.getStatus(spaceId))
          const headTail = inst.stderrTail.length > 10
            ? [...inst.stderrTail.slice(0, 6), '...', ...inst.stderrTail.slice(-4)]
            : inst.stderrTail
          reject(new Error(`${inst.lastError}；stderr: ${headTail.join(' | ')}`))
          return
        }
        inst.state = 'crashed'
        inst.lastError = `空间 host 意外退出 (code=${code}, signal=${signal})`
        this.emit('status', this.getStatus(spaceId))
      })
    }).catch(error => {
      // Invalid spawn options may throw before a child exists; there is no 'error' or 'exit' then.
      if (!inst.proc && inst.state === 'starting') {
        Object.assign(inst, { state: 'crashed', terminationReason: 'spawn-error', mcpProxyToken: '',
          lastError: '子进程启动失败', startPromise: null })
        this.emit('status', this.getStatus(spaceId))
      }
      throw error
    }).finally(() => { inst.cancelStart = null })
    inst.startPromise = startPromise
    // Publish only after both the waiters and the child event handlers have been installed.
    this.emit('status', this.getStatus(spaceId))
    return startPromise
  }

  /**
   * 拉起子进程的唯一出口（独立成方法便于离线测试注入伪子进程，不在测试里真正启动 DSH）。
   * @param {string} executablePath
   * @param {string[]} args
   * @param {import('node:child_process').SpawnOptions} options
   */
  spawnChild(executablePath, args, options) {
    return spawn(executablePath, args, options)
  }

  /**
   * 关闭某空间标签页时的收尾入口（Q40）：
   * - 若有任务在跑且未 force：拒绝直接关，返回 `{ blocked: true, reason: 'busy' }` 由 UI 弹窗确认；
   * - 若无任务且 keepAliveMs > 0：进入延迟保活，到期后优雅停机。
   * @param {string} spaceId 空间 ID
   * @param {object} [opts]
   * @param {boolean} [opts.force=false] 是否跳过任务保护立即停止
   * @param {boolean} [opts.immediate=false] 是否跳过延迟保活立即停止
   */
  /**
   * 综合探测指定空间的活跃任务状态（用于关闭前提醒拦截，Q11）：
   * 1. 运行态 `busy` 标志（对话进行中或正在执行工具）；
   * 2. 向运行中空间探测 `/dsh-isolated-workspaces/activity`（实时活跃 Agent 回合 + 后台 Jobs）；
   * 3. 磁盘读取 `$spaceHome/storages/schedule.json` 中已启用的定时任务。
   * @param {string} spaceId
   */
  async inspectSpaceActivity(spaceId) {
    const inst = this.instances.get(spaceId)
    const home = this.registry?.mainHome || this.mainHome
    let busy = Boolean(inst?.busy || inst?.remoteBusy)
    let activeTurns = 0
    let activeJobs = []
    const live = () => ['running', 'keepalive'].includes(inst?.state)
    let unknown = inst?.state === 'starting' || inst?.state === 'stopping' || (live() && !inst.origin && !!inst.proc)

    if (inst?.origin && live()) {
      const seq = inst.probeSeq = (inst.probeSeq || 0) + 1
      const current = () => this.instances.get(spaceId) === inst && live() && seq > (inst.lastResult || 0)
      unknown = true
      try {
        if (!inst._internalCookie && inst.launchUrl) {
          try {
            const lr = await fetch(inst.launchUrl, { redirect: 'manual', signal: AbortSignal.timeout(1200) })
            const ck = (lr.headers.get('set-cookie') || '').split(';')[0].trim()
            if (ck && current()) inst._internalCookie = ck
          } catch {}
        }
        if (!current()) throw new Error('stale probe')
        const res = await fetch(`${inst.origin}/dsh-isolated-workspaces/activity`, {
          method: 'GET',
          redirect: 'error',
          headers: inst._internalCookie ? { cookie: inst._internalCookie } : {},
          signal: AbortSignal.timeout(1200),
        })
        if (res.status === 401 && current()) inst._internalCookie = ''
        if (res.ok) {
          const data = await res.json().catch(() => null)
          if (current() && data?.ok && typeof data.busy === 'boolean' &&
              (data.activeTurns === undefined || (Number.isSafeInteger(data.activeTurns) && data.activeTurns >= 0)) &&
              (data.activeJobs === undefined || Array.isArray(data.activeJobs))) {
            unknown = false
            activeTurns = Number(data.activeTurns || 0)
            if (Array.isArray(data.activeJobs)) activeJobs = data.activeJobs
            inst.remoteBusy = data.busy || activeTurns > 0 || activeJobs.length > 0
          }
        }
      } catch {
        // 空间无响应时回退本地 busy + 定时任务检查
      }
      if (current()) inst.lastResult = seq
      busy = Boolean(inst.busy || inst.remoteBusy)
    }

    // A task can be enabled during the HTTP round trip. Read once, at decision time.
    const scheduledTasks = home ? readSpaceScheduledTasks(home, spaceId) : []
    const hasBlockingWork = unknown || busy || activeTurns > 0 || activeJobs.length > 0 || scheduledTasks.length > 0
    return {
      unknown,
      busy,
      activeTurns,
      activeJobs,
      scheduledTasks,
      hasBlockingWork,
    }
  }

  async refreshActivity(spaceId) {
    await Promise.all([...this.instances].map(async ([id, inst]) => {
      if ((spaceId && id !== spaceId) || !inst.origin || !['running', 'keepalive'].includes(inst.state)) return
      if (Date.now() - (inst.lastProbe || 0) < 2000) return
      inst.lastProbe = Date.now()
      await this.inspectSpaceActivity(id)
    }))
  }

  /**
   * 自动在后台拉起所有勾选了「长期常驻（keepAlive）」的非归档空间（Q11）。
   */
  async startKeepAliveSpaces() {
    const list = this.registry.list({ includeArchived: false })
    const started = []
    for (const sp of list) {
      const old = this.instances.get(sp.id)
      if (!sp.keepAlive || (old && (old.proc || !['stopped', 'crashed'].includes(old.state)))) continue
      try {
        const result = await this.start(sp.id)
        const inst = this.instances.get(sp.id)
        if (!result.reused && inst?.state === 'running' && !inst.activation && inst.startedAt === result.startedAt) {
          inst.state = 'keepalive'
          this.emit('status', this.getStatus(sp.id))
        }
        started.push(sp.id)
      } catch {
        this.logger.warn?.('[dsh-workspaces/host-manager] 常驻空间 %s 自启失败', sp.id)
      }
    }
    return started
  }

  async closeTab(spaceId, opts = {}) {
    const inst = this.instances.get(spaceId)
    if (!inst || inst.state === 'stopped' || inst.state === 'crashed') {
      return { ok: true, state: 'stopped' }
    }
    const spaceRec = this.registry.get(spaceId)
    const isKeepAliveSpace = Boolean(spaceRec?.keepAlive)

    // 仅退回常驻（非强制/非显式停止）且空间开启了「长期常驻」时，直接切入常驻态不设销毁定时器
    if (!opts.immediate && !opts.force && isKeepAliveSpace && ['running', 'keepalive'].includes(inst.state)) {
      inst.state = 'keepalive'
      if (inst.keepAliveTimer) {
        clearTimeout(inst.keepAliveTimer)
        inst.keepAliveTimer = null
      }
      this.emit('status', this.getStatus(spaceId))
      return { ok: true, state: 'keepalive', persistent: true }
    }

    // 关闭/停止前统一检查活跃对话、后台任务与已启用定时任务（Q11）
    if (!opts.force) {
      const activation = inst.activation
      const activity = await this.inspectSpaceActivity(spaceId)
      if (this.instances.get(spaceId) !== inst || activation !== inst.activation ||
          !['running', 'keepalive'].includes(inst.state) || inst.busy || inst.remoteBusy) {
        return { ok: false, blocked: true, reason: 'busy', activity: { ...activity, hasBlockingWork: true }, status: this.getStatus(spaceId) }
      }
      if (activity.hasBlockingWork) {
        return {
          ok: false,
          blocked: true,
          reason: activity.scheduledTasks.length > 0 && !activity.busy && activity.activeJobs.length === 0 ? 'scheduled-tasks' : 'busy',
          activity,
          status: this.getStatus(spaceId),
        }
      }
    }

    if (opts.immediate || opts.force || this.keepAliveMs === 0) {
      await this.stop(spaceId, { force: Boolean(opts.force) })
      return { ok: true, state: 'stopped' }
    }
    inst.state = 'keepalive'
    if (inst.keepAliveTimer) clearTimeout(inst.keepAliveTimer)
    this.scheduleIdleStop(spaceId, inst)
    this.emit('status', this.getStatus(spaceId))
    return { ok: true, state: 'keepalive', keepAliveMs: this.keepAliveMs }
  }

  scheduleIdleStop(spaceId, inst) {
    const current = () => this.instances.get(spaceId) === inst && inst.state === 'keepalive' && inst.keepAliveTimer === timer
    const timer = setTimeout(async () => {
      if (!current()) return
      try {
        const activity = await this.inspectSpaceActivity(spaceId)
        // 探测期间可能重开、重载、重新关闭，旧定时器不得接管新实例。
        if (!current()) return
        inst.keepAliveTimer = null
        if (this.registry.get(spaceId)?.keepAlive) return
        if (activity.hasBlockingWork || inst.busy || inst.remoteBusy) this.scheduleIdleStop(spaceId, inst)
        else await this.stop(spaceId)
      } catch (err) {
        this.logger.warn?.('空间休眠复核失败', spaceId, err.message)
        if (current()) this.scheduleIdleStop(spaceId, inst)
      }
    }, this.keepAliveMs)
    inst.keepAliveTimer = timer
    timer.unref?.()
  }

  /**
   * 优雅停止指定空间 host 子进程（超时强杀）。
   * @param {string} spaceId 空间 ID
   * @param {object} [opts]
   * @param {boolean} [opts.force=false]
   */
  async stop(spaceId, opts = {}) {
    const inst = this.instances.get(spaceId)
    if ('doctorLease' in opts && (!opts.doctorLease || inst?.doctorLease !== opts.doctorLease)) {
      return { ok: false, reason: 'lease' }
    }
    if (!inst) return { ok: true, state: 'stopped' }
    if (inst.stopPromise) return inst.stopPromise
    if (inst.keepAliveTimer) {
      clearTimeout(inst.keepAliveTimer)
      inst.keepAliveTimer = null
    }
    const child = inst.proc
    if (!child || child.exitCode !== null || child.signalCode != null) {
      inst.state = 'stopped'
      inst.terminationReason = null
      inst.remoteBusy = false
      inst.busy = false
      inst.proc = null
      inst.pid = null
      inst.port = null
      inst.origin = null
      inst.launchUrl = null
      inst.mcpProxyToken = ''
      inst._internalCookie = ''
      this.emit('status', this.getStatus(spaceId))
      return { ok: true, state: 'stopped' }
    }

    inst.terminationReason = 'stopping'
    inst.state = 'stopping'
    inst.cancelStart?.()

    const exited = new Promise((resolve) => {
      let done = false
      let killTimer = null
      let graceTimer = null
      const finish = () => {
        if (done) return
        done = true
        clearTimeout(killTimer)
        clearTimeout(graceTimer)
        child.off('exit', onExit)
        resolve()
      }
      // 仅在真实 exit 事件到达时结算（绝不提前返回让调用方在旧进程仍占用时启动新实例）
      const onExit = () => finish()
      child.once('exit', onExit)
      // 正常优雅停机：先 SIGTERM，宽限 4s 后强杀，再等进程真正退出（Windows 下 TerminateProcess 为异步）
      // 强制停机：立即 SIGKILL，同样等待 exit 落地
      const sendTerm = () => {
        try {
          if (opts.force) this.killChild(child)
          else child.kill('SIGTERM')
        } catch {
          finish()
        }
      }
      if (opts.force) {
        killTimer = setTimeout(() => {
          // 极端情况下子进程不响应终止：记录并结算，避免调用方永久挂起
          finish()
        }, 4000)
      } else {
        killTimer = setTimeout(() => {
          this.killChild(child)
          if (!done) graceTimer = setTimeout(finish, 4000)
        }, 4000)
      }
      sendTerm()
    })
    const stopPromise = exited.then(() => {
      if (inst.proc === child && child.exitCode === null && child.signalCode == null) {
        throw new Error('未确认空间进程已退出，拒绝重复启动')
      }
      if (this.instances.get(spaceId) === inst) {
        Object.assign(inst, { state: 'stopped', terminationReason: null, proc: null, pid: null, port: null,
          origin: null, launchUrl: null, busy: false, remoteBusy: false, mcpProxyToken: '', _internalCookie: '' })
      }
      return { ok: true, state: 'stopped' }
    }).finally(() => { inst.stopPromise = null })
    inst.stopPromise = stopPromise
    this.emit('status', this.getStatus(spaceId))
    return stopPromise
  }

  async assertInterruptible(spaceId, includeSchedules = false) {
    const inst = this.instances.get(spaceId)
    if (!inst || ['stopped', 'crashed'].includes(inst.state)) return
    const activity = await this.inspectSpaceActivity(spaceId)
    if (this.instances.get(spaceId) !== inst || inst.busy || inst.remoteBusy || activity.unknown || activity.busy || activity.activeTurns ||
        activity.activeJobs.length || (includeSchedules && activity.scheduledTasks.length)) {
      throw new Error('空间正在工作或无法确认空闲，请先在空间列表确认并停止该空间')
    }
  }

  /**
   * 单空间热重载（Q37：增删插件后用户点击「立即重载」时调用，仅重启该空间不影响其他空间）。
   * @param {string} spaceId 空间 ID
   * @param {object} [opts]
   * @param {boolean} [opts.safeMode] 未指定时保留当前实例的启动模式
   */
  async reload(spaceId, opts = {}) {
    const before = this.instances.get(spaceId), activation = before?.activation
    await this.assertInterruptible(spaceId)
    if (this.instances.get(spaceId) !== before || before?.activation !== activation || before?.busy || before?.remoteBusy) {
      throw new Error('空间正在工作或无法确认空闲，请先在空间列表确认并停止该空间')
    }
    const safeMode = opts.safeMode ?? before?.safeMode ?? false
    await this.stop(spaceId, { force: false })
    // stop 完成后旧实例处于 stopped（同对象仍在 instances 中）；start 会识别并清理后重新拉起，
    // 无需也不应再走 assertInterruptible（否则对已停止实例误判）。
    return this.start(spaceId, { safeMode: Boolean(safeMode), regenerate: true })
  }

  /**
   * 停止全部空间 host 子进程（主 host 退出或插件卸载时调用）。
   */
  async stopAll() {
    const tasks = []
    for (const spaceId of [...this.instances.keys()]) {
      tasks.push(this.stop(spaceId, { force: true }).catch(() => {}))
    }
    await Promise.all(tasks)
  }

  /**
   * 采样所有空间的实时硬件指标（内存 RAM MB、CPU%、进程树数量、运行时长、空间磁盘占用）。
   * 采用单次进程表查询 + 3s 内存节流 + 30s 磁盘统计缓存，不阻塞主进程。
   */
  async sampleSpacesMetrics() {
    const now = Date.now()
    if (now - this._metricsCache.ts < 3000 && this._metricsCache.data) {
      return this._metricsCache.data
    }

    const spaces = this.registry?.list?.({ includeArchived: false }) || []
    const activeInstances = []
    for (const [spaceId, inst] of this.instances.entries()) {
      if (inst && inst.pid && ['running', 'keepalive', 'starting'].includes(inst.state)) {
        activeInstances.push({ spaceId, pid: inst.pid, startedAt: inst.startedAt })
      }
    }

    const procTable = new Map()
    if (activeInstances.length > 0) {
      try {
        if (process.platform === 'win32') {
          const psCmd = 'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId),$($_.ParentProcessId),$($_.WorkingSetSize),$([double]$_.KernelModeTime + [double]$_.UserModeTime)" }'
          const { stdout } = await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psCmd], {
            timeout: 2500,
            windowsHide: true,
            maxBuffer: 4 * 1024 * 1024,
          })
          for (const rawLine of String(stdout || '').split(/\r?\n/)) {
            const parts = rawLine.trim().split(',')
            if (parts.length < 4) continue
            const pid = Number(parts[0])
            const ppid = Number(parts[1])
            const rss = Number(parts[2])
            const cpu100ns = Number(parts[3])
            if (Number.isFinite(pid) && pid > 0) {
              procTable.set(pid, {
                ppid: Number.isFinite(ppid) ? ppid : 0,
                rssBytes: Number.isFinite(rss) ? rss : 0,
                cpuSec: Number.isFinite(cpu100ns) ? cpu100ns / 1e7 : 0,
              })
            }
          }
        } else {
          const { stdout } = await execFileAsync('ps', ['-eo', 'pid=,ppid=,rss=,%cpu='], { timeout: 2500 })
          for (const rawLine of String(stdout || '').split(/\r?\n/)) {
            const parts = rawLine.trim().split(/\s+/)
            if (parts.length < 4) continue
            const pid = Number(parts[0])
            const ppid = Number(parts[1])
            const rssKB = Number(parts[2])
            const pcpu = Number(parts[3])
            if (Number.isFinite(pid) && pid > 0) {
              procTable.set(pid, {
                ppid: Number.isFinite(ppid) ? ppid : 0,
                rssBytes: Number.isFinite(rssKB) ? rssKB * 1024 : 0,
                cpuPctDirect: Number.isFinite(pcpu) ? pcpu : 0,
              })
            }
          }
        }
      } catch {
        // 采样超时或受限时优雅降级为仅返回 uptime 与磁盘占用
      }
    }

    const childrenByParent = new Map()
    for (const [pid, row] of procTable.entries()) {
      if (!childrenByParent.has(row.ppid)) childrenByParent.set(row.ppid, [])
      childrenByParent.get(row.ppid).push(pid)
    }

    const cpuCount = Math.max(1, os.cpus()?.length || 1)
    const result = {}

    for (const sp of spaces) {
      const spaceId = sp.id
      const inst = this.instances.get(spaceId)
      let diskBytes = null
      try {
        const cachedDisk = this._diskCache.get(spaceId)
        if (cachedDisk && now - cachedDisk.ts < 30_000) {
          diskBytes = cachedDisk.bytes
        } else if (typeof this.registry?.measureSpaceDisk === 'function') {
          const d = this.registry.measureSpaceDisk(spaceId)
          diskBytes = typeof d?.bytes === 'number' ? d.bytes : null
          this._diskCache.set(spaceId, { ts: now, bytes: diskBytes, files: d?.files || 0 })
        }
      } catch {}

      if (inst && inst.pid && ['running', 'keepalive', 'starting'].includes(inst.state)) {
        if (inst.isolationMode === 'isolated' && inst.controlPlaneScope === 'minimal') {
          result[spaceId] = {
            pid: inst.pid,
            memoryMB: null,
            cpuPercent: null,
            processCount: null,
            uptimeMs: inst.startedAt ? Math.max(0, now - inst.startedAt) : null,
            diskBytes,
            telemetryDisabled: true,
          }
          continue
        }
        const visited = new Set()
        const queue = [inst.pid]
        let totalRss = 0
        let totalCpuSec = 0
        let directCpuPct = 0
        let hasDirectPct = false
        while (queue.length > 0) {
          const p = queue.shift()
          if (visited.has(p)) continue
          const row = procTable.get(p)
          if (!row) continue
          visited.add(p)
          totalRss += row.rssBytes || 0
          if (typeof row.cpuSec === 'number') totalCpuSec += row.cpuSec
          if (typeof row.cpuPctDirect === 'number') {
            hasDirectPct = true
            directCpuPct += row.cpuPctDirect
          }
          const kids = childrenByParent.get(p)
          if (kids) {
            for (const kid of kids) {
              if (!visited.has(kid)) queue.push(kid)
            }
          }
        }

        let cpuPercent = null
        if (visited.size > 0) {
          if (hasDirectPct) {
            cpuPercent = Math.min(100, Math.round((directCpuPct / cpuCount) * 10) / 10)
          } else {
            const prev = this._cpuPrev.get(spaceId)
            if (prev && now > prev.ts && totalCpuSec >= prev.cpuSec) {
              const dtSec = (now - prev.ts) / 1000
              const pct = ((totalCpuSec - prev.cpuSec) / (dtSec * cpuCount)) * 100
              cpuPercent = Math.min(100, Math.max(0, Math.round(pct * 10) / 10))
            } else {
              cpuPercent = 0
            }
            this._cpuPrev.set(spaceId, { cpuSec: totalCpuSec, ts: now })
          }
        }

        result[spaceId] = {
          pid: inst.pid,
          memoryMB: visited.size > 0 ? Math.round((totalRss / (1024 * 1024)) * 10) / 10 : null,
          cpuPercent,
          processCount: visited.size,
          uptimeMs: inst.startedAt ? Math.max(0, now - inst.startedAt) : null,
          diskBytes,
        }
      } else {
        this._cpuPrev.delete(spaceId)
        result[spaceId] = {
          pid: null,
          memoryMB: null,
          cpuPercent: null,
          processCount: 0,
          uptimeMs: null,
          diskBytes,
        }
      }
    }

    this._metricsCache = { ts: now, data: result }
    return result
  }

  /** @param {import('node:child_process').ChildProcess} child */
  killChild(child) {
    try {
      if (child && child.exitCode === null && child.signalCode == null) {
        child.kill('SIGKILL')
      }
    } catch {
      // 忽略已退出
    }
  }
}
