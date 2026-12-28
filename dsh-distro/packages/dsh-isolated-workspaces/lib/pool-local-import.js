/**
 * 公共资源池本地导入解析与受限解包模块（目录 / .tgz / .zip / 单文件 / 粘贴内容 / mcpServers JSON）。
 *
 * 安全红线：
 * 1. 所有本地路径必须先过 `checkLocalImportPathBoundary`（拦截主端档案、隐身空间、~/.ssh、系统目录等）；
 * 2. `.tgz` / `.zip` 在临时目录受限解压，严格拒绝绝对路径、`..` 穿越（zip-slip）、符号链接、硬链接、超文件数/超体积；
 * 3. 若本地插件/MCP 包声明了缺失第三方 `dependencies` 且用户确认 `installDeps: true`，
 *    仅执行 `--ignore-scripts --no-bin-links --workspaces=false --allow-git=none` 安装依赖，绝不运行安装脚本；
 * 4. 粘贴标准 `mcpServers` JSON 时自动剥离 `env`/`headers` 提示，绝不把凭据混入公开配置。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { safeRemoveDir } from './fs-utils.js'
import { checkLocalImportPathBoundary } from './pool-lineage.js'
import { safeSkillPath, skillMetadata, validateSkillResources } from './private-skill.js'

const MAX_FILES = 50000
const MAX_TOTAL_BYTES = 320 * 1024 * 1024
const MAX_SINGLE_FILE = 64 * 1024 * 1024
const plain = v => v !== null && typeof v === 'object' && !Array.isArray(v)
const stat = p => fs.lstatSync(p, { throwIfNoEntry: false })
const same = (a, b) => path.relative(a, b) === ''

export class LocalImportError extends Error {
  constructor(code, message, extra = {}) {
    super(message)
    this.code = code
    this.extra = extra
  }
}

function fail(code, message, extra) {
  throw new LocalImportError(code, message, extra)
}

function check(ok, code, message, extra) {
  if (!ok) fail(code, message, extra)
}

function assertCleanRelPath(raw) {
  const norm = String(raw || '').replace(/\\/g, '/').replace(/^\.\//, '')
  if (!norm || norm.startsWith('/') || norm.includes('\0') || /^[A-Za-z]:/.test(norm)) {
    fail('UNSAFE_ARCHIVE', `归档包含非法绝对路径：${norm.slice(0, 80)} / Archive contains unsafe absolute path`)
  }
  const parts = norm.split('/').filter(Boolean)
  if (!parts.length || parts.length > 64 || parts.some(p => p === '.' || p === '..')) {
    fail('UNSAFE_ARCHIVE', `归档包含路径穿越条目：${norm.slice(0, 80)} / Archive contains path traversal`)
  }
  return parts.join('/')
}

function verifyExtractedTree(root) {
  let count = 0
  let total = 0
  function visit(dir, depth) {
    check(depth <= 64, 'LIMIT_EXCEEDED', '目录层级过深 / Directory nesting too deep')
    for (const name of fs.readdirSync(dir)) {
      const full = path.join(dir, name)
      const st = stat(full)
      check(st && !st.isSymbolicLink(), 'UNSAFE_ARCHIVE', `导入目录包含符号链接，已拒绝 (${name}) / Symlink found in import`)
      check(++count <= MAX_FILES, 'LIMIT_EXCEEDED', '文件数超过 50,000 上限 / Too many files in import')
      if (st.isDirectory()) {
        check(same(full, fs.realpathSync.native(full)), 'UNSAFE_ARCHIVE', '子目录被重定向 / Redirected subdirectory')
        visit(full, depth + 1)
      } else {
        check(st.isFile() && st.nlink === 1 && st.size <= MAX_SINGLE_FILE, 'UNSAFE_ARCHIVE', `存在非普通文件或超大单文件 (${name}) / Invalid or oversized file`)
        total += st.size
        check(total <= MAX_TOTAL_BYTES, 'LIMIT_EXCEEDED', '总大小超过 320 MiB 上限 / Total size exceeds 320 MiB')
      }
    }
  }
  visit(root, 0)
  return { fileCount: count, totalBytes: total }
}

/**
 * 安全解包 `.tgz` / `.tar.gz` / `.zip` 到隔离临时目录并校验无 zip-slip、无软链。
 * 若压缩包内只有一个顶层目录（如 npm pack 的 `package/`），自动拆出该根目录。
 */
