import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { SpaceHostManager } from '../host-manager.js'
import { WorkspaceRegistry } from '../registry.js'
import { dial, runtimeDirectory } from './owner-channel.js'

const entry = fileURLToPath(new URL('../../tools/hall-owner.mjs', import.meta.url))
const transient = new Set(['ENOENT', 'ECONNREFUSED', 'EPIPE', 'EBUSY'])

function boot(opts) {
  return new Promise((resolve, reject) => {
    const env = { ...process.env }
    for (const key of Object.keys(env)) if (/^DSH_HALL_|^DSH_WORKSPACES_/i.test(key)) delete env[key]
    Object.assign(env, { DSH_HOME: opts.mainHome, ELECTRON_RUN_AS_NODE: '1', DSH_HALL_BOOT: JSON.stringify(opts) })
    const child = spawn(opts.executablePath, [entry], { cwd: opts.mainHome, detached: true, windowsHide: true,
      env, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] })
    const timer = setTimeout(() => finish(new Error('独立管理器启动超时')), 30000)
    function finish(error) {
      clearTimeout(timer)
      child.unref()
      if (child.connected) child.disconnect()
      if (error) reject(error)
      else resolve()
    }
    child.once('message', msg => finish(msg.ok || msg.code === 'EADDRINUSE' ? null : new Error(msg.error)))
    child.once('error', finish)
    child.once('exit', () => finish(new Error('独立管理器启动时提前退出')))
  })
}

// Synchronous view for callers of getStatus(), instances, verifyMcpProxyToken().
// No lifecycle operation ever falls back to spawning an unmanaged local child.
class RemoteManager extends SpaceHostManager {
  getStatus(id) {
    if (this.online) return super.getStatus(id)
    return { spaceId: id, state: 'starting', busy: true, lastError: '等待与空间管理器同步' }
  }
  async stopAll() { /* Plugin unload is only a disconnect; the shell owns shutdown. */ }
  spawnChild() { throw new Error('仅独立管理器可创建空间进程') }
  update(row) {
    const prev = this.instances.get(row.spaceId)
    if (prev && prev.startedAt === row.startedAt) Object.assign(prev, row)
    else this.instances.set(row.spaceId, row)
    if (this.online && (!prev || this.listenerCount('status'))) this.emit('status', this.getStatus(row.spaceId))
  }
}

function connect(opts, shell) {
  const mainHome = opts.mainHome || opts.registry?.mainHome
  const registry = opts.registry || new WorkspaceRegistry({ mainHome })
  let proxyUrl = '', published = '', ownerPid, connected, closed = false, seq = 0, pending, stopping = false
  const hostManager = new RemoteManager({ ...opts, registry, getMcpProxyUrl: () => proxyUrl })
  const dir = runtimeDirectory(mainHome)
  const calls = new Map()
  function invoke(channel, method, args) {
    if (channel.socket.destroyed) throw new Error('空间管理器连接已断开')
    return new Promise((resolve, reject) => {
      const id = ++seq
      const timer = setTimeout(() => {
        calls.delete(id)
        reject(new Error(`空间管理操作超时，请先核实状态：${method}`))
      }, Math.max(120000, hostManager.bootTimeoutMs + 30000))
      calls.set(id, (err, value) => {
        clearTimeout(timer)
        calls.delete(id)
        if (err) reject(err)
        else resolve(value)
      })
      channel.send({ seq: id, method, args })
    })
  }
  async function open() {
    let channel
    try { channel = await dial(dir, 'owner') }
    catch (e) {
      if (!shell || !transient.has(e.code)) throw e
      if (!hostManager.install.executablePath) throw new Error('缺少独立管理器可执行文件')
      await boot({ mainHome, installAnchor: hostManager.install.installAnchor,
        executablePath: hostManager.install.executablePath, keepAliveMs: hostManager.keepAliveMs, bootTimeoutMs: hostManager.bootTimeoutMs })
      channel = await dial(dir, 'owner')
    }
    if (closed) { channel.socket.destroy(); throw new Error('管理连接已关闭') }
    connected = channel
    channel.on('close', () => {
      if (connected !== channel) return
      hostManager.online = false
      hostManager.instances.clear()
      proxyUrl = ''
      connected = null
      for (const settle of calls.values()) settle(new Error('空间管理器连接已断开，未自动重发操作'))
    })
    channel.on('message', msg => {
      if (msg.status) return hostManager.update(msg.status)
      calls.get(msg.seq)?.(msg.error ? new Error(msg.error) : null, msg.value)
    })
    try {
      const state = await invoke(channel, 'connect', [shell ? 'shell' : 'main', opts.hallOrigin || ''])
      ownerPid = state.ownerPid
      proxyUrl = state.proxyUrl
      for (const row of state.instances) hostManager.update(row)
      if (!shell && published) await invoke(channel, 'mainProxy', [published])
      hostManager.online = true
      return channel
    } catch (e) { channel.socket.destroy(); throw e }
  }
  function ensure() {
    if (closed || stopping) return Promise.reject(new Error('管理连接已关闭'))
    if (hostManager.online) {
      // Windows can report a dead child before its pipe emits 'close'.
      let ended = connected.socket.destroyed
      try { process.kill(ownerPid, 0) } catch (e) { if (e.code === 'ESRCH') ended = true }
      if (!ended) return Promise.resolve(connected)
      const old = connected
      old.socket.destroy()
      old.emit('close')
    }
    if (!pending) pending = open().finally(() => { pending = null })
    return pending
  }
  const call = async (method, ...args) => invoke(await ensure(), method, args)
  for (const method of ['start', 'stop', 'reload', 'inspectSpaceActivity', 'refreshActivity', 'assertInterruptible',
    'sampleSpacesMetrics', 'closeTab', 'startKeepAliveSpaces']) hostManager[method] = (...args) => call(method, ...args)
  hostManager.setBusy = (id, busy) => { void call('setBusy', id, Boolean(busy)).catch(() => {}) }
  const ready = ensure().then(() => true)
  ready.catch(() => {}) // Cordis apply is synchronous; subsequent operations still reject on connection failure.
  return {
    hostManager, ready, get ownerPid() { return ownerPid },
    async ensure() { await ensure(); return true },
    async setMainProxyUrl(url) {
      const result = await call('mainProxy', url)
      if (!shell) published = url
      return result
    },
    async close({ all = false } = {}) {
      if (closed) return
      let result
      if (all && shell) {
        const channel = await ensure()
        stopping = true
        try { result = await invoke(channel, 'shutdown', []) } catch (e) { stopping = false; throw e }
        // No termination signal: wait for this authenticated worker to leave.
        const until = Date.now() + 3000
        for (;;) {
          try { process.kill(ownerPid, 0) } catch (e) { if (e.code === 'ESRCH') break; throw e }
          if (Date.now() > until) throw new Error('尚未确认空间管理器退出')
          await delay(30)
        }
      }
      closed = true
      connected?.socket.destroy()
      return result
    },
  }
}

/** Main Host: connect only. Never boot a second owner or stop other clients. */
export function connectOwnerSync(opts) { return connect(opts, false) }

/** Desktop shell: attach to an existing manager or start the per-home owner. */
export async function connectOwner(opts) {
  const owner = connect(opts, true)
  await owner.ready
  return owner
}
