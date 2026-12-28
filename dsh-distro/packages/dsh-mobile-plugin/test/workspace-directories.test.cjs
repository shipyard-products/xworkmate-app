'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  directoriesFromEnvironment,
  registryWorkspaceDirectories,
  withWorkspaceDirectories,
  workspacePathsOf,
} = require('../lib/mobile/workspace-directories.cjs');
const { workspaceRows, workspaceIdOfRows, workspaceIdOf } = require('../lib/mobile/workspace-id.js');
const { workspaceRoots, inAllowedZone } = require('../lib/mobile/allowed-zone.js');

test('directoriesFromEnvironment returns ordered dir paths only', () => {
  assert.deepEqual(
    directoriesFromEnvironment({
      resources: [
        { kind: 'dir', path: '/repo/main' },
        { kind: 'file', path: '/repo/README.md' },
        { kind: 'dir', path: '   ' },
        { kind: 'dir', path: '/repo/extra' },
      ],
    }),
    ['/repo/main', '/repo/extra'],
  );
  assert.equal(directoriesFromEnvironment({ resources: [] }), null);
  assert.equal(directoriesFromEnvironment(null), null);
});

test('registryWorkspaceDirectories resolves DSH 0.4 defaultEnvironmentId and returns null for legacy hosts', () => {
  const registry04 = {
    environments: new Map([
      ['env-1', { resources: [{ kind: 'dir', path: '/a' }, { kind: 'dir', path: '/b' }] }],
    ]),
  };
  assert.deepEqual(
    registryWorkspaceDirectories(registry04, { id: 'ws-1', defaultEnvironmentId: 'env-1' }),
    ['/a', '/b'],
  );
  assert.equal(registryWorkspaceDirectories({}, { id: 'ws-legacy', path: '/old' }), null);
});

test('withWorkspaceDirectories enriches baseline items from top-level environments', () => {
  const baseline = {
    items: [
      { workspaceId: 'ws-1', path: '/a', defaultEnvironmentId: 'env-1' },
      { workspaceId: 'ws-2', path: '/legacy' },
    ],
    environments: [
      { environmentId: 'env-1', resources: [{ kind: 'dir', path: '/a' }, { kind: 'dir', path: '/b' }] },
    ],
  };
  const enriched = withWorkspaceDirectories(baseline);
  assert.deepEqual(enriched.items[0].directories, ['/a', '/b']);
  assert.equal(enriched.items[1].directories, undefined);

  const legacy = { items: [{ workspaceId: 'ws-old', path: '/old' }] };
  assert.equal(withWorkspaceDirectories(legacy), legacy);
});

test('workspacePathsOf returns deduplicated paths from directories and legacy path', () => {
  assert.deepEqual(
    workspacePathsOf({ path: '/repo/main', directories: ['/repo/main', '/repo/extra', '  '] }),
    ['/repo/main', '/repo/extra'],
  );
  assert.deepEqual(workspacePathsOf({ path: '/legacy/only' }), ['/legacy/only']);
  assert.deepEqual(workspacePathsOf({ directories: ['/a', '/b'] }), ['/a', '/b']);
  assert.deepEqual(workspacePathsOf(null), []);
});

test('workspaceRows and workspaceIdOf resolve DSH 0.4 defaultEnvironmentId and multi-directory workspaces', async () => {
  const registry04 = {
    environments: new Map([
      ['env-1', { resources: [{ kind: 'dir', path: '/repo/primary' }, { kind: 'dir', path: '/repo/secondary' }] }],
    ]),
    list() {
      return [
        { id: 'ws-04', defaultEnvironmentId: 'env-1', sessionIds: ['s-1'] },
        { id: 'ws-legacy', path: '/legacy/root', sessionIds: [] },
      ];
    },
  };
  const ctx = { get: (name) => (name === 'workspaceRegistry' ? registry04 : null) };
  const rows = await workspaceRows(ctx);
  assert.deepEqual(rows, [
    {
      workspaceId: 'ws-04',
      path: '/repo/primary',
      directories: ['/repo/primary', '/repo/secondary'],
      sessionIds: ['s-1'],
    },
    {
      workspaceId: 'ws-legacy',
      path: '/legacy/root',
      sessionIds: [],
    },
  ]);

  assert.equal(await workspaceIdOf(ctx, { cwd: '/repo/primary/' }), 'ws-04');
  assert.equal(await workspaceIdOf(ctx, { cwd: '/repo/secondary' }), 'ws-04');
  assert.equal(await workspaceIdOf(ctx, { cwd: '/legacy/root' }), 'ws-legacy');
  assert.equal(workspaceIdOfRows(rows, { cwd: '/unknown' }), '');
});

test('workspaceRoots includes secondary directories from DSH 0.4 multi-directory workspaces and legacy path', async () => {
  const ctx = {
    apiProxy: {
      workspace: {
        list: async () => ({
          result: {
            ok: true,
            value: {
              items: [
                { workspaceId: 'ws-04', path: '/repo/primary', directories: ['/repo/primary', '/repo/secondary'] },
                { workspaceId: 'ws-legacy', path: '/legacy/root' },
                { workspaceId: 'ws-relative', path: 'relative/path', directories: ['also/relative'] },
              ],
            },
          },
        }),
      },
    },
  };
  const roots = await workspaceRoots(ctx);
  assert.deepEqual(roots, ['/repo/primary', '/repo/secondary', '/legacy/root']);
  assert.equal(inAllowedZone(roots, '/repo/secondary/src/index.ts'), true);
  assert.equal(inAllowedZone(roots, '/legacy/root/README.md'), true);
  assert.equal(inAllowedZone(roots, '/etc/passwd'), false);
});
