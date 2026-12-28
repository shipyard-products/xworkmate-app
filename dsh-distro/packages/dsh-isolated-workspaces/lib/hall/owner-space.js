// Imported only by an enhanced workspace web Host, before the DSH entry point.
// Keep its own recovery endpoint alive independently of the manager's stdio.
import fs from 'node:fs'
import path from 'node:path'
import { isMainThread } from 'node:worker_threads'
import { listen, runtimeDirectory } from './owner-channel.js'

if (isMainThread && process.env.DSH_HALL_RESUME) {
  const info = JSON.parse(process.env.DSH_HALL_RESUME)
  delete process.env.DSH_HALL_RESUME
  // fork() inherits execArgv. Do not preload this bootstrap in any descendants.
  const flag = process.execArgv.indexOf(`--import=${import.meta.url}`)
  if (flag !== -1) process.execArgv.splice(flag, 1)
  const dir = runtimeDirectory(process.env.DSH_WORKSPACES_MAIN_HOME)
  if (info.isolationMode === 'normal' && info.initialProxy) {
    const { startRelay } = await import('./owner-relay.js')
    await startRelay(dir, info)
  }
  const role = `space-${info.spaceId}`
  const file = path.join(dir, `${role}.json`)
  const clients = new Set()
  const server = await listen(dir, role, channel => {
    channel.on('message', msg => {
      if (msg.generation !== info.generation) return channel.socket.destroy()
      if (msg.action === 'observe') {
        clients.add(channel)
        channel.send({ ...info, pid: process.pid })
      } else if (msg.action === 'stop' && clients.has(channel)) {
        // Do not signal a PID recovered from disk. Only this process can exit.
        process.exit(0)
      } else channel.socket.destroy()
    })
    channel.on('close', () => clients.delete(channel))
    channel.socket.unref()
  })
  server.unref()
  const marker = JSON.stringify({ pid: process.pid, generation: info.generation })
  const temp = `${file}.${process.pid}`
  fs.writeFileSync(temp, marker, { flag: 'wx', mode: 0o600 })
  fs.renameSync(temp, file)
  process.once('exit', () => {
    try { if (fs.readFileSync(file, 'utf8') === marker) fs.unlinkSync(file) } catch {}
  })
  // Keep only the ready line in memory. A manager crash closes the inherited
  // pipes; subsequent writes to them must not tear down the web Host.
  let buffer = ''
  for (const stream of [process.stdout, process.stderr]) {
    stream.on('error', e => {
      if (!['EPIPE', 'ECONNRESET', 'ERR_STREAM_DESTROYED', 'EOF'].includes(e.code) && stream.listenerCount('error') === 1) throw e
    })
  }
  const output = process.stdout, write = output.write
  output.write = function (chunk, ...args) {
    buffer = (buffer + String(chunk)).slice(-65536)
    const ready = /dsh web:\s*(http:\/\/127\.0\.0\.1:\d+\/\?token=[^\s]+)/.exec(buffer)
    if (ready) {
      info.launchUrl = ready[1]
      info.readyMs = Date.now() - info.startedAt
      output.write = write
      buffer = ''
      for (const channel of clients) channel.send({ ...info, pid: process.pid })
    }
    return write.call(this, chunk, ...args)
  }
}
