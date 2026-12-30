[English](./README.md) | [简体中文](./README.zh.md)

# XWorkmate UI

![XWorkmate v1.2.7](https://img.shields.io/badge/XWorkmate-v1.2.7-1455aa) ![DSH 0.4.0-rc.1](https://img.shields.io/badge/DSH-0.4.0--rc.1-1455aa) ![Apache-2.0](https://img.shields.io/badge/License-Apache--2.0-087554) ![MITNC-1.0](https://img.shields.io/badge/Addendum-MITNC--1.0-875312) ![No-Anthropic](https://img.shields.io/badge/No--Anthropic-087554) ![Desktop / Cloud-Web](https://img.shields.io/badge/Desktop-Cloud--Web-485569)

从 XWorkmate 首页发起会话。

## 插件展示截图

![首页与快捷卡片](./docs/screenshots/overview.png)

## 插件特性

- 通过快捷卡片打开已配置的插件。
- 补丁会停用官方品牌位，避免侧栏重复显示品牌。
- 代理目录仅列出可选集成，不安装其运行时。

## 安装与启用

先检查当前 XWorkmate 配置，已内置的组件无需重复注册。

```sh
dsh plugin add @ai-workspace-lab/xworkmate-ui
```

上架后在插件市场（`dshmarket`）搜索 `@ai-workspace-lab/xworkmate-ui`，安装到当前配置并启用。手动注册时仅应用一次以下 `cordis.patch.yml`。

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
