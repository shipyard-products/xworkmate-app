// Private adapter for the pinned Session Hub 1.3.0 client. Keep the upstream
// bundle (including its hash) intact. Only replace reviewed source literals
// on the indicated lines, never rendered text or user-supplied data.
const copy = [
  // Tool visibility
  [98, '从未', 'Never'],
  [[100, 102], '刚刚', 'Just now'],
  [103, ' 分钟前', ' min ago'],
  [105, ' 小时前', ' hr ago'],
  [107, ' 天前', ' d ago'],
  [202, '返回了不同对话的设置', 'Received settings for a different session'],
  [218, '已保存，但刷新失败：', 'Saved, but refresh failed: '],
  [218, '读取对话设置失败：', 'Could not load session settings: '],
  [256, '读取模板失败：', 'Could not load templates: '],
  [444, '常驻', 'Always on'],
  [444, '按需', 'On demand'],
  [444, '关闭', 'Off'],
  [471, '设为', 'Set to '],
  [542, '保存对话设置失败：', 'Could not save session settings: '],
  [592, '模板操作失败：', 'Template operation failed: '],
  [611, '已新建模板「', 'Created template “'],
  [[611, 618, 632], '」', '”'],
  [618, '已覆盖模板「', 'Replaced template “'],
  [625, '已设为新对话默认', 'Set as the default for new sessions'],
  [625, '已取消新对话默认', 'Cleared the default for new sessions'],
  [632, '已删除模板「', 'Deleted template “'],
  [643, '已载入「', 'Loaded a draft from “'],
  [643, '」的草稿', '”'],
  [643, '此模板与当前设置相同', 'This template matches the current settings'],
  [658, '「', '“'],
  [658, '」暂未在本对话挂载。草稿已更新；工具挂载后才会应用这项设置。', '” is not loaded in this session. The draft was updated. This setting takes effect when the tools load.'],
  [[774, 1179], ' 个按需', ' on demand'],
  [775, ' 个关闭', ' off'],
  [777, ' · 全部常驻', ' · Always on'],
  [[828, 864], 'MCP 服务器', 'MCP server'],
  [[864], '插件', 'Plugin'],
  [828, '未归类', 'Uncategorized'],
  [[854, 920], '收起', 'Collapse '],
  [[854, 920], '展开', 'Expand '],
  [855, '收起', 'Collapse'],
  [855, '展开该组的工具', 'Show tools in this group'],
  [872, '这组工具在当前 preset 里没有任何一个被挂载 —— 改状态不会改变模型能看到的工具', 'This preset loads none of these tools. Changing their status will not affect what the model sees.'],
  [873, '本对话只挂载了这些；其余属于全局注册表但当前 preset 未启用', 'Only these tools are loaded in this session. The preset excludes the other registered tools.'],
  [875, '本对话未启用', 'Off in this session'],
  [875, '本对话 ', 'In this session: '],
  [879, '单关 ', 'Off individually: '],
  [884, ' 个 · ', ' · '],
  [890, '系统预设组不可整组改（防新工具静默消失）', 'Edit system tools individually to avoid hiding new tools.'],
  [899, '（该组暂无工具明细）', 'No tool details for this group.'],
  [921, '收起定义', 'Hide definition'],
  [921, '查看工具定义', 'Show tool definition'],
  [932, '本对话没有挂载这个工具（当前 preset 未启用）', 'This session’s preset does not load this tool.'],
  [934, 'run_code 不可隐藏/按需（PTC 唯一调用通道）', 'PTC requires run_code to be always on.'],
  [946, '未启用', 'Off'],
  [947, '已加载', 'Loaded'],
  [963, '加载定义中…', 'Loading definition…'],
  [965, '取不到定义：', 'Could not load definition: '],
  [[1001, 1202, 4005], '工具可见性门控', 'Tool visibility'],
  [1002, '加载中…', 'Loading…'],
  [1015, '刷新', 'Refresh'],
  [[1017, 3801], '关闭（Esc）', 'Close (Esc)'],
  [[1017, 3801], '关闭', 'Close'],
  [1046, '常驻表 ≈ ', 'Always on ≈ '],
  [1047, '按需可省 ≈ ', 'On-demand savings ≈ '],
  [1068, '模板', 'Templates'],
  [[1068, 1177, 2456], '（', ' ('],
  [[1068, 2456], '）', ')'],
  [1069, '新对话默认：', 'Default for new sessions: '],
  [1076, '正在读取模板…', 'Loading templates…'],
  [1079, '重试', 'Retry'],
  [1081, '还没有模板。可将当前工具设置存成第一套。', 'No templates yet. Save your current tool settings to create one.'],
  [1083, '选择模板', 'Choose a template'],
  [1095, '默认', 'Default'],
  [1106, '载入草稿', 'Load draft'],
  [1110, '更新中…', 'Updating…'],
  [[1110, 3687, 3689], '取消默认', 'Clear default'],
  [[1110, 3689], '设为默认', 'Set as default'],
  [1113, '载入会替换草稿，点底部「保存」后对本对话生效。', 'Loading replaces the draft. Select Save below to apply it to this session.'],
  [1114, '载入会替换预览草稿。设为默认后，新对话将使用该模板。', 'Loading replaces the preview. Set this template as the default to use it in new sessions.'],
  [1116, '管理此模板', 'Manage template'],
  [1121, '用当前工具设置和草稿覆盖此模板，保留名称', 'Replace this template with the current settings and draft, keeping its name'],
  [1122, '覆盖中…', 'Replacing…'],
  [1122, '覆盖模板', 'Replace template'],
  [1129, '删除模板…', 'Delete template…'],
  [1132, '删除共享模板「', 'Delete shared template “'],
  [1132, '」？已保存的对话设置会保留。', '”? Saved session settings will be kept.'],
  [1140, '取消', 'Cancel'],
  [1144, '删除中…', 'Deleting…'],
  [1144, '确认删除', 'Confirm deletion'],
  [[1151, 3699], '新模板名称', 'New template name'],
  [1155, '例如：写作工具', 'e.g. Writing tools'],
  [1163, '用当前工具设置和草稿新建一个共享模板', 'Create a shared template from the current tool settings and draft'],
  [1164, '新建中…', 'Creating…'],
  [1164, '新建模板', 'Create template'],
  [1166, '模板库在对话之间共享。新建和覆盖会记录当前草稿。', 'Templates are shared across sessions. Creating or replacing a template saves the current draft.'],
  [1176, '仅开启系统组', 'System groups only'],
  [1176, '兼容旧版模板', 'Legacy template'],
  [1177, ' 个未列出）', ' unlisted)'],
  [[1178, 1179, 1414, 2159, 2518, 4083], '，', ', '],
  [1184, '正在保存到当前对话…', 'Saving to this session…'],
  [1186, '有改动待保存', 'Unsaved changes'],
  [1186, '预览草稿未保存；请先发一条消息', 'Preview not saved. Send a message first.'],
  [1187, '对话设置在下一轮生效，模板单独保存。', 'Settings take effect next turn. Templates are saved separately.'],
  [1187, '可设置默认模板供新对话使用。', 'Set a default template for new sessions.'],
  [1188, '放弃', 'Discard'],
  [[1193, 3847], '保存中…', 'Saving…'],
  [1193, '保存', 'Save'],
  [1215, '当前对话：继承默认模板「', 'This session inherits the default template “'],
  [1215, '」；保存只影响本对话。', '”. Saving affects only this session.'],
  [1216, '当前对话：保存只影响本对话。', 'Saving affects only this session.'],
  [1217, '新对话预览：建立对话前仅预览，不会修改全局设置。', 'New session preview. No global settings will change.'],
  [1237, '知道了', 'Got it'],
  [1248, '正在读取工具设置…', 'Loading tool settings…'],
  [1250, '点击顶部「刷新」重新读取工具设置。', 'Select Refresh above to reload tool settings.'],
  [1252, '暂无工具分组。发一条消息后可刷新查看。', 'No tool groups yet. Send a message, then refresh.'],
  [1254, '没有匹配「', 'No tools match “'],
  [1254, '」的工具。', '”.'],
  [[1330, 1331], '已关 ', 'Off: '],
  [1348, '工具门控：新对话预览', 'Tool visibility: preview for new sessions'],
  [1349, '工具门控：', 'Tool visibility: '],
  [1349, '（点击调整本对话工具）', ' (edit session tools)'],
  [1350, '工具门控：查看本对话工具设置', 'Tool visibility: view session tool settings'],
  [1354, '工具门控', 'Tools'],
  [[1405, 4018], '工具门控', 'Tool visibility'],
  [[1375, 2141, 2497], '：', ': '],
  [1377, '[dsh-session-hub-gate] 槽位注册失败：', '[dsh-session-hub-gate] Slot registration failed: '],
  [1413, '[dsh-session-hub-gate] 客户端半边已加载', '[dsh-session-hub-gate] Client loaded'],
  [[1414, 2518], ' 个槽位注册失败', ' slot registrations failed'],

  // Prompts already has its own ZH/EN dictionaries.
  [2130, 'locale：', 'locale: '],
  [2143, '[dsh-session-hub-prompts] 槽位注册失败：', '[dsh-session-hub-prompts] Slot registration failed: '],
  [[2153, 4018], '提示词', 'Prompts'],
  [2158, '[dsh-session-hub-prompts] 客户端半边已加载', '[dsh-session-hub-prompts] Client loaded'],
  [2159, ' 项失败', ' failed'],

  // Agent presets
  [2245, '未记录', 'Not recorded'],
  [2282, '读取失败', 'Loading failed'],
  [2382, '已经是这个模式', 'Already using this preset'],
  [2382, '已切到「', 'Switched to “'],
  [2382, '」，下一条消息生效', '” for the next message'],
  [2384, '切换失败', 'Switch failed'],
  [[2385, 2389], '切换失败：', 'Switch failed: '],
  [[2407, 2411, 2456, 2509], 'Agent 预设', 'Agent preset'],
  [2412, '暂不可切换', 'Switching unavailable'],
  [2412, '切换后下一条消息生效', 'Applies to the next message'],
  [2415, '正在读取预设…', 'Loading presets…'],
  [2415, '请先打开会话。', 'Open a session first.'],
  [2415, '没有可用预设。', 'No presets available.'],
  [2434, '该预设激活异常：', 'Could not activate this preset: '],
  [2441, '。恢复空闲后重新打开菜单即可刷新。', '. Reopen the menu once the session is idle.'],
  [2456, ' · 点击切换', ' · Click to switch'],
  [2498, '[dsh-session-hub-presets] 槽位注册失败：', '[dsh-session-hub-presets] Slot registration failed: '],
  [2517, '[dsh-session-hub-presets] 客户端半边已加载', '[dsh-session-hub-presets] Client loaded'],

  // Model routing
  [2653, '未知错误', 'Unknown error'],
  [2677, '宿主返回的不是 JSON（HTTP ', 'Host returned a non-JSON response (HTTP '],
  [2677, '）：', '): '],
  [[2903, 2909], '第 ', 'Row '],
  [2903, ' 行：说明不能为空', ': enter a description'],
  [2909, ' 行（', ' ('],
  [2909, '）：provider 与 model 必须同时填', '): enter both provider and model'],
  [3181, '先给模板起个名字', 'Name the template first'],


  [[3682, 3687, 3692], '先选一个模板', 'Choose a template first'],
  [3225, '模板已删除。', 'Template deleted.'],
  [3242, '取模型清单失败：', 'Could not load models: '],

  [3457, '试算失败：', 'Test failed: '],
  [3510, '删掉这一条', 'Remove this entry'],
  [3520, '+ 加一个允许的模型', '+ Allow a model'],
  [3526, '子代理白名单', 'Subagent allowlist'],
  [3545, '只允许下面这些', 'Allow only the following models'],
  [3567, '任务说明或关键词', 'Task description or keywords'],
  [3575, '删掉这一行', 'Remove this row'],
  [3592, '任务路由', 'Task routes'],
  [3608, '+ 添加路由', '+ Add route'],
  [3627, '还没有路由可删', 'No routes to remove'],
  [3628, '删掉最后一条路由（要删指定的一行，用那行右侧的 ×）', 'Remove the last route. Use × to remove a specific row.'],
  [3630, '删除末行', 'Remove last row'],
  [3638, '主模型复用', 'Main model reuse'],
  [3645, '允许子代理使用本对话的主模型', 'Allow subagents to use this session’s main model'],

  [3668, '选择路由模板', 'Choose a routing template'],
  [3676, '（还没有模板）', '(No templates yet)'],
  [3676, '（选一个模板）', '(Choose a template)'],
  [3678, '　★默认', ' ★ Default'],
  [3682, '用这个模板覆盖本对话的配置（模板本身不变）', 'Replace session settings without changing the template'],
  [3684, '套用到本对话', 'Apply to session'],
  [3687, '设为无独立配置对话的默认模板', 'Set as default for sessions without custom settings'],
  [3692, '删掉这个模板', 'Delete this template'],
  [3694, '删除模板', 'Delete template'],
  [3704, '把当前这套配置存成模板', 'Save the current settings as a template'],
  [3706, '存为模板', 'Save as template'],
  [3713, '白名单未设置', 'No allowlist'],
  [3714, '白名单 ', 'Allowlist: '],
  [3715, '允许', 'allowed'],
  [3715, '禁止', 'blocked'],
  [3727, '路由试算', 'Test routing'],
  [3732, '例如：帮我翻译文档', 'e.g. Translate a document'],
  [3732, '试算任务说明', 'Task description for the test'],
  [3734, '试算', 'Test'],

  [3754, '宿主在解读设置时发现这些情况（已按可用的部分生效）：\n· ', 'The host applied the valid settings and reported these issues:\n· '],
  [3769, '委派工具未注册：', 'Delegation tool not registered: '],
  [[3769, 3770], '未知原因', 'unknown reason'],
  [3770, '路由说明未接入提示词：', 'Routing instructions not added to the prompt: '],
  [3771, '数据目录不可写：', 'Data directory is not writable: '],
  [3772, '读设置文件失败：', 'Could not read settings file: '],
  [3797, '本对话的模型路由', 'Model routing for this session'],
  [[3800, 4010], '子代理模型路由', 'Subagent model routing'],
  [3803, ' 委派，不更改主模型或原生 subagent。', ' in this session. The main model and native subagents are unchanged.'],
  [3820, '（模型清单不可用：', '(Model list unavailable: '],
  [3820, '　仍可直接手填 provider/model）', '. You can still enter a provider and model.)'],
  [3824, '数据文件位置', 'Data file location'],
  [3840, '清空本对话设置', 'Clear session settings'],
  [3843, '重新读取', 'Reload'],
  [3847, '保存本对话设置', 'Save session settings'],
  [3847, '已保存', 'Saved'],
  [3918, '给本对话设子代理模型路由', 'Set up subagent model routing for this session'],
  [3922, '路由', 'Routes'],
  [3945, '模型路由', 'Model routing'],

  // Settings and migration
  [4004, '会话工具', 'Session tools'],
  [4006, '提示词面板', 'Prompt palette'],
  [4006, '管理常用提示词，按需插入会话输入框。', 'Manage saved prompts and insert them into the composer.'],
  [4007, '预设切换器', 'Preset switcher'],
  [4007, '在输入框旁切换当前会话的 Agent 预设。', 'Switch the current session’s agent preset beside the composer.'],
  [4009, '模型选择', 'Model selection'],
  [4011, '模型搜索', 'Model search'],
  [4011, '在输入框的模型菜单中按关键词查找模型。', 'Find models by keyword in the composer’s model menu.'],
  [4012, '分类标签与收藏', 'Tags and favorites'],
  [4012, '按提供商筛选模型，收藏常用模型。', 'Filter by provider and save favorite models.'],
  [4018, '预设', 'Presets'],
  [4018, '子代理路由', 'Subagent routing'],
  [4018, '模型筛选与收藏', 'Model filters and favorites'],
  [4019, '已导入', 'Imported'],
  [4019, '保留已有数据', 'Kept existing data'],
  [4019, '未找到旧数据', 'No legacy data found'],
  [4019, '沿用宿主预设', 'Using host presets'],
  [4019, '旧插件运行中，暂缓迁移', 'Migration deferred while the legacy plugin is running'],
  [4019, '部分导入', 'Partially imported'],
  [4019, '导入失败', 'Import failed'],
  [4074, '暂无自动迁移记录。', 'No automatic migration records yet.'],
  [4076, '自动迁移简报', 'Automatic migration report'],
  [4080, '状态未知', 'Unknown status'],
  [4105, '正在同步…', 'Syncing…'],
  [4112, '已同步', 'Synced'],
  [4134, '已由旧插件接管。', 'Handled by the legacy plugin. '],
  [4135, '停用旧插件并重载后生效。', ' Disable the legacy plugin and reload to apply.'],
  [4136, '此开关仅保存会话中枢的启用偏好，不影响旧插件。', ' This switch saves the Session Hub preference only. It does not affect the legacy plugin.'],
  [[4150, 4162], '会话中枢', 'Session Hub'],
  [4152, '同步设置', 'Sync settings'],
  [4155, '正在读取会话中枢设置…', 'Loading Session Hub settings…'],

  // Composer model picker
  [4258, '收藏仅保存在此浏览器', 'Favorites saved in this browser only'],
  [4258, '收藏未保存，仅本次有效', 'Favorites not saved. Changes last only for this session.'],
  [4299, '收藏已满，请先取消一个收藏', 'Favorites full. Remove a favorite first.'],
  [4312, '搜索模型、ID 或提供方', 'Search models, IDs or providers'],
  [4320, '筛选提供方或收藏（Alt+T）', 'Filter by provider or favorites (Alt+T)'],
  [4327, '清空筛选', 'Clear filters'],
  [4382, '★ 收藏', '★ Favorites'],
  [4384, '全部', 'All'],
  [4502, '没有符合筛选条件的模型', 'No models match the filters'],
  [4503, '还没有收藏，点模型旁的 ☆ 添加', 'No favorites yet. Select ☆ beside a model to add it.'],
  [4503, '正在读取收藏…', 'Loading favorites…'],
  [4718, '加载失败', 'Loading failed'],
  [4742, '界面注册失败，请刷新后重试。', 'UI registration failed. Refresh and try again.'],
  [4755, '模型菜单挂载失败，请刷新后重试。', 'Could not mount the model menu. Refresh and try again.'],
  [4771, '未能连接会话中枢', 'Could not connect to Session Hub'],
  [4789, '暂时无法连接宿主，正在重试。', 'Host unavailable. Retrying…'],

  // Session Hub 1.3.0: grouped tools, template previews, effort and toolbar.
  [471, '清除单项设置，跟随组状态', 'Clear this override and follow the group'],
  [478, '跟随组', 'Follow group'],
  [828, '插件工具组', 'Plugin tools'],
  [863, ' · 与 MCP 一样可整组设置，不停用插件本身', ' · Manage as a group like MCP without disabling the plugin'],
  [864, '内置或来源未知 · 不可整组改', 'Built-in or unknown source · Group controls unavailable'],
  [934, '按需工具的加载入口，始终常驻', 'Always on to load on-demand tools'],
  [940, '组限制优先；单项设置会保留，重新开启组后仍生效', 'Group restrictions take priority. Individual settings return when you re-enable this group.'],
  [940, '组已关闭', 'Group off'],
  [940, '跟随组按需', 'On demand with group'],
  [1032, '搜索插件、MCP、工具名或说明', 'Search plugins, MCP, tool names or descriptions'],
  [1034, '搜索插件、MCP、工具名或说明…', 'Search plugins, MCP, tool names or descriptions…'],
  [2461, '预设', 'Presets'],
  [2608, '由主对话选择', 'Let the lead choose'],
  [2612, ' · 思考强度：', ' · Reasoning effort: '],
  [2617, '试算失败', 'Test failed'],
  [2620, '不可直接委派：', 'Cannot delegate directly: '],
  [2620, '命中：', 'Matched: '],
  [[2621, 3812], '（', ' ('],
  [2621, '）', ')'],
  [2621, '，', ', '],
  [2622, '未命中路由。主对话须主动选择模型，不会自动派给主模型。', 'No route matched. Choose a model explicitly; the main model is not assigned automatically.'],
  [2853, '请补全子代理白名单的提供方和模型，或选择「禁止」。', 'Complete the provider and model in the allowlist or disable delegation.'],
  [2892, '路由和白名单各最多 64 条', 'Routes and the allowlist can each have up to 64 entries'],
  [2895, '主模型说明最多 ', 'Main model note limit: '],
  [2895, ' 字', ' characters'],
  [[2904, 3408], '第 ', 'Row '],
  [2904, ' 行：任务说明重复', ': duplicate task description'],
  [2957, '没有任务路由。', 'No task routes.'],
  [[2959, 3599], '任务说明', 'Task description'],
  [[2959, 3599], '提供方', 'Provider'],
  [[2959, 3599], '模型', 'Model'],
  [[2959, 3572, 3599], '思考强度', 'Reasoning effort'],
  [2959, '备注', 'Notes'],
  [3083, '会话回读不匹配', 'Session readback mismatch'],
  [3084, '模板列表格式错误', 'Invalid template list'],
  [3089, '回读的独立设置与套用的模板不一致', 'Saved session settings differ from the selected template'],
  [3110, '操作已提交，回读失败：', 'Submitted, but verification failed: '],
  [3110, '读取失败：', 'Read failed: '],
  [3110, '。请重新读取。', '. Reload to try again.'],
  [3152, '宿主未确认写入', 'The host did not confirm the write'],
  [3194, '已存为模板「', 'Saved as template “'],
  [3194, '」，未写入本对话。', '” without changing this session.'],
  [3196, '覆盖模板「', 'Overwrite template “'],
  [3196, '」？跟随它的对话也会更新。', '”? Sessions following it will also update.'],
  [3207, '已套用「', 'Applied “'],
  [3207, '」并保存为本对话独立配置。', '” and saved a separate copy for this session.'],
  [[3209, 3439], '放弃未保存的草稿，', 'Discard the unsaved draft? '],
  [3209, '用「', 'Apply “'],
  [3209, '」覆盖并保存本对话设置？', '” and overwrite this session’s settings?'],
  [3217, '将「', 'Set “'],
  [3217, '」设为默认', '” as default'],
  [3217, '取消默认模板', 'Clear default template'],
  [3218, '？影响所有没有独立设置的对话。', '? This affects all sessions without custom settings.'],
  [3218, '已', 'Done: '],
  [3218, '。', '.'],
  [3224, '删除模板「', 'Delete template “'],
  [3224, '」？', '”? '],
  [3224, '跟随默认的对话会停止继承。', 'Sessions following the default will stop inheriting it.'],
  [3224, '已套用的副本不受影响。', 'Existing copies are unaffected.'],
  [3408, ' 行思考强度', ': reasoning effort'],
  [3413, '档位未知，可手填模型支持的档位 ID，或留空', 'Unknown levels. Enter a supported effort ID or leave blank.'],
  [3417, '原档位不在当前目录中，可另选或清空', 'Previous level unavailable. Choose another or clear it.'],
  [3417, '此模型不支持设置思考强度', 'This model does not support reasoning effort'],
  [3419, '（旧值）', ' (previous)'],
  [3429, '本对话设置已保存。', 'Session settings saved.'],
  [3430, '生效配置已变化，仍用草稿覆盖本对话设置？', 'Active settings changed. Overwrite them with your draft?'],
  [3439, '清空独立设置并恢复继承？', 'Clear custom settings and restore inheritance?'],
  [3440, '已清空本对话的独立设置。', 'Custom session settings cleared.'],
  [3445, '放弃未保存的草稿并重新读取？', 'Discard the unsaved draft and reload?'],
  [3482, '新对话预览', 'New session preview'],
  [3482, '「', ' “'],
  [[3482, 3483, 3718, 3811], '」', '”'],
  [3482, '，未套用。建立对话后可单独保存。', ', not applied. Save a separate copy once the session starts.'],
  [3483, '继承默认模板「', 'Inheriting default template “'],
  [3484, '继承父对话 ', 'Inheriting parent session '],
  [3485, '本对话独立配置', 'Custom session settings'],
  [3485, '（同「', ' (same as “'],
  [3485, '」）', '”)'],
  [3485, '本对话未设置路由', 'No routes set for this session'],
  [3486, '当前配置待核实', 'Settings not verified'],
  [3486, '正在读取设置…', 'Loading settings…'],
  [3487, '；下方草稿未保存', '; unsaved draft below'],
  [3529, '白名单同时约束任务路由和显式选择，包括复用主模型。', 'The allowlist covers task routes and explicit selections, including reuse of the main model.'],
  [3535, '不额外限制', 'No additional restrictions'],
  [3540, '禁止本模块委派', 'Disable delegation through this module'],
  [[3586, 3588], '当前生效的任务路由', 'Active task routes'],
  [3587, '生效配置已变化，下方保留了你的草稿。保存时需确认覆盖。', 'Active settings changed. Your draft is preserved below. Confirm before overwriting.'],
  [3592, '路由预览', 'Route preview'],
  [3592, '任务路由草稿', 'Task route draft'],
  [3594, '先匹配整句，再匹配最长关键词，最后尝试 *。未命中时须主动选择模型。', 'Try an exact match, then the longest keyword, then *. If none match, choose a model explicitly.'],
  [3596, '同一模型可按任务设置不同思考强度。留空不锁档，主对话每次委派可通过 reasoning_effort 单独选择。', 'Set effort per task, even for the same model. Leave blank to let the lead choose reasoning_effort for each delegation.'],
  [3648, '即使命中主模型，也须显式指定 provider 和 model，并满足白名单。', 'Reusing the main model requires explicit provider and model values and must respect the allowlist.'],
  [3648, '已禁止委派给当前主模型。', 'Delegation to the current main model is disabled.'],
  [3650, '主模型说明（可选）', 'Main model note (optional)'],
  [3652, '主模型说明', 'Main model note'],
  [3652, '说明哪些任务适合交给主模型，供主对话选择时参考', 'Describe which tasks suit the main model to help the lead choose'],
  [3663, '管理路由模板', 'Manage routing templates'],
  [3665, '选择模板仅预览，不会替换草稿。套用后保存独立副本，不再跟随默认模板。', 'Previewing a template keeps your draft. Applying saves an independent copy that no longer follows the default.'],
  [3665, '选择模板仅预览，建立对话后再套用。', 'Preview only. Apply after starting a session.'],
  [[3710, 3718], '模板预览「', 'Template preview “'],
  [3710, '」：', '”: '],
  [3715, ' · 主模型复用', ' · Main model reuse: '],
  [3717, '主模型说明：', 'Main model note: '],
  [3728, '只匹配已生效的规则，不使用草稿，也不启动子代理。', 'Tests active rules only. Ignores drafts and does not start a subagent.'],
  [3745, '当前生效的路由说明', 'Active routing instructions'],
  [3748, '当前没有发送给主模型的路由说明。', 'No routing instructions are being sent to the main model.'],
  [3803, '仅用于 ', 'Only affects '],
  [3808, '套用并保存', 'Apply and save'],
  [3808, '预览模板', 'Preview template'],
  [3811, '套用并保存「', 'Apply and save “'],
  [3811, '预览「', 'Preview “'],
  [3812, '，保存为独立副本', ', save a separate copy'],
  [3812, '，仅预览', ', preview only'],
  [3814, '（默认）', ' (default)'],
  [3830, '取消', 'Cancel'],
  [3834, '确认', 'Confirm'],
  [3838, '本对话没有独立设置', 'No custom settings for this session'],
  [3838, '清空本对话独立设置并恢复继承', 'Clear custom settings and restore inheritance'],
  [3918, '新对话路由预览', 'Preview routes for a new session'],
  [3918, '本对话已有子代理路由配置（点开修改）', 'Edit existing subagent routes for this session'],
  [4005, '按插件或 MCP 服务器整组管理工具，也可逐项调整。', 'Manage tools by plugin or MCP server, or adjust them individually.'],
  [4010, '为子代理设置候选模型和默认思考强度，主对话可逐次选择。', 'Set candidate models and default reasoning efforts. The lead can choose for each delegation.'],
  [4014, '输入栏', 'Composer'],
  [4015, '单入口模式', 'Single entry'],
  [4015, '把已开启的路由、工具门控、提示词和预设收进「会话中枢」菜单。', 'Group enabled routes, tool visibility, prompts and presets under Session Hub.'],
  [[4695, 4701, 4703, 4709], '会话中枢', 'Session Hub'],
]

