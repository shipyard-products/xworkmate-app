/**
 * 双层凭据代理插件（`dsh-isolated-workspaces/credentials-ro`）。
 *
 * 读写分层架构（Q6：近似独立 DSH + 保护主界面零污染）：
 * 1. 绝不使用 Windows Symlink，也绝不向主 home `.credentials.yaml` 写入或加锁；
 * 2. 底层只读层（主 home `.credentials.yaml`）：
 *    - 无锁读取 + 目录级 `fs.watch` 热同步，主界面改 Key 后所有空间实时可见；
 * 3. 上层空间局部可写层（`$spaceHome/.credentials.local.yaml`）：
 *    - 读取优先级：空间私有 `.credentials.local.yaml` > 主界面 `.credentials.yaml`（只读） > `process.env`；
 *    - 系统鉴权前缀（`client-connection/`、`host-authentication-token/`、`client-remote-connection/`）
 *      仅读写本空间私有文件，绝不串用主界面 Web 登录态；
 *    - 空间内新增/修改的任何 API Key（`set`/`unset`）或插件 OAuth 记录（`modifyRecord`/`deleteRecord`）
 *      全部原子落盘至 `$spaceHome/.credentials.local.yaml`，仅对本空间生效，主界面 100% 零改动。
 */

import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { ensureDir, writeFileAtomic } from './fs-utils.js'
import { getYamlModule, resolveDshInstall } from './paths.js'
import { nativeText as t } from './native-language.js'

export const name = 'dsh-workspaces-credentials-ro'

// A missing file is a valid first-run state. Any other read error must NOT be
// treated as an empty store on the subsequent write. Never forward YAML excerpts.
function readStore(file) {
  const parent = path.dirname(file)
  // Neither the workspace home nor its container may redirect the private store.
  for (const dir of [parent,path.dirname(parent)]) {
    const st=fs.lstatSync(dir,{throwIfNoEntry:false})
    if (st && !st.isDirectory()) throw Error(t('凭据目录不可用。','Invalid credential directory.'))
  }
  const st = fs.lstatSync(file, {throwIfNoEntry:false})
  if (!st) return undefined
  if (!st.isFile() || st.nlink !== 1) throw Error(t('凭据文件不可用。','Invalid credential file.'))
  return fs.readFileSync(file,'utf8')
}

function saveStore(file, text, expected) {
  if (readStore(file) !== expected) throw Error(t('凭据已更改，请刷新后再保存。','Credentials changed; reload before saving.'))
  ensureDir(path.dirname(file))
  if (process.platform === 'win32') return writeFileAtomic(file,text)
  const temp = `${file}.${randomUUID()}.tmp`
  const fd = fs.openSync(temp,'wx',0o600)
  try {
    try { fs.writeFileSync(fd,text) } finally { fs.closeSync(fd) }
    fs.renameSync(temp,file)
  } finally { try { fs.unlinkSync(temp) } catch {} }
}

/** 允许在空间私有 `.credentials.local.yaml` 中读写的系统鉴权记录前缀白名单 */
const LOCAL_WRITABLE_RECORD_PREFIXES = [
  'client-connection/',
  'host-authentication-token/',
  'client-remote-connection/',
]

/**
 * 判断某个 record key 是否属于空间局部可写白名单。
 * @param {string} key `<scope>/<id>`
 * @returns {boolean}
 */
export function isLocalWritableRecordKey(key) {
  if (typeof key !== 'string') return false
  return LOCAL_WRITABLE_RECORD_PREFIXES.some((prefix) => key.startsWith(prefix))
}

/**
 * 与官方 `dsh-credentials-local` 保持一致的凭据脱敏预览函数。
 * @param {string} value 原始凭据值
 * @returns {string}
 */
function maskCredential(value) {
  const chars = Array.from(String(value))
  const providerEnd = chars.findIndex((c) => c === '-' || c === '_') + 1
  const hidden = chars.length - providerEnd - 5 - 4
  if (hidden < 8) return '•'.repeat(chars.length)
  return `${chars.slice(0, providerEnd + 5).join('')}${'•'.repeat(hidden)}${chars.slice(-4).join('')}`
}

/**
 * 加载 `yaml` 模块：优先内核随包分发的版本，缺失时回退到插件自身依赖的 `yaml`。
 * @param {string | null} installAnchor 安装锚点
 * @returns {{ parse: Function, stringify: Function }}
 */
