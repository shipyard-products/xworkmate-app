# API Key 与 AI 协同配置指南

本文档面向人类用户与 AI 助手（XWorkmate、DeepSeek App、Antigravity、Codex、Claude Code），提供 XWorkmate（`v1.2.7` / `dsh@0.4.0-rc.1`）的凭据解析规则、内置 **LiteLLM 资源中心 + Vault KV 同步（One Account · Run Anywhere）** 配置流程、直连云供应商与商店可选独立插件矩阵，以及常见排障方法。

---

## 1. 给 AI Agent 的权威上下文契约

| 维度 | 真相源路径 / 规则 | 说明 |
| --- | --- | --- |
| 发行版清单 | [`dsh-distro/distro.manifest.json`](../../dsh-distro/distro.manifest.json) | 内核版本（`dsh@0.4.0-rc.1`）、远程服务地址、内置（24 项 desktop / 19 项 cloud-web）与 `optionalPlugins` 列表 |
| Profile 插件与补丁 | [`dsh-distro/profile/package.json`](../../dsh-distro/profile/package.json)、[`dsh-distro/profile/cordis.patch.yml`](../../dsh-distro/profile/cordis.patch.yml) | 默认启用的 Bundle 列表与顶层叠加补丁 |
| 统一架构设计记录 | [`docs/architecture/litellm-vault-account-unification.md`](../architecture/litellm-vault-account-unification.md) | `dsh-litellm-panel × Vault KV × dsh-xworkmate-account` 架构诊断、安全边界与实施记录 |
| 运行时主目录 `$DSH_HOME` | XWorkmate 桌面端：系统 Application Support 下的 `dsh-home`（macOS 为 `~/Library/Application Support/plus.svc.xworkmate/dsh-home`）<br/>上游 DSH CLI / Desktop：`$DSH_HOME` 或 `~/.dsh` | 运行时配置、会话日志与本地 profile 存放位置 |
| 凭据真源与安全红线 | **账号 Vault KV 内存注水（推荐默认）** > `$DSH_HOME/.credentials.yaml`（离线/无账号场景） > 启动环境变量 > 项目 `.env` | **严禁**将真实密钥写入 `cordis.patch.yml`、代码、日志、文档或截图；账号就绪后自动清除陈旧本地 `resource-center/litellm.key` |

---

## 2. 默认入口：LiteLLM 资源中心 (`dsh-litellm-panel`) + Vault KV 同步

XWorkmate 默认内置 **`dsh-litellm-panel`** 作为统一资源中心与模型入口，并严格通过 **`@ai-workspace-lab/dsh-xworkmate-account` (`svcplusAccount.invokeCloudSync`)** 访问 `xworkmate-bridge` 的 Vault KV v2 服务（`vault://kv/<env>/users/<tenantId>/<accountId>/cli`）。

### 2.1 One Account · Run Anywhere 安全机制

1. **跨端自动恢复（Zero-Disk Hydration）**：桌面端监听 `svcplus-account/state-changed`，账号状态进入 `signed-in` 且 `syncStatus === 'ready'` 时，自动从 Vault KV 拉取 `cli` 命名空间下的密钥并**仅注入内存**（`process.env` + `ctx.credentials`），同时清除陈旧的 `resource-center/litellm.key`，实现换机登录即用且零明文落盘。
2. **登出即刻清零**：监听 `svcplus-account/signed-out` 与 `svcplus-account/session-expired`，立即从 `process.env` 与 `ctx.credentials` 删除已注水密钥、清除本地 `litellm.key` 并停止网关 MCP 子插件，防止同一主机跨账号串 Key。
3. **Cloud-Web 租户隔离 (`/litellm-panel/vault`)**：普通登录租户在 Cloud-Web 可管理自己隔离路径下的专属 API Key（`vault.list` / `vault.put` / `vault.delete`），响应仅返回键名、`configured` 状态与 `vaultPath`（严禁回显明文）；共享宿主环境下普通租户写入**不会**修改共享宿主 `process.env`（仅 `admin`/`operator`、桌面 loopback 或 `DSH_WORKSPACES_MODE=space` 同步运行态）。
4. **别名镜像**：`GEMINI_API_KEY` 与 `GOOGLE_AI_STUDIO_API_KEY` 在写入/删除/注水时双向镜像；`LITELLM_API_KEY` 自动同步至 `DSH_LITELLM_KEY`。

