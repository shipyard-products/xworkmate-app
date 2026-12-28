






























import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";

export const PKG_NAME = "dsh-session-hub-router";


export const DOC_VERSION = 1;


export const MAX_TASK_ROUTES = 64;


export const MAX_ALLOWED = 64;


export const MAX_KEYWORD_LEN = 120;


export const MAX_MAIN_MODEL_NOTE_LEN = 500;























export function resolveDshHome() {
  const fromEnv = process.env.DSH_HOME;
  if (typeof fromEnv === "string" && fromEnv.trim() !== "") {
    return { home: path.resolve(fromEnv.trim()), source: "env:DSH_HOME" };
  }

  const official = path.join(os.homedir(), ".dsh");
  try {
    if (fs.statSync(official).isDirectory()) {
      return { home: official, source: "default:official-home" };
    }
  } catch {

  }
  const appData = process.env.APPDATA || process.env.HOME || os.homedir();
  if (appData) {
    return { home: path.join(appData, "DSH Integrated", "dsh-home"), source: "legacy:integrated" };
  }

  return { home: official, source: "fallback:homedir" };
}



















export function normalizeSessionId(raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  const id = trimmed.replace(/^session-(?=[0-9a-zA-Z])/, "");
  return !id || id.length > 200 || Object.hasOwn(Object.prototype, id) ? null : id;
}






export function resolvePaths(dataDir) {
  if (typeof dataDir === "string" && dataDir.trim() !== "") {
    const dir = path.resolve(dataDir.trim());
    return {
      home: "(显式指定)",
      source: "config:dataDir",
      dir,
      file: path.join(dir, "routes.json"),
      bak: path.join(dir, "routes.json.bak"),
      tmp: path.join(dir, "routes.json.tmp"),
    };
  }
  const { home, source } = resolveDshHome();
  const dir = path.join(home, "plugin-data", PKG_NAME);
  return {
    home,
    source,
    dir,
    file: path.join(dir, "routes.json"),
    bak: path.join(dir, "routes.json.bak"),
    tmp: path.join(dir, "routes.json.tmp"),
  };
}





function str(v, max) {
  if (typeof v !== "string") return "";
  const s = v.trim();
  if (s === "") return "";
  return max !== undefined && s.length > max ? s.slice(0, max) : s;
}







export function normalizeModel(v) {
  if (v === null || typeof v !== "object") return null;
  const provider = str(v.provider, 200);
  const model = str(v.model, 300);
  if (provider === "" || model === "") return null;
  const effort = str(v.reasoningEffort, 60);
  return effort === "" ? { provider, model } : { provider, model, reasoningEffort: effort };
}


function normalizeTaskRoute(v, warnings, where) {
  if (v === null || typeof v !== "object") {
    warnings.push(where + "：不是一个对象，已丢弃");
    return null;
  }
  const task = str(v.task, MAX_KEYWORD_LEN * 4);
  if (task === "") {
    warnings.push(where + "：task（任务关键词）为空，已丢弃");
    return null;
  }
  const model = normalizeModel(v);
  if (model === null) {
    warnings.push(where + "：provider/model 必须同时填且非空，已丢弃（task=" + task + "）");
    return null;
  }
  const notes = str(v.notes, 300);
  return { task, ...model, ...(notes === "" ? {} : { notes }) };
}

function normalizeSession(v, warnings, sid) {
  const out = { updatedAt: typeof v?.updatedAt === "string" ? v.updatedAt : null };




  out.allowSelfSubagent = v?.allowSelfSubagent === false ? false : true;

  out.mainModelNote = str(v?.mainModelNote, MAX_MAIN_MODEL_NOTE_LEN);








  const hasAllowed = v !== null && typeof v === "object" && Object.prototype.hasOwnProperty.call(v, "allowedSubagents");
  const rawAllowed = v?.allowedSubagents;
  if (!hasAllowed || rawAllowed === undefined || rawAllowed === null) {
    out.allowedSubagents = null;
  } else if (!Array.isArray(rawAllowed)) {
    warnings.push(sid + "：allowedSubagents 不是数组，已按「未设置」处理");
    out.allowedSubagents = null;
  } else {
    const list = [];
    const seen = new Set();
    for (let i = 0; i < rawAllowed.length; i++) {
      if (list.length >= MAX_ALLOWED) {
        warnings.push(sid + "：allowedSubagents 超过 " + MAX_ALLOWED + " 条，多余的已丢弃");
        break;
      }
      const m = normalizeModel(rawAllowed[i]);
      if (m === null) {
        warnings.push(sid + "：allowedSubagents[" + i + "] 的 provider/model 必须同时填且非空，已丢弃");
        continue;
      }
      const key = m.provider + "\u0000" + m.model;
      if (seen.has(key)) continue;
      seen.add(key);
      list.push(m);
    }
    out.allowedSubagents = list;
  }


  const rawTasks = v?.taskRoutes;
  if (!Array.isArray(rawTasks)) {
    out.taskRoutes = [];
  } else {
    const list = [];
    for (let i = 0; i < rawTasks.length; i++) {
      if (list.length >= MAX_TASK_ROUTES) {
        warnings.push(sid + "：taskRoutes 超过 " + MAX_TASK_ROUTES + " 条，多余的已丢弃");
        break;
      }
      const r = normalizeTaskRoute(rawTasks[i], warnings, sid + "：taskRoutes[" + i + "]");
      if (r === null) continue;

      if (list.some((x) => x.task.toLowerCase() === r.task.toLowerCase())) {
        warnings.push(sid + "：taskRoutes 里关键词「" + r.task + "」重复，只保留第一条");
        continue;
      }
      list.push(r);
    }
    out.taskRoutes = list;
  }

  return out;
}


