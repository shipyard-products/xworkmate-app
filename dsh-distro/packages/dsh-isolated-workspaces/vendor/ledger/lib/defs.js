import fs from "node:fs";
import { MANIFEST_REL_LEGACY } from "./daemon-bridge.js";
import { anchorOf, autoFullPct, blockHistoryFor, capsuleDirRel, capsulePathFor, compGateDecision, compactVsInject, compactionEndFailed, compactionEndSucceeded, currentSettings, diffBlocks, dshHome, encodeSessionDirName, estimateCompressibleTokens, fileSpecs, fnv1a, fuseWeight, hfSourceShort, hydrateCapsuleMemory, mechanicalWeight, mergeCapsuleMatter, normalizeSettings, numOf, officialSessionDisplay, officialSessionPath, panelUnitsOf, persistCapsuleMemory, precedenceFromManifest, precedenceValue, ranksOf, readCapsuleStore, readSessionIndex, readSessionPicked, readSessionRange, readShadowedStore, recordBlockHistory, recordShadowedIndex, renderProtocolBlock, renderShadowedIndex, renderToc, renderUnenabledCapabilities, selectLastTurnRange, setAnchor, settingDefaults, settingsOf, shadowedIndexOf, skeletonOf, specOf, splitBlocks, starValueOf, weightBlocks, weightFromAnswers, writeCapabilityManifest } from "./part1.js";
import { createCapsuleMemory, goalAgeOf, goalStampMs, goalTimeScope, goalWeightBasis, inspect, levelOn, parseGoalCards, renderCapsule, renderGoalCard, renderGoalTree } from "./part2.js";
import { blockInjectionEnabled, commitSettingsBaseline, extensionBlockOf, renderCompactInjection, renderInjectionBody, renderSettingsChangeLine, renderSettingsSnapshot, settingLabelOf, settingValueTextOf, settingsBaselineKeyOf, settingsBroadcastSeqOf, settingsChangesOf, settingsSnapshotLines, settingsValuesOf } from "./part3.js";
import { cardModeOf, isSafeCardKey, kindLocationOf, listCards, readCard, readKindRaw, renderCardIndex, renderCardToc, splitFileIntoCards, splitIntoCardParts, writeCardIndex } from "./part4.js";
import { compactionFailureAdvice, hashTextOf } from "./part5.js";
export const name = "dsh-ledger-memory";



export const inject = ["tools"];



















































