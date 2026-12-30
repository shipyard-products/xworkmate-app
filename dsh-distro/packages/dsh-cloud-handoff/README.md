[English](./README.md) | [简体中文](./README.zh.md)

# Cloud Handoff

![XWorkmate v1.2.7](https://img.shields.io/badge/XWorkmate-v1.2.7-1455aa) ![DSH 0.4.0-rc.1](https://img.shields.io/badge/DSH-0.4.0--rc.1-1455aa) ![Apache-2.0](https://img.shields.io/badge/License-Apache--2.0-087554) ![MITNC-1.0](https://img.shields.io/badge/Addendum-MITNC--1.0-875312) ![No-Anthropic](https://img.shields.io/badge/No--Anthropic-087554) ![Desktop / Cloud-Web](https://img.shields.io/badge/Desktop-Cloud--Web-485569)

Continue a desktop session in Cloud-Web and bring updates back.

## Showcase

![Session handoff and resume](./docs/screenshots/overview.png)

## Features

- Choose a session and review workspace and memory sync before handoff.
- Resume locally with incremental changes through the account bridge.
- Handoff links carry a session identifier. Cloud access still requires SSO.

## Installation

Check the active XWorkmate profile first. Do not register a bundled component twice.

```sh
dsh plugin add @ai-workspace-lab/dsh-cloud-handoff
```

Once listed, search DSH Market (`dshmarket`) for `@ai-workspace-lab/dsh-cloud-handoff`, install it in the active profile and enable it. For manual setup, apply this `cordis.patch.yml` once.

```yaml
- insert:
    - id: cloud-handoff
      name: "@ai-workspace-lab/dsh-cloud-handoff"
      config:
        defaultCloudUrl: "https://xworkmate-cloud.svc.plus"
        syncWorkspaceOnHandoff: true
        syncMemoryOnHandoff: true
```

### Host routes

- `GET /api/cloud-handoff/status`
- `GET /api/cloud-handoff/sessions`
- `POST /api/cloud-handoff/handoff`
- `POST /api/cloud-handoff/resume-local`
- `POST /api/cloud-handoff/relay`
- `POST /api/cloud-handoff/pull`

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