// Embedded once per private factory, not in the global loader. Keep one
// listener per active Hub. React and picker controls update in place so
// changing language does not discard a draft or reapply a module.
function createHubLocale() {
  const key = 'dsh-workspaces/lang'
  function detect() {
    try {
      const saved = window.localStorage?.getItem(key)
      if (saved === 'zh' || saved === 'en') return saved
      return typeof navigator === 'undefined' || /^zh/i.test(navigator.language || 'zh') ? 'zh' : 'en'
    } catch { return 'zh' }
  }
  let lang = 'zh'
  const listeners = new Set()
  function change(next) {
    if (next === lang || (next !== 'zh' && next !== 'en')) return
    lang = next
    for (const listener of listeners) listener()
  }
  function start(signal) {
    change(detect())
    window.addEventListener('dsh-workspaces-language', event => change(event.detail), { signal })
    window.addEventListener('storage', event => { if (event.key === key) change(event.newValue || detect()) }, { signal })
  }
  function subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn) }
  const snapshot = () => lang
  function useLanguage(React) { React.useSyncExternalStore(subscribe, snapshot, snapshot) }
  function text(zh, en) { return lang === 'en' ? en : zh }

  // Only translate known built-in names and diagnostics. Never rewrite
  // custom presets, prompt text, route instructions, tool schemas or IDs.
  function preset({ id, name }) {
    const defaults = { standard: ['标准模式', 'Standard'], ptc: ['PTC 模式', 'PTC'], minimal: ['极简模式', 'Minimal'], cordis: ['创造模式', 'Creative'] }
    const item = defaults[id]
    return item && item[0] === name ? text(...item) : name
  }
  function group(g) { return g.kind === 'ungrouped' && g.label === '未归类' ? text(g.label, 'Uncategorized') : g.label }
  const messages = {
    '主对话明确选择模型': 'The lead selected a model explicitly.',
    'provider 和 model 必须成对传入。': 'Specify both provider and model.',
    '白名单为空，本会话不允许使用模型进行委派。': 'The allowlist is empty. Delegation is disabled.',
    '未命中路由，不会自动派给主模型。请权衡候选模型后主动选择，明确传入 provider 和 model。': 'No route matched. Compare the candidates and explicitly specify provider and model. The main model is not assigned automatically.',
    '无法确认当前主模型，暂不自动派发。请检查会话模型选择。': 'Automatic delegation paused. Check the session model selection.',
    '已关闭「允许模型指定自己作为子代理」，禁止复用主模型。': 'Main model reuse is disabled.',
    '命中主模型同款，不会自动自派。请权衡后显式传入 provider 和 model。': 'This matches the main model. Specify provider and model explicitly to reuse it.', 
    '等待宿主服务就绪，请稍后同步设置。': 'Waiting for host services. Sync settings again later.',
    '模块启动失败，请检查宿主日志。': 'Module startup failed. Check the host log.',
    '无法读取配置或数据目录，请检查后重新加载。': 'Could not read the configuration or data directory. Check both and reload.',
    '旧数据未完整导入，请检查源文件后重载。': 'Legacy data import incomplete. Check the source files and reload.',
    '模块启动或释放失败，请查看宿主日志。': 'Could not start or stop the module. Check the host log.',
    '操作失败，请检查数据目录及宿主日志。': 'Operation failed. Check the data directory and host log.',
    '数据目录或配置异常，未写入。': 'Invalid data directory or configuration. Changes were not saved.',
    '无效开关': 'Invalid toggle',
    '请求方法不正确': 'Incorrect request method',
    '请求方法不支持': 'Unsupported request method',
    '仅限同源请求': 'Same-origin requests only',
    '请使用 JSON 请求体': 'Use a JSON request body',
    '请求体过大': 'Request body too large',
    '请求体不是 JSON': 'Request body is not JSON',
    '缺少 sessionId': 'Missing sessionId',
    'sessionId 无效': 'Invalid sessionId',
    'sessionId 过长': 'Session ID too long',
    '缺少 presetId': 'Missing presetId',
    '缺少 id': 'Missing id',
    '模板不存在': 'Template not found',
    '模板名不能为空': 'Enter a template name',
    '模板名太长（上限 60 字）': 'Template names can contain up to 60 characters',
    '模板 id 无效': 'Invalid template ID',
    '模板是空的（白名单未设置、也没有任何路由）—— 存了也没有意义': 'Set an allowlist or add a route before saving a template',
    '写模板文件失败': 'Could not save the template file',
    '保存设置失败；已保留原设置': 'Save failed. Original settings retained',
    '门控已停用': 'Tool visibility is disabled',
    '未归类组不可隐藏（防止新工具静默消失）': 'The uncategorized group must remain visible so new tools are shown',
    '未归类组不可设为按需（防止新工具静默消失）': 'The uncategorized group must stay on so new tools are shown',
    'run_code 不可隐藏（PTC 模式唯一调用通道）': 'PTC requires run_code to remain visible',
    'run_code 不可隐藏/按需（PTC 模式唯一调用通道）': 'PTC requires run_code to be always on',
    '模板不能把未归类组设为按需': 'Templates cannot set the uncategorized group to on demand',
    '模板不能把 run_code 设为按需': 'Templates cannot set run_code to on demand',
    '提示词列表格式错误': 'Invalid prompt list format',
    '提示词面板已停用': 'Prompt palette is disabled',
    '内容不能为空': 'Enter some text',
    '编号不合法': 'Invalid prompt number',
    '这条提示词已经不在了': 'This prompt no longer exists',
    'order 必须是编号数组': 'order must be an array of prompt numbers',
    '排序列表与现有条目数不一致': 'The sort order does not match the number of prompts',
    '预设切换已停用': 'Preset switching is disabled',
    '请先打开并恢复这个会话': 'Open and restore this session first',
    '实时切换已关闭': 'Live switching is off',
    '无法确认会话空闲，暂不切换': 'Switching paused because session status is unknown',
    '这一轮还在进行，请等会话空闲后再切换': 'A turn is in progress. Wait for the session to become idle',
    'agentPresets 服务不可用': 'The agentPresets service is unavailable',
    '该预设激活异常，不能切换': 'Cannot switch because preset activation failed',
    '当前内核没有可用的预设挂载服务': 'The host has no preset loading service',
    '会话有其他任务，稍后再试': 'Session busy. Try again later',
    '当前会话尚未就绪，暂不切换': 'This session is not ready to switch presets',
    '切换已取消': 'Switch canceled',
    '挂载结果与请求不一致，已恢复原预设': 'Loaded preset did not match the request. Original preset restored',
    '路由已停用': 'Routing is disabled',
    '路由表应为 JSON 对象，请先修复文件': 'Fix the routing file first. It must contain a JSON object',
    '整串相等': 'exact match',
    '关键词命中': 'keyword',
    '兜底': 'fallback',
    '没有显式路由 ⇒ 子代理继承本会话自己的模型，白名单不参与判断': 'No explicit route. The subagent inherits the session model without checking the allowlist.',
    '命中路由，且在本会话白名单内': 'Route matched and the model is on the session allowlist.',
    '命中路由，但**不在**本会话白名单内 ⇒ 真跑会被拒绝': 'Route matched, but the session allowlist would block this model.',
    '命中路由；本会话没有设置白名单（未设置 ≠ 禁止）⇒ 放行': 'Route matched and is allowed because no allowlist is set.',
    '本对话已禁止自我指定': 'Main model reuse is blocked in this session.',
  }
  function message(value) {
    if (lang !== 'en' || typeof value !== 'string') return value
    if (Object.hasOwn(messages, value)) return messages[value]
    if (value.startsWith('命中任务路由：')) return 'Task route matched: ' + message(value.slice(7))
    if (/^本会话不允许使用模型 .+，请从白名单中选择。$/.test(value)) return value.replace(/^本会话不允许使用模型 (.+)，请从白名单中选择。$/, 'Model $1 is not allowed. Choose from the session allowlist.')
    const suffix = '；当前主模型未知，运行时再校验自我指定'
    if (value.endsWith(suffix)) return message(value.slice(0, -suffix.length)) + ' The main model is unknown. Reuse will be checked at runtime.'
    return value.replace(/^旧插件 (.+) 正在运行。停用旧插件并重载后自动接管。$/, 'Legacy plugin $1 is running. Disable it and reload to let Session Hub take over.')
      .replace(/^单条提示词最多 (\d+) 个字符$/, 'Prompts can contain up to $1 characters')
      .replace(/^最多保存 (\d+) 条提示词$/, 'You can save up to $1 prompts')
      .replace(/^编号 (\d+) 不存在$/, 'Prompt $1 not found')
      .replace(/^编号 (\d+) 重复$/, 'Duplicate prompt number: $1')
      .replace(/^提示词文件读取失败：/, 'Could not read prompts: ')
      .replace(/^未知预设：/, 'Unknown preset: ')
  }
  return { start, subscribe, useLanguage, text, preset, group, message, english: () => lang === 'en' }
}

