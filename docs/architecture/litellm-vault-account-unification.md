# `dsh-litellm-panel` × Vault KV × `dsh-xworkmate-account` 架构统一与内置收敛设计

- **状态**：阶段 1 + 阶段 2 已在分支 `feat/litellm-vault-account-unify` 本地实现并验证通过；阶段 3（独立上游仓库同步）待执行
- **基线**：`dsh-v0.4.0-rc.1` / `xworkmate-app` `origin/main` (`5020fecb`)
- **相关包**：`dsh-distro/packages/dsh-xworkmate-account`、`dsh-distro/packages/dsh-litellm-panel`

---

## 一、架构诊断与 5 项核心差距清单

| 维度 | 改造前现状 | 缺口 / 风险 | 当前状态 |
| --- | --- | --- | --- |
| 1. 跨端自动恢复（Hydration） | 仅有 `vault.list` / `vault.put` / `vault.delete`；写入时仅注入当前进程内存，重启或换机后不自动从 Vault 拉回 | 换机登录仍需手动粘贴 Key，违背 One Account · Run Anywhere | **阶段 1 已完成**（监听 `svcplus-account/state-changed`，`syncStatus === 'ready'` 自动拉取注水） |
| 2. 零落盘与登出清场 | `store.js` 将 Virtual Key 明文落盘到 `resource-center/litellm.key`（0600），且未订阅登出/过期事件 | 登出或切账号后存在跨账号残留串 Key 风险 | **阶段 1 已完成**（注水后删除 `litellm.key`；订阅 `signed-out` / `session-expired` 全量清零） |
| 3. 桌面端与 Cloud-Web 路径分裂 | `dsh-litellm-panel/lib/index.js` 重复维护 `resolveCloudBridgeCredentials`；`vault.put/delete` 仅限 `admin`/`operator` | 认证、缓存与脱敏逻辑两处分叉；Cloud-Web 普通租户无法管理本人隔离 Vault KV | **阶段 1 已完成**（统一收口到 `svcplusAccount.invokeCloudSync`；开放租户隔离路由 `/litellm-panel/vault`） |
| 4. 替代 3 个内置 Cloud Provider | `PRESET_VAULT_KEYS` 缺 `NVIDIA_API_KEY` / `OLLAMA_API_KEY`；仅写入单个 `litellm` provider | 移除 3 个内置 Provider 插件后无法直连 Google AI Studio / NVIDIA NIM / Ollama Cloud | **阶段 1 + 2 已完成**（新增 `direct-providers.js` 与模型页直连管理；6 预设按钮收敛；3 插件转入 `optionalPlugins`） |
| 5. 上游独立仓库漂移 | `shipyard-products/dsh-litellm-panel` 停留在旧版（无 Vault KV、无只读租户视图） | 后续发版容易两边分叉，商店版本滞后 | **阶段 3 待办** |

---

## 二、`One Account · Run Anywhere` 安全架构

```mermaid
flowchart TB
    Account["dsh-xworkmate-account (svcplusAccount)<br/>唯一身份与 Broker 出口"]
    Bridge["xworkmate-bridge (/acp/rpc)<br/>vault_user_kv_rpc.go (TTL ≤ 900s)"]
    Vault["Vault KV v2<br/>vault://kv/<env>/users/<tenantId>/<accountId>/cli"]
    Panel["dsh-litellm-panel<br/>Zero-Disk Hydration + 登出清场"]
    Gateway["模式 A: LiteLLM 统一网关<br/>(providerId: litellm + MCP + Skill Hub)"]
    Direct["模式 B: 内置直连聚合<br/>(google-aistudio / nvidia-nim / ollama-cloud)"]

    Account -->|"invokeCloudSync(method, params, { req })"| Bridge
    Bridge -->|"按 TenantID + AccountID 强隔离"| Vault
    Vault -->|"list -> get (仅内存)"| Panel
    Account -. "state-changed / signed-out / session-expired" .-> Panel
    Panel --> Gateway
    Panel -->|"configEditor -> llm-pi-ai"| Direct
```

### 安全边界

