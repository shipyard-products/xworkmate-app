[English](./README.md) | [简体中文](./README.zh.md)

# Environment Sync

![XWorkmate v1.2.7](https://img.shields.io/badge/XWorkmate-v1.2.7-1455aa) ![DSH 0.4.0-rc.1](https://img.shields.io/badge/DSH-0.4.0--rc.1-1455aa) ![Apache-2.0](https://img.shields.io/badge/License-Apache--2.0-087554) ![MITNC-1.0](https://img.shields.io/badge/Addendum-MITNC--1.0-875312) ![No-Anthropic](https://img.shields.io/badge/No--Anthropic-087554) ![Desktop / Cloud-Web](https://img.shields.io/badge/Desktop-Cloud--Web-485569)

Compare local and cloud tool inventories before moving work.

## Showcase

![Read-only environment comparison](./docs/screenshots/overview.png)

## Features

- Scan allowed CLI tools, skill metadata and normalized workspace paths without installing software.
- Push the inventory via the account bridge and review differences without applying changes.
- Only credential presence is reported. Enable the plugin and the xworkmate_env_sync_enabled flag before scanning.

## Installation

Check the active XWorkmate profile first. Do not register a bundled component twice.

```sh
dsh plugin add @ai-workspace-lab/dsh-env-sync
```

Once listed, search DSH Market (`dshmarket`) for `@ai-workspace-lab/dsh-env-sync`, install it in the active profile and enable it. For manual setup, apply this `cordis.patch.yml` once.

```yaml
- insert:
    - id: env-sync
      name: "@ai-workspace-lab/dsh-env-sync"
      config:
        enabled: false
        featureFlagKey: "xworkmate_env_sync_enabled"
        vaultEnv: "prod"
```

### Host routes

- `GET /api/env-sync/status` — non-sensitive status (edition, enabled, connection, tenant/account, last scan/push)
- `POST /api/env-sync/scan` — read-only local `EnvInventoryV1` scan (allowlisted CLIs, skills metadata/sha256, normalized workspaces, secret key presence refs)
- `POST /api/env-sync/push` — pushes validated `EnvInventoryV1` via `xworkmate.env.snapshot.push` (`params.inventory`)
- `GET /api/env-sync/diff` — fetches structured Local ⇄ Cloud-Web diff via `xworkmate.env.diff.get`

## Compatibility

| Component | Target |
| --- | --- |
| DSH | 0.4.0-rc.1 |
| XWorkmate | v1.2.7 |
| Node.js | >=22.0.0 |
| Desktop | Local host |
| Cloud-Web | Requires the corresponding host services. Live verification pending. |

## License & Compliance

[Apache-2.0](./LICENSE) + [MITNC-1.0](./LICENSE-MITNC-1.0). The addendum restricts certain parties and applies only to Shipyard original work and modifications. Those terms are source-available. Upstream licenses remain intact.

**No-Anthropic**. The package has no Anthropic SDK or model dependency and does not require Claude Code.

## About XWorkmate


Powered by [XWork Technologies 官网](https://xworktech.com/)

[XWorkmate](https://xworktech.com/products/xworkmate/) is a DeepSeek Harness distribution. This plugin targets XWorkmate v1.2.7 and DSH 0.4.0-rc.1.

Desktop + Cloud-Web · Apache-2.0 + MITNC-1.0 · No-Anthropic
