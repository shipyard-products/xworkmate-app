# Changelog

## Unreleased

- 移除附加许可条款及其全部文件，XWorkmate 原创内容统一采用 `Apache-2.0`；上游及第三方许可证和声明保持不变。补充 README 中的下载、MCP 客户端和自托管说明，并新增贡献指南与安全说明。

- Bot 团队（AI Workspace v2.1）：桌面边栏新增「Bot 团队」入口（功能开关 `navigation.bot_team`，stable，release 构建可见）。按角色下发任务，任务写入 Accounts（经 Bridge `/api/v1`），由 DSH 编排器选择执行器与模型；页面展示进度、结果，并支持取消。助手里旧的 ACP 角色下拉框和授权回传随 Bridge 一起移除。
- 桌面边栏改为紧凑布局：顶部是品牌栏和折叠按钮，下面是紧凑的任务筛选框；工作台、新对话、Bot 团队改为平铺导航行；「任务」分区标题右侧带新建按钮。底栏由三行收成一行，设置、语言、主题和账户都收进齿轮菜单，与组合器卡片仍在同一基线。
- 面板开关统一为同一个图标：左侧边栏与右侧产物栏的收起、展开都用带竖线的面板图标（竖线在面板一侧），替换原来混用的 `view_sidebar`、`›` 和 `»`；右侧栏头部的刷新与收起之间加分隔线。
- 桌面和移动端输入框都去掉连接器（Gateway）和 Provider 的选择：任务始终走默认连接器、统一的 Bridge 入口和默认 provider，不再让用户逐条选择。
- 对话框的任务模式由 Chat / Work / Coding / AutoBot 改为六档角色：Chat → Worker → Engineer → Architect ⟷ Researcher → Specialist。Chat 照旧在对话里直接走 Bridge → Gateway；其余角色交给 DS Bot：发送按钮「立即执行」把结果写回当前对话，「交给 Bot 团队」则新建后台任务线程（离线、长时间、定时任务），在 Bot 团队页查看。AutoBot 定时任务入口从对话框移除。旧线程里存的 Work / Coding / AutoBot 读回为 Chat。
- 侧栏收起改为完全收起：左侧导航栏隐藏后不再在内容上方悬浮展开按钮，展开开关放进各页面顶部工具栏最左边（工作台、对话、Bot 团队、设置）；工作台右侧「工作洞察」收起后宽度为 0，开关在工作台工具栏最右边。两者都用面板开关图标。
- Android release builds now publish both the APK and a Play Console-ready AAB.
  Main, tag, and manual release lanes require the Vault-backed upload keystore;
  pull request verification builds retain an explicit debug-signing fallback.

## 1.2.11 (1.2.11+16) — 2027-01-02

发版分支：`main` · Tag：`v1.2.11` · `pubspec.yaml`: `1.2.11+16` · 开源协议：发布时为 `Apache-2.0` 及附加许可条款（该附加条款此后已移除；上游内核 `DSH 0.4.0-rc.1` 原有协议不变）

### Fixes

- **修复隔离工作空间无法继承用户模型与云端 Provider 配置（`#404`）**：
  - `dsh-distro/dist/host.mjs` 导出 `DSH_PROFILE`；`dsh-isolated-workspaces/lib/paths.js` 新增 `resolveMainProfileName` / `resolveMainProfileDir`（优先解析 `xworkmate-distro`），清除 20+ 文件中硬编码的 `profiles/desktop`。
  - 修复 `models.allowed: []`（不限制）被误判为空列表的问题，自动继承主端脱敏后的 `llm-pi-ai` provider、`agent-default-model`、`subagent-model-selection-settings` 与 `llm-deepseek`，并对既有 `mainProfileFingerprint: "missing"` 的子空间自动自愈；默认工作空间改为 `custom` 模式以继承用户模型。
  - 按发行版边界自动挂载主端已启用的桌面云模型插件（`dsh-aistudio-cloud-provider`、`dsh-nvidia-cloud-provider`、`dsh-ollama-cloud-provider`）并脱敏同步安全配置（不含任何明文密钥）。
  - **Cloud-Web 多租户安全加固**：分离只读宿主 `hostMainHome` 与租户私有 `<tenant>/.dsh-home`，仅按最小权限白名单透传 `DSH_LITELLM_KEY`；移除子空间 `dsh-litellm-panel` 自动挂载并在 `/space-proxy/` 对非管理员访问 `/litellm-panel*` 返回 `403`。
- **修复 Cloud Handoff 双向原位同步与桌面端导入会话推送失败（`#402`、`#403`）**：支持双向原位同步不产生重复会话；跳过 `dsh-chat-import-workspace` 等合成目录的工作区文件推送并将工作区同步异常降级为非致命 `workspaceSyncWarning`；去除 3× 重复事件载荷膨胀并放宽同步 RPC 超时至 `30s`；共享 `HandoffStore.lastError` 展示真实错误与 `409` 冲突处理。

### Highlights

