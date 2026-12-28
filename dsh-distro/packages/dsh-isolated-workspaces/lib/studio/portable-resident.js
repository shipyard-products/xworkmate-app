import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { directory, portableRoot, residentPath } from './portable-guard.js'
import { bindings, check, digest, readJson, regular, writeNew } from './portable-files.js'

export function residentState(home, id) {
  const file = residentPath(home, id)
  if (!directory(path.dirname(file)) || !fs.lstatSync(file, {throwIfNoEntry:false})) return 'none'
  return fs.lstatSync(file+'.claim', {throwIfNoEntry:false}) ? 'claimed' : 'reserved'
}

export function inspectResident(home, space) {
  const { id, isolationOptions: options } = space
  portableRoot(home, id)
  check(!space.archived, 'Active workspace required')
  check(space.isolationMode === 'isolated' && options?.credentialsPolicy === 'isolated-snapshot' &&
    options.physicalCopyAssets === true && !space.sharedPluginData?.length,
    '需要隔离模式、独立凭据、物理副本且无共享数据 / Isolated assets and credentials required')
  const roots = bindings(home, space)
  check(roots.every(Boolean), 'Invalid bound directory')
  const spaceHome = path.join(home, 'workspaces', id)
  const profile = path.join(spaceHome, 'profiles', 'web')
  const manifest = readJson(path.join(profile, 'manifest.json'))
  const expected = [manifest.primaryCanonical, ...(manifest.extraCanonical || [])]
  check(manifest.spaceId === id && !manifest.safeMode && manifest.isolationMode === 'isolated' &&
    manifest.isolationOptions?.credentialsPolicy === 'isolated-snapshot' && manifest.isolationOptions.physicalCopyAssets === true &&
    expected.length === roots.length && roots.every(({dir},i) => expected[i] && !path.relative(dir,expected[i])),
    '请先在大厅正常启动并停止一次 / Refresh the isolated profile first')
  for (const dir of ['.agents','storages','sessions','plugin-data']) directory(path.join(spaceHome,dir))
  const files = ['package.json','cordis.patch.yml'].map(name => {
    const stat = regular(path.join(profile,name), 16*1024*1024)
    return [stat.size,stat.mtimeMs,stat.ino]
  })
  const stamp = digest(JSON.stringify([id, space.updatedAt, roots, manifest.generatedAt, files]))
  return { spaceHome, stamp, cwd: roots[0].dir }
}

export function launcher(home, id) {
  const script = fileURLToPath(new URL('../../tools/studio-resident.mjs', import.meta.url))
  const quote = arg => "'" + arg.replaceAll("'", process.platform === 'win32' ? "''" : "'\\''") + "'"
  return `node ${quote(script)} ${quote(home)} ${quote(id)} --run`
}

export function reserve(home, space) {
  const {stamp} = inspectResident(home, space)
  const file = residentPath(home, space.id)
  directory(path.dirname(file), true)
  check(!fs.lstatSync(file+'.claim',{throwIfNoEntry:false}), 'Outstanding terminal claim')
  writeNew(file, JSON.stringify({ schema:1, id:space.id, host:process.pid, stamp, lease:randomUUID() }))
}

// Cancel and claim contend for the same exclusive slot; never delete an active
// terminal's reservation or adopt an existing process (including after a crash).
export function claim(home, id) {
  const file = residentPath(home, id)
  const reservation = readJson(file, 4096)
  check(reservation?.schema === 1 && reservation.id === id && Number.isSafeInteger(reservation.host) && reservation.host > 0 &&
    typeof reservation.lease === 'string', 'Invalid reservation')
  const slot = file + '.claim'
  const marker = randomUUID()
  writeNew(slot, JSON.stringify(marker))
  const release = (close = false) => {
    check(readJson(slot,4096) === marker, 'Claim changed')
    if (close) {
      check(readJson(file,4096).lease === reservation.lease, 'Lease changed')
      fs.unlinkSync(file)
    }
    fs.unlinkSync(slot)
  }
  try { check(readJson(file,4096).lease === reservation.lease, 'Lease changed') }
  catch (error) { release(); throw error }
  return { reservation, release }
}
