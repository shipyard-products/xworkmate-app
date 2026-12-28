import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { inherit } from './inherit.js'
import * as gate from './gate/index.js'
import * as prompts from './prompts/index.js'
import * as presets from './presets/index.js'
import * as router from './router/index.js'

export const name = 'dsh-session-hub'
export const inject = ['webServer']
const modules = {gate, prompts, presets, router}
const featureKeys = [...Object.keys(modules), 'search', 'tags']
const keys = [...featureKeys, 'singleEntry']
const oldNames = {
  gate: 'dsh-int-tool-visibility-gate', prompts: 'dsh-prompt-palette',
  presets: 'dsh-agent-preset-swap', router: 'dsh-int-model-router', picker: 'dsh-int-model-search'
}


function runningLegacy(ctx) {
  const active = new Set()
  let loader
  try { loader = ctx.get('loader') } catch {  }
  if (loader?.entries) {
    for (const e of loader.entries()) if (!e.disabled && e.options?.config?.enabled !== false) active.add(e.options?.name)
  } else {
    for (const r of ctx.registry?.values?.() ?? []) if (r.fibers?.length) active.add(r.name)
  }
  return Object.keys(oldNames).filter(k => active.has(oldNames[k]))
}

function read(file) {
  try {
    const stat = fs.lstatSync(file)
    if (!stat.isFile() || stat.size > 2097152) throw Error('Invalid file')
    return JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''))
  } catch (e) { if (e.code !== 'ENOENT') throw e }
}
function save(file, data) {
  const tmp = `${file}.${randomUUID()}.tmp`
  try {
    fs.writeFileSync(tmp, JSON.stringify(data,null,2)+'\n', {flag:'wx',mode:0o600,flush:true})
    fs.renameSync(tmp,file)
  } finally { fs.rmSync(tmp,{force:true}) }
}
function preferences(file) {
  const saved=read(file)
  if(saved!==undefined && (saved?.schemaVersion!==1 || !featureKeys.every(k=>typeof saved.features?.[k]==='boolean') ||
      ('singleEntry' in saved.features && typeof saved.features.singleEntry!=='boolean'))) {
    throw Error('Invalid configuration')
  }
  return Object.fromEntries(keys.map(k=>[k,saved?.features[k]??(k!=='singleEntry')]))
}
function favorites(input) {
  const list = Array.isArray(input) ? input : input?.items
  if (!Array.isArray(list) || list.length > 500) return null
  const unique = new Map()
  for (const item of list) {
    if (![item?.p,item?.m].every(s => typeof s === 'string' && s.trim() && s.length <= 200)) return null
    const clean = {p:item.p.trim(),m:item.m.trim()}
    unique.set(JSON.stringify(clean),clean)
  }
  return [...unique.values()]
}
async function body(req, limit) {
  if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] ?? '')) return null
  const data = []
  let bytes = 0
  for await (const chunk of req) {
    bytes += chunk.length
    if (bytes <= limit) data.push(chunk)
  }
  if (bytes > limit) return null
  try { return JSON.parse(Buffer.concat(data).toString()) } catch { return null }
}

