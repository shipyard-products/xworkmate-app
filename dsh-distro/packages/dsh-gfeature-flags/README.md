# `@ai-workspace-lab/dsh-gfeature-flags`

Vendor-neutral OpenFeature 3-layer plugin (optional / opt-in) for XWorkmate DSH (`0.4.0-rc.1`):

```text
Business Code (OpenFeature Client + defaultValue)
  -> OpenFeature API + Global Hooks (before/after/error -> OTel/log/RUM context, zero PII/secrets)
  -> FEATURE_FLAG_BACKEND: "flagd" | "ofrep" | "cloudflare-flagship" | "guance-gfeature" | "fallback"
```

## Environment Variables

- `FEATURE_FLAG_BACKEND`: `flagd` | `ofrep` | `cloudflare-flagship` | `guance-gfeature` | `fallback` (auto-detected if unset: `GFEATURE_ENDPOINT` -> `guance-gfeature`, `OFREP_ENDPOINT` -> `ofrep`, `FLAGD_HOST`/`FLAGD_ENDPOINT` -> `flagd`, `FLAGSHIP_ENDPOINT` -> `cloudflare-flagship`, else `fallback`)
- **Guance GFeature (`guance-gfeature`)**: `GFEATURE_ENDPOINT`, `GFEATURE_CLIENT_TOKEN`, `GFEATURE_ENVIRONMENT`, `GFEATURE_PROJECT`, `GFEATURE_MODE` (`local_snapshot` | `remote_ofrep`), `GFEATURE_WORKSPACE_ID` (default `wksp_8270856bbed0450ca7aac1c6e9d9b1ca`)
- **CNCF flagd (`flagd`)**: `FLAGD_ENDPOINT` or `FLAGD_HOST` + `FLAGD_PORT` (default `8013`)
- **Generic OFREP (`ofrep`)**: `OFREP_ENDPOINT`, optional `OFREP_AUTH_TOKEN`
- **Cloudflare Flagship (`cloudflare-flagship`)**: `FLAGSHIP_ENDPOINT`, optional `FLAGSHIP_API_TOKEN`
- **Local Overrides & CLI**: `GFEATURE_LOCAL_OVERRIDES_PATH`, `GFEATURE_DSH_BASE_URL` (default `http://127.0.0.1:3000`), `XWORKMATE_FLAGS_ADMIN_TOKEN` (never printed)

## OpenTelemetry Delta Metrics Contract (Guance Beacon / GFeature)

- `@opentelemetry/api`: `1.9.1`
- `OTEL_EXPORTER_OTLP_METRICS_TEMPORALITY_PREFERENCE=delta`
- `OTEL_EXPORTER_OTLP_HEADERS="X-Token=<token>,To-Headless=true"`

## Endpoints

- `GET /api/xworkmate/flags?keys=panel-ai-workspace-cloud-web,xworkmate-web-canary-cohort` — read-only flag evaluation for the authenticated user (`Cache-Control: private, no-store`)
- `GET /api/xworkmate/flags/diagnostics` — admin/operator only diagnostics including `backend`, `hooksCount`, `mode`, `providerStatus`, `snapshotSha256`, `otelContract` (zero secrets)
- `GET /api/xworkmate/flags/list` — admin/operator only list of registered flags with effective value, source (`override`/`remote`/`fallback`), and `lastUpdated`
- `POST /api/xworkmate/flags/set` — admin/operator only immediate local override (`{ key, value, reason? }`; strictly rejects secrets/PII in `reason`)
- `POST /api/xworkmate/flags/rollback` — admin/operator only one-step rollback (`{ key? }` clears one or all overrides)
- `POST /api/xworkmate/flags/sync` — admin/operator only remote refresh returning revision and delta summary

## Global Observability Hooks (`src/hooks.ts`)

`createObservabilityHook()` attaches OpenFeature-style `before`/`after`/`error` hooks recording evaluation count, latency ms, `backend`, `flagKey`, `variant`, `reason`, `outcome`, and sanitized `rumContext` (strictly zero email/token/secret PII).

## CLI Helper (`bin/gfeature-cli.mjs`) & DSH Agent Tools (`src/tools.ts`)

- CLI commands: `list`, `get <key>`, `set <key> <true|false|string> [--reason <note>]`, `rollback [key]`, `sync`, `diagnostics`.
- Exported DSH tools: `feature_flags_list`, `feature_flags_set`, `feature_flags_rollback`, `feature_flags_sync`, `feature_flags_diagnostics` (all enforce `isAdminOrOperator`).
