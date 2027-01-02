import assert from 'node:assert/strict'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import {
  buildDshSpawnArgs,
  buildDshSpawnEnv,
  canViewPlugin,
  ensureProfileBootReady,
  ensureSafeModeProfile,
  filterPluginsByRole,
  loadEditionConfig,
  normalizeUserRole,
  parseArgs,
  resolveProfilePatchFiles,
  resolveRuntimeEdition,
  syncProfileAllowBuilds,
  syncProfileNodeModules,
  syncProfilePackageJson,
} from '../dist/host.mjs'

function createTempDir(prefix) {
  return mkdtempSync(join(tmpdir(), prefix))
}

function createFakeRuntime(rootDir) {
  const runtimeDir = join(rootDir, 'dsh-runtime')
  const bundledProfileDir = join(runtimeDir, 'profile')
  const bundledNodeModules = join(bundledProfileDir, 'node_modules')
  const pkgBrandDir = join(runtimeDir, 'packages', 'xworkmate-ui')
  const pkgAccountDir = join(runtimeDir, 'packages', 'dsh-xworkmate-account')

  mkdirSync(pkgBrandDir, { recursive: true })
  mkdirSync(pkgAccountDir, { recursive: true })
  mkdirSync(join(bundledNodeModules, '@ai-workspace-lab'), { recursive: true })
  mkdirSync(join(bundledNodeModules, '@deepseek-ai', 'dsh'), { recursive: true })
  mkdirSync(join(bundledNodeModules, '.bin'), { recursive: true })
  writeFileSync(join(bundledNodeModules, '.bin', 'dsh'), '#!/usr/bin/env sh\necho dsh\n', {
    mode: 0o755,
  })

  writeFileSync(
    join(pkgBrandDir, 'package.json'),
    JSON.stringify({ name: '@ai-workspace-lab/xworkmate-ui', version: '1.2.0' }, null, 2),
  )
  writeFileSync(
    join(pkgAccountDir, 'package.json'),
    JSON.stringify({ name: '@ai-workspace-lab/dsh-xworkmate-account', version: '0.1.0' }, null, 2),
  )

  symlinkSync(
    pkgBrandDir,
    join(bundledNodeModules, '@ai-workspace-lab', 'xworkmate-ui'),
    'dir',
  )
  symlinkSync(
    pkgAccountDir,
    join(bundledNodeModules, '@ai-workspace-lab', 'dsh-xworkmate-account'),
    'dir',
  )

  writeFileSync(
    join(bundledProfileDir, 'package.json'),
    JSON.stringify(
      {
        name: 'xworkmate-distro-profile',
        private: true,
        dependencies: {
          '@deepseek-ai/dsh': '0.3.0-rc.1',
          '@ai-workspace-lab/xworkmate-ui': 'workspace:*',
          '@ai-workspace-lab/dsh-xworkmate-account': 'workspace:*',
        },
        dsh: {
          profile: {
            bundles: [
              '@ai-workspace-lab/xworkmate-ui',
              '@ai-workspace-lab/dsh-xworkmate-account',
            ],
          },
        },
      },
      null,
      2,
    ),
  )
  writeFileSync(join(bundledProfileDir, 'cordis.yml'), '[]\n')
  writeFileSync(join(bundledProfileDir, 'cordis.patch.yml'), '[]\n')
  writeFileSync(join(bundledProfileDir, 'compatibility.json'), '{}\n')
  writeFileSync(
    join(runtimeDir, 'pnpm-workspace.yaml'),
    [
      'packages:',
      '  - "packages/*"',
      '  - "profile"',
      '',
      'allowBuilds:',
      '  "@deepseek-ai/dsh-subprocess-local": true',
      '  esbuild: true',
      '  koffi: true',
      '  node-pty: true',
      '  protobufjs: false',
      '',
    ].join('\n'),
  )

  return {
    runtimeDir,
    bundledProfileDir,
    bundledNodeModules,
    pkgBrandDir,
    pkgAccountDir,
  }
}