export function localizeHub(source) {
  const lines = source.split('\n')
  function edit(line, before, after) {
    if (!lines[line - 1]?.includes(before)) throw Error(`Session Hub 1.3.0 locale anchor changed at line ${line}`)
    lines[line - 1] = lines[line - 1].replaceAll(before, () => after)
  }
  for (const [locations, zh, en] of copy) {
    for (const line of [locations].flat()) {
      const quoted = JSON.stringify(zh)
      const literal = lines[line - 1]?.includes(quoted) ? quoted : `'${zh}'`
      edit(line, literal, `hubLocale.text(${literal}, ${JSON.stringify(en)})`)
    }
  }
  // Use conditional expressions for interpolation. Only evaluate the active
  // branch, and keep the upstream expression verbatim for Chinese.
  function template(line, zh, en) {
    edit(line, zh, `(hubLocale.english() ? ${en} : ${zh})`)
  }
  function count(line, value, suffix, singular, plural) {
    const quoted = lines[line - 1]?.includes(JSON.stringify(suffix)) ? JSON.stringify(suffix) : `'${suffix}'`
    template(line, `${value} + ${quoted}`, `${value} + (${value} === 1 ? ${JSON.stringify(singular)} : ${JSON.stringify(plural)})`)
  }
  count(771, 'totalTools', ' 个工具', ' tool', ' tools')
  count(772, 'lazyGroupCount', ' 组按需', ' group on demand', ' groups on demand')
  count(773, 'hiddenGroupCount', ' 组关闭', ' group off', ' groups off')
  count(1176, 'chosen.length', ' 个自选组开启', ' custom group on', ' custom groups on')
  count(1178, 'hiddenCount', ' 个工具单独关闭', ' tool off individually', ' tools off individually')
  count(1330, 'state.hiddenGroupCount', ' 组', ' group', ' groups')
  count(1331, 'state.hiddenToolCount', ' 个', ' tool', ' tools')
  count(3487, '(effective?.taskRoutes?.length || 0)', ' 条路由', ' route', ' routes')
  count(3812, 't.taskRoutes.length', ' 条路由）', ' route)', ' routes)')
  count(3814, 't.taskRoutes.length', ' 条', ' route', ' routes')
  count(3711, 'pickedTemplate.taskRoutes.length', ' 条路由 · ', ' route · ', ' routes · ')
  count(3714, 'pickedTemplate.allowedSubagents.length', ' 条', ' entry', ' entries')
  template(4076, '`已复制 ${report.copied} 个文件，${report.errors} 个错误`', '`Files copied: ${report.copied}, errors: ${report.errors}`')
  template(4081, '`复制 ${item.copied} 个文件`', '`Files copied: ${item.copied}`')
  template(4082, '`${item.errors} 个错误`', '`Errors: ${item.errors}`')
  template(4105, '`正在保存${label}…`', '`Saving ${label}…`')
  template(4112, '`已保存${label}偏好`', '`Saved: ${label}`')
  template(4114, "`${key ? '保存' : '同步'}失败：${error?.message || String(error)}。请重试。`", "`${key ? 'Save' : 'Sync'} failed: ${hubLocale.message(error?.message || String(error))}. Try again.`")
  template(4137, '`功能异常：${error}`', '`Feature error: ${hubLocale.message(error)}`')
  template(4412, '`${label} · Alt+T 转到标签，Alt+S 收藏高亮模型`', '`${label} · Alt+T: focus tags, Alt+S: favorite highlighted model`')
  template(4435, "`${on ? '取消收藏' : '加入收藏'}：${p} / ${m} (Alt+S)`", "`${on ? 'Remove from favorites' : 'Add to favorites'}: ${p} / ${m} (Alt+S)`")
  template(4504, '`当前列表中找不到已收藏的 ${favorites.size} 个模型`', '`None of your favorites (${favorites.size}) are in this list`')

  edit(3, 'const factories=Object.create(null);', `const factories=Object.create(null);const hubLocale=(${createHubLocale.toString()})();`)
  edit(4714, 'mounted = new Map()', 'mounted = new Map(); hubLocale.start(stop.signal)')
  edit(4802, 'theme.remove(); channel?.close()', 'stop.abort(); theme.remove(); channel?.close()')
  for (const line of [141, 1280, 1609, 2253, 2981, 3877, 4087, 4642]) {
    if (!/^\s*function \w+\(.*\) \{\s*$/.test(lines[line - 1])) throw Error(`Session Hub component changed at line ${line}`)
    lines[line - 1] += ' hubLocale.useLanguage(React);'
  }
  // Resolve metadata when read and keep stable keys for the settings rows.
  for (const line of [1405, 2153, 2509, 3945, 4162]) {
    const label = lines[line - 1].match(/label: (hubLocale\.text\(.+?\))/)?.[0]
    if (!label) throw Error(`Session Hub label changed at line ${line}`)
    edit(line, label, `get label() { return ${label.slice(7)} }`)
  }
  edit(2136, 'Object.assign({ name: slotName }, options)', '{ name: slotName, ...options, get label() { return options.label } }')
  edit(4003, 'const groups = [', 'const groups = () => [')
  edit(4018, 'const sources = {', 'const sources = () => ({')
  edit(4019, 'const statuses = {', 'const statuses = () => ({')
  for (const line of [4018, 4019]) lines[line - 1] += ')'
  edit(4077, 'Object.entries(sources)', 'Object.entries(sources())')
  edit(4080, 'statuses[item.status]', 'statuses()[item.status]')
  edit(4156, 'groups.map', 'groups().map')
  edit(4156, 'key: title', 'key: items[0][0]')
  edit(4134, 'String(conflict)', 'hubLocale.message(String(conflict))')
  // Keep saved/sync feedback in the currently selected language too.
  edit(4101, 'async function run(key, label)', 'async function run(key)')
  for (const line of [4105, 4112]) {
    edit(line, 'setFeedback(key ?', 'setFeedback(() => () => { const label = groups().flatMap(section => section[1]).find(item => item[0] === key)?.[1]; return key ?')
    lines[line - 1] = lines[line - 1].replace(/\)\s*$/, ' })')
  }
  edit(4151, '}, feedback)', '}, feedback && feedback())')
  edit(4114, 'const message = ', 'const message = () => ')
  edit(4138, '}, failures[key])', '}, failures[key]())')
  edit(4153, "}, failures[''])", "}, failures['']())")

  // The host locale may differ from the workspace selection. Use the
  // upstream prompt dictionaries directly, including the {n} counter.
  edit(1610, "props && typeof props.t === 'function' ? props.t : function (key) { return ZH[key] || key }",
    "(key, args) => (hubLocale.text(ZH, EN)[key] || key).replace('{n}', args?.n ?? '')")
  edit(1667, "String(result.error || '')", "hubLocale.message(String(result.error || ''))")
  edit(423, 'err && err.message ? err.message : String(err)', 'hubLocale.message(err && err.message ? err.message : String(err))')
  for (const line of [804, 829, 854, 863, 864]) edit(line, 'g.label', 'hubLocale.group(g)')
  edit(658, 'group.label', 'hubLocale.group(group)')
  edit(2246, 'return preset.name', 'return hubLocale.preset(preset)')
  edit(2282, '(d.message || d.code)', 'hubLocale.message(d.message || d.code)')
  edit(2384, 'd && d.message', 'd && hubLocale.message(d.message)')
  edit(2438, '/失败/.test(message)', '/失败|^Switch failed:/.test(message)')
  edit(2441, 'data.switchBlocked +', 'hubLocale.message(data.switchBlocked) +')
  edit(2475, 'data?.switchBlocked', 'hubLocale.message(data?.switchBlocked)')
  edit(2655, 'return e.message', 'return hubLocale.message(e.message)')
  edit(2608, 'const CHOOSE_EFFORT = ', 'const CHOOSE_EFFORT = () => ')
  for (const line of [2612, 2963, 3412, 3417, 3418]) edit(line, 'CHOOSE_EFFORT', 'CHOOSE_EFFORT()')
  for (const line of [2617, 2618]) edit(line, 'return why', 'return hubLocale.message(why)')
  edit(2621, ' + matched.reason', ' + hubLocale.message(matched.reason)')
  edit(2623, ' + why :', ' + hubLocale.message(why) :')
  edit(4709, 'label:hubLocale.text', 'get label(){return hubLocale.text')
  edit(4709, ',locale:', '},locale:')

  // Repaint only picker controls owned by this module, never the host
  // search input. Retain the selected tag, query, button nodes and focus.
  edit(4252, 'function refresh()', 'const offLanguage = hubLocale.subscribe(() => { for (const view of menus.values()) view.relabel() }); function refresh()')
  edit(4613, 'ended = true;', 'ended = true; offLanguage();')
  edit(4258, 'const fallback = cached', 'const fallback = () => cached')
  edit(4299, 'note = hubLocale.text', 'note = () => hubLocale.text')
  edit(4500, 'let msg = note;', "let msg = note ? note() : '';")
  edit(4574, 'return { valid, update, dispose()', `return { valid, update, relabel() {
    ${lines[4311].trim()} ${lines[4313].trim()} ${lines[4319].trim()} ${lines[4326].trim()}
    update();
  }, dispose()`)
  // Provider names stay the same; the keyboard shortcut tooltip still changes.
  edit(4412, 'b.title = ', 'const tagTitle = ')
  edit(4410, 'if (b.textContent !== label) {', `${lines[4411].trim()} if (b.textContent !== label || b.title !== tagTitle) {`)
  lines[4411] = '          b.title = tagTitle;'
  return lines.join('\n')
}
