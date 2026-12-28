// Read-only public GitHub adapter. Never clone, unpack an archive, follow a
// URL from metadata or import downloaded code. Bind the preview to a commit
// and its selected manifest, then verify every raw file against its Git blob.
import { createHash } from 'node:crypto'
import { getBytes, getJson } from './online-net.js'
import { safeSkillPath, skillMetadata, validateSkillResources } from './private-skill.js'

const commit = value => typeof value === 'string' && /^[0-9a-f]{40}$/.test(value)
const toolName = value => typeof value === 'string' && /^spacejs_[a-z][a-z0-9_-]{0,55}$/.test(value)
const jsFile = /\.m?js$/i
const skillFile = /(?:^|\/)SKILL\.md$/
const invalid = () => { throw Error('请填写公开 GitHub 仓库、有效分支或提交和仓库内路径 / Enter a public GitHub repository, valid ref and repository path') }
const changed = () => { throw Error('GitHub 文件或清单校验失败，请重新预览 / GitHub file or manifest verification failed; preview again') }
const encode = s => s.split('/').map(encodeURIComponent).join('/')
const child = (path, dir) => !dir || path === dir || path.startsWith(dir + '/')
const regular = row => row?.type === 'blob' && ['100644','100755'].includes(row.mode) && commit(row.sha) && Number.isSafeInteger(row.size) && row.size >= 0

function decode(segment) {
  let value
  try { value = decodeURIComponent(segment) } catch { invalid() }
  if (!value || value.includes('/') || value.includes('\\') || value === '.' || value === '..') invalid()
  return value
}

