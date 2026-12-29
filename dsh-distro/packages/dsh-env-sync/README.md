# `@ai-workspace-lab/dsh-env-sync`

Optional XWorkmate DSH (`0.4.0-rc.1`) plugin implementing **Phase 1** of XWorkmate Bidirectional Env Sync (read-only inventory scanning, zero-secret snapshot push, and Local ⇄ Cloud-Web comparison view over unified `/acp/rpc`).

## Security Contract

- **Zero plaintext secrets**: Never reads or transmits env values, full `$PATH`, shell history, `.env` contents, or private keys. Secret references emit `{ key, vaultPath, configured }` booleans only.
- **Normalized logical paths**: Converts local home directories to `~/...` and rejects unnormalized `/Users/`, `/home/`, or `C:\Users\` absolute paths.
- **Sanitized Git remotes**: Strips `user:token@` credentials and sensitive query parameters from Git remotes.
- **Fail-closed auth & feature gate**: All `/api/env-sync/*` routes require Desktop loopback (`webServer.verifyDesktop` / loopback Host) or a verified `Symbol.for('xworkmate.cloudSsoSession')` Cloud-Web SSO session (`403` otherwise), and are gated by `xworkmate_env_sync_enabled`.

## Endpoints

- `GET /api/env-sync/status` — non-sensitive status (edition, enabled, connection, tenant/account, last scan/push)
- `POST /api/env-sync/scan` — read-only local `EnvInventoryV1` scan (allowlisted CLIs, skills metadata/sha256, normalized workspaces, secret key presence refs)
- `POST /api/env-sync/push` — pushes validated `EnvInventoryV1` via `xworkmate.env.snapshot.push` (`params.inventory`)
- `GET /api/env-sync/diff` — fetches structured Local ⇄ Cloud-Web diff via `xworkmate.env.diff.get`