function loadYamlLib(installAnchor) {
  const mod = getYamlModule(installAnchor)
  if (!mod) throw new Error('无法加载 yaml 模块（DSH 安装锚点不可用，且未安装 yaml 依赖）')
  return {
    parse: mod.parse || mod.default?.parse,
    stringify: mod.stringify || mod.default?.stringify,
  }
}

/**
 * 安全解析 `.credentials.yaml` 文档，抽取 `refs` 与 `records` 映射。
 * @param {string | undefined} rawText 原始 YAML 文本
 * @param {{ parse: Function }} yamlLib YAML 解析器
 * @returns {{ refs: Map<string, string>, records: Map<string, object> }}
 */
function parseCredentialsDocument(rawText, yamlLib) {
  const refs = new Map()
  const records = new Map()
  if (!rawText || rawText.trim().length === 0) {
    return { refs, records }
  }
  let doc
  try { doc = yamlLib.parse(rawText,{logLevel:'error'}) } catch { throw Error(t('凭据 YAML 解析失败。','Invalid credentials YAML.')) }
  const mapping = value => !!value && typeof value === 'object' && !Array.isArray(value)
  if (!mapping(doc) || (doc.refs != null && !mapping(doc.refs)) || (doc.records != null && !mapping(doc.records))) {
    throw Error(t('凭据文件格式无效。','Invalid credentials document.'))
  }
  if (doc.refs && typeof doc.refs === 'object') {
    for (const [k, v] of Object.entries(doc.refs)) {
      if (typeof v === 'string' && v.length > 0) {
        refs.set(k, v)
      } else throw Error(t('凭据引用无效。','Invalid credential reference.'))
    }
  }
  if (doc.records && typeof doc.records === 'object') {
    for (const [k, v] of Object.entries(doc.records)) {
      if (v && typeof v === 'object' && typeof v.kind === 'string') {
        records.set(k, v)
      } else throw Error(t('凭据记录无效。','Invalid credential record.'))
    }
  }
  const {refs: ignoredRefs, records: ignoredRecords, ...extra} = doc
  return { refs, records, extra }
}

/**
 * 序列化空间私有 `.credentials.local.yaml`（持久化空间局部 API Key refs 与 records）。
 * @param {Map<string, string>} refs 局部 API Key 映射
 * @param {Map<string, object>} records 局部记录映射
 * @param {{ stringify: Function }} yamlLib YAML 序列化器
 * @returns {string}
 */