export async function apply(ctx, config = {}) {
  let busy = Promise.resolve(), closed = false, version = 0
  const children = new Map(), routes = []
  const serial = fn => {
    const next = busy.then(() => { if (closed) throw Error('Stopped'); return fn() })
    busy = next.catch(() => {})
    return next
  }
  let features = Object.fromEntries(keys.map(k => [k,k!=='singleEntry']))
  let errors = {}, conflicts = {}, storage, file, fav, legacyKey, unavailable = false, configError=false, loadedOnce=false
  const snapshot = () => {
    const issues={...errors}
    for (const [key,child] of children) {
      if (child.state === 0) issues[key]='等待宿主服务就绪，请稍后同步设置。'
      if (child.state === 3) issues[key]='模块启动失败，请检查宿主日志。'
    }
    return {ok:true, version, features:{...features}, errors:issues, conflicts:{...conflicts}, report:storage?.report,
      ...(configError ? {configError:'开关配置无法读取，已保留上次状态。修复后点击「同步设置」。'} : {})}
  }
  const warn = (k,e) => ctx.logger?.warn?.(`[${name}] ${k}: ${e?.code ?? e?.name ?? 'error'}`)
  async function stop(k) {
    const child = children.get(k)
    if (child) { await child.dispose(); children.delete(k) }
  }
  async function reconcile(force = false) {
    const legacy = runningLegacy(ctx)
    const changed = legacy.join(',') !== legacyKey || unavailable
    if (changed) {
      conflicts = {}
      for (const k of legacy) {
        for (const key of k === 'picker' ? ['search','tags'] : [k]) {
          conflicts[key] = `旧插件 ${oldNames[k]} 正在运行。停用旧插件并重载后自动接管。`
        }
      }
      try {
        storage = await inherit(ctx,{...config,skipLegacy:legacy})
        file = path.join(storage.root,'config.json')
        fav = path.join(storage.dirs.picker,'favorites.json')
        unavailable = false
      } catch (e) {
        unavailable = true
        warn('storage',e)
      }
      legacyKey = legacy.join(',')
    }
    if (!unavailable) {
      try {
        const current=preferences(file)
        if (!force && !changed && !configError && keys.every(k=>current[k]===features[k])) return
        features=current
        configError=false
        loadedOnce=true
      } catch(e) {
        if (!configError) warn('config',e)
        configError=true

        if (!changed) return
        if (!loadedOnce) unavailable=true
      }
    }
    errors = {}
    for (const k of keys) {
      const report = storage?.report?.modules?.[k==='tags'?'picker':k]
      if (unavailable) errors[k]='无法读取配置或数据目录，请检查后重新加载。'
      else if (report?.errors) errors[k]='旧数据未完整导入，请检查源文件后重载。'
      if (!(k in modules)) continue
      try {
        if (!features[k] || errors[k] || conflicts[k]) { await stop(k); continue }
        if (closed || children.has(k)) continue
        const mod = modules[k]
        const options = {...config[k], enabled:true, dataDir:storage.dirs[k]}
        const child = ctx.plugin({name:mod.name, inject:mod.inject, apply:childCtx=>mod.apply(childCtx,options)})
        children.set(k,child)
        await child
      } catch (e) {
        warn(k,e)
        errors[k]='模块启动或释放失败，请查看宿主日志。'
        await stop(k).catch(e=>warn(k,e))
      }
    }
    version++
  }
  function route(suffix,method,fn) {
    routes.push(ctx.webServer.register({kind:'exact',path:`/${name}/${suffix}`,handler:async(req,res)=>{
      let result
      try {
        if (req.method !== method) result=[405,{error:'请求方法不正确'}]
        else if (req.headers['sec-fetch-site']==='cross-site') result=[403,{error:'仅限同源请求'}]
        else {
          const input = method==='POST' ? await body(req,suffix==='settings'?2048:1048576) : undefined
          result = await serial(()=>fn(input))
        }
      } catch (e) { warn(suffix,e); result=[500,{error:'操作失败，请检查数据目录及宿主日志。'}] }
      res.writeHead(result[0],{'content-type':'application/json; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff'})
      res.end(JSON.stringify(result[1]))
    }}))
  }
  const shutdown = async()=>{
    if (closed) return
    closed=true
    for (const off of routes.reverse()) off?.()
    await busy
    for (const k of [...children.keys()].reverse()) await stop(k).catch(e=>warn(k,e))
  }
  try {
    await serial(()=>reconcile(true))
    route('state','GET',async()=>{await reconcile(); return [200,snapshot()]})
    route('settings','POST',async input=>{
      if (!keys.includes(input?.key) || typeof input.enabled!=='boolean') return [400,{error:'无效开关'}]
      await reconcile()
      if (unavailable || configError) return [503,{error:'数据目录或配置异常，未写入。'}]
      const next={...preferences(file),[input.key]:input.enabled}
      save(file,{schemaVersion:1,features:next})
      await reconcile(true)
      return [200,snapshot()]
    })
    const blocked=()=> !features.tags || conflicts.tags || errors.tags
    route('favorites.json','GET',()=>{
      if (blocked()) return [409,{error:'收藏未启用'}]
      const raw=read(fav), items=raw===undefined ? [] : favorites(raw)
      if (!items) return [422,{error:'收藏格式错误'}]
      return [200,{ok:true,existed:raw!==undefined,items}]
    })
    route('favorites/save.json','POST',input=>{
      if (blocked()) return [409,{error:'收藏未启用'}]
      const items=favorites(input?.items)
      if (!items) return [400,{error:'无效收藏'}]
      save(fav,{items})
      return [200,{ok:true,items}]
    })
    const onChange = fiber=>{
      if (!Object.values(oldNames).includes(fiber?.runtime?.name)) return
      setImmediate(()=>{if (!closed) serial(()=>reconcile()).catch(e=>warn('legacy',e))})
    }
    routes.push(ctx.on('internal/plugin',onChange))
    ctx.logger?.info?.(`[${name}] 已加载；导入 ${storage?.report?.copied ?? 0} 项；让位 ${legacyKey||'无'}`)
    return shutdown
  } catch(e) { warn('startup',e); await shutdown() }
}