test('syncProfilePackageJson rewrites workspace:* specs to link:<realpath> on fresh profile', () => {
  const root = createTempDir('xworkmate-host-test-')
  try {
    const { bundledProfileDir, bundledNodeModules, pkgBrandDir, pkgAccountDir } =
      createFakeRuntime(root)
    const targetPkgPath = join(root, 'target-profile', 'package.json')
    mkdirSync(join(root, 'target-profile'), { recursive: true })

    syncProfilePackageJson(
      join(bundledProfileDir, 'package.json'),
      targetPkgPath,
      bundledNodeModules,
    )

    const written = JSON.parse(readFileSync(targetPkgPath, 'utf8'))
    assert.equal(written.dependencies['@deepseek-ai/dsh'], '0.3.0-rc.1')
    assert.equal(
      written.dependencies['@ai-workspace-lab/xworkmate-ui'],
      `link:${realpathSync(pkgBrandDir).replaceAll('\\', '/')}`,
    )
    assert.equal(
      written.dependencies['@ai-workspace-lab/dsh-xworkmate-account'],
      `link:${realpathSync(pkgAccountDir).replaceAll('\\', '/')}`,
    )
    for (const [name, spec] of Object.entries(written.dependencies)) {
      assert.ok(
        !String(spec).startsWith('workspace:'),
        `Expected no workspace: specifier for ${name}, got ${spec}`,
      )
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('syncProfilePackageJson preserves user plugins and refreshes bundled link paths', () => {
  const root = createTempDir('xworkmate-host-test-')
  try {
    const { bundledProfileDir, bundledNodeModules, pkgBrandDir, pkgAccountDir } =
      createFakeRuntime(root)
    const targetDir = join(root, 'target-profile')
    mkdirSync(targetDir, { recursive: true })
    const targetPkgPath = join(targetDir, 'package.json')

    writeFileSync(
      targetPkgPath,
      JSON.stringify(
        {
          name: 'xworkmate-distro-profile',
          private: true,
          dependencies: {
            '@deepseek-ai/dsh': '0.3.0-rc.1',
            '@ai-workspace-lab/xworkmate-ui': 'workspace:*',
            '@ai-workspace-lab/dsh-xworkmate-account': 'link:/old/location/dsh-xworkmate-account',
            'dsh-mobile-plugin': '0.5.159',
          },
          dsh: {
            profile: {
              bundles: [
                '@ai-workspace-lab/xworkmate-ui',
                'dsh-mobile-plugin',
              ],
            },
          },
        },
        null,
        2,
      ),
    )

    syncProfilePackageJson(
      join(bundledProfileDir, 'package.json'),
      targetPkgPath,
      bundledNodeModules,
    )

    const written = JSON.parse(readFileSync(targetPkgPath, 'utf8'))
    assert.equal(written.dependencies['dsh-mobile-plugin'], '0.5.159')
    assert.equal(
      written.dependencies['@ai-workspace-lab/xworkmate-ui'],
      `link:${realpathSync(pkgBrandDir).replaceAll('\\', '/')}`,
    )
    assert.equal(
      written.dependencies['@ai-workspace-lab/dsh-xworkmate-account'],
      `link:${realpathSync(pkgAccountDir).replaceAll('\\', '/')}`,
    )
    assert.ok(written.dsh.profile.bundles.includes('dsh-mobile-plugin'))
    assert.ok(written.dsh.profile.bundles.includes('@ai-workspace-lab/dsh-xworkmate-account'))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('syncProfilePackageJson strips retired bundled plugins from existing user profiles', () => {
  const root = createTempDir('xworkmate-host-test-')
  try {
    const { bundledProfileDir, bundledNodeModules } = createFakeRuntime(root)
    const targetDir = join(root, 'target-profile')
    mkdirSync(targetDir, { recursive: true })
    const targetPkgPath = join(targetDir, 'package.json')

    writeFileSync(
      targetPkgPath,
      JSON.stringify(
        {
          name: 'xworkmate-distro-profile',
          private: true,
          dependencies: {
            '@deepseek-ai/dsh': '0.3.0-rc.1',
            '@deepseek-ai/dsh-cua-bundle': '0.3.0-rc.1',
            'ds-harness-remote': '0.6.12',
            'user-custom-plugin': '1.0.0',
          },
          dsh: {
            profile: {
              bundles: [
                '@deepseek-ai/dsh-cua-bundle',
                'ds-harness-remote',
                'user-custom-plugin',
              ],
            },
          },
        },
        null,
        2,
      ),
    )

    syncProfilePackageJson(
      join(bundledProfileDir, 'package.json'),
      targetPkgPath,
      bundledNodeModules,
    )

    const written = JSON.parse(readFileSync(targetPkgPath, 'utf8'))
    assert.equal(written.dependencies['@deepseek-ai/dsh-cua-bundle'], undefined)
    assert.ok(!written.dsh.profile.bundles.includes('@deepseek-ai/dsh-cua-bundle'))
    assert.equal(written.dependencies['ds-harness-remote'], undefined)
    assert.ok(!written.dsh.profile.bundles.includes('ds-harness-remote'))
    assert.equal(written.dependencies['user-custom-plugin'], '1.0.0')
    assert.ok(written.dsh.profile.bundles.includes('user-custom-plugin'))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('syncProfileAllowBuilds seeds bundled build approvals and preserves user settings', () => {
  const root = createTempDir('xworkmate-host-test-')
  try {
    const { runtimeDir } = createFakeRuntime(root)
    const sourceYaml = join(runtimeDir, 'pnpm-workspace.yaml')
    const targetYaml = join(root, 'target-profile', 'pnpm-workspace.yaml')
    mkdirSync(join(root, 'target-profile'), { recursive: true })

    // 1. Fresh profile: creates allowBuilds without copying monorepo packages list.
    syncProfileAllowBuilds(sourceYaml, targetYaml)
    assert.ok(existsSync(targetYaml))
    const freshText = readFileSync(targetYaml, 'utf8')
    assert.ok(!freshText.includes('packages:'), 'must not copy monorepo packages: list into profile')
    assert.match(freshText, /["']?@deepseek-ai\/dsh-subprocess-local["']?:\s*true/)
    assert.match(freshText, /node-pty:\s*true/)
    assert.match(freshText, /protobufjs:\s*false/)

    // 2. Existing profile with user decision + undecided bundled build + minimumReleaseAgeExclude.
    writeFileSync(
      targetYaml,
      [
        'allowBuilds:',
        "  '@deepseek-ai/dsh-subprocess-local': set this to true or false",
        '  koffi: false',
        '  custom-plugin-native: true',
        'minimumReleaseAgeExclude:',
        '  - dsh-mobile-plugin@0.5.159',
        '',
      ].join('\n'),
    )

    syncProfileAllowBuilds(sourceYaml, targetYaml)
    const mergedText = readFileSync(targetYaml, 'utf8')
    assert.match(mergedText, /["']?@deepseek-ai\/dsh-subprocess-local["']?:\s*true/)
    assert.match(mergedText, /koffi:\s*false/, 'must preserve explicit user false decision')
    assert.match(mergedText, /custom-plugin-native:\s*true/, 'must preserve user-added allowBuilds')
    assert.match(mergedText, /node-pty:\s*true/, 'must seed missing bundled allowBuilds')
    assert.match(mergedText, /minimumReleaseAgeExclude:\n\s+- dsh-mobile-plugin@0\.5\.159/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('ensureProfileBootReady prepares runnable profile without workspace:* specifiers', () => {
  const root = createTempDir('xworkmate-host-test-')
  try {
    const { runtimeDir } = createFakeRuntime(root)
    const dshHome = join(root, 'dsh-home')

    const profileDir = ensureProfileBootReady(dshHome, 'xworkmate-distro', runtimeDir)
    const pkg = JSON.parse(readFileSync(join(profileDir, 'package.json'), 'utf8'))
    assert.ok(pkg.dependencies['@ai-workspace-lab/xworkmate-ui'].startsWith('link:'))
    assert.ok(existsSync(join(profileDir, 'pnpm-workspace.yaml')))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('syncProfileNodeModules creates real .bin dir and replaces existing .bin symlink without mutating bundled .bin', () => {
  const root = createTempDir('xworkmate-host-test-')
  try {
    const { bundledNodeModules } = createFakeRuntime(root)
    const targetNodeModules = join(root, 'target-profile', 'node_modules')
    mkdirSync(targetNodeModules, { recursive: true })

    // Legacy symlinked .bin pointing back into bundledNodeModules/.bin.
    const bundledBinDir = join(bundledNodeModules, '.bin')
    const targetBinDir = join(targetNodeModules, '.bin')
    symlinkSync(bundledBinDir, targetBinDir, 'dir')
    assert.ok(lstatSync(targetBinDir).isSymbolicLink())

    syncProfileNodeModules(bundledNodeModules, targetNodeModules)

    const targetBinStat = lstatSync(targetBinDir)
    assert.ok(targetBinStat.isDirectory(), '.bin must be a real directory')
    assert.ok(!targetBinStat.isSymbolicLink(), '.bin must never be a symlink')
    assert.ok(existsSync(join(targetBinDir, 'dsh')), 'bundled shim must be copied into target .bin')
    assert.ok(!lstatSync(join(targetBinDir, 'dsh')).isSymbolicLink())

    // Writing a user-installed shim in target .bin must not write back to bundledNodeModules/.bin.
    writeFileSync(join(targetBinDir, 'user-plugin-cli'), '#!/usr/bin/env sh\n', { mode: 0o755 })
    assert.ok(!existsSync(join(bundledBinDir, 'user-plugin-cli')))

    // Re-syncing preserves existing user shim in .bin.
    syncProfileNodeModules(bundledNodeModules, targetNodeModules)
    assert.ok(existsSync(join(targetBinDir, 'user-plugin-cli')))
    assert.ok(existsSync(join(targetBinDir, 'dsh')))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('parseArgs supports --safe-mode and DSH_SAFE_MODE env, and buildDshSpawnArgs configures safe mode and header size', () => {
  const prevSafeMode = process.env.DSH_SAFE_MODE
  try {
    delete process.env.DSH_SAFE_MODE
    const normalOpts = parseArgs(['--host', '127.0.0.1', '--port', '19387', '--profile', 'xworkmate-distro'])
    assert.equal(normalOpts.safeMode, false)

    const cliSafeOpts = parseArgs(['--profile', 'xworkmate-distro', '--safe-mode'])
    assert.equal(cliSafeOpts.safeMode, true)

    process.env.DSH_SAFE_MODE = '1'
    assert.equal(parseArgs([]).safeMode, true)

    process.env.DSH_SAFE_MODE = 'true'
    assert.equal(parseArgs([]).safeMode, true)

    process.env.DSH_SAFE_MODE = '0'
    assert.equal(parseArgs([]).safeMode, false)

    const dshBin = '/app/profile/node_modules/@deepseek-ai/dsh/lib/bin.js'
    const normalArgs = buildDshSpawnArgs(normalOpts, dshBin)
    assert.deepEqual(normalArgs, [
      '--max-http-header-size=131072',
      dshBin,
      '--profile',
      'xworkmate-distro',
      '--no-open',
      '--host',
      '127.0.0.1',
      '--port',
      '19387',
    ])

    const safeArgs = buildDshSpawnArgs(cliSafeOpts, dshBin)
    assert.deepEqual(safeArgs, [
      '--max-http-header-size=131072',
      dshBin,
      '--profile',
      'xworkmate-distro-safe',
      '--no-open',
      '--host',
      '127.0.0.1',
      '--port',
      '19387',
    ])
  } finally {
    if (prevSafeMode === undefined) {
      delete process.env.DSH_SAFE_MODE
    } else {
      process.env.DSH_SAFE_MODE = prevSafeMode
    }
  }
})

test('ensureSafeModeProfile creates isolated safe profile with empty cordis.patch.yml without touching regular profile', () => {
  const root = createTempDir('xworkmate-host-test-')
  try {
    const { runtimeDir, pkgBrandDir } = createFakeRuntime(root)
    const dshHome = join(root, 'dsh-home')
    const regularProfileDir = join(dshHome, 'profiles', 'xworkmate-distro')
    mkdirSync(regularProfileDir, { recursive: true })

    const customPkgJson = JSON.stringify({
      name: 'xworkmate-distro-profile',
      dependencies: {
        'broken-user-plugin': '1.0.0',
      },
    })
    const customPatchYml = '- insert:\n    - id: broken-plugin\n'
    writeFileSync(join(regularProfileDir, 'package.json'), customPkgJson, 'utf8')
    writeFileSync(join(regularProfileDir, 'cordis.patch.yml'), customPatchYml, 'utf8')
    writeFileSync(join(regularProfileDir, 'user-notes.txt'), 'keep-me', 'utf8')

    // Pre-populate stale files in -safe to verify safe mode resets to bundled-only state.
    const preSafeDir = join(dshHome, 'profiles', 'xworkmate-distro-safe')
    mkdirSync(preSafeDir, { recursive: true })
    writeFileSync(join(preSafeDir, 'cordis.patch.yml'), '- stale: true\n', 'utf8')

    const safeProfileDir = ensureSafeModeProfile(dshHome, 'xworkmate-distro', runtimeDir)
    assert.equal(safeProfileDir, preSafeDir)

    // Safe profile has only bundled dependencies with rewritten link: paths and empty cordis.patch.yml.
    const safePkg = JSON.parse(readFileSync(join(safeProfileDir, 'package.json'), 'utf8'))
    assert.equal(
      safePkg.dependencies['@ai-workspace-lab/xworkmate-ui'],
      `link:${realpathSync(pkgBrandDir).replaceAll('\\', '/')}`,
    )
    assert.equal(safePkg.dependencies['broken-user-plugin'], undefined)
    assert.equal(readFileSync(join(safeProfileDir, 'cordis.yml'), 'utf8'), '[]\n')
    assert.equal(readFileSync(join(safeProfileDir, 'compatibility.json'), 'utf8'), '{}\n')
    assert.equal(readFileSync(join(safeProfileDir, 'cordis.patch.yml'), 'utf8'), '[]\n')

    const safeBinStat = lstatSync(join(safeProfileDir, 'node_modules', '.bin'))
    assert.ok(safeBinStat.isDirectory() && !safeBinStat.isSymbolicLink())
    assert.ok(existsSync(join(safeProfileDir, 'node_modules', '.bin', 'dsh')))

    // User's regular profile remains 100% untouched.
    assert.equal(readFileSync(join(regularProfileDir, 'package.json'), 'utf8'), customPkgJson)
    assert.equal(readFileSync(join(regularProfileDir, 'cordis.patch.yml'), 'utf8'), customPatchYml)
    assert.equal(readFileSync(join(regularProfileDir, 'user-notes.txt'), 'utf8'), 'keep-me')
    assert.ok(!existsSync(join(regularProfileDir, 'node_modules')))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('resolveRuntimeEdition defaults to desktop, supports cloud-web, and rejects invalid editions', () => {
  assert.equal(resolveRuntimeEdition(undefined), 'desktop')
  assert.equal(resolveRuntimeEdition(''), 'desktop')
  assert.equal(resolveRuntimeEdition('desktop'), 'desktop')
  assert.equal(resolveRuntimeEdition('CLOUD-WEB'), 'cloud-web')
  assert.throws(() => resolveRuntimeEdition('invalid-edition'), /Invalid XWORKMATE_RUNTIME_EDITION/)

  const prev = process.env.XWORKMATE_RUNTIME_EDITION
  try {
    delete process.env.XWORKMATE_RUNTIME_EDITION
    assert.equal(parseArgs([]).edition, 'desktop')
    process.env.XWORKMATE_RUNTIME_EDITION = 'cloud-web'
    assert.equal(parseArgs([]).edition, 'cloud-web')
    assert.equal(parseArgs(['--edition', 'desktop']).edition, 'desktop')
  } finally {
    if (prev === undefined) {
      delete process.env.XWORKMATE_RUNTIME_EDITION
    } else {
      process.env.XWORKMATE_RUNTIME_EDITION = prev
    }
  }
})

test('desktop and cloud-web editions in real distro.manifest.json are distinct, deterministic, enforce role visibility, and enforce No Claude on cloud-web', () => {
  const realRuntimeDir = join(import.meta.dirname, '..')
  const manifest = JSON.parse(readFileSync(join(realRuntimeDir, 'distro.manifest.json'), 'utf8'))
  const desktopCfg = loadEditionConfig(realRuntimeDir, 'desktop')
  const cloudCfg = loadEditionConfig(realRuntimeDir, 'cloud-web')

  assert.equal(desktopCfg.patchFile, null)
  assert.equal(manifest.editions.desktop.allowClaudeSubagent, true)
  assert.equal(desktopCfg.excludedBundles.size, 0, 'desktop includes all 24 unified bundles')

  assert.equal(cloudCfg.patchFile, 'cordis.patch.cloud-web.yml')
  assert.equal(manifest.editions['cloud-web'].allowClaudeSubagent, false)
  assert.equal(manifest.editions['cloud-web'].allowHostDotfileImporters, false)
  assert.ok(cloudCfg.excludedBundles.has('@deepseek-ai/dsh-subagent-claude-code'))
  assert.ok(cloudCfg.excludedBundles.has('dsh-chat-import'))
  assert.ok(!cloudCfg.excludedBundles.has('ds-harness-remote'), 'ds-harness-remote is retired from all editions')
  assert.ok(cloudCfg.excludedBundles.has('@ai-workspace-lab/dsh-subagent-antigravity'))
  assert.ok(cloudCfg.excludedBundles.has('@ai-workspace-lab/dsh-browser-use-bundle'))
  assert.ok(cloudCfg.excludedBundles.has('@ai-workspace-lab/dsh-xconnect-one'))
  assert.ok(!cloudCfg.excludedBundles.has('@goodandready/dsh-ollama-cloud-provider'))
  assert.ok(!cloudCfg.excludedBundles.has('@ai-workspace-lab/dsh-nvidia-cloud-provider'))
  assert.ok(!cloudCfg.excludedBundles.has('@ai-workspace-lab/dsh-aistudio-cloud-provider'))

  // Real profile bundles split: desktop mounts all 24 (3 standalone cloud providers moved to
  // optionalPlugins; dsh-litellm-panel aggregates them); cloud-web mounts 19 (excluding the 5 desktop/Claude bundles).
  const profilePkg = JSON.parse(readFileSync(join(realRuntimeDir, 'profile', 'package.json'), 'utf8'))
  const desktopBundles = profilePkg.dsh.profile.bundles.filter((b) => !desktopCfg.excludedBundles.has(b))
  const cloudBundles = profilePkg.dsh.profile.bundles.filter((b) => !cloudCfg.excludedBundles.has(b))

  assert.equal(desktopBundles.length, 24)
  assert.equal(cloudBundles.length, 19)
  assert.ok(!desktopBundles.includes('ds-harness-remote'), 'ds-harness-remote must be removed from desktop')
  assert.ok(!desktopBundles.includes('@wingsky-1/dsh-mcp-manager'), '@wingsky-1/dsh-mcp-manager must be removed from desktop')
  assert.ok(!cloudBundles.includes('@wingsky-1/dsh-mcp-manager'), '@wingsky-1/dsh-mcp-manager must be removed from cloud-web')
  assert.notDeepEqual(desktopBundles, cloudBundles)

  for (const unifiedCloudSync of [
    'dsh-litellm-panel',
    'dsh-isolated-workspaces',
    'dsh-daily-backup',
    'dsh-butler-memory',
    '@ai-workspace-lab/dsh-cloud-handoff',
  ]) {
    assert.ok(desktopBundles.includes(unifiedCloudSync), `desktop must mount ${unifiedCloudSync}`)
    assert.ok(cloudBundles.includes(unifiedCloudSync), `cloud-web must mount ${unifiedCloudSync}`)
  }

  for (const required of [
    '@deepseek-ai/dsh-base',
    '@deepseek-ai/dsh-web-app',
    '@ai-workspace-lab/xworkmate-ui',
    'dshmarket',
    '@nanmicoder/dsh-agent-teams',
    '@ai-workspace-lab/dsh-xworkmate-account',
    '@ai-workspace-lab/dsh-connectors',
    'dsh-mobile-plugin',
    'dsh-litellm-panel',
    'dsh-isolated-workspaces',
    'dsh-daily-backup',
    'dsh-butler-memory',
  ]) {
    assert.ok(cloudBundles.includes(required), `cloud-web must retain ${required}`)
  }

  for (const forbidden of [
    '@deepseek-ai/dsh-subagent-claude-code',
    'dsh-chat-import',
    '@ai-workspace-lab/dsh-subagent-antigravity',
    '@ai-workspace-lab/dsh-browser-use-bundle',
    '@ai-workspace-lab/dsh-xconnect-one',
  ]) {
    assert.ok(!cloudBundles.includes(forbidden), `cloud-web must exclude ${forbidden}`)
  }

  for (const optionalCloudProvider of [
    '@goodandready/dsh-ollama-cloud-provider',
    '@ai-workspace-lab/dsh-nvidia-cloud-provider',
    '@ai-workspace-lab/dsh-aistudio-cloud-provider',
  ]) {
    assert.ok(!desktopBundles.includes(optionalCloudProvider), `desktop must not built-in mount ${optionalCloudProvider}`)
    assert.ok(!cloudBundles.includes(optionalCloudProvider), `cloud-web must not built-in mount ${optionalCloudProvider}`)
    assert.ok(!manifest.defaultPlugins.some((p) => p.name === optionalCloudProvider))
    assert.ok(!Object.hasOwn(profilePkg.dependencies ?? {}, optionalCloudProvider))
    const optEntry = (manifest.optionalPlugins ?? []).find((p) => p.name === optionalCloudProvider)
    assert.ok(optEntry, `manifest.optionalPlugins must register ${optionalCloudProvider}`)
    assert.equal(optEntry.builtIn, false)
    assert.equal(optEntry.enabled, false)
    assert.equal(optEntry.removable, true)
  }

  // Role-based visibility filtering
  assert.equal(normalizeUserRole('superadmin'), 'admin')
  assert.equal(normalizeUserRole('operator'), 'operator')
  assert.equal(normalizeUserRole('member'), 'tenant')

  const cloudPlugins = manifest.defaultPlugins.filter(
    (p) => !Array.isArray(p.editions) || p.editions.includes('cloud-web'),
  )
  const tenantCloudVisible = filterPluginsByRole(cloudPlugins, 'tenant', 'cloud-web').map((p) => p.name)
  const tenantDesktopVisible = filterPluginsByRole(cloudPlugins, 'tenant', 'desktop').map((p) => p.name)
  const adminVisible = filterPluginsByRole(cloudPlugins, 'admin', 'cloud-web').map((p) => p.name)
  const operatorVisible = filterPluginsByRole(cloudPlugins, 'operator', 'cloud-web').map((p) => p.name)

  // On cloud-web: dsh-litellm-panel is visible in tenant-readonly mode.
  assert.ok(tenantCloudVisible.includes('dsh-litellm-panel'))
  assert.ok(tenantCloudVisible.includes('dsh-isolated-workspaces'))
  assert.ok(tenantCloudVisible.includes('dsh-daily-backup'))
  assert.ok(tenantCloudVisible.includes('dsh-butler-memory'))
  assert.equal(canViewPlugin(cloudPlugins.find((p) => p.name === 'dsh-litellm-panel'), 'tenant', 'cloud-web'), true)
  assert.ok(tenantDesktopVisible.includes('dsh-litellm-panel'))

  const isolatedManifest = manifest.defaultPlugins.find((p) => p.name === 'dsh-isolated-workspaces')
  assert.equal(isolatedManifest?.editionModes?.desktop, 'cloud-workspace-sync')
  assert.equal(isolatedManifest?.editionModes?.['cloud-web'], 'enforced-tenant-root')

  assert.equal(adminVisible.length, cloudPlugins.length)
  assert.equal(operatorVisible.length, cloudPlugins.length)
  assert.ok(adminVisible.includes('dsh-litellm-panel'))

  // Optional plugins: @ai-workspace-lab/dsh-gfeature-flags is opt-in only, NOT built-in by default
  assert.ok(!manifest.defaultPlugins.some((p) => p.name === '@ai-workspace-lab/dsh-gfeature-flags'))
  assert.ok(!(manifest.distroPlugins ?? []).includes('@ai-workspace-lab/dsh-gfeature-flags'))
  assert.ok(!Object.hasOwn(profilePkg.dependencies ?? {}, '@ai-workspace-lab/dsh-gfeature-flags'))
  assert.ok(!desktopBundles.includes('@ai-workspace-lab/dsh-gfeature-flags'))
  assert.ok(!cloudBundles.includes('@ai-workspace-lab/dsh-gfeature-flags'))

  const gfeatureOpt = (manifest.optionalPlugins ?? []).find(
    (p) => p.name === '@ai-workspace-lab/dsh-gfeature-flags',
  )
  assert.ok(gfeatureOpt, 'manifest.optionalPlugins must register @ai-workspace-lab/dsh-gfeature-flags')
  assert.equal(gfeatureOpt.version, 'workspace:*')
  assert.equal(gfeatureOpt.source, 'workspace:packages/dsh-gfeature-flags')
  assert.equal(gfeatureOpt.distroPackageDir, 'packages/dsh-gfeature-flags')
  assert.equal(gfeatureOpt.builtIn, false)
  assert.equal(gfeatureOpt.enabled, false)
  assert.equal(gfeatureOpt.userToggleable, true)
  assert.equal(gfeatureOpt.removable, true)
  assert.equal(gfeatureOpt.bundleLayer, true)
  assert.deepEqual(gfeatureOpt.editions, ['desktop', 'cloud-web'])
  assert.equal(gfeatureOpt.visibility, 'admin')
  assert.deepEqual(gfeatureOpt.visibleToRoles, ['admin', 'operator'])
  assert.deepEqual(gfeatureOpt.platforms, ['darwin', 'linux', 'win32'])
  assert.deepEqual(gfeatureOpt.flagKeys, [
    'panel-ai-workspace-cloud-web',
    'xworkmate-web-canary-cohort',
  ])
})

test('ensureProfileBootReady with cloud-web strips excluded bundles and copies edition patch overlay', () => {
  const root = createTempDir('xworkmate-host-edition-')
  try {
    const { runtimeDir, bundledProfileDir } = createFakeRuntime(root)
    writeFileSync(
      join(runtimeDir, 'distro.manifest.json'),
      JSON.stringify({
        editions: {
          desktop: { excludedBundles: [], patchFile: null },
          'cloud-web': {
            excludedBundles: ['@deepseek-ai/dsh-subagent-claude-code'],
            patchFile: 'cordis.patch.cloud-web.yml',
          },
        },
        defaultPlugins: [],
      }),
    )
    writeFileSync(
      join(bundledProfileDir, 'package.json'),
      JSON.stringify({
        name: 'xworkmate-distro-profile',
        private: true,
        dependencies: {
          '@deepseek-ai/dsh': '0.4.0-rc.1',
          '@deepseek-ai/dsh-subagent-claude-code': '0.4.0-rc.1',
          '@ai-workspace-lab/xworkmate-ui': 'workspace:*',
        },
        dsh: {
          profile: {
            bundles: [
              '@deepseek-ai/dsh-subagent-claude-code',
              '@ai-workspace-lab/xworkmate-ui',
            ],
          },
        },
      }),
    )
    writeFileSync(
      join(bundledProfileDir, 'cordis.patch.cloud-web.yml'),
      '- id: subagent-claude-code\n  disabled: true\n',
    )

    const dshHome = join(root, 'dsh-home')
    const existingProfileDir = join(dshHome, 'profiles', 'xworkmate-distro')
    mkdirSync(existingProfileDir, { recursive: true })
    writeFileSync(
      join(existingProfileDir, 'package.json'),
      JSON.stringify({
        dependencies: {
          '@deepseek-ai/dsh-subagent-claude-code': '0.4.0-rc.1',
          'user-custom-cloud-plugin': '1.0.0',
        },
        dsh: {
          profile: {
            bundles: ['@deepseek-ai/dsh-subagent-claude-code', 'user-custom-cloud-plugin'],
          },
        },
      }),
    )

    const profileDir = ensureProfileBootReady(dshHome, 'xworkmate-distro', runtimeDir, { edition: 'cloud-web' })
    const pkg = JSON.parse(readFileSync(join(profileDir, 'package.json'), 'utf8'))
    assert.equal(pkg.dependencies['@deepseek-ai/dsh-subagent-claude-code'], undefined)
    assert.ok(!pkg.dsh.profile.bundles.includes('@deepseek-ai/dsh-subagent-claude-code'))
    assert.equal(pkg.dependencies['user-custom-cloud-plugin'], '1.0.0')
    assert.ok(pkg.dsh.profile.bundles.includes('user-custom-cloud-plugin'))
    assert.ok(existsSync(join(profileDir, 'cordis.patch.cloud-web.yml')))

    const editionConfig = loadEditionConfig(runtimeDir, 'cloud-web')
    const patchFiles = resolveProfilePatchFiles(profileDir, editionConfig)
    assert.deepEqual(patchFiles, [join(profileDir, 'cordis.patch.cloud-web.yml')])

    const opts = parseArgs([
      '--host', '127.0.0.1',
      '--port', '3000',
      '--profile', 'xworkmate-distro',
      '--edition', 'cloud-web',
      '--public-url', 'https://xworkmate-remote-desktop.svc.plus',
      '--trusted-host', 'xworkmate-remote-desktop.svc.plus',
    ])
    assert.deepEqual(buildDshSpawnArgs(opts, '/app/bin.js', { patchFiles }), [
      '--max-http-header-size=131072',
      '/app/bin.js',
      '--profile',
      'xworkmate-distro',
      '--patch',
      join(profileDir, 'cordis.patch.cloud-web.yml'),
      '--no-open',
      '--host',
      '127.0.0.1',
      '--port',
      '3000',
      '--public-url',
      'https://xworkmate-remote-desktop.svc.plus',
      '--trusted-host',
      'xworkmate-remote-desktop.svc.plus',
    ])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('buildDshSpawnEnv exports DSH_PROFILE for normal and safe mode launches', () => {
  const normalOpts = parseArgs(['--profile', 'xworkmate-distro', '--edition', 'desktop'])
  const normalEnv = buildDshSpawnEnv(normalOpts, '/tmp/dsh-home', { EXISTING_VAR: '1' })
  assert.equal(normalEnv.EXISTING_VAR, '1')
  assert.equal(normalEnv.DSH_HOME, '/tmp/dsh-home')
  assert.equal(normalEnv.DSH_PROFILE, 'xworkmate-distro')
  assert.equal(normalEnv.XWORKMATE_RUNTIME_EDITION, 'desktop')

  const safeOpts = parseArgs(['--profile', 'xworkmate-distro', '--safe-mode', '--edition', 'cloud-web'])
  const safeEnv = buildDshSpawnEnv(safeOpts, '/tmp/dsh-home', {})
  assert.equal(safeEnv.DSH_PROFILE, 'xworkmate-distro-safe')
  assert.equal(safeEnv.XWORKMATE_RUNTIME_EDITION, 'cloud-web')
})