export function extractArchiveToTemp(archivePath) {
  const lower = archivePath.toLowerCase()
  const isTgz = lower.endsWith('.tgz') || lower.endsWith('.tar.gz')
  const isZip = lower.endsWith('.zip')
  check(isTgz || isZip, 'UNSUPPORTED_FORMAT', '仅支持 .tgz、.tar.gz 或 .zip 归档 / Only .tgz, .tar.gz or .zip archives are supported')
  const st = stat(archivePath)
  check(st?.isFile() && !st.isSymbolicLink() && st.size > 0 && st.size <= 128 * 1024 * 1024, 'INVALID_ARCHIVE', '归档文件无效或超过 128 MiB / Archive invalid or > 128 MiB')

  const tmpRoot = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'dsh-pool-imp-'))
  try {
    if (isTgz) {
      const listRes = spawnSync('tar', ['-tzf', archivePath], { encoding: 'utf8', windowsHide: true, timeout: 20000, maxBuffer: 16 * 1024 * 1024 })
      check(listRes.status === 0, 'INVALID_ARCHIVE', '无法读取 .tgz 归档目录 / Failed to inspect .tgz archive')
      const lines = (listRes.stdout || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean)
      check(lines.length > 0 && lines.length <= MAX_FILES, 'INVALID_ARCHIVE', '归档条目数为空或超限 / Archive entry count invalid')
      for (const line of lines) assertCleanRelPath(line)
      const extRes = spawnSync('tar', ['-xzf', archivePath, '-C', tmpRoot], { encoding: 'utf8', windowsHide: true, timeout: 60000, maxBuffer: 8 * 1024 * 1024 })
      check(extRes.status === 0, 'INVALID_ARCHIVE', '解压 .tgz 归档失败 / Failed to extract .tgz archive')
    } else {
      // 使用受限 PowerShell ZipFile 逐条校验条目路径与非符号链接再解压（零命令注入，路径经环境变量传入）
      if (process.platform === 'win32') {
        const script = [
          '$ErrorActionPreference = "Stop"',
          'Add-Type -AssemblyName System.IO.Compression.FileSystem | Out-Null',
          '$zip = [System.IO.Compression.ZipFile]::OpenRead($env:DSH_ZIP_SRC)',
          '$dest = [System.IO.Path]::GetFullPath($env:DSH_ZIP_DST)',
          'try {',
          '  $count = 0; [int64]$total = 0',
          '  foreach ($entry in $zip.Entries) {',
          '    $count++',
          '    if ($count -gt 50000) { throw "TOO_MANY_FILES" }',
          '    $rel = $entry.FullName -replace "\\\\", "/"',
          '    if ($rel.StartsWith("/") -or $rel -match "^[A-Za-z]:" -or $rel.Contains("..")) { throw "ZIP_SLIP" }',
          '    if ($entry.FullName.EndsWith("/") -or $entry.FullName.EndsWith("\\")) { continue }',
          '    $total += $entry.Length',
          '    if ($entry.Length -gt 67108864 -or $total -gt 335544320) { throw "SIZE_LIMIT" }',
          '    $out = [System.IO.Path]::GetFullPath((Join-Path $dest $entry.FullName))',
          '    if (-not $out.StartsWith($dest + [System.IO.Path]::DirectorySeparatorChar, [System.StringComparison]::OrdinalIgnoreCase)) { throw "ZIP_SLIP" }',
          '    $parent = Split-Path -Parent $out',
          '    if (-not (Test-Path $parent)) { New-Item -ItemType Directory -Path $parent -Force | Out-Null }',
          '    [System.IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $out, $false)',
          '  }',
          '} finally { $zip.Dispose() }',
        ].join('\n')
        const encoded = Buffer.from(script, 'utf16le').toString('base64')
        const res = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
          env: { ...process.env, DSH_ZIP_SRC: archivePath, DSH_ZIP_DST: tmpRoot },
          windowsHide: true, timeout: 60000, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024,
        })
        check(res.status === 0, 'UNSAFE_ARCHIVE', `ZIP 校验或解压失败：${(res.stderr || '').slice(0, 160)} / ZIP validation or extraction failed`)
      } else {
        const res = spawnSync('unzip', ['-q', archivePath, '-d', tmpRoot], { encoding: 'utf8', timeout: 60000 })
        check(res.status === 0, 'INVALID_ARCHIVE', '解压 .zip 归档失败 / Failed to extract .zip archive')
      }
    }
    verifyExtractedTree(tmpRoot)
    const top = fs.readdirSync(tmpRoot).filter(n => n !== '__MACOSX')
    let contentDir = tmpRoot
    if (top.length === 1 && stat(path.join(tmpRoot, top[0]))?.isDirectory()) {
      contentDir = path.join(tmpRoot, top[0])
    }
    return {
      tmpRoot,
      contentDir,
      cleanup() { try { safeRemoveDir(tmpRoot) } catch {} },
    }
  } catch (err) {
    try { safeRemoveDir(tmpRoot) } catch {}
    throw err
  }
}