export const SETTING_SPECS = [















  {
    key: "settingPrecedence",
    kind: "choice",
    group: "priority",
    emphasis: true,
    label: "配置来源的优先级",
    options: () => [
      {
        value: PRECEDENCE_PANEL,
        label: "以设置面板为准（默认）",
        hint: "项目清单中的同名项不再覆盖面板取值，因此无需逐项目修改。",
      },
      {
        value: PRECEDENCE_PROJECT,
        label: "以项目清单为准",
        hint:
          "每个项目以自身 .dsh-ledger.json 中的取值为准，同一仓库可并存多套配置。" +
          "代价：面板修改对已登记项目不生效，需逐项目修改。",
      },
    ],
    hint:
      "仅影响 6 项：压缩方式、区块级注入、文件锚定、活跃台账行数上限、变更登记保留条数、活动日志各档。" +
      "其余 37 项恒以面板为准，与本项无关。",
  },

  {
    key: "mode",
    kind: "choice",
    group: "how",
    scopeNote: "project-first",
    label: "压缩方式",
    options: () => [
      {
        value: MODE_SURGICAL,
        label: "分流后压缩（唯一方式）",
        hint:
          "压缩前先将该段分为三桶：留在上下文、落进项目供按需查询、丢弃。" +
          "留在上下文的部分会在压缩后逐字注回，这是「指针」得以完整的前提。",
      },
    ],
    hint:
      "两种方式已合并：分流是每次压缩的标准步骤，决定哪些内容可压缩、以何种方式压缩。" +
      "本项保留仅为兼容旧项目清单，取值不影响行为。",
  },
  {
    key: "highFidelityCompact",
    kind: "boolean",
    group: "how",
    label: "高保真压缩",
    hint:
      "水位达到阈值时，由本插件在压缩前抓取一份逐字胶囊，压缩完成后将台账与胶囊注回上下文。" +
      "关闭后完全交由内核处理，被压缩的内容不再保留逐字副本。",
  },
  {
    key: "requireFlushBeforeCompact",
    kind: "boolean",
    group: "how",
    emphasis: true,
    label: "压缩前必须先记台账",
    hint:
      "压缩会丢弃逐字历史，因此压缩前需确认本轮进展已写入台账并产生一条日志。" +
      "未完成时不执行压缩，待完成后继续。这是本插件的核心安全规则。",
  },
  {
    key: "triageKeepMax",
    kind: "number",
    group: "how",
    unit: "条",
    label: "单次分流保留上限",
    hint:
      "压缩前挑选的「下一轮必须知道」清单，条目上限即本项取值。" +
      "超出部分按给定顺序截断，并如实报告截断条数。保留过多则压缩效果被抵消。",
    min: 3,
    max: 50,
    step: 1,
  },
  {
    key: "triageOwedMaxAgeMs",
    kind: "number",
    group: "how",
    unit: "分钟",
    label: "分流义务的有效期",
    hint:
      "插件要求执行分流而长期未执行时，超过本项时限即不再拦截压缩，避免阻塞工作。" +
      "单位分钟。调大即更严格要求先分流；调小即更易放行。",
    min: 1,
    max: 240,
    step: 1,
    scale: 60000,
  },
  {
    key: "capsuleMaxChars",
    kind: "number",
    group: "how",
    unit: "字符",
    label: "逐字胶囊长度上限",
    hint: "压缩后注回的逐字素材最多带多少字符。",
    min: 2000,
    max: 60000,
    step: 1000,
  },
  {
    key: "recallMaxChars",
    kind: "number",
    group: "how",
    unit: "字符",
    label: "回读原文的单次上限",
    hint:
      "使用 ledger_recall 读回被压缩的逐字原文时，单次返回的字符上限。" +
      "超出时停在事件边界并提示分段读取。",
    min: 2000,
    max: 200000,
    step: 1000,
  },


  {
    key: "incrementalCompact",
    kind: "boolean",
    group: "when",
    label: "增量（分段）压缩",
    hint:
      "默认关闭。主力方式为「回合末一次全量压缩，压至约 10%」。" +
      "增量仅压缩最旧一段并保留 60~80%，实测其折点位于靠前处，导致身后约 60 万 token 需按全价重算" +
      "（单次 36.5 万对全量 2.2 万），且落点逐轮抬高。开启后它会在回合内自动压缩，" +
      "仅在确需「边执行边小幅压缩」时启用。无论本开关如何，手动 /ledger light 与模型主动调用 mode=light 均仍可用。",
  },
  {
    key: "autoCompact",
    kind: "boolean",
    group: "when",
    label: "允许插件自动压缩",
    hint: "关掉后插件不再自行压缩。",
  },
  {
    key: "hardMaintenanceGate",
    kind: "boolean",
    group: "when",
    label: "收尾维护硬门（不落盘则不压缩）",
    hint:
      "开启（默认）：回合结束前未完成「落盘 + 分流」则不发生压缩，闸门不再到期放行。" +
      "关闭：退回旧行为，连续拦截 3 次或超时 20 分钟后放行，宁可压缩也不让流程停摆。" +
      "本项与防卡策略为相反的取舍，关闭即恢复防卡。",
  },
  {
    key: "deltaTriggerPoints",
    kind: "number",
    group: "when",
    unit: "点",
    label: "轻推：上涨多少点提醒一次",
    hint:
      "仅在开启「增量（分段）压缩」时生效；该开关关闭时轻推不会触发。" +
      "其行为为：水位较上次压缩上涨达到本项点数即提示可执行一次压缩，仅提示，不代为执行。",
    min: 5,
    max: 50,
    step: 1,
  },
  {
    key: "deltaRemovePoints",
    kind: "number",
    group: "when",
    unit: "点",
    label: "单次可压缩的点数上限",
    hint:
      "仅在开启「增量（分段）压缩」时生效。" +
      "每次增量压缩取「上次压缩至今增量」的一半，本项为其上限。" +
      "调小即每次更保守，水位回落慢；调大即允许单次压得更深。",
    min: 5,
    max: 80,
    step: 1,
  },
  {
    key: "minCompressPoints",
    kind: "number",
    group: "when",
    unit: "点",
    label: "压缩的最小体量门槛",
    hint:
      "待压缩段落至少需可压缩本项点数，否则本次压缩不划算，" +
      "因为压缩后必须重注台账与胶囊，代价可能超过收益。调大即攒得更久才压缩，更省但水位回落慢。" +
      "手动 /ledger light 不受本项约束。",
    min: 0,
    max: 10,
    step: 0.5,
  },
  {
    key: "triageKeepTotalMax",
    kind: "number",
    group: "when",
    unit: "条",
    label: "分流累积上限",
    hint:
      "跨多次分流累积的总条目上限，单次上限见前一项。" +
      "压缩前会将此期间全部分流的保留桶一并逐字注回，超出时按最旧优先丢弃并如实报数。" +
      "调大即保留更多判断但重注占用更多上下文；调小即更省但更早的判断会丢失。",
    min: 5,
    max: 200,
    step: 1,
  },
  {
    key: "highFidelityCompactRatio",
    kind: "number",
    group: "when",
    label: "全量压缩触发水位",
    hint: "水位到本值就在回合末压一次。调小＝压得更早、更省。" +



      "注意：内核对同一窗口还有它自己的一条线（窗口 − 该模型的输出预留 − 65536）。" +
      "若本值高于那条线，本插件这条就到不了，实际由内核更早压一次（那次同样有逐字胶囊与台账重注）；" +
      "每次水位提醒会如实报出两条线各是多少。",



    min: 0.15,
    max: 0.79,
    step: 0.01,
  },
  {
    key: "nudgeMinRatio",
    kind: "number",
    group: "when",
    label: "轻推的最低水位",
    hint:
      "水位低于本比例时插件不作任何提示，避免打扰。" +
      "本项为「可以建议」的下限，而非「应当压缩」的阈值。",
    min: 0.1,
    max: 0.9,
    step: 0.01,
  },


  {
    key: "blockInjection",
    kind: "boolean",
    group: "inject",
    scopeNote: "project-first",
    emphasis: true,
    label: "区块级注入（必注正文 + 目录）",
    hint: "没读过的区块只给标题与位置；压缩后一定补回正文。",
  },
  {
    key: "fileAnchor",
    kind: "boolean",
    group: "inject",
    scopeNote: "project-first",
    emphasis: true,
    label: "文件锚定（记忆面材料地图与阅读顺序）",
    hint: "每回合推一段小索引：先读哪份、还有哪些没读。",
  },











  {
    key: "epilogueHook",
    kind: "boolean",
    group: "inject",
    label: "尾置自检钩子（只在命中的那一回合出现）",
    hint:
      "命中四类信号时（用户纠正 / 谈阈值口径 / 问历史决策 / 刚压缩完）在注入末尾追加一小段，" +
      "提醒「先核对台账原文再下结论，查不到就说没查到」。一回合最多一次；本回合一查过记忆面即静默。" +
      "关掉 = 完全无痕的旧行为。",
  },
  {
    key: "weightMustInject",
    kind: "number",
    group: "inject",
    unit: "分",
    label: "必注分阈值",
    hint:
      "区块权重达到本分值即连正文注入，其余仅进入目录。取值为 0 到 100 之间的绝对分数，不是百分比。" +
      "调低即注入更多正文，更安全但占用更多上下文；调高即更省但可能遗漏。",
    min: 0,
    max: 100,
    step: 1,
  },
  {
    key: "weightPrincipleScore",
    kind: "number",
    group: "inject",
    unit: "分",
    label: "原则与底线的保底分",
    hint:
      "标题为原则、底线、铁律、硬规矩、总纲的区块，分数不低于本值。" +
      "此类内容结构性上不会过期，因此始终应当可见。",
    min: 50,
    max: 100,
    step: 1,
  },
  {
    key: "weightDoneCap",
    kind: "number",
    group: "inject",
    unit: "分",
    label: "已完成条目的封顶分",
    hint:
      "标题声明已完成、已处理、已过期的区块，分数不超过本值，此处为封顶而非扣分。" +
      "其正文位于决策记录中，可随时读取，不应常驻上下文。",
    min: 0,
    max: 80,
    step: 1,
  },
  {
    key: "shadowedIndexMax",
    kind: "number",
    group: "inject",
    unit: "段",
    label: "被压缩段索引的条目上限",
    hint:
      "压缩后推送给模型的「原文取用位置」清单最多列出多少段。该清单体积小且每步存在，不宜设得过大。",
    min: 1,
    max: 200,
    step: 1,
  },
  {
    key: "maxReadChars",
    kind: "number",
    group: "inject",
    unit: "字符",
    label: "单次注入台账的字符上限",
    hint: "台账超过这个长度就截断注入。",
    min: 5000,
    max: 500000,
    step: 5000,
  },


  {
    key: "maxActiveLines",
    kind: "number",
    group: "ledger",
    scopeNote: "project-first",
    unit: "行",
    label: "活跃台账行数上限",








    hint: "台账超过这个行数就截断注入，并要求先归档。",
    min: 50,
    max: 2000,
    step: 10,
  },
  {
    key: "changeRegisterMax",
    kind: "number",
    group: "ledger",
    scopeNote: "project-first",
    unit: "条",
    label: "变更登记保留条数",
    hint: "台账末尾的「变更登记」表保留最近若干行，超出即截断。其行数计入上述行数上限。",
    min: 3,
    max: 100,
    step: 1,
  },
  {
    key: "maxArchiveList",
    kind: "number",
    group: "ledger",
    unit: "条",
    label: "归档列表条目上限",
    hint: "列出归档目录时最多显示多少条，避免归档积累后列表过长。",
    min: 10,
    max: 2000,
    step: 10,
  },
  {
    key: "turnEndOffer",
    kind: "boolean",
    group: "ledger",
    label: "回合末弹出四选一卡片",
    hint: "每回合结束问一次：记台账 / 压缩 / 写交接单。",
  },
  {
    key: "logLevels",
    kind: "levels",
    group: "ledger",
    scopeNote: "project-first",
    label: "活动日志各档",
    hint: "按周分桶写入，永不注入上下文，仅在回溯时读取。",
  },
  {
    key: "logDefaultLimit",
    kind: "number",
    group: "ledger",
    unit: "条",
    label: "日志查询默认条数",
    hint: "使用 ledger_log 回溯时，未指定条数则返回本数量。调大即一次查看更多。",
    min: 10,
    max: 2000,
    step: 10,
  },
  {
    key: "logBriefChars",
    kind: "number",
    group: "ledger",
    unit: "字符",
    label: "日志摘要单行截断长度",
    hint: "文件流水类日志每行仅保留开头若干字符。调大即更详细。",
    min: 20,
    max: 500,
    step: 10,
  },
  {
    key: "userMsgMaxChars",
    kind: "number",
    group: "ledger",
    unit: "字符",
    label: "L4 单条用户原话上限",
    hint: "活动日志保存用户原话时，单条最多保留多少字符，超出截断。",
    min: 1000,
    max: 200000,
    step: 1000,
  },


  {
    key: "capsuleUserMsgMax",
    kind: "number",
    group: "capsule",
    unit: "条",
    label: "胶囊：用户原话条数",
    hint: "压缩前抓取的逐字胶囊中，最多收录最近多少条用户原话。",
    min: 1,
    max: 200,
    step: 1,
  },
  {
    key: "capsuleUserMsgChars",
    kind: "number",
    group: "capsule",
    unit: "字符",
    label: "胶囊：单条原话截断长度",
    hint: "胶囊中每条用户原话最多保留多少字符。",
    min: 100,
    max: 10000,
    step: 100,
  },
  {
    key: "capsuleErrorMax",
    kind: "number",
    group: "capsule",
    unit: "条",
    label: "胶囊：报错条数",
    hint: "压缩前抓取的逐字胶囊中，最多收录多少条报错原文。报错字符串差一个字符即无法检索，保留原文有实际用途。",
    min: 1,
    max: 200,
    step: 1,
  },
  {
    key: "capsuleErrorChars",
    kind: "number",
    group: "capsule",
    unit: "字符",
    label: "胶囊：单条报错截断长度",
    hint: "胶囊中每条报错最多保留多少字符。",
    min: 50,
    max: 5000,
    step: 50,
  },
  {
    key: "capsuleArtifactMax",
    kind: "number",
    group: "capsule",
    unit: "个",
    label: "胶囊：器物条数",
    hint: "压缩前抓取的逐字胶囊中，最多收录多少个「本次触及的文件」。",
    min: 1,
    max: 500,
    step: 1,
  },
  {
    key: "capsuleStoreSessions",
    kind: "number",
    group: "capsule",
    unit: "场",
    label: "胶囊落盘保留的会话数",
    hint: "磁盘上的胶囊素材（capsules.json）最多保留最近多少场会话记录，超出丢弃最旧者。",
    min: 1,
    max: 500,
    step: 1,
  },
  {
    key: "blockHistoryMax",
    kind: "number",
    group: "capsule",
    unit: "块",
    label: "区块变更史条目上限",
    hint: "用于计算区块权重的变更史最多保留多少个区块，超出丢弃最旧者。",
    min: 10,
    max: 20000,
    step: 10,
  },
  {
    key: "pressureTiers",
    kind: "tiers",
    group: "when",
    label: "水位提醒档位（70% 为固定档）",
    hint:
      "默认 0.3 / 0.5 / 0.7，跨越每一档注入一次提醒，每档仅触发一次。" +
      "可设为两档、一档，或留空不设。" +
      "无论如何设置，70% 这一档始终存在且不可关闭：它是「在官方 80% 之前自行压缩一次」的唯一余量。" +
      "本项仅为提醒，不要求先落盘，也不拦截任何操作。",
  },
  {
    key: "turnEndPull",
    kind: "number",
    group: "when",
    unit: "次",
    label: "回合末义务检查的唤醒次数（0 = 不唤醒）",
    hint:
      "这是「提醒」之外的另一种机制：提醒只在回合开头给出，模型往往看过即略过。" +
      "本项在回合即将关闭的时刻（官方 agent/turn-stopping）实际检查一遍，" +
      "发现台账或分流未完成即 steer 一次将其唤醒，要求当场补齐。" +
      "填 0 即关闭，退回纯提醒；填 1 表示只抽起一次，为推荐值；更大表示同一回合最多抽起的次数。" +
      "每回合无论如何仅抽起本项次数，抽满仍未完成即放行并记入 owed.json，不会阻塞工作。",
    min: 0,
    max: 5,
    step: 1,
  },
  {
    key: "midTurnCompact",
    kind: "boolean",
    group: "when",
    emphasis: true,
    label: "长回合中途自动压缩（回合内，无需等待回合结束）",
    hint: "长回合中途就在回合内压，不用等回合结束。",
  },
  {
    key: "diagFile",
    kind: "boolean",
    group: "when",
    label: "把「回合内压缩」的判定过程写进项目里的一个日志文件（排查用）",
    hint:
      "开启后，每次回合内压缩的判定都会往项目根的 .dsh-ledger-midturn.log 追加一行，" +
      "记录当前判定（压 / 等 / 抽起）、相位、水位、义务是否补齐。" +
      "它是排查工具：插件内部的诊断信息原本走系统日志，但那条通道在部分环境下读不到，" +
      "所以提供这个落盘选项。默认关闭——不开的话，你的项目里不会凭空多出任何文件。" +
      "该文件只追加、不轮转、不会被本插件删除；不需要时直接删掉这个文件并关掉本项即可。",
  },
];