1. **统一身份归口**：移除 `dsh-litellm-panel/lib/index.js` 中的 `resolveCloudBridgeCredentials` 与原始 `/acp/rpc` 请求；桌面端（Keychain `BRIDGE_AUTH_TOKEN`）与 Cloud-Web（Reverse-SSO `xc_session`）全部通过 `svcplusAccount.invokeCloudSync(method, params, { req })` 访问。
2. **Cloud-Web 短缓存与错误脱敏**：`SvcPlusAccountService` 内置 30 秒 SHA-256 cookie-keyed 缓存（上限 128 项，在 `signOut` 与 `dispose` 时清空），错误信息自动脱敏 `xc_session`、`bridgeToken` 与 `params.value`。
3. **租户权限分层**：
   - `/litellm-panel` 网关管理操作继续仅限 `admin` / `operator`（其他角色返回 `403`）。
   - `/litellm-panel/vault` 对桌面 loopback 与任意已认证 Cloud-Web SSO 角色开放（未登录返回 `401`，跨站 `sec-fetch-site: cross-site` 返回 `403`）。
   - `canApplyVaultSecretToRuntime`：仅桌面 loopback、`DSH_WORKSPACES_MODE === 'space'`、或 `admin`/`operator` 才允许将写入/删除的密钥同步到运行态 `process.env`；共享宿主下的 Cloud-Web 普通租户严格只写本人隔离 Vault KV 路径，零污染宿主 `process.env`。
4. **Zero-Disk 与登出清零**：
   - 账号就绪注水成功后立即调用 `store.clearKey()` 删除 `resource-center/litellm.key`。
   - `GEMINI_API_KEY` ↔ `GOOGLE_AI_STUDIO_API_KEY` 双向镜像，`LITELLM_API_KEY` → `DSH_LITELLM_KEY`。
   - `signed-out` / `session-expired` 触发 `wipeAccountSecrets()`：清空所有已注水环境变量、`ctx.credentials`、本地 `litellm.key` 并停止 MCP 子插件。

---

## 三、聚合替代 3 个 Cloud Provider 与发行版收敛

- **预设 Key 按钮**（`PRESET_VAULT_KEYS`，仅快捷填充，非强制依赖，支持任意自定义大写 `KEY_NAME`）：
  `['LITELLM_API_KEY', 'GEMINI_API_KEY', 'NVIDIA_API_KEY', 'OLLAMA_API_KEY', 'OPENAI_API_KEY', 'OPENROUTER_API_KEY']`
- **内置直连聚合**（`dsh-distro/packages/dsh-litellm-panel/lib/direct-providers.js`）：
  - `google-aistudio` → `https://generativelanguage.googleapis.com/v1beta/openai`（`GEMINI_API_KEY` / 别名 `GOOGLE_AI_STUDIO_API_KEY`）
  - `nvidia-nim` → `https://integrate.api.nvidia.com/v1`（`NVIDIA_API_KEY`）
  - `ollama-cloud` → `https://ollama.com/v1`（`OLLAMA_API_KEY`）
- **发行版收敛（保留源码与可选安装）**：
  - 从 `dsh-distro/profile/package.json`、`dsh-distro/profile/compatibility.json` 与 `dsh-distro/distro.manifest.json`（`defaultPlugins` 及 `editions['cloud-web'].excludedBundles`）移出 3 个云供应商插件。
  - 将 3 个插件登记到 `distro.manifest.json -> optionalPlugins`（`builtIn: false`、`enabled: false`、`userToggleable: true`、`removable: true`）。
  - 保留 `packages/dsh-{aistudio,nvidia,ollama}-cloud-provider` 目录继续维护，且不加入 `RETIRED_BUNDLED_PLUGINS`，保障用户可从 DSH Market 按需安装且不被重启清除。

---

## 四、阶段 1 + 阶段 2 实测验收结果

| 校验项 | 命令 | 结果 |
| --- | --- | --- |
| `dsh-xworkmate-account` 类型/构建/测试 | `pnpm --filter @ai-workspace-lab/dsh-xworkmate-account run typecheck && build && test` | **PASS**（6 files / 41 passed） |
| `dsh-litellm-panel` 语法与单元测试 | `node --test packages/dsh-litellm-panel/tests/*.test.mjs` | **PASS**（10 passed / 0 failed） |
| Distro 工作区构建 | `pnpm run build` | **PASS** |
| Host 与多租户集成测试 | `node --test scripts/host.test.mjs scripts/multi-tenant-plugins.test.mjs` | **PASS**（11 + 5 = 16 passed） |
| 发行版总门禁 | `pnpm run verify:distro` | **PASS**（`24 bundles verified, @deepseek-ai/dsh@0.4.0-rc.1, dump-config rendered 266 entries`） |
