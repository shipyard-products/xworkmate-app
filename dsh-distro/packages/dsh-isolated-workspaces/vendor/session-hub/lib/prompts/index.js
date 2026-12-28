




















import fs from 'node:fs'
import path from 'node:path'


export const name = 'dsh-session-hub-prompts'


export const inject = ['webServer']


const MAX_TEXT = 20000

const MAX_ITEMS = 500












function resolveDataDir(ctx, config) {
  const explicit = typeof config?.dataDir === 'string' ? config.dataDir.trim() : ''
  if (explicit) return { dir: explicit, source: 'config' }
  try {
    const home = ctx.get('profileContext')?.home
    if (home) return { dir: path.join(String(home), 'plugin-data', name), source: 'plugin-data' }
  } catch {

  }
  return { dir: path.join(process.cwd(), '.dsh-session-hub-prompts-data'), source: 'fallback' }
}


function writeJsonAtomic(file, value) {
  const tmp = `${file}.tmp`
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf8')
  fs.renameSync(tmp, file)
}


function readStore(file) {
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
    if (!Array.isArray(raw?.items)) throw new Error('提示词列表格式错误')
    return normalizeStore(raw)
  } catch (error) {
    if (error.code === 'ENOENT') return normalizeStore(null)
    throw error
  }
}


function normalizeStore(raw) {
  const items = []
  let maxN = 0
  const list = raw && Array.isArray(raw.items) ? raw.items : []
  for (const entry of list) {
    if (!entry || typeof entry !== 'object') continue
    const n = Number(entry.n)
    const text = typeof entry.text === 'string' ? entry.text : ''
    if (!Number.isInteger(n) || n <= 0 || text === '') continue
    if (items.some((item) => item.n === n)) continue
    items.push({
      n,
      text,
      createdAt: typeof entry.createdAt === 'string' ? entry.createdAt : new Date().toISOString(),
      updatedAt: typeof entry.updatedAt === 'string' ? entry.updatedAt : new Date().toISOString(),
    })
    if (n > maxN) maxN = n
  }
  const nextId = Math.max(
    maxN + 1,
    Number.isInteger(raw?.nextId) && raw.nextId > 0 ? raw.nextId : 1,
  )
  return { version: 1, nextId, items }
}


function readBody(req, limit = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > limit) {
        reject(new Error('请求体过大'))
        try {
          req.destroy()
        } catch {

        }
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}