export function copyDirClean(srcDir, dstDir) {
  let count = 0
  let total = 0
  function visit(src, dst, depth) {
    check(depth <= 64, 'LIMIT_EXCEEDED', '目录层级过深 / Directory nesting too deep')
    fs.mkdirSync(dst, { recursive: true, mode: 0o700 })
    for (const name of fs.readdirSync(src)) {
      if (name === '.git' || name === '.DS_Store') continue
      const sPath = path.join(src, name)
      const dPath = path.join(dst, name)
      const st = stat(sPath)
      check(st && !st.isSymbolicLink(), 'UNSAFE_PATH', `源目录含符号链接 (${name}) / Source contains symlink`)
      check(++count <= MAX_FILES, 'LIMIT_EXCEEDED', '文件数超过 50,000 上限 / Too many files')
      if (st.isDirectory()) {
        check(same(sPath, fs.realpathSync.native(sPath)), 'UNSAFE_PATH', '源子目录被重定向 / Redirected subdirectory')
        visit(sPath, dPath, depth + 1)
      } else {
        check(st.isFile() && st.nlink === 1 && st.size <= MAX_SINGLE_FILE, 'UNSAFE_PATH', `存在非普通文件或超大文件 (${name})`)
        total += st.size
        check(total <= MAX_TOTAL_BYTES, 'LIMIT_EXCEEDED', '总大小超过 320 MiB 上限 / Total size exceeds 320 MiB')
        fs.copyFileSync(sPath, dPath)
      }
    }
  }
  visit(srcDir, dstDir, 0)
  return { fileCount: count, totalBytes: total }
}

function findNodeAndNpm() {
  const win = process.platform === 'win32'
  const exe = win ? 'node.exe' : 'node'
  const env = process.env
  const resources = process.resourcesPath || (win && env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Programs/DeepSeek Harness/resources'))
  const roots = [resources && path.join(resources, 'runtime/primary-runtime'), path.join(os.homedir(), '.dsh/dsh-runtimes/dsh-primary-runtime')]
  const dirs = [
    ...roots.filter(Boolean).map(r => path.join(r, 'dependencies/node/bin')),
    !process.versions.electron && path.dirname(process.execPath),
    ...(win ? [env.ProgramFiles && path.join(env.ProgramFiles, 'nodejs')] : ['/usr/local/bin', '/usr/bin', '/opt/homebrew/bin']),
    ...(env.PATH || '').split(path.delimiter),
  ].filter(d => d && path.isAbsolute(d))
  const isFile = f => { try { return fs.statSync(f).isFile() } catch { return false } }
  const node = dirs.map(d => path.join(d, exe)).find(isFile)
  check(node, 'RUNTIME_MISSING', '未找到 Node.js 运行时 / Node.js runtime not found')
  const cli = dirs.flatMap(d => [
    path.join(d, 'node_modules/npm/bin/npm-cli.js'),
    path.join(d, '../lib/node_modules/npm/bin/npm-cli.js'),
    ...(win ? [] : [path.join(d, '../share/nodejs/npm/bin/npm-cli.js')]),
  ]).find(isFile)
  check(cli, 'RUNTIME_MISSING', '未找到 npm CLI，无法补齐第三方依赖 / npm CLI not found')
  return { node, cli }
}

/**
 * 在物理拷贝的本地插件/MCP 包内补齐缺失的第三方 `dependencies`（严格 `--ignore-scripts --no-bin-links`）。
 */
export async function installLocalPackageDeps(packageDir, { signal = null } = {}) {
  const { node, cli } = findNodeAndNpm()
  const home = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'dsh-pool-npm-'))
  try {
    const env = {
      HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home, TMP: home, TEMP: home, TMPDIR: home,
      PATH: path.dirname(node),
      NPM_CONFIG_USERCONFIG: path.join(home, 'user.npmrc'),
      NPM_CONFIG_GLOBALCONFIG: path.join(home, 'global.npmrc'),
      NPM_CONFIG_CACHE: path.join(home, 'cache'),
      NPM_CONFIG_IGNORE_SCRIPTS: 'true',
    }
    if (process.platform === 'win32' && process.env.SystemRoot) env.SystemRoot = process.env.SystemRoot
    const args = [
      cli, 'install', '--omit=dev', '--workspaces=false', '--no-bin-links', '--ignore-scripts',
      '--allow-git=none', '--no-audit', '--no-fund', '--no-update-notifier', '--no-progress', '--loglevel=error',
    ]
    await new Promise((resolve, reject) => {
      const child = spawn(node, args, { cwd: packageDir, env, shell: false, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] })
      const stop = () => { try { child.kill() } catch {} }
      signal?.addEventListener('abort', stop, { once: true })
      let stderr = ''
      child.stderr.on('data', d => { if (stderr.length < 4096) stderr += d })
      child.once('error', () => reject(new LocalImportError('NPM_INSTALL_FAILED', '依赖安装启动失败 / npm install failed to start')))
      child.once('close', code => {
        signal?.removeEventListener('abort', stop)
        if (code === 0) resolve()
        else reject(new LocalImportError('NPM_INSTALL_FAILED', `依赖安装失败：${stderr.trim().slice(0, 200) || `exit ${code}`}`))
      })
    })
    verifyExtractedTree(packageDir)
  } finally {
    try { safeRemoveDir(home) } catch {}
  }
}

