/**
 * 零补丁多根沙箱服务提供者（`dsh-workspaces/sandbox`）。
 *
 * 依据 P0-03 源码实锤设计：
 * - 在空间 `cordis.patch.yml` 中禁用官方单根 `id: sandbox` 后挂载本模块，同步注册 `ctx.sandbox`；
 * - Windows 平台：逐根规范化 `[workspaceRoot, ...additionalWritableRoots]`，为每个目录独立物化确定性
 *   `workspaceWriteSid(root)` standing ACE（共享跨会话 O(1) 跳过、移除即刻失效），并拉起本包内置的
 *   `multi-root-runner.js` 执行多 SID Win32 `WRITE_RESTRICTED` 受限令牌隔离；
 * - 权限模式解耦（Q44）：`read-only` 时传零 write SID，所有目录 standing ACE 自动失活；
 * - 非 Windows 平台：直接委托官方 `LocalSandboxProvider`（Linux bwrap/Landlock 与 macOS Seatbelt 原生已多根）；
 * - 注册 `system-prompt/assemble` waterfall 钩子，修正 `sandbox:policy` 中 Windows 过时的「仅文件工具生效」提示。
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { importCorePackage, resolveDshInstall } from './paths.js'
import { safeRemoveDir } from './fs-utils.js'

export const name = 'dsh-workspaces-sandbox'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const MULTI_ROOT_RUNNER_PATH = path.join(__dirname, 'multi-root-runner.js')

const WINDOWS_ACL_DENIAL_SIGNATURES = [
  'access is denied',
  'access to the path',
  'permission denied',
  'operation not permitted',
]

const WINDOWS_ACL_FAILURE_RULES = [
  {
    allowedExitCodes: [127],
    fatalSignatures: ['windows-acl-run: '],
  },
]

const OUTDATED_WINDOWS_HINT = 'On Windows, these additional grants apply to file tools only, not sandboxed processes.'
const UPDATED_WINDOWS_HINT = 'All additional writable directories are enforced for both file tools and sandboxed Windows PowerShell/terminal processes.'

/**
 * 构建 `ctx.sandbox` 多根服务实现。
 */
export class MultiRootSandboxProvider {
  /**
   * @param {object} ctx Cordis Context
   * @param {object} config 插件配置 `{ spaceId?, installAnchor? }`
   */
  constructor(ctx, config = {}) {
    this.ctx = ctx
    this.spaceId = config.spaceId || ''
    const installInfo = resolveDshInstall({ ctx, installAnchor: config.installAnchor })
    this.installAnchor = installInfo.installAnchor

    /** @type {Map<string, any>} canonicalRoot -> AclWriteGrant（standing ACE 缓存） */
    this.workspaceGrants = new Map()
    /** @type {Map<string, { dir: string, writeSid: string, grant: any }>} `${sessionId}|${mainRoot}` -> temp grant */
    this.tempCapabilities = new Map()

    /** 懒加载缓存的核心包引用 */
    this.corePromise = null
    /** 非 Windows 平台的官方回退 provider */
    this.fallbackProvider = null
    this.closed = false
  }

  /**
   * 懒加载内核沙箱依赖包（仅经 installAnchor 动态解析，绝不静态 import）。
   */
  async loadCore() {
    if (!this.corePromise) {
      this.corePromise = (async () => {
        const sandboxMod = await importCorePackage(this.installAnchor, '@deepseek-ai/dsh-sandbox')
        if (process.platform === 'win32') {
          const aclMod = await importCorePackage(this.installAnchor, '@deepseek-ai/dsh-sandbox-windows-acl')
          return { sandboxMod, aclMod, localMod: null }
        }
        const localMod = await importCorePackage(this.installAnchor, '@deepseek-ai/dsh-sandbox-local')
        return { sandboxMod, aclMod: null, localMod }
      })()
    }
    return this.corePromise
  }

  /**
   * 返回当前沙箱后端描述（与官方 `LocalSandboxProvider.describe()` 契约一致）。
   * @param {AbortSignal} [signal]
   */
  async describe(signal) {
    signal?.throwIfAborted()
    if (process.platform === 'win32') {
      return { runner: 'windows-acl', enforcement: 'partial' }
    }
    const { localMod } = await this.loadCore()
    if (localMod?.LocalSandboxProvider && !this.fallbackProvider) {
      this.fallbackProvider = new localMod.LocalSandboxProvider(this.ctx)
    }
    return this.fallbackProvider?.describe?.(signal)
  }