### 2.2 预设但非强制的快捷 API Key 按钮

Vault KV 同步卡片提供 6 个常用预设按钮（仍支持输入任意大写 `KEY_NAME`）：

- `LITELLM_API_KEY`（LiteLLM 网关 Virtual Key）
- `GEMINI_API_KEY`（Google AI Studio / Vertex Express，后端自动镜像 `GOOGLE_AI_STUDIO_API_KEY`）
- `NVIDIA_API_KEY`（NVIDIA NIM）
- `OLLAMA_API_KEY`（Ollama Cloud）
- `OPENAI_API_KEY`（OpenAI）
- `OPENROUTER_API_KEY`（OpenRouter）

### 2.3 双来源模型管理（内置聚合，替代 3 个默认内置 Provider 插件）

在 `dsh-litellm-panel` 的 **模型** 页可同时管理两类模型来源：

- **模式 A：LiteLLM 统一网关（推荐默认）**：连接网关并同步模型目录、MCP 服务器、Skill Hub 与消耗审计（`providerId: litellm`）。
- **模式 B：内置直连云供应商（Direct Providers）**：直接消费 Vault KV 注入内存的 API Key，通过 `configEditor` 写入 `llm-pi-ai`，无需额外安装独立 Provider 插件：

| 直连供应商 ID | 显示名 | Base URL | 环境变量 (`apiKeyEnv`) | 说明 |
| --- | --- | --- | --- | --- |
| `google-aistudio` | Google AI Studio | `https://generativelanguage.googleapis.com/v1beta/openai` | `GEMINI_API_KEY`（兼容 `GOOGLE_AI_STUDIO_API_KEY`） | 支持识别 `AIza...`（AI Studio）与 `AQ....`（Vertex Express 提示） |
| `nvidia-nim` | NVIDIA NIM | `https://integrate.api.nvidia.com/v1` | `NVIDIA_API_KEY` | 拉取 `/models` 目录并勾选写入对话模型列表 |
| `ollama-cloud` | Ollama Cloud | `https://ollama.com/v1` | `OLLAMA_API_KEY` | 拉取 `/models` 目录并勾选写入对话模型列表 |

---

## 3. DSH Market 可选独立插件（非内置）

以下 3 个独立 Provider 插件已从 XWorkmate App 默认内置列表（`profile/package.json` 与 `distro.manifest.json -> defaultPlugins`）移出，转入 `optionalPlugins` 并继续维护独立仓库。若你需要高级多账号池、冷却轮换、热力图或 Ollama Native `/api/chat`，可在 DSH Market 按需安装：

| 插件包名 | 适用场景 | 默认凭据键 (`apiKeyEnv`) |
| --- | --- | --- |
| `@ai-workspace-lab/dsh-aistudio-cloud-provider` | 需要 Google AI Studio 多账号池与 RPM/RPD/TPM/月预算限额 | `GEMINI_API_KEY`（兼容 `GOOGLE_API_KEY`） |
| `@ai-workspace-lab/dsh-nvidia-cloud-provider` | 需要 NVIDIA NIM 多账号轮换与 429 自动冷却 | `NVIDIA_API_KEY` |
| `@goodandready/dsh-ollama-cloud-provider` | 需要 Ollama Native `/api/chat`、余额统计与 `/ollama` 快捷指令 | `OLLAMA_API_KEY` |

---

## 4. 其他内建能力与本地离线凭据优先级

