# Chain Map: Session Recovery (Desktop, Mobile Xconnect-one, Bridge & PTY)

Repo chain: `xworkmate-app` ↔ `xworkmate-bridge` ↔ `DSH Host` (`dsh-pty-process-host`)

> Legacy OpenClaw gateway recovery paths have been removed with no backward compatibility. See [mobile-xconnect-pty-architecture-adr.md](./mobile-xconnect-pty-architecture-adr.md).

## 1. Recovery Scenarios

### S0: Shared Session Cursor Attach (`after_seq`)
- Server-hosted sessions remain the single source of truth; local bindings store only `{ sessionId, namespaceId, lastEventSeq, snapshotVersion }` and never store credentials.
- Catch-up protocol:
  1. `GET /api/v1/sessions/{sessionId}` (authoritative snapshot)
  2. `GET /api/v1/sessions/{sessionId}/events?after_seq={cursor}&limit={n}` (ordered replay)
- If a sequence gap is detected, partial deltas are discarded and a single fresh snapshot + replay is attempted.

### S1: Desktop Shell Restart (`DshRuntimeSupervisor`)
- `lib/shell/dsh_runtime_supervisor.dart` spawns the bundled Node `dsh` host on loopback (`127.0.0.1:<port>`), probes `/healthz` with the per-launch token, and transitions `starting → ready`.
- Unexpected child exit triggers bounded exponential backoff up to `maxRestarts` (`3`); `stop()` escalates `SIGTERM → SIGKILL` after `shutdownGracePeriod` (`3s`).
- User session data in `~/.xworkmate/dsh-home` is preserved across distro upgrades without wiping user history or memory.

### S2: Mobile Xconnect-one Network Handoff & PTY Cursor Replay (`S-Mobile-PTY`)
- `MobileHostCatalogController` stores non-secret host metadata separately from per-host tokens (`xworkmate.mobile.host_token.<hostId>` in `FlutterSecureStorage`).
- Switching hosts or signing out calls `DshRuntimeSupervisor.disconnectMobile()` immediately; missing token or signed-out state keeps the client strictly in `DshRuntimePhase.disconnected` (`shell_disconnected_view`) with zero cross-host token fallback.
- On 5G ↔ Wi-Fi switch or Xconnect-one tunnel reconnect (Phase 2):
  1. Mobile re-subscribes via `pty.stream({ ptyId, afterSeq })` on `/acp/rpc`.
  2. `@ai-workspace-lab/dsh-pty-process-host` replays missed chunks from its bounded byte ring buffer.
  3. If `afterSeq` predates ring-buffer eviction (`truncatedFromSeq`), the client discards partial deltas, fetches the latest session + `worktree.diff` snapshot, and resumes streaming from head.

### S3: QMD Historical Context Continuation
- QMD synchronized task records are immutable historical sources. Selecting a QMD record loads its briefing as historical context for a new session draft; it does not mutate the QMD archive or resurrect an unrelated process.

## 2. Unified Zero-Secret Desktop ↔ Cloud Web Sync

Repo chain: `DSH Host` (`dsh-xworkmate-account` + sync plugins) ↔ `xworkmate-bridge` (`/acp/rpc`) ↔ `accounts.svc.plus` (introspection) ↔ Cloud Web JuiceFS/R2 (`/mnt/xworkmate/tenants/<tenantId>/`)

### Transport, Principal Derivation & Fail-Closed Auth
- Desktop ↔ Cloud Web synchronization routes exclusively through the unified managed bridge endpoint `POST ${bridgeServerUrl}/acp/rpc` (`Authorization: Bearer ${BRIDGE_AUTH_TOKEN}`). Direct `/acp-server/*`, `/gateway/*`, or cloud DB/S3/R2 endpoints are forbidden.
- Missing `BRIDGE_AUTH_TOKEN` or signed-out state fails closed immediately (`-32001` on `xworkmate-bridge`, `bridge_disconnected` in `dsh-xworkmate-account`) with zero credential or endpoint fallback.
- **Server-authoritative tenant derivation**: `xworkmate-bridge` resolves `{ active, accountId, tenantId, credentialId }` from `accounts.svc.plus` credential introspection (deriving sanitized `accountId` when `tenantId` is empty). Any client `params.tenantId` mismatch is rejected with `-32003`. Desktop holds **zero** PostgreSQL, S3, or R2 root credentials.

### Sync RPC Method Families (`xworkmate.sync.*`)
- **Sessions** (`xworkmate.sync.session.push` / `pull` / `list`, `<= 2 MiB`): `pull` supports `afterSeq` cursor replay with `truncated` gap detection so Desktop and Cloud Web can resume conversation timelines without duplicating or dropping events.
- **Workspaces** (`xworkmate.sync.workspace.manifest.push` / `pull`, `file.put` / `get`, file `<= 4 MiB`, workspace `<= 50 MiB`): incremental manifest diff + SHA-256 verified file transfer.
- **Backups** (`xworkmate.sync.backup.push` / `list` / `pull`, `<= 50 MiB`): date-partitioned (`YYYY-MM-DD`) SHA-256 verified backup archives.
- **Memory** (`xworkmate.sync.memory.push` / `pull`, `<= 4 MiB`): namespace strictly enforced as `tenant:<tenantId>:...`; clients apply deterministic per-entry LWW merge by `updatedAt` while preserving `deleted: true` tombstones.
- **Profiles** (`xworkmate.sync.profile.push` / `pull` / `list`, `<= 5 MiB`): redacted snapshots verified by `checksumSha256` before storage or import.

### Optimistic Concurrency & Shared Cloud Web Ownership
- Mutable sync records use a monotonic `revision` counter; writes presenting a stale `expectedRevision` receive a structured `sync_conflict` error (`{ errorCode: "sync_conflict", serverRevision, updatedAt }`) so callers pull and merge instead of silently overwriting.
- On Cloud Web, `xworkmate-bridge` (`XWORKMATE_SYNC_ROOT=/mnt/xworkmate`) and `xworkmate-web` share the **`xworkmate-web:xworkmate-web`** service identity over the tenant-scoped JuiceFS/R2 mount `/mnt/xworkmate/tenants/<tenantId>/` with zero local SSD persistence.
