window.__ModuleLoader__.load({ id: "dsh-butler-memory", factory: function (require) { var module = { exports: {} }; var exports = module.exports; Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name2 in all)
    __defProp(target, name2, { get: all[name2], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// client/src/index.tsx
var index_exports = {};
__export(index_exports, {
  apply: () => apply,
  inject: () => inject,
  name: () => name
});
module.exports = __toCommonJS(index_exports);
var import_react2 = require("react");

// client/src/MemoryPanel.tsx
var import_react = require("react");

// client/src/hostClient.ts
var rpc = null;
function setRpc(caller) {
  rpc = caller;
}
async function hostCall(endpoint, payload) {
  if (rpc === null) {
    throw new Error("dsh-butler-memory: connection RPC is not available");
  }
  const result = await rpc.call("/butler-memory", endpoint, payload ?? {});
  if (!result.ok) {
    throw new Error(result.error?.message ?? "butler-memory RPC failed");
  }
  return result.value;
}

// client/src/MemoryPanel.tsx
var KIND_LABELS_ZH = {
  fact: "\u4E8B\u5B9E",
  preference: "\u504F\u597D",
  project: "\u9879\u76EE",
  routine: "\u65E5\u5E38",
  episode: "\u60C5\u666F",
  other: "\u5176\u4ED6"
};
var KIND_LABELS_EN = {
  fact: "Fact",
  preference: "Preference",
  project: "Project",
  routine: "Routine",
  episode: "Episode",
  other: "Other"
};
var SENSITIVITY_LABELS_ZH = {
  public: "\u516C\u5F00",
  internal: "\u5185\u90E8",
  private: "\u79C1\u5BC6",
  secret: "\u673A\u5BC6"
};
var SENSITIVITY_LABELS_EN = {
  public: "Public",
  internal: "Internal",
  private: "Private",
  secret: "Secret"
};
function badge(label, tone) {
  return (0, import_react.createElement)("span", { className: `bm-badge bm-badge--${tone}` }, label);
}
function shortId(value) {
  return value.slice(0, 8);
}
function MemoryRow({
  memory,
  onOpen,
  isZh
}) {
  const kindLabels = isZh ? KIND_LABELS_ZH : KIND_LABELS_EN;
  const sensitivityLabels = isZh ? SENSITIVITY_LABELS_ZH : SENSITIVITY_LABELS_EN;
  return (0, import_react.createElement)(
    "div",
    { className: "bm-item" },
    (0, import_react.createElement)(
      "button",
      { type: "button", className: "bm-item__main", onClick: onOpen },
      (0, import_react.createElement)(
        "div",
        { className: "bm-item__title" },
        memory.summary ?? memory.content.slice(0, 80),
        badge(kindLabels[memory.kind] ?? memory.kind, "kind"),
        badge(sensitivityLabels[memory.sensitivity] ?? memory.sensitivity, "sensitivity"),
        memory.status === "archived" ? badge(isZh ? "\u5DF2\u5F52\u6863" : "Archived", "archived") : null
      ),
      (0, import_react.createElement)(
        "div",
        { className: "bm-item__meta" },
        `#${memory.memory_id.slice(0, 8)} \xB7 revision ${memory.revision} \xB7 ${isZh ? "\u66F4\u65B0 " : "Updated "}${memory.updated_at.slice(0, 16).replace("T", " ")}`
      )
    )
  );
}
function CandidateRow({
  candidate,
  onDecision,
  isZh
}) {
  const kindLabels = isZh ? KIND_LABELS_ZH : KIND_LABELS_EN;
  return (0, import_react.createElement)(
    "div",
    { className: "bm-item" },
    (0, import_react.createElement)(
      "div",
      { className: "bm-item__title" },
      candidate.summary ?? candidate.content.slice(0, 80),
      badge(kindLabels[candidate.kind] ?? candidate.kind, "kind"),
      badge(isZh ? "\u5019\u9009" : "Candidate", "candidate")
    ),
    (0, import_react.createElement)("div", { className: "bm-item__meta" }, candidate.policy_reason),
    (0, import_react.createElement)(
      "div",
      { className: "bm-item__actions" },
      (0, import_react.createElement)(
        "button",
        {
          type: "button",
          className: "bm-action bm-action--accept",
          onClick: () => onDecision(candidate.candidate_id, true)
        },
        isZh ? "\u63A5\u53D7" : "Accept"
      ),
      (0, import_react.createElement)(
        "button",
        {
          type: "button",
          className: "bm-action bm-action--reject",
          onClick: () => onDecision(candidate.candidate_id, false)
        },
        isZh ? "\u62D2\u7EDD" : "Reject"
      )
    )
  );
}
function MemoryPanel({ onClose, isZh = true }) {
  const sensitivityLabels = isZh ? SENSITIVITY_LABELS_ZH : SENSITIVITY_LABELS_EN;
  const [view, setView] = (0, import_react.useState)("memories");
  const [memories, setMemories] = (0, import_react.useState)([]);
  const [candidates, setCandidates] = (0, import_react.useState)([]);
  const [includeArchived, setIncludeArchived] = (0, import_react.useState)(false);
  const [expanded, setExpanded] = (0, import_react.useState)(null);
  const [revisions, setRevisions] = (0, import_react.useState)(null);
  const [healthy, setHealthy] = (0, import_react.useState)(null);
  const [showGuide, setShowGuide] = (0, import_react.useState)(false);
  const [error, setError] = (0, import_react.useState)(null);
  const load = (0, import_react.useMemo)(
    () => () => {
      setError(null);
      Promise.all([
        hostCall("memory/health", {}).catch(() => ({ ok: false })),
        hostCall("memory/list", { limit: 50, include_archived: includeArchived }).catch(
          (cause) => {
            throw cause;
          }
        ),
        hostCall("memory/candidates", { status: "pending", limit: 50 }).catch(
          () => ({ candidates: [] })
        )
      ]).then(([healthResult, memoryResult, candidateResult]) => {
        setHealthy(healthResult.ok);
        setMemories(memoryResult.memories ?? []);
        setCandidates(candidateResult.candidates ?? []);
      }).catch((cause) => {
        setHealthy(false);
        setShowGuide(true);
        setError(cause instanceof Error ? cause.message : String(cause));
      });
    },
    [includeArchived]
  );
  (0, import_react.useEffect)(() => {
    load();
  }, [load]);
  function openDetail(memory) {
    setExpanded(memory);
    setRevisions(null);
    hostCall("memory/revisions", { memoryId: memory.memory_id }).then((result) => {
      setRevisions(result.revisions ?? []);
    }).catch((cause) => {
      setError(cause instanceof Error ? cause.message : String(cause));
    });
  }
  function decide(candidateId, accept) {
    const endpoint = accept ? "memory/candidates/accept" : "memory/candidates/reject";
    hostCall(endpoint, { candidateId }).then(() => load()).catch((cause) => {
      setError(cause instanceof Error ? cause.message : String(cause));
    });
  }
  return (0, import_react.createElement)(
    "div",
    { className: "bm-overlay", role: "dialog", "aria-label": isZh ? "\u5206\u5C42\u8BB0\u5FC6" : "Layered Memory" },
    (0, import_react.createElement)(
      "div",
      { className: "bm-panel" },
      (0, import_react.createElement)(
        "div",
        { className: "bm-panel__header" },
        (0, import_react.createElement)("h2", null, isZh ? "\u5206\u5C42\u8BB0\u5FC6" : "Layered Memory"),
        (0, import_react.createElement)(
          "button",
          { type: "button", className: "bm-close", onClick: onClose, "aria-label": isZh ? "\u5173\u95ED" : "Close" },
          "\xD7"
        )
      ),
      (0, import_react.createElement)(
        "div",
        { className: "bm-tabs" },
        (0, import_react.createElement)(
          "button",
          {
            type: "button",
            className: view === "memories" ? "bm-tab bm-tab--active" : "bm-tab",
            onClick: () => setView("memories")
          },
          isZh ? "\u5DF2\u4FDD\u5B58\u8BB0\u5FC6" : "Saved Memories"
        ),
        (0, import_react.createElement)(
          "button",
          {
            type: "button",
            className: view === "candidates" ? "bm-tab bm-tab--active" : "bm-tab",
            onClick: () => setView("candidates")
          },
          isZh ? `\u8BB0\u5FC6\u5019\u9009 (${candidates.length})` : `Candidates (${candidates.length})`
        )
      ),
      (0, import_react.createElement)(
        "div",
        { className: "bm-status-row" },
        healthy === null ? (0, import_react.createElement)("span", { className: "bm-status bm-status--pending" }, isZh ? "\u68C0\u67E5\u670D\u52A1\u2026" : "Checking service\u2026") : healthy ? (0, import_react.createElement)(
          "span",
          { className: "bm-status bm-status--ok" },
          isZh ? "Butler \u8BB0\u5FC6\u670D\u52A1\u5728\u7EBF" : "Butler memory service online"
        ) : (0, import_react.createElement)(
          "span",
          { className: "bm-status bm-status--down" },
          isZh ? "\u8BB0\u5FC6\u670D\u52A1\u79BB\u7EBF" : "Memory service offline"
        ),
        healthy === false ? (0, import_react.createElement)(
          "button",
          {
            type: "button",
            className: "bm-action bm-action--guide",
            onClick: () => setShowGuide((value) => !value)
          },
          showGuide ? isZh ? "\u6536\u8D77\u5B89\u88C5\u6307\u5F15" : "Hide setup guide" : isZh ? "\u67E5\u770B\u5B89\u88C5\u6307\u5F15" : "Show setup guide"
        ) : null
      ),
      showGuide && healthy === false ? (0, import_react.createElement)(
        "div",
        { className: "bm-guide" },
        (0, import_react.createElement)("div", { className: "bm-guide__step" }, isZh ? "1. \u5B89\u88C5\u5E76\u914D\u7F6E MCP \u670D\u52A1\u5668\uFF1A" : "1. Install the MCP server:"),
        (0, import_react.createElement)("code", { className: "bm-guide__code" }, "pip install butler-memory-mcp"),
        (0, import_react.createElement)("div", { className: "bm-guide__step" }, isZh ? "2. \u914D\u7F6E\u73AF\u5883\uFF08\u4E09\u9009\u4E00\u4F4D\u7F6E\u5747\u53EF\uFF09\uFF1A" : "2. Configure environment (choose one location):"),
        (0, import_react.createElement)(
          "code",
          { className: "bm-guide__code" },
          isZh ? "cp .env.example ~/.config/butler-memory-mcp/.env  # \u586B DATABASE_URL / USER_ID / DEVICE_ID" : "cp .env.example ~/.config/butler-memory-mcp/.env  # set DATABASE_URL / USER_ID / DEVICE_ID"
        ),
        (0, import_react.createElement)("div", { className: "bm-guide__step" }, isZh ? "3. \u6CE8\u518C\u6865\u8BBE\u5907\uFF08\u53EA\u9700\u4E00\u6B21\uFF09\uFF1A" : "3. Register the bridge device (once):"),
        (0, import_react.createElement)(
          "code",
          { className: "bm-guide__code" },
          "ai-butler-admin add-device --user-id <USER_UUID> --device-name dsh-agent --device-kind agent --scope memory:read --scope memory:write"
        ),
        (0, import_react.createElement)("div", { className: "bm-guide__step" }, isZh ? "4. \u542F\u52A8\u9762\u677F\u670D\u52A1\uFF1A" : "4. Start the panel service:"),
        (0, import_react.createElement)(
          "code",
          { className: "bm-guide__code" },
          "ai-butler-memory-mcp --transport http"
        ),
        (0, import_react.createElement)(
          "div",
          { className: "bm-guide__note" },
          isZh ? "\u672C\u9762\u677F\u4E0D\u4F1A\u4EE3\u4F60\u6267\u884C\u5B89\u88C5\u6216\u4FEE\u6539\u914D\u7F6E\u2014\u2014Secret \u4E0E\u8BBE\u5907\u6CE8\u518C\u5F52\u4F60\u6240\u6709\u3002" : "This panel will not install packages or modify config for you \u2014 secrets and device registration remain yours."
        )
      ) : null,
      error ? (0, import_react.createElement)("div", { className: "bm-error" }, error) : null,
      view === "memories" ? (0, import_react.createElement)(
        "div",
        { className: "bm-scroll" },
        (0, import_react.createElement)(
          "label",
          { className: "bm-toggle" },
          (0, import_react.createElement)("input", {
            type: "checkbox",
            checked: includeArchived,
            onChange: (event) => setIncludeArchived(event.target.checked)
          }),
          isZh ? "\u663E\u793A\u5DF2\u5F52\u6863" : "Show archived"
        ),
        memories.length === 0 ? (0, import_react.createElement)("p", { className: "bm-empty" }, isZh ? "\u5C1A\u672A\u8BFB\u53D6\u8BB0\u5FC6\u3002" : "No memories loaded yet.") : memories.map(
          (memory) => (0, import_react.createElement)(MemoryRow, {
            key: memory.memory_id,
            memory,
            isZh,
            onOpen: () => openDetail(memory)
          })
        ),
        expanded ? (0, import_react.createElement)(
          "div",
          { className: "bm-detail" },
          (0, import_react.createElement)(
            "div",
            { className: "bm-detail__meta" },
            `#${shortId(expanded.memory_id)} \xB7 revision ${expanded.revision} \xB7 ${sensitivityLabels[expanded.sensitivity] ?? expanded.sensitivity}`
          ),
          (0, import_react.createElement)("p", null, expanded.content),
          (0, import_react.createElement)("div", { className: "bm-detail__sub" }, isZh ? "\u4FEE\u8BA2\u5386\u53F2" : "Revision History"),
          revisions === null ? (0, import_react.createElement)("div", { className: "bm-item__meta" }, isZh ? "\u8BFB\u53D6\u4E2D\u2026" : "Loading\u2026") : revisions.map(
            (revision) => (0, import_react.createElement)(
              "div",
              { key: revision.revision, className: "bm-revision" },
              (0, import_react.createElement)(
                "span",
                { className: "bm-revision__badge" },
                `r${revision.revision}`
              ),
              (0, import_react.createElement)(
                "span",
                { className: "bm-revision__body" },
                revision.reason
              ),
              (0, import_react.createElement)(
                "span",
                { className: "bm-revision__meta" },
                `${revision.created_at.slice(0, 16).replace("T", " ")} \xB7 ${revision.actor_device_id ? `${isZh ? "\u8BBE\u5907 " : "Device "}${shortId(revision.actor_device_id)}` : isZh ? "\u7CFB\u7EDF" : "System"}`
              )
            )
          ),
          (0, import_react.createElement)(
            "button",
            {
              type: "button",
              className: "bm-action",
              onClick: () => {
                setExpanded(null);
                setRevisions(null);
              }
            },
            isZh ? "\u6536\u8D77" : "Collapse"
          )
        ) : null
      ) : (0, import_react.createElement)(
        "div",
        { className: "bm-scroll" },
        candidates.length === 0 ? (0, import_react.createElement)(
          "p",
          { className: "bm-empty" },
          isZh ? "\u6CA1\u6709\u5F85\u51B3\u5B9A\u7684\u5019\u9009\u3002\u63A8\u65AD\u4E8B\u5B9E\u4E0D\u4F1A\u9759\u9ED8\u6210\u4E3A\u957F\u671F\u8BB0\u5FC6\u3002" : "No pending candidates. Inferred facts never become long-term memories silently."
        ) : candidates.map(
          (candidate) => (0, import_react.createElement)(CandidateRow, {
            key: candidate.candidate_id,
            candidate,
            isZh,
            onDecision: decide
          })
        )
      ),
      (0, import_react.createElement)(
        "div",
        { className: "bm-footer" },
        (0, import_react.createElement)(
          "button",
          { type: "button", className: "bm-action", onClick: load },
          isZh ? "\u5237\u65B0" : "Refresh"
        ),
        (0, import_react.createElement)("span", { className: "bm-note" }, isZh ? "\u6570\u636E\u6765\u81EA\u672C\u5730 Butler \u8BB0\u5FC6\u670D\u52A1" : "Data from local Butler memory service")
      )
    )
  );
}

// client/src/index.tsx
function useIsZh(locale) {
  const active = (0, import_react2.useSyncExternalStore)(
    (listener) => locale?.subscribe ? locale.subscribe(listener) : () => void 0,
    () => locale?.getSnapshot?.()?.active ?? "zh",
    () => locale?.getSnapshot?.()?.active ?? "zh"
  );
  return active.startsWith("zh");
}
var name = "dsh-butler-memory-panel";
var inject = ["connection", "slots"];
function MemoryButton({ locale }) {
  const isZh = useIsZh(locale);
  const [open, setOpen] = (0, import_react2.useState)(false);
  return (0, import_react2.createElement)(
    "span",
    null,
    (0, import_react2.createElement)(
      "button",
      {
        type: "button",
        className: "bm-trigger",
        title: isZh ? "\u67E5\u770B\u957F\u671F\u8BB0\u5FC6" : "View long-term memory",
        onClick: () => setOpen((value) => !value)
      },
      isZh ? "\u8BB0\u5FC6" : "Memory"
    ),
    open ? (0, import_react2.createElement)(MemoryPanel, { onClose: () => setOpen(false), isZh }) : null
  );
}
function apply(ctx) {
  setRpc(ctx.connection.rpc);
  installStyles();
  const getLocale = () => {
    try {
      const getter = ctx.get;
      return typeof getter === "function" ? getter.call(ctx, "locale") : void 0;
    } catch {
      return void 0;
    }
  };
  ctx.slots.inject(
    "conversation.session.header.actions",
    () => ctx.slots.register(
      {
        name: "conversation.session.header.actions",
        id: "butler-memory",
        order: 30
      },
      () => (0, import_react2.createElement)(MemoryButton, { locale: getLocale() })
    )
  );
}
function installStyles() {
  if (typeof document === "undefined" || document.getElementById("bm-memory-styles")) {
    return;
  }
  const style = document.createElement("style");
  style.id = "bm-memory-styles";
  style.textContent = `
    .bm-trigger{min-height:28px;padding:0 8px;border:0;background:0;border-radius:6px;
      color:var(--dsw-alias-label-tertiary,#9a9ba1);font-size:13px;line-height:28px;cursor:pointer;}
    .bm-trigger:hover{color:var(--dsw-alias-label-secondary,#c9cad0);
      background:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.08));}
    .bm-overlay{position:fixed;inset:0;background:var(--dsw-alias-bg-mask-1,rgba(0,0,0,.55));display:flex;
      align-items:flex-start;justify-content:flex-end;z-index:1000;padding:48px 24px 24px;}
    .bm-panel{width:400px;max-width:100%;max-height:78vh;display:flex;flex-direction:column;
      overflow:hidden;border-radius:12px;border:1px solid var(--dsw-alias-border-l2,#33353a);
      background:var(--dsw-specific-menu,var(--dsw-alias-bg-overlay,#1f2023));
      color:var(--dsw-alias-label-primary,#e8e8ea);font-size:13px;
      box-shadow:0 12px 32px rgba(0,0,0,.4);}
    .bm-panel__header{display:flex;justify-content:space-between;align-items:center;padding:14px 16px 10px;}
    .bm-panel__header h2{margin:0;font-size:15px;font-weight:600;
      color:var(--dsw-alias-label-primary,#e8e8ea);}
    .bm-close{border:none;background:none;color:var(--dsw-alias-label-tertiary,#9a9ba1);
      font-size:20px;line-height:1;cursor:pointer;padding:2px 6px;border-radius:6px;}
    .bm-close:hover{color:var(--dsw-alias-label-primary,#e8e8ea);
      background:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.08));}
    .bm-tabs{display:flex;gap:4px;margin:0 16px 10px;
      border-bottom:1px solid var(--dsw-alias-border-l2,#33353a);}
    .bm-tab{border:none;background:none;color:var(--dsw-alias-label-tertiary,#9a9ba1);
      padding:6px 12px;font-size:13px;cursor:pointer;border-bottom:2px solid transparent;margin-bottom:-1px;}
    .bm-tab:hover{color:var(--dsw-alias-label-secondary,#c9cad0);}
    .bm-tab--active{color:var(--dsw-alias-label-primary,#e8e8ea);font-weight:500;
      border-bottom-color:var(--dsw-alias-brand-primary,#4f7cff);}
    .bm-scroll{overflow-y:auto;padding:0 16px 12px;display:flex;flex-direction:column;gap:8px;}
    .bm-item{border:1px solid var(--dsw-alias-border-l2,#33353a);border-radius:8px;padding:10px 12px;
      background:var(--dsw-alias-bg-layer-1,transparent);}
    .bm-item:hover{border-color:var(--dsw-alias-border-l3,#4a4c53);}
    .bm-item__main{border:none;background:none;text-align:left;cursor:pointer;width:100%;padding:0;
      color:inherit;font:inherit;}
    .bm-item__title{display:flex;gap:6px;align-items:center;flex-wrap:wrap;font-weight:500;
      color:var(--dsw-alias-label-primary,#e8e8ea);}
    .bm-item__meta{color:var(--dsw-alias-label-caption,#8b8d94);font-size:11px;margin-top:5px;
      font-family:var(--dsw-font-mono,ui-monospace,monospace);}
    .bm-item__actions{display:flex;gap:8px;margin-top:8px;}
    .bm-badge{border-radius:999px;padding:1px 8px;font-size:11px;line-height:16px;
      color:var(--dsw-alias-label-secondary,#c9cad0);
      background:var(--dsw-alias-bg-layer-2,rgba(255,255,255,.06));
      border:1px solid var(--dsw-alias-border-l2,#33353a);}
    .bm-badge--archived{color:var(--dsw-alias-label-tertiary,#9a9ba1);}
    .bm-action{border:1px solid var(--dsw-alias-border-l2,#33353a);border-radius:6px;
      background:var(--dsw-alias-button-tool-bar-fill,transparent);
      color:var(--dsw-alias-label-primary,#e8e8ea);padding:4px 12px;cursor:pointer;font-size:12px;}
    .bm-action:hover{background:var(--dsw-alias-button-tool-bar-hover,rgba(255,255,255,.08));}
    .bm-action--accept{color:var(--dsw-alias-brand-text,#8ab4ff);}
    .bm-action--accept:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.08));}
    .bm-action--reject:hover{background:var(--dsw-alias-interactive-bg-hover-danger,rgba(232,93,84,.16));}
    .bm-error{color:var(--dsw-alias-label-primary,#e8e8ea);font-size:12px;border-radius:8px;
      background:var(--dsw-alias-interactive-bg-hover-danger,rgba(232,93,84,.16));
      border:1px solid rgba(232,93,84,.35);padding:8px 12px;margin:0 16px 10px;}
    .bm-empty{color:var(--dsw-alias-label-tertiary,#9a9ba1);text-align:center;margin:20px 0;font-size:12px;}
    .bm-toggle{display:flex;align-items:center;gap:6px;color:var(--dsw-alias-label-secondary,#c9cad0);
      font-size:12px;cursor:pointer;padding:4px 2px;user-select:none;}
    .bm-toggle input{accent-color:var(--dsw-alias-brand-primary,#4f7cff);}
    .bm-detail{margin-top:8px;background:var(--dsw-alias-bg-layer-2,rgba(255,255,255,.06));
      border-radius:8px;padding:10px 12px;color:var(--dsw-alias-label-secondary,#c9cad0);
      white-space:pre-wrap;font-size:12px;line-height:1.6;}
    .bm-detail__meta{color:var(--dsw-alias-label-caption,#8b8d94);font-size:11px;
      font-family:var(--dsw-font-mono,ui-monospace,monospace);margin-bottom:6px;white-space:normal;}
    .bm-detail__sub{color:var(--dsw-alias-label-tertiary,#9a9ba1);font-size:11px;
      margin:10px 0 6px;white-space:normal;}
    .bm-revision{display:flex;gap:8px;align-items:baseline;padding:4px 0;white-space:normal;
      border-top:1px dashed var(--dsw-alias-border-l2,#33353a);}
    .bm-revision__badge{flex:none;color:var(--dsw-alias-brand-text,#8ab4ff);
      font-family:var(--dsw-font-mono,ui-monospace,monospace);font-size:11px;}
    .bm-revision__body{flex:1;color:var(--dsw-alias-label-secondary,#c9cad0);white-space:normal;}
    .bm-revision__meta{flex:none;color:var(--dsw-alias-label-caption,#8b8d94);font-size:10px;
      font-family:var(--dsw-font-mono,ui-monospace,monospace);white-space:normal;}
    .bm-status-row{display:flex;align-items:center;gap:10px;margin:0 16px 10px;}
    .bm-status{font-size:12px;display:inline-flex;align-items:center;gap:6px;}
    .bm-status::before{content:"";width:7px;height:7px;border-radius:50%;display:inline-block;}
    .bm-status--pending::before{background:var(--dsw-alias-label-tertiary,#9a9ba1);}
    .bm-status--ok{color:var(--dsw-alias-label-secondary,#c9cad0);}
    .bm-status--ok::before{background:#4cc38a;}
    .bm-status--down{color:var(--dsw-alias-label-secondary,#c9cad0);}
    .bm-status--down::before{background:#e8605c;}
    .bm-action--guide{font-size:11px;padding:2px 10px;}
    .bm-guide{margin:0 16px 10px;border:1px solid var(--dsw-alias-border-l2,#33353a);
      border-radius:8px;padding:10px 12px;background:var(--dsw-alias-bg-layer-1,transparent);
      display:flex;flex-direction:column;gap:6px;}
    .bm-guide__step{color:var(--dsw-alias-label-secondary,#c9cad0);font-size:12px;}
    .bm-guide__code{display:block;color:var(--dsw-alias-label-primary,#e8e8ea);font-size:11px;
      font-family:var(--dsw-font-mono,ui-monospace,monospace);background:var(--dsw-alias-bg-layer-2,rgba(255,255,255,.06));
      border-radius:6px;padding:6px 8px;white-space:pre-wrap;word-break:break-all;}
    .bm-guide__note{color:var(--dsw-alias-label-caption,#8b8d94);font-size:11px;}
    .bm-footer{display:flex;justify-content:space-between;align-items:center;padding:10px 16px;
      border-top:1px solid var(--dsw-alias-border-l2,#33353a);}
    .bm-note{color:var(--dsw-alias-label-caption,#8b8d94);font-size:11px;}
  `;
  document.head.append(style);
}
return module.exports; } });
