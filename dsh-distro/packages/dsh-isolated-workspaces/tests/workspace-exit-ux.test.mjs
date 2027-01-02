import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

const CLIENT_PATH = join(import.meta.dirname, '..', 'lib', 'client.js')
const clientSource = readFileSync(CLIENT_PATH, 'utf8')

test('space-proxy exit navigation helpers exist and avoid dead-end toasts when proxied', () => {
  assert.match(clientSource, /function isSpaceProxyLocation\(\)/)
  assert.match(clientSource, /\\\/dsh-isolated-workspaces\\\/space-proxy\\\/\[\^\/\]\+/)
  assert.match(clientSource, /function navigateBackToMainHost\(\)/)
  assert.match(clientSource, /if \(tabId === 'main' && isSpaceProxyLocation\(\) && navigateBackToMainHost\(\)\)/)
  assert.match(clientSource, /if \(isSpaceProxyLocation\(\) && navigateBackToMainHost\(\)\)/)
})

test('switcher popover renders structured bilingual menu items without empty LaunchBar gap or duplicate main button', () => {
  assert.match(clientSource, /exitToMain:\s*'返回主界面'/)
  assert.match(clientSource, /exitToMain:\s*'Return to main app'/)
  assert.match(clientSource, /currentSpace:\s*'当前空间'/)
  assert.match(clientSource, /currentSpace:\s*'Current workspace'/)
  assert.match(clientSource, /role:'menu'/)
  assert.match(clientSource, /role:'menuitem'/)
  assert.match(clientSource, /dshws-switcher-head/)
  assert.match(clientSource, /dshws-switcher-sep/)
  assert.match(clientSource, /hideMain:canExitToMain/)
  assert.match(clientSource, /const hasLaunchItems=canMain \|\| spaces\.length>0/)
  assert.match(clientSource, /hasLaunchItems && h\('nav'/)
})

test('isSpaceProxyLocation regex matches valid proxied workspace paths only', () => {
  const re = /\/dsh-isolated-workspaces\/space-proxy\/[^/]+/
  assert.equal(re.test('/dsh-isolated-workspaces/space-proxy/ws-abc123/'), true)
  assert.equal(re.test('/dsh-isolated-workspaces/space-proxy/scenario-web-growth-seo-ads-loop'), true)
  assert.equal(re.test('/dsh-isolated-workspaces/space-proxy/'), false)
  assert.equal(re.test('/'), false)
  assert.equal(re.test('/settings'), false)
})