  /**
   * 包裹待执行 argv，施加多根文件写围栏。
   * @param {readonly string[]} argv 原始子进程命令与参数
   * @param {object} policy SandboxPolicy `{ mode, workspaceRoot, additionalWritableRoots?, sessionId? }`
   * @param {AbortSignal} [signal]
   */
  async confine(argv, policy, signal) {
    signal?.throwIfAborted()
    if (this.closed) throw new Error('Sandbox provider is closed')
    if (process.platform !== 'win32') {
      const { localMod } = await this.loadCore()
      signal?.throwIfAborted()
      if (this.closed) throw new Error('Sandbox provider is closed')
      if (!this.fallbackProvider) {
        this.fallbackProvider = new localMod.LocalSandboxProvider(this.ctx)
      }
      return this.fallbackProvider.confine(argv, policy, signal)
    }

    const { sandboxMod, aclMod } = await this.loadCore()
    signal?.throwIfAborted()
    if (this.closed) throw new Error('Sandbox provider is closed')
    if (!['read-only','workspace-write'].includes(policy?.mode)) {
      throw new sandboxMod.SandboxPreparationError('workspaces-sandbox: unsupported mode', 'SANDBOX_PREPARATION_FAILED')
    }
    const runnerPrefix = [
      process.execPath,
      '--expose-internals',
      MULTI_ROOT_RUNNER_PATH,
      '--install-anchor',
      this.installAnchor,
    ]

    if (policy.mode === 'read-only') {
      return {
        argv: [
          ...runnerPrefix,
          '--workspace', policy.workspaceRoot,
          '--temp', os.tmpdir(),
          '--mode', 'read-only',
          '--',
          ...argv,
        ],
        enforcement: 'partial',
        denialSignatures: WINDOWS_ACL_DENIAL_SIGNATURES,
        runnerFailureRules: WINDOWS_ACL_FAILURE_RULES,
      }
    }

    // workspace-write：通过官方 workspaceWritableRoots 统一校验主根 + 全部附加根（拒绝缺失/非目录/符号链接）
    const roots = sandboxMod.workspaceWritableRoots(policy)
    if (!Array.isArray(roots) || roots.length === 0) {
      throw new sandboxMod.SandboxPreparationError(
        'workspaces-sandbox: workspaceWritableRoots 返回空集合，拒绝无保护执行。',
        'SANDBOX_PREPARATION_FAILED',
      )
    }

    // 校验系统临时目录不落在任意一个可写根内部
    const hostTemp = os.tmpdir()
    for (const root of roots) {
      let inside = false
      try {
        inside = aclMod.isTempRootInsideWorkspace(root, hostTemp)
      } catch (err) {
        throw new sandboxMod.SandboxPreparationError(
          `workspaces-sandbox: 校验临时目录与可写根关系失败 (${root}): ${err?.message || err}`,
          'SANDBOX_PREPARATION_FAILED',
          { cause: err },
        )
      }
      if (inside) {
        throw new sandboxMod.SandboxPreparationError(
          `workspaces-sandbox: TEMP 目录 (${hostTemp}) 位于可写根目录 (${root}) 内部，拒绝执行。`,
          'SANDBOX_INVALID_TEMP_ROOT',
        )
      }
    }

    // agentless 调用：把所有目录交给 runner 自行创建与清理私有 temp
    if (policy.sessionId === undefined) {
      const args = [
        ...runnerPrefix,
        '--workspace', roots[0],
        '--temp', hostTemp,
        '--mode', 'workspace-write',
      ]
      for (const root of roots) {
        args.push('--writable-dir', root)
      }
      args.push('--', ...argv)
      return {
        argv: args,
        enforcement: 'partial',
        denialSignatures: WINDOWS_ACL_DENIAL_SIGNATURES,
        runnerFailureRules: WINDOWS_ACL_FAILURE_RULES,
      }
    }

    // 会话级调用：逐根物化独立确定性 standing ACE（O(1) 缓存复用）+ 每会话私有随机 temp
    const rootSids = []
    for (const root of roots) {
      const sid = aclMod.workspaceWriteSid(root)
      if (!this.workspaceGrants.has(root)) {
        let grant
        try {
          grant = aclMod.AclWriteGrant.create(sid)
          grant.add(root, true)
        } catch (err) {
          if (grant) {
            try { grant.dispose() } catch {}
          }
          throw new sandboxMod.SandboxPreparationError(
            `workspaces-sandbox: 物化目录写权限 ACE 失败 (${root}): ${err?.message || err}`,
            'SANDBOX_PREPARATION_FAILED',
            { cause: err },
          )
        }
        this.workspaceGrants.set(root, grant)
      }
      rootSids.push({ root, sid })
    }

    const tempCap = this.ensureTempCapability(policy.sessionId, roots[0], sandboxMod, aclMod)
    const args = [
      ...runnerPrefix,
      '--workspace', roots[0],
      '--temp', tempCap.dir,
      '--mode', 'workspace-write',
    ]
    for (const { root, sid } of rootSids) {
      args.push('--writable-dir', root, '--write-sid', sid)
    }
    args.push('--temp-write-sid', tempCap.writeSid, '--', ...argv)

    return {
      argv: args,
      enforcement: 'partial',
      denialSignatures: WINDOWS_ACL_DENIAL_SIGNATURES,
      runnerFailureRules: WINDOWS_ACL_FAILURE_RULES,
    }
  }