export const SETTING_GROUPS = [
  { key: "priority", label: "配置优先级", hint: "面板与项目清单取值冲突时的裁决规则。" },
  { key: "how", label: "压缩规则", hint: "压缩前后的分工与关键尺寸。" },
  { key: "when", label: "压缩时机", hint: "按何种节奏触发，以及何时给出提示。" },
  { key: "inject", label: "上下文注入", hint: "台账以何种形态进入上下文。" },
  { key: "ledger", label: "台账与日志", hint: "台账自身的尺寸与记录规则。" },
  { key: "capsule", label: "胶囊细节（高级）", hint: "压缩前抓取的逐字素材：采集范围与保留期限。" },
];



export const SETTING_KEYS = new Set(SETTING_SPECS.map((s) => s.key));















export function settingSpecMax(key, fallback) {
  const hi = specOf(key)?.max;
  return Number.isFinite(hi) && hi > 0 ? hi : fallback;
}












const Config = {
  "~standard": {
    version: 1,
    vendor: "dsh-ledger-memory",
    validate(input) {
      const r = normalizeSettings(input);
      if (r.ok !== true) {
        return { issues: [{ message: r.reason }] };
      }
      return { value: r.value };
    },
  },
};
export { Config };













const __test = {
  renderShadowedIndex, readSessionRange, recordShadowedIndex, renderCapsule,


  readSessionIndex, readSessionPicked,


  anchorOf, setAnchor,


  hydrateCapsuleMemory,








  setDeltaForce: (key, source) => {
    if (latestStateForTest === undefined) return false;
    latestStateForTest.deltaForce.set(String(key), { at: Date.now(), source: String(source) });
    return true;
  },





  fingerprintOf,



  splitBlocks,
  diffBlocks,
  fnv1a,


  mechanicalWeight,
  weightFromAnswers,
  renderToc,





  fuseWeight,
  ranksOf,
  starValueOf,
  weightBlocks,





  recordBlockHistory,
  blockHistoryFor,






  blockWeightsForTest: (sid) => {
    if (latestStateForTest === undefined) return undefined;
    const rec = latestStateForTest.blockWeights?.get(String(sid));
    if (rec === undefined) return undefined;
    return {
      at: rec.at,
      root: rec.root,
      byHash: [...(rec.byHash ?? new Map()).entries()].map(([h, v]) => [h, { ...v }]),
    };
  },









  capsuleStoreStats: () => ({ ...capsuleSkipStats }),


  writeCapabilityManifest: () => writeCapabilityManifest(),


  renderUnenabledCapabilities: (info) => renderUnenabledCapabilities(info),


  fileSpecs: () => fileSpecs(),
  skeletonOf: (key) => skeletonOf(key),
  renderProtocolBlock: (info) => renderProtocolBlock(info),


  parseGoalCards: (text) => parseGoalCards(text),


  renderGoalCard: (card, now) => renderGoalCard(card, now),
  goalWeightBasis: (card, scope) => goalWeightBasis(card, scope),


  goalStampMs: (text) => goalStampMs(text),
  goalTimeScope: (cards, nowMs) => goalTimeScope(cards, nowMs),
  goalAgeOf: (card, nowMs) => goalAgeOf(card, nowMs),
  renderGoalTree: (tree) => renderGoalTree(tree),


  isSafeCardKey: (key) => isSafeCardKey(key),
  splitIntoCardParts: (raw, kind) => splitIntoCardParts(raw, kind),
  splitFileIntoCards: (root, info, kind, opts) => splitFileIntoCards(root, info, kind, opts),
  listCards: (root, dirRel) => listCards(root, dirRel),
  readCard: (root, dirRel, key) => readCard(root, dirRel, key),
  renderCardToc: (root, dirRel, limit) => renderCardToc(root, dirRel, limit),


  renderCardIndex: (root, dirRel, opts) => renderCardIndex(root, dirRel, opts),
  writeCardIndex: (root, dirRel, label, extra) => writeCardIndex(root, dirRel, label, extra),



  readKindRaw: (root, info, kind) => readKindRaw(root, info, kind),
  kindLocationOf: (info, kind) => kindLocationOf(info, kind),
  cardModeOf: (info, kind) => cardModeOf(info, kind),
  inspect: (root) => inspect(root),






  levelOn: (info, level) => levelOn(info, level),
  precedenceValue: (info, key) => precedenceValue(info, key),
  precedenceFromManifest: (info, key) => precedenceFromManifest(info, key),


  setActiveSettings: (next) => setActiveSettings(next),
  settingsOf: (cfg) => settingsOf(cfg),
  currentSettings: () => ({ ...currentSettings() }),


  settingsValuesOf: (info) => settingsValuesOf(info),
  settingsChangesOf: (info) => settingsChangesOf(info),
  commitSettingsBaseline: (info) => commitSettingsBaseline(info),

  bumpSettingsBroadcast: () => bumpSettingsBroadcast(),
  settingsBroadcastSeqOf: () => settingsBroadcastSeqOf(),
  settingsBaselineKeyOf: (info) => settingsBaselineKeyOf(info),
  settingLabelOf: (key) => settingLabelOf(key),
  settingValueTextOf: (key, raw) => settingValueTextOf(key, raw),
  renderSettingsChangeLine: (changes) => renderSettingsChangeLine(changes),

  renderSettingsSnapshot: (info) => renderSettingsSnapshot(info),
  settingsSnapshotLines: (info) => settingsSnapshotLines(info),


  renderInjectionBody: (info, pending, opts) => renderInjectionBody(info, pending, opts),
  renderCompactInjection: (info, shadowedIndex) => renderCompactInjection(info, shadowedIndex),

  blockInjectionEnabled: (info) => blockInjectionEnabled(info),

  capsuleStoreOf: (sid) => {
    try {
      const rec = readCapsuleStore().bySession[String(sid)];
      if (rec === undefined) return undefined;
      return {
        userMessages: (rec.userMessages ?? []).map((x) => ({ ...x })),
        errors: (rec.errors ?? []).map((x) => ({ ...x })),
        artifacts: { ...(rec.artifacts ?? {}) },
      };
    } catch {
      return undefined;
    }
  },

  mergeCapsuleMatter,





  createCapsuleMemoryForTest: () => createCapsuleMemory(),

  persistCapsuleMemoryForTest: persistCapsuleMemory,
  shadowedIndexOf,






  encodeSessionDirName,
  officialSessionPath,
  officialSessionDisplay,
  dshHomeForTest: dshHome,







  selectLastTurnRangeForTest: selectLastTurnRange,

  hfSourceShort,

  capsuleDirRel,

  capsulePathFor,






  capsuleStoreHardMaxForTest: () => ({
    userMax: CAPSULE_STORE_USER_HARD_MAX,
    errorMax: CAPSULE_STORE_ERROR_HARD_MAX,
  }),

  compactionEndSucceeded,







  compactionEndFailed,












  compactVsInject,

  compactionFailureAdvice,

  autoFullPct,

  shadowedStoreForTest: (sid) => {
    try {
      const list = readShadowedStore().bySession[String(sid)];
      return Array.isArray(list) ? list.map((x) => ({ ...x })) : undefined;
    } catch {
      return undefined;
    }
  },
  doneCap: () => WEIGHT_DONE_CAP,
  principleScore: () => WEIGHT_PRINCIPLE_SCORE,
  rrfK: () => RRF_K,


  mustInjectThreshold: () => numOf("weightMustInject", WEIGHT_MUST_INJECT),



  settingDefaultsForTest: () => ({ ...settingDefaults() }),



  settingSpecsForTest: () => SETTING_SPECS.map((s) => ({
    ...s,
    ...(typeof s.options === "function" ? { options: s.options() } : {}),
  })),
  settingGroupsForTest: () => SETTING_GROUPS.map((g) => ({ ...g })),
  normalizeSettingsForTest: (raw) => normalizeSettings(raw),





  panelUnitsOfForTest: (raw) => panelUnitsOf(raw),
  numOfForTest: (key, fb) => numOf(key, fb),






  estimateCompressibleForTest: (ctx, agent, pressure, since, settings) =>
    estimateCompressibleTokens(ctx, agent, pressure, since, settings ?? currentSettings()),
  minCompressPointsForTest: () => numOf("minCompressPoints", MIN_COMPRESS_POINTS),




  compGateForTest: (compressible, minPoints, window, forced) =>
    compGateDecision(compressible, minPoints, window, forced),
};
export { __test };










