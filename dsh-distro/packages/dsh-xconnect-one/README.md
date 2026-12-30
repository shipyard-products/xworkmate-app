[English](./README.md) | [简体中文](./README.zh.md)

# XConnect One

![XWorkmate v1.2.7](https://img.shields.io/badge/XWorkmate-v1.2.7-1455aa) ![DSH 0.4.0-rc.1](https://img.shields.io/badge/DSH-0.4.0--rc.1-1455aa) ![Apache-2.0](https://img.shields.io/badge/License-Apache--2.0-087554) ![MITNC-1.0](https://img.shields.io/badge/Addendum-MITNC--1.0-875312) ![No-Anthropic](https://img.shields.io/badge/No--Anthropic-087554) ![Desktop](https://img.shields.io/badge/Desktop-local-485569)

Manage the built-in remote overlay from XWorkmate.

## Showcase

![Overlay settings](./docs/screenshots/overview.png)

## Features

- Check for the local XConnect One binary before connecting.
- Inspect connection status and redacted diagnostics.
- The distribution enables this component by default. Disable it in settings instead of removing it.

## Installation

Check the active XWorkmate profile first. Do not register a bundled component twice.

```sh
dsh plugin add @ai-workspace-lab/dsh-xconnect-one
```

Once listed, search DSH Market (`dshmarket`) for `@ai-workspace-lab/dsh-xconnect-one`, install it in the active profile and enable it. For manual setup, apply this `cordis.patch.yml` once.

```yaml
- insert:
    - id: xconnect-one
      name: "@ai-workspace-lab/dsh-xconnect-one"
      config:
        enabled: true
        controllerUrl: "https://accounts.svc.plus"
        gatewayUrl: ""
```

## Compatibility

| Component | Target |
| --- | --- |
| DSH | 0.4.0-rc.1 |
| XWorkmate | v1.2.7 |
| Node.js | >=22.0.0 |
| Desktop | Local host |
| Cloud-Web | No standalone web support claimed |

## License & Compliance

[Apache-2.0](./LICENSE) + [MITNC-1.0](./LICENSE-MITNC-1.0). The addendum restricts certain parties and applies only to Shipyard original work and modifications. Those terms are source-available. Upstream licenses remain intact.

**No-Anthropic**. The package has no Anthropic SDK or model dependency and does not require Claude Code.

## About XWorkmate


Powered by [XWork Technologies 官网](https://xworktech.com/)

[XWorkmate](https://xworktech.com/products/xworkmate/) is a DeepSeek Harness distribution. This plugin targets XWorkmate v1.2.7 and DSH 0.4.0-rc.1.

Desktop · Apache-2.0 + MITNC-1.0 · No-Anthropic
