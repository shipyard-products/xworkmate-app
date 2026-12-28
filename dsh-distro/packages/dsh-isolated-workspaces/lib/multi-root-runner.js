/**
 * Windows 多根 Win32 WRITE_RESTRICTED 受限令牌 Runner（零 app.asar 补丁）。
 *
 * 依据 P0-03 源码实锤设计：
 * - 严格遵守官方 `windows-acl-run: <detail>` stderr 签名与 `exit 127` 失败契约（供官方诊断器识别）；
 * - 支持任意多个 `--writable-dir <dir>` + `--write-sid <S-1-4-...>`（每目录独立确定性 SID）；
 * - 复调官方随包分发的 `koffi`、`@deepseek-ai/dsh-win32-process`、`@deepseek-ai/dsh-sandbox-windows-acl`，
 *   无需额外编译任何原生模块；
 * - 对所有可写根统一做存在性、SID 匹配与 temp 不相交校验；
 * - 构造 `[logonSid, Everyone, ...allWriteSidPtrs, tempSidPtr]` 的 WRITE_RESTRICTED + Low IL 受限令牌，
 *   兼容 `read-only`（零 write SID，所有 standing ACE 自动失活）与 PTC `SUBPROCESS_CONTROL_FD=7` 透传。
 */

import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { safeRemoveDir } from './fs-utils.js'

const RUNNER_SIGNATURE = 'windows-acl-run'
const RUNNER_FAILURE_EXIT = 127
const SUBPROCESS_CONTROL_ENV = 'DSH_SUBPROCESS_CONTROL'
const SUBPROCESS_CONTROL_FD = 7

// Win32 ABI 常量（与 @deepseek-ai/dsh-sandbox-windows-acl/src/win32-abi.ts 逐位一致）
const ABI = {
  PROCESS_QUERY_INFORMATION: 0x0400,
  TOKEN_ASSIGN_PRIMARY: 0x0001,
  TOKEN_DUPLICATE: 0x0002,
  TOKEN_QUERY: 0x0008,
  TOKEN_ADJUST_DEFAULT: 0x0080,
  SE_GROUP_LOGON_ID: 0xC0000000,
  FILE_ALL_ACCESS: 0x1F01FF,
  DISABLE_MAX_PRIVILEGE: 0x1,
  WRITE_RESTRICTED: 0x8,
  WinWorldSid: 1,
  WinLowLabelSid: 66,
  TokenGroups: 2,
  TokenDefaultDacl: 6,
  TokenIntegrityLevel: 25,
  SE_GROUP_INTEGRITY: 0x00000020,
  TOKEN_MANDATORY_LABEL_SIZE: 16,
  TRUSTEE_IS_UNKNOWN: 0,
  TRUSTEE_IS_SID: 0,
  NO_MULTIPLE_TRUSTEE: 0,
  GRANT_ACCESS: 1,
  SUB_CONTAINERS_AND_OBJECTS_INHERIT: 0x3,
  ERROR_SUCCESS: 0,
  SECURITY_MAX_SID_SIZE: 68,
  SID_AND_ATTRIBUTES_SIZE: 16,
  TOKEN_GROUPS_OFFSET: 8,
  EXPLICIT_ACCESS_W_SIZE: 48,
}

class RunnerFailure extends Error {}

function fail(detail) {
  process.stderr.write(`${RUNNER_SIGNATURE}: ${detail}\n`)
  throw new RunnerFailure(detail)
}

/**
 * 解析命令行参数。
 * 协议：
 *   --workspace <mainDir> --temp <tempDir> --mode <read-only|workspace-write>
 *   [--install-anchor <dsh/package.json>]
 *   [--writable-dir <dir> --write-sid <sid>]...
 *   [--temp-write-sid <sid>]
 *   -- <command> [args...]
 */