function isEmptyConfig(s) {
  return s.allowedSubagents === null && !s.taskRoutes.length && s.allowSelfSubagent && !s.mainModelNote;
}






export function normalizeDoc(raw) {
  const warnings = [];
  const sessions = {};
  const src = raw !== null && typeof raw === "object" && raw.sessions !== null && typeof raw.sessions === "object" && !Array.isArray(raw.sessions)
    ? raw.sessions
    : {};
  if (raw !== null && typeof raw === "object" && raw.sessions !== undefined && (typeof raw.sessions !== "object" || Array.isArray(raw.sessions))) {
    warnings.push("sessions 不是一个对象，已整体忽略");
  }
  for (const rawSid of Object.keys(src)) {
    if (typeof rawSid !== "string" || rawSid.trim() === "") continue;


    const sid = normalizeSessionId(rawSid);
    if (!sid) { warnings.push("忽略无效会话键"); continue; }
    const s = normalizeSession(src[rawSid], warnings, sid);

    if (isEmptyConfig(s)) continue;
    if (sessions[sid] !== undefined && sid !== rawSid) {
      warnings.push(sid + "：同一个会话同时存在带/不带 `session-` 前缀的两条记录，已合并（后者覆盖前者）");
    }
    sessions[sid] = s;
  }

  const templates = {};
  const rawTpls = raw !== null && typeof raw === "object" ? raw.templates : undefined;
  if (rawTpls !== undefined && (rawTpls === null || typeof rawTpls !== "object" || Array.isArray(rawTpls))) {
    warnings.push("templates 不是一个对象，已整体忽略");
  } else if (rawTpls !== undefined && rawTpls !== null) {
    for (const tid of Object.keys(rawTpls)) {
      if (typeof tid !== "string" || tid.trim() === "" || Object.hasOwn(Object.prototype, tid)) continue;
      const t = rawTpls[tid];
      if (t === null || typeof t !== "object") continue;
      const name = typeof t.name === "string" ? t.name.trim() : "";
      if (name === "") {
        warnings.push("模板 " + tid + " 没有名字，已丢弃");
        continue;
      }
      const s = normalizeSession(t, warnings, "模板 " + tid);
      templates[tid] = {
        id: tid,
        name,
        allowedSubagents: s.allowedSubagents,
        taskRoutes: s.taskRoutes,
        allowSelfSubagent: s.allowSelfSubagent,
        mainModelNote: s.mainModelNote,
        createdAt: typeof t.createdAt === "string" ? t.createdAt : null,
        updatedAt: typeof t.updatedAt === "string" ? t.updatedAt : null,
      };
    }
  }


  const rawDefault = raw !== null && typeof raw === "object" ? raw.defaultTemplateId : undefined;
  let defaultTemplateId;
  if (typeof rawDefault === "string" && rawDefault !== "" && Object.hasOwn(templates, rawDefault)) {
    defaultTemplateId = rawDefault;
  } else if (typeof rawDefault === "string" && rawDefault !== "") {
    warnings.push("defaultTemplateId 指向不存在的模板「" + rawDefault + "」，已忽略");
  }

  return {
    doc: {
      version: DOC_VERSION,
      sessions,
      templates,
      ...(defaultTemplateId === undefined ? {} : { defaultTemplateId }),
    },
    warnings,
  };
}












