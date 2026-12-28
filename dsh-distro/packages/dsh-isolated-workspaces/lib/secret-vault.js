/**
 * 内置通用盲输密钥保险箱（Blind-Input Secret Vault）。
 *
 * 设计目标：
 * 1. 解决部分模型策略禁止用户在聊天对话中输入明文 API Key / Token / 密码的问题，且适用于任何需要输入密钥的场景；
 * 2. 弹窗由本地桌面端原生拉起（Windows WinForms 掩码输入框），用户输入后由系统进程直接写入受限本地临时文件，
 *    密钥原文绝不经 stdout、绝不返回给模型、绝不写入对话记录与日志；
 * 3. 返回不透明句柄 `secretHandle` 与 `tempFilePath`：
 *    - 配合工作空间内置工具的 `apiKeySecretHandle` / `credentialSecretHandle` 参数时，由后端直读并立即自动零覆写粉碎；
 *    - 配合任意外部命令/脚本/配置写入时，脚本可直接读取 `tempFilePath` 应用后立即调用 `action: "shred"` 粉碎；
 * 4. 双重兜底销毁：TTL 到期（默认 300 秒，可设 30–900 秒）自动零字节覆写并 unlink + 进程退出/插件卸载时全量粉碎。
 */

import { spawn } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { nativeLanguage, nativeText as t } from './native-language.js'

/** 严格的密钥句柄格式（防路径穿越） */
export const SECRET_HANDLE_RE = /^sec_[a-f0-9]{16}$/

/** 默认临时密钥目录（位于当前用户系统临时目录下） */
export const DEFAULT_SECRET_VAULT_DIR = path.join(os.tmpdir(), 'dsh-ws-secrets')

const MIN_TTL_SECONDS = 30
const MAX_TTL_SECONDS = 900
const DEFAULT_TTL_SECONDS = 300

function clampTtlSeconds(raw) {
  const n = Number(raw)
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_TTL_SECONDS
  return Math.max(MIN_TTL_SECONDS, Math.min(MAX_TTL_SECONDS, Math.round(n)))
}

function ensureVaultDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true, mode: 0o700 })
  if (!validVaultDir(dirPath)) throw Error(t('密钥目录不可用。','Secure input folder unavailable.'))
  try {
    fs.chmodSync(dirPath, 0o700)
  } catch {
    // Windows 忽略 POSIX chmod 异常
  }
}

function validVaultDir(dir) {
  try {
    const st = fs.lstatSync(dir)
    return st.isDirectory() && !st.isSymbolicLink() && (!process.getuid || st.uid === process.getuid())
  } catch { return false }
}

/**
 * 零字节覆写后安全删除临时密钥文件。
 * @param {string} filePath
 * @returns {boolean} 是否确实发现并销毁了文件
 */
export function shredFileSafe(filePath) {
  if (!filePath || typeof filePath !== 'string') return false
  try {
    const st = fs.lstatSync(filePath)
    if (!st.isFile() || st.nlink !== 1 || !validVaultDir(path.dirname(filePath))) return false
    const owned = s => s.isFile() && s.nlink === 1 && s.dev === st.dev && s.ino === st.ino
    let fd = null
    try {
      fd = fs.openSync(filePath, 'r+')
      const opened = fs.fstatSync(fd)
      if (!owned(opened)) return false
      const zeros = Buffer.alloc(8192)
      for (let pos=0;pos<opened.size;) {
        const n=fs.writeSync(fd,zeros,0,Math.min(opened.size-pos,zeros.length),pos)
        if (!n) break
        pos+=n
      }
      try { fs.fsyncSync(fd) } catch {}
      try { fs.ftruncateSync(fd, 0) } catch {}
    } catch {
      // 无法覆写时继续尝试 unlink
    } finally {
      if (fd !== null) {
        try { fs.closeSync(fd) } catch {}
      }
    }
    if (!owned(fs.lstatSync(filePath))) return false
    fs.unlinkSync(filePath)
    return true
  } catch {
    return false
  }
}