function parseArgs(raw) {
  let workspace
  let temp
  let mode
  let installAnchor
  let tempWriteSidArg
  const writableDirs = []
  const writeSids = []
  let index = 0
  for (; index < raw.length; index++) {
    const token = raw[index]
    if (token === '--') {
      index++
      break
    }
    index++
    const value = raw[index]
    if (value === undefined) fail(`missing value after ${token}`)
    switch (token) {
      case '--workspace': workspace = value; break
      case '--temp': temp = value; break
      case '--mode': mode = value; break
      case '--install-anchor': installAnchor = value; break
      case '--writable-dir': writableDirs.push(value); break
      case '--write-sid': writeSids.push(value); break
      case '--temp-write-sid': tempWriteSidArg = value; break
      default: fail(`unknown argument: ${token}`)
    }
  }
  if (!workspace) fail('missing --workspace')
  if (!temp) fail('missing --temp')
  if (mode !== 'read-only' && mode !== 'workspace-write') fail(`unknown mode: ${String(mode)}`)
  const argv = raw.slice(index)
  const command = argv[0]
  if (!command) fail('missing command after --')
  return {
    workspace,
    temp,
    mode,
    installAnchor: installAnchor || process.env.DSH_INSTALL_ANCHOR,
    writableDirs,
    writeSids,
    tempWriteSid: tempWriteSidArg,
    command,
    args: argv.slice(1),
  }
}

function requireDirectory(label, dirPath) {
  if (!fs.existsSync(dirPath) || !fs.statSync(dirPath).isDirectory()) {
    fail(`${label} is not an existing directory: ${dirPath}`)
  }
}

/**
 * 绑定 Win32 Token / ACL 所需 FFI（复用安装锚点内的 koffi 与 @deepseek-ai/dsh-win32-process）。
 */
async function loadWin32Api(installAnchor) {
  if (!installAnchor) fail('missing --install-anchor (cannot locate DSH koffi / win32-process)')
  const req = createRequire(installAnchor)
  const koffi = req('koffi')
  const win32Mod = await import(pathToFileURL(req.resolve('@deepseek-ai/dsh-win32-process')).href)
  const aclMod = await import(pathToFileURL(req.resolve('@deepseek-ai/dsh-sandbox-windows-acl')).href)

  const PVOID = koffi.pointer('void')
  const PPVOID = koffi.pointer(PVOID)
  const PUINT32 = koffi.pointer('uint32')

  const api = win32Mod.extendWin32ProcessBindings(({ kernel32, advapi32, bind }) => ({
    openProcess: bind(kernel32, 'OpenProcess', PVOID, ['uint32', 'int', 'uint32']),
    openProcessToken: bind(advapi32, 'OpenProcessToken', 'int', [PVOID, 'uint32', PPVOID]),
    localFree: bind(kernel32, 'LocalFree', PVOID, [PVOID]),
    convertStringSidToSidW: bind(advapi32, 'ConvertStringSidToSidW', 'int', ['str16', PPVOID]),
    createWellKnownSid: bind(advapi32, 'CreateWellKnownSid', 'int', ['int', PVOID, PVOID, PUINT32]),
    isValidSid: bind(advapi32, 'IsValidSid', 'int', [PVOID]),
    getLengthSid: bind(advapi32, 'GetLengthSid', 'uint32', [PVOID]),
    copySid: bind(advapi32, 'CopySid', 'int', ['uint32', PVOID, PVOID]),
    getTokenInformation: bind(advapi32, 'GetTokenInformation', 'int', [PVOID, 'int', PVOID, 'uint32', PUINT32]),
    setTokenInformation: bind(advapi32, 'SetTokenInformation', 'int', [PVOID, 'int', PVOID, 'uint32']),
    createRestrictedToken: bind(advapi32, 'CreateRestrictedToken', 'int', [
      PVOID, 'uint32', 'uint32', PVOID, 'uint32', PVOID, 'uint32', PVOID, PPVOID,
    ]),
    setEntriesInAclW: bind(advapi32, 'SetEntriesInAclW', 'uint32', ['uint32', PVOID, PVOID, PPVOID]),
    setEnvironmentVariableW: bind(kernel32, 'SetEnvironmentVariableW', 'int', ['str16', 'str16']),
    setConsoleCtrlHandler: bind(kernel32, 'SetConsoleCtrlHandler', 'int', [PVOID, 'int']),
  }))

  const helpers = {
    koffi,
    PVOID,
    allocBytes: (n) => koffi.alloc('uint8', n),
    encodeUint32: (slot, val) => koffi.encode(slot, 'uint32', val),
    ptrAddress: (ptr) => koffi.address(ptr),
    decodePtrAt: (buf, offset) => {
      const v = koffi.decode(buf, offset, PVOID)
      return win32Mod.isNullPtr(v) ? null : v
    },
    allocPtrSlot: win32Mod.allocPtrSlot,
    allocUint32: win32Mod.allocUint32,
    decodePtr: win32Mod.decodePtr,
    decodeUint32: win32Mod.decodeUint32,
    isNullPtr: win32Mod.isNullPtr,
    throwLastError: win32Mod.throwLastError,
    throwWin32: win32Mod.throwWin32,
    spawnInheritedJobProcess: win32Mod.spawnInheritedJobProcess,
    waitForProcessExit: win32Mod.waitForProcessExit,
    closeHandleChecked: win32Mod.closeHandleChecked,
  }

  return { api, helpers, aclMod }
}

