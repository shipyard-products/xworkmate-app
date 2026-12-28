# Chain Map: Artifact Lifecycle (Prepare → Execute → Collect/Diff → Export → Download → Sync)

Repo chain: `DSH Host` (`dsh-distro` + `dsh-pty-process-host`) ↔ `xworkmate-bridge` ↔ `xworkmate-app`

> OpenClaw (`openclaw.svc.plus`, `~/.openclaw/media/`, `openclaw-multi-session-plugins`) has been removed with no backward compatibility. See [mobile-xconnect-pty-architecture-adr.md](./mobile-xconnect-pty-architecture-adr.md).

## 1. Lifecycle States

```text
[prepare] → [execute] → [collect / diff] → [export] → [download] → [sync]

  prepare:  create isolated worktree / task scope tasks/<safeSessionKey>/<safeRunId>/
  execute:  DSH tools, AgentTeams, or dsh-pty-process-host CLI agents run inside scope
  collect:  gather worktree diffs (code.diff), test logs (tests.log), and generated files
  export:   validate paths within scopeRoot (isWithinRoot), build manifest & signed ref
  download: authenticated Bridge / DSH HTTPS endpoint over Xconnect-one or loopback
  sync:     render in Desktop DSH WebView or Mobile Right-Drawer Diff / Attachment preview
```

## 2. Terminal & Attachment Rules

- Terminal snapshots (`completed`, `failed`, `cancelled`) end execution immediately; artifact sync state never keeps a finished run stuck in `running`.
- Interactive code reviews during a live PTY session read live diffs via `worktree.diff` and inject line-level notes via `worktree.annotate`.
- Any persisted deliverable exported from `dsh-pty-process-host` or DSH plugins (`code.diff`, `tests.log`, reports, generated images) MUST be placed inside the task-scoped directory `tasks/<safeSessionKey>/<safeRunId>/` with `isWithinRoot(workspaceRoot, scopeRoot)` verification.
- File and image uploads from Desktop or Mobile MUST be strictly user-initiated (`docs/security/secure-development-rules.md` Section 4); never scan or upload workspace files implicitly.

## 3. Desktop ↔ Cloud Web Zero-Secret Sync Storage & Security Gates

- **Unified Managed Bridge Sync Endpoint**: Desktop plugins (`dsh-xworkmate-account`, `dsh-isolated-workspaces`, `dsh-daily-backup`, `dsh-butler-memory`, `dsh-profile-backup-rollback-and-cloud-sync`) synchronize non-secret state exclusively through `POST ${bridgeServerUrl}/acp/rpc` (`xworkmate.sync.session.*`, `xworkmate.sync.workspace.*`, `xworkmate.sync.backup.*`, `xworkmate.sync.memory.*`, `xworkmate.sync.profile.*`). Desktop never stores or requires PostgreSQL, S3, or R2 root credentials.
- **Server-Authoritative Tenant Isolation**: `xworkmate-bridge` derives `{ active, accountId, tenantId, credentialId }` from `accounts.svc.plus` credential introspection. Unauthenticated calls fail closed (`-32001`) and cross-tenant `params.tenantId` requests are denied (`-32003`).
- **Tenant-Scoped JuiceFS/R2 Storage Layout (Zero Local SSD Persistence)**:
  - On Cloud Web, both `xworkmate-bridge` and `xworkmate-web` execute under shared **`xworkmate-web:xworkmate-web`** ownership against `/mnt/xworkmate/tenants/<tenantId>/`:
    ```text
    /mnt/xworkmate/tenants/<tenantId>/
      sync/sessions/<sessionId>.json                        # <= 2 MiB, revision + afterSeq replay
      sync/workspaces/<workspaceId>/manifest.json           # workspace total <= 50 MiB
      sync/workspaces/<workspaceId>/files/<relpath>         # <= 4 MiB/file, SHA-256 verified
      backups/<YYYY-MM-DD>/<filename>                       # <= 50 MiB, SHA-256 verified
      sync/memory/<namespaceKey>.json                       # <= 4 MiB, tenant:<tenantId>:... only
      sync/profiles/<snapshotId>.json                       # <= 5 MiB, checksumSha256 verified
    ```
  - On Cloud Web, `dsh-daily-backup` may write directly to `/mnt/xworkmate/tenants/<tenantId>/backups/<YYYY-MM-DD>/` under tenant root enforcement; on Desktop, all backup operations route strictly through `xworkmate.sync.backup.*`.
- **Path & Zero-Secret Enforcement Gates**:
  - `sanitizeSegment()` and `safeJoin()` reject `..`, absolute paths, and symlink escapes outside `/mnt/xworkmate/tenants/<tenantId>/`.
  - Forbidden secret filenames (`.env`, `.env.*`, `*.pem`, `*.key`, `id_rsa`, `.vault-token`, `.google-aistudio`, `.guance-gfeature-token`, `.git/config`) and secret payload patterns (`PRIVATE KEY`, `AWS_SECRET_ACCESS_KEY`, raw `postgres://user:pass@` DSNs, or the caller's raw Bearer token) are blocked at both Desktop scanners and `xworkmate-bridge`'s `SyncStore` before write.