/**
 * 解析粘贴的标准 `mcpServers` JSON 片段，自动剥离 `env`/`headers` 并列出敏感键名提示。
 */
export function parseMcpServersSnippet(rawText) {
  check(typeof rawText === 'string' && rawText.trim().length > 0 && rawText.length <= 256 * 1024, 'INVALID_ARGUMENT', 'JSON 片段为空或过大 / Empty or oversized JSON snippet')
  let parsed
  try { parsed = JSON.parse(rawText.replace(/^\uFEFF/, '')) } catch {
    fail('INVALID_ARGUMENT', 'JSON 格式解析失败 / Invalid JSON syntax')
  }
  check(plain(parsed), 'INVALID_ARGUMENT', 'JSON 须为对象 / Expected a JSON object')
  const map = plain(parsed.mcpServers) ? parsed.mcpServers : parsed
  const entries = []
  for (const [rawName, cfg] of Object.entries(map)) {
    if (!plain(cfg)) continue
    const name = String(rawName || '').trim()
    if (!/^[A-Za-z0-9_-]{1,32}$/.test(name) || name.includes('__') || name.endsWith('_')) {
      fail('INVALID_ARGUMENT', `MCP 名称无效：${name.slice(0, 40)} / Invalid MCP name`)
    }
    const secretEnvKeys = plain(cfg.env) ? Object.keys(cfg.env) : []
    const secretHeaderKeys = plain(cfg.headers) ? Object.keys(cfg.headers) : []
    const cleanConfig = {}
    if (typeof cfg.url === 'string' && cfg.url.trim()) {
      cleanConfig.transport = 'streamable-http'
      cleanConfig.url = cfg.url.trim()
      if (cfg.oauth) cleanConfig.oauth = cfg.oauth === true ? { enabled: true } : cfg.oauth
    } else if (typeof cfg.command === 'string' && cfg.command.trim()) {
      cleanConfig.transport = 'stdio'
      cleanConfig.command = cfg.command.trim()
      cleanConfig.args = Array.isArray(cfg.args) ? cfg.args.map(String) : []
      if (typeof cfg.cwd === 'string' && cfg.cwd.trim()) cleanConfig.cwd = cfg.cwd.trim()
    } else {
      fail('INVALID_ARGUMENT', `MCP "${name}" 缺少有效的 url 或 command / Missing valid url or command`)
    }
    entries.push({
      name,
      config: cleanConfig,
      detectedEnvKeys: secretEnvKeys,
      detectedHeaderKeys: secretHeaderKeys,
      // 仅用于 UI 本地表单预填，严禁经由 AI 路径透传或落盘到非密文文件
      _extractedEnv: plain(cfg.env) ? { ...cfg.env } : {},
      _extractedHeaders: plain(cfg.headers) ? { ...cfg.headers } : {},
    })
  }
  check(entries.length > 0, 'INVALID_ARGUMENT', 'JSON 中未找到有效的 MCP 服务器定义 / No valid MCP server entries found')
  return entries
}

