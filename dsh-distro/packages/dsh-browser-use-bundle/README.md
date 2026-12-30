[English](./README.md) | [简体中文](./README.zh.md)

# Browser Use Bundle

![XWorkmate v1.2.7](https://img.shields.io/badge/XWorkmate-v1.2.7-1455aa) ![DSH 0.4.0-rc.1](https://img.shields.io/badge/DSH-0.4.0--rc.1-1455aa) ![Apache-2.0](https://img.shields.io/badge/License-Apache--2.0-087554) ![MITNC-1.0](https://img.shields.io/badge/Addendum-MITNC--1.0-875312) ![No-Anthropic](https://img.shields.io/badge/No--Anthropic-087554) ![Desktop / Cloud-Web](https://img.shields.io/badge/Desktop-Cloud--Web-485569)

Give a DSH agent a dedicated browser for page inspection.

## Showcase

![Browser automation with Playwright selected](./docs/screenshots/overview.png)

XWorkmate.app runtime · Desktop · isolated demo profile

## Features

- Open a page, inspect the DOM and capture a screenshot.
- The bundle selects headless Playwright by default. Enable only one provider at a time.
- Use a clean browser profile and avoid authenticated pages when sharing captures.

## Installation

Check the active XWorkmate profile first. Do not register a bundled component twice.

After the public release is available on npm, install it with:

```bash
npm install @ai-workspace-lab/dsh-browser-use-bundle
```

```sh
dsh plugin add @ai-workspace-lab/dsh-browser-use-bundle
```

Once listed, search DSH Market (`dshmarket`) for `@ai-workspace-lab/dsh-browser-use-bundle`, install it in the active profile and enable it. For manual setup, apply this `cordis.patch.yml` once.

```yaml
- insert:
    - id: browser-use
      name: '@deepseek-ai/dsh-browser-use'
    - id: browser-use-playwright
      name: '@deepseek-ai/dsh-experimental-browser-use-playwright-mcp'
      config:
        mode: launch
        headless: true
    - id: browser-use-chrome-devtools
      name: '@deepseek-ai/dsh-experimental-browser-use-chrome-devtools-mcp'
      disabled: true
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