export let activeSettings = null;



export function setActiveSettings(next) {
  activeSettings = next;
}



export const sessionProjectLock = new Map();


































export const LOCK_STORE_DIRNAME = "plugin-data";

export const LOCK_STORE_PKG = "dsh-ledger-memory";

export const LOCK_STORE_FILE = "locks.json";






















export const LOCK_STORE_VERSION = 1;







export const ANCHOR_STORE_FILE = "anchors.json";






















export const OWED_STORE_FILE = "owed.json";











export const OWED_STORE_MAX = 200;



export const CAPABILITY_STORE_FILE = "capabilities.json";





















export const BLOCK_HISTORY_FILE = "blocks.json";



export const BLOCK_HISTORY_MAX = 2000;



export const BLOCK_HISTORY_TTL_MS = 90 * 86400e3;



export const SHADOWED_INDEX_FILE = "shadowed.json";

















export const SHADOWED_STORE_SESSIONS = 500;



export const MANIFEST_REL = MANIFEST_REL_LEGACY;



export const INJECT_KIND = "project-ledger-notes";









































export const MODE_STEADY = "steady";

export const MODE_SURGICAL = "surgical";

export const MODES = [MODE_STEADY, MODE_SURGICAL];

















export const PRECEDENCE_PANEL = "panel";


