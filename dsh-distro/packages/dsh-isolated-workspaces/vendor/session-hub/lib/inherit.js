import fs from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'



const object = v => v !== null && typeof v === 'object' && !Array.isArray(v)
const table = v => object(v) && Object.values(v).every(object)
function favorites(doc) {
  const items = Array.isArray(doc) ? doc : doc.items
  const field = s => typeof s === 'string' && s.trim() && s.length <= 200
  return Array.isArray(items) && items.length <= 500 && items.every(v => field(v?.p) && field(v?.m))
}

const stores = {
  gate: {
    name: 'dsh-int-tool-visibility-gate',
    files: {
      'catalog.json': v => object(v.plugins),
      'state.json': v => (v.sessions !== undefined || v.global !== undefined) &&
        (v.sessions === undefined || table(v.sessions)) && (v.global === undefined || object(v.global)),
      'templates.json': v => table(v.templates),
    },
    writes: ['stats.jsonl'],
  },
  prompts: { name: 'dsh-prompt-palette', files: { 'prompts.json': v => Array.isArray(v.items) } },

  presets: { name: 'dsh-agent-preset-swap', files: {} },
  router: {
    name: 'dsh-int-model-router',
    files: {
      'routes.json': v => (v.sessions !== undefined || v.templates !== undefined) &&
        (v.sessions === undefined || table(v.sessions)) && (v.templates === undefined || table(v.templates)),
    },
    writes: ['routes.json.bak'],
  },
  picker: {
    name: 'dsh-int-model-search',
    files: { 'favorites.json': favorites },
    maxBytes: 2 * 1024 * 1024,
  },
}

function pluginData(ctx, explicit) {
  const absolute = v => typeof v === 'string' && path.isAbsolute(v)
  try {
    const home = ctx?.get?.('dshHomePath')
    if (typeof home === 'function') {
      const dir = home('plugin-data')
      if (absolute(dir)) return path.resolve(dir)
    }
    if (absolute(home)) return path.join(home, 'plugin-data')
  } catch {  }
  try {
    const home = ctx?.get?.('profileContext')?.home
    if (absolute(home)) return path.join(home, 'plugin-data')
  } catch {  }

  if (!explicit && absolute(process.env.DSH_HOME)) return path.join(process.env.DSH_HOME, 'plugin-data')
  return null
}

async function inspect(file) {
  try { return await fs.lstat(file) } catch (e) {
    if (e.code === 'ENOENT') return null
    throw e
  }
}


async function directory(dir, create = false) {
  const base = path.parse(dir).root
  let current = base
  for (const part of dir.slice(base.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, part)
    let st = await inspect(current)
    if (!st && create) {
      try { await fs.mkdir(current, { mode: 0o700 }) } catch (e) { if (e.code !== 'EEXIST') throw e }
      st = await inspect(current)
    }
    if (!st) return false
    if (!st.isDirectory() || st.isSymbolicLink()) throw new Error('unsafe directory')
  }
  return true
}

async function readSource(file, valid, maxBytes = 64 * 1024 * 1024) {
  const st = await inspect(file)
  if (!st) return null
  if (!st.isFile() || st.nlink !== 1 || st.size > maxBytes) throw new Error('unsafe file')
  const handle = await fs.open(file, 'r')
  try {
    const opened = await handle.stat()
    if (opened.dev !== st.dev || opened.ino !== st.ino || opened.size !== st.size) throw new Error('changed')

    const text = new TextDecoder('utf-8', { fatal: true }).decode(await handle.readFile())
    const value = JSON.parse(text)
    if (!value || !valid(value)) throw new Error('invalid document')
    return text
  } finally { await handle.close() }
}



async function publish(dst, text) {
  const tmp = `${dst}.inherit-${randomUUID()}`
  const handle = await fs.open(tmp, 'wx', 0o600)
  try {
    try {
      await handle.writeFile(text)
      await handle.sync()
    } finally { await handle.close() }
    try { await fs.link(tmp, dst) } catch (e) {
      if (e.code === 'EEXIST') return false
      throw e
    }
    return true
  } finally { await fs.unlink(tmp) }
}

async function migrate(key, dir, data, marks) {
  const store = stores[key]
  const source = data && path.join(data, store.name)
  let copied = 0, errors = 0, existing = 0
  let sourceExists
  for (const [name, valid] of Object.entries(store.files)) {
    const dst = path.join(dir, name)
    const done = path.join(marks, `${key}.${name}.done`)
    try {


      const receipt = await inspect(done)
      if (receipt) {
        if (!receipt.isFile() || receipt.size !== 0) throw new Error('invalid receipt')
        existing++
        continue
      }
      if (await inspect(dst)) existing++
      else {
        sourceExists ??= source && await directory(source)
        if (!sourceExists) continue
        const text = await readSource(path.join(source, name), valid, store.maxBytes)
        if (text === null) continue
        if (await publish(dst, text)) copied++
        else existing++
      }
      await fs.writeFile(done, '', { flag: 'wx', mode: 0o600 }).catch(e => {
        if (e.code !== 'EEXIST') throw e
      })
    } catch { errors++ }
  }
  const status = errors ? (copied || existing ? 'partial' : 'error')
    : copied ? 'imported' : existing ? 'existing' : 'missing'
  return { status, copied, errors }
}

export async function inherit(ctx, config = {}) {
  const explicit = typeof config?.dataDir === 'string' ? config.dataDir.trim() : ''
  const data = pluginData(ctx, explicit)
  if (!data && !explicit) throw new Error('无法定位会话中枢数据目录')
  const root = explicit ? path.resolve(explicit) : path.join(data, 'dsh-session-hub')
  const marks = path.join(root, '.inherit-v1')
  const skip = new Set(Array.isArray(config?.skipLegacy) ? config.skipLegacy : [])
  const dirs = {}, report = { version: 1, modules: {}, copied: 0, errors: 0 }
  try {

    const parts = root.toLowerCase().split(path.sep).map(part => part.replace(/[ .]+$/, ''))
    if (Object.values(stores).some(s => parts.includes(s.name))) throw new Error('legacy path')
    await directory(marks, true)
    for (const [key, store] of Object.entries(stores)) {
      const dir = dirs[key] = path.join(root, key)
      const deferred = skip.has(key)
      if (!deferred) {
        await directory(dir, true)

        const names = Object.keys(store.files)
        for (const name of [...names, ...names.map(n => n + '.tmp'), ...(store.writes ?? [])]) {
          const st = await inspect(path.join(dir, name))
          if (st && (!st.isFile() || (st.nlink > 1 && !names.includes(name)))) throw new Error('unsafe output')
        }
      }
      const result = deferred || key === 'presets'
        ? { status: deferred ? 'deferred' : 'native', copied: 0, errors: 0 }
        : await migrate(key, dir, data, marks)
      report.modules[key] = result
      report.copied += result.copied
      report.errors += result.errors
    }
  } catch {

    throw new Error('会话中枢数据目录不可用或不安全')
  }
  return { root, dirs, report }
}
