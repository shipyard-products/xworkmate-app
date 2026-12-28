# dsh-isolated-workspaces

简体中文 · [English](docs/hall-en.md) · [npm](https://www.npmjs.com/package/dsh-isolated-workspaces) · [更新日志](CHANGELOG.md)

[![npm version](https://img.shields.io/npm/v/dsh-isolated-workspaces)](https://www.npmjs.com/package/dsh-isolated-workspaces)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![DSH Compatibility](https://img.shields.io/badge/DSH-%3E%3D0.3.0--rc.1%20%3C0.4.0-16a34a.svg)](https://github.com/18477514055/dsh-isolated-workspaces)
[![Platform](https://img.shields.io/badge/Platform-Windows%20First%20%7C%20macOS%20%7C%20Linux-64748b.svg)](#兼容性与平台支持)

> **DeepSeek Harness (DSH) 多工作空间隔离、平级实例、公共资源池直装与桌面 v6 适配插件（v1.8.0）**
>
> 为每个项目提供独立的会话历史、多根工作目录沙箱、模型/插件/MCP 白名单与可选增强工作台；支持**普通共享**与**完全隔离**双轨运行、**公共资源池 6 类资源直装与独立托管**（含 0600 隔离凭据与交互式 OAuth 2.1）、**个人角色库**跨空间复用、**内置会话中枢 1.3.0**、**对等编排与跨空间大对话检索**，以及 **Windows 桌面补丁 v6（单行尾钩 + 纯内存 AST 织入 + 零改 `preload-app.cjs` 多补丁共存）与监测中心主界面救援**。

---

## 核心特性一览

### 1. 平级实例、四种创建入口与逐项可选增强

主界面与各工作空间统一为平级实例管理，所有增强能力默认干净、按需开关、互不强绑：

- **四种创建入口**：
  - **快速创建**：空白模型与账号起步，仅复制一次官方偏好与全局用户指令；
  - **详细定制**：支持重复选择其他空间合并目录匹配的插件、技能、轻量工具与模型名称（不复制凭据、工具授权或私有文件）；
  - **模板创建**：套用本地完整模板或精简分享模板并可微调；
  - **从已有空间复制**：重选项目目录，账号引用另行确认，不复制私有凭据与历史对话。
- **使用方式 × 运行模式正交自由组合**：
  - **简洁模式（`classic`，默认）**：保留原生官方体验，暂停角色与工作台增强；
  - **允许角色（`studio`）**：按空间独立开关，解锁角色库、自定义首页、原生预设配方、流程与上下文知识控制；
  - **普通模式（默认）**：复用主端插件与共享 MCP 池，空间私有凭据 `.credentials.local.yaml` 优先于主端只读回退；
  - **隔离模式**：独立插件物理副本、独立凭据快照、独立端口（`18800+` 自动避让）与零共享业务代理，支持普通 ⇄ 隔离双向平滑无损迁移。
- **精细实例策略**：对外协作能力（三档）与入站保护/隐身独立设置；关闭任意增强保留历史数据不删除；官方配置追加行在空间重启与再生成后可靠保留。详见 [平级实例与资源中心指南](docs/hall-instances.md)。

### 2. 公共资源池直装、独立托管、独立分页设置与在线扩展

- **公共资源池直装与完全独立托管（v1.8.0 新增）**：无需先挂靠任何工作空间，即可将**插件、MCP、技能、轻量 JS 工具、预设、提示词全部 6 类资源**直接装入公共资源池，0 绑定独立存在并始终公开共享（与主界面同构）；支持**在线安装**（DSH 社区 / npm / MCP Registry / GitHub）、**本地导入**（物理拷贝 + 可选 `--ignore-scripts` 补齐依赖 / 只读 `devLink` 开发联接 / 粘贴导入）、**表单直填**与专用 AI 工具 **`workspaces_pool_install`**（面向 `collab`+ 普通与隔离空间开放，写操作强制一次性原生人工确认）。
- **血统指纹、0600 隔离凭据与交互式 OAuth 2.1**：规范血统指纹（`lineage`）区分同源版本升级与同名异物冲突（同名异物硬拒绝 `LINEAGE_CONFLICT` 不覆盖）；池自有 MCP 的 `env`/`headers` 独立存于 `0600` 权限 `resource-pool/mcp-secrets.json`（AI 严禁明文须走盲输 `secretHandle`），远程交互式 OAuth 2.1 凭据独立存于 `0600` `resource-pool/mcp-oauth.json`（本地环回回调 + PKCE/DCR/自定义参数 + 静默刷新 + 删除吊销）；`independent` 副本严格零复制凭据与 Token；池 stdio MCP 默认工作目录隔离至 `resource-pool/runtime/<safeName>`；普通空间共享池插件走 `dshPoolPlugins` 只读联接并支持篡改/缺失 fail-closed（`POOL_PLUGIN_CORRUPT`），删除/归档空间自动清理池绑定，模板与复制保留池绑定记录；体检医生新增池巡检并支持脱敏清单 JSON 导出。
- **大厅资源中心**：按「全部资源 / 公共池 / 各实例资源」统一检索与接入；区分公开、已接入、已启用、在线与会话调用授权；支持旧共享插件联接的备份迁移与冲突感知回退；声明 `capabilities.experimental["dsh/instance-scope"].version = 1` 的池 MCP 支持同进程分实例配置。
- **空间内独立资源页**：插件、MCP 服务器、技能、轻量 JS 工具、模型与提供商各占一页（宽屏上限 1504px），上区管理主端白名单，下区管理当前空间专属资源。
- **四类扩展在线获取**：支持直接从 DSH 社区目录、npm、MCP Registry 与公开 GitHub 仓库在线搜索、核对版本并安装到当前空间（支持多文件技能目录与依赖隔离），保留上一版按内容摘要校验的离线回退；AI 对话可通过 `workspace_online_extensions` 与 `workspace_extensions` 发起受审批安装。详见 [在线扩展说明](docs/hall-online.md)。
- **插件配置与数据按需同步**：普通与隔离空间均支持按项、多选或全部从主端同步插件配置（路由与门控仅同步模板、提示词按正文去重合并），严格区分一次性同步与实时目录共享。

### 3. 桌面补丁 v6（单行尾钩 + 纯内存 AST 织入）、多补丁共存与主界面救援

两种桌面视图（有补丁与无补丁）已统一共享大厅快捷栏与侧栏切换器；启用可选 [Windows 桌面增强（v6 / rev.6）](docs/hall-desktop.md) 后，提供极低冲突面的独立生命周期管理与双向故障隔离：

- **单行尾钩 + 纯内存 AST 织入 + 零改 `preload-app.cjs`（v1.8.0 重构）**：磁盘改动从旧版 31 处压缩为仅在 `lib/main.js` 末尾 `claimDesktopSingleInstance` 前写入**唯一 1 处自举尾钩**，`package.json` 与 `lib/preload-app.cjs` 保持 **0 字节改动**（主窗口改由 Electron 44 `session.registerPreloadScript` 加载插件内置沙箱预加载桥 `lib/hall/preload-bridge.cjs`）；全量注入逻辑驻留插件目录内并在启动时通过 `acorn` AST 实时织入（配合源哈希缓存），后续升级插件无需重打桌面补丁，也不再锁死官方小版本号；解包态废除整文件 `patchedSha256` 排他校验，与其他深度改造官方的补丁（如 Purge）天然共存不报假冲突，支持从旧版 rev.1–rev.5 自动无损迁移及外部覆盖后一键 Rebase。
- **插件损坏自动保底（外部零改盘单插件跳过）**：当本插件损坏、缺失或独立大厅启动失败（以及使用 `--dsh-official-start` 或 `DSH_HALL_OFF=1` 逃生参数）时，单行尾钩内置自包含纯内存 Node 24 模块钩子仅跳过 `dsh-isolated-workspaces` 这一项，**不修改磁盘 `profiles/desktop/package.json` 与锁文件，保留台账、会话中枢等全部其他第三方插件**，直接以官方流程启动主界面。
- **监测中心 & 主界面救援（不依赖 AI 模型）**：原「变更审批与历史中心」升级为「**监测中心**」。当大厅正常而主界面启动/运行失败时，大厅保留运行并在监测中心置顶展示脱敏报错；内置「**主界面救援**」面板支持查看脱敏桌面崩溃报告与 `pnpm.log`、逐项停用/启用单个第三方插件（自动保护官方核心包并写前备份）、一键可逆恢复锁文件与配置备份，以及直接重试启动主界面。
- **空间防主端档案损坏连坐**：即使主界面 `profiles/desktop/package.json` 或 `cordis.patch.yml` 损坏，既有普通与隔离空间仍可跳过重写、沿用自身完好档案正常启动使用，且不覆写空间快照。
- **灵活生命周期**：支持启动偏好「独立大厅优先 / 主界面优先」、「只退出主界面」保留运行中的空间与临时共享 MCP 池（详见 [共享服务](docs/hall-services.md) 与 [独立管理器](docs/hall-owner.md)），以及系统托盘右键空间菜单与任务守护。

### 4. 个人角色库、内置会话中枢 1.3.0 与 Studio 工作台

- **个人角色库**（详见 [角色说明](docs/hall-role.md)）：独立全页向导与编辑器（无弹窗），支持一键带入主端或已有空间默认值、多空间分配与单空间覆盖；已有对话选角仅作用于后续模型请求，不篡改历史、模型或预设；偏好与经验按空间/目录/关键词精确匹配，不建向量索引。
- **内置会话中枢 1.3.0**：随包集成工具门控、提示词、预设模式切换、子代理路由（含单次委派思考强度）、模型搜索与单入口输入栏；**按当前实例**独立判定外置 `dsh-session-hub` 优先、内置兜底，冲突时自动让位不重复注册。
- **工作台与管理侧模块**：

| 模块位置 | 核心能力 |
|---|---|
| 空间 → [我的首页](docs/studio-dashboard.md) | 起始页、识别色、导航顺序、快捷键与流程快速表单 |
| 空间 → [预设与工具箱](docs/studio-presets.md) | 派生原生预设，按组/单项配置常驻、按需或关闭，预览上下文开销 |
| 空间 → [流程与技能](docs/studio-flows.md) | 声明式节点流程、条件遍历、检查点回退与对话圈选 |
| 空间 → [上下文与知识](docs/studio-knowledge.md) | 自定义块排序与预算、角色资料绑定、请求摘要对比与台账审核回写 |
| 团队看板 → [分工与评审](docs/studio-teams.md) | 持久化角色别名、依赖任务板、无角色盲评与指定产出交接 |
| 空间详情 → [设置同步与订阅](docs/studio-subscriptions.md) | 差异预览、冲突确认与按字段撤销，默认不自动跟随 |
| 空间详情 → [独立运行与迁移](docs/studio-portable.md) | 选择性文本迁移、布局恢复与有条件终端交接（不移植凭据） |

### 5. AI 编排、对等管理、大对话检索与安全边界

- **23 个主界面编排工具 + 8 个空间本地工具**：覆盖空间全生命周期、公共资源池直装（`workspaces_pool_install`）、资源中心（`workspaces_resources`）、模板套用、模型与提供商热同步、官方 App 设置读写、跨空间并行委托（`workspaces_delegate` 支持思考强度、预设、计划/团队模式、`steer`、`fork`、`wait_any`/`wait_all`）。
- **逐次审批的对等管理**（详见 [对等控制说明](docs/hall-peer.md)）：独立大厅运行时，空间完整控制面可申请调用 15 项主端同名工具操作 `main`、`self` 或其他空间，每次跨空间访问均由大厅原生弹窗人工逐次确认。
- **后台逐帧跨空间大对话检索**：支持运行态与休眠态多帧 Zstd 大对话后台流式检索，支持仅凭会话 UUID 跨空间定位与翻页，区分未命中与损坏归档。
- **盲输密钥保险箱与主端写入审批**：`lib/secret-vault.js` 通过 Windows 原生掩码窗口采集 API Key / Token，明文绝不进入模型上下文或日志，返回一次性 `secretHandle` 消费即零覆写粉碎；向主端写入扩展全部 fail-closed 经官方审批确认。
- **空间体检医生**（详见 [体检说明](docs/hall-doctor.md)）：只列异常事实、证据与未检测项，支持故障编号检索与脱敏报告导出，无静默自动修复。
- **中英双语 & 隐私分享**：大厅右上角与空间设置提供 **EN / 中文** 实时切换并跨端口持久化布局与语言；分享模板与体检导出自动剔除凭据、环境值、目录路径与私密提示词。

---

## 安装与使用

升级前建议先备份 `~/.dsh/profiles/desktop` 与插件数据，并完全退出 DSH 桌面端。

### 方式一：通过 DSH 插件市场或 pnpm 安装（推荐）

在 DeepSeek Harness「插件市场」搜索安装 `dsh-isolated-workspaces`，或在 `~/.dsh/profiles/desktop` 目录执行：

```bash
pnpm add dsh-isolated-workspaces
```

确认 `profiles/desktop/package.json` 的 `dsh.profile.bundles` 包含 `dsh-isolated-workspaces`，重启 DSH 即可在左侧栏看到「**工作空间**」。

### 方式二：从 GitHub 仓库源码安装

```powershell
git clone https://github.com/18477514055/dsh-isolated-workspaces.git
cd dsh-isolated-workspaces
npm install --legacy-peer-deps --ignore-scripts

# 安装软链到 ~/.dsh/profiles/desktop（自动备份原 package.json）
node tools/install-to-desktop.mjs

# 卸载还原
node tools/install-to-desktop.mjs --uninstall
```

### 可选：启用 Windows 独立大厅与桌面保底增强（rev.5）

默认无需修改任何官方文件即可使用 `<webview>` 多空间模式。如需原生 `WebContentsView`、独立大厅优先启动、系统托盘菜单与 rev.5 外部单插件跳过保底，请先**完全退出** DSH 桌面端后在插件目录执行：

```powershell
# 只读核对桌面版本、安装布局与 Electron Fuse #4 状态
node tools/patch-desktop.mjs --status

# 应用 rev.5 桌面增强（支持 app.asar 与解包目录 resources/app，自动备份原件）
node tools/patch-desktop.mjs

# 一键无损还原（如叠加其他桌面补丁，自动按成对标记剥离并保留外部改动）
node tools/unpatch-desktop.mjs
```

> 应急官方启动：完全退出后执行 `"DeepSeek Harness.exe" --dsh-official-start` 或设置环境变量 `DSH_HALL_OFF=1`，即自动跳过本插件、保留其余插件以官方模式启动主界面。

---

## 兼容性与平台支持

- **DeepSeek Harness**：`>=0.3.0-rc.1 <0.4.0-0`（Windows `0.3.0-rc.4` 全量实测，自动兼容 `app.asar` 与解包 `resources/app` 布局）。
- **Node.js**：`>=20.0.0`（开发与完整回归建议 Node 24）。
- **操作系统**：Windows 桌面端一等公民保障（原生多根受限令牌沙箱、原生目录选择、盲输密钥弹窗、独立大厅与托盘）；macOS / Linux 尽力兼容。
- **内置语言**：简体中文（`zh`）/ English（`en`）。

---

## 自动化测试

所有测试均在系统临时目录隔离运行，不修改用户的 `~/.dsh` 与官方安装目录：

```powershell
npm install --legacy-peer-deps --ignore-scripts
npm test
npm run test:roles
npm run test:studio
npm run test:hall
npm run test:panels

# Windows 完整验收（语法、全部单测、rev.5 补丁副本回滚、Electron 双空间与全栈 E2E）
npm run test:desktop
```

---

## 专项文档索引

- [平级实例与资源中心指南](docs/hall-instances.md)
- [Windows 独立大厅与 rev.5 保底说明](docs/hall-desktop.md)
- [独立管理器与进程生命周期](docs/hall-owner.md)
- [共享 MCP 与服务切换](docs/hall-services.md)
- [在线扩展获取与版本回退](docs/hall-online.md)
- [对等管理与跨空间大对话检索](docs/hall-peer.md)
- [个人角色库说明](docs/hall-role.md)
- [空间体检医生](docs/hall-doctor.md)
- [插件更新与回退](docs/hall-update.md)
- [设计系统规范 DESIGN_SYSTEM.md](DESIGN_SYSTEM.md)
- [完整更新日志 CHANGELOG.md](CHANGELOG.md)

## License

[MIT](./LICENSE)