function parseSid(api, h, sidText) {
  const slot = h.allocPtrSlot()
  if (api.convertStringSidToSidW(sidText, slot) === 0) {
    h.throwLastError(api, 'ConvertStringSidToSidW', sidText)
  }
  const ptr = h.decodePtr(slot)
  if (ptr === null) h.throwWin32(api, 'ConvertStringSidToSidW', api.getLastError(), `null SID for ${sidText}`)
  return ptr
}

function openCurrentProcessToken(api, h) {
  const proc = api.openProcess(ABI.PROCESS_QUERY_INFORMATION, 0, process.pid)
  if (h.isNullPtr(proc)) h.throwLastError(api, 'OpenProcess', `pid ${process.pid}`)
  const tokenSlot = h.allocPtrSlot()
  const ok = api.openProcessToken(
    proc,
    ABI.TOKEN_QUERY | ABI.TOKEN_DUPLICATE | ABI.TOKEN_ADJUST_DEFAULT | ABI.TOKEN_ASSIGN_PRIMARY,
    tokenSlot,
  )
  if (ok === 0) {
    const code = api.getLastError()
    api.closeHandle(proc)
    h.throwWin32(api, 'OpenProcessToken', code, `pid ${process.pid}`)
  }
  if (api.closeHandle(proc) === 0) h.throwLastError(api, 'CloseHandle', 'OpenProcess handle')
  const token = h.decodePtr(tokenSlot)
  if (token === null) h.throwWin32(api, 'OpenProcessToken', api.getLastError(), 'null token handle')
  return token
}

function findLogonSid(api, h, token) {
  const neededSlot = h.allocUint32()
  api.getTokenInformation(token, ABI.TokenGroups, null, 0, neededSlot)
  const needed = h.decodeUint32(neededSlot)
  if (needed < ABI.TOKEN_GROUPS_OFFSET) h.throwLastError(api, 'GetTokenInformation', 'TokenGroups size')
  const groups = Buffer.alloc(needed)
  if (api.getTokenInformation(token, ABI.TokenGroups, groups, groups.length, neededSlot) === 0) {
    h.throwLastError(api, 'GetTokenInformation', 'TokenGroups')
  }
  const count = groups.readUInt32LE(0)
  for (let i = 0; i < count; i++) {
    const sidPtr = h.decodePtrAt(groups, ABI.TOKEN_GROUPS_OFFSET + i * ABI.SID_AND_ATTRIBUTES_SIZE)
    const attrs = groups.readUInt32LE(ABI.TOKEN_GROUPS_OFFSET + i * ABI.SID_AND_ATTRIBUTES_SIZE + 8)
    const isLogon = ((attrs & ABI.SE_GROUP_LOGON_ID) >>> 0) === (ABI.SE_GROUP_LOGON_ID >>> 0)
    if (!sidPtr || !isLogon) continue
    const len = api.getLengthSid(sidPtr)
    if (len === 0) h.throwLastError(api, 'GetLengthSid', `logon group ${i}`)
    const copy = h.allocBytes(len)
    if (api.copySid(len, copy, sidPtr) === 0) h.throwLastError(api, 'CopySid', `logon group ${i}`)
    return copy
  }
  fail(`no logon SID found among ${count} token groups`)
}

