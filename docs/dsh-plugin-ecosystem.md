# XWorkmate / Shipyard DSH 生态 17 插件目录（awesome-dsh-plugin 收录）

2026 年 12 月 30 日，围绕 XWorkmate / Shipyard 生态打造的 **17 个 DSH 插件** 正式完成 [awesome-dsh-plugin](https://awesome-dsh-plugin.com) 商店仓库收录。

全部仓库已统一迁移至 GitHub 组织 [`shipyard-products`](https://github.com/shipyard-products)（npm scope 保持 `@ai-workspace-lab`），所有插件均提供 GitHub Release 预构建 `.tgz` 包，一行命令即可安装，也可在 DSH Market 商店搜索直接使用。

> 返回主仓库 README：[`../README.md`](../README.md) · 插件市场：[awesome-dsh-plugin.com](https://awesome-dsh-plugin.com) · 组织主页：[github.com/shipyard-products](https://github.com/shipyard-products)

---

## 一、工作台与界面体验（2 个）

### 1. `dsh-workbench-analytics`（`v0.2.1`）

工作台分析仪表盘：KPI 概览、贡献热力图、负载趋势与待办看板，支持中英文实时切换。

- 仓库：<https://github.com/shipyard-products/dsh-workbench-analytics>

```bash
dsh plugin add https://github.com/shipyard-products/dsh-workbench-analytics/releases/download/v0.2.1/ai-workspace-lab-dsh-workbench-analytics-0.2.1.tgz
```

### 2. `xworkmate-ui`（`v1.2.0`）

为 DSH 提供 XWorkmate 品牌化界面、布局与主屏体验。

- 仓库：<https://github.com/shipyard-products/xworkmate-app/tree/main/dsh-distro/packages/xworkmate-ui>

```bash
dsh plugin add https://github.com/shipyard-products/xworkmate-app/releases/download/xworkmate-ui-v1.2.0/ai-workspace-lab-xworkmate-ui-1.2.0.tgz
```

---

## 二、云端模型接入（2 个）

### 3. `dsh-aistudio-cloud-provider`（`v0.1.1`）

连接 Google AI Studio Gemini 模型，支持矩阵账号与按账号配额管理。

- 仓库：<https://github.com/shipyard-products/dsh-aistudio-cloud-provider>

```bash
dsh plugin add https://github.com/shipyard-products/dsh-aistudio-cloud-provider/releases/download/v0.1.1/ai-workspace-lab-dsh-aistudio-cloud-provider-0.1.1.tgz
```

### 4. `dsh-nvidia-cloud-provider`（`v0.1.40`）

NVIDIA NIM 云端模型接入，支持动态模型发现、工具调用与思考流，适配 DSH `0.4.0-rc.1`。

- 仓库：<https://github.com/shipyard-products/dsh-nvidia-cloud-provider>

```bash
dsh plugin add https://github.com/shipyard-products/dsh-nvidia-cloud-provider/releases/download/v0.1.40/ai-workspace-lab-dsh-nvidia-cloud-provider-0.1.40.tgz
```

---

## 三、子智能体与协作（2 个）

### 5. `dsh-subagent-acp`（`v0.1.1`）

外部 ACP 子代理插件，支持 Gemini CLI、Codex ACP 与隔离 git worktree 修复。

- 仓库：<https://github.com/shipyard-products/dsh-subagent-acp>

```bash
dsh plugin add https://github.com/shipyard-products/dsh-subagent-acp/releases/download/v0.1.1/ai-workspace-lab-dsh-subagent-acp-0.1.1.tgz
```

### 6. `dsh-subagent-antigravity`（`v0.1.1`）

通过官方 Antigravity CLI 无头模式运行一次性 Google Antigravity 子智能体。

- 仓库：<https://github.com/shipyard-products/dsh-subagent-antigravity>

```bash
dsh plugin add https://github.com/shipyard-products/dsh-subagent-antigravity/releases/download/v0.1.1/ai-workspace-lab-dsh-subagent-antigravity-0.1.1.tgz
```

---

## 四、可观测与连接器（3 个）

### 7. `dsh-connector-otel-prom`（`v0.1.1`）

对接 OTel、Prometheus、VictoriaMetrics、Loki 与 Alertmanager 的 Vault 托管只读可观测连接器。

- 仓库：<https://github.com/shipyard-products/dsh-connector-otel-prom>

```bash
dsh plugin add https://github.com/shipyard-products/dsh-connector-otel-prom/releases/download/v0.1.1/ai-workspace-lab-dsh-connector-otel-prom-0.1.1.tgz
```

### 8. `dsh-connector-owl`（`v0.1.1`）

基于 Vault KV v2 凭据解析与 stdio MCP 服务的观测云 Owl 只读连接器。

- 仓库：<https://github.com/shipyard-products/dsh-connector-owl>

```bash
dsh plugin add https://github.com/shipyard-products/dsh-connector-owl/releases/download/v0.1.1/ai-workspace-lab-dsh-connector-owl-0.1.1.tgz
```

### 9. `dsh-connectors`（`v0.1.1`）

带设置界面与 DSH 凭据存储集成的远程 MCP 与云端连接器中心插件。

- 仓库：<https://github.com/shipyard-products/dsh-connectors>

```bash
dsh plugin add https://github.com/shipyard-products/dsh-connectors/releases/download/v0.1.1/ai-workspace-lab-dsh-connectors-0.1.1.tgz
```

---

## 五、多端同步与远程连接（4 个）

### 10. `dsh-bridge-connector`（`v0.1.0`）

通过统一 `/acp/rpc` 桥接与 XWorkmate 账号凭据，将 ACP 客户端连接至 XWorkmate。

- 仓库：<https://github.com/shipyard-products/xworkmate-app/tree/main/dsh-distro/packages/dsh-bridge-connector>

```bash
dsh plugin add https://github.com/shipyard-products/xworkmate-app/releases/download/dsh-bridge-connector-v0.1.0/ai-workspace-lab-dsh-bridge-connector-0.1.0.tgz
```

### 11. `dsh-cloud-handoff`（`v0.1.0`）

通过云端中继接力与增量恢复，在 XWorkmate 桌面端与 Cloud-Web 之间同步会话。

- 仓库：<https://github.com/shipyard-products/xworkmate-app/tree/main/dsh-distro/packages/dsh-cloud-handoff>

```bash
dsh plugin add https://github.com/shipyard-products/xworkmate-app/releases/download/dsh-cloud-handoff-v0.1.0/ai-workspace-lab-dsh-cloud-handoff-0.1.0.tgz
```

### 12. `dsh-env-sync`（`v0.1.0`）

扫描环境清单、推送零密钥快照，并比对本地与 Cloud-Web 环境差异。

- 仓库：<https://github.com/shipyard-products/xworkmate-app/tree/main/dsh-distro/packages/dsh-env-sync>

```bash
dsh plugin add https://github.com/shipyard-products/xworkmate-app/releases/download/dsh-env-sync-v0.1.0/ai-workspace-lab-dsh-env-sync-0.1.0.tgz
```

### 13. `dsh-xconnect-one`（`v0.1.0`）

为 XWorkmate DSH 发行版提供内置 XConnect-One 零信任覆盖网络远程连接插件。

- 仓库：<https://github.com/shipyard-products/xworkmate-app/tree/main/dsh-distro/packages/dsh-xconnect-one>

```bash
dsh plugin add https://github.com/shipyard-products/xworkmate-app/releases/download/dsh-xconnect-one-v0.1.0/ai-workspace-lab-dsh-xconnect-one-0.1.0.tgz
```

---

## 六、SRE 闭环、配置备份与发布编排（4 个）

### 14. `dsh-sre-agent-loop`（`v0.1.1`）

支持 Alertmanager 与 Owl 接入、告警去重及 Markdown RCA 的四角色 SRE 闭环编排插件。

- 仓库：<https://github.com/shipyard-products/dsh-sre-agent-loop>

```bash
dsh plugin add https://github.com/shipyard-products/dsh-sre-agent-loop/releases/download/v0.1.1/ai-workspace-lab-dsh-sre-agent-loop-0.1.1.tgz
```

### 15. `dsh-profile-backup-rollback-and-cloud-sync`（`v0.1.1`）

备份 DSH 配置档案、导出插件列表与版本、回滚状态并支持跨账号云同步。

- 仓库：<https://github.com/shipyard-products/dsh-profile-backup-rollback-and-cloud-sync>

```bash
dsh plugin add https://github.com/shipyard-products/dsh-profile-backup-rollback-and-cloud-sync/releases/download/v0.1.1/ai-workspace-lab-dsh-profile-backup-rollback-and-cloud-sync-0.1.1.tgz
```

### 16. `dsh-release-agent-loop`（`v0.1.1`）

编排跨 macOS、iOS、Android、Windows 与 Linux 的 DSH 插件构建、测试与发布流程，并执行商店与分发校验。

- 仓库：<https://github.com/shipyard-products/dsh-release-agent-loop>

```bash
dsh plugin add https://github.com/shipyard-products/dsh-release-agent-loop/releases/download/v0.1.1/ai-workspace-lab-dsh-release-agent-loop-0.1.1.tgz
```

### 17. `dsh-release-orchestrator#dsh-plugin`（`v0.1.1`）

通过 Cordis 宿主与客户端插件编排跨五大平台的 DSH 插件发布流程。

- 仓库：<https://github.com/shipyard-products/dsh-release-orchestrator/tree/main/packages/dsh-plugin>

```bash
dsh plugin add https://github.com/shipyard-products/dsh-release-orchestrator/releases/download/dsh-release-orchestrator-v0.1.1/ai-workspace-lab-dsh-release-orchestrator-0.1.1.tgz
```

---

从模型接入、可观测连接器、多端接力，到 SRE 闭环与五平台发布编排，这套插件体系已经跑通了在 Desktop 和 Cloud-Web 上的日常工作流。

欢迎在 [awesome-dsh-plugin.com](https://awesome-dsh-plugin.com) 搜索试用，也欢迎去 [github.com/shipyard-products](https://github.com/shipyard-products) 提 Issue 和 PR。
