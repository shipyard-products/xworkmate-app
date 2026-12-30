[English](./README.md) | [简体中文](./README.zh.md)

# Bridge Connector

![XWorkmate v1.2.7](https://img.shields.io/badge/XWorkmate-v1.2.7-1455aa) ![DSH 0.4.0-rc.1](https://img.shields.io/badge/DSH-0.4.0--rc.1-1455aa) ![Apache-2.0](https://img.shields.io/badge/License-Apache--2.0-087554) ![MITNC-1.0](https://img.shields.io/badge/Addendum-MITNC--1.0-875312) ![No-Anthropic](https://img.shields.io/badge/No--Anthropic-087554) ![Desktop / Cloud-Web](https://img.shields.io/badge/Desktop-Cloud--Web-485569)

Check the managed bridge connection using the active XWorkmate account.

## Showcase

![Bridge Connector in the plugin manager](./docs/screenshots/overview.png)

XWorkmate.app runtime · Desktop · isolated demo profile

## Features

- Route requests through the managed /acp/rpc endpoint.
- Use bridge.ping to check connectivity with a bounded request timeout.
- Sign in with the account plugin first. Automatic connection is off by default.

## Installation

Check the active XWorkmate profile first. Do not register a bundled component twice.

The host supplies the signed-in XWorkmate account service. The connector bundles the URL checks and redaction helpers it needs.

```sh
dsh plugin add @ai-workspace-lab/dsh-bridge-connector
```

Once listed, search DSH Market (`dshmarket`) for `@ai-workspace-lab/dsh-bridge-connector`, install it in the active profile and enable it. For manual setup, apply this `cordis.patch.yml` once.

```yaml
- insert:
    - id: bridge-connector
      name: "@ai-workspace-lab/dsh-bridge-connector"
      config:
        autoConnect: false
        healthMethod: "bridge.ping"
        requestTimeoutMs: 30000
```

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