- **`dsh-litellm-panel` × Vault KV × `dsh-xworkmate-account` 统一与内置直连聚合（`#405`，对应 `dsh-litellm-panel@0.3.0`）**：
  - 所有 Vault KV 操作统一收口至 `@ai-workspace-lab/dsh-xworkmate-account`（`svcplusAccount.invokeCloudSync(method, params, { req })`），移除重复的 Cloud-Web Bridge 凭据解析逻辑，内置 30 秒脱敏缓存。
  - 实现桌面端 Zero-Disk Hydration（监听 `svcplus-account/state-changed`，`syncStatus === 'ready'` 自动从 Vault 拉回内存并清除本地陈旧 `resource-center/litellm.key`）与登出/会话过期全量清零（`signed-out` / `session-expired`）。
  - 开放 Cloud-Web 租户隔离路由 `GET`/`HEAD`/`POST /litellm-panel/vault`：普通登录用户仅可读写本人隔离路径下的 API Key 键名，不回显明文且不污染共享宿主 `process.env`。
  - 快捷预设按钮收敛为 `LITELLM_API_KEY`、`GEMINI_API_KEY`、`NVIDIA_API_KEY`、`OLLAMA_API_KEY`、`OPENAI_API_KEY`、`OPENROUTER_API_KEY`（仍支持任意自定义大写 `KEY_NAME` 与 `GEMINI_API_KEY` ↔ `GOOGLE_AI_STUDIO_API_KEY` 双向镜像）。
  - 内置聚合 `google-aistudio`、`nvidia-nim`、`ollama-cloud` 直连供应商管理（`lib/direct-providers.js` + `ModelsTab`）；将 `@ai-workspace-lab/dsh-aistudio-cloud-provider`、`@ai-workspace-lab/dsh-nvidia-cloud-provider` 与 `@goodandready/dsh-ollama-cloud-provider` 移出默认内置（保留包目录并转入 `optionalPlugins` 供商店按需安装，desktop 24 bundles / cloud-web 19 bundles）。
  - 同步独立上游仓库 [`shipyard-products/dsh-litellm-panel` v0.3.0](https://github.com/shipyard-products/dsh-litellm-panel/releases/tag/v0.3.0) 并修复 `client.js` 中 `number()` 未定义与 ESLint 检查问题；补充架构文档与 `shipyard-kit/knowledge#582`。
- **Cloud Handoff 双端独立默认配置预设与原生 `xworkmate://handoff` 深链（`#403`）**：
  - 新增 `CLOUD_HANDOFF_EDITION_DEFAULTS`，在 `dsh-distro/profile/cordis.patch.yml`（Desktop：`defaultMode: 'push'`、`syncWorkspaceOnHandoff: true`、`syncMemoryOnHandoff: true`、`allowPushToCloud: true`、`allowOpenInLocalApp: false`）与 `dsh-distro/profile/cordis.patch.cloud-web.yml`（Cloud-Web：`defaultMode: 'pull'`、`syncWorkspaceOnHandoff: false`、`syncMemoryOnHandoff: false`、`allowPushToCloud: false`、`allowOpenInLocalApp: true`、`desktopAppScheme: 'xworkmate://handoff'`）分别显式声明；服务端在 Cloud-Web 拦截推送返回 `403 push_disabled_on_edition`。
  - 新增零 Token 协议链接 `xworkmate://handoff?handoffSession=<id>`（严格正则校验、拒绝任何凭据参数及非回环跳转），接入 macOS（`Info.plist` + `AppDelegate.swift`）、Linux（`xworkmate.desktop`）、Windows（`main.wxs`）及 Flutter 冷/热启动路由；浏览器端提供未拉起时的降级提示与复制按钮。
  - 预留 `HandoffTargetMode = 'cloud-relay' | 'cloud-agent-teams'`、`capabilities.agentTeams`（`status: 'planned'`）及 `501 target_mode_not_enabled` 保护。

## 1.2.10 (1.2.10+15) — 2026-12-31

发版分支：`main` · Tag：`v1.2.10` · `pubspec.yaml`: `1.2.10+15` · 开源协议：发布时为 `Apache-2.0` 及附加许可条款（该附加条款此后已移除；上游内核 `DSH 0.4.0-rc.1` 原有协议不变）

### Highlights

- **17 个 XWorkmate / Shipyard DSH 插件正式收录 `awesome-dsh-plugin`**：新增 [`docs/dsh-plugin-ecosystem.md`](./docs/dsh-plugin-ecosystem.md) 并在 `README.md` 补充入口，覆盖工作台体验、云端模型接入、子智能体协作、可观测连接器、多端同步远程连接及 SRE / 五平台发布编排共 6 大类 17 个插件（仓库统一迁移至 `shipyard-products`，npm scope 保持 `@ai-workspace-lab`，提供 GitHub Release `.tgz` 一行安装命令）。
- **直观分段式 `中文 | EN` 语言切换器与一方插件汉英全量对齐**：将侧边栏底部及首页 microbar 的反直觉单按钮替换为分段式 `中文 | EN`（高亮当前语言、`role="group"`、`aria-pressed`、同步 `document.documentElement.lang`），修复 `useSyncExternalStore` 的 `getServerSnapshot` 硬编码 `'zh'` 导致的 SSR/首帧回退缺陷，并完成 `xworkmate-ui`、`dsh-isolated-workspaces`、`dsh-cloud-handoff`、`dsh-butler-memory`、`dsh-xworkmate-account`、`dsh-litellm-panel`（含 `SpendTab`）与 `dsh-env-sync`（`#392`、`#393`、`#394`）的中英文同步。

### Fixes

- **工作空间子实例集成 `dsh-xworkmate-account` 与代理会话同步（`#400`、`#399`）**：正常子空间自动挂载 `@ai-workspace-lab/dsh-xworkmate-account` 并禁用 `ui-account-notifications`，代理请求统一走主端同源账户会话，避免子进程 Cookie 转发与「登录失败」弹窗。
- **Cloud-Web 移动端 UI/UX 隔离适配与工作空间体验修复（`#382`、`#383`、`#384`、`#391`）**：修复工作空间全屏视图裁切、补充 `/space-proxy/` WebSocket upgrade 代理与 XWorkmate 品牌自动挂载、支持过期子 Cookie 自动重鉴权，并以 `data-xw-surface="cloud-web"` 隔离移动端样式；同步补充 About 页 XWork Technologies 致谢（`#385`–`#390`）。

## 1.2.9 (1.2.9+14) — 2026-12-30

发版分支：`main` · Tag：`v1.2.9` · `pubspec.yaml`: `1.2.9+14` · 开源协议：`Apache-2.0`（开源 DeepSeek Harness 发行版，上游内核 `DSH 0.4.0-rc.1` 原有协议不变）

### Fixes

- **修复 Cloud-Web / Desktop 工作空间启动白屏（`#378`）**：在 `/dsh-isolated-workspaces/space-proxy/` 转发至子工作空间前先拒绝 `sec-fetch-site: cross-site`，并将 `Origin` / `Referer` 改写为子实例回环地址以通过 DSH `0.4.0-rc.1` 的 `isTrustedApiRequest` 校验（修复 `assets/index-*.js` / `index-*.css` 返回 `403`）；剥离冲突 `<base href="./">`，为 `manifest.webmanifest` 补充 `crossorigin="use-credentials"`；并在 `tenantScope.enforceRoot === true` 时跳过 `/events` 与 `/doctor/reports` 初始化请求消除控制台 `403`。

### Highlights

- **普通租户 LiteLLM 资源中心 5 页签只读总览（`#379`、`#380`）**：扩展 `GET /litellm-panel/usage` 返回脱敏后的只读 `resources`（`litellm` 网关状态、`models` 模型目录、`mcpServers` 脱敏列表、`skills` 已加载技能，零明文密钥与宿主路径），在 `TenantReadOnlyPanel` 中完整展示 `LiteLLM` / `模型` / `MCP` / `Skill` / `消耗` 5 个只读页签；正确展开 `all-proxy-models` 等通配符模型授权并兼容扫描 `DSH_HOME/skills/`。管理写接口与 Vault KV 面板仍严格保持 `403`。

## 1.2.8 (1.2.8+13) — 2026-12-30

发版分支：`main` · Tag：`v1.2.8` · `pubspec.yaml`: `1.2.8+13` · 开源协议：`Apache-2.0`（开源 DeepSeek Harness 发行版，上游内核 `DSH 0.4.0-rc.1` 原有协议不变）

### Highlights

- **同源 `/space-proxy/` 与子工作区会话隔离**：Cloud-Web 与本地桌面端统一经同源 `/space-proxy/` 代理嵌入式 iframe 工作区，隔离父子 DSH Cookie，并为租户/账号作用域增加 SHA-256 前缀命名空间（`__dshws_<scopeHash>_<spaceId>__`），彻底避免账号切换与跨工作区会话串扰（#360, #361, #364, #376）。
- **12 个 AgentTeams 场景工作区模板与双模启动**：内置 12 套精选场景工作区模板（含第 12 场景 `chaos-mesh-resilience-drill`），支持 JSON/YAML/MD 导入导出及与 `shipyard-kit/dsh-workspace-templates` 联动；`xworkmate-ui` 支持 AgentTeams 双模隔离工作区启动（#344, #371, #372）。
- **DSH `0.4.0-rc.1` 插件生态收敛与多租户能力**：
  - 落地零密钥云同步插件、反向 SSO 与多租户默认工作区/团队/场景自动预置（#348, #357）；抽取 `@ai-workspace-lab/dsh-cloud-provider-core`（#347），完成 `dsh-env-sync` Phase 1–3 与 `dsh-daily-backup` Phase 4 XWMBE2 信封加密（#350, #351, #353, #354），完善 `dsh-cloud-handoff` 桌面 loopback 与云端按用户 Bridge RPC（#349）。
  - 为 `@nanmicoder/dsh-agent-teams@0.1.34` 补充 DSH `0.4.0-rc.1` 工作区路径补丁（#362）。
  - 退役 `ds-harness-remote`（#352）并移除 `@wingsky-1/dsh-mcp-manager`，统一收敛至 `dsh-litellm-panel`（支持 SSO 管理员/运维校验与租户只读用量视图）（#355, #358, #373）。
  - 完成 `xworkmate-ui`、`dsh-cloud-handoff`、`dsh-env-sync`、`dsh-xconnect-one`、`dsh-bridge-connector`、`dsh-browser-use-bundle` 6 个第一方插件的 `dshmarket` 发布准备（#365–#370）。
- **多平台与 Cloud-Web 打包体系升级**：
  - Linux `.deb` 适配 Debian 13 (Trixie) 与 Ubuntu 26.04 LTS (Resolute) GNOME/KDE（`t64` 依赖兼容与 `/usr/bin/xworkmate` 符号链接）。
  - Linux `.rpm` 与 OBS 默认仓库种子对齐 Fedora 44 KDE/GNOME（`Apache-2.0`、`AutoReqProv: no`、显式 `.so` / `NetworkManager` / `hicolor-icon-theme` 依赖及 `%{_bindir}/%{name}`），并更新仓库链接至 `shipyard-products/xworkmate-app`。
  - Windows 便携包文件名纳入版本号（`xworkmate-windows-<ver>-amd64.zip`）。
  - 新增可复现 Cloud-Web 部署包（`scripts/package-cloud-web.sh`、`deploy/cloud-web/*`）与 CI `cloud-web` 构建矩阵（Node 24 + 动态锁定 `pnpm` 版本，跳过 Flutter SDK）。
  - `release-matrix.json` 新增 `cloud-web` 平台并将未签名 iOS `*.app.zip` 正确归类为 `ios` / `internal`；`homebrew_tap` 任务与无关 Android 构建失败解耦（#374）。

### Security

- **多租户隔离与越权加固**：
  - 对齐嵌套 `createOpts` 路径逃逸校验（#375）。
  - 租户强约束模式（`enforceRoot`）下禁止 `exclusivePlugins[].spec` 使用 `link:` 任意符号链接（返回 `403 link_spec_forbidden`）。
  - 为 20 个全局宿主管理/诊断/救援路由补齐 `rejectInTenantMode`（未登录 `401`，租户模式 `403 forbidden_in_tenant_mode`），并将 `POST /spaces/keepalive` 与 `GET /team-board` 切换至 `resolveTenantServices` 作用域。
  - `/space-proxy/` Cookie 前缀纳入 `scopeKey` 的 SHA-256 哈希，杜绝跨账号同源 Cookie 冲突（#376）。

### Fixes

- **`dsh-aistudio-cloud-provider`**：同步 2026 模型与计费（#356），修复 `tool_calls` 参数清洗、`thought_signature` 回退及优先尝试 `generativelanguage` 端点（含 `AQ.` Key 路径）后再走 Vertex Express（#363），并修复临时目录清理 `ENOTEMPTY` 竞态（#359）。

## 1.2.7 (1.2.7+12) — 2026-12-27

发版分支：`feat/dsh-0.4.0-rc.1` · Tag：`v1.2.7` · `pubspec.yaml`: `1.2.7+12` · 开源协议：`Apache-2.0`（开源 DeepSeek Harness 发行版，上游内核 `DSH 0.4.0-rc.1` 原有协议不变）

> 注：`v1.2.6`（`1.2.6+11`）已于 2026-12-23 在 `main`（`3de6ccbc`）发布，本版基于最新 `main` 推进至 `1.2.7+12`。

### Highlights

- **DSH 内核升级至 `0.4.0-rc.1`**：同步升级 `@deepseek-ai/dsh*` 内核包至 `0.4.0-rc.1`（Cordis `~4.3.0`、Schemastery `~3.21.0`、React `^18.2.0 || ^19.0.0` peer 范围），并在不改动任何上游 `@deepseek-ai/*` 源码的前提下适配全部 11 个第一方工作区插件。
- **退役独立 `@deepseek-ai/dsh-cua-bundle`**：跟随上游将 CUA 能力并入 `@deepseek-ai/dsh-web-app@0.4.0-rc.1`（`./cua.patch.yml`），移除仓库内冗余包装包，并在 `dsh-distro/dist/host.mjs` 启动同步逻辑中自动剔除旧用户 profile 残留的 `@deepseek-ai/dsh-cua-bundle`。
- **社区插件全量升级与兼容性白名单对齐**：升级社区 npm 插件至 `dsh-better-sidebar@0.36.0`、`@goodandready/dsh-ollama-cloud-provider@0.1.46`（在 `dsh-distro/profile/compatibility.json` 配置 `0.4.0-rc.1` 精确版本白名单）、`dsh-chat-import@0.27.3`、`@nanmicoder/dsh-agent-teams@0.1.34`、`ds-harness-remote@0.6.12`、`dsh-deja@0.26.3`、`dsh-slack@0.7.2`、`@linxin666/dsh-client-ui-task-board@0.4.41`、`dshmarket@1.89.1`。

### Fixes

- **适配 `dsh-mobile-plugin` 至 DSH `0.4.0-rc.1` 运行时**：迁移 `uiSession:sessionStatus` 冒号服务键；新增 `lib/mobile/workspace-directories.cjs` 统一解析 DSH 0.4 多目录工作区（`defaultEnvironmentId` / `environments`）并接入 `host-bridge/shims.js`、`workspace-id.js` 与 `allowed-zone.js`；修复 `lib/impl.js` 禁用态 `cloudflare` / `cloudflareNamed` 桩返回 `null` 在 Cordis 4.3 启动 `loopbackAuto.start()` 时触发致命 `TypeError` 的问题，并补齐单元测试与回归守卫。
- **清理 `xworkmate-ui` 过时 DSH 0.3 CSS Token**：移除 `theme-palette.ts` 中已废弃的 `--dsw-specific-sidebar-nav-item-hover`，将 `home-styles.ts` 的 `--dsw-specific-surface-primary` 迁移至 DSH 0.4 对应的 `--dsw-alias-bg-layer-1`。

### Known Issues

- 3 个社区插件的次要功能仍直接读取宿主侧 `workspaceRegistry.*.path`（`dsh-better-sidebar` 的 Clues/飞书草稿工作区解析、`@nanmicoder/dsh-agent-teams` 的 Web 监控列表扫描、`ds-harness-remote` 的跨工作区会话迁移），待上游发布 DSH 0.4 适配补丁；另 `dsh-better-sidebar@0.36.0` 声明 `engines.dsh <0.4.0`，后续升至 `0.4.0` 正式版前需同步升级或豁免。

## 1.2.5 (1.2.5+10) — 2026-12-17

发版分支：`main` · Tag：`v1.2.5` · `pubspec.yaml`: `1.2.5+10` · 开源协议：`Apache-2.0`（开源 DeepSeek Harness 发行版，上游内核 `DSH 0.3.0-rc.1` 原有协议不变）

### Highlights

- **DSH 内核与插件生态升级**：升级上游内核至 `@deepseek-ai/dsh@0.3.0-rc.1`（Cordis `~4.2.0`），内置 `dsh-slack@0.7.1` Socket Mode 消息通道包装插件，补齐 `dsh-connectors` MCP JSON 导入能力与 `dsh-aistudio-cloud-provider` / `dsh-nvidia-cloud-provider` 图像支持。
- **AgentTeams 场景目录升级至 9 大精选闭环与 7 维配置模型**：新增第 8 场景 `finops-cost-governance`（FinOps 多云成本归因与协作闭环）及全新 `growth`（官网增长 / Growth & Web）分类与第 9 场景 `web-growth-seo-ads-loop`（官网增长、SEO/GEO 与投放交付闭环，严格遵循全开源免费优先依赖策略）；新增 `scenario-config-dimensions` 7 维配置视图与 `/deja` 历史记忆工作流合成器。
- **桌面壳层与嵌入式工作区增强**：新增 `EmbeddedWebPane` 与 `WebWorkspacePanel` 嵌入工作区能力，补充相关单元测试覆盖。

### Fixes

- **macOS 打包运行时完整性修复**：修复 macOS App 与 DMG 安装包遗漏携带 `dsh-runtime` 运行时的问题，确保桌面端开箱即用。

## 1.2.4 (1.2.4+9) — 2026-12-14

发版分支：`main` · Tag：`v1.2.4` · `pubspec.yaml`: `1.2.4+9` · 开源协议：`Apache-2.0`（开源 DeepSeek Harness 发行版，上游内核 `DSH 0.2.2-rc.5` 原有协议不变）

### Highlights

- **AgentTeams 场景模板目录新增第 7 个内置精选场景「五端协同构建 & 合规发版闭环」（`multi-platform-release-loop`）**：在 `Bot 团队` 场景广场新增配套玻璃拟态卡片与 4 角色 DAG 工作流（`Preflight` → `Builder` → `QA-Compliance` → `Publisher` 人工审批闸门），沉淀 Fastforge 本地 Mac + 远程 Linux/Windows 五端构建、全量回归测试、Apple/Google Play/Microsoft Store 合规审计及 Distribution 目录对账流程，关联推荐 `@ai-workspace-lab/dsh-release-agent-loop`。

## 1.2.3 — 2026-12-11

发版分支：`main` · Tag：`v1.2.3` · `pubspec.yaml`: `1.2.3+8` · 开源协议：`Apache-2.0`（开源 DeepSeek Harness 发行版，上游内核 `DSH 0.2.2-rc.5` 原有协议不变）

### Fixes

- **修复桌面端 15 秒白屏看门狗（white-screen watchdog）误报超时**：在 Flutter 壳层同源 `onPageFinished` 注入 DOM 就绪探针（`ShellWebViewPage.uiReadyProbeJavaScript`，结合 `MutationObserver` 与 `250ms` 布局尺寸稳定轮询兜底），首屏 `#root` / `#app` 渲染出可见内容后自动幂等调用 `window.xworkmateNative.reportUiReady()` 确认就绪并更新 LKG 快照，无需等待打开「设置 → Connectors」页；真实白屏或空 DOM 异常仍保留 15 秒自动进入 `Workspace Recovery` 恢复面板的能力（#326）。
- **修复内置 `@ai-workspace-lab/dsh-aistudio-cloud-provider` 插件入口产物校验失败**：将 `package.json` 的 `main`、`types` 与 `exports["."]` 对齐至 `tsdown` 实际构建输出的 `./lib/index.mjs` 与 `./lib/index.d.mts`，消除「声明的入口产物缺失（源码检出或构建被拦）」校验告警（#327）。

## 1.2.2 — 2026-12-11

发版分支：`main` · Tag：`v1.2.2` · `pubspec.yaml`: `1.2.2+7` · 开源协议：`Apache-2.0`（开源 DeepSeek Harness 发行版，上游内核 `DSH 0.2.2-rc.5` 原有协议不变）

### Highlights

- **内置 Profile 备份、回滚与零密钥导入导出（Phase 0 & Phase 1）**：集成独立开源插件 `@ai-workspace-lab/dsh-profile-backup-rollback-and-cloud-sync` 与 Flutter 原生壳层三层看门狗恢复面板（`ShellRecoveryView`），支持 LKG（Last Known Good）快照一键回滚、`--safe-mode` 安全模式启动、`.xworkmate-plugins.json` / `.xworkmate-snapshot.zip` 导入导出、Staging 404 幽灵依赖预检及严格零密钥脱敏门禁。

## 1.2.0 — 2026-08-08

发版分支：`release/v1.2` · Tag：`v1.2.0` · `pubspec.yaml`: `1.2.0+1`

本版是一轮桌面端 UI 交互细节整改，参照 Kun 与 openworker 的交互契约与设计纪律。
详见 [`docs/plans/2026-08-07-ui-interaction-polish-plan.md`](docs/plans/2026-08-07-ui-interaction-polish-plan.md)。

### Highlights

- **三栏零间隙**：面板之间累计 36px 的留白沟被移除。面板不再各自浮成圆角卡片，改为贴合排布、以 1px 发丝线分隔、靠底色分层区分（#243）。
- **输入契约统一**：桌面端 Enter 可发送、Shift+Enter 换行、Cmd/Ctrl+Enter 发送；移动端解除单行限制，可写多行。此前桌面端输入框是多行语义，`onSubmitted` 从不触发，只能点按钮发送（#245）。
- **发送键状态化**：空草稿禁用、运行中显示忙碌态，避免误排第二轮任务。停止仍归进度条，不在组合器重复（#245）。
- **组合器高度联动**：卡片填满所在窗格，不再固守固有高度贴底而在上方留出灰条；组合器内多余的第二个拖动手柄移除，分隔线成为唯一的高度控件（#246）。
- **技能选择器可键盘操作**：↑↓ 移动、Enter 选中、Esc 关闭，搜索框全程保持焦点（#248）。
- **组合器高度持久化**：拖动后的高度写入 UI 状态并在重启后恢复；调整高度时保持会话贴底（#249）。

### Fixes

- 工作台洞察栏在窗口高度低于约 790px 时溢出，现改为滚动（#247）。
- Launchpad PPA 构建环境补 `override_dh_auto_test` 守卫（#244）。

### Design system

- 新增 [`docs/design/pane-layout-pattern.md`](docs/design/pane-layout-pattern.md)：面板与卡片的边界、叠加式分隔线、一个面板只有一个尺寸控件、不得把渲染尺寸回喂给决定该尺寸的值、压缩时从远端降级。含合并前检查表。
- 新增 `AppPaneShell` 与 `AppSpacing.paneContent`：会话页与设置页此前有三套各自硬编码的外框内边距（0 / 24 / 6），现统一为一个令牌。

### Known Issues

- `flutter test` 仍有 6 个既有失败（`mobile_assistant_home_golden_test` 2 个、`mobile_assistant_page_test` 4 个），与本版改动无关，在 `main` 上同样存在。
- `PR Layered Tests` 门禁因上述基线长期为红，实际不提供信号，待单独治理。
- 组合器高度持久化未做端到端验证：现有测试只覆盖 JSON 模型读写，未覆盖「拖动 → 落盘 → 重启读回」链路。

---

> **记录断层说明**：`0.7.0`（2026-03-24）与本版之间的 `1.1.0`–`1.1.10` 共 11 个版本当时未写入本文件。
> 以下条目为 2026-08-08 依据 `pubspec.yaml` 版本变更点与其间的提交历史**事后重建**，
> 仅保留可从 git 核实的要点，不等同于当时的原始发版说明；各版的验证结论与已知问题已无法追溯。
> 生成式的 `docs/releases/xworkmate-changelog.md` 由 `tool/render_release_docs.dart` 从 git 引用渲染，与本文件相互独立。

## 1.1.10 — 2026-07-28

- 制品预览选择范围收敛到工作区内。
- CI：接入 Vault 读取 OBS Token 并自动触发 RPM 构建；接入 Launchpad PPA GPG key 与 dput 发布步骤。
- 工作台保持三栏布局可见。

## 1.1.9 — 2026-07-21

- 移动端抽屉加入语言与主题切换。
- macOS：Runner target 的 deployment target 对齐 Podfile 已强制的 15.6 下限。
- CI：修复导致分支方向门禁失效的非法 permissions 值。

## 1.1.8 — 2026-07-20

- 移动端持久化迁移到 SharedPreferences，清理死代码。
- 修复 iOS 重启后数据被清空的问题。
- 安全：iOS secrets 迁入 Keychain，重装即登出。
- 存储：线程持久化拆分为按会话独立文件。

## 1.1.7 — 2026-07-15

- 移动端附件逻辑补齐。
- 移动端加入紧凑版插件与技能选择器；iOS 任务体验改版。
- 修复 `ListTile` 的 `DecoratedBox` 断言。
- 网关任务提示词中把 Execution 上下文提到 User request 之外。

## 1.1.6 — 2026-07-08

- 制品匹配支持目录级与递归收集。
- 插件工作流状态机第二批：状态迁移、运行追踪、多语言运行时脚手架。
- 组合器按任务会话持久化已选插件。

## 1.1.5 — 2026-06-30

- 以 `pasteboard` 替换 `super_clipboard`，移除 cargokit / Rust 依赖。
- 安装器：断点续传、安全卸载已挂载 DMG、经 API 下载发布产物。

## 1.1.4 — 2026-06-03

- 远程桌面 UI 与客户端 WebRTC 接入。
- Bridge 响应中断后保留制品。
- OpenClaw：制品同步与忽略策略；经 Bridge 控制面重新关联任务。

## 1.1.3 — 2026-05-28

- 修复技能选择器加载。
- 新增任务批量归档。
- 修复 main 分支的 Apple preflight。

## 1.1.2 — 2026-05-24

- 移除移动端审批界面。
- 任务选中顺序保持稳定。
- 网关技能分组显示。

## 1.1.1 — 2026-05-19

- 排队任务反馈可见。
- 支持 OpenClaw 排队任务提交。
- 测试线程工作区相互隔离。

## 1.1.0 — 2026-04-08

- 桌面端 ACP 切换为直连 Go stdio bridge。
- 移除 ACP bypass 兜底路径与过期架构文档。
- 单 Agent 任务流统一到 ACP。
- 网关状态与 ACP endpoint 诊断信息规范化。


## 0.7.0 — 2026-03-24

### Highlights
- 设置页新增 `ACP 外部接入`，支持为 `Codex / OpenCode / Claude / Gemini` 分别配置独立的外部 ACP endpoint。
- Single Agent 外部 ACP 模式不再错误复用本地 LLM API 模型；当前线程会改为显示 ACP 真实返回的运行时模型。
- Codex ACP 直连链路补齐当前协议：`thread/start`/`turn/start` 与新的 `input` item 序列兼容，真实 WebSocket 任务执行已跑通。
- 本地持久化与 macOS 打包链路延续稳定化，`settings.yaml` / `tasks/*.json` / `secrets/*.secret` 的文件存储布局保持不变。

### Current Delivery Scope
- 已交付：外部 ACP endpoint 配置 UI、Codex ACP provider 选择、运行时模型归属修正。
- 已交付：Codex app-server thread/turn 协议适配与 websocket 真实链路验证。
- 已交付：macOS DMG 打包、覆盖安装到 `/Applications/XWorkmate.app` 的发布路径。

### Known Issues
- `flutter test` 全量仍有既有失败：`assistant_page_test` 2 个 pending timer、`modules_page_test` 1 个重复文案断言。
- macOS device-run 仍可能出现 `Failed to foreground app; open returned 1`，需要串行执行并结合人工检查。

### Dev
- `pubspec.yaml`: 当前版本更新为 `0.7.0+1`
- 发版分支：`release/v0.7`
- 预期 tag：`v0.7.0`

## 0.6.1 — 2026-03-22

### Highlights
- 修复本地配置持久化链路：`SecureConfigStore` 增加标准目录 fallback，`SettingsStore`/`SecretStore` 首次启动自动准备耐久目录结构。
- 持久化策略改为默认 fail-fast：当耐久路径不可解析或数据库不可打开时直接报错，避免静默内存化导致重启丢配置。
- 在显式内存回退模式下补齐“尽力回写”机制：后续写入和退出阶段会尝试同步到标准耐久目录。
- 关闭未完备账号入口：`mobile.workspace.account` 与 `desktop.navigation.account` 标记为 `experimental` 且 `enabled: false`。
- 补充回归测试覆盖“路径失败报错”和“默认支持目录 fallback 跨实例持久化”。

### Dev
- `pubspec.yaml`: 当前版本更新为 `0.6.1+1`
- 本次按用户要求直接在 `main` 分支提交，预期 tag 为 `v0.6.1`

## 0.6.0 — 2026-03-22

### Highlights
- 本地配置、Gateway 凭证和 Assistant 任务会话改为以 secure storage 管理的密钥做加密持久化，重启和覆盖安装后不再丢失。
- `单机智能体` 线程补齐本地技能自动发现和当前线程可选技能列表恢复，线程状态与模型选择继续保持隔离。
- Flutter Web assistant shell、Web Chrome 会话持久化和移动端安全控件一起补齐，多端可用性明显提升。
- Assistant composer 高度自适应、执行目标切换即时刷新、侧栏默认宽度等桌面交互问题已收敛。
- Windows / Linux parity、macOS DMG 打包和多平台构建发布流程持续补强。

### Current Delivery Scope
- 已交付：加密后的本地 settings snapshot、assistant threads 和 sealed backup 恢复链路。
- 已交付：Single Agent 线程技能自动发现、线程状态清理和重启恢复。
- 已交付：Flutter Web assistant shell、Web 持久化修复、移动端安全壳控件和桌面布局微调。
- 已交付：Windows / Linux parity 修复、多平台 build and release workflow、macOS 安装与分发产物。

### Not Yet Implemented
- `Settings external agents detail shows Codex bridge runtime states` 相关全量测试基线仍需单独收敛，不纳入本次 release 变更。
- 内置 Codex / Rust FFI 仍保持 experimental，不视为稳定默认运行模式。
- 更通用的外部 Code Agent provider 调度和可视化管理 UI 还未完成。

### Known Issues
- 远程或外部 CLI 协同仍受本机安装状态、Gateway 可达性和环境依赖影响，建议按 case 文档补一轮人工验收。
- macOS integration 测试仍可能受到宿主前台拉起行为影响，需要串行执行并结合人工检查。

### Dev
- `pubspec.yaml`: 当前版本更新为 `0.6.0+1`
- `release/v0.6` 作为本次发版分支，预期 tag 为 `v0.6`

## 0.5.0 — 2026-03-20

### Highlights
- Assistant 任务线程升级为持续会话：支持流式回复、继续追问、线程归档和重启恢复。
- 任务列表按 `单机智能体 / 本地 OpenClaw Gateway / 远程 OpenClaw Gateway` 分组，保持极简列表布局。
- Multi-Agent 协作正式升级为 `Architect / Engineer / Tester`，并可选 `ARIS` 作为最强协作框架。
- ARIS bundle 作为只读资产内嵌进 App，`skills/` 直接复用 upstream，`llm-chat` 与 `claude-review` 切到 Go core。
- `Ollama Cloud` 文案与默认地址统一，Go core 保持为包外开发态能力，不再内嵌进 `.app`。

### Current Delivery Scope
- 已交付：Single Agent streaming threads、OpenClaw 本地/远程任务线程、手动归档与持续会话恢复。
- 已交付：Multi-Agent managed runtime、ARIS framework preset、本地优先 Ollama 回退、Go core runtime 和打包分发。
- 已交付：Settings / Assistant 里的 ARIS 轻量状态展示、任务分组、Ollama Cloud 设置迁移。
- 保持 truth-first：Scheduled Tasks 仍是 `cron.list` 只读视图；Memory 仍是 `memory/sync` 同步能力，不宣传 CRUD。

### Not Yet Implemented
- 内置 Codex / Rust FFI 仍未交付，`builtIn` 只保留为 experimental placeholder，不可视为稳定运行模式。
- 泛化的外部 Code Agent provider chooser / 调度 UI 还未落地；当前以角色配置和 preset 为主。
- OpenClaw Gateway 到外部 CLI 的直连 RPC、无 UI/headless 常驻执行、远程分布式调度不在 `v0.5` 交付范围内。
- `Tasks` 与 `Memory` 相关能力仍以 truth 收口为主，没有新增伪造接口或误导性交互。

### Known Issues
- ARIS local-first 协作仍依赖本地 Ollama endpoint 可达，缺失时会退化到已配置的云端或可用 CLI。
- Gemini / Claude / Codex / OpenCode 的深度能力仍受本机安装状态约束；未安装时只保证回退链路可用。
- 外部 CLI 全链路协作仍建议按 `docs/cases/README.md` 做一轮手动验证。

### Dev
- `pubspec.yaml`: 当前版本为 `0.5.0+1`
- macOS / iOS build name 和 build number 继续由 Flutter 版本号统一驱动
