[English](./README.md) | [简体中文](./README.zh.md)

# XWorkmate UI

![XWorkmate v1.2.7](https://img.shields.io/badge/XWorkmate-v1.2.7-1455aa) ![DSH 0.4.0-rc.1](https://img.shields.io/badge/DSH-0.4.0--rc.1-1455aa) ![Apache-2.0](https://img.shields.io/badge/License-Apache--2.0-087554) ![MITNC-1.0](https://img.shields.io/badge/Addendum-MITNC--1.0-875312) ![No-Anthropic](https://img.shields.io/badge/No--Anthropic-087554) ![Desktop / Cloud-Web](https://img.shields.io/badge/Desktop-Cloud--Web-485569)

Start a session from the XWorkmate home screen.

## Showcase

![Home and starter cards](./docs/screenshots/overview.png)

## Features

- Use starter cards to open configured plugins.
- Keep one sidebar brand by disabling the official brand slot in the patch.
- The agent catalog describes optional integrations. It does not install their runtimes.

## Installation

Check the active XWorkmate profile first. Do not register a bundled component twice.

```sh
dsh plugin add @ai-workspace-lab/xworkmate-ui
```

Once listed, search DSH Market (`dshmarket`) for `@ai-workspace-lab/xworkmate-ui`, install it in the active profile and enable it. For manual setup, apply this `cordis.patch.yml` once.

```yaml
- id: ui-brand-official
  disabled: true
- insert:
    - id: xworkmate-ui
      name: '@ai-workspace-lab/xworkmate-ui'
      config:
        starterPlugins:
          - dsh-chat-import
          - dsh-deja
          - '@nanmicoder/dsh-agent-teams'
          - '@ai-workspace-lab/dsh-cloud-handoff'
```

## Compatibility

| Component | Target |
| --- | --- |
| DSH | 0.4.0-rc.1 |
| XWorkmate | v1.2.7 |
| Node.js | >=24 |
| Desktop | Local host |
| Cloud-Web | Requires the corresponding host services. Live verification pending. |

## License & Compliance

[Apache-2.0](./LICENSE) + [MITNC-1.0](./LICENSE-MITNC-1.0). The addendum restricts certain parties and applies only to Shipyard original work and modifications. Those terms are source-available. Upstream licenses remain intact.

**No-Anthropic**. The package has no Anthropic SDK or model dependency and does not require Claude Code.

## About XWorkmate


Powered by [XWork Technologies 官网](https://xworktech.com/)

[XWorkmate](https://xworktech.com/products/xworkmate/) is a DeepSeek Harness distribution. This plugin targets XWorkmate v1.2.7 and DSH 0.4.0-rc.1.

Desktop + Cloud-Web · Apache-2.0 + MITNC-1.0 · No-Anthropic