| 能力类别 | 入口 / 插件 | 默认凭据键 (`apiKeyEnv`) | 备注 |
| --- | --- | --- | --- |
| **通用多模型 / 自托管网关** | `@deepseek-ai/dsh-llm-pi-ai`（DSH 内置） | `DEEPSEEK_API_KEY` / `OPENAI_API_KEY` / 自定义 `*API_KEY` | 支持官方厂商目录与任意 OpenAI 兼容网关 |
| **子智能体（Subagents）** | [`@ai-workspace-lab/dsh-subagent-antigravity`](../../dsh-distro/packages/dsh-subagent-antigravity/README.md) / `@deepseek-ai/dsh-subagent-claude-code` | `GEMINI_API_KEY`（`agy`）/ `ANTHROPIC_API_KEY`（Claude） | 仅桌面端内置；Cloud-Web 严格禁用本地子智能体与 Claude |
| **连接器与远程 MCP** | [`@ai-workspace-lab/dsh-connectors`](../../dsh-distro/packages/dsh-connectors/README.md) | 加密存于 DSH Credential Store（`connectors/<id>`） | 支持 GitHub 内置 MCP 与 Streamable HTTP / SSE 远程 MCP |
| **XWorkmate 账号与托管网桥** | `@ai-workspace-lab/dsh-xworkmate-account` + `@ai-workspace-lab/dsh-bridge-connector` | `accounts.svc.plus` 登录态 + `BRIDGE_AUTH_TOKEN` | 统一路由至 `https://bridge.svc.plus/acp/rpc`；未登录时 fail-closed |

未登录账号时，DSH 仍按以下本地优先级解析凭据：

1. `$DSH_HOME/.credentials.yaml`（最高优先级）
2. 启动进程环境变量
3. 当前工作目录 `.env`
4. `$DSH_HOME/.env`

---

## 5. 声明式 `cordis.patch.yml` 示例（仅引用 `apiKeyEnv`）

切勿将真实密钥硬编码到 YAML；统一使用 `apiKeyEnv` 引用环境变量名：

```yaml
- id: llm-pi-ai
  name: "@deepseek-ai/dsh-llm-pi-ai"
  config:
    providers:
      custom-gateway:
        displayName: Custom OpenAI Gateway
        apiKeyEnv: CUSTOM_GATEWAY_API_KEY
        api: openai-completions
        baseURL: https://gateway.example.com/v1
        models:
          - id: deepseek-chat
            name: DeepSeek Chat
            contextWindow: 131072
```

---

## 6. 连接测试排障速查（HTTP 400 / 401 / 429）

- **测试连接返回 `HTTP 400`（如 Google AI Studio `不可访问 · HTTP 400`）**：
  1. 先确认 Vault KV 中已写入有效的 `GEMINI_API_KEY`（`AIza...` 为 AI Studio；`AQ....` 为 Vertex AI Express，需走 LiteLLM / Express Mode 路由）；
  2. 检查当前网络出口地区（Google AI Studio 在受限地区会返回 `HTTP 400: User location is not supported`）；
  3. 先切换通用模型（如 `gemini-2.5-flash`）做连通性探活，再验证预览版或 Gemma 模型。
- **`HTTP 401 / 403`**：密钥无效、已吊销或无权访问目标端点；在 **LiteLLM 资源中心 → Vault KV 同步** 中更新密钥即可热生效（桌面端自动注水内存）。
- **`HTTP 429`**：触发官方 RPM/TPM/RPD 限流；建议接入 LiteLLM 网关做统一配额调度，或从 DSH Market 安装对应独立 Provider 插件使用多账号池轮换。
- **托管网桥 / Vault KV 不可用**：检查是否已完成 `accounts.svc.plus` 登录并同步有效的 `BRIDGE_AUTH_TOKEN`（Cloud-Web 下检查 Reverse-SSO `xc_session` 登录态）。