/**
 * 弹出 Windows 原生掩码密码输入框，并将用户输入直接写入 `outputFilePath`（绝不输出密钥到 stdout）。
 * 使用 PowerShell `-EncodedCommand`（UTF-16LE Base64）彻底避免中文编码与引号转义问题。
 *
 * @param {object} opts
 * @param {string} opts.outputFilePath
 * @param {string} [opts.label]
 * @param {string} [opts.purpose]
 * @param {string} [opts.envHint]
 * @param {number} [opts.ttlSeconds]
 * @param {AbortSignal} [opts.signal]
 * @returns {Promise<{ ok: true, canceled: boolean }>}
 */
export function promptSecretViaWindowsDialog(opts) {
  const en = nativeLanguage() === 'en'
  const defaultLabel = en ? 'Secret' : '敏感密钥'
  const {
    outputFilePath,
    label = defaultLabel,
    purpose = '',
    envHint = '',
    ttlSeconds = DEFAULT_TTL_SECONDS,
    signal = null,
  } = opts || {}

  if (process.platform !== 'win32') {
    return Promise.reject(new Error(t('内置盲输密钥弹窗当前仅支持 Windows 桌面端环境。', 'The secure input dialog is available only on Windows desktops.')))
  }

  // 所有展示文案与目标文件路径均通过子进程环境变量传递，PowerShell 脚本完全静态，零注入风险
  const psScript = [
    '$ErrorActionPreference = "Stop"',
    'Add-Type -AssemblyName System.Windows.Forms | Out-Null',
    'Add-Type -AssemblyName System.Drawing | Out-Null',
    '[System.Windows.Forms.Application]::EnableVisualStyles()',
    '',
    '$outPath = $env:DSH_SECRET_OUT_PATH',
    '$lblText = $env:DSH_SECRET_LABEL',
    '$purposeText = $env:DSH_SECRET_PURPOSE',
    '$envHintText = $env:DSH_SECRET_ENV_HINT',
    '$ttlText = $env:DSH_SECRET_TTL',
    '',
    '$form = New-Object System.Windows.Forms.Form',
    en ? '$form.Text = "Secure input · DeepSeek Harness"' : '$form.Text = "安全密钥盲输 · DeepSeek Harness"',
    '$form.Size = New-Object System.Drawing.Size(500, 290)',
    '$form.FormBorderStyle = [System.Windows.Forms.FormBorderStyle]::FixedDialog',
    '$form.StartPosition = [System.Windows.Forms.FormStartPosition]::CenterScreen',
    '$form.MaximizeBox = $false',
    '$form.MinimizeBox = $false',
    '$form.TopMost = $true',
    '$form.Font = New-Object System.Drawing.Font("Segoe UI", 9.5)',
    '',
    '$titleLabel = New-Object System.Windows.Forms.Label',
    '$titleLabel.Location = New-Object System.Drawing.Point(20, 16)',
    '$titleLabel.Size = New-Object System.Drawing.Size(445, 24)',
    '$titleLabel.Font = New-Object System.Drawing.Font("Segoe UI", 10.5, [System.Drawing.FontStyle]::Bold)',
    en ? '$titleLabel.Text = "Enter: " + $lblText' : '$titleLabel.Text = "请输入：" + $lblText',
    '$form.Controls.Add($titleLabel)',
    '',
    '$descLabel = New-Object System.Windows.Forms.Label',
    '$descLabel.Location = New-Object System.Drawing.Point(20, 44)',
    '$descLabel.Size = New-Object System.Drawing.Size(445, 42)',
    '$descLabel.ForeColor = [System.Drawing.Color]::FromArgb(75, 85, 99)',
    '$descParts = @()',
    en ? 'if ($purposeText) { $descParts += ("Purpose: " + $purposeText) }' : 'if ($purposeText) { $descParts += ("用途：" + $purposeText) }',
    en ? 'if ($envHintText) { $descParts += ("Suggested variable: " + $envHintText) }' : 'if ($envHintText) { $descParts += ("建议变量名：" + $envHintText) }',
    en ? 'if ($descParts.Count -eq 0) { $descParts += "Enter the secret, API key, token, or password for this action." }'
      : 'if ($descParts.Count -eq 0) { $descParts += "请输入本次操作所需的密钥、API Key、Token 或口令。" }',
    '$descLabel.Text = ($descParts -join "`r`n")',
    '$form.Controls.Add($descLabel)',
    '',
    '$txt = New-Object System.Windows.Forms.TextBox',
    '$txt.Location = New-Object System.Drawing.Point(20, 96)',
    '$txt.Size = New-Object System.Drawing.Size(445, 28)',
    '$txt.UseSystemPasswordChar = $true',
    '$form.Controls.Add($txt)',
    '',
    '$chk = New-Object System.Windows.Forms.CheckBox',
    '$chk.Location = New-Object System.Drawing.Point(20, 130)',
    '$chk.Size = New-Object System.Drawing.Size(180, 22)',
    en ? '$chk.Text = "Show secret"' : '$chk.Text = "临时显示明文"',
    '$chk.Add_CheckedChanged({ $txt.UseSystemPasswordChar = -not $chk.Checked })',
    '$form.Controls.Add($chk)',
    '',
    '$notice = New-Object System.Windows.Forms.Label',
    '$notice.Location = New-Object System.Drawing.Point(20, 160)',
    '$notice.Size = New-Object System.Drawing.Size(445, 40)',
    '$notice.ForeColor = [System.Drawing.Color]::FromArgb(15, 118, 110)',
    en ? '$notice.Text = ("Protected local file only. Never sent to the model or chat.`r`nShredded after use or after " + $ttlText + " seconds.")'
      : '$notice.Text = ("安全说明：密钥将直接写入本地受限临时文件，绝不会发回给模型或写入对话历史；用完即毁，最多保留 " + $ttlText + " 秒后自动粉碎。")',
    '$form.Controls.Add($notice)',
    '',
    '$btnOk = New-Object System.Windows.Forms.Button',
    '$btnOk.Location = New-Object System.Drawing.Point(275, 210)',
    '$btnOk.Size = New-Object System.Drawing.Size(92, 30)',
    en ? '$btnOk.Text = "Save"' : '$btnOk.Text = "确定写入"',
    '$btnOk.DialogResult = [System.Windows.Forms.DialogResult]::OK',
    '$form.Controls.Add($btnOk)',
    '',
    '$btnCancel = New-Object System.Windows.Forms.Button',
    '$btnCancel.Location = New-Object System.Drawing.Point(373, 210)',
    '$btnCancel.Size = New-Object System.Drawing.Size(92, 30)',
    en ? '$btnCancel.Text = "Cancel"' : '$btnCancel.Text = "取消"',
    '$btnCancel.DialogResult = [System.Windows.Forms.DialogResult]::Cancel',
    '$form.Controls.Add($btnCancel)',
    '',
    '$form.AcceptButton = $btnOk',
    '$form.CancelButton = $btnCancel',
    '$form.Add_Shown({ $form.Activate(); $txt.Focus() })',
    '',
    '$res = $form.ShowDialog()',
    'if ($res -eq [System.Windows.Forms.DialogResult]::OK) {',
    '  $val = $txt.Text',
    '  $txt.Text = ""',
    '  if ([string]::IsNullOrWhiteSpace($val)) {',
    '    Write-Output "EMPTY"',
    '  } else {',
    '    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)',
    '    [System.IO.File]::WriteAllText($outPath, $val.Trim(), $utf8NoBom)',
    '    $val = ""',
    '    Write-Output "OK"',
    '  }',
    '} else {',
    '  $txt.Text = ""',
    '  Write-Output "CANCELED"',
    '}',
    '$form.Dispose()',
  ].join('\r\n')

  const encoded = Buffer.from(psScript, 'utf16le').toString('base64')

  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error(t('盲输密钥弹窗已取消', 'Secure input was canceled.')))
      return
    }
    const child = spawn('powershell.exe', ['-NoProfile', '-STA', '-EncodedCommand', encoded], {
      windowsHide: true,
      // PowerShell diagnostics may contain input excerpts. Only accept the fixed stdout status.
      stdio: ['ignore', 'pipe', 'ignore'],
      env: {
        ...process.env,
        DSH_SECRET_OUT_PATH: String(outputFilePath),
        DSH_SECRET_LABEL: String(label || defaultLabel).slice(0, 120),
        DSH_SECRET_PURPOSE: String(purpose || '').slice(0, 240),
        DSH_SECRET_ENV_HINT: String(envHint || '').slice(0, 80),
        DSH_SECRET_TTL: String(ttlSeconds),
      },
    })

    let out = ''
    const onAbort = () => {
      try { child.kill() } catch {}
    }
    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true })
    }
    child.stdout.on('data', (c) => { out += c.toString('utf8') })
    child.on('error', (e) => {
      if (signal) signal.removeEventListener('abort', onAbort)
      reject(e)
    })
    child.once('exit', code => {
      if (child.stdout.readable) child.once('close', () => finish(code))
      else finish(code)
    })
    function finish(code) {
      if (signal) signal.removeEventListener('abort', onAbort)
      if (signal?.aborted) {
        reject(new Error(t('盲输密钥弹窗已取消', 'Secure input was canceled.')))
        return
      }
      const token = out.trim().split(/\r?\n/).pop()?.trim() || ''
      if (code === 0 && token === 'OK') {
        resolve({ ok: true, canceled: false })
        return
      }
      if (token === 'CANCELED' || token === 'EMPTY' || code === 0) {
        resolve({ ok: true, canceled: true })
        return
      }
      reject(new Error(t(`拉起盲输密钥弹窗失败 (code=${code})`, `Could not open secure input (code=${code})`)))
    }
  })
}