export function apply(ctx, config) {
  const cfg = config ?? {}
  const failures = []
  const disposers = []

  function attempt(label, fn) {
    try {
      const off = fn()
      if (typeof off === 'function') disposers.push(off)
      return true
    } catch (err) {
      failures.push({ label, message: err && err.message ? err.message : String(err) })
      try {
        ctx.logger?.warn?.(`[${name}] ${label} 失败：${err && err.message ? err.message : err}`)
      } catch {

      }
      return false
    }
  }

  const paths = resolveDataDir(ctx, cfg)
  const storeFile = path.join(paths.dir, 'prompts.json')
  let store = normalizeStore(null)
  let disposed = false
  let readError = null
  try { store = readStore(storeFile) } catch (error) { readError = error.message }





  let chain = Promise.resolve()
  function serialize(fn) {
    const run = chain.then(() => {
      if (disposed) throw new Error('提示词面板已停用')
      const previous = store
      store = { ...store, items: store.items.slice() }
      try { return fn() } catch (error) { store = previous; throw error }
    })
    chain = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  function persist() {
    writeJsonAtomic(storeFile, store)
  }

  function snapshot(extra) {
    return {
      ok: true,
      items: store.items.map((item) => ({ ...item })),
      nextId: store.nextId,
      dataDir: paths.dir,
      dataDirSource: paths.source,
      failures: failures.map((f) => `${f.label}: ${f.message}`),
      ...extra,
    }
  }


  function cleanText(value) {
    if (typeof value !== 'string') return null
    const text = value.replace(/\r\n/g, '\n')
    if (text.trim() === '') return null
    if (text.length > MAX_TEXT) return { error: `单条提示词最多 ${MAX_TEXT} 个字符` }
    return { text }
  }

  function findIndex(n) {
    return store.items.findIndex((item) => item.n === n)
  }





  attempt('注册 HTTP 路由', () => {
    return ctx.webServer.register({
      kind: 'prefix',
      path: `/${name}`,
      handler: async (req, res) => {
        const json = (status, body) => {
          res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
          res.end(JSON.stringify(body))
        }
        try {
          const url = new URL(req.url ?? '/', 'http://localhost')
          const route = url.pathname.slice(`/${name}`.length) || '/'
          const method = (req.method ?? 'GET').toUpperCase()
          if (req.headers?.['sec-fetch-site'] === 'cross-site') return json(403, { ok: false, error: '仅限同源请求' })
          if (method === 'POST' && req.headers && !/^application\/json(?:;|$)/i.test(req.headers['content-type'] ?? '')) {
            return json(415, { ok: false, error: '请使用 JSON 请求体' })
          }
          if (readError) {
            try { store = readStore(storeFile); readError = null } catch (error) {
              return json(500, { ok: false, error: '提示词文件读取失败：' + error.message })
            }
          }

          if (route === '/health' && method === 'GET') {
            json(200, {
              ...snapshot(),
              count: store.items.length,
              storeFile,
            })
            return
          }

          if (route === '/list' && method === 'GET') {
            json(200, snapshot())
            return
          }

          if (route === '/create' && method === 'POST') {
            const body = JSON.parse((await readBody(req)) || '{}')
            const cleaned = cleanText(body.text)
            if (cleaned === null) {
              json(400, { ok: false, error: '内容不能为空' })
              return
            }
            if (cleaned.error) {
              json(400, { ok: false, error: cleaned.error })
              return
            }
            const result = await serialize(() => {
              if (store.items.length >= MAX_ITEMS) {
                return { error: `最多保存 ${MAX_ITEMS} 条提示词` }
              }
              const now = new Date().toISOString()
              const item = { n: store.nextId, text: cleaned.text, createdAt: now, updatedAt: now }
              store.nextId += 1

              store.items.unshift(item)
              persist()
              return { item }
            })
            if (result.error) {
              json(400, { ok: false, error: result.error })
              return
            }
            json(200, snapshot({ n: result.item.n }))
            return
          }

          if (route === '/update' && method === 'POST') {
            const body = JSON.parse((await readBody(req)) || '{}')
            const n = Number(body.n)
            const cleaned = cleanText(body.text)
            if (!Number.isInteger(n) || n <= 0) {
              json(400, { ok: false, error: '编号不合法' })
              return
            }
            if (cleaned === null) {
              json(400, { ok: false, error: '内容不能为空' })
              return
            }
            if (cleaned.error) {
              json(400, { ok: false, error: cleaned.error })
              return
            }
            const result = await serialize(() => {
              const at = findIndex(n)
              if (at < 0) return { error: '这条提示词已经不在了' }
              store.items[at] = {
                ...store.items[at],
                text: cleaned.text,
                updatedAt: new Date().toISOString(),
              }
              persist()
              return { ok: true }
            })
            if (result.error) {
              json(404, { ok: false, error: result.error })
              return
            }
            json(200, snapshot())
            return
          }

          if (route === '/delete' && method === 'POST') {
            const body = JSON.parse((await readBody(req)) || '{}')
            const n = Number(body.n)
            if (!Number.isInteger(n) || n <= 0) {
              json(400, { ok: false, error: '编号不合法' })
              return
            }
            const result = await serialize(() => {
              const at = findIndex(n)
              if (at < 0) return { error: '这条提示词已经不在了' }
              store.items.splice(at, 1)
              persist()
              return { ok: true }
            })
            if (result.error) {
              json(404, { ok: false, error: result.error })
              return
            }
            json(200, snapshot())
            return
          }

          if (route === '/reorder' && method === 'POST') {
            const body = JSON.parse((await readBody(req)) || '{}')
            const order = Array.isArray(body.order) ? body.order.map(Number) : null
            if (order === null) {
              json(400, { ok: false, error: 'order 必须是编号数组' })
              return
            }
            const result = await serialize(() => {
              const current = new Map(store.items.map((item) => [item.n, item]))
              if (order.length !== store.items.length) return { error: '排序列表与现有条目数不一致' }
              const next = []
              for (const n of order) {
                const item = current.get(n)
                if (item === undefined) return { error: `编号 ${n} 不存在` }
                if (next.some((entry) => entry.n === n)) return { error: `编号 ${n} 重复` }
                next.push(item)
              }
              store.items = next
              persist()
              return { ok: true }
            })
            if (result.error) {
              json(400, { ok: false, error: result.error })
              return
            }
            json(200, snapshot())
            return
          }

          json(404, { ok: false, error: 'not found', route })
        } catch (err) {

          json(err instanceof SyntaxError ? 400 : 500, { ok: false, error: err && err.message ? err.message : String(err) })
        }
      },
    })
  })

  try {
    const summary = failures.length ? `，${failures.length} 项失败` : ''
    ctx.logger?.info?.(`[${name}] 已加载${summary}；数据目录 = ${paths.dir}（${paths.source}）`)
  } catch {

  }

  return () => {
    disposed = true
    for (const off of disposers.splice(0).reverse()) {
      try {
        off()
      } catch {

      }
    }
  }
}