function makeWellKnownSid(api, h, sidType) {
  const sid = h.allocBytes(ABI.SECURITY_MAX_SID_SIZE)
  const sizeSlot = h.allocUint32()
  h.encodeUint32(sizeSlot, ABI.SECURITY_MAX_SID_SIZE)
  if (api.createWellKnownSid(sidType, null, sid, sizeSlot) === 0) {
    h.throwLastError(api, 'CreateWellKnownSid', `type ${sidType}`)
  }
  if (api.isValidSid(sid) === 0) h.throwLastError(api, 'IsValidSid', `type ${sidType}`)
  return sid
}

function buildExplicitAccess(h, sidPtr, mode, perms) {
  const entry = Buffer.alloc(ABI.EXPLICIT_ACCESS_W_SIZE)
  entry.writeUInt32LE(perms, 0)
  entry.writeUInt32LE(mode, 4)
  entry.writeUInt32LE(ABI.SUB_CONTAINERS_AND_OBJECTS_INHERIT, 8)
  entry.writeUInt32LE(ABI.NO_MULTIPLE_TRUSTEE, 24)
  entry.writeUInt32LE(ABI.TRUSTEE_IS_SID, 28)
  entry.writeUInt32LE(ABI.TRUSTEE_IS_UNKNOWN, 32)
  entry.writeBigUInt64LE(h.ptrAddress(sidPtr), 40)
  return entry
}

function setTokenDefaultDaclGrant(api, h, token, sidPtr) {
  const neededSlot = h.allocUint32()
  api.getTokenInformation(token, ABI.TokenDefaultDacl, null, 0, neededSlot)
  const needed = h.decodeUint32(neededSlot)
  if (needed === 0) h.throwLastError(api, 'GetTokenInformation', 'TokenDefaultDacl size')
  const buf = Buffer.alloc(needed)
  if (api.getTokenInformation(token, ABI.TokenDefaultDacl, buf, buf.length, neededSlot) === 0) {
    h.throwLastError(api, 'GetTokenInformation', 'TokenDefaultDacl')
  }
  const curDacl = h.decodePtrAt(buf, 0)
  if (curDacl === null) fail('token carries no default DACL')
  const newDaclSlot = h.allocPtrSlot()
  const rc = api.setEntriesInAclW(
    1,
    buildExplicitAccess(h, sidPtr, ABI.GRANT_ACCESS, ABI.FILE_ALL_ACCESS),
    curDacl,
    newDaclSlot,
  )
  if (rc !== ABI.ERROR_SUCCESS) h.throwWin32(api, 'SetEntriesInAclW', rc, 'default DACL merge')
  const newDacl = h.decodePtr(newDaclSlot)
  if (newDacl === null) h.throwWin32(api, 'SetEntriesInAclW', rc, 'null default DACL')
  const info = Buffer.alloc(8)
  info.writeBigUInt64LE(newDacl, 0)
  if (api.setTokenInformation(token, ABI.TokenDefaultDacl, info, info.length) === 0) {
    const code = api.getLastError()
    api.localFree(newDacl)
    h.throwWin32(api, 'SetTokenInformation', code, 'TokenDefaultDacl')
  }
  api.localFree(newDacl)
}

function restrictTokenIntegrity(api, h, token, lowLabelSidPtr) {
  const sidLen = api.getLengthSid(lowLabelSidPtr)
  if (sidLen === 0) h.throwLastError(api, 'GetLengthSid', 'Low integrity label SID')
  const info = Buffer.alloc(ABI.TOKEN_MANDATORY_LABEL_SIZE + sidLen)
  info.writeBigUInt64LE(h.ptrAddress(lowLabelSidPtr), 0)
  info.writeUInt32LE(ABI.SE_GROUP_INTEGRITY, 8)
  if (api.setTokenInformation(token, ABI.TokenIntegrityLevel, info, info.length) === 0) {
    h.throwLastError(api, 'SetTokenInformation', 'TokenIntegrityLevel (Low)')
  }
}

