<p align="center">
  <img src="./assets/branding/xmate_desktop_logo.png" alt="XWorkmate Logo" width="140"/>
</p>

![XWorkmate App](./assets/product.png)

[![License](https://img.shields.io/badge/license-Apache--2.0-2ea44f.svg)](./LICENSE) [![Flutter](https://img.shields.io/badge/Flutter-3.x-02569B.svg?logo=flutter&logoColor=white)](https://flutter.dev/) [![Dart](https://img.shields.io/badge/Dart-3.x-0175C2.svg?logo=dart&logoColor=white)](https://dart.dev/) [![DSH](https://img.shields.io/badge/DSH-0.4.0--rc.1-111827.svg)](https://github.com/ai-workspace-lab/deepseek-harness) [![Platforms](https://img.shields.io/badge/platforms-macOS%20%7C%20Windows%20%7C%20Linux%20%7C%20iOS%20%7C%20Android-111827.svg)](./README.md)

# xworkmate-app

> 好用的 AI 生产力工具，不是把所有功能硬焊进一个 App，而是站在活跃的插件内核上，把身份、内网、模型、记忆、连接器和工程规范拧成一套开箱即用、又能自由生长的发行版。

XWorkmate (`v1.2.11`) is an AI workspace distribution built around **DeepSeek Harness (`dsh@0.4.0-rc.1`)** (`dsh-distro/`) hosted by a cross-platform **Flutter thin shell** (`lib/shell/`).

XWorkmate is licensed under **[Apache-2.0](./LICENSE)**. You can download the source code from this repository or download release builds from [GitHub Releases](https://github.com/shipyard-products/xworkmate-app/releases) for free, and use, modify, and redistribute the software under that license. Third-party model providers, APIs, and hosted services may have their own terms and charges.

XWorkmate 采用 **Apache-2.0** 开源协议，可免费下载源码或发布版本，并按照该协议使用、修改和分发。第三方模型、API 及托管服务可能另有使用条款和费用。

## 🤖 一句话让 AI 帮你配置（Human + AI）

把本仓库交给任意 AI 助手（XWorkmate、DeepSeek App、Antigravity、Codex、Claude Code），复制下面任意一句话即可让 AI 自主完成配置与验收：

- **一键复现发行版（公共 Skill）**：
  > “请阅读 `.agents/skills/xworkmate-dsh-distro-setup/SKILL.md`，在不修改 `@deepseek-ai/*` 内核的前提下复现 XWorkmate 发行版到我的本地 DSH profile 并完成验收。”
- **一句话接入模型与 API Key**：
  > “请阅读 `docs/howto/api-keys-and-ai-setup.md`，检查我本地 `$DSH_HOME/.credentials.yaml` 和 `cordis.patch.yml`，帮我接入 Google AI Studio / NVIDIA NIM / Ollama Cloud / 通用网关并测试连接。”
- **一句话接通 Connectors 与 Subagents**：
  > “请检查 `dsh-connectors`（GitHub / 远程 MCP）、`dsh-subagent-antigravity`（`agy`）与 `dsh-subagent-claude-code` 的启用与凭据状态，并协助验证连通性。”

## 🔑 支持的 API Key（速览）

所有密钥通过 `$DSH_HOME/.credentials.yaml` 或环境变量解析，**在设置页保存后立即生效、无需重启**；完整矩阵、多账号池配额与 `HTTP 400/401/429` 排障见 **[API Key 与 AI 协同配置指南](./docs/howto/api-keys-and-ai-setup.md)**。

| 提供方 / 能力 | 设置页 | 默认凭据键 (`apiKeyEnv`) |
| --- | --- | --- |
| **Google AI Studio (Gemini / Gemma)** | 设置 → `Google AI Studio` | `GEMINI_API_KEY`（兼容 `GOOGLE_API_KEY`） |
| **NVIDIA NIM** | 设置 → `NVIDIA NIM` | `NVIDIA_API_KEY` |
| **Ollama Cloud** | 设置 → `Ollama Cloud` | `OLLAMA_API_KEY` |
| **通用 / 自托管 OpenAI 兼容网关** | 设置 → `模型` | `DEEPSEEK_API_KEY` / `OPENAI_API_KEY` / `ANTHROPIC_API_KEY` |
| **Subagents & Connectors** | `Agent 预设` / `Connectors` | `agy` / Claude 登录态、GitHub Device Flow / `gh` SSO、远程 MCP |

## 📦 下载与仓库

- **官网 / 下载中心**：[www.svc.plus](https://www.svc.plus) · [console.svc.plus/download](https://console.svc.plus/download) · [GitHub Releases](https://github.com/ai-workspace-lab/xworkmate-app/releases)
- **一键安装（macOS / Linux）**：`curl -sfL https://install.svc.plus/xworkmate-app | bash -`
- **架构与踩坑全集（6 篇）**：[xworkmate-dsh-distro](https://github.com/ai-workspace-services/knowledge/tree/main/docs/reference/xworkmate-dsh-distro)
- **核心生态**：[deepseek-harness](https://github.com/ai-workspace-lab/deepseek-harness) · [xconnect-one](https://github.com/ai-workspace-xstream/xconnect-one) · [dsh-connectors](https://github.com/ai-workspace-lab/dsh-connectors) · [dsh-nvidia-cloud-provider](https://github.com/ai-workspace-lab/dsh-nvidia-cloud-provider) · [dsh-subagent-antigravity](https://github.com/ai-workspace-lab/dsh-subagent-antigravity) · [dsh-mobile-plugin](https://github.com/ai-workspace-lab/dsh-mobile-plugin) · [dsh-workbench-analytics](https://github.com/ai-workspace-lab/dsh-workbench-analytics)

## 🔌 MCP 客户端 | MCP client

通过 [dsh-connectors](./dsh-distro/packages/dsh-connectors/README.zh.md)，XWorkmate 可以连接支持 **Streamable HTTP** 或 **SSE** 的远程 MCP server，并将发现的工具自动注册到 DSH Agent 会话中。连接支持 Bearer token、自定义请求头、OAuth 2.0 或无认证方式。

Through [dsh-connectors](./dsh-distro/packages/dsh-connectors/README.md), XWorkmate acts as an MCP client: it connects to remote MCP servers over **Streamable HTTP** or **SSE** and automatically registers discovered tools in DSH agent sessions.

## 🏠 自托管与部署 | Self-hosting and deployment

- **本地运行**：按下方 Quick Start 从源码运行 Flutter 客户端，或参阅 [公共部署 Skill](./.agents/skills/xworkmate-dsh-distro-setup/SKILL.md) 在本地 DSH profile 中复现发行版。模型可使用自己的 API Key，也可接入自托管的 OpenAI 兼容网关。
- **Cloud-Web**：在具备 Node.js 24+、pnpm 和 systemd 的 Linux 主机上，以 root 或 sudo 运行 [deploy/cloud-web/install-cloud-web.sh](./deploy/cloud-web/install-cloud-web.sh)，即可安装 Cloud-Web 运行时：

  ```bash
  sudo bash deploy/cloud-web/install-cloud-web.sh
  # 配置 /etc/xworkmate/cloud-web.env 后启动
  sudo systemctl enable --now xworkmate-web.service
  ```

  默认监听 `127.0.0.1:19387`。安装脚本会把仓库目录复制到 `/opt/xworkmate-cloud-web`，运行前请确认该目录不包含不应复制的本地凭据文件。
- **远程服务**：Bridge、远程桌面等远程服务是独立组件，见 [远程服务部署指南](./deploy/svc-plus/README.md)。

## 🚀 Quick Start

```bash
git clone https://github.com/ai-workspace-lab/xworkmate-app.git
cd xworkmate-app
flutter pub get && flutter analyze && flutter test && flutter run -d macos
```

构建与校验 `dsh-distro`（需要 Node.js `>=24.0.0` 与 `pnpm`）：

```bash
cd dsh-distro && pnpm install && pnpm run build && pnpm run test && pnpm run verify:distro
```

## 🧩 17 个 DSH 生态插件（awesome-dsh-plugin 收录）

2026 年 12 月 30 日，围绕 XWorkmate / Shipyard 生态打造的 **17 个 DSH 插件** 正式完成 [awesome-dsh-plugin](https://awesome-dsh-plugin.com) 商店仓库收录，全部仓库已迁移至 [`shipyard-products`](https://github.com/shipyard-products) 组织（npm scope 保持 `@ai-workspace-lab`），并提供预构建 `.tgz` 一行命令安装：

- **工作台与界面体验（2）**：`dsh-workbench-analytics`、`xworkmate-ui`
- **云端模型接入（2）**：`dsh-aistudio-cloud-provider`、`dsh-nvidia-cloud-provider`
- **子智能体与协作（2）**：`dsh-subagent-acp`、`dsh-subagent-antigravity`
- **可观测与连接器（3）**：`dsh-connector-otel-prom`、`dsh-connector-owl`、`dsh-connectors`
- **多端同步与远程连接（4）**：`dsh-bridge-connector`、`dsh-cloud-handoff`、`dsh-env-sync`、`dsh-xconnect-one`
- **SRE 闭环、配置备份与发布编排（4）**：`dsh-sre-agent-loop`、`dsh-profile-backup-rollback-and-cloud-sync`、`dsh-release-agent-loop`、`dsh-release-orchestrator#dsh-plugin`

👉 查看完整仓库链接、版本与一行安装命令：**[docs/dsh-plugin-ecosystem.md](./docs/dsh-plugin-ecosystem.md)** · [awesome-dsh-plugin.com](https://awesome-dsh-plugin.com) · [github.com/shipyard-products](https://github.com/shipyard-products)

## 📚 文档索引

- **[DSH 生态 17 插件目录（awesome-dsh-plugin）](./docs/dsh-plugin-ecosystem.md)**（全部仓库链接、版本与 `.tgz` 一行安装命令）
- **[API Key 与 AI 协同配置指南](./docs/howto/api-keys-and-ai-setup.md)**（凭据优先级、全量矩阵、YAML 示例、排障）
- **[公共部署 Skill](./.agents/skills/xworkmate-dsh-distro-setup/SKILL.md)**（上游 DSH 一键复现与验收）
- **[DSH Distribution Manifest](./dsh-distro/distro.manifest.json)**
- **[架构总览](./docs/architecture/README.md)** · **[核心测试用例](./docs/cases/README.md)** · **[CHANGELOG](./CHANGELOG.md)**

---

如果你也在把自己的 AI 工具从“玩具”改造成真正能天天扛活的“生产力工作台”，欢迎点个 Star、提 Issue 或直接一起交流！

## License

XWorkmate is licensed under the **[Apache License 2.0](LICENSE)** (`Apache-2.0`).

第三方及上游组件按照各自的许可证分发，相关许可证和声明保持不变。例如，部分 DSH 插件采用 MIT 许可证，具体见各插件目录下的 `LICENSE` 和 `NOTICE` 文件。

Third-party and upstream components remain under their respective licenses. See the `LICENSE` and `NOTICE` files in each plugin directory.

## 参与贡献与安全 | Contributing and security

- [贡献指南 | Contributing](./CONTRIBUTING.md)
- [安全说明 | Security](./SECURITY.md)