  /**
   * 为 `(sessionId, mainRoot)` 分配或复用带独立 SID 的私有临时目录（防同空间兄弟会话互访 temp）。
   */
  ensureTempCapability(sessionId, mainRoot, sandboxMod, aclMod) {
    if (this.closed) throw new Error('Sandbox provider is closed')
    const key = JSON.stringify([String(sessionId), mainRoot])
    const existing = this.tempCapabilities.get(key)
    if (existing) {
      if (ownsTemp(existing)) return existing
      this.tempCapabilities.delete(key)
      try { existing.grant.dispose() } catch {}
    }

    let tempDir
    try {
      tempDir = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'dsh-ws-'))
    } catch (err) {
      throw new sandboxMod.SandboxPreparationError(
        `workspaces-sandbox: 创建私有临时目录失败: ${err?.message || err}`,
        'SANDBOX_PREPARATION_FAILED',
        { cause: err },
      )
    }

    let grant, tempSid, identity
    try {
      identity = fs.lstatSync(tempDir, {bigint:true})
      tempSid = aclMod.tempWriteSid(tempDir)
      grant = aclMod.AclWriteGrant.create(tempSid)
      grant.add(tempDir)
    } catch (err) {
      if (grant) {
        try { grant.dispose() } catch {}
      }
      if (ownsTemp({dir:tempDir,identity})) try { safeRemoveDir(tempDir) } catch {}
      throw new sandboxMod.SandboxPreparationError(
        `workspaces-sandbox: 物化私有临时目录 ACE 失败: ${err?.message || err}`,
        'SANDBOX_PREPARATION_FAILED',
        { cause: err },
      )
    }

    const cap = { dir: tempDir, writeSid: tempSid, grant, identity }
    this.tempCapabilities.set(key, cap)
    return cap
  }

  /**
   * 释放所有私有 temp grant 并删除私有 temp 目录；standing workspace ACE 保留作跨会话复用缓存。
   */
  dispose() {
    if (this.closed) return
    this.closed = true
    try { this.fallbackProvider?.dispose?.() } catch {}
    for (const cap of this.tempCapabilities.values()) {
      try { cap.grant?.dispose?.() } catch {}
      if (ownsTemp(cap)) try { safeRemoveDir(cap.dir) } catch {}
    }
    this.tempCapabilities.clear()
    for (const grant of this.workspaceGrants.values()) {
      try { grant?.dispose?.() } catch {}
    }
    this.workspaceGrants.clear()
  }
}

function ownsTemp({dir,identity}) {
  try {
    const st = fs.lstatSync(dir,{bigint:true})
    return st.isDirectory() && st.dev === identity.dev && st.ino === identity.ino &&
      st.birthtimeNs === identity.birthtimeNs && !path.relative(dir,fs.realpathSync.native(dir))
  } catch { return false }
}

/**
 * Cordis 插件入口：注册多根 `ctx.sandbox`，并挂钩 `system-prompt/assemble` 修正 Windows 多根说明文案。
 * @param {object} ctx Cordis Context
 * @param {object} config 插件配置
 */
export function apply(ctx, config = {}) {
  const disposers = []
  const provider = new MultiRootSandboxProvider(ctx, config)
  ctx.provide('sandbox', provider)
  disposers.push(() => provider.dispose())

  // Windows 平台下修正 sandbox:policy 过时的「仅文件工具生效」说明文案（P0-03）
  // 严守 Cordis waterfall 契约：(assembly, context, next) 必须 await next() 并返回结果，绝不可返回 undefined！
  if (process.platform === 'win32' && typeof ctx.on === 'function') {
    try {
      const offPrompt = ctx.on('system-prompt/assemble', async (assembly, _context, next) => {
        const out = typeof next === 'function' ? await next() : assembly
        try {
          if (out && Array.isArray(out.contexts)) {
            for (const item of out.contexts) {
              if (item && item.name === 'sandbox:policy' && typeof item.text === 'string') {
                if (item.text.includes(OUTDATED_WINDOWS_HINT)) {
                  item.text = item.text.replace(OUTDATED_WINDOWS_HINT, UPDATED_WINDOWS_HINT)
                }
              }
            }
          }
        } catch {}
        return out
      })
      if (typeof offPrompt === 'function') disposers.push(offPrompt)
    } catch (err) {
      ctx.logger?.warn?.('[dsh-workspaces/sandbox] 挂载 system-prompt/assemble 钩子失败: %s', err?.message || err)
    }

    // 可选注册官方 Windows ACL 诊断技能
    try {
      ctx.inject?.(['skills'], (scoped) => {
        provider.loadCore().then(({ aclMod }) => {
          if (typeof aclMod?.registerAclDiagnosisSkill === 'function') {
            aclMod.registerAclDiagnosisSkill(scoped)
          }
        }).catch(() => {})
      })
    } catch {
      // skills 服务未启用时静默跳过
    }
  }

  ctx.logger?.info?.('[dsh-workspaces/sandbox] 零补丁多根沙箱服务已就绪 (platform=%s)', process.platform)
  return () => {
    for (const off of disposers.reverse()) {
      try { off() } catch {}
    }
  }
}

export default { name, apply }