/**
 * 收集本地目录/单文件/粘贴内容中的技能文件表（返回 Map<relPath, Buffer> + 元数据）。
 */
export function collectLocalSkillFiles({ localPath, paste, mainHome, hiddenSpaceIds = [] }) {
  if (typeof paste === 'string' && paste.trim()) {
    const text = paste.replace(/^\uFEFF/, '')
    check(Buffer.byteLength(text) <= 128 * 1024 && !text.includes('\0'), 'INVALID_SKILL', 'SKILL.md 超出 128 KiB 或含非法空字节 / Invalid SKILL.md')
    const meta = skillMetadata(text)
    return {
      name: meta.name,
      description: meta.description || '',
      files: new Map([['SKILL.md', Buffer.from(text, 'utf8')]]),
    }
  }
  const bound = checkLocalImportPathBoundary(localPath, { mainHome, hiddenSpaceIds })
  check(!bound.forbidden, 'FORBIDDEN_PATH', bound.reason)
  const real = bound.realPath
  const st = stat(real)
  if (st.isFile() && real.toLowerCase().endsWith('.zip')) {
    const extracted = extractArchiveToTemp(real)
    try {
      return collectSkillFromDir(extracted.contentDir)
    } finally {
      extracted.cleanup()
    }
  }
  if (st.isFile()) {
    check(path.basename(real) === 'SKILL.md' || real.toLowerCase().endsWith('.md'), 'INVALID_SKILL', '单文件导入技能须为 SKILL.md / Single-file skill must be SKILL.md')
    const buf = fs.readFileSync(real)
    const text = buf.toString('utf8').replace(/^\uFEFF/, '')
    check(buf.length <= 128 * 1024 && !text.includes('\0'), 'INVALID_SKILL', 'SKILL.md 无效或过大 / Invalid or oversized SKILL.md')
    const meta = skillMetadata(text)
    return { name: meta.name, description: meta.description || '', files: new Map([['SKILL.md', Buffer.from(text, 'utf8')]]) }
  }
  return collectSkillFromDir(real)
}

function collectSkillFromDir(dir) {
  const files = new Map()
  const resourceEntries = []
  let count = 0
  let total = 0
  function visit(folder, relPrefix, depth) {
    check(depth <= 16, 'LIMIT_EXCEEDED', '技能目录层级过深 / Skill directory too deep')
    for (const name of fs.readdirSync(folder).sort()) {
      if (name === '.dsh-workspace-skill-v1' || name === '.DS_Store') continue
      const rel = relPrefix ? `${relPrefix}/${name}` : name
      check(rel === 'SKILL.md' || safeSkillPath(rel), 'INVALID_SKILL', `技能文件路径无效：${rel}`)
      const full = path.join(folder, name)
      const st = stat(full)
      check(st && !st.isSymbolicLink(), 'UNSAFE_PATH', `技能目录含链接 (${rel})`)
      if (st.isDirectory()) {
        visit(full, rel, depth + 1)
      } else {
        check(st.isFile() && st.nlink === 1 && ++count <= 257 && st.size <= 4 * 1024 * 1024, 'LIMIT_EXCEEDED', '技能文件数量或大小超限')
        total += st.size
        check(total <= 16 * 1024 * 1024, 'LIMIT_EXCEEDED', '技能总大小超过 16 MiB')
        const buf = fs.readFileSync(full)
        files.set(rel, buf)
        if (rel !== 'SKILL.md') resourceEntries.push([rel, buf.length])
      }
    }
  }
  visit(dir, '', 0)
  check(files.has('SKILL.md'), 'INVALID_SKILL', '技能目录缺少 SKILL.md / Skill directory missing SKILL.md')
  const text = files.get('SKILL.md').toString('utf8').replace(/^\uFEFF/, '')
  check(Buffer.byteLength(text) <= 128 * 1024 && !text.includes('\0'), 'INVALID_SKILL', 'SKILL.md 无效或超过 128 KiB')
  const meta = skillMetadata(text)
  validateSkillResources(resourceEntries)
  files.set('SKILL.md', Buffer.from(text, 'utf8'))
  return { name: meta.name, description: meta.description || '', files }
}

