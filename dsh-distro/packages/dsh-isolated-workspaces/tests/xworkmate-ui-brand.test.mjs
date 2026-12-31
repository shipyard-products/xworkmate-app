import assert from 'node:assert/strict'
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { generateSpaceProfile, readSpaceExclusivePlugins } from '../lib/generator.js'
import { assertNoTenantLinkSpecs } from '../lib/tenant-workspace.js'

function createFakeBundle(root, name) {
  const uiDir = join(root, name)
  mkdirSync(join(uiDir, 'lib'), { recursive: true })
  writeFileSync(join(uiDir, 'package.json'), JSON.stringify({
    name: '@ai-workspace-lab/' + name,
    version: '1.2.0',
    dsh: { bundle: { patch: './cordis.patch.yml' } },
  }, null, 2))
  writeFileSync(join(uiDir, 'cordis.patch.yml'), '- id: ui-brand-official\n  disabled: true\n')
  writeFileSync(join(uiDir, 'lib', 'index.js'), 'export function apply() {}\n')
  writeFileSync(join(uiDir, 'lib', 'client.js'), 'export function apply() {}\n')
  return uiDir
}

test('generateSpaceProfile mounts @ai-workspace-lab/xworkmate-ui in normal mode, omits it in safeMode, and keeps user link: specs blocked in tenant mode', () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-xworkmate-brand-'))
  try {
    const mainHome = join(root, 'main-home')
    const primaryDir = join(root, 'workspace-src')
    mkdirSync(join(mainHome, 'profiles', 'web'), { recursive: true })
    mkdirSync(primaryDir, { recursive: true })
    writeFileSync(join(mainHome, 'profiles', 'web', 'package.json'), JSON.stringify({
      name: 'dsh-main',
      dependencies: {},
      dsh: { profile: { bundles: [] } },
    }, null, 2))

    const xworkmateUiRoot = createFakeBundle(root, 'xworkmate-ui')
    const xworkmateAccountRoot = createFakeBundle(root, 'dsh-xworkmate-account')
    const accountBundle = '@ai-workspace-lab/dsh-xworkmate-account'
    const space = {
      id: 'default-workspace',
      name: '默认工作空间',
      primaryDir,
      plugins: [],
      allowedSkills: [],
    }

    // 1. Normal mode auto-mounts sibling @ai-workspace-lab/xworkmate-ui
    const res = generateSpaceProfile({
      space,
      mainHome,
      xworkmateUiRoot,
      xworkmateAccountRoot,
      createSnapshot: false,
    })
    const pkgPath = join(res.profileDir, 'package.json')
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'))
    assert.ok(pkg.dsh.profile.bundles.includes('@ai-workspace-lab/xworkmate-ui'))
    assert.equal(
      pkg.dependencies['@ai-workspace-lab/xworkmate-ui'],
      `link:${realpathSync.native(xworkmateUiRoot).replace(/\\/g, '/')}`,
    )
    assert.ok(pkg.dsh.profile.bundles.includes(accountBundle))
    assert.equal(realpathSync.native(join(res.profileDir, 'node_modules', accountBundle)), realpathSync.native(xworkmateAccountRoot))
    const linkPath = join(res.profileDir, 'node_modules', '@ai-workspace-lab', 'xworkmate-ui')
    assert.ok(lstatSync(linkPath).isSymbolicLink())
    assert.equal(realpathSync.native(linkPath), realpathSync.native(xworkmateUiRoot))

    // Not reported as a user-installed exclusive plugin
    const exclusive = readSpaceExclusivePlugins({ mainHome, spaceId: space.id })
    assert.equal(exclusive.some((p) => p.name === '@ai-workspace-lab/xworkmate-ui'), false)

    // 2. safeMode omits @ai-workspace-lab/xworkmate-ui
    const safeRes = generateSpaceProfile({
      space,
      mainHome,
      xworkmateUiRoot,
      xworkmateAccountRoot,
      safeMode: true,
      createSnapshot: false,
    })
    const safePkg = JSON.parse(readFileSync(join(safeRes.profileDir, 'package.json'), 'utf8'))
    assert.equal(safePkg.dsh.profile.bundles.includes('@ai-workspace-lab/xworkmate-ui'), false)
    assert.equal(safePkg.dependencies['@ai-workspace-lab/xworkmate-ui'], undefined)

    assert.equal(safePkg.dsh.profile.bundles.includes(accountBundle), false)
    assert.equal(safePkg.dependencies[accountBundle], undefined)

    // 3. Tenant link: guard remains strictly enforced for user-supplied exclusivePlugins
    assert.throws(
      () => assertNoTenantLinkSpecs(
        { exclusivePlugins: [{ name: 'evil-plugin', spec: 'link:/etc/passwd' }] },
        { enforceRoot: true },
      ),
      /link_spec_forbidden|link:/i,
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