export function readRoutes(paths) {
  let text = "";
  let bytes = 0;
  try {
    const st = fs.statSync(paths.file);
    bytes = st.size;
    text = fs.readFileSync(paths.file, "utf8");
  } catch (e) {
    if (e && e.code === "ENOENT") {
      return { doc: { version: DOC_VERSION, sessions: {} }, warnings: [], exists: false, error: null, bytes: 0 };
    }
    return {
      doc: { version: DOC_VERSION, sessions: {} },
      warnings: [],
      exists: false,
      error: "读不到路由表：" + String((e && e.message) || e),
      bytes: 0,
    };
  }
  let raw;
  try {
    raw = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch (e) {
    return {
      doc: { version: DOC_VERSION, sessions: {} },
      warnings: [],
      exists: true,
      error: "路由表不是合法 JSON（已按空表处理，原文件**没有被改动**）：" + String((e && e.message) || e),
      bytes,
    };
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { doc: { version: DOC_VERSION, sessions: {} }, warnings: [], exists: true, error: "路由表应为 JSON 对象，请先修复文件", bytes };
  }
  const { doc, warnings } = normalizeDoc(raw);
  const ver = raw !== null && typeof raw === "object" ? raw.version : undefined;
  if (ver !== undefined && ver !== DOC_VERSION) {
    warnings.push("路由表的 version 是 " + String(ver) + "，本插件当前认 " + DOC_VERSION + "（已按当前结构尽力解读）");
  }
  return { doc, warnings, exists: true, error: null, bytes };
}







export function writeRoutes(paths, rawDoc) {
  const { doc, warnings } = normalizeDoc(rawDoc);
  try {
    fs.mkdirSync(paths.dir, { recursive: true });
  } catch (e) {
    return { ok: false, error: "建不了数据目录 " + paths.dir + "：" + String((e && e.message) || e), warnings, bytes: 0 };
  }
  const payload = JSON.stringify({ ...doc, updatedAt: new Date().toISOString() }, null, 2) + "\n";
  try {
    fs.writeFileSync(paths.tmp, payload, "utf8");

    if (fs.existsSync(paths.file)) {
      try {
        fs.copyFileSync(paths.file, paths.bak);
      } catch {

      }
    }
    fs.renameSync(paths.tmp, paths.file);
  } catch (e) {
    try {
      fs.rmSync(paths.tmp, { force: true });
    } catch {

    }
    return { ok: false, error: "写路由表失败：" + String((e && e.message) || e), warnings, bytes: 0 };
  }
  return { ok: true, error: null, warnings, bytes: Buffer.byteLength(payload, "utf8") };
}


export function probeWritable(dir) {
  const probe = path.join(dir, ".dsh-session-hub-router-write-test");
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(probe, "ok", "utf8");
    fs.unlinkSync(probe);
    return { ok: true, error: null };
  } catch (e) {
    try {
      fs.rmSync(probe, { force: true });
    } catch {

    }
    return { ok: false, error: String((e && e.message) || e) };
  }
}






export function routeKey(provider, model) {
  return String(provider) + "/" + String(model);
}





export function keywordsOf(task) {
  return String(task)
    .split(/[\s,，、;；|]+/u)
    .map((s) => s.trim().toLowerCase())
    .filter((s) => s !== "");
}














export function pickRoute(taskRoutes, hint) {
  if (!Array.isArray(taskRoutes) || taskRoutes.length === 0) return null;
  const text = String(hint === undefined || hint === null ? "" : hint).trim();
  if (text === "") return null;
  const lower = text.toLowerCase();

  for (const r of taskRoutes) {
    if (r.task.trim().toLowerCase() === lower) {
      return { route: r, matched: r.task, reason: "整串相等" };
    }
  }

  let best = null;
  let bestLen = -1;
  for (const r of taskRoutes) {
    for (const kw of keywordsOf(r.task)) {
      if (kw === "*") continue;
      if (kw.length > bestLen && lower.includes(kw)) {
        best = r;
        bestLen = kw.length;
      }
    }
  }
  if (best !== null) return { route: best, matched: best.task, reason: "关键词命中" };

  for (const r of taskRoutes) {
    if (keywordsOf(r.task).includes("*")) return { route: r, matched: "*", reason: "兜底" };
  }
  return null;
}







