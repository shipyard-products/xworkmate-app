import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import { SpaceHostManager } from '../host-manager.js'
import { dial } from './owner-channel.js'

// A PID alone never confers control; even a live stale PID only blocks a start.
function alive(pid) {
  if (!Number.isSafeInteger(pid) || pid < 1) return true
  try { process.kill(pid, 0); return true } catch (e) { return e.code !== 'ESRCH' }
}

export class OwnerManager extends SpaceHostManager {
  constructor(opts) {
    super(opts)
    this.dir = opts.dir
    this.blocked = new Set()
  }

  async start(id, opts = {}) {
    if (this.blocked.has(id)) throw new Error('旧空间的身份或退出状态未确认，拒绝重复启动')
    return super.start(id, opts)
  }

  spawnChild(exe, args, opts) {
    const id = opts.env.DSH_WORKSPACES_SPACE_ID
    const { spaceId, startedAt, safeMode, isolationMode, controlPlaneScope, mcpProxyToken } = this.instances.get(id)
    const generation = randomUUID()
    opts.env.DSH_HALL_RESUME = JSON.stringify({
      spaceId, startedAt, safeMode, isolationMode, controlPlaneScope, mcpProxyToken, generation,
      initialProxy: opts.env.DSH_WORKSPACES_BRIDGE_URL || '',
    })
    args.unshift(`--import=${new URL('./owner-space.js', import.meta.url).href}`)
    const child = super.spawnChild(exe, args, { ...opts, detached: true })
    child.once('exit', () => {
      // Windows termination may skip the child's own exit handler.
      const file = path.join(this.dir, `space-${id}.json`)
      try {
        const marker = JSON.parse(fs.readFileSync(file, 'utf8'))
        if (marker.pid === child.pid && marker.generation === generation) fs.unlinkSync(file)
      } catch {}
    })
    return child
  }

  async recover() {
    const names = fs.readdirSync(this.dir).filter(n => /^space-[a-z0-9][a-z0-9_-]{1,63}\.json$/.test(n))
    await Promise.all(names.map(async name => {
      const id = name.slice(6, -5), file = path.join(this.dir, name)
      let channel
      try {
        const stat = fs.lstatSync(file)
        if (!stat.isFile() || stat.size > 512) throw new Error()
        const marker = JSON.parse(fs.readFileSync(file, 'utf8'))
        if (!alive(marker.pid)) { fs.unlinkSync(file); return }
        if (!this.registry.get(id) || !/^[a-f0-9-]{36}$/.test(marker.generation)) throw new Error()
        channel = await dial(this.dir, `space-${id}`)
        const info = await new Promise((resolve, reject) => {
          const timer = setTimeout(() => { channel.socket.destroy(); reject(new Error()) }, 3000)
          const fail = () => { clearTimeout(timer); reject(new Error()) }
          channel.once('close', fail)
          channel.once('message', msg => {
            channel.off('close', fail)
            clearTimeout(timer)
            resolve(msg)
          })
          channel.send({ action: 'observe', generation: marker.generation })
        })
        if (info.pid !== marker.pid || info.generation !== marker.generation || info.spaceId !== id ||
            !Number.isFinite(info.startedAt) || !['normal', 'isolated'].includes(info.isolationMode) ||
            !['minimal', 'full'].includes(info.controlPlaneScope) || typeof info.safeMode !== 'boolean' ||
            !/^[a-f0-9]{48}$/.test(info.mcpProxyToken) || channel.socket.destroyed) throw new Error()
        this.adopt(channel, info)
      } catch {
        channel?.socket.destroy()
        this.blocked.add(id)
        this.instances.set(id, { spaceId: id, state: 'starting', busy: true, lastError: '未能验证旧空间，未接管' })
      }
    }))
  }

  async stop(id, opts = {}) {
    if (this.blocked.has(id)) throw new Error('旧空间未通过核验，未发送停止命令')
    return super.stop(id, opts)
  }

  adopt(channel, info) {
    const { pid, spaceId: id, generation, safeMode, isolationMode, controlPlaneScope, mcpProxyToken, startedAt } = info
    const proc = Object.assign(new EventEmitter(), {
      pid, exitCode: null, signalCode: null,
      kill: () => channel.send({ action: 'stop', generation }),
    })
    const inst = {
      spaceId: id, state: 'starting', safeMode, isolationMode, controlPlaneScope, mcpProxyToken,
      startedAt, pid, proc, stderrTail: [], busy: false, lastError: null, doctorLease: null, initialProxy: info.initialProxy,
    }
    this.instances.set(id, inst)
    const timeout = setTimeout(() => {
      if (inst.state === 'starting' && !this.blocked.has(id)) {
        inst.lastError = '认回的空间未在启动时限内就绪'
        rejectReady(new Error(inst.lastError))
        this.emit('status', this.getStatus(id))
      }
    }, Math.max(1000, Math.min(this.bootTimeoutMs, this.bootTimeoutMs - (Date.now() - startedAt))))
    timeout.unref()
    let resolveReady, rejectReady
    inst.startPromise = new Promise((resolve, reject) => { resolveReady = resolve; rejectReady = reject })
    inst.startPromise.catch(() => {})
    const ready = msg => {
      if (inst.state !== 'starting' || msg.generation !== generation || msg.pid !== pid || !msg.launchUrl) return
      const match = /^http:\/\/127\.0\.0\.1:(\d{1,5})\/\?token=\S+$/.exec(msg.launchUrl)
      if (!match || Number(match[1]) > 65535) return channel.socket.destroy()
      clearTimeout(timeout)
      Object.assign(inst, { state: 'running', launchUrl: msg.launchUrl, port: Number(match[1]),
        origin: `http://127.0.0.1:${match[1]}`, readyMs: msg.readyMs, startPromise: null })
      resolveReady({ ...this.getStatus(id), reused: true })
      this.emit('status', this.getStatus(id))
    }
    channel.on('close', () => {
      clearTimeout(timeout)
      const deadline = Date.now() + 2500
      const check = () => {
        if (alive(pid)) {
          if (Date.now() < deadline) return setTimeout(check, 50)
          this.blocked.add(id)
          inst.state = 'starting'
          inst.busy = true
          inst.lastError = '旧空间管理连接中断，未确认退出'
        } else {
          proc.exitCode = 0
          const stopped = inst.state === 'stopping'
          Object.assign(inst, { state: stopped ? 'stopped' : 'crashed', proc: null, pid: null, busy: false,
            lastError: stopped ? null : '认回的空间已退出', terminationReason: null })
        }
        Object.assign(inst, { port: null, origin: null, launchUrl: null, mcpProxyToken: '', startPromise: null,
          remoteBusy: false, _internalCookie: '' })
        rejectReady(new Error('认回的空间已断开'))
        if (proc.exitCode !== null) proc.emit('exit', 0, null)
        this.emit('status', this.getStatus(id))
      }
      check()
    })
    channel.on('message', ready)
    ready(info)
  }
}
