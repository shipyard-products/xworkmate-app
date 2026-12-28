






















































































import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";


import { fileURLToPath } from "node:url";






import { CHECKPOINT_TOOL, INJECT_KIND, PRINCIPLE_GRANT_TOOL, SETTINGS_SNAPSHOT_MARK, blockSnapshots, effectivePressureTiers, fingerprintOf, name, newState, setActiveSettings, settingsBaselines } from "./defs.js";
import { compactVsInject, compactionEndSucceeded, currentSettings, hydrateCapsuleMemory, owedFor, persistCapsuleMemory, recordOwed, recordShadowedIndex, renderShadowedIndex, settingsOf, tagOfId, writeCapabilityManifest } from "./part1.js";
import { archiveEvictedUserMessage, createCapsuleMemory, createCapsulePersister, defineGoalsTool, defineLessonsTool, definePrinciplesAccessTool, defineProposePrincipleTool, deriveSettingsView, inspect, installSettingsRoutes, isFreshProject, lossless, projectRootOf, projectRootOfSession, renderCapsule, renderUserMessageBody } from "./part2.js";

import { installBoardRoutes, rememberSessionRoot, flushBoardRootsStore } from "./board-http.js";
import { blockSnapshotKeyOf, commitSettingsBaseline, compactLineReport, createLogCollector, defineCheckpointTool, defineCompactTool, defineStatusTool, hardMaintenanceGateOn, measurePressure, obligationGaps, offerConformChoice, offerProjectChoice, offerTurnEndChoice, pullTurnEndObligation, renderCompactInjection, renderInjection, renderPressureNotice, renderTouchedForAi, runMidTurnCompact, shouldHandleSession, silentBecauseDecided, takeTouched, NO_RESTATE_AFTER_OBLIGATION } from "./part3.js";



import { detectEpilogueTriggers, MEMORY_QUERY_TOOLS, renderEpilogueHook } from "./epilogue.js";
import { defineArchiveTool, defineConformTool, defineHandoffTool, defineIndexTool, defineInitTool, defineLockTool, defineMigrateTool, defineNoteTool, defineReadTool, defineSearchTool, defineWriteTool } from "./part4.js";
import { armReinject, captureCapsuleBeforeCompact, defineLogTool, defineLogWriteTool, defineRecallTool, defineTriageTool, handleLedgerCommand, ledgerCommandDescription, ledgerInputHint, peekHfSource, popHfSource, runHighFidelityCompact, runIncrementalCompact, runTurnCompact } from "./part5.js";
import { defineExtensionTool } from "./part8tool.js";

export { name, inject, Config, __test } from "./defs.js";



export function injectHttpRoutes(ctx, mount) {
  return ctx.inject(["webServer"], (scope) => {

    let authScope;
    scope.inject(["connection", "connection.authentication"], (current) => {
      authScope = current;
      return () => { if (authScope === current) authScope = undefined; };
    });
    return mount({
      webServer: scope.webServer,
      get(key) {
        if (key !== "connection") return scope.get(key);
        if (authScope) return authScope.get(key);
        const legacy = scope.get(key);
        return typeof legacy?.requestRejection === "function" ? legacy : undefined;
      },
    });
  });
}