export function renderRouteTable(session, opts = {}) {
  const toolName = str(opts.toolName) || "delegate";
  const allowed = Array.isArray(session?.allowedSubagents) ? session.allowedSubagents : null;
  const lines = [`子代理路由（\`${toolName}\`）：即使没有路由也禁止自动自派或默认继承主模型，禁止用原生 subagent / subagent_fork 无参派发（省略模型选择）。`];
  if (allowed?.length === 0) {
    lines.push("本会话白名单为空，禁止派发任何子代理，包括主模型同款。请自行完成任务。");
    return lines.join("\n");
  }

  const main = normalizeModel(opts.mainModel);
  const same = (a, b) => a?.provider === b.provider && a?.model === b.model;
  const inList = m => !allowed || allowed.some(a => same(a, m));
  const canReuse = session?.allowSelfSubagent !== false;
  const tasks = Array.isArray(session?.taskRoutes) ? session.taskRoutes : [];
  const routes = tasks.filter(r => inList(r) && (canReuse || !same(main, r)));
  const candidates = [];
  for (const m of allowed ?? [...routes, main]) {
    if (!m || (!canReuse && same(main, m)) || candidates.some(c => same(c, m))) continue;
    candidates.push(m);
  }

  lines.push(`先按用户说明权衡任务质量、成本、速度，选择合适的模型。优先用 \`${toolName}\`，每次派发都要显式传 provider + model，选择主模型同款也不例外。`);
  lines.push(`每次独立决定 reasoning_effort，同一模型可按任务选不同档位，每次调用单独传参。路由强度仅作缺省值，显式传参优先。档位未知时先用 \`${toolName}\` 传 inspect_only=true、provider、model、task 和 prompt="check efforts"，仅查档位不启动队友。正式派发时去掉 inspect_only。仍未知可用 \`list_subagent_models\`（若可用）核实确切 ID，不要猜测或自行映射档位。没有可选档位时不传该参数。`);
  if (!canReuse) {
    lines.push("禁止复用主模型，即使白名单或路由中包含它。");
  } else if (main && !inList(main)) {
    lines.push("主模型不在白名单内，不可复用。");
  } else {
    const note = str(session?.mainModelNote, MAX_MAIN_MODEL_NOTE_LEN);
    const identity = main ? `（${routeKey(main.provider, main.model)}）` : "（请先确认 provider + model）";
    lines.push(`允许将主对话当前模型${identity}作为候选，但仍须满足白名单。` + (note ? "用户对该主模型的说明：" + JSON.stringify(note) : ""));
  }
  if (allowed && !candidates.length) {
    lines.push("白名单中没有可用候选，禁止派发任何子代理。");
    return lines.join("\n");
  }
  lines.push(allowed ? "仅可选择下列白名单候选：" : "未设置白名单，插件不另限模型。请核实可用模型，不要只因没有其他路由就选主模型。");
  const models = Array.isArray(opts.models) ? opts.models : [];
  for (const m of candidates) {
    const info = models.find(item => same(item, m));
    const raw = info?.efforts;
    let detail = "档位未知";
    if (info?.effortKnown !== false && Array.isArray(raw)) {
      const efforts = [...new Set(raw.map(e => str(e)).filter(Boolean))];
      if (efforts.length) detail = "支持档位：" + efforts.join("、");
      else if (info.effortKnown && !raw.length) detail = "不支持可选档位，不传 reasoning_effort";
    }
    lines.push(`- ${routeKey(m.provider, m.model)}${same(main, m) ? "（主模型）" : ""}；${detail}`);
  }
  if (routes.length) lines.push("用户配置的任务路由：");
  for (const r of routes) {
    lines.push(`- ${r.task} → ${routeKey(r.provider, r.model)}` +
      (r.reasoningEffort ? "（缺省强度：" + r.reasoningEffort + "）" : "") + (r.notes ? " — " + r.notes : ""));
  }
  return lines.join("\n");
}

















export function emptyTemplates() {
  return {};
}


function templateView(t) {
  return {
    id: t.id,
    name: t.name,
    allowedSubagents: Array.isArray(t.allowedSubagents) ? t.allowedSubagents : null,
    taskRoutes: Array.isArray(t.taskRoutes) ? t.taskRoutes : [],
    allowSelfSubagent: t.allowSelfSubagent !== false,
    mainModelNote: str(t.mainModelNote, MAX_MAIN_MODEL_NOTE_LEN),
    createdAt: t.createdAt ?? null,
    updatedAt: t.updatedAt ?? null,
  };
}


export function listTemplates(doc) {
  const all = doc?.templates !== null && typeof doc?.templates === "object" && !Array.isArray(doc.templates)
    ? doc.templates
    : {};
  return Object.values(all)
    .filter((t) => t && typeof t.id === "string")
    .sort((a, b) => String(b.updatedAt ?? "").localeCompare(String(a.updatedAt ?? "")))
    .map(templateView);
}