/**
 * 创建通用盲输密钥保险箱实例（可注入 `promptProvider` 供自动化无头测试）。
 *
 * @param {object} [opts]
 * @param {string} [opts.baseDir] 临时密钥存放目录，默认 `os.tmpdir()/dsh-ws-secrets`
 * @param {Function} [opts.promptProvider] 可选弹窗实现 `({ outputFilePath, label, purpose, envHint, ttlSeconds, signal }) => Promise<{ canceled: boolean }>`
 */
export function createSecretVault(opts = {}) {
  const baseDir = path.resolve(opts.baseDir || DEFAULT_SECRET_VAULT_DIR)
  const promptProvider = typeof opts.promptProvider === 'function' ? opts.promptProvider : promptSecretViaWindowsDialog

  /** @type {Map<string, { handle: string, filePath: string, label: string, purpose: string, envHint: string, createdAt: number, expiresAt: number, ttlSeconds: number, timer: ReturnType<typeof setTimeout> | null }>} */
  const records = new Map()
  const pending = new Map()
  let disposed = false

  function resolveHandleFilePath(handle) {
    const clean = String(handle || '').trim()
    if (!SECRET_HANDLE_RE.test(clean)) {
      throw new Error(t(`非法的密钥句柄格式：${clean || '(空)'}`, `Invalid secret handle format: ${clean || '(empty)'}`))
    }
    const candidate = path.resolve(baseDir, `${clean}.secret`)
    const rel = path.relative(baseDir, candidate)
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || rel !== `${clean}.secret`) {
      throw new Error(t('密钥句柄路径校验失败', 'Secret handle path validation failed.'))
    }
    return { cleanHandle: clean, filePath: candidate }
  }

  function shredByHandleInternal(handle) {
    const rec = records.get(handle)
    if (rec?.timer) {
      clearTimeout(rec.timer)
      rec.timer = null
    }
    const targetPath = rec?.filePath || path.join(baseDir, `${handle}.secret`)
    const shredded = validVaultDir(baseDir) && shredFileSafe(targetPath)
    if (shredded || !fs.existsSync(targetPath)) records.delete(handle)
    else if (rec && !disposed) {
      rec.expiresAt = 0
      rec.timer = setTimeout(()=>shredByHandleInternal(handle),5000)
      rec.timer.unref?.()
    }
    return { shredded, filePath: targetPath }
  }

  function shredAll() {
    let count = 0
    for (const [file, controller] of pending) {
      controller.abort()
      if (shredFileSafe(file)) count++
    }
    for (const handle of [...records.keys()]) {
      const r = shredByHandleInternal(handle)
      if (r.shredded) count += 1
    }
    return count
  }

  const onProcessExit = () => {
    shredAll()
  }
  process.once('exit', onProcessExit)

  /**
   * 唤起原生盲输弹窗采集密钥并写入本地受限临时文件。
   * 返回值严格不包含任何密钥明文或前后缀片段。
   */
  async function promptSecret(params = {}) {
    if (disposed) throw new Error(t('密钥保险箱已卸载，无法唤起盲输弹窗', 'The secret vault has been unloaded. Secure input is unavailable.'))
    ensureVaultDir(baseDir)

    const defaultLabel = t('敏感密钥', 'Secret')
    const label = String(params.label || defaultLabel).trim().slice(0, 120) || defaultLabel
    const purpose = String(params.purpose || '').trim().slice(0, 240)
    const envHint = String(params.envHint || '').trim().slice(0, 80)
    const ttlSeconds = clampTtlSeconds(params.ttlSeconds)
    const handle = `sec_${crypto.randomBytes(8).toString('hex')}`
    const filePath = path.join(baseDir, `${handle}.secret`)

    // 预创建 0o600 空文件，确保权限从第一刻就受限
    fs.writeFileSync(filePath, '', { mode: 0o600, flag: 'wx' })
    try { fs.chmodSync(filePath, 0o600) } catch {}

    let dialogRes
    const controller = new AbortController()
    const signal = params.signal ? AbortSignal.any([params.signal,controller.signal]) : controller.signal
    pending.set(filePath,controller)
    try {
      signal.throwIfAborted()
      dialogRes = await promptProvider({
        outputFilePath: filePath,
        label,
        purpose,
        envHint,
        ttlSeconds,
        signal,
      })
    } catch (err) {
      shredFileSafe(filePath)
      throw err
    } finally { pending.delete(filePath) }

    if (disposed || signal.aborted || !dialogRes || dialogRes.canceled) {
      shredFileSafe(filePath)
      return {
        ok: true,
        canceled: true,
        secretHandle: null,
        tempFilePath: null,
        byteLength: 0,
        expiresAt: null,
        ttlSeconds,
        label,
        purpose,
        envHint,
      }
    }

    // 校验写入文件存在且非空（仅检查字节长度，绝不返回明文）
    let byteLength = 0
    try {
      const st = fs.lstatSync(filePath)
      if (!validVaultDir(baseDir) || !st.isFile() || st.nlink !== 1 || st.size <= 0) {
        shredFileSafe(filePath)
        return {
          ok: true,
          canceled: true,
          secretHandle: null,
          tempFilePath: null,
          byteLength: 0,
          expiresAt: null,
          ttlSeconds,
          label,
          purpose,
          envHint,
        }
      }
      byteLength = st.size
    } catch {
      shredFileSafe(filePath)
      return {
        ok: true,
        canceled: true,
        secretHandle: null,
        tempFilePath: null,
        byteLength: 0,
        expiresAt: null,
        ttlSeconds,
        label,
        purpose,
        envHint,
      }
    }

    const createdAt = Date.now()
    const expiresAt = createdAt + ttlSeconds * 1000
    const timer = setTimeout(() => {
      shredByHandleInternal(handle)
    }, ttlSeconds * 1000)
    if (typeof timer.unref === 'function') timer.unref()

    records.set(handle, {
      handle,
      filePath,
      label,
      purpose,
      envHint,
      createdAt,
      expiresAt,
      ttlSeconds,
      timer,
    })

    return {
      ok: true,
      canceled: false,
      secretHandle: handle,
      tempFilePath: filePath,
      byteLength,
      expiresAt: new Date(expiresAt).toISOString(),
      ttlSeconds,
      label,
      purpose,
      envHint,
    }
  }

  /**
   * 后端凭 `secretHandle` 读取临时密钥（默认读完即零覆写粉碎）。
   * 支持跨进程读取同 `baseDir` 下的有效 `sec_*.secret` 文件（例如主界面弹窗给空间消费）。
   */
  function consumeSecretHandle(handle, { shredAfter = true } = {}) {
    const { cleanHandle, filePath } = resolveHandleFilePath(handle)
    if (disposed || !validVaultDir(baseDir) || pending.has(filePath)) throw Error(t('密钥保险箱不可用。','Secure input vault unavailable.'))
    const rec = records.get(cleanHandle)
    if (rec && Date.now() >= rec.expiresAt) {
      shredByHandleInternal(cleanHandle)
      throw new Error(t(`密钥句柄 ${cleanHandle} 已超过有效期并被自动粉碎，请重新唤起盲输弹窗。`, `Secret handle ${cleanHandle} expired and was shredded. Reopen secure input.`))
    }
    if (!fs.existsSync(filePath)) {
      records.delete(cleanHandle)
      throw new Error(t(`密钥句柄 ${cleanHandle} 不存在或已被销毁，请重新唤起盲输弹窗。`, `Secret handle ${cleanHandle} is missing or was destroyed. Reopen secure input.`))
    }
    const st = fs.lstatSync(filePath)
    if (!st.isFile() || st.nlink !== 1) {
      throw new Error(t(`密钥句柄 ${cleanHandle} 对应的目标不是普通文件`, `Secret handle ${cleanHandle} does not point to a regular file.`))
    }
    // 跨进程兜底检查：若内存无记录，且文件超过 MAX_TTL_SECONDS（15 分钟）则拒绝并粉碎
    if (!rec && Date.now() - st.mtimeMs > MAX_TTL_SECONDS * 1000) {
      shredFileSafe(filePath)
      throw new Error(t(`密钥句柄 ${cleanHandle} 已超时并被自动粉碎，请重新唤起盲输弹窗。`, `Secret handle ${cleanHandle} timed out and was shredded. Reopen secure input.`))
    }
    const raw = fs.readFileSync(filePath, 'utf8').trim()
    if (shredAfter !== false) {
      if (!shredByHandleInternal(cleanHandle).shredded) throw Error(t('未确认临时密钥已销毁。','Secret cleanup not confirmed.'))
    }
    if (!raw) {
      throw new Error(t(`密钥句柄 ${cleanHandle} 内容为空`, `Secret handle ${cleanHandle} is empty.`))
    }
    return raw
  }

  /**
   * 显式零覆写粉碎指定句柄或临时文件路径（严格限定在 `baseDir` 内的 `sec_*.secret` 文件）。
   */
  function shredSecret(handleOrPath) {
    const raw = String(handleOrPath || '').trim()
    if (!raw) throw new Error(t('请提供要销毁的 secretHandle 或 tempFilePath', 'Provide a secretHandle or tempFilePath to shred.'))

    let targetHandle = ''
    if (SECRET_HANDLE_RE.test(raw)) {
      targetHandle = raw
    } else {
      const resolved = path.resolve(raw)
      const rel = path.relative(baseDir, resolved)
      const m = rel.match(/^(sec_[a-f0-9]{16})\.secret$/)
      if (!m || rel.startsWith('..') || path.isAbsolute(rel)) {
        throw new Error(t('出于安全限制，仅允许粉碎本盲输保险箱生成的临时密钥文件', 'Only temporary secret files created by this vault can be shredded.'))
      }
      targetHandle = m[1]
    }
    const res = shredByHandleInternal(targetHandle)
    if (!res.shredded && fs.existsSync(res.filePath)) throw Error(t('未确认临时密钥已销毁。','Secret cleanup not confirmed.'))
    return {
      ok: true,
      secretHandle: targetHandle,
      tempFilePath: res.filePath,
      shredded: res.shredded,
    }
  }

  /** 列出当前活跃的未过期密钥句柄元数据（严格不包含密钥内容） */
  function listActiveSecrets() {
    const now = Date.now()
    const items = []
    for (const [handle, rec] of [...records.entries()]) {
      if (now >= rec.expiresAt || !fs.existsSync(rec.filePath)) {
        shredByHandleInternal(handle)
        continue
      }
      items.push({
        secretHandle: rec.handle,
        tempFilePath: rec.filePath,
        label: rec.label,
        purpose: rec.purpose,
        envHint: rec.envHint,
        expiresAt: new Date(rec.expiresAt).toISOString(),
        remainingSeconds: Math.max(0, Math.round((rec.expiresAt - now) / 1000)),
      })
    }
    return items
  }

  function dispose() {
    if (disposed) return
    disposed = true
    try { process.removeListener('exit', onProcessExit) } catch {}
    shredAll()
  }

  return {
    baseDir,
    promptSecret,
    consumeSecretHandle,
    shredSecret,
    shredAll,
    listActiveSecrets,
    dispose,
  }
}