function createMultiRootRestrictedToken(api, h, currentToken, logonSid, worldSid, writeSidPtrs, mode) {
  const list = mode === 'read-only'
    ? [logonSid, worldSid]
    : (writeSidPtrs.length === 0
      ? fail('workspace-write requires at least one write SID')
      : [logonSid, worldSid, ...writeSidPtrs])
  const packed = Buffer.alloc(ABI.SID_AND_ATTRIBUTES_SIZE * list.length)
  for (let i = 0; i < list.length; i++) {
    packed.writeBigUInt64LE(h.ptrAddress(list[i]), ABI.SID_AND_ATTRIBUTES_SIZE * i)
  }
  const tokenSlot = h.allocPtrSlot()
  const ok = api.createRestrictedToken(
    currentToken,
    ABI.DISABLE_MAX_PRIVILEGE | ABI.WRITE_RESTRICTED,
    0, null,
    0, null,
    list.length,
    packed,
    tokenSlot,
  )
  if (ok === 0) h.throwLastError(api, 'CreateRestrictedToken', `restricting SIDs: ${list.length}`)
  const newToken = h.decodePtr(tokenSlot)
  if (newToken === null) h.throwWin32(api, 'CreateRestrictedToken', api.getLastError(), 'null restricted token')
  return newToken
}

