[English](./README.md) | [简体中文](./README.zh.md)

# Environment Sync

![XWorkmate v1.2.7](https://img.shields.io/badge/XWorkmate-v1.2.7-1455aa) ![DSH 0.4.0-rc.1](https://img.shields.io/badge/DSH-0.4.0--rc.1-1455aa) ![Apache-2.0](https://img.shields.io/badge/License-Apache--2.0-087554) ![MITNC-1.0](https://img.shields.io/badge/Addendum-MITNC--1.0-875312) ![No-Anthropic](https://img.shields.io/badge/No--Anthropic-087554) ![Desktop / Cloud-Web](https://img.shields.io/badge/Desktop-Cloud--Web-485569)

迁移工作前比对本地和云端工具清单。

## 插件展示截图

![只读环境差异](./docs/screenshots/overview.png)

## 插件特性

- 只读扫描允许的命令行工具、技能元数据及规范化工作区路径。
- 通过账户桥接服务推送清单并查看差异，不自动应用更改。
- 凭证只记录是否已配置。扫描前需启用插件和 xworkmate_env_sync_enabled 开关。

## 安装与启用

先检查当前 XWorkmate 配置，已内置的组件无需重复注册。

```sh
dsh plugin add @ai-workspace-lab/dsh-env-sync
```

上架后在插件市场（`dshmarket`）搜索 `@ai-workspace-lab/dsh-env-sync`，安装到当前配置并启用。手动注册时仅应用一次以下 `cordis.patch.yml`。

```yaml
- insert:
    - id: env-sync
      name: "@ai-workspace-lab/dsh-env-sync"
      config:
        enabled: false
        featureFlagKey: "xworkmate_env_sync_enabled"
        vaultEnv: "prod"
```

## 兼容性矩阵

| 组件 | 目标环境 |
| --- | --- |
| DSH | 0.4.0-rc.1 |
| XWorkmate | v1.2.7 |
| Node.js | >=22.0.0 |
| Desktop | 本地主机 |
| Cloud-Web | 依赖配套主机服务，待实机验证。 |

## 协议与合规声明

[Apache-2.0](./LICENSE) + [MITNC-1.0](./LICENSE-MITNC-1.0). 附加条款仅适用于 Shipyard 原创部分及修改，限制特定主体使用。组合条款属于源码可用许可，保留上游原许可。

**No-Anthropic**。本包不依赖 Anthropic SDK 或模型，无需 Claude Code。

## 关于 XWorkmate


Powered by [XWork Technologies 官网](https://xworktech.com/)

[XWorkmate](https://xworktech.com/products/xworkmate/) 是 DeepSeek Harness 发行版。本插件面向 XWorkmate v1.2.7 和 DSH 0.4.0-rc.1。

Desktop + Cloud-Web · Apache-2.0 + MITNC-1.0 · No-Anthropic