export const PRECEDENCE_PROJECT = "project";

export const PRECEDENCES = [PRECEDENCE_PANEL, PRECEDENCE_PROJECT];


export const PRECEDENCE_KEYS = [
  "mode",
  "blockInjection",


  "fileAnchor",
  "maxActiveLines",
  "changeRegisterMax",
  "logLevels",
];



export const TRIAGE_KEEP = "keep";

export const TRIAGE_STASH = "stash";

export const TRIAGE_DROP = "drop";



export const STASH_DIR = "_stash";




export const DEFAULT_MAX_ACTIVE_LINES = 300;






















export const MAX_READ_CHARS = 60000;



export const MAX_ARCHIVE_LIST = 200;


















export const PRESERVE_HEADING = "## 其他会话的进展（自动保留，未合并）";






















export const CHANGE_REGISTER_HEADING = "## 变更登记（插件自动维护）";



export const CHANGE_REGISTER_MAX = 12;



export const CHANGE_REGISTER_LINE_RE = /^- \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} \((?:write|append|replace|archive)[^)]*\)/;























export const BLOCK_HEADING_RE = /^(#{1,6})\s+(.*)$/;














export const WEIGHT_PRINCIPLE_SCORE = 95;





export const WEIGHT_DONE_CAP = 20;



































export const RRF_K = 60;
















export const WEIGHT_MUST_INJECT = 50;













export const TRIAGE_ALWAYS = true;



export const CANDIDATE_RE =
  /^(ledger|ledger\.[a-z-]+|台账|任务台账|项目台账|项目状态|project[_-]?ledger|project[_-]?status|status|progress|进度)\.(md|markdown|txt)$/i;


































export const DEFAULT_IGNORE_LINES = [
  "# ── dsh-ledger-memory：记忆文件默认不进版本库（含用户原话 / 本机路径 / 私有项目名）──",
  "# ★ 要公开这些内容，请**显式删掉**下面这几行 —— 默认挡是因为泄露不可撤销。",

  "LEDGER.md",
  "DECISIONS.md",
  "JOURNAL.md",
  "GOALS.md",
  "LESSONS.md",
  "PRINCIPLES.md",
  ".dsh-ledger.json",










  "/decisions/",
  "/lessons/",
  "/goals/",

  "/_ledger-archive/",
  "/_ledger-log/",
  "/_stash/",
  "/_handoff/",


  "/_backup/",
  "/extensions/",


  "decisions",
  "lessons",
  "goals",
  "extensions",
];











export const CHECKPOINT_TOOL = "ledger_checkpoint";



















export const PRESSURE_TIERS = [0.3, 0.5, 0.7];









export const PRESSURE_STOP_RATIO = 0.7;














export const FORCED_PRESSURE_TIER = PRESSURE_STOP_RATIO;











export function effectivePressureTiers(userTiers) {
  const base = Array.isArray(userTiers) ? userTiers.filter((t) => Number.isFinite(t)) : [];
  return [...new Set([...base, FORCED_PRESSURE_TIER])].sort((a, b) => a - b);
}










































































export const DEFAULT_DELTA_TRIGGER_POINTS = 20;





















export const NUDGE_MIN_RATIO = 0.45;





























export const DELTA_TRIGGER_CAP_MARGIN_POINTS = 5;
















export const DELTA_TRIGGER_MIN_GROWTH_POINTS = 2;









export const KERNEL_HARD_COMPACT_RATIO = 0.8;



























export const DEFAULT_DELTA_REMOVE_POINTS = 30;
















export const MIN_COMPRESS_POINTS = 1;













export const HIGH_FIDELITY_COMPACT_RATIO = 0.7;



































export const CAPSULE_USER_MSG_MAX = 40;


export const CAPSULE_USER_MSG_CHARS = 1200;


export const CAPSULE_ERROR_MAX = 20;

export const CAPSULE_ERROR_CHARS = 300;


export const CAPSULE_ARTIFACT_MAX = 60;


export const CAPSULE_MAX_CHARS = 16000;








export const SHADOWED_INDEX_MAX = 60;



export const RECALL_MAX_CHARS = 24000;

















export const MIDTURN_DIAG_FILE = ".dsh-ledger-midturn.log";









export const USER_MSG_ARCHIVE_FILE = "用户原话-完整存档.md";

























export const CAPSULE_STORE_FILE = "capsules.json";














export const capsuleSkipStats = { writes: 0, skipped: 0, mergedOld: 0 };



export const CAPSULE_STORE_SESSIONS = 60;

























export const CAPSULE_STORE_USER_HARD_MAX = settingSpecMax("capsuleUserMsgMax", CAPSULE_USER_MSG_MAX);


export const CAPSULE_STORE_ERROR_HARD_MAX = settingSpecMax("capsuleErrorMax", CAPSULE_ERROR_MAX);










export const CONTAINER_MARKERS = ["AGENTS.md", "CLAUDE.md", ".cursorrules", ".windsurfrules"];



export const CONTAINER_SCAN_DEPTH = 2;

export const CONTAINER_SCAN_FANOUT = 300;










export const CONTAINER_MIN_SUBDIRS = 2;



export const NOT_A_SUBPROJECT_RE = /^(node_modules|\.git|\.svn|\.hg|dist|build|out|target|vendor)$/i;



export const CONTAINER_CACHE_TTL_MS = 60_000;

export const containerCache = new Map();





























export const DEFAULT_LOG_DIR = "_ledger-log";
















export const DEFAULT_LOG_LEVELS = { L0: true, L1: true, L2: true, L3: false, L4: true };










export const USER_MSG_MAX_CHARS = 20000;



export const USER_MSG_SOURCE_KIND = "user";









export const DEFAULT_READ_LEVELS = ["L0", "L1", "L2", "L3"];



export const LOG_BRIEF_CHARS = 50;



export const LOG_DEFAULT_LIMIT = 200;

export const LOG_MAX_LIMIT = 2000;



export const LOG_LEVEL_FILES = {
  L0: "L0-milestones.md",
  L1: "L1-turns.md",
  L2: "L2-files.md",
  L3: "L3-tools.md",
  L4: "L4-user-messages.md",
};























export const LOG_SHARD_MAX_BYTES = 128 * 1024;



export const LOG_SHARD_MAX_COUNT = 99;










export function shardName(base, n) {
  if (!Number.isInteger(n) || n <= 1) return base;
  const m = /^(.*?)(\.md)$/.exec(base);
  if (m === null) return `${base}-${String(n).padStart(3, "0")}`;
  return `${m[1]}-${String(n).padStart(3, "0")}${m[2]}`;
}












export function logicalLogName(name) {
  const s = typeof name === "string" ? name : "";
  const m = /^(.*?)-\d{3}(\.md)$/.exec(s);
  return m === null ? s : `${m[1]}${m[2]}`;
}




















export const CAPSULE_DIR_NAME = "capsules";



export const LOG_FLUSH_DEBOUNCE_MS = 1200;











export const L3_EXCLUDE = new Set([
  "read",
  "edit",
  "write",
  "ledger_status",
  "ledger_read",
  "ledger_write",
  "ledger_log",
  "ledger_log_write",
  "ledger_checkpoint",
]);










export const L2_TOUCHED_SPEC = {
  write: ["file_path"],
  edit: ["file_path"],
  decompress: ["toFile"],
  import_image: ["output"],
  create_sprite: ["filename"],
  save_sprite_as: ["new_filename"],
  export_png: ["output"],
  export_spritesheet: ["output"],
};



export const L2_READ_SPEC = { read: ["file_path"] };



export const LOG_LEVEL_NAMES = ["L0", "L1", "L2", "L3", "L4"];












export const AUDIT_KIND_WRITE = "ledger-write";

export const AUDIT_KIND_ARCHIVE = "ledger-archive";









export const AUDIT_KIND_PRINCIPLE = "ledger-principles";


export const AUDIT_KIND_GOALS = "ledger-goals";








export const AUDIT_KIND_JOURNAL = "ledger-journal";
export const AUDIT_KIND_LESSONS = "ledger-lessons";

export const AUDIT_KINDS = [
  AUDIT_KIND_WRITE,
  AUDIT_KIND_ARCHIVE,
  AUDIT_KIND_PRINCIPLE,
  AUDIT_KIND_GOALS,
  AUDIT_KIND_JOURNAL,
  AUDIT_KIND_LESSONS,
];



export const L0_KINDS = {
  "deliverables/presented": (d) =>
    `交付 ${Array.isArray(d?.files) ? d.files.length : 0} 个文件`,


  "compaction/end": (d, extra) => {
    const src = extra?.hfSource;











    const label = src === undefined ? "" : hfSourceShort(src);
    if (compactionEndFailed(d)) {
      const err = String(d?.error ?? "").replace(/\s+/g, " ").slice(0, 160);
      return `压缩失败${label === "" ? "" : `（${label}）`}：${err === "" ? "（无错误详情）" : err}`;
    }


    return label === "" ? "上下文已压缩" : `上下文已压缩（${label}）`;
  },
  "workspace/changes": () => "工作区有变更",


  "turn/end": (d) => {
    const kind = d?.reason?.kind;
    return `回合结束${typeof kind === "string" && kind !== "" ? `（${kind}）` : ""}`;
  },










  "command/done": (d, extra) => {
    const id = typeof d?.commandId === "string" ? d.commandId : "";
    const nm = id === "" ? undefined : extra?.commandNames?.get(id);
    const label = typeof nm === "string" && nm !== "" ? `/${nm}` : "（未知名）";
    const kind = typeof d?.kind === "string" ? d.kind : "完成";
    return `命令 ${label} → ${kind}`;
  },
  "session/end-seed": () => "会话建立",
};



































export const DEFAULT_NOTES_DIR = "问题记录";





export const NOTE_DIR_CANDIDATES = [


  "对话总结",
  "问题记录",
  "_问题记录",
  "_notes",
];



export const NOTE_KINDS = ["问题", "调研", "故障", "决定", "其他"];














export const DEFAULT_HANDOFF_DIR = "_handoff";













export const DEFAULT_PRINCIPLES_NAME = "PRINCIPLES.md";











export const PRINCIPLE_AUTH_TTL_MS = 10 * 60 * 1000;











export const PRINCIPLE_APPROVE_TIMEOUT_MS = 5 * 60 * 1000;






























export const PRINCIPLE_GRANT_TOOL = "ledger_principles_access";



export const HANDOFF_DIR_CANDIDATES = ["_handoff", "handoff", "交接单", "交接", "docs/交接单"];


























export const GOAL_STATUSES = ["root", "active", "paused", "done", "dropped"];

export const GOAL_STATUS_LABEL = {
  root: "根本目标",
  active: "进行中",
  paused: "搁置",
  done: "已完成",
  dropped: "已放弃",
};



export const DEFAULT_GOALS_NAME = "GOALS.md";


























export const DEFAULT_LESSONS_NAME = "LESSONS.md";





























export const LESSON_TYPES = ["经验", "教训"];



export const LESSON_KINDS = ["尺子错", "夹具错", "守卫错", "假设错", "记录错", "其他"];

export const LESSON_KIND_LABEL = {
  尺子错: "尺子错（度量/判据本身不对）",
  夹具错: "夹具错（测试前提或数据不对）",
  守卫错: "守卫错（闸门放错地方 / 太弱 / 是假的）",
  假设错: "假设错（没验证就当成事实）",
  记录错: "记录错（写下了但写的是错的）",
  其他: "其他",
};








export const EXPERIENCE_KINDS = ["机制", "入口", "约定", "速查", "其他"];

export const EXPERIENCE_KIND_LABEL = {
  机制: "机制（它是怎么工作的：注册点 / 调用链 / 数据流）",
  入口: "入口（要改某处 ⇒ 该动哪个文件、哪个函数）",
  约定: "约定（本项目定下的口径与规矩，不是错，是「就这么办」）",
  速查: "速查（常用路径 / 命令 / 判据写法 —— 免得每次重找）",
  其他: "其他",
};



export const DEFAULT_JOURNAL_NAME = "JOURNAL.md";
















export const GOAL_RENDER_MAX = 40;

export const NOTE_BAD_CHARS_RE = /[\\/:*?"<>|\u0000-\u001f]/g;








export const CONFORMANCE = {
  OK: "ok",
  UPGRADEABLE: "upgradeable",
  NONCONFORMING: "nonconforming",
  NONE: "none",
};































export const PROTOCOL_VERSION = 3;








export const PROTOCOL_REQUIREMENTS = [
  {
    since: 2,


    keys: ["decisionsDir", "lessonsDir", "goalsDir"],
    label: "记忆卡片化（决策 / 教训 / 目标树各成一卡一文件）",
    why:
      "没有这三个键 ⇒ 那三类记忆会一直堆在单个文件里越长越长，" +
      "每次写入都要整份重读、整份重写，而且压缩时只能整段折掉（D202/D204）。",










    mechanical: false,
  },
  {
    since: 2,

    keys: ["logDir"],
    label: "活动日志按大小分片",
    why:
      "没有 `logDir` ⇒ 活动日志是**一个不断累积、永不分割**的文件；" +
      "查到后来单次读取就会超预算，而且越晚拆越贵（D255 实测过拆片前后的体量）。",


    mechanical: true,
  },
  {
    since: 3,







    keys: ["memoryRoot"],



















    optional: true,
    label: "第三代记忆目录（记忆集中到 `<项目名>-ledger-memory/`，不再散落项目根）",
    why:
      "没有 `memoryRoot` ⇒ 记忆仍住在项目根，与源码混在一起：" +
      "一次 `git add .` 就可能把用户原话 / 长期上下文 / 内部决策一起带进仓库（任务书 §3 最高优先级）；" +
      "而集中之后，`.gitignore` 一条规则就能挡住整个目录。",


    mechanical: false,
  },
];











export function protocolGapOf(manifest) {
  const m = manifest !== null && typeof manifest === "object" ? manifest : {};
  const raw = m.protocolVersion;

  const projectVersion = Number.isFinite(raw) && raw >= 1 ? Math.floor(raw) : 1;
















  const missing = PROTOCOL_REQUIREMENTS.map((r) => {

    const lack = r.keys.filter((k) => typeof m[k] !== "string" || m[k] === "");
    return {
      since: r.since,
      keys: lack,
      label: r.label,
      why: r.why,

      mechanical: r.mechanical === true,



      optional: r.optional === true,
      complete: lack.length === 0,
    };
  })

    .filter((r) => r.complete !== true)
    .map(({ complete: _c, ...rest }) => rest);
























  const effectiveVersion = satisfiedProtocolVersion(m);
  return {
    projectVersion,


    effectiveVersion,
    currentVersion: PROTOCOL_VERSION,







    outdated:
      missing.some((r) => r.optional !== true) ||
      satisfiedProtocolVersion(


        Object.fromEntries(
          Object.entries(m).filter(
            ([k]) =>
              !PROTOCOL_REQUIREMENTS.some((r) => r.optional === true && r.keys.includes(k))
          )
        )
      ) <
        (() => {

          const gens = PROTOCOL_REQUIREMENTS.filter((r) => r.optional !== true).map((r) => r.since);
          return gens.length === 0 ? 1 : Math.max(...gens);
        })(),
    missing,
  };
}















export function satisfiedProtocolVersion(manifest) {
  const m = manifest !== null && typeof manifest === "object" ? manifest : {};













  const byGen = new Map();
  for (const r of PROTOCOL_REQUIREMENTS) {
    if (!byGen.has(r.since)) byGen.set(r.since, []);
    byGen.get(r.since).push(r);
  }
  const gens = [...byGen.keys()].sort((a, b) => a - b);
  let v = 1;
  for (const gen of gens) {

    const allOk = byGen.get(gen).every((r) =>
      r.keys.every((k) => typeof m[k] === "string" && m[k] !== "")
    );
    if (!allOk) break;
    v = Math.max(v, gen);
  }
  return v;
}










export const SETTINGS_PREFIX = `/${name}-settings`;



export const LOG_ENTRY_RE = /^-\s+(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})\s+(?:\(([^)]*)\)\s*)?(.*)$/;