function serializeLocalCredentials(refs, records, yamlLib, extra) {
  const obj = { version: 1, ...extra }
  if (refs.size > 0) {
    const refObj = Object.create(null)
    for (const [k, v] of [...refs.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      refObj[k] = v
    }
    obj.refs = refObj
  }
  if (records.size > 0) {
    const recObj = Object.create(null)
    for (const [k, v] of [...records.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      recObj[k] = v
    }
    obj.records = recObj
  }
  try { return yamlLib.stringify(obj) } catch { throw Error(t('凭据数据无效。','Invalid credential data.')) }
}

// Cordis can expose services through a Proxy. Keep helpers outside the class so
// they also work on a forwarded receiver and don't extend the service API.
function publishLocal(provider,doc) {
  provider.localRefs = doc.refs
  provider.localRecords = provider.strictReadOnly
    ? new Map([...doc.records].filter(([key])=>isLocalWritableRecordKey(key))) : doc.records
}

function draftLocal(provider) {
  const raw = readStore(provider.localPath)
  return {raw,...parseCredentialsDocument(raw,provider.yamlLib)}
}

function commitLocal(provider,doc) {
  if (provider.closed) throw Error('credentials-ro: provider is closed')
  const text = serializeLocalCredentials(doc.refs,doc.records,provider.yamlLib,doc.extra)
  saveStore(provider.localPath,text,doc.raw)
  publishLocal(provider,doc)
}

/** 双层只读凭据提供者核心实现（兼容 `ctx.credentials` 全部接口）。 */
export class WorkspaceCredentialsProvider {
  /**
   * @param {object} ctx Cordis Context
   * @param {object} config 插件配置 `{ mainPath, localPath, watch?, debounceMs?, installAnchor? }`
   */
  constructor(ctx, config = {}) {
    this.ctx = ctx
    this.isolatedLocalOnly = Boolean(config.isolatedLocalOnly)
    this.mainPath = config.mainPath ? path.resolve(config.mainPath) : ''
    if (!config.localPath) throw Error(t('缺少本地凭据路径。','Missing local credential path.'))
    this.localPath = path.resolve(config.localPath)
    if (this.mainPath && !path.relative(this.mainPath,this.localPath)) throw Error(t('主端和空间凭据路径不能相同。','Credential paths must be distinct.'))
    this.watchEnabled = this.isolatedLocalOnly ? false : (config.watch !== false)
    this.debounceMs = typeof config.debounceMs === 'number' && config.debounceMs >= 0 ? config.debounceMs : 100

    const installInfo = resolveDshInstall({ ctx, installAnchor: config.installAnchor })
    this.yamlLib = loadYamlLib(installInfo.installAnchor)

    /** 主 home 只读快照（隔离断连模式下恒为空，绝不读取主文件） */
    this.mainText = undefined
    this.mainRefs = new Map()
    this.mainRecords = new Map()

    /** 空间局部可写快照（refs 覆写 + records 覆写，绝不影响主 home） */
    this.localRefs = new Map()
    this.localRecords = new Map()
    /** 是否启用严格只读旧模式（默认 false，即允许空间写入自身 .credentials.local.yaml） */
    this.strictReadOnly = this.isolatedLocalOnly ? false : Boolean(config.strictReadOnly)
    /** 空间局部写入串行链，防同进程并发覆盖 */
    this.localWriteChain = Promise.resolve()

    this.watcher = null
    this.debounceTimer = null
    this.closed = false

    // 同步首载：隔离断连模式仅读取空间私有文件，彻底不触碰主 home `.credentials.yaml`
    if (!this.isolatedLocalOnly) {
      this.reloadMainSync(false)
    }
    this.reloadLocalSync()
  }

  /**
   * 同步无锁读取主 home `.credentials.yaml` 并按需派发变更事件。
   * @param {boolean} emitEvents 是否派发变更通知
   */
  reloadMainSync(emitEvents = true) {
    if (this.isolatedLocalOnly || !this.mainPath) return
    let parsed, text
    try {
      text = readStore(this.mainPath)
      if (text === this.mainText) return
      parsed = parseCredentialsDocument(text, this.yamlLib)
    } catch {
      // 瞬态读取或主文件损坏时保留上一份完好内存快照，不崩空间进程
      this.ctx?.logger?.warn?.('[dsh-workspaces/credentials-ro] 主凭据读取失败，保留旧快照')
      return
    }
    const prevRefs = this.mainRefs
    const prevRecords = this.mainRecords
    this.mainText = text
    this.mainRefs = parsed.refs
    this.mainRecords = parsed.records

    if (!emitEvents) return
    const allRefs = new Set([...prevRefs.keys(), ...this.mainRefs.keys()])
    for (const ref of allRefs) {
      if (this.localRefs.has(ref)) continue
      if (prevRefs.get(ref) !== this.mainRefs.get(ref)) {
        this.fanOut('credentials/reference-updated', ref)
      }
    }
    const allRecords = new Set([...prevRecords.keys(), ...this.mainRecords.keys()])
    for (const key of allRecords) {
      if (isLocalWritableRecordKey(key) || this.localRecords.has(key)) continue
      const a = prevRecords.get(key)
      const b = this.mainRecords.get(key)
      if (JSON.stringify(a) !== JSON.stringify(b)) {
        this.fanOut('credentials/record-updated', key)
      }
    }
  }

  /**
   * 同步读取空间局部 `.credentials.local.yaml`（同时恢复空间私有 refs 与 records）。
   */
  reloadLocalSync() {
    try {
      publishLocal(this,parseCredentialsDocument(readStore(this.localPath), this.yamlLib))
    } catch {
      this.ctx?.logger?.warn?.('[dsh-workspaces/credentials-ro] 空间局部凭据读取失败，保留旧快照')
    }
  }

  /**
   * 同步重读空间局部凭据文件并派发变更事件（用于隔离空间手动触发凭据快照同步后原地热生效）。
   */
  reloadLocalAndNotify() {
    const prevRefs = new Map(this.localRefs)
    const prevRecords = new Map(this.localRecords)
    this.reloadLocalSync()
    const allRefs = new Set([...prevRefs.keys(), ...this.localRefs.keys()])
    for (const ref of allRefs) {
      if (prevRefs.get(ref) !== this.localRefs.get(ref)) {
        this.fanOut('credentials/reference-updated', ref)
      }
    }
    const allRecords = new Set([...prevRecords.keys(), ...this.localRecords.keys()])
    for (const key of allRecords) {
      if (JSON.stringify(prevRecords.get(key)) !== JSON.stringify(this.localRecords.get(key))) {
        this.fanOut('credentials/record-updated', key)
      }
    }
  }

  /**
   * 返回凭据分层摘要（仅暴露键名与计数，绝不回显任何密文值）。
   */
  getSummary() {
    const localRefKeys = [...this.localRefs.keys()].sort()
    const localRecordKeys = [...this.localRecords.keys()]
      .filter((k) => !isLocalWritableRecordKey(k))
      .sort()
    return {
      mode: this.isolatedLocalOnly
        ? 'isolated-local-only'
        : (this.strictReadOnly ? 'main-readonly' : 'layered-local-writable'),
      isolatedLocalOnly: this.isolatedLocalOnly,
      mainReadOnly: true,
      mainRefCount: this.mainRefs.size,
      mainRecordCount: this.mainRecords.size,
      localRefKeys,
      localRecordKeys,
    }
  }

  /**
   * 启动主 home 目录监听，实现主界面改 Key 后空间实时热生效（Q31）。
   * 隔离断连模式下彻底禁用监听。
   */
  startWatch() {
    if (this.isolatedLocalOnly || !this.watchEnabled || this.closed || !this.mainPath || this.watcher) return
    const mainDir = path.dirname(this.mainPath)
    const targetName = path.basename(this.mainPath).toLowerCase()
    try {
      if (!fs.existsSync(mainDir)) return
      this.watcher = fs.watch(mainDir, { persistent: false }, (_eventType, filename) => {
        if (this.closed) return
        if (filename && String(filename).toLowerCase() !== targetName) return
        if (this.debounceTimer) clearTimeout(this.debounceTimer)
        this.debounceTimer = setTimeout(() => {
          this.debounceTimer = null
          if (!this.closed) this.reloadMainSync(true)
        }, this.debounceMs)
      })
      this.watcher.on('error', (err) => {
        if (!this.closed) {
          this.ctx?.logger?.warn?.('[dsh-workspaces/credentials-ro] watcher error: %s', err?.message || err)
        }
      })
    } catch (err) {
      this.ctx?.logger?.warn?.('[dsh-workspaces/credentials-ro] 启动主凭据监听失败: %s', err?.message || err)
    }
  }

  /**
   * 释放监听与定时器。
   */
  dispose() {
    this.closed = true
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer)
      this.debounceTimer = null
    }
    if (this.watcher) {
      try {
        this.watcher.close()
      } catch {
        // 忽略关闭异常
      }
      this.watcher = null
    }
  }

  /**
   * 遵循官方 CredentialProvider 的隔离式事件分发契约。
   * @param {'credentials/reference-updated' | 'credentials/record-updated'} event 事件名
   * @param {string} subject 变更键名
   */
  fanOut(event, subject) {
    try {
      const listeners = this.ctx?.events?.dispatch?.('emit', [event, subject])
      if (!Array.isArray(listeners)) return
      for (const listener of listeners) {
        try {
          const ret = listener(subject)
          if (ret != null && typeof ret.then === 'function') {
            Promise.resolve(ret).catch((err) => {
              this.ctx?.logger?.warn?.('[dsh-workspaces/credentials-ro] listener failed (%s): %s', event, err?.message || err)
            })
          }
        } catch (err) {
          this.ctx?.logger?.warn?.('[dsh-workspaces/credentials-ro] listener failed (%s): %s', event, err?.message || err)
        }
      }
    } catch {
      // 忽略无 events 的独立测试上下文
    }
  }

  /** @param {string} ref */
  async resolve(ref) {
    const localVal = this.localRefs.get(ref)
    if (localVal !== undefined) {
      return { value: localVal, source: 'file' }
    }
    const stored = this.mainRefs.get(ref)
    if (stored !== undefined) {
      return { value: stored, source: 'file' }
    }
    const envVal = process.env[ref]
    if (typeof envVal === 'string' && envVal.length > 0) {
      return { value: envVal, source: 'env' }
    }
    return undefined
  }

  /** @param {string} ref */
  async describe(ref) {
    const writable = !this.strictReadOnly
    const localVal = this.localRefs.get(ref)
    if (localVal !== undefined) {
      return {
        configured: true,
        source: 'file',
        writable,
        masked: maskCredential(localVal),
      }
    }
    const stored = this.mainRefs.get(ref)
    if (stored !== undefined) {
      return {
        configured: true,
        source: 'file',
        writable,
        masked: maskCredential(stored),
      }
    }
    const envVal = process.env[ref]
    if (typeof envVal === 'string' && envVal.length > 0) {
      return {
        configured: true,
        source: 'env',
        writable,
      }
    }
    return {
      configured: false,
      writable,
    }
  }

  /** 写入空间私有 API Key（仅落盘至 `$spaceHome/.credentials.local.yaml`，绝不碰主界面凭据） */
  async set(ref, value) {
    if (this.strictReadOnly) {
      throw new Error(`工作空间凭据为只读映射，禁止写入 "${ref}"；请在主界面全局设置中修改 API Key。`)
    }
    const valStr = String(value ?? '')
    if (!valStr) {
      return this.unset(ref)
    }
    const task = this.localWriteChain.then(async () => {
      if (this.closed) throw new Error('credentials-ro: provider is closed')
      const doc = draftLocal(this)
      doc.refs.set(ref, valStr)
      commitLocal(this,doc)
      this.fanOut('credentials/reference-updated', ref)
    })
    this.localWriteChain = task.catch(() => {})
    await task
  }

  /** 清除空间私有 API Key 覆写（恢复回退主界面，绝不删除主界面凭据） */
  async unset(ref) {
    if (this.strictReadOnly) {
      throw new Error(`工作空间凭据为只读映射，禁止清除 "${ref}"；请在主界面全局设置中修改 API Key。`)
    }
    const task = this.localWriteChain.then(async () => {
      if (this.closed) return
      const doc = draftLocal(this)
      if (!doc.refs.delete(ref)) return publishLocal(this,doc)
      commitLocal(this,doc)
      this.fanOut('credentials/reference-updated', ref)
    })
    this.localWriteChain = task.catch(() => {})
    await task
  }

  /** @param {string} key */
  async readRecord(key) {
    if (isLocalWritableRecordKey(key)) {
      const rec = this.localRecords.get(key)
      return rec === undefined ? undefined : structuredClone(rec)
    }
    if (this.localRecords.has(key)) {
      return structuredClone(this.localRecords.get(key))
    }
    const rec = this.mainRecords.get(key)
    return rec === undefined ? undefined : structuredClone(rec)
  }

  /** @param {string} key */
  async describeRecord(key) {
    if (isLocalWritableRecordKey(key)) {
      const rec = this.localRecords.get(key)
      return rec === undefined
        ? { configured: false, writable: true }
        : { configured: true, kind: rec.kind, writable: true }
    }
    const writable = !this.strictReadOnly
    const rec = this.localRecords.get(key) ?? this.mainRecords.get(key)
    return rec === undefined
      ? { configured: false, writable }
      : { configured: true, kind: rec.kind, writable }
  }

  async listRecords() {
    const out = []
    const seen = new Set()
    for (const [key, rec] of this.localRecords.entries()) {
      seen.add(key)
      out.push({ key, kind: rec.kind })
    }
    for (const [key, rec] of this.mainRecords.entries()) {
      if (isLocalWritableRecordKey(key) || seen.has(key)) continue
      out.push({ key, kind: rec.kind })
    }
    return out
  }

  /**
   * 修改凭据记录：全部写入空间私有 `.credentials.local.yaml`，绝不触碰主 home `.credentials.yaml`。
   * 若为首次在空间修改主 home 已有记录，自动基于主 home 快照做写时复制（Copy-on-Write）落盘至空间局部文件。
   * @param {string} key
   * @param {(current: any) => Promise<any>} mutate
   */
  async modifyRecord(key, mutate) {
    if (this.strictReadOnly && !isLocalWritableRecordKey(key)) {
      throw new Error(`工作空间凭据为只读映射，禁止修改全局凭据记录 "${key}"；请在主界面操作账号或授权。`)
    }
    let result
    const task = this.localWriteChain.then(async () => {
      if (this.closed) throw new Error('credentials-ro: provider is closed')
      const doc = draftLocal(this)
      const current = doc.records.has(key)
        ? doc.records.get(key)
        : (isLocalWritableRecordKey(key) ? undefined : this.mainRecords.get(key))
      const next = await mutate(current === undefined ? undefined : structuredClone(current))
      if (next === undefined) {
        result = current === undefined ? undefined : structuredClone(current)
        return
      }
      if (typeof next?.kind !== 'string') throw Error(t('凭据记录无效。','Invalid credential record.'))
      doc.records.set(key, structuredClone(next))
      commitLocal(this,doc)
      result = structuredClone(next)
      this.fanOut('credentials/record-updated', key)
    })
    this.localWriteChain = task.catch(() => {})
    await task
    return result
  }

  /**
   * 删除空间局部凭据记录（仅清理 `.credentials.local.yaml`，绝不删除主 home 记录）。
   * @param {string} key
   */
  async deleteRecord(key) {
    if (this.strictReadOnly && !isLocalWritableRecordKey(key)) {
      throw new Error(`工作空间凭据为只读映射，禁止删除全局凭据记录 "${key}"；请在主界面操作账号或授权。`)
    }
    const task = this.localWriteChain.then(async () => {
      if (this.closed) return
      const doc = draftLocal(this)
      if (!doc.records.delete(key)) return publishLocal(this,doc)
      commitLocal(this,doc)
      this.fanOut('credentials/record-updated', key)
    })
    this.localWriteChain = task.catch(() => {})
    await task
  }
}

