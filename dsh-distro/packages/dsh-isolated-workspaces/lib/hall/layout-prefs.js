/** Space Host only. The authenticated route supplies the home, never the request. */
import fs from 'node:fs'
import path from 'node:path'
import { writeJsonAtomic } from '../fs-utils.js'
import { pickLayoutPrefs } from './layout-prefs.client.js'

function readPrefs(home) {
  if (typeof home !== 'string' || !path.isAbsolute(home) || home.split(/[\\/]/).includes('..')) throw Error()
  const root = path.resolve(home)
  if (root === path.parse(root).root) throw Error()
  // Do not follow a redirected workspaces directory, workspace, or preferences file.
  for (const dir of [path.dirname(root), root]) {
    const st = fs.lstatSync(dir)
    if (st.isSymbolicLink() || !st.isDirectory()) throw Error()
  }
  const file = path.join(root, 'layout-prefs.json')
  const st = fs.lstatSync(file, { throwIfNoEntry: false })
  if (!st) return { file, prefs: {} }
  if (!st.isFile() || st.nlink !== 1 || st.size > 512) throw Error()
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'))
  if (saved?.schema !== 1) throw Error()
  return { file, prefs: pickLayoutPrefs(saved) }
}

export async function serveLayoutPrefs({ req, res, spaceHome, readJsonBody, sendJson }) {
  const fail = status => sendJson(res, status, { ok: false })
  if (!['GET', 'POST'].includes(req.method)) return fail(405)
  const headers = req.headers || {}
  if (headers['sec-fetch-site'] && headers['sec-fetch-site'] !== 'same-origin') return fail(403)
  if (headers.origin && headers.origin !== `http${req.socket?.encrypted ? 's' : ''}://${headers.host}`) return fail(403)
  let patch
  if (req.method === 'POST') {
    if (!/^application\/json(?:;|$)/i.test(headers['content-type'] || '')) return fail(415)
    if (Number(headers['content-length']) > 512) return fail(413)
    try {
      const body = await readJsonBody(req)
      patch = pickLayoutPrefs(body)
      const count = Object.keys(patch).length
      if (!count || count !== Object.keys(body).length) return fail(400)
    } catch { return fail(400) }
  }
  try {
    // Synchronous merge after body parsing: simultaneous views can edit different axes.
    const { file, prefs } = readPrefs(spaceHome)
    if (patch && Object.keys(patch).some(key => patch[key] !== prefs[key])) {
      Object.assign(prefs, patch)
      writeJsonAtomic(file, { schema: 1, ...prefs })
    }
    return sendJson(res, 200, { ok: true, prefs })
  } catch { return fail(500) } // Never expose paths or echo corrupt file contents.
}