export const settingsBaselines = new Map();































export let settingsBroadcastSeq = 0;



export function bumpSettingsBroadcast() {
  settingsBroadcastSeq += 1;
  return settingsBroadcastSeq;
}



export const SETTINGS_SNAPSHOT_MARK = "**⚙️ 当前设置**";



export const blockInjectFallback = new Map();












export const blockSnapshots = new Map();















export const ROOT_PARAM = {
  type: "string",
  description:
    "Optional project root, for when this session's working directory is a CONTAINER workspace " +
    "and the project you mean is a subdirectory of it. Relative paths resolve against the session " +
    "cwd; the path must be an existing directory. This selects WHICH directory, and does not " +
    "bypass the container guard.",
};








export const OK_SCHEMA = {
  type: "object",
  properties: {
    ok: { type: "boolean" },
    reason: { type: "string" },
  },
  required: ["ok"],
  additionalProperties: true,
};

export const FLUSH_BLOCK_GIVEUP = 3;









export const FLUSH_GATE_BYPASS_RATIO = 0.75;




























export const TRIAGE_OWED_MAX_AGE_MS = 20 * 60 * 1000;























export const FULL_COMPACT_URGENT_RATIO = 0.78;
















export const DELTA_YIELD_MAX_AGE_MS = 15 * 60 * 1000;


