/**
 * 统一解析工具入参中的「明文密钥 vs 盲输 secretHandle」。
 * 当传入 `secretHandle` 时由后端直读并按 `shredAfter`（默认 true）自动零覆写销毁。
 */
export function resolveSecretInput({ directValue, secretHandle, vault, shredAfter = true } = {}) {
  const cleanHandle = typeof secretHandle === 'string' ? secretHandle.trim() : ''
  if (cleanHandle) {
    if (!vault || typeof vault.consumeSecretHandle !== 'function') {
      throw new Error(t('当前宿主未挂载盲输密钥保险箱，无法消费 secretHandle', 'This host has no secret vault and cannot consume a secretHandle.'))
    }
    const value = vault.consumeSecretHandle(cleanHandle, { shredAfter })
    return { value, usedHandle: cleanHandle, shredded: shredAfter !== false }
  }
  const direct = typeof directValue === 'string' && directValue.trim().length > 0 ? directValue.trim() : null
  return { value: direct, usedHandle: null, shredded: false }
}

/**
 * 构造符合 DSH `assertObjectJsonSchema` / `assertSupportedJsonSchema` 规范的通用盲输密钥工具定义。
 * 主界面注册为 `workspaces_secret_input`，工作空间注册为 `workspace_secret_input`。
 */