export function apply(ctx, config) {
  const cfg = config !== null && typeof config === "object" ? config : {};
  const state = newState();
  const disposers = [];



  const settings = settingsOf(cfg);
  setActiveSettings(settings);



  const capsule = (() => {
    try {
      return createCapsuleMemory();
    } catch (e) {
      try {
        ctx.logger?.warn?.(
          `${name}: 高保真胶囊初始化失败，压缩后重注将只有台账：${String((e && e.message) || e)}`
        );
      } catch {

      }
      return undefined;
    }
  })();








  const capsulePersister = (() => {
    try {
      if (capsule === undefined) return undefined;
      return createCapsulePersister(capsule, () => undefined);
    } catch (e) {
      try {
        ctx.logger?.warn?.(`${name}: 胶囊去抖落盘器初始化失败（只影响重启后还记得多少）：${String((e && e.message) || e)}`);
      } catch {

      }
      return undefined;
    }
  })();
  if (capsulePersister !== undefined) {
    disposers.push(() => {
      try {

        capsulePersister.flushNow();
        capsulePersister.dispose();
      } catch {

      }
    });
  }



  try {
    const capInfo = writeCapabilityManifest();


    ctx.logger?.debug?.(
      `${name}: 功能清单 ${capInfo.written ? "已更新" : "无变化"}（${capInfo.count} 项 · ` +
        `版本 ${capInfo.version ?? "未知"} · ${capInfo.path}）`
    );
  } catch {

  }



  for (const [label, factory] of [
    ["ledger_status", () => defineStatusTool(ctx, state)],
    ["ledger_init", defineInitTool],
    ["ledger_read", defineReadTool],
    ["ledger_write", () => defineWriteTool(state)],
    ["ledger_archive", () => defineArchiveTool(state)],
    ["ledger_log", defineLogTool],
    ["ledger_recall", () => defineRecallTool(state)],
    ["ledger_log_write", () => defineLogWriteTool(state)],
    ["ledger_note", defineNoteTool],
    ["ledger_handoff", defineHandoffTool],
    ["ledger_triage", () => defineTriageTool(state)],
    ["ledger_lock", defineLockTool],
    ["ledger_conform", defineConformTool],

    ["ledger_migrate", defineMigrateTool],

    ["ledger_index", defineIndexTool],

  ["ledger_search", defineSearchTool],
    ["ledger_propose_principle", () => defineProposePrincipleTool(state)],

    [PRINCIPLE_GRANT_TOOL, () => definePrinciplesAccessTool(ctx, state)],
    ["ledger_goals", defineGoalsTool],

    ["ledger_lessons", defineLessonsTool],
    ["ledger_compact", () => defineCompactTool(ctx, state, capsule)],
    [CHECKPOINT_TOOL, () => defineCheckpointTool(ctx, state)],


    ["ledger_extension", () => defineExtensionTool(state)],
  ]) {
    try {







      const tool = factory();
      const rawExecute = tool.execute;
      if (typeof rawExecute === "function") {
        tool.execute = async (a, e) => lossless(await rawExecute(a, e));
      }
      const d = ctx.tools.register(tool);
      disposers.push(typeof d === "function" ? d : () => {});
    } catch (e) {
      ctx.logger?.warn?.(`${name}: 注册工具 ${label} 失败：${String((e && e.message) || e)}`);
    }
  }


  if (cfg.commands !== false) {
    ctx.inject(["commands"], (scope) => {
      try {
        const d = scope.commands.register({
          name: "ledger",
          description: ledgerCommandDescription(),
          input: {


            hint: ledgerInputHint(),
            attachments: false,
          },
          handler: (invocation) => {
            try {


              return handleLedgerCommand(ctx, invocation, state, capsule);
            } catch (e) {
              return { kind: "error", text: `台账命令失败：${String((e && e.message) || e)}` };
            }
          },
        });
        disposers.push(typeof d === "function" ? d : () => {});
      } catch (e) {
        ctx.logger?.warn?.(`${name}: 注册 /ledger 命令失败：${String((e && e.message) || e)}`);
      }
    });
  }
















  let settingsRoutes = { registered: [], failures: [] };




  let boardRoutes = { registered: [], failures: [] };
  try {
    const d = injectHttpRoutes(ctx, (scope) => {
      settingsRoutes = installSettingsRoutes(scope, () => deriveSettingsView(scope), ctx);
      try {
        boardRoutes = installBoardRoutes(scope, state);
      } catch (e) {
        boardRoutes = { registered: [], failures: [`看板路由安装失败：${String((e && e.message) || e)}`] };
      }
      return () => {
        try { settingsRoutes?.dispose?.(); } catch {}
        try { boardRoutes?.dispose?.(); } catch {}
      };
    });
    if (typeof d === "function") disposers.push(d);
    disposers.push(() => {
      try { settingsRoutes?.dispose?.(); } catch {}
    });
  } catch (e) {
    try {
      ctx.logger?.warn?.(`${name}: 设置面板路由未注册（无 webServer）：${String((e && e.message) || e)}`);
    } catch {

    }
  }



  if (cfg.inject !== false) {
    ctx.on("agent/pre-step", async ({ agent, messages }, next) => {
      const decision = await next();













      try {


        await runMidTurnCompact(ctx, state, agent, {
          turn: decision?.turn ?? 0,
          runTurnCompact: () => {
























            return (async () => {
              const kid = String(agent?.session?.header?.id ?? "");
              try {

                const root = projectRootOf(agent);
                const pi = root === undefined ? undefined : inspect(root);
                const r = await runTurnCompact(ctx, state, agent, capsule, pi);
                if (r.compacted === true) {
                  state.turnCompact.set(kid, { phase: "done", at: Date.now() });
                } else {







                  state.turnCompact.set(kid, {
                    phase: "failed",
                    at: Date.now(),
                    reason: r?.reason,
                  });
                }
                return r;
              } catch {

                try {
                  state.turnCompact.set(kid, { phase: "failed", at: Date.now(), reason: "throw" });
                } catch {

                }
                return { compacted: false, reason: "throw" };
              }
            })();
          },
        });
      } catch {

      }
      try {
        const sid = agent?.session?.header?.id;
        if (typeof sid !== "string" || sid === "") return decision;
























        if (!shouldHandleSession(agent)) return decision;

        const root = projectRootOf(agent);
        if (root === undefined) return decision;








        const info = inspect(root);



        info.sid = String(sid);
        const pending = state.pending.get(String(sid));


        const reinjectSet = state.reinject.get(String(sid));
        const armedRoot = `compacted:${info.projectRoot}`;
        const armedAny = "compacted:*";






        const afterCompaction =
          (reinjectSet !== undefined && (reinjectSet.has(armedRoot) || reinjectSet.has(armedAny))) ||
          compactVsInject(agent) === true;




















        let hook;
        try {
          const recHook = state.epilogue.get(String(sid));
          const trg = detectEpilogueTriggers({
            userText: recHook?.text,
            afterCompaction,
            alreadyQueried: recHook?.queried === true,
            sent: recHook?.sent === true,
            enabled: currentSettings().epilogueHook !== false,
          });
          hook = renderEpilogueHook(trg.labels);
        } catch {
          hook = undefined;
        }

        let text;


        const _deltaCfg = currentSettings();
        const enableDelta =
          _deltaCfg.incrementalCompact === true &&
          _deltaCfg.highFidelityCompact === true &&
          _deltaCfg.autoCompact === true;
        let deltaHandled = false;
        if (pending !== undefined) {

          state.pending.delete(String(sid));
          text = renderInjection(info, pending);
        } else if (afterCompaction) {





          reinjectSet?.delete(armedRoot);
          reinjectSet?.delete(armedAny);


          const snap = state.capsuleSnapshot.get(String(sid));
          state.capsuleSnapshot.delete(String(sid));





          const oursFlag = state.compactionOurs?.get(String(sid)) === true;
          state.compactionOurs?.delete(String(sid));








          if (snap === undefined) {
            try {
              if (capsule !== undefined) hydrateCapsuleMemory(capsule, String(sid));
            } catch {

            }
          }

          const tri = state.triageKeep.get(String(sid));
          state.triageKeep.delete(String(sid));



          recordShadowedIndex(state, String(sid), agent, "official");
          const afterBiOpts = (() => {
            const sidKey = String(sid);
            const rec = state.blockWeights?.get(sidKey);
            const answers =
              rec !== undefined && rec.root === info.projectRoot ? rec.byHash : undefined;
            return { modelAnswers: answers, afterCompaction: true, remember: true };
          })();
          text = renderInjection(
            info,
            undefined,
            {
              capsule: snap ?? renderCapsule(info, capsule?.get(String(sid))),

              ours: oursFlag,
              keep: tri?.items,
              shadowedIndex: renderShadowedIndex(state, String(sid), agent),
            },
            undefined,
            afterBiOpts
          );










          if (isFreshProject(info)) {

            const seen65 = state.injected.get(String(sid)) ?? new Set();
            seen65.add(`fresh:${root}`);
            state.injected.set(String(sid), seen65);
          } else {
            state.fingerprint.set(String(sid), fingerprintOf(info));
          }
        } else {

          const fp = fingerprintOf(info);
          const lastFp = state.fingerprint.get(String(sid));
          const fresh = isFreshProject(info);

          const onceKey = fresh ? `fresh:${root}` : undefined;
          const seen = state.injected.get(String(sid)) ?? new Set();


          const skip =
            (onceKey !== undefined && seen.has(onceKey)) ||
            (onceKey === undefined && lastFp === fp);
          if (!skip) {





















            if (onceKey === undefined) state.fingerprint.set(String(sid), fp);
            else seen.add(onceKey);
            state.injected.set(String(sid), seen);

            const selfCaused = state.ledgerTouched.has(String(sid));

















            const biOpts = (() => {
              const sidKey = String(sid);
              const rec = state.blockWeights?.get(sidKey);
              const answers =
                rec !== undefined && rec.root === info.projectRoot ? rec.byHash : undefined;


              let prev = blockSnapshots.get(blockSnapshotKeyOf(info)) ?? blockSnapshots.get(info.projectRoot);
              if (!Array.isArray(prev)) prev = undefined;
              return { modelAnswers: answers, prevBlocks: prev, remember: true };
            })();
            text = selfCaused
              ? renderCompactInjection(info, renderShadowedIndex(state, String(sid), agent))
              : renderInjection(info, undefined, undefined, renderShadowedIndex(state, String(sid), agent), biOpts);
          }
        }



        if (text === undefined) {
          const pressure = measurePressure(ctx, agent);
          if (pressure !== undefined) {
            const key = String(sid);
            let fired = state.pressureNotified.get(key);
            if (fired === undefined) {
              fired = new Set();
              state.pressureNotified.set(key, fired);
            }









            const tiers = effectivePressureTiers(currentSettings().pressureTiers);

            for (const t of [...fired]) {
              if (pressure.ratio < t) fired.delete(t);
            }


            const hit = tiers.filter((t) => pressure.ratio >= t && !fired.has(t)).at(-1);
            if (hit !== undefined) {


              for (const t of tiers) if (t <= hit) fired.add(t);












              if (silentBecauseDecided(info)) {

                return decision;
              }
              text = renderPressureNotice(info, pressure, hit);







              try {
                const rep = compactLineReport(pressure, currentSettings().highFidelityCompactRatio);




                if (rep !== undefined) {
                  text +=
                    `\n★ **两个分母，别混称"水位"**：① **窗口占用 ${Math.round(pressure.ratio * 100)}%**` +
                    `（${pressure.total} / 窗口 ${pressure.window} —— **面板与本插件那条线用的都是这个**）；` +
                    `② **距内核强压线 ${rep.kernelPct}%**（${pressure.total} / 内核线 ≈${rep.kernelTokens}）。` +
                    `两个数都对，**只是分母不同**。\n`;
                }
                if (rep !== undefined && rep.reachable === false) {
                  text +=
                    `\n★ **一句话说清水位**：这个模型路由给输出预留了 **${rep.maxTokens ?? "（未知）"}** token，` +
                    `所以内核对同一窗口的实际阈值是 **${rep.kernelPct}%**（≈${rep.kernelTokens} token），` +
                    `**低于本插件的 ${rep.ourPct}%** ⇒ **本插件那条线走不到**，到水位会由内核在 ${rep.kernelPct}% 压一次。\n` +
                    `  · **这不等于信息丢失**：内核那次压缩**同样有逐字胶囊 + 台账重注**（D215 已接好），` +
                    `差别只在"谁发起"与日志里的来源标签。\n`;
                } else if (rep !== undefined) {


                  text +=
                    `\n★ **谁先动手**：本插件 **${rep.ourPct}% ＜ 内核 ${rep.kernelPct}%** ⇒ 到线时**由本插件先做全量压缩**` +
                    `（逐字胶囊 + 台账重注照旧），内核那条只是兜底 —— **这是故意的，不是余量不足** [D240/D383]。\n`;
                }
              } catch {

              }

















              void hit;
            }
          }
        }
























        let forcedLight = false;
        let toolRequestedLight = false;





        let lightLastTurn = false;
        try {
          const fr = state.deltaForce.get(String(sid));
          if (fr !== undefined) {
            state.deltaForce.delete(String(sid));
            if (fr.source === "command") forcedLight = true;
            else toolRequestedLight = true;

            if (fr.lastTurn === true && fr.source === "command") lightLastTurn = true;
          }
        } catch {

        }



















        let deltaWanted = false;
        let nudgeInfo;
        if (enableDelta && text === undefined && !forcedLight && !toolRequestedLight) {
          try {
            const dw = await runIncrementalCompact(ctx, state, agent, capsule, info, { dryRun: true });
            deltaWanted = dw.wouldAct === true;
            if (dw.nudge === true) nudgeInfo = dw;
          } catch {

          }
        }












        if (process.env.LEDGER_DIAG_D115 === "1") {
          console.log(`[diagD115] nudgeInfo=${nudgeInfo === undefined ? "无" : JSON.stringify({ s: nudgeInfo.sincePoints })}`);
        }


















        let nudgedThisStep = false;
        if (nudgeInfo !== undefined) {










          const nudgeLine =
            "\n\n---\n★ **你刚落过盘（到了一个节点）—— 请顺手压一下**\n\n" +
            "上下文是**稀缺资源**：一段用完的旧历史（做过的探索、已消费的大段输出、" +
            "已经写进台账的结论）继续留在上下文里，只会挤占后面的工作空间。\n" +
            "★★ **动作就是这一句：调用 `ledger_compact`（`mode:\"light\"`）。**\n" +
            "  · 它在**回合内**执行，**不影响你手头的工作**，不必等回合结束；\n" +
            "  · 你刚落过盘 ⇒ 闸门必过，**这次调用会成功**；\n" +
            "  · **压错了也不丢**：被压掉的每一段都能逐字读回（`ledger_recall`），" +
            "而且**你刚写的台账会照旧重注回来**。\n" +



            `★ 你一直不压的话，到全量兜底线（${Math.round(currentSettings().highFidelityCompactRatio * 100)}%）` +
            "插件会替你压一次全量（那是**安全网**，不是你的替代品）。" +
            "★ **两种情况都先写台账再压**（闸门会拦）。\n" +
            "★ **现在就调，或明确判断「这一段还没用完、先不压」** —— 两者都可以，" +
            "但**别只是记下「该压了」然后继续**（那等于没做）。\n";

          text = text === undefined ? nudgeLine.trimStart() : text + nudgeLine;
          nudgedThisStep = true;


          state.deltaNudged.set(String(sid), nudgeInfo.sinceRatio);
        }


        if (!nudgedThisStep && ((enableDelta && text !== undefined) || deltaWanted || forcedLight || toolRequestedLight)) {
          try {








            const r = await runIncrementalCompact(ctx, state, agent, capsule, info, {
              force: forcedLight,



              byNeed: toolRequestedLight,

              lastTurn: lightLastTurn,
            });
            if (r.ok === true) {














              const targetPts = r.removedPoints;
              const actualTxt =
                r.actualPoints === undefined
                  ? "**实绩：这一轮量不到压后水位**（只报了目标，没有实测 —— 别把它当已腾出的空间）"
                  : `**实绩：压前 ${r.beforePoints}% → 压后 ${r.afterPoints}%**，` +
                    `即**实际压掉 ${r.actualPoints.toFixed(1)} 点**` +
                    (r.actualPoints < targetPts - 0.5
                      ? `（★ 低于目标 ${targetPts} 点 —— 这是已知口径差，见 DECISIONS D70）`
                      : "");




              const line =
                "\n\n---\n" +
                (forcedLight
                  ? "**本插件刚做了一次增量压缩**（你手动的 `/ledger light`）"
                  : toolRequestedLight
                    ? "**你刚调 `ledger_compact` 做了一次增量压缩**"
                    : "**本插件刚做了一次增量压缩**") +
                "（" +
                `距上次压缩涨了 ${r.sincePoints} 点 ⇒ 只压最旧一段）\n` +
                `· **目标**：压掉 ${targetPts} 点（= **上次压缩至今增量的一半**，` +
                "`deltaRemovePoints` 是它的上限；**这是打算，不是结果**）\n" +
                `· ${actualTxt}\n` +
                `· 压掉 ${r.nodes ?? "?"} 个节点（内核自报约 ${r.shadowedTokens ?? "?"} tokens，` +
                `**启发式口径**，与上面那个"点"不是同一把尺子）\n` +











                (r.nodes !== undefined && r.nodes <= 2
                  ? `· ★ **这次几乎没有压出空间**（只压掉 ${r.nodes} 个节点，` +
                    "水位基本没动）—— 不是你调错了，是**这一段确实没什么可回收的**。" +
                    "继续干活即可，等积累出新的旧历史再压。\n"
                  : "") +


                (r.capsuleRel === undefined
                  ? ""
                  : `· 逐字胶囊已**存盘**：\`${r.capsuleRel}\`（原件，可 diff；压缩链再压也不受影响）\n`) +
                "**你不需要做任何事**，继续手上的工作；台账与逐字胶囊会在下一步重新注入。\n";
              text = text === undefined ? line.trimStart() : text + line;
              deltaHandled = true;
            } else if (r.blocked === true) {







              const line =
                "\n\n---\n★ **先记台账，再压缩 —— 这次没压是因为你还没落盘**：" +
                `${r.reason}\n` +
                "⇒ 用 `ledger_write`（有日志就再写一条 `ledger_log_write`）把当前状态记下来，" +
                "**这本身就是「我到节点了」的信号**；然后**再调一次** `ledger_compact` 就能压成。\n" +
                "★ 这条顺序不是障碍：压缩会把旧历史换成摘要，**没落盘的那段进展就是唯一副本** ——" +
                "先落盘，压掉的才不是你要的东西。\n";
              text = text === undefined ? line.trimStart() : text + line;
            } else if (r.requeued === true) {

              const line = `\n\n---\n本插件把增量压缩**退回回合末执行**：${r.reason}\n`;
              text = text === undefined ? line.trimStart() : text + line;
            } else if (r.yieldedToFull === true) {









              const yk = String(sid);
              if (state.deltaYieldNotified.get(yk) !== true) {
                state.deltaYieldNotified.set(yk, true);
                const hfPct = Math.round(currentSettings().highFidelityCompactRatio * 100);
                const line =
                  "\n\n---\n★ **这次没压：不是失败，是「让路」** —— " +
                  `${r.reason}\n` +
                  `· **为什么让路**：水位已经到全量线（${hfPct}%），此时再压一小段只会把水位` +
                  "压到线以下、让**该做的那次深压缩**永远轮不到（本机实测过：增量抢跑 ⇒ 全量被饿死）。\n" +
                  "· **那什么时候压**：深压缩要等**本回合结束**（内核的 `compactNow` 要求 agent 空闲，" +
                  "这是内核的硬约束，不是我们在拖）。\n" +
                  "· **它一次会释放得多得多**（压到 ~10%，而不是几 点）⇒ 比现在挤一点更划算。\n" +
                  "· ★ **你不需要再按一次**（再按也是同样的结果）；继续手上的工作即可。\n" +
                  "（本条每段让路期只说一次；水位掉回线下会重新武装。）\n";
                text = text === undefined ? line.trimStart() : text + line;
              }
            } else if (r.noRange === true) {











              const nk = String(sid);
              if (state.deltaYieldNotified.get(nk) !== true) {
                state.deltaYieldNotified.set(nk, true);
                const line =
                  "\n\n---\n★ **这次没压：增量这条路到头了**（不是失败）—— " + `${r.reason}\n` +
                  "· **含义**：按当前的保留量算，**已经没有可压的旧段落**了 —— " +
                  "剩下的都是要保住的新近内容。\n" +
                  "· **这时该做的是深压缩**（把整段旧历史一次折起来），它会释放得多得多。\n" +
                  "· **你不需要再按一次 `mode:\"light\"`**（再按结果一样）；继续手上的工作即可。\n" +
                  "（本条每段让路期只说一次；水位掉回线下会重新武装。）\n";
                text = text === undefined ? line.trimStart() : text + line;
              }
            } else if (r.tooSmall === true) {








              const tk = String(sid);
              const cur = Number(r.compressibleTokens ?? 0);
              const seen = state.deltaTooSmallNotified.get(tk);
              if (seen === undefined || cur >= seen * 1.5) {
                state.deltaTooSmallNotified.set(tk, cur);
                const line =
                  "\n\n---\n★ **这次没压：可压的那段还太小**（不是失败、更不是坏了）—— " +
                  `${r.reason}\n` +
                  "· **为什么小就不压**：压一次要把最旧那段换成摘要，**缓存要从改写点重算**" +
                  "（本机实测：一次改写的代价可达数十万 token 的全价重算）" +
                  "⇒ 为几 点水位付这个价是**倒亏**。\n" +
                  "· **怎么办**：**继续干活**，让旧历史再攒一些；攒够了下一次调用就能压成。\n" +
                  "· ★ **不要再连着按**（连着按等于白付工具往返）；到该压的时候工具会成功。\n" +
                  "（本条只在「又涨了 50% 以上」时才会再说一次。）\n";
                text = text === undefined ? line.trimStart() : text + line;
              }
            } else if (forcedLight) {

              const line =
                "\n\n---\n**⚠ 你手动的 `/ledger light` 没有压成**：" +
                `${r.reason}\n（没有发生任何压缩 —— 不是"已排队"。）\n`;
              text = text === undefined ? line.trimStart() : text + line;
            }
          } catch (e) {

            if (forcedLight) {
              const line = `\n\n---\n**⚠ 你手动的 \`/ledger light\` 出错了**：${String(e?.message ?? e)}\n`;
              text = text === undefined ? line.trimStart() : text + line;
            }
          }
        }



        const hfSettings = currentSettings();













        if (
          text === undefined &&
          !silentBecauseDecided(info) &&
          hfSettings.highFidelityCompact === true &&
          hfSettings.autoCompact === true &&
          deltaHandled !== true
        ) {
          try {
            const probe = measurePressure(ctx, agent);
            const key0 = String(sid);









            if (probe !== undefined && probe.ratio < hfSettings.highFidelityCompactRatio) {
              state.hfCompacted.delete(key0);
            }





            if (probe !== undefined && probe.ratio < hfSettings.highFidelityCompactRatio) {
              state.deltaYieldNotified.delete(key0);
            }
            if (
              probe !== undefined &&
              probe.ratio >= hfSettings.highFidelityCompactRatio &&
              state.hfCompacted.get(key0) !== true &&
              state.hfCompactAfterTurn.get(key0) === undefined
            ) {

              text =
                `\n\n---\n**本插件注意到水位已到 ${Math.round(probe.ratio * 100)}%` +
                `（≥ 全量线 ${Math.round(hfSettings.highFidelityCompactRatio * 100)}%）** —— ` +
                `本步原本没有别的注入，插件为了不让安全网拖到内核 80% 那一次，` +
                `**自己起了一次**。\n`;
            }
          } catch {

          }
        }
        if (
          text !== undefined &&
          hfSettings.highFidelityCompact === true &&
          hfSettings.autoCompact === true &&

          deltaHandled !== true
        ) {
          try {
            const pressure2 = measurePressure(ctx, agent);
            const key = String(sid);
            const oursDone = state.hfCompacted.get(key);
            if (
              pressure2 !== undefined &&
              pressure2.ratio >= hfSettings.highFidelityCompactRatio &&
              oursDone !== true &&











              state.hfCompactAfterTurn.get(key) === undefined
            ) {

              const snap = renderCapsule(info, capsule?.get(key));
              if (snap !== undefined) state.capsuleSnapshot.set(key, snap);


              state.hfCompactAfterTurn.set(key, { at: Date.now(), ratio: pressure2.ratio, source: "auto:70%" });


              const pct = Math.round(hfSettings.highFidelityCompactRatio * 100);










              const hardGate = hardMaintenanceGateOn();
              text +=
                "\n\n---\n**本插件即将执行一次高保真压缩**（水位 " +
                Math.round(pressure2.ratio * 100) +
                "% ≥ " +
                pct +
                "%）：压缩会自动发生，你**不需要**做任何事；压缩完成后台账与这份" +
                "逐字胶囊会重新注入。\n" +
                (hardGate
                  ? "★★★ **但有一件事你必须现在做：这一轮的进展落盘 + 分流。**\n" +
                    "· 用 `ledger_write` 把当前状态写进台账（有日志就再写一条 `ledger_log_write`）；\n" +
                    "· 用 `ledger_triage` 分三个桶（`keep` / `stash` / `drop`）。\n" +
                    "★★ **这是硬门：不做完，这次压缩就不会生效** —— 上下文会继续涨，" +
                    "直到官方 80% 那次硬压，而**那一次抓不到逐字胶囊**" +
                    "（用户原话 / 报错原文 / 器物索引会一起丢）。\n" +
                    "⇒ **做完这两步，压缩就会立刻继续**（意图已挂在队列上，下一次空闲时重试）。\n"
                  : "★ 这一档是**兜底**：正常的用法是**你自己在到线前**先调一次 " +
                    "`ledger_compact`（把用过的旧历史折起来），兜底只在你没来得及调时接管。\n" +
                    "★ 所以**现在请确保这一轮的进展已经用 `ledger_write` 落盘**，" +
                    "并写一条 L1 活动日志摘要（`ledger_log_write`）。\n");
            }
          } catch {

          }
        }



        {
          const rec = takeTouched(state, String(sid));
          const touchedText = renderTouchedForAi(rec);
          if (touchedText !== undefined) {
            text = text === undefined ? touchedText : `${text}\n\n---\n\n${touchedText}`;
          }
        }














        {
          try {
            const key = String(sid);
            const fail = state.compactFailures?.get(key);
            if (fail !== undefined && fail.told !== true) {
              fail.told = true;
              const isTransient = /fetch failed|502|503|504|ECONN|timeout|Stream ended/i.test(
                String(fail.error ?? "")
              );
              const failText =
                "\n\n---\n**⚠️ 上一次压缩没成功**（插件如实告知，不是提醒你做别的事）\n\n" +
                `· 内核返回的原因：\`${String(fail.error ?? "未给出").slice(0, 300)}\`\n` +
                (isTransient
                  ? "· 这看起来是**上游瞬时故障**（网络 / 502），**不是**「没东西可压」，也不是配置错误。\n" +
                    "  ⇒ 水位**没有下降**，旧的上下文**仍然在**。你手上的东西一件没丢。\n" +
                    "★ 你现在**不需要做任何补救**：插件会在下一次到线时自动再试。\n" +
                    "★ 但如果连续多次都这个原因，说明是上游持续不可用 —— **那是用户该知道的事**，" +
                    "请**在这次的回复里用一句话告诉他**（他看不到这条注入）。\n"
                  : "· 原因不是网络类，可能是配置或没有可压范围。\n" +
                    "★ 同样：你**不需要补救**，插件会自动再试；但**请一句话告诉用户**这件事。\n");
              text = text === undefined ? failText.trimStart() : text + failText;
            }
          } catch {

          }
        }
















        {
          const okey = String(sid);








          const pendMem = state.turnObligationPending.get(okey);
          const pendDisk = pendMem === undefined ? owedFor(okey) : undefined;
          const pend = pendMem ?? pendDisk;
          const cur = state.turnObligation.get(okey);
          const needWrite = cur === undefined || cur.wrote !== true;
          const needTriage = cur === undefined || cur.triaged !== true;

          const reminded = cur?.reminded === true;





















          const hasLedger = info?.activeRel !== undefined;
          if (hasLedger && !reminded && (pend !== undefined || needWrite || needTriage)) {
            const missingBits = [];
            if (pend !== undefined) {
              if (pend.wrote !== true) missingBits.push("台账");
              if (pend.triaged !== true) missingBits.push("分流");
            }









            const pendIsDisk = pendMem === undefined && pendDisk !== undefined;
            const whenOf = (ms) => {
              if (!Number.isFinite(ms) || ms <= 0) return "";
              try {
                const d = new Date(ms);
                const p = (n) => String(n).padStart(2, "0");
                return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
              } catch {
                return "";
              }
            };
            const line =
              "\n\n---\n★ **本回合收尾义务（不是障碍，做完就安静）**\n" +
              (pend !== undefined
                ? pendIsDisk
                  ? `**这场对话上一次结束时没有完成**：${missingBits.join(" + ")}` +
                    `${whenOf(pend.at) === "" ? "" : `（记于 ${whenOf(pend.at)}）`}` +
                    " —— 这是插件**记在磁盘上**的欠账（所以即使重启过也还在）。请现在补上。\n"
                  : `**上一条回复结束时没有完成**：${missingBits.join(" + ")} —— 请现在补上。\n`
                : "") +
              (needWrite ? "· ① `ledger_write` 记下这一段进展（有日志就再来一条 `ledger_log_write`）\n" : "") +
              (needTriage ? "· ② `ledger_triage` 分三个桶（`keep` 留上下文 / `stash` 落项目 / `drop` 丢掉）\n" : "") +




              NO_RESTATE_AFTER_OBLIGATION +
              "★ **为什么每回合都要做**：压缩会把旧历史换成摘要 ⇒ 没落盘的那段进展就是唯一副本；\n" +
              "  而没分流 ⇒ 压缩不知道该保住哪些（`keep` 桶会被逐字注回）。\n" +















              (hardMaintenanceGateOn()
                ? "★★★ **【硬门】这不是提醒，是压缩的前提条件：不做完，回合末那次压缩就不会发生。**\n" +
                  "  · **没有超时放行，也没有次数放行**（硬门下两者都不生效）。\n" +
                  "  · 后果：上下文会一直涨，直到 **78%** 那条紧急旁路才强压一次（**那一次没有你先落盘的进展**），\n" +
                  "    再往上就是官方 **80%** 那次硬压 —— **那一次抓不到逐字胶囊**" +
                  "（用户原话 / 报错原文 / 器物索引会一起丢，且**不可追回**）。\n" +
                  "  ⇒ **做完这两步，压缩立刻继续**（意图已挂在队列上，下一次空闲自动重试）。\n"
                : "★ 它**不拦任何东西**：做完这些下一步照常；**没做也不会卡住压缩**。\n");
            text = text === undefined ? line.trimStart() : text + line;

            if (cur !== undefined) cur.reminded = true;
            else state.turnObligation.set(okey, { wrote: false, triaged: false, reminded: true });
          }
        }



        if (text === undefined && hook === undefined) return decision;
        if (hook !== undefined) text = text === undefined ? hook : `${text}\n\n${hook}`;


        const already = (decision.messages ?? []).some(
          (m) =>
            m?.source?.kind === INJECT_KIND &&
            Array.isArray(m?.content) &&
            m.content.some((c) => c?.type === "text" && c?.text === text)
        );
        if (already) return decision;




        try {
          if (hook !== undefined) {
            const recSent = state.epilogue.get(String(sid));
            if (recSent !== undefined) recSent.sent = true;
          }
        } catch {

        }


        const note = {
          id: randomUUID(),
          content: [{ type: "text", text }],
          source: { kind: INJECT_KIND, form: "instructions" },
          role: "user",
        };
        if (typeof note.id !== "string" || note.id === "") {
          ctx.logger?.warn?.(`${name}: 注入消息没有 id，已跳过本次注入`);
          return decision;
        }


        const list = decision.messages ?? [];
        const lastClaimedIndex = list.findLastIndex((m) => messages.includes(m));
        const entered =
          lastClaimedIndex < 0 ? [...list, note] : list.toSpliced(lastClaimedIndex + 1, 0, note);











        if (text.includes(SETTINGS_SNAPSHOT_MARK)) commitSettingsBaseline(info);
        return { ...decision, messages: entered };
      } catch (e) {

        try {
          ctx.logger?.warn?.(`${name}: 注入失败已忽略：${String((e && e.message) || e)}`);
        } catch {

        }
        return decision;
      }
    });
  }



  {
    ctx.on("agent/status", async ({ agent, status }) => {
      try {
        if (status !== "idle") return;






        if (!shouldHandleSession(agent)) return;
        const sid = agent?.session?.header?.id;
        if (typeof sid !== "string" || sid === "") return;
        const key = String(sid);



        const hf = state.hfCompactAfterTurn.get(key);
        if (hf !== undefined) {
          state.hfCompactAfterTurn.delete(key);
          state.compactAfterTurn.delete(key);
          const r = await runHighFidelityCompact(ctx, state, agent, capsule, hf.source ?? "auto");
          if (!r.ok) {
            ctx.logger?.warn?.(
              `${name}: 高保真压缩未执行（${hf.source ?? "auto"}）：${r.reason}`
            );
          }
          return;
        }

        const queued = state.compactAfterTurn.get(key);
        if (queued === undefined) return;

        state.compactAfterTurn.delete(key);

        const r2 = await runHighFidelityCompact(ctx, state, agent, capsule, "user");
        if (!r2.ok) {
          ctx.logger?.warn?.(`${name}: 用户选的压缩未执行：${r2.reason}`);
        }
      } catch (e) {

        try {
          ctx.logger?.warn?.(`${name}: 自动压缩失败已忽略：${String((e && e.message) || e)}`);
        } catch {

        }
      }
    });
  }




  const collector = (() => {
    try {
      return createLogCollector(ctx);
    } catch (e) {

      try {
        ctx.logger?.warn?.(`${name}: 活动日志采集器初始化失败，日志功能已停用：${String((e && e.message) || e)}`);
      } catch {

      }
      return undefined;
    }
  })();

  ctx.on("session/event", (session, event) => {














    if (!shouldHandleSession(session)) return;



    try {
      const sid = session?.header?.id ?? session?.id;
      if (typeof sid === "string" && sid !== "") {
        const key = String(sid);
        const t = event?.type;
        let rec = state.turnObligation.get(key);
        if (rec === undefined) {
          rec = { wrote: false, triaged: false };
          state.turnObligation.set(key, rec);
        }














        const seq = typeof event?.seq === "number" ? event.seq : undefined;
        if (t === "tool/call") {
          const nm = event?.data?.name;
          if (nm === "ledger_write" || nm === "ledger_archive") {
            rec.wrote = true;
            if (seq !== undefined) rec.writeSeq = seq;
          } else if (nm === "ledger_triage") {
            rec.triaged = true;
            if (seq !== undefined) rec.triageSeq = seq;
          } else if (typeof nm === "string" && !nm.startsWith("ledger_") && seq !== undefined) {


            rec.lastNonLedgerSeq = seq;
          }
        } else if (t === "turn/end") {







          const gaps = obligationGaps(rec);
          const ok = gaps.ok;
          if (!ok) {
            state.turnObligationPending.set(key, {
              at: Date.now(),
              wrote: rec.wrote === true,
              triaged: rec.triaged === true,


              wroteStale: gaps.wroteStale,
              triagedStale: gaps.triagedStale,
            });
          } else {
            state.turnObligationPending.delete(key);
          }








          try {

            const root = projectRootOfSession(session);


            const hasLedger =
              typeof root === "string" && inspect(root).activeRel !== undefined;
            recordOwed(key, {


              wrote: hasLedger ? rec.wrote === true && gaps.wroteStale !== true : true,
              triaged: hasLedger ? rec.triaged === true && gaps.triagedStale !== true : true,
              root: typeof root === "string" ? root : undefined,
              tag: tagOfId(key),
            });
          } catch {

          }


          state.turnObligation.set(key, { wrote: false, triaged: false });

















          try {
            state.turnCompact?.delete(key);
          } catch {

          }
        }
      }
    } catch {

    }





























    try {
      if (event?.type === "compaction/start") {
        const sidStart = String(session?.header?.id ?? session?.id ?? "");
        if (sidStart !== "" && capsule !== undefined) {
          const oursQueued = peekHfSource(state, sidStart) !== undefined;









          state.compactionOurs.set(sidStart, oursQueued);
          const alreadySnap = state.capsuleSnapshot?.get(sidStart) !== undefined;
          if (!oursQueued && !alreadySnap) {
            const rootStart = projectRootOfSession(session);
            if (typeof rootStart === "string" && rootStart !== "") {


              captureCapsuleBeforeCompact(state, sidStart, inspect(rootStart), capsule, "official");
            }
          }
        }
      }
    } catch {

    }








    try {
      if (compactionEndSucceeded(event)) {
        const sid = String(session?.id ?? session?.header?.id ?? "");
        if (sid !== "") armReinject(state, sid);
      } else if (event?.type === "compaction/end") {











        try {
          const sid = String(session?.id ?? session?.header?.id ?? "");
          if (sid !== "" && state.compactFailures?.get(sid)?.told !== true) {
            const raw = event?.data?.error;
            const msg = typeof raw === "string" ? raw : JSON.stringify(raw ?? "内核未给出原因");
            state.compactFailures?.set(sid, { at: Date.now(), error: msg, told: false });
          }
        } catch {

        }
      }
    } catch {

    }



    try {
      if (capsule !== undefined) {
        const sid = session?.header?.id ?? session?.id;
        if (typeof sid === "string" && sid !== "") {




          const changed = capsule.consume(String(sid), event);
          if (changed === true) capsulePersister?.arm?.();




          try {
            const evicted = capsule.drainEvicted?.();
            if (Array.isArray(evicted) && evicted.length > 0) {
              const rootForArchive = projectRootOfSession(session);
              if (typeof rootForArchive === "string" && rootForArchive !== "") {
                const infoForArchive = inspect(rootForArchive);
                for (const m of evicted) archiveEvictedUserMessage(rootForArchive, infoForArchive, m, String(sid));
              }
            }
          } catch {

          }
        }
      }
    } catch {

    }






    try {
      const sid0 = session?.header?.id ?? session?.id;
      const root0 = projectRootOfSession(session);
      rememberSessionRoot(sid0, root0);
    } catch {

    }











    try {
      const sid1 = session?.header?.id ?? session?.id;
      if (typeof sid1 === "string" && sid1 !== "") {
        const key1 = String(sid1);
        const t1 = event?.type;
        if (t1 === "user/message" && event?.data?.source?.kind === "user") {

          state.epilogue.set(key1, {
            msgId: String(event?.data?.id ?? event?.seq ?? ""),
            text: renderUserMessageBody(event?.data?.content),
            sent: false,
            queried: false,
          });
        } else if (t1 === "tool/call") {
          const nm = event?.data?.name;
          const rec1 = state.epilogue.get(key1);
          if (rec1 !== undefined && typeof nm === "string" && MEMORY_QUERY_TOOLS.has(nm)) {
            rec1.queried = true;
          }
        }
      }
    } catch {

    }


    try {
      if (collector !== undefined) {
        const sid = session?.header?.id ?? session?.id;


        const root = projectRootOfSession(session);
        if (typeof root === "string" && root !== "" && typeof sid === "string" && sid !== "") {








          const hfSource = event?.type === "compaction/end" ? popHfSource(state, String(sid)) : undefined;
          collector.consume(root, sid, event, { hfSource });
        }
      }
    } catch (e) {


      try {
        ctx.logger?.warn?.(`${name}: 日志采集失败已忽略：${String((e && e.message) || e)}`);
      } catch {

      }
    }
  });























  ctx.on("agent/turn-stopping", ({ agent, turn }) => {
    try {





      if (!shouldHandleSession(agent)) return;



      try {
        collector?.flushNow();
      } catch {

      }



      const sidRaw = agent?.session?.header?.id;
      const root = projectRootOf(agent);
      if (turn === 1 && typeof sidRaw === "string" && sidRaw !== "" && root !== undefined) {
        let snapshot;
        try {
          snapshot = inspect(root);
        } catch {
          snapshot = undefined;
        }
        if (snapshot !== undefined) {

          let tookOver = false;
          try {
            tookOver = offerProjectChoice(ctx, state, agent, snapshot);
          } catch (e) {
            try {
              ctx.logger?.warn?.(
                `${name}: 建项目选择卡片未能送出：${String((e && e.message) || e)}`
              );
            } catch {

            }
          }


          if (!tookOver) {
            try {
              tookOver = offerConformChoice(ctx, state, agent, snapshot);
            } catch (e) {
              try {
                ctx.logger?.warn?.(
                  `${name}: 台账合规卡片未能送出：${String((e && e.message) || e)}`
                );
              } catch {

              }
            }
          }
          if (tookOver) return;
        }
      }



      const s = currentSettings();
      if (s.turnEndOffer === true) offerTurnEndChoice(ctx, state, agent);





















      const cardInFlight = state.autoOfferPending?.has(String(agent?.session?.header?.id ?? ""));
      if (cardInFlight !== true) pullTurnEndObligation(ctx, state, agent, turn);
    } catch (e) {

      try {
        ctx.logger?.warn?.(`${name}: 回合末选择卡片未能送出：${String((e && e.message) || e)}`);
      } catch {

      }
    }
  });


  ctx.on("agent/disposed", ({ agent }) => {
    try {
      const sid = agent?.session?.header?.id;
      if (typeof sid !== "string" || sid === "") return;
      const key = String(sid);
      const prefix = `${key}:`;
      for (const col of Object.values(state)) {
        if (col instanceof Map || col instanceof Set) {
          col.delete(key);
          for (const k of col.keys()) {
            if (typeof k === "string" && k.startsWith(prefix)) col.delete(k);
          }
        }
      }
      const suffix = `\u0000${key}`;
      for (const m of [settingsBaselines, blockSnapshots]) {
        for (const k of m.keys()) {
          if (typeof k === "string" && k.endsWith(suffix)) m.delete(k);
        }
      }


      try {
        persistCapsuleMemory(String(sid), capsule?.get(String(sid)));
      } catch {

      }
      try {
        capsule?.forget(String(sid));
      } catch {

      }

      try {
        collector?.forget(String(sid));
      } catch {

      }
    } catch {

    }
  });


  ctx.on("dispose", () => {

    try {
      collector?.flushNow();
    } catch {

    }


    try {
      flushBoardRootsStore({ retry: false });
    } catch {

    }
    for (const d of disposers) {
      try {
        d();
      } catch {

      }
    }
  });
}
