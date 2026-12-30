[English](./README.md) | [简体中文](./README.zh.md)

# Browser Use Bundle

![XWorkmate v1.2.7](https://img.shields.io/badge/XWorkmate-v1.2.7-1455aa) ![DSH 0.4.0-rc.1](https://img.shields.io/badge/DSH-0.4.0--rc.1-1455aa) ![Apache-2.0](https://img.shields.io/badge/License-Apache--2.0-087554) ![MITNC-1.0](https://img.shields.io/badge/Addendum-MITNC--1.0-875312) ![No-Anthropic](https://img.shields.io/badge/No--Anthropic-087554) ![Desktop / Cloud-Web](https://img.shields.io/badge/Desktop-Cloud--Web-485569)

让 DSH 代理使用独立浏览器检查页面。

## 插件展示截图

![浏览器自动化与 Playwright 组件](./docs/screenshots/overview.png)

XWorkmate.app 内置运行时 · Desktop · 隔离演示环境

## 插件特性

- 打开网页、检查 DOM 并截取页面。
- 默认使用无头 Playwright，每次仅启用一个提供方。
- 使用干净的浏览器配置，分享截图时避开已登录页面。

## 安装与启用

先检查当前 XWorkmate 配置，已内置的组件无需重复注册。

公开版发布到 npm 后，可通过以下命令安装：

```bash
npm install @ai-workspace-lab/dsh-browser-use-bundle
```

```sh
dsh plugin add @ai-workspace-lab/dsh-browser-use-bundle
```

上架后在插件市场（`dshmarket`）搜索 `@ai-workspace-lab/dsh-browser-use-bundle`，安装到当前配置并启用。手动注册时仅应用一次以下 `cordis.patch.yml`。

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

## 兼容性矩阵

| 组件 | 目标环境 |
| --- | --- |
| DSH | 0.4.0-rc.1 |
| XWorkmate | v1.2.7 |
| Node.js | >=24 |
| Desktop | 本地主机 |
| Cloud-Web | 依赖配套主机服务，待实机验证。 |

## 协议与合规声明

[Apache-2.0](./LICENSE) + [MITNC-1.0](./LICENSE-MITNC-1.0). 附加条款仅适用于 Shipyard 原创部分及修改，限制特定主体使用。组合条款属于源码可用许可，保留上游原许可。

**No-Anthropic**。本包不依赖 Anthropic SDK 或模型，无需 Claude Code。

## 关于 XWorkmate


Powered by [XWork Technologies 官网](https://xworktech.com/)

[XWorkmate](https://xworktech.com/products/xworkmate/) 是 DeepSeek Harness 发行版。本插件面向 XWorkmate v1.2.7 和 DSH 0.4.0-rc.1。

Desktop + Cloud-Web · Apache-2.0 + MITNC-1.0 · No-Anthropic