async function main() {
  const parsed = parseArgs(process.argv.slice(2))
  requireDirectory('--workspace', parsed.workspace)
  requireDirectory('--temp', parsed.temp)

  const targetDirs = parsed.writableDirs.length > 0 ? parsed.writableDirs : [parsed.workspace]
  for (const dir of targetDirs) {
    requireDirectory('--writable-dir', dir)
  }

  const seamManaged = parsed.writeSids.length > 0 || parsed.tempWriteSid !== undefined
  if (parsed.mode === 'read-only' && (seamManaged || parsed.writableDirs.length)) {
    fail('read-only does not accept --writable-dir, --write-sid or --temp-write-sid')
  }
  if (parsed.mode === 'workspace-write' && seamManaged) {
    if (parsed.writeSids.length !== targetDirs.length || !parsed.tempWriteSid) {
      fail('workspace-write seam mode requires one --write-sid per --writable-dir plus --temp-write-sid')
    }
  }

  const { api, helpers: h, aclMod } = await loadWin32Api(parsed.installAnchor)
  const { AclWriteGrant, assertTempRootOutsideWorkspace, tempWriteSid, workspaceWriteSid } = aclMod

  if (parsed.mode === 'workspace-write') {
    for (const dir of targetDirs) {
      assertTempRootOutsideWorkspace(dir, parsed.temp)
    }
  }

  if (api.setConsoleCtrlHandler(null, 1) === 0) {
    fail(`SetConsoleCtrlHandler failed (Win32 ${api.getLastError()})`)
  }

  let ownedTempDir
  let ownedTempGrant
  const ownedStandingGrants = []
  let currentToken = null
  let restrictedToken = null
  const localFreedSids = []

  try {
    let privateTempDir = null
    let privateTempSidStr
    const resolvedWriteSidStrs = []

    if (parsed.mode === 'workspace-write') {
      for (let i = 0; i < targetDirs.length; i++) {
        const dir = path.resolve(targetDirs[i])
        const expectedSid = workspaceWriteSid(dir)
        if (seamManaged) {
          if (parsed.writeSids[i] !== expectedSid) {
            fail(`--write-sid[${i}] does not match --writable-dir: ${dir}`)
          }
        } else {
          // agentless 模式：由 runner 自行物化 standing ACE
          const g = AclWriteGrant.create(expectedSid)
          ownedStandingGrants.push(g)
          g.add(dir, true)
        }
        resolvedWriteSidStrs.push(expectedSid)
      }

      if (seamManaged) {
        privateTempDir = path.resolve(parsed.temp)
        privateTempSidStr = tempWriteSid(privateTempDir)
        if (parsed.tempWriteSid !== privateTempSidStr) {
          fail('--temp-write-sid does not match --temp')
        }
      } else {
        ownedTempDir = fs.mkdtempSync(path.join(parsed.temp, 'dsh-'))
        privateTempDir = ownedTempDir
        privateTempSidStr = tempWriteSid(privateTempDir)
        ownedTempGrant = AclWriteGrant.create(privateTempSidStr)
        ownedTempGrant.add(privateTempDir)
      }
    }

    currentToken = openCurrentProcessToken(api, h)
    const logonSid = findLogonSid(api, h, currentToken)
    const worldSid = makeWellKnownSid(api, h, ABI.WinWorldSid)
    const lowLabelSid = makeWellKnownSid(api, h, ABI.WinLowLabelSid)

    const writeSidPtrs = []
    let tempSidPtr = null
    if (parsed.mode === 'workspace-write') {
      for (const sidStr of resolvedWriteSidStrs) {
        const ptr = parseSid(api, h, sidStr)
        localFreedSids.push(ptr)
        writeSidPtrs.push(ptr)
      }
      if (privateTempSidStr) {
        tempSidPtr = parseSid(api, h, privateTempSidStr)
        localFreedSids.push(tempSidPtr)
        writeSidPtrs.push(tempSidPtr)
      }
    }

    restrictedToken = createMultiRootRestrictedToken(
      api, h, currentToken, logonSid, worldSid, writeSidPtrs, parsed.mode,
    )
    restrictTokenIntegrity(api, h, restrictedToken, lowLabelSid)
    // 让受限子进程新建匿名管道等默认对象通过 pass-2 校验
    setTokenDefaultDaclGrant(
      api, h, restrictedToken,
      parsed.mode === 'workspace-write' ? (tempSidPtr || writeSidPtrs[0]) : worldSid,
    )

    if (privateTempDir !== null) {
      if (api.setEnvironmentVariableW('TMP', privateTempDir) === 0) {
        fail(`SetEnvironmentVariableW TMP failed (Win32 ${api.getLastError()})`)
      }
      if (api.setEnvironmentVariableW('TEMP', privateTempDir) === 0) {
        fail(`SetEnvironmentVariableW TEMP failed (Win32 ${api.getLastError()})`)
      }
    }

    const spawned = h.spawnInheritedJobProcess(api, {
      command: parsed.command,
      args: parsed.args,
      cwd: process.cwd(),
      token: restrictedToken,
      ...(process.env[SUBPROCESS_CONTROL_ENV] === 'pipe' ? { controlFileDescriptor: SUBPROCESS_CONTROL_FD } : {}),
    })
    if (process.env[SUBPROCESS_CONTROL_ENV] === 'pipe') {
      try {
        fs.closeSync(SUBPROCESS_CONTROL_FD)
      } catch {
        // 忽略已关闭
      }
    }
    const exitCode = h.waitForProcessExit(api, spawned.process)
    try {
      h.closeHandleChecked(api, spawned.job, 'JobObject')
    } catch {
      // 忽略 Job 关闭尾差
    }
    return exitCode
  } finally {
    if (restrictedToken !== null) {
      try { api.closeHandle(restrictedToken) } catch {}
    }
    if (currentToken !== null) {
      try { api.closeHandle(currentToken) } catch {}
    }
    for (const ptr of localFreedSids) {
      try { api.localFree(ptr) } catch {}
    }
    for (const g of ownedStandingGrants) {
      try { g.dispose() } catch {}
    }
    if (ownedTempGrant) {
      try { ownedTempGrant.dispose() } catch {}
    }
    if (ownedTempDir) {
      try { safeRemoveDir(ownedTempDir) } catch {}
    }
  }
}

main().then(
  (exitCode) => {
    process.exitCode = exitCode
  },
  (err) => {
    if (!(err instanceof RunnerFailure)) {
      process.stderr.write(`${RUNNER_SIGNATURE}: ${err instanceof Error ? err.message : String(err)}\n`)
    }
    process.exitCode = RUNNER_FAILURE_EXIT
  },
)
