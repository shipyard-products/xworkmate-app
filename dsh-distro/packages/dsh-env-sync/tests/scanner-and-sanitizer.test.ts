import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  EnvSyncError,
  assertZeroSecretsInInventory,
  normalizeLogicalPath,
  sanitizeGitRemote,
  scanLocalEnvInventory,
  type EnvInventoryV1,
} from '../src/index.js'

const tempDirs: string[] = []

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('dsh-env-sync sanitizer & scanner', () => {
  it('normalizes macOS/Linux/Windows absolute user paths to portable logical ~/ paths and blocks traversal', () => {
    expect(normalizeLogicalPath('/Users/alice/workspaces/xworkmate-app', '/Users/alice')).toBe(
      '~/workspaces/xworkmate-app',
    )
    expect(normalizeLogicalPath('/home/bob/projects/demo', '/home/bob')).toBe(
      '~/projects/demo',
    )
    expect(normalizeLogicalPath('C:\\Users\\carol\\workspaces\\repo', '/Users/other')).toBe(
      '~/workspaces/repo',
    )
    expect(() => normalizeLogicalPath('~/workspaces/../etc/passwd')).toThrow(EnvSyncError)
    expect(() => normalizeLogicalPath('D:\\secrets\\config.yaml')).toThrow(EnvSyncError)
  })

  it('strips user:token@ credentials and sensitive query params from Git remotes', () => {
    expect(
      sanitizeGitRemote('https://x-access-token:ghp_SuperSecretToken1234567890@github.com/org/repo.git'),
    ).toBe('https://github.com/org/repo.git')
    expect(
      sanitizeGitRemote('https://github.com/org/repo.git?token=secret123&ref=main'),
    ).toBe('https://github.com/org/repo.git?ref=main')
    expect(sanitizeGitRemote('git@github.com:shipyard-products/xworkmate-app.git')).toBe(
      'git@github.com:shipyard-products/xworkmate-app.git',
    )
    expect(sanitizeGitRemote('ssh://alice:password123@git.example.com:2222/org/repo.git')).toBe(
      'ssh://alice@git.example.com:2222/org/repo.git',
    )
  })

  it('scans allowlisted CLIs, skills (sha256 metadata only), normalized workspaces, and boolean secret refs with zero secret leakage', async () => {
    const fakeHome = mkdtempSync(join(tmpdir(), 'dsh-env-sync-home-'))
    tempDirs.push(fakeHome)

    const skillDir = join(fakeHome, '.agents', 'skills', 'demo-skill')
    mkdirSync(skillDir, { recursive: true })
    writeFileSync(
      join(skillDir, 'SKILL.md'),
      '---\nname: demo-skill\nversion: 1.2.3\n---\nSECRET_PROMPT_BODY_MUST_NOT_LEAK\n',
    )

    const wsDir = join(fakeHome, 'workspaces', 'demo-repo')
    mkdirSync(join(wsDir, '.git'), { recursive: true })
    mkdirSync(join(wsDir, '.agents', 'skills', 'ws-skill'), { recursive: true })
    writeFileSync(
      join(wsDir, '.agents', 'skills', 'ws-skill', 'SKILL.md'),
      '---\nname: ws-skill\n---\nINTERNAL_INSTRUCTIONS_MUST_NOT_LEAK\n',
    )

    const execFn = vi.fn(async (bin: string, args: readonly string[]) => {
      if (bin === 'node' && args[0] === '--version') return { stdout: 'v24.20.0\n', stderr: '' }
      if (bin === 'git' && args[0] === '--version') return { stdout: 'git version 2.47.1\n', stderr: '' }
      if (bin === 'git' && args[0] === 'remote') {
        return {
          stdout: 'https://oauth2:ghp_FakeSecretTokenValue1234567890@github.com/shipyard-products/demo-repo.git\n',
          stderr: '',
        }
      }
      if (bin === 'git' && args[0] === 'rev-parse') {
        return { stdout: 'feat/env-sync\n', stderr: '' }
      }
      throw new Error('not installed')
    })

    const secretVal = 'sk-proj-supersecretvalue999999999999'
    const inv = await scanLocalEnvInventory({
      edition: 'desktop',
      deviceId: 'mac-dev-01',
      homeDir: fakeHome,
      vaultEnv: 'prod',
      tenantId: 'tenant-a',
      accountId: 'acct-1',
      workspaces: [{ path: wsDir, name: 'demo-repo' }],
      secretKeys: ['OPENAI_API_KEY', 'GITHUB_TOKEN'],
      env: {
        OPENAI_API_KEY: secretVal,
        PATH: '/usr/local/bin:/secret/path/leak',
      },
      execFn,
      now: () => new Date('2026-12-29T06:00:00.000Z'),
      knownSecrets: [secretVal, 'ghp_FakeSecretTokenValue1234567890'],
    })

    expect(inv.schemaVersion).toBe(1)
    expect(inv.tools.map((t) => ({ id: t.id, version: t.version }))).toEqual([
      { id: 'git', version: '2.47.1' },
      { id: 'node', version: '24.20.0' },
    ])
    expect(inv.skills).toHaveLength(2)
    expect(inv.skills.every((s) => /^[a-f0-9]{64}$/.test(s.sha256 ?? ''))).toBe(true)
    expect(inv.workspaces).toEqual([
      {
        id: 'demo-repo',
        name: 'demo-repo',
        logicalPath: '~/workspaces/demo-repo',
        gitRemote: 'https://github.com/shipyard-products/demo-repo.git',
        branch: 'feat/env-sync',
      },
    ])
    expect(inv.secretRefs).toEqual([
      {
        key: 'GITHUB_TOKEN',
        vaultPath: 'vault://kv/prod/users/tenant-a/acct-1/GITHUB_TOKEN',
        configured: false,
      },
      {
        key: 'OPENAI_API_KEY',
        vaultPath: 'vault://kv/prod/users/tenant-a/acct-1/OPENAI_API_KEY',
        configured: true,
      },
    ])

    const serialized = JSON.stringify(inv)
    expect(serialized).not.toContain(secretVal)
    expect(serialized).not.toContain('ghp_FakeSecretTokenValue1234567890')
    expect(serialized).not.toContain('SECRET_PROMPT_BODY_MUST_NOT_LEAK')
    expect(serialized).not.toContain('INTERNAL_INSTRUCTIONS_MUST_NOT_LEAK')
    expect(serialized).not.toContain('/secret/path/leak')
    expect(serialized).not.toContain(fakeHome)
  })

  it('rejects raw secrets, forbidden keys, credentialed remotes, and unnormalized absolute paths in assertZeroSecretsInInventory', () => {
    const base: EnvInventoryV1 = {
      schemaVersion: 1,
      deviceId: 'dev-1',
      edition: 'desktop',
      platform: 'darwin',
      arch: 'arm64',
      osVersion: '24.0.0',
      reportedAt: '2026-12-29T06:00:00.000Z',
      tools: [],
      skills: [],
      workspaces: [],
      secretRefs: [],
    }

    expect(() =>
      assertZeroSecretsInInventory({
        ...base,
        workspaces: [{ id: 'w1', logicalPath: '/Users/alice/workspaces/repo' }],
      }),
    ).toThrow(/Unnormalized workspace path/)

    expect(() =>
      assertZeroSecretsInInventory({
        ...base,
        workspaces: [
          {
            id: 'w1',
            logicalPath: '~/workspaces/repo',
            gitRemote: 'https://user:ghp_secret@github.com/org/repo.git',
          },
        ],
      }),
    ).toThrow(/Credentialed git remote/)

    expect(() =>
      assertZeroSecretsInInventory({
        ...base,
        secretRefs: [{ key: 'OPENAI_API_KEY', configured: true, value: 'sk-123' } as never],
      }),
    ).toThrow(/Forbidden secret\/env field/)

    expect(() =>
      assertZeroSecretsInInventory({
        ...base,
        workspaces: [{ id: 'w1', logicalPath: '~/workspaces/repo', name: 'OPENAI_API_KEY=sk-abc12345678901234567890' }],
      }),
    ).toThrow(/Secret or \.env assignment/)
  })
})
