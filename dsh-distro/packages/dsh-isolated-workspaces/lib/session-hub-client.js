import fs from 'node:fs'
import { localizeHub } from './hub-locale.js'

// Export the vendored classic factory locally. No eval and no second registration on the global loader.
export function serveHubClient(res) {
  const js = fs.readFileSync(new URL('../vendor/session-hub/lib/client.js', import.meta.url), 'utf8')
  if (!js.includes('const loader=window.__ModuleLoader__')) throw Error('Session Hub client format changed / 会话中枢客户端格式已变化')
  const module = 'let entry; const local={load:e=>{entry=e}};\n' +
    localizeHub(js).replace('const loader=window.__ModuleLoader__', 'const loader=local') + '\nexport default entry.factory;\n'
  res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' })
  res.end(module)
}