export function collectLocalToolFile({ localPath, paste, name, mainHome, hiddenSpaceIds = [] }) {
  let code = ''
  let inferredName = name || ''
  if (typeof paste === 'string' && paste.trim()) {
    code = paste
  } else {
    const bound = checkLocalImportPathBoundary(localPath, { mainHome, hiddenSpaceIds })
    check(!bound.forbidden, 'FORBIDDEN_PATH', bound.reason)
    const st = stat(bound.realPath)
    check(st?.isFile() && !st.isSymbolicLink() && /\.(?:m?js)$/i.test(bound.realPath) && st.size <= 256 * 1024,
      'INVALID_TOOL', '轻量工具须为 ≤ 256 KiB 的 .mjs/.js 文件 / JS tool must be a .mjs/.js file <= 256 KiB')
    code = fs.readFileSync(bound.realPath, 'utf8')
    if (!inferredName) {
      const stem = path.basename(bound.realPath).replace(/\.m?js$/i, '').toLowerCase().replace(/^spacejs_/, '').replace(/[^a-z0-9_-]+/g, '-')
      inferredName = `spacejs_${/^[a-z]/.test(stem) ? stem : `tool-${stem}`}`.slice(0, 64)
    }
  }
  check(/^spacejs_[a-z][a-z0-9_-]{0,55}$/.test(inferredName), 'INVALID_TOOL', '轻量工具名称须以 spacejs_ 和小写字母开头 / Tool name must start with spacejs_')
  return { name: inferredName, files: new Map([['tool.mjs', Buffer.from(code, 'utf8')]]) }
}

export function collectLocalPresetFiles({ localPath, paste, name, filename, mainHome, hiddenSpaceIds = [] }) {
  if (typeof paste === 'string' && paste.trim()) {
    check(typeof name === 'string' && name.trim(), 'INVALID_PRESET', '请填写预设名称 / Enter preset name')
    const ext = filename && /\.(?:yaml|yml|json)$/i.test(filename) ? path.extname(filename).toLowerCase() : '.yaml'
    const rel = `${name.trim()}${ext}`
    return { name: name.trim(), files: new Map([[rel, Buffer.from(paste, 'utf8')]]) }
  }
  const bound = checkLocalImportPathBoundary(localPath, { mainHome, hiddenSpaceIds })
  check(!bound.forbidden, 'FORBIDDEN_PATH', bound.reason)
  const real = bound.realPath
  const st = stat(real)
  if (st.isFile() && real.toLowerCase().endsWith('.zip')) {
    const extracted = extractArchiveToTemp(real)
    try {
      return collectPresetFromDir(extracted.contentDir, name || path.basename(real, '.zip'))
    } finally {
      extracted.cleanup()
    }
  }
  if (st.isFile()) {
    check(/\.(?:yaml|yml|json)$/i.test(real) && st.size <= 512 * 1024, 'INVALID_PRESET', '预设文件须为 ≤ 512 KiB 的 .yaml/.yml/.json')
    const base = path.basename(real)
    const presetName = (name && name.trim()) || base.replace(/\.(?:yaml|yml|json)$/i, '')
    return { name: presetName, files: new Map([[base, fs.readFileSync(real)]]) }
  }
  return collectPresetFromDir(real, name || path.basename(real))
}

function collectPresetFromDir(dir, presetName) {
  const cleanName = String(presetName || '').trim()
  check(cleanName && cleanName.length <= 128, 'INVALID_PRESET', '预设名称无效 / Invalid preset name')
  const files = new Map()
  let count = 0
  let total = 0
  function visit(folder, relPrefix, depth) {
    check(depth <= 16, 'LIMIT_EXCEEDED', '预设目录层级过深')
    for (const entry of fs.readdirSync(folder).sort()) {
      if (entry === '.git' || entry === '.DS_Store') continue
      const rel = relPrefix ? `${relPrefix}/${entry}` : entry
      const full = path.join(folder, entry)
      const st = stat(full)
      check(st && !st.isSymbolicLink(), 'UNSAFE_PATH', `预设目录含链接 (${rel})`)
      if (st.isDirectory()) visit(full, rel, depth + 1)
      else {
        check(st.isFile() && st.nlink === 1 && ++count <= 64 && st.size <= 512 * 1024, 'LIMIT_EXCEEDED', '预设文件数量或大小超限')
        total += st.size
        check(total <= 2 * 1024 * 1024, 'LIMIT_EXCEEDED', '预设总大小超过 2 MiB')
        files.set(`${cleanName}/${rel}`, fs.readFileSync(full))
      }
    }
  }
  visit(dir, '', 0)
  check(files.size > 0, 'INVALID_PRESET', '预设目录为空 / Preset directory is empty')
  return { name: cleanName, files }
}