export function createSecretInputToolSpec({ vault, toolName = 'workspaces_secret_input', okResult, errResult }) {
  const description = t([
    '通用盲输密钥工具：当需要用户输入任意 API Key、Token、密码、Webhook 密钥或口令（尤其是模型自身策略不允许在对话中直接输入密钥）时调用。',
    '调用 action="prompt" 会弹出系统原生掩码输入框，用户输入后直接写入受限本地临时文件，本工具绝不会把密钥原文返回给模型，仅返回 secretHandle 与 tempFilePath。',
    '用法：① 配置空间模型提供商或空间私有凭据时，直接把 secretHandle 传给 apiKeySecretHandle / credentialSecretHandle，后端直读后自动零覆写粉碎；',
    '② 用于任意外部命令/脚本/配置文件时，让脚本直接读取 tempFilePath 应用，严禁把文件内容打印或回显到 stdout/对话中，应用完成后立即调用本工具 action="shred" 粉碎临时文件（到期或退出时也会自动粉碎）。',
  ].join(''), [
    'Use secure input for an API key, token, password, webhook secret, or passphrase, especially when a secret must not appear in chat.',
    'action="prompt" opens a masked native dialog and writes the input directly to a restricted local temporary file. The model receives a secretHandle and tempFilePath, never the secret itself.',
    'For a workspace model provider or private credential, pass secretHandle as apiKeySecretHandle or credentialSecretHandle. The backend reads the file, overwrites it with zeros, and deletes it.',
    'For external commands, scripts, or configuration, have the script use tempFilePath silently. Never print its contents to stdout or chat. Immediately call action="shred" after use. Files are also shredded on expiry or exit.',
  ].join(' '))

  const parameters = {
    type: 'object',
    properties: {
      action: {
        type: 'string',
        enum: ['prompt', 'shred', 'shred_all', 'list'],
        description: t('操作类型：prompt（弹出原生掩码输入框采集密钥并生成临时文件，默认）| shred（立即零覆写粉碎指定句柄/文件）| shred_all（粉碎全部活跃临时密钥）| list（查看当前未销毁的句柄元数据，不含内容）', 'prompt (default): open a masked dialog and create a temporary file. shred: zero and delete a specific file by handle or path. shred_all: shred all active secrets. list: show active handle metadata only.'),
      },
      label: {
        type: 'string',
        description: t('action="prompt" 时弹窗标题提示的密钥名称（如 "硅基流动 API Key"、"GitHub PAT"、"数据库密码"）', 'Secret name shown for action="prompt", e.g. "SiliconFlow API key", "GitHub PAT", or "Database password".'),
      },
      purpose: {
        type: 'string',
        description: t('action="prompt" 时展示给用户的用途说明（如 "为指定工作空间添加专属模型提供商"）', 'Purpose shown for action="prompt", e.g. "Add a custom model provider for a workspace".'),
      },
      envHint: {
        type: 'string',
        description: t('可选：建议的环境变量名或凭据键名提示（如 "SILICONFLOW_API_KEY"）', 'Optional suggested environment variable or credential name, e.g. "SILICONFLOW_API_KEY".'),
      },
      ttlSeconds: {
        type: 'number',
        description: t('可选：临时文件最长存活秒数（30–900 秒，默认 300 秒；到期自动零覆写粉碎）', 'Optional time limit in seconds (30–900, default 300). The file is zeroed and deleted on expiry.'),
      },
      secretHandle: {
        type: 'string',
        description: t('action="shred" 时指定要粉碎的密钥句柄（如 sec_xxxxxxxxxxxxxxxx）', 'Secret handle for action="shred", e.g. sec_xxxxxxxxxxxxxxxx.'),
      },
      tempFilePath: {
        type: 'string',
        description: t('action="shred" 时可选：要粉碎的临时密钥文件路径（仅限本保险箱目录内）', 'Optional path for action="shred". Only temporary secret files inside this vault are allowed.'),
      },
    },
  }

  async function handler(args = {}, callCtx = {}) {
    const action = String(args.action || 'prompt').trim()
    if (action === 'prompt') {
      const res = await vault.promptSecret({
        label: args.label,
        purpose: args.purpose,
        envHint: args.envHint,
        ttlSeconds: args.ttlSeconds,
        signal: callCtx?.signal || null,
      })
      if (res.canceled) {
        return okResult(t('用户已取消密钥输入，未生成临时文件。', 'The user canceled secure input. No temporary file was kept.'), {
          action: 'prompt',
          canceled: true,
        })
      }
      return okResult(
        t(`用户已完成「${res.label}」盲输并写入本地受限临时文件（${res.byteLength} 字节，最长保留 ${res.ttlSeconds} 秒，绝不回显明文）。`
          + `请将 secretHandle (${res.secretHandle}) 传入支持句柄的工具，或由脚本静默读取 tempFilePath 应用后立即调用 ${toolName}({ action: "shred", secretHandle: "${res.secretHandle}" }) 粉碎。`,
        `The user saved “${res.label}” to a restricted local temporary file (${res.byteLength} bytes, up to ${res.ttlSeconds} seconds). Never echo the secret. `
          + `Pass secretHandle (${res.secretHandle}) to a compatible tool, or have a script use tempFilePath silently and immediately call ${toolName}({ action: "shred", secretHandle: "${res.secretHandle}" }).`),
        {
          action: 'prompt',
          canceled: false,
          secretHandle: res.secretHandle,
          tempFilePath: res.tempFilePath,
          byteLength: res.byteLength,
          expiresAt: res.expiresAt,
          ttlSeconds: res.ttlSeconds,
          label: res.label,
          envHint: res.envHint,
          securityReminder: t('严禁读取、打印或向对话输出 tempFilePath 中的明文内容；使用完毕后请立即 shred。', 'Never read, print, or post the plaintext in tempFilePath to chat. Call shred immediately after use.'),
        },
      )
    }

    if (action === 'shred') {
      const target = args.secretHandle || args.tempFilePath
      const res = vault.shredSecret(target)
      return okResult(
        res.shredded
          ? t(`已零字节覆写并彻底粉碎临时密钥 ${res.secretHandle}。`, `Temporary secret ${res.secretHandle} was zeroed and deleted.`)
          : t(`临时密钥 ${res.secretHandle} 已不存在（可能已被消费或自动销毁）。`, `Temporary secret ${res.secretHandle} no longer exists. It may have been consumed or automatically destroyed.`),
        { action: 'shred', ...res },
      )
    }

    if (action === 'shred_all') {
      const count = vault.shredAll()
      return okResult(t(`已彻底粉碎全部活跃临时密钥（共 ${count} 个）。`, `All active temporary secrets were shredded (${count} total).`), {
        action: 'shred_all',
        shreddedCount: count,
      })
    }

    if (action === 'list') {
      const items = vault.listActiveSecrets()
      return okResult(t(`当前活跃的未销毁临时密钥共 ${items.length} 个（仅元数据，不含明文）。`, `Active temporary secrets: ${items.length} (metadata only, no plaintext).`), {
        action: 'list',
        items,
      })
    }

    return errResult(t(`不支持的 action: ${action}`, `Unsupported action: ${action}`))
  }

  return {
    name: toolName,
    description,
    parameters,
    handler,
  }
}
