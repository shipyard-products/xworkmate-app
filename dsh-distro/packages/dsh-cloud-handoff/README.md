# @ai-workspace-lab/dsh-cloud-handoff

Lightweight XWorkmate DSH (`0.4.0-rc.1`) plugin for one-click Desktop ↔ Cloud-Web session sync, cloud-relay handoff, and incremental resume.

## Security Guarantees

- **Zero-secret**: Stores no DB/R2/S3 credentials or raw tokens. Reuses `svcplusAccount.invokeCloudSync()` routed strictly through the unified managed bridge endpoint `/acp/rpc`.
- **Per-account isolation**: Relies on `xworkmate-bridge`'s server-authoritative `<tenantId>/<accountId>` isolation for shared public tenants.
- **Zero-token handoff URLs**: Generates `https://xworkmate-cloud.svc.plus/?handoffSession=<sessionId>` only; authentication uses `accounts.svc.plus` SSO cookies.
- **Fail-closed routes**: All `/api/cloud-handoff/*` routes require Desktop loopback verification or a verified `Symbol.for('xworkmate.cloudSsoSession')` Cloud-Web SSO session.

## Host HTTP Routes

- `GET /api/cloud-handoff/status`
- `GET /api/cloud-handoff/sessions`
- `POST /api/cloud-handoff/handoff`
- `POST /api/cloud-handoff/resume-local`
- `POST /api/cloud-handoff/relay`
- `POST /api/cloud-handoff/pull`

## UI Slots

- `conversation.session.header.actions` (`id: 'cloud-handoff'`, `order: 20`): One-click header pill (`☁️ 云端接力` / `☁️ 云端接力中`).
- `sidebar.right.pane.tab` (`key: 'cloud-handoff'`): Cloud handoff control drawer with session list, copy/open link, incremental resume, and `?handoffSession=` auto-pull on `cloud-web`.
- `sidebar.footer.action` (`id: 'cloud-handoff'`, `order: 25`): Quick launcher for the right-pane drawer.