function target(args, search = false) {
  const {kind, version, path = ''} = args
  const source = search && kind === 'skill' && !args.source ? 'anthropics/skills' : args.source
  if (!['skill','local_tool'].includes(kind) || typeof source !== 'string' || source.length > 1200 ||
      typeof path !== 'string' || (version !== undefined && typeof version !== 'string')) invalid()
  // Split before URL normalization: reject dot segments and encoded separators.
  const match = /^(?:https:\/\/(github\.com|raw\.githubusercontent\.com)\/)?([a-z0-9][a-z0-9-]{0,38})\/([a-z0-9_.-]{1,104})(?:\/([^?#\\\s]*))?$/i.exec(source)
  if (!match) invalid()
  const [,host,owner,rawRepo,tail] = match, repo = rawRepo.replace(/\.git$/i,'')
  if (!repo || repo === '.' || repo === '..' || repo.length > 100 || (!host && tail)) invalid()
  const parts = tail ? tail.replace(/\/$/,'').split('/').map(decode) : []
  const raw = host?.toLowerCase() === 'raw.githubusercontent.com'
  // For GitHub archive URLs resolve the named ref and fetch only the chosen
  // subtree. Never extract an entire repository or trust archive member paths.
  if(!raw && parts[0]==='archive'){
    if(!/\.(?:zip|tar\.gz)$/i.test(parts.at(-1)))invalid()
    parts[0]='tree';parts[parts.length-1]=parts.at(-1).replace(/\.(?:zip|tar\.gz)$/i,'')
  }
  if (!raw && parts.length && !['tree','blob','raw'].includes(parts.shift())) invalid()
  if ((raw || tail) && !parts.length) invalid()
  // For branches containing slashes, supply the ref separately to disambiguate
  // the branch/path boundary of an ordinary GitHub web link.
  if (parts[0] === 'refs' && ['heads','tags'].includes(parts[1])) parts.splice(0,2)
  const ref = (!version || version === 'latest') ? (parts[0] || 'HEAD') : version
  if (ref.length > 200 || !/^[a-z0-9_][a-z0-9_.\/-]*$/i.test(ref) || ref.includes('..') ||
      ref.split('/').some(s => !s || s.startsWith('.') || s.endsWith('.') || s.endsWith('.lock'))) invalid()
  if (parts.length && parts.splice(0,ref.split('/').length).join('/') !== ref) invalid()
  const linkPath = parts.join('/'), explicit = path.replace(/\/$/,'')
  if ((linkPath && explicit && explicit !== linkPath) || (path && !explicit)) invalid()
  const selected = linkPath || explicit
  if (selected && !safeSkillPath(selected)) invalid()
  return {kind, source:`${owner}/${repo}`, ref, path:selected}
}

async function treeFor(input, signal) {
  signal?.throwIfAborted()
  const api = `https://api.github.com/repos/${input.source}`
  const options = {signal, maxBytes:8 * 1024 * 1024}
  const version = commit(input.ref) ? input.ref : (await getJson(`${api}/commits/${encode(input.ref)}`, options))?.sha
  if (!commit(version)) changed()
  const data = await getJson(`${api}/git/trees/${version}?recursive=1`, options)
  if (data?.truncated !== false || !Array.isArray(data.tree)) {
    throw Error('仓库目录不完整或过大，请换用较小的仓库 / Incomplete or oversized repository tree; use a smaller repository')
  }
  if (data.tree.some(row => typeof row?.path !== 'string' || !row.path)) changed()
  return {version, tree:data.tree}
}

function defaultName(path) {
  const stem = path.split('/').at(-1).replace(jsFile,'').toLowerCase().replace(/^spacejs_/,'').replace(/[^a-z0-9_-]+/g,'-')
  return 'spacejs_' + (/^[a-z]/.test(stem) ? stem : 'tool-' + stem).slice(0,56)
}

export async function searchGithub(args, {signal} = {}) {
  const input = target(args, true), {kind,source,ref} = input
  const {query = '',page = 1} = args
  if (typeof query !== 'string' || query.length > 256 || !Number.isSafeInteger(page) || page < 1 || page > 100000) invalid()
  const {tree} = await treeFor(input, signal)
  const rows = [], filter = query.trim().toLowerCase()
  for (const row of tree) {
    if (!regular(row) || !child(row.path,input.path) || !safeSkillPath(row.path)) continue
    const skill = kind === 'skill'
    if (!(skill ? skillFile : jsFile).test(row.path) || !row.path.toLowerCase().includes(filter)) continue
    const path = skill ? row.path.replace(skillFile,'') : row.path
    const title = path.split('/').at(-1) || source.split('/')[1]
    rows.push({title, description:row.path, source, path, version:ref, ...(!skill && {name:defaultName(path)})})
  }
  const start = (page - 1) * 20
  return {items:rows.slice(start,start + 20), more:rows.length > start + 20}
}

function selection(input, tree, version) {
  const skill = input.kind === 'skill'
  let path = input.path
  if (skill) {
    path = path.replace(skillFile,'')
    const candidates = tree.filter(row => child(row.path,path) && skillFile.test(row.path))
    if (candidates.length !== 1) throw Error('请选择只包含一个 SKILL.md 的技能目录 / Select a skill directory containing exactly one SKILL.md')
    path = candidates[0].path.replace(skillFile,'')
  } else if (!jsFile.test(path)) {
    throw Error('请选择一个 .js 或 .mjs 文件 / Choose one .js or .mjs file')
  }
  const files = []
  for (const row of tree) {
    if (!(skill ? child(row.path,path) : row.path === path)) continue
    if (!safeSkillPath(row.path)) invalid()
    if (skill && row.type === 'tree' && row.mode === '040000') continue
    if (!regular(row)) throw Error('拒绝链接、子模块或无效文件记录 / Links, submodules and invalid file records are not supported')
    files.push({path:row.path, key:skill && path ? row.path.slice(path.length + 1) : row.path, sha:row.sha, size:row.size, mode:row.mode})
  }
  files.sort((a,b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
  const main = skill ? files.find(f => f.key === 'SKILL.md') : files[0]
  if (!main || (!skill && files.length !== 1)) throw Error('找不到指定的文件 / File not found in this revision')
  if (!main.size || main.size > (skill ? 128 : 256) * 1024) throw Error('文件为空或超限：技能正文 128 KiB，JS 256 KiB / Empty or oversized file: SKILL.md 128 KiB, JS 256 KiB')
  if (skill) validateSkillResources(files.filter(f => f !== main).map(f => [f.key, f.size]))
  const manifest = JSON.stringify([input.kind,input.source,version,path,files])
  const integrity = 'sha256-' + createHash('sha256').update(manifest).digest('base64')
  return {path,files,main,integrity}
}

async function readBlob(source, version, file, signal) {
  signal?.throwIfAborted()
  const url = `https://raw.githubusercontent.com/${source}/${version}/${encode(file.path)}`
  const bytes = await getBytes(url, {signal, maxBytes:Math.max(1,file.size)})
  if (bytes.length !== file.size || createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex') !== file.sha) changed()
  return bytes
}

function asText(bytes) {
  const value = bytes.toString('utf8')
  if (!value.trim() || value.includes('\0') || !Buffer.from(value).equals(bytes)) throw Error('需要非空 UTF-8 文本 / Non-empty UTF-8 text required')
  return value
}

export async function previewGithub(args, {signal} = {}) {
  const input = target(args), {kind,source,ref} = input
  const {version,tree} = await treeFor(input, signal)
  const {path,files,main,integrity} = selection(input, tree, version)
  const preview = {kind,source,version,ref,path,integrity,fileCount:files.length,needsReload:false}
  if (kind === 'skill') {
    const meta = skillMetadata(asText(await readBlob(source,version,main,signal)))
    if (args.name && args.name !== meta.name) throw Error('技能声明名称已更改 / Skill declaration name changed')
    return {...preview, ...meta, warnings:['技能包含第三方指令，随附的脚本可能被调用 / Third-party instructions may request execution of bundled scripts']}
  }
  const name = args.name || defaultName(path)
  if (!toolName(name)) throw Error('JS 名须以 spacejs_ 和小写字母开头，最长 64 位 / Expected spacejs_ followed by a lowercase letter, 64 characters maximum')
  return {...preview,name,description:'单文件 JS 工具 / Single-file JS tool',warnings:['安装将以空间 Host 权限运行第三方代码，导出名须匹配 / Installation runs third-party code with workspace Host privileges; the exported name must match']}
}

export async function downloadGithub(preview, {signal} = {}) {
  if (!commit(preview.version)) changed()
  const input = target(preview), {source,kind} = input
  const {version,tree} = await treeFor(input, signal)
  const {path,files,main,integrity} = selection(input, tree, version)
  if (integrity !== preview.integrity || path !== preview.path || source !== preview.source) changed()
  const text = asText(await readBlob(source,version,main,signal))
  if (kind === 'local_tool') {
    if (!toolName(preview.name)) invalid()
    return {code:text}
  }
  if (skillMetadata(text).name !== preview.name) changed()
  const resources = Object.create(null), pending = files.filter(f => f !== main)
  let failure
  async function worker() {
    while (pending.length && !failure) {
      const file = pending.pop()
      try { resources[file.key] = await readBlob(source, version, file, signal) }
      catch (err) { failure ??= err }
    }
  }
  await Promise.all(Array.from({length:Math.min(4,pending.length)}, worker))
  if (failure) throw failure
  return {content:text,resources}
}