export const MANUAL_COMPACT_SOURCES = new Set(["command"]);








export const CHECKPOINT_OPTIONS = [
  { label: "不记录台账", description: "本轮不写台账，继续下一步。" },
  { label: "只记录台账", description: "把本轮进展写进活跃台账。" },
  { label: "记录台账 + 执行压缩", description: "先写台账，随后自动压缩上下文。" },
  { label: "记录台账 + 写交接单", description: "写台账，并额外产出一份交接文档。" },
];



export const FIRST_TURN_OPTIONS = [
  {
    label: "建项目（初始化台账）",
    description: "给这个目录建 Git + 一套台账；适合会长期做、以后要接上的活。",
  },
  {
    label: "不建，只写问题记录",
    description: "一次性的事（排查/调研）。用 ledger_note 记一份有终点的记录。",
  },
  { label: "暂时不用记", description: "这次什么都不留，直接继续。" },
  {







    label: "锁定到某个子项目",
    description:
      "这个目录是总工作区（装着多个项目）时用：指定一个子文件夹，本场对话的工具都落在那里。" +
      "★ 锁定会**记住**（重启、关掉再开都还在），每场对话各记各的；要取消说一声即可。",
  },
];








export const CONFORM_OPTIONS = [
  {
    label: "修复台账（只补缺的）",
    description: "补清单字段、补缺失的空文件/空目录。不覆盖、不删除任何已有内容。",
  },
  {
    label: "先给我看要改什么",
    description: "只做检测与预览，先报清单，不动任何文件。",
  },
  { label: "不用改", description: "保持现状，本次不再提这件事。" },
];



export const AUTO_OFFER_STALE_MS = 30 * 60 * 1000;











export const TURN_END_PREFIX = "[项目台账·回合末选择] ";












export const TURN_END_PULL_PREFIX = "[项目台账·回合末实检] ";



export const TRIAGE_KEEP_MAX = 12;











