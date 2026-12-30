[English](./README.md) | [简体中文](./README.zh.md)

# XConnect One

![XWorkmate v1.2.7](https://img.shields.io/badge/XWorkmate-v1.2.7-1455aa) ![DSH 0.4.0-rc.1](https://img.shields.io/badge/DSH-0.4.0--rc.1-1455aa) ![Apache-2.0](https://img.shields.io/badge/License-Apache--2.0-087554) ![MITNC-1.0](https://img.shields.io/badge/Addendum-MITNC--1.0-875312) ![No-Anthropic](https://img.shields.io/badge/No--Anthropic-087554) ![Desktop](https://img.shields.io/badge/Desktop-local-485569)

在 XWorkmate 中管理内置远程网络连接。

## 插件展示截图

![网络连接设置](./docs/screenshots/overview.png)

## 插件特性

- 连接前检查本机是否安装 XConnect One。
- 查看连接状态和已脱敏的诊断结果。
- 发行版默认启用此内置组件，可在设置中关闭，不支持卸载。

## 安装与启用

先检查当前 XWorkmate 配置，已内置的组件无需重复注册。

```sh
dsh plugin add @ai-workspace-lab/dsh-xconnect-one
```

上架后在插件市场（`dshmarket`）搜索 `@ai-workspace-lab/dsh-xconnect-one`，安装到当前配置并启用。手动注册时仅应用一次以下 `cordis.patch.yml`。

```yaml
- insert:
    - id: xconnect-one
      name: "@ai-workspace-lab/dsh-xconnect-one"
      config:
        enabled: true
        controllerUrl: "https://accounts.svc.plus"
        gatewayUrl: ""
```

## 兼容性矩阵

| 组件 | 目标环境 |
| --- | --- |
| DSH | 0.4.0-rc.1 |
| XWorkmate | v1.2.7 |
| Node.js | >=22.0.0 |
| Desktop | 本地主机 |
| Cloud-Web | 未声明支持独立网页端 |

## 协议与合规声明

[Apache-2.0](./LICENSE) + [MITNC-1.0](./LICENSE-MITNC-1.0). 附加条款仅适用于 Shipyard 原创部分及修改，限制特定主体使用。组合条款属于源码可用许可，保留上游原许可。

**No-Anthropic**。本包不依赖 Anthropic SDK 或模型，无需 Claude Code。

## 关于 XWorkmate


Powered by [XWork Technologies 官网](https://xworktech.com/)

[XWorkmate](https://xworktech.com/products/xworkmate/) 是 DeepSeek Harness 发行版。本插件面向 XWorkmate v1.2.7 和 DSH 0.4.0-rc.1。

Desktop · Apache-2.0 + MITNC-1.0 · No-Anthropic