/**
 * Cordis 插件入口：同步注册 `ctx.credentials` 服务。
 * @param {object} ctx Cordis Context
 * @param {object} config 插件配置
 */
export function apply(ctx, config = {}) {
  const provider = new WorkspaceCredentialsProvider(ctx, config)
  ctx.provide('credentials', provider)
  provider.startWatch()
  ctx.logger?.info?.(
    '[dsh-workspaces/credentials-ro] 凭据代理已启动 (mode=%s, main=%s, local=%s)',
    provider.isolatedLocalOnly ? 'isolated-local-only' : 'layered-ro',
    provider.isolatedLocalOnly ? '(disconnected)' : provider.mainPath,
    provider.localPath,
  )
  return () => {
    provider.dispose()
  }
}

/**
 * 提取凭据记录的新鲜度时间戳（毫秒），用于增量智能合并时判断哪份 OAuth/登录态更新。
 * @param {object | undefined} rec
 * @returns {number}
 */
function extractRecordFreshnessMs(rec) {
  if (!rec || typeof rec !== 'object') return 0
  let best = 0
  const visit = (obj, depth = 0) => {
    if (!obj || typeof obj !== 'object' || depth > 3) return
    for (const [k, v] of Object.entries(obj)) {
      if (/(updatedAt|refreshedAt|expiresAt|issuedAt|expires|createdAt|timestamp)/i.test(k)) {
        if (typeof v === 'number' && Number.isFinite(v)) {
          const ms = v > 1e11 ? v : (v > 1e9 ? v * 1000 : 0)
          if (ms > best) best = ms
        } else if (typeof v === 'string' && v.trim()) {
          const parsed = Date.parse(v)
          if (Number.isFinite(parsed) && parsed > best) best = parsed
        }
      } else if (v && typeof v === 'object' && !Array.isArray(v)) {
        visit(v, depth + 1)
      }
    }
  }
  visit(rec, 0)
  return best
}