export const TRIAGE_KEEP_TOTAL_MAX = 40;

export const LOG_L1_FIELD_CHARS = 240;

export const LOG_L1_LINE_CHARS = 1200;



















export const LEDGER_SUBCOMMANDS = [
  { sub: "status", label: "看状态（只读）", description: "有没有台账、用的哪个文件、几行、Git、日志开关。" },
  { sub: "show", label: "显示活跃台账", description: "把当前活跃台账全文打出来。" },
  { sub: "init", label: "初始化台账", description: "由 AI 为这个项目设计一套结构，并 git init。" },
  { sub: "update", label: "把进展写回台账", description: "让 AI 把本次会话的进展写进活跃台账。" },
  { sub: "archive", label: "归档旧条目", description: "让 AI 把最旧的已完成条目移进归档目录。" },
  {
    sub: "compact",
    label: "手动全量压缩（高保真）",
    description:
      "立刻做一次**全量**压缩：保留指向所需东西的指针（你的原话/报错原文/改过哪些文件/去哪重读），压完注回来。",
  },
  {
    sub: "light",
    label: "压缩上一个回复（手动）",
    description:
      "把**上一个回复（最近那个已结束的回合）**折起来：水位小幅回落，新近细节完整保留。" +
      "★ 它是**手动**动作 —— 因为每次回复结束都会写台账与分流，所以「该折哪一段」已由你按键决定。" +
      "⚠️ 它是**最浅的一种折**（只折一个回合）—— 实测浅折最容易在下次压缩时被**再折一遍**（D185）。",
  },
  { sub: "log", label: "看活动日志状态", description: "五档粒度开没开、有多少文件。不注入上下文。" },
  {
    sub: "principles",
    label: "根本原则条例（**只有你能改**）",
    description:
      "改**根本原则条例**（`PRINCIPLES.md`）—— 模型**无权**改它，只能向你提议。" +
      "★ 用法：敲 `/ledger principles` 后**接着输入你要加/删的内容**（回车发出）；" +
      "不带内容则只**把当前原则全文打给你看**。★ 每一次改动都会记进活动日志的审计。" +
      "★ 子动作：`pending` 看待批准提议 · `approve [id或#序号]` 批准（不带则取最近一条）· " +
      "`deny [id或#序号]` 否决丢弃。",
  },
  {
    sub: "mode",
    label: "看压缩方式（现在只有一种）",
    description:
      "看本项目的压缩方式。★ **两种方式已合并**：现在统一是「分流后压缩」——" +
      "压缩前由 AI 分流（留上下文 / 落进项目 `_stash/` / 丢掉），留在上下文的那份压缩后逐字注回。" +
      "★ 这一项**只为兼容旧项目清单而保留**，选什么都没区别；不带参数则只报当前值。",
  },
  {
    sub: "lock",
    label: "把本场对话锁到某个项目目录",
    description:
      "对话建在**总工作区**（装着多个项目）时用：`/ledger lock 子项目路径` ⇒ " +
      "此后本会话所有工具都落在那个目录上，不必每次传 `root`。" +
      "★ 锁定**会记住**（重启/关掉再开都还在），**每场对话各记各的**；" +
      "记录放在 DSH 自己的 `plugin-data` 里，**不在你的工作区里**。" +
      "`/ledger lock` 看状态 · `/ledger lock off` 解锁。",
  },
  {
    sub: "handoff",
    label: "写交接单（给下一场会话）",
    description:
      "让 AI 用 `ledger_handoff` 写一份交接单，落到项目约定位置；**下一场会话开在这里时会被自动引导去读它**。",
  },
];














export const LEDGER_PICK_TIMEOUT_MS = 120_000;



export let latestStateForTest;



export function newState() {
  const st = {

    injected: new Map(),

    pending: new Map(),

    fingerprint: new Map(),







    compactAfterTurn: new Map(),

    reinject: new Map(),







    pressureNotified: new Map(),







    autoOfferPending: new Map(),







    skipAutoOffer: new Set(),






    projectAsked: new Set(),







    conformAsked: new Set(),















    ledgerTouched: new Map(),













    flushedAt: new Map(),














    flushBlocked: new Map(),







    lastCompactCycleAt: new Map(),








    hfCompactAfterTurn: new Map(),



















    turnCompact: new Map(),
















    compactFailures: new Map(),













    compactionOurs: new Map(),








    hfCompacted: new Map(),







    shadowedIndex: new Map(),







    capsuleSnapshot: new Map(),








    capsuleHydrated: new Set(),











    triageKeep: new Map(),





    principleProposals: new Map(),








    principleGrants: new Map(),















    blockWeights: new Map(),







    triageOwedAt: new Map(),

    triageAt: new Map(),

    triageBlocked: new Map(),






    compactCounts: new Map(),
















    hfSource: new Map(),









    deltaAnchor: new Map(),








    deltaForce: new Map(),










    deltaNudged: new Map(),






    deltaYieldSince: new Map(),





















    deltaYieldNotified: new Map(),













    deltaTooSmallNotified: new Map(),















    turnObligation: new Map(),





    turnObligationPending: new Map(),













    turnEndPullSpent: new Map(),












    epilogue: new Map(),
  };


  latestStateForTest = st;
  return st;
}

























export function fingerprintOf(info) {






















  const baseSettingsTag = hashTextOf(JSON.stringify(settingsValuesOf(info)));
  const auxParts = [];
  if (typeof info?.handoffLatestRel === "string" && info.handoffLatestRel !== "") {
    auxParts.push(`h:${info.handoffLatestRel}`);
  }
  if (typeof info?.principlesRel === "string" && info.principlesRel !== "") {
    auxParts.push(`p:${info.principlesRel}`);
  }
  if (typeof info?.projectRoot === "string" && info.projectRoot !== "") {
    try {
      const gread = readKindRaw(info.projectRoot, info, "goals");
      if (gread.mode !== "none" && typeof gread.raw === "string" && gread.raw.trim() !== "") {
        auxParts.push(`g:${hashTextOf(gread.raw)}`);
      }
    } catch {}
    try {
      const extBlk = extensionBlockOf(info);
      if (typeof extBlk === "string" && extBlk !== "") {
        auxParts.push(`x:${hashTextOf(extBlk)}`);
      }
    } catch {}
  }
  const settingsTag =
    auxParts.length === 0 ? `${baseSettingsTag}` : `${baseSettingsTag}-${hashTextOf(auxParts.join("|"))}`;






  const broadcastTag = `b${settingsBroadcastSeqOf()}`;
  if (!info.activeExists || info.activeAbs === undefined) return `absent|${settingsTag}|${broadcastTag}`;
  let text;
  try {
    text = fs.readFileSync(info.activeAbs, "utf8");
  } catch {


    unreadableSeq += 1;
    return `${info.activeRel}|unreadable|${unreadableSeq}|${settingsTag}|${broadcastTag}`;
  }
  const h = hashTextOf(text);
  return `${info.activeRel}|${info.activeLines}|${h.toString(16)}|${settingsTag}|${broadcastTag}`;
}







export let unreadableSeq = 0;