export function getTemplate(doc, id) {
  if (typeof id !== "string" || id === "") return null;
  const all = doc?.templates;
  if (all === null || typeof all !== "object" || Array.isArray(all)) return null;
  const t = all[id];
  if (!t || typeof t.id !== "string") return null;
  return templateView(t);
}


export function defaultTemplateOf(doc) {
  const id = doc?.defaultTemplateId;
  if (typeof id !== "string" || id === "") return null;
  return getTemplate(doc, id);
}





export function upsertTemplate(doc, input) {
  const name = typeof input?.name === "string" ? input.name.trim() : "";
  if (name === "") return { ok: false, error: "模板名不能为空" };
  if (name.length > 60) return { ok: false, error: "模板名太长（上限 60 字）" };

  const warnings = [];

  const norm = normalizeSession(input, warnings, "模板「" + name + "」");
  if (isEmptyConfig(norm)) {
    return { ok: false, error: "模板是空的，请设置白名单、任务路由或主模型复用选项" };
  }

  const now = new Date().toISOString();
  const id = typeof input?.id === "string" && input.id !== "" ? input.id : `tpl-${randomUUID()}`;
  if (!id.trim() || Object.hasOwn(Object.prototype, id)) return { ok: false, error: "模板 id 无效" };
  const next = JSON.parse(JSON.stringify(doc ?? {}));
  if (next.templates === null || typeof next.templates !== "object" || Array.isArray(next.templates)) next.templates = {};
  const existing = next.templates[id];

  next.templates[id] = {
    id,
    name,
    allowedSubagents: norm.allowedSubagents,
    taskRoutes: norm.taskRoutes,
    allowSelfSubagent: norm.allowSelfSubagent,
    mainModelNote: norm.mainModelNote,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };
  return { ok: true, doc: next, template: getTemplate(next, id), warnings };
}


export function removeTemplate(doc, id) {
  if (typeof id !== "string" || id === "") return { ok: false, error: "缺少 id" };
  const next = JSON.parse(JSON.stringify(doc ?? {}));
  if (next.templates === null || typeof next.templates !== "object" || !Object.hasOwn(next.templates, id)) {
    return { ok: false, error: "模板不存在" };
  }
  delete next.templates[id];
  if (next.defaultTemplateId === id) delete next.defaultTemplateId;
  return { ok: true, doc: next };
}


export function setDefaultTemplate(doc, id) {
  const next = JSON.parse(JSON.stringify(doc ?? {}));
  if (id === null || id === undefined || id === "") {
    delete next.defaultTemplateId;
    return { ok: true, doc: next, defaultTemplateId: null };
  }
  if (getTemplate(next, id) === null) return { ok: false, error: "模板不存在" };
  next.defaultTemplateId = id;
  return { ok: true, doc: next, defaultTemplateId: id };
}





export function applyTemplateToSession(doc, sessionId, id) {
  const tpl = getTemplate(doc, id);
  if (tpl === null) return { ok: false, error: "模板不存在" };

  if (isEmptyConfig(tpl)) {
    return { ok: false, error: "模板内容为空，未覆盖本对话" };
  }
  const key = normalizeSessionId(sessionId);
  if (key === null) return { ok: false, error: "缺少 sessionId" };
  const next = JSON.parse(JSON.stringify(doc ?? {}));
  if (next.sessions === null || typeof next.sessions !== "object" || Array.isArray(next.sessions)) next.sessions = {};
  next.sessions[key] = {
    allowedSubagents: tpl.allowedSubagents?.map(m => ({ ...m })) ?? null,
    taskRoutes: tpl.taskRoutes.map(r => ({ ...r })),
    allowSelfSubagent: tpl.allowSelfSubagent,
    mainModelNote: tpl.mainModelNote,
    updatedAt: new Date().toISOString(),
  };
  return { ok: true, doc: next };
}


export function summarizeSession(session) {
  const s = session ?? {};
  const tasks = Array.isArray(s.taskRoutes) ? s.taskRoutes : [];
  return {
    allowedSubagents: s.allowedSubagents ?? null,
    allowedIsExplicit: Array.isArray(s.allowedSubagents),
    taskRoutes: tasks,
    taskCount: tasks.length,

    allowSelfSubagent: s.allowSelfSubagent !== false,
    mainModelNote: str(s.mainModelNote, MAX_MAIN_MODEL_NOTE_LEN),
    updatedAt: s.updatedAt ?? null,
  };
}