/**
 * 一次性将主界面 `.credentials.yaml` 快照同步至空间私有 `.credentials.local.yaml`（绝不写入主文件，绝不回显密文）。
 *
 * - `mode: 'merge'`（默认，增量智能合并）：仅补齐空间缺失的 API Key 与记录，并对 OAuth 等记录仅在主界面更新时覆盖，100% 保留空间自行修改/新增的私有 Key；
 * - `mode: 'overwrite'`（全量覆盖为主界面快照）：用主界面全部非系统鉴权 Key 与记录覆盖空间私有文件，同时强制保留空间自己的 Web 鉴权前缀记录防止断连。
 *
 * @param {{ mainPath: string, localPath: string, mode?: 'merge' | 'overwrite', installAnchor?: string | null }} opts
 */
export function snapshotCredentialsFromMain({ mainPath, localPath, mode = 'merge', installAnchor = null }) {
  const cleanMode = mode === 'overwrite' ? 'overwrite' : 'merge'
  if (!mainPath || !localPath) throw Error(t('缺少凭据路径。','Missing credential paths.'))
  const absMain = path.resolve(mainPath)
  const absLocal = path.resolve(localPath)
  if (!path.relative(absMain,absLocal)) throw Error(t('主端和空间凭据路径不能相同。','Credential paths must be distinct.'))

  const installInfo = resolveDshInstall({ installAnchor })
  const yamlLib = loadYamlLib(installInfo.installAnchor)

  const mainRaw = readStore(absMain)
  if (cleanMode === 'overwrite' && mainRaw !== undefined && !mainRaw.trim()) {
    throw Error(t('主端凭据文件为空，已取消覆盖。','Source credentials file is empty. Overwrite canceled.'))
  }
  const localRaw = readStore(absLocal)
  const mainDoc = parseCredentialsDocument(mainRaw, yamlLib)
  const localDoc = parseCredentialsDocument(localRaw, yamlLib)

  const mainExists = mainRaw !== undefined
  if (!mainExists && mainDoc.refs.size === 0 && mainDoc.records.size === 0) {
    return {
      ok: true,
      mode: cleanMode,
      mainExists: false,
      addedRefs: 0,
      overwrittenRefs: 0,
      preservedLocalRefs: localDoc.refs.size,
      addedRecords: 0,
      updatedRecords: 0,
      totalLocalRefs: localDoc.refs.size,
      totalLocalRecords: localDoc.records.size,
      refKeys: [...localDoc.refs.keys()].sort(),
    }
  }

  let nextRefs
  let nextRecords
  let addedRefs = 0
  let overwrittenRefs = 0
  let preservedLocalRefs = 0
  let addedRecords = 0
  let updatedRecords = 0

  if (cleanMode === 'overwrite') {
    nextRefs = new Map()
    for (const [k, v] of mainDoc.refs.entries()) {
      if (localDoc.refs.has(k)) overwrittenRefs++
      else addedRefs++
      nextRefs.set(k, v)
    }
    nextRecords = new Map()
    // 强制保留本空间自己的 Web 登录鉴权前缀记录
    for (const [k, v] of localDoc.records.entries()) {
      if (isLocalWritableRecordKey(k)) {
        nextRecords.set(k, structuredClone(v))
      }
    }
    for (const [k, v] of mainDoc.records.entries()) {
      if (isLocalWritableRecordKey(k)) continue
      if (localDoc.records.has(k)) updatedRecords++
      else addedRecords++
      nextRecords.set(k, structuredClone(v))
    }
  } else {
    // 增量智能合并：保留全部本空间已有私有 Key；补齐缺失项 & 刷新更晚的 OAuth 记录
    nextRefs = new Map(localDoc.refs)
    preservedLocalRefs = localDoc.refs.size
    for (const [k, v] of mainDoc.refs.entries()) {
      if (!nextRefs.has(k)) {
        nextRefs.set(k, v)
        addedRefs++
      }
    }
    nextRecords = new Map(localDoc.records)
    for (const [k, v] of mainDoc.records.entries()) {
      if (isLocalWritableRecordKey(k)) continue
      if (!nextRecords.has(k)) {
        nextRecords.set(k, structuredClone(v))
        addedRecords++
      } else {
        const mainTs = extractRecordFreshnessMs(v)
        const localTs = extractRecordFreshnessMs(nextRecords.get(k))
        if (mainTs > localTs && JSON.stringify(nextRecords.get(k)) !== JSON.stringify(v)) {
          nextRecords.set(k, structuredClone(v))
          updatedRecords++
        }
      }
    }
  }

  saveStore(absLocal, serializeLocalCredentials(nextRefs, nextRecords, yamlLib,localDoc.extra),localRaw)

  return {
    ok: true,
    mode: cleanMode,
    mainExists,
    addedRefs,
    overwrittenRefs,
    preservedLocalRefs,
    addedRecords,
    updatedRecords,
    totalLocalRefs: nextRefs.size,
    totalLocalRecords: nextRecords.size,
    refKeys: [...nextRefs.keys()].sort(),
  }
}

export default { name, apply }
