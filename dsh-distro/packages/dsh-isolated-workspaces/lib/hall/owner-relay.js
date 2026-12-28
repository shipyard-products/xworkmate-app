// A local HTTP address owned by the *space*, never by a previous manager.
// No HTTP requests are sent to a remembered port. Each request uses a fresh
// authenticated IPC channel, bound to this space and this connection only.
import http from 'node:http'
import { createHmac, timingSafeEqual } from 'node:crypto'
import { dial, listen } from './owner-channel.js'

const prefix = '/dsh-isolated-workspaces/mcp-proxy'
const deadline = 610000
const equal = (a, b) => typeof a === 'string' && typeof b === 'string' && a.length === b.length &&
  Buffer.byteLength(a) === Buffer.byteLength(b) && timingSafeEqual(Buffer.from(a), Buffer.from(b))
const proof = (token, key, request) => createHmac('sha256', token).update(key).update(JSON.stringify(request)).digest('hex')
function allowed(method, route) {
  if (typeof route !== 'string' || route.length > 4096 || /[\\\r\n#]/.test(route)) return false
  if (route === '/catalog') return method === 'GET'
  if (route === '/call' || route === '/reload-self') return method === 'POST'
  if (!['GET','POST','PUT','PATCH','DELETE'].includes(method) || !/^\/plugin-bridge\/[a-z0-9_-]+(?:\/|$)/i.test(route)) return false
  return new URL(route, 'http://localhost').pathname.startsWith('/plugin-bridge/')
}

export async function startRelay(dir, info) {
  const server = http.createServer({ requestTimeout: 30000 }, async (req, res) => {
    const fail = code => res.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify({
      ok: false, error: '共享服务未连接或请求被拒绝，未自动重发', retryable: false,
    }))
    const { method, headers, url } = req, route = url.slice(prefix.length)
    if (req.socket.remoteAddress !== '127.0.0.1' || headers.origin || !url.startsWith(prefix) || !allowed(method, route) ||
        headers['x-workspace-id'] !== info.spaceId || !equal(headers['x-workspace-token'], info.mcpProxyToken)) return fail(403)
    let channel
    try {
      let size = 0
      const chunks = []
      for await (const chunk of req) {
        if ((size += chunk.length) > 4 * 1024 * 1024) return fail(413)
        chunks.push(chunk)
      }
      const request = { id: info.spaceId, method, route, body: Buffer.concat(chunks).toString('utf8'), direct: headers['x-workspace-direct'] || '' }
      channel = await dial(dir, 'relay')
      if (res.destroyed) return channel.socket.destroy()
      res.once('close', () => channel.socket.destroy())
      channel.socket.setTimeout(route === '/catalog' ? 10000 : deadline, () => channel.socket.destroy())
      channel.on('close', () => { if (!res.writableEnded && !res.destroyed) fail(503) })
      channel.once('message', ({ status, body }) => res.writeHead(status, { 'content-type': 'application/json' }).end(body))
      channel.send({ request, mac: proof(info.mcpProxyToken, channel.peerKey, request) })
    } catch { channel?.socket.destroy(); if (!res.writableEnded && !res.destroyed) fail(503) }
  })
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
  server.unref()
  process.env.DSH_WORKSPACES_BRIDGE_URL = `http://127.0.0.1:${server.address().port}${prefix}`
  process.env.DSH_HALL_RELAY = '1'
}

export function listenRelay(dir, manager, localUrl) {
  return listen(dir, 'relay', channel => {
    const abort = new AbortController()
    channel.once('close', () => abort.abort())
    channel.socket.setTimeout(deadline, () => channel.socket.destroy())
    channel.once('message', async msg => {
      try {
        const { request, mac } = msg
        const { id, method, route, body, direct } = request
        const token = manager.instances.get(id)?.mcpProxyToken
        if (!token || !allowed(method, route) || !equal(mac, proof(token, channel.publicKey, request)) ||
            !manager.verifyMcpProxyToken(id, token, { reloadSelf: route === '/reload-self' })) return channel.socket.destroy()
        // localUrl is this process's own listening HTTP server, not a discovery file.
        const response = await fetch(localUrl + route, { method, redirect: 'error',
          headers: { 'content-type': 'application/json', 'x-workspace-id': id, 'x-workspace-token': token, 'x-workspace-direct': direct },
          body: body || undefined, signal: AbortSignal.any([abort.signal, AbortSignal.timeout(deadline)]) })
        const result = await response.text()
        if (Buffer.byteLength(result) > 12 * 1024 * 1024) throw new Error()
        channel.send({ status: response.status, body: result })
      } catch { channel.socket.destroy() }
    })
  })
}
