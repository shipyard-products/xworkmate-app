// Local IPC only. Public proofs in the user's private runtime directory are
// short lived; launch URLs, private keys and bridge tokens never go into them.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import net from 'node:net'
import { createHash, generateKeyPairSync, randomUUID, sign, verify } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'

export function runtimeDirectory(mainHome) {
  if (!mainHome || !path.isAbsolute(mainHome)) throw new Error('缺少管理器主目录')
  const home = fs.realpathSync.native(mainHome)
  const dir = path.join(home, '.workspace-runtime')
  if (!fs.existsSync(dir)) {
    try {
      fs.mkdirSync(dir, { mode: 0o700 })
      if (process.platform === 'win32') {
        const system = path.join(process.env.SystemRoot, 'System32')
        const run = (exe, args) => execFileSync(path.join(system, exe), args, { windowsHide: true, encoding: 'utf8', timeout: 5000 })
        const sid = run('whoami.exe', ['/user', '/fo', 'csv', '/nh']).match(/S-1-\d+(?:-\d+)+/i)?.[0]
        if (!sid) throw new Error('未能确认当前用户')
        run('icacls.exe', [dir, '/inheritance:r', '/grant:r', `*${sid}:(OI)(CI)F`])
      }
      fs.writeFileSync(path.join(dir, 'v1'), '', { flag: 'wx', mode: 0o600 })
    } catch (e) { if (e.code !== 'EEXIST') throw e }
  }
  const st = fs.lstatSync(dir)
  if (!st.isDirectory() || st.isSymbolicLink() || !fs.existsSync(path.join(dir, 'v1')) ||
      (process.getuid && (st.uid !== process.getuid() || (st.mode & 0o077)))) throw new Error('管理通道目录不可用或权限异常')
  return dir
}

function endpoint(dir, role) {
  // consumer-<id> is the restricted, explicit-binding consumer endpoint used by
  // main / isolated workspaces. It is a separate role (and therefore a separate
  // pipe/socket) from owner/relay/space-*; ordinary proxy tokens cannot use it.
  if (!/^(owner|relay|space-[a-z0-9_-]{2,64}|consumer-[a-z0-9][a-z0-9_-]{1,63})$/.test(role)) throw new Error('管理通道名称无效')
  const canonical = process.platform === 'win32' ? dir.toLowerCase() : dir
  const hash = createHash('sha256').update(`${canonical}\0${role}`).digest('hex').slice(0, 40)
  if (process.platform === 'win32') return `\\\\.\\pipe\\dsh-hall-${hash}`
  // Leave room for platforms with a short sockaddr_un.sun_path.
  const socket = path.join(dir, `${role}.sock`)
  return Buffer.byteLength(socket) < 100 ? socket : path.join(os.tmpdir(), `dsh-hall-${hash}.sock`)
}

// The peer proves both write access to this home's private directory and
// possession of its ephemeral private key. A role-bound, two-nonce signature
// prevents replay and prevents a space endpoint masquerading as the owner.
function authenticate(socket, dir, role, side) {
  return new Promise((resolve, reject) => {
    const channel = new EventEmitter()
    channel.socket = socket
    const own = randomUUID()
    const local = path.join(dir, `proof-${own}`)
    let peer, trusted = false, buffer = '', rejected = false
    const timeout = setTimeout(() => socket.destroy(), 5000)
    const cleanup = () => { clearTimeout(timeout); try { fs.unlinkSync(local) } catch {} }
    socket.on('error', () => socket.destroy())
    socket.on('close', () => {
      cleanup()
      if (!trusted) reject(Object.assign(new Error('本机管理通道未通过身份核验'),{code:rejected?'BAD_PROOF':'HANDSHAKE_CLOSED'}))
      else channel.emit('close')
    })
    const send = value => {
      if (socket.destroyed || socket.writableLength > 16 * 1024 * 1024) return socket.destroy()
      socket.write(JSON.stringify(value) + '\n')
    }
    channel.send = send
    socket.setEncoding('utf8')
    const { privateKey, publicKey } = generateKeyPairSync('ed25519')
    try {
      channel.publicKey = publicKey.export({ format: 'pem', type: 'spki' })
      fs.writeFileSync(local, channel.publicKey, { flag: 'wx', mode: 0o600 })
      send({ nonce: own })
    } catch { socket.destroy(); return }
    socket.on('data', chunk => {
      try {
        buffer += chunk
        if (buffer.length > (trusted ? 16 * 1024 * 1024 : 16384)) throw new Error()
        for (let i; (i = buffer.indexOf('\n')) >= 0;) {
          const msg = JSON.parse(buffer.slice(0, i))
          buffer = buffer.slice(i + 1)
          if (!peer) {
            if (typeof msg.nonce !== 'string' || !/^[a-f0-9-]{36}$/.test(msg.nonce) || msg.nonce === own) throw new Error()
            peer = msg.nonce
            const file = path.join(dir, `proof-${peer}`)
            const stat = fs.lstatSync(file)
            if (!stat.isFile() || stat.size > 512) throw new Error()
            const key = fs.readFileSync(file)
            const proof = Buffer.from(`${role}:${side}:${own}:${peer}`)
            send({ signature: sign(null, proof, privateKey).toString('base64') })
            channel.peerKey = key
          } else if (!trusted) {
            const proof = Buffer.from(`${role}:${1 - side}:${peer}:${own}`)
            if (!verify(null, proof, channel.peerKey, Buffer.from(msg.signature, 'base64'))) throw new Error()
            cleanup()
            trusted = true
            // A first application packet may share the signature's TCP/pipe read.
            socket.pause()
            resolve(channel)
            setImmediate(() => { socket.resume(); if (buffer.includes('\n')) socket.emit('data', '') })
            return
          } else channel.emit('message', msg)
        }
      } catch (e) {
        rejected = !['EPERM','EACCES','EBUSY'].includes(e?.code)
        socket.destroy()
      }
    })
  })
}

export async function dial(dir, role) {
  const address = endpoint(dir, role)
  for (let attempt=0;;attempt++) {
    const socket = net.createConnection(address)
    try {
      await new Promise((resolve, reject) => {
        socket.once('error', reject)
        socket.once('connect', resolve)
      })
      return await authenticate(socket, dir, role, 0)
    } catch (e) {
      socket.destroy()
      // Windows can briefly accept a pipe for a worker that just exited.
      // Only reconnect before any application packet. Never reuse challenges,
      // accept a bad signature or replay work on a different connection.
      if (attempt>=2 || e.code!=='HANDSHAKE_CLOSED') throw e
      await delay(40*(attempt+1))
    }
  }
}

export async function listen(dir, role, onConnect) {
  const key = endpoint(dir, role)
  const server = net.createServer(socket => {
    authenticate(socket, dir, role, 1).then(onConnect).catch(() => socket.destroy())
  })
  server.maxConnections = 64
  if (process.platform !== 'win32' && fs.existsSync(key)) {
    // Only a stale, local Unix socket owned by this account may be removed.
    const stat = fs.lstatSync(key)
    if (stat.isSocket() && stat.uid === process.getuid()) {
      const probe = net.createConnection(key)
      await new Promise(resolve => {
        probe.on('connect', () => { probe.destroy(); resolve() })
        probe.on('error', err => {
          if (err.code === 'ECONNREFUSED') {
            try { if (fs.lstatSync(key).ino === stat.ino) fs.unlinkSync(key) } catch {}
          }
          resolve()
        })
      })
    }
  }
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(key, resolve)
  })
  return server
}
