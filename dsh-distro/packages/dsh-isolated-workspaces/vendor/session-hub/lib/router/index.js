




































import {
  PKG_NAME,
  resolvePaths,
  readRoutes,
  writeRoutes,
  probeWritable,
  summarizeSession,
  renderRouteTable,
  pickRoute,
  routeKey,
  normalizeSessionId,
  listTemplates,
  upsertTemplate,
  removeTemplate,
  setDefaultTemplate,
  applyTemplateToSession,
  defaultTemplateOf,
  DOC_VERSION,
} from "./routes.js";
import { modelEfforts, validateEffort } from './effort.js';


export const name = PKG_NAME;






export const inject = ["webServer", "tools", "systemPrompt", "subagents"];

const PREFIX = "/dsh-session-hub-router";


const DEFAULT_TOOL_NAME = "delegate";





const BUILD_TAG = "session-hub-1.3.0-template-sync";





function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  try {
    res.writeHead(status, {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",

      "x-content-type-options": "nosniff",
    });
    res.end(body);
  } catch {

  }
}

function readBody(req, limit = 1 << 20) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > limit) {
        reject(new Error("请求体过大"));
        try {
          req.destroy();
        } catch {

        }
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}









function handleFor(handler) {
  return (req, res) => {
    try {
      const r = handler(req, res);
      if (r && typeof r.catch === "function") {
        return r.catch((e) => sendJson(res, 500, { ok: false, error: String((e && e.message) || e) }));
      }
      return r;
    } catch (e) {
      sendJson(res, 500, { ok: false, error: String((e && e.message) || e) });
      return undefined;
    }
  };
}













export function apply(ctx, config) {
  const cfg = config ?? {};
  const paths = resolvePaths(cfg.dataDir);
  const toolName = typeof cfg.toolName === "string" && cfg.toolName.trim() !== "" ? cfg.toolName.trim() : DEFAULT_TOOL_NAME;
  const disposers = [];
  const lifetime = new AbortController();
  const sameModel = (a, b) => a.provider === b.provider && a.model === b.model;
  function lookupAgent(sid) {
    try {
      const agents = ctx.get("agents");
      const bare = normalizeSessionId(sid);
      if (!bare) return null;
      return agents?.get(sid) ?? agents?.get(bare) ?? agents?.get("session-" + bare);
    } catch { return null; }
  }


  let cache = readRoutes(paths);


  function refresh() {
    cache = readRoutes(paths);
    return cache;
  }


  function emptySession() {
    return { allowedSubagents: null, taskRoutes: [], allowSelfSubagent: true, mainModelNote: '', updatedAt: null };
  }






  function sessionOf(sessionId) {
    const key = normalizeSessionId(sessionId);
    if (key === null) return emptySession();
    return Object.hasOwn(cache.doc.sessions, key) ? cache.doc.sessions[key] : emptySession();
  }


  function staleSession(body) {
    return Object.hasOwn(body, "expectedUpdatedAt") && body.expectedUpdatedAt !== sessionOf(body.sessionId).updatedAt;
  }


  function sessionIdOf(agent) {
    if (agent === undefined || agent === null) return "";
    const direct = agent.session;
    if (direct !== undefined && direct !== null && typeof direct.id === "string") return direct.id;

    if (typeof agent.id === "string") return agent.id;
    return "";
  }


  function parentSessionIdOf(agent) {
    const sid = sessionIdOf(agent);
    if (sid === "") return "";
    const header = agent?.session?.header;
    if (header !== undefined && header !== null && header.origin === "subagent" && typeof header.parentSession === "string") {
      return header.parentSession;
    }
    return "";
  }




































  async function launchSubagent(subagents, providerName, spec) {
    if (typeof subagents.startActivation === "function") {
      return await subagents.startActivation({
        provider: providerName,
        label: spec.label,
        prompt: spec.prompt,
        parent: spec.parent,
        signal: spec.signal,

        delivery: "caller",
        ...(spec.agentOptions === undefined ? {} : { agentOptions: spec.agentOptions }),
      });
    }
    if (typeof subagents.start === "function") {

      return await subagents.start(providerName, {
        label: spec.label,
        prompt: spec.prompt,
        parent: spec.parent,
        signal: spec.signal,
        ...(spec.agentOptions === undefined ? {} : { agentOptions: spec.agentOptions }),
      });
    }
    throw new Error(
      "delegate: 内核既没有 subagents.startActivation（rc.5+ 的新接口），也没有 subagents.start（旧接口），无法启动子代理",
    );
  }













  function ownRouteOf(agent) {
    if (agent === undefined || agent === null) return null;

    try {
      const route = agent.model?.current?.();
      if (route?.provider && route.model) return { ...route, source: "agent.model.current" };
    } catch {  }
    const opts = agent.options;
    if (opts !== undefined && opts !== null) {
      const p = typeof opts.provider === "string" ? opts.provider.trim() : "";
      const m = typeof opts.model === "string" ? opts.model.trim() : "";
      if (p !== "" && m !== "") return { provider: p, model: m, source: "agent.options" };
    }
    try {
      const cfg = agent.session?.requestHeader?.()?.config;
      const p = typeof cfg?.provider === "string" ? cfg.provider.trim() : "";
      const m = typeof cfg?.model === "string" ? cfg.model.trim() : "";
      if (p !== "" && m !== "") return { provider: p, model: m, source: "requestHeader" };
    } catch {

    }
    return null;
  }










  function effectiveFor(agent) {
    const sid = sessionIdOf(agent);
    if (sid === "") return { sessionId: "", session: emptySession(), inheritedFrom: "" };
    const own = sessionOf(sid);
    const hasOwn = own.taskRoutes.length > 0 || own.allowedSubagents !== null || own.allowSelfSubagent === false || !!own.mainModelNote;
    if (hasOwn) return { sessionId: sid, session: own, inheritedFrom: "" };


    const def = defaultTemplateOf(cache.doc);
    if (def !== null) {
      return {
        sessionId: sid,
        session: {
          allowedSubagents: def.allowedSubagents,
          taskRoutes: def.taskRoutes,
          allowSelfSubagent: def.allowSelfSubagent,
          mainModelNote: def.mainModelNote,
          updatedAt: def.updatedAt,
        },
        inheritedFrom: "",
        fromTemplate: { id: def.id, name: def.name },
      };
    }

    const parent = parentSessionIdOf(agent);
    if (parent !== "") {
      const p = sessionOf(parent);
      return { sessionId: sid, session: p, inheritedFrom: parent };
    }
    return { sessionId: sid, session: own, inheritedFrom: "" };
  }


  const capabilities=new Map();
  const keyOf=m=>JSON.stringify([m.provider,m.model]);
  function capabilitiesFor(route,force=false) {
    const key=keyOf(route),prior=capabilities.get(key);
    if(prior?.pending || (!force && prior?.until>Date.now()))return prior.pending ?? Promise.resolve(prior.data);
    const entry={data:prior?.data};
    entry.pending=modelEfforts(ctx,route).catch(()=>({effortKnown:false,efforts:[]})).then(data=>{
      entry.pending=null;entry.data=data;entry.until=Date.now()+(data.effortKnown?60000:10000);return data;
    });
    if(capabilities.size>=1024)capabilities.delete(capabilities.keys().next().value);
    capabilities.set(key,entry);
    return entry.pending;
  }
  function candidates(session,mainModel) {
    const rows=session.allowedSubagents ?? [...session.taskRoutes,mainModel];
    return [...new Map(rows.filter(m=>m && (session.allowSelfSubagent!==false || !mainModel || !sameModel(m,mainModel))).map(m=>[keyOf(m),m])).values()];
  }
  function promptFor(session,agent) {
    if (!promptInstalled.ok || !toolInstalled.ok) return "";
    const mainModel=ownRouteOf(agent);
    const models=candidates(session,mainModel).map((m,i)=>{
      const hit=capabilities.get(keyOf(m));
      if (i<8 && (!hit || hit.until<Date.now())) void capabilitiesFor(m);
      return {provider:m.provider,model:m.model,...(hit?.until>Date.now()?hit.data:{})};
    });
    return renderRouteTable(session, { toolName,mainModel,models });
  }

  function decide(session,own,task,args={}) {
    const provider=String(args.provider??'').trim(), model=String(args.model??'').trim();
    const explicit=!!(provider && model);
    const hit=pickRoute(session.taskRoutes,task);
    const route=explicit?{provider,model}:hit?.route;
    const matchedRoute=hit && route && sameModel(route,hit.route) ? hit:null;
    const allowed=session.allowedSubagents;
    const allowEntry=route && allowed?.find(m=>sameModel(m,route));
    const effort=args.reasoning_effort?.trim() || matchedRoute?.route.reasoningEffort || allowEntry?.reasoningEffort;
    const chosen=route?{provider:route.provider,model:route.model,...(effort?{reasoningEffort:effort}:{})}:null;
    const result={chosen,matched:matchedRoute?{keyword:matchedRoute.matched,reason:matchedRoute.reason}:null};
    const reject=why=>({...result,permitted:false,why});
    if (!!provider!==!!model)return reject('provider 和 model 必须成对传入。');
    if (allowed?.length===0)return reject('白名单为空，本会话不允许使用模型进行委派。');
    if (!chosen)return reject('未命中路由，不会自动派给主模型。请权衡候选模型后主动选择，明确传入 provider 和 model。');
    if (allowed && !allowEntry)return reject('本会话不允许使用模型 '+routeKey(chosen.provider,chosen.model)+'，请从白名单中选择。');
    if (!own && (!explicit || session.allowSelfSubagent===false))return reject('无法确认当前主模型，暂不自动派发。请检查会话模型选择。');
    if (own && sameModel(own,chosen)) {
      if (session.allowSelfSubagent===false)return reject('已关闭「允许模型指定自己作为子代理」，禁止复用主模型。');
      if (!explicit)return reject('命中主模型同款，不会自动自派。请权衡后显式传入 provider 和 model。');
    }
    return {...result,permitted:true,why:explicit?'主对话明确选择模型':'命中任务路由：'+hit.reason};
  }



  function diagnostics() {
    let homeOk = null;
    try {
      homeOk = probeWritable(paths.dir);
    } catch (e) {
      homeOk = { ok: false, error: String((e && e.message) || e) };
    }
    return {
      plugin: PKG_NAME,
      version: DOC_VERSION,




      build: BUILD_TAG,
      startActivation: (() => {
        try {
          const s = ctx.get("subagents");
          return s !== undefined && typeof s.startActivation === "function";
        } catch {
          return null;
        }
      })(),
      dataDir: paths.dir,
      dataFile: paths.file,
      dataFileExists: cache.exists,
      dataFileBytes: cache.bytes,
      dataFileError: cache.error,
      homeSource: paths.source,
      writable: homeOk,
      toolName,
      toolInstalled: toolInstalled.ok,
      toolError: toolInstalled.error,
      promptInstalled: promptInstalled.ok,
      promptError: promptInstalled.error,
      sessionCount: Object.keys(cache.doc.sessions).length,
      providers: providerChoices.cached,
      providersError: providerChoices.error,
    };
  }











  const providerChoices = { cached: null, error: null, at: 0 };

  async function listModelChoices(force) {
    const now = Date.now();
    if (!force && providerChoices.cached !== null && now - providerChoices.at < 30000) return providerChoices;
    const llm = ctx.get("llm");
    if (!llm || typeof llm.listProviders !== "function") {
      providerChoices.error = "内核没有提供 llm 服务，无法列出模型（仍可手填 provider/model）";
      providerChoices.cached = [];
      providerChoices.at = now;
      return providerChoices;
    }
    try {
      const providers = await llm.listProviders();
      const out = [];
      for (const p of providers) {
        const id = typeof p === "string" ? p : String(p?.id ?? p?.provider ?? p?.name ?? "");
        if (id === "") continue;
        let models = [];
        if (typeof llm.listModels === "function") {
          try {
            const ms = await llm.listModels(id);
            models = (Array.isArray(ms) ? ms : []).map((m) => typeof m === "string" ? { id: m, name: m } : ({ id: String(m?.id ?? ""), name: String(m?.name ?? m?.id ?? "") })).filter((m) => m.id !== "");
          } catch {

            models = [];
          }
        }
        out.push({ provider: id, models });
      }


      const all=out.flatMap(p=>p.models.map(m=>[p.provider,m]));
      for(const [provider,m] of all){
        const hit=capabilities.get(keyOf({provider,model:m.id}));
        Object.assign(m,(!force && hit?.until>Date.now())?hit.data:{effortKnown:false,efforts:[]});
      }
      const queue=all.length<=24?all:[];
      const end=Date.now()+1000;
      let cursor=0;
      const worker=async()=>{
        while(cursor<queue.length && Date.now()<end && !lifetime.signal.aborted){
          const [provider,entry]=queue[cursor++];
          const caps=await capabilitiesFor({provider,model:entry.id},force);
          Object.assign(entry,caps);
        }
      };
      await Promise.all(Array.from({length:Math.min(queue.length,6)},worker));
      providerChoices.cached = out;
      providerChoices.error = null;
      providerChoices.at = now;
    } catch (e) {
      providerChoices.error = "列模型失败：" + String((e && e.message) || e);
      providerChoices.cached = [];
      providerChoices.at = now;
    }
    return providerChoices;
  }

















  const toolInstalled = { ok: false, error: null };

  function installTool() {
    if (cfg.installTool === false) {
      toolInstalled.error = "配置里 installTool=false，未注册委派工具";
      return;
    }
    try {
      if (ctx.tools.get?.(toolName)) throw new Error(`工具 ${toolName} 已被其他模块注册，保留原工具`);
      const definition = {
        name: toolName,
        host: "independent",
        description:
          "Before each delegation, compare the available models and the user's descriptions for suitability, cost and speed. " +
          "Choose provider + model and reasoning_effort independently per teammate, even for two calls to the same model. " +
          "If effort IDs are unknown, first pass inspect_only=true and the explicit provider + model to check supported IDs without starting a child. " +
          "Never default to yourself. Only reuse the main model by explicit choice when allowed. No match never auto-inherits. " +
          "The child does NOT see this conversation's history, so the prompt must be self-contained.",
        parameters: {
          type: "object",
          properties: {
            task: {
              type: "string",
              description:
                "Short description of the work, used to pick the route (for example \"translate document\" or \"search code\"). " +
                "Reuse the exact wording from the route table shown in the system prompt when one applies.",
            },
            prompt: { type: "string", description: "The complete, self-contained task for the child agent. For inspect_only use 'check efforts'." },
            inspect_only: { type: "boolean", description: "True: check the selected candidate's effort IDs only. No child is launched. Omit this field to delegate." },
            provider: { type: "string", description: "Optional explicit provider route, overriding the routed one. Must also pass model." },
            model: { type: "string", description: "Optional explicit model id, overriding the routed one. Must also pass provider." },
            reasoning_effort: { type: "string", minLength:1,maxLength:60,description: "Choose a supported effort ID for THIS teammate. Overrides the matching task default for this call alone. Omit for models without such a control." },
            max_tokens: { type: "number", description: "Optional positive token ceiling for the child." },
            label: { type: "string", description: "Optional short display label for this run." },
          },
          required: ["task", "prompt"],
        },
        output: {
          schema: {
            type: "object",
            properties: {
              output: { type: "string", description: "The child's final text output." },
              stopReason: { type: "string", description: "Terminal stop reason of the child run." },
              provider: { type: "string", description: "Provider route actually used." },
              model: { type: "string", description: "Model id actually used." },
              reasoningEffort: { type:'string',description:'Effort requested for this child; absent if unspecified.' },
              effortKnown: { type: 'boolean', description: 'Whether exact capabilities are available in inspection mode.' },
              efforts: { type: 'array', items: { type: 'string' }, description: 'Supported effort IDs in inspection mode.' },
              routeMatched: { type: "string", description: "The route keyword that matched, or empty when none did." },
              routeReason: { type: "string", description: "Why that route matched (or why none did)." },
            },
            required: ["output", "stopReason", "provider", "model"],
          },
          render: (args, value) => {
            const v = value ?? {};
            const tag = v.provider && v.model ? " [" + v.provider + "/" + v.model + (v.reasoningEffort?' · '+v.reasoningEffort:'') + "]" : "";
            const why = v.routeMatched ? " via route \"" + v.routeMatched + "\"" : v.routeReason ? " (" + v.routeReason + ")" : "";
            return [{ type: "text", text: toolName + tag + why + " -> " + String(v.stopReason ?? "?") + "\n\n" + String(v.output ?? "") }];
          },
        },
        isConcurrencySafe: () => true,
        async execute(args, exec) {
          const task = typeof args?.task === "string" ? args.task.trim() : "";
          const promptText = typeof args?.prompt === "string" ? args.prompt : "";
          if (promptText.trim() === "") throw new Error("delegate: `prompt` must not be empty");










          lifetime.signal.throwIfAborted();
          if (refresh().error) throw new Error(cache.error);
          const effective = effectiveFor(exec?.agent);
          if (args.inspect_only !== undefined && typeof args.inspect_only !== 'boolean') throw Error(toolName+': inspect_only 必须为布尔值');
          if (args.inspect_only && !(args.provider && args.model)) throw Error(toolName+': 查询档位须明确指定 provider 和 model。');
          for (const k of ["provider","model","reasoning_effort"]) {
            if (args[k] !== undefined && (typeof args[k] !== "string" || !args[k].trim())) throw Error("delegate: invalid "+k);
          }
          const decision=decide(effective.session,ownRouteOf(exec?.agent),task || promptText.slice(0,200),args);
          if (!decision.permitted) throw Error(toolName+": "+decision.why);
          const {chosen}=decision;
          const matched=decision.matched?.keyword ?? "";
          const reason=decision.why;
          const parent = exec?.agent;
          if (parent === undefined || parent === null) throw new Error("delegate: 这次调用没有关联的会话，无法委派");
          const recheck = () => {
            lifetime.signal.throwIfAborted();
            exec.signal?.throwIfAborted();
            if (refresh().error) throw Error(cache.error);
            const latest=decide(effectiveFor(parent).session,ownRouteOf(parent),task || promptText.slice(0,200),args);
            if (!latest.permitted || JSON.stringify(latest.chosen)!==JSON.stringify(chosen)) {
              throw Error(toolName+': '+(latest.permitted?'路由在委派前发生变化，请重新选择。':latest.why));
            }
          };
          if (args.inspect_only) {
            const {provider,model}=chosen;
            const {effortKnown,efforts}=await capabilitiesFor(chosen,true);
            recheck();
            const info=!effortKnown?'暂未查到可选档位，请勿猜测。':efforts.length?'支持的 reasoning_effort：'+efforts.join('、'):'没有可选档位，请省略 reasoning_effort。';
            return {provider,model,effortKnown,efforts,stopReason:'completed',output:'仅查询，未启动子代理。'+info};
          }
          const subagents = ctx.get("subagents");


          const canStart =
            subagents != null &&
            (typeof subagents.startActivation === "function" || typeof subagents.start === "function");
          if (!canStart) {
            throw new Error("delegate: 内核没有提供可用的 subagents 启动接口，无法启动子代理");
          }


          const providerName = cfg.subagentProvider ?? "spawn";
          if (typeof subagents.getProvider === "function" && subagents.getProvider(providerName) === undefined) {
            throw new Error(
              "delegate: 子代理后端 \"" + providerName + "\" 没有注册。可用的有：" +
              (typeof subagents.listProviders === "function"
                ? subagents.listProviders().map((p) => String(p?.name ?? p)).join("、")
                : "（列不出来）"),
            );
          }

          const requested={provider:chosen.provider,model:chosen.model};
          const effort=await validateEffort(ctx,chosen,chosen.reasoningEffort);

          recheck();
          if (effort) requested.reasoningEffort=effort;
          if (Number.isFinite(args?.max_tokens) && args.max_tokens >= 1) requested.maxTokens = Math.floor(args.max_tokens);
          const agentOptions=requested;
          const label = typeof args?.label === "string" && args.label.trim() !== "" ? args.label.trim() : (task !== "" ? task : "delegate");


          const run = await launchSubagent(subagents, providerName, {
            label,
            prompt: [{ type: "text", text: promptText }],
            parent,
            signal: exec.signal ? AbortSignal.any([exec.signal, lifetime.signal]) : lifetime.signal,
            agentOptions,
          });



          let result;
          let fail = null;
          try {
            result = await run.result;
          } catch (e) {
            fail = String((e && e.message) || e);
          }
          try {
            await run.dispose();
          } catch (e) {
            const d = "dispose 失败：" + String((e && e.message) || e);
            fail = fail === null ? d : fail + "；" + d;
          }
          if (result === undefined) throw new Error("delegate: 子代理运行失败" + (fail === null ? "" : "：" + fail));



          const stop = String(result.stopReason ?? "unknown");
          const text = (Array.isArray(result.output) ? result.output : [])
            .map((b) => (b !== null && typeof b === "object" && b.type === "text" ? String(b.text ?? "") : ""))
            .filter((s) => s !== "")
            .join("\n");

          const parts = [text];
          if (stop !== "completed") parts.push("[子代理未正常结束：" + stop + "]" + (result.diagnostic ? " " + String(result.diagnostic) : ""));
          if (fail !== null) parts.push("[" + fail + "]");

          return {
            output: parts.filter((s) => s !== "").join("\n\n"),
            stopReason: stop,
            provider: agentOptions.provider, model: agentOptions.model,
            ...(effort ? {reasoningEffort:effort} : {}),
            routeMatched: matched,
            routeReason: reason,
          };
        },
      };

      const dispose = ctx.tools.register(definition);
      disposers.push(typeof dispose === "function" ? dispose : () => {});
      toolInstalled.ok = true;
    } catch (e) {
      toolInstalled.error = String((e && e.message) || e);
      ctx.logger?.warn?.("dsh-session-hub-router: 委派工具注册失败：" + toolInstalled.error);
    }
  }

















  const promptInstalled = { ok: false, error: null };

  function installPrompt() {
    if (!toolInstalled.ok) {
      promptInstalled.error = "委派工具未注册，不发布该工具的提示";
      return;
    }
    if (cfg.installPrompt === false) {
      promptInstalled.error = "配置里 installPrompt=false，未注册路由表提示分节";
      return;
    }
    try {
      const order = typeof ctx.systemPrompt.getSectionOrder === "function"
        ? ctx.systemPrompt.getSectionOrder("TOOL_SUBAGENT")
        : 2800;
      const dispose = ctx.systemPrompt.section({
        name: "dsh-session-hub-router:routes",
        order,
        text: (context) => {
          try {
            if (lifetime.signal.aborted || refresh().error) return "";
            return promptFor(effectiveFor(context?.scope).session,context?.scope);
          } catch (e) {


            ctx.logger?.warn?.("dsh-session-hub-router: 渲染路由表提示失败：" + String((e && e.message) || e));
            return "";
          }
        },
      });
      disposers.push(typeof dispose === "function" ? dispose : () => {});
      promptInstalled.ok = true;
    } catch (e) {
      promptInstalled.error = String((e && e.message) || e);
      ctx.logger?.warn?.("dsh-session-hub-router: 路由表提示分节注册失败：" + promptInstalled.error);
    }
  }


  function installRoutes() {
    const reg = (p, handler) => {
      try {
        const dispose = ctx.webServer.register({ kind: "exact", path: PREFIX + p, handler: handleFor((req, res) => {
          const methods = p === "/session" ? ["POST"] : p === "/templates.json" ? ["GET", "POST"] : ["GET"];
          if (req.headers?.["sec-fetch-site"] === "cross-site") return sendJson(res, 403, { ok: false, error: "仅限同源请求" });
          if (req.method === "POST" && req.headers && !/^application\/json(?:;|$)/i.test(req.headers["content-type"] ?? "")) {
            return sendJson(res, 415, { ok: false, error: "请使用 JSON 请求体" });
          }
          if (!methods.includes(req.method)) return sendJson(res, 405, { ok: false, error: "请求方法不支持" });
          return handler(req, res);
        }) });
        disposers.push(typeof dispose === "function" ? dispose : () => {});
      } catch (e) {
        ctx.logger?.warn?.("dsh-session-hub-router: 注册路由 " + p + " 失败：" + String((e && e.message) || e));
      }
    };


    reg("/diag.json", (req, res) => {
      sendJson(res, 200, { ok: true, ...diagnostics() });
    });


    reg("/models.json", async (req, res) => {
      const url = new URL(req.url ?? "/", "http://localhost");
      const force = url.searchParams.get("refresh") === "1";
      const provider=url.searchParams.get('provider')?.trim(), model=url.searchParams.get('model')?.trim();
      if (provider!==undefined || model!==undefined) {
        if(!provider || !model || provider.length>200 || model.length>300) return sendJson(res,400,{ok:false,error:'请提供有效的提供商和模型 ID'});
        return sendJson(res,200,{ok:true,...await capabilitiesFor({provider,model},force)});
      }
      const c = await listModelChoices(force);
      sendJson(res, 200, { ok: true, providers: c.cached ?? [], error: c.error });
    });


    reg("/session.json", (req, res) => {
      refresh();
      const url = new URL(req.url ?? "/", "http://localhost");
      const sid = url.searchParams.get("sessionId") ?? "";
      if (sid === "") {
        const all = {};
        for (const k of Object.keys(cache.doc.sessions)) all[k] = summarizeSession(cache.doc.sessions[k]);
        sendJson(res, 200, { ok: true, sessions: all, warnings: cache.warnings, error: cache.error, dataFile: paths.file });
        return;
      }
      const s = sessionOf(sid);
      const effective = effectiveFor(lookupAgent(sid) ?? { id: sid });
      sendJson(res, 200, {
        ok: true,
        sessionId: sid,
        session: summarizeSession(s),


        effective: summarizeSession(effective.session),
        fromTemplate: effective.fromTemplate ?? null,
        inheritedFrom: effective.inheritedFrom,
        promptPreview: promptFor(effective.session,lookupAgent(sid)),
        warnings: cache.warnings,
        error: cache.error,
        dataFile: paths.file,
      });
    });


    reg("/session", async (req, res) => {
      let body;
      try {
        body = JSON.parse((await readBody(req)) || "{}");
      } catch (e) {
        sendJson(res, 400, { ok: false, error: "请求体不是合法 JSON：" + String((e && e.message) || e) });
        return;
      }
      const sid = typeof body?.sessionId === "string" ? body.sessionId.trim() : "";
      if (sid === "") {
        sendJson(res, 400, { ok: false, error: "缺少 sessionId" });
        return;
      }
      if (sid.length > 200) {
        sendJson(res, 400, { ok: false, error: "sessionId 过长" });
        return;
      }
      if (lifetime.signal.aborted) return sendJson(res, 409, { ok: false, error: "路由已停用" });
      if (refresh().error) return sendJson(res, 409, { ok: false, error: cache.error });

      const sidKey = normalizeSessionId(sid);
      if (!sidKey) return sendJson(res, 400, { ok: false, error: "sessionId 无效" });
      if (staleSession(body)) return sendJson(res, 409, { ok: false, error: "本对话设置已改变，请重新读取后再保存" });

      const next = JSON.parse(JSON.stringify(cache.doc));

      const clearing = body.clear === true;
      if (clearing) {
        delete next.sessions[sidKey];
      } else {
        const incoming = body.session !== null && typeof body.session === "object" ? body.session : {};
        const prev = next.sessions[sidKey] ?? {};
        const merged = {

          allowedSubagents: Object.prototype.hasOwnProperty.call(incoming, "allowedSubagents")
            ? incoming.allowedSubagents
            : prev.allowedSubagents ?? null,
          taskRoutes: Array.isArray(incoming.taskRoutes) ? incoming.taskRoutes : prev.taskRoutes ?? [],
          mainModelNote: typeof incoming.mainModelNote==='string'?incoming.mainModelNote.trim().slice(0,500):prev.mainModelNote??'',

          allowSelfSubagent: Object.prototype.hasOwnProperty.call(incoming, "allowSelfSubagent")
            ? incoming.allowSelfSubagent !== false
            : prev.allowSelfSubagent !== false,
        };
        next.sessions[sidKey] = { ...merged, updatedAt: new Date().toISOString() };
      }

      const w = writeRoutes(paths, next);
      if (!w.ok) {
        sendJson(res, 500, { ok: false, error: w.error });
        return;
      }
      if (refresh().error) return sendJson(res, 500, { ok: false, error: cache.error });



      sendJson(res, 200, {
        ok: true,
        session: summarizeSession(sessionOf(sid)),
        warnings: w.warnings,
        dataFile: paths.file,
      });
    });




    reg("/templates.json", async (req, res) => {
      refresh();
      if (req.method === "GET") {
        if (cache.error) return sendJson(res, 500, { ok: false, error: cache.error });
        sendJson(res, 200, {
          ok: true,
          templates: listTemplates(cache.doc),
          defaultTemplateId: typeof cache.doc.defaultTemplateId === "string" ? cache.doc.defaultTemplateId : null,
          dataFile: paths.file,
        });
        return;
      }
      let body;
      try {
        body = JSON.parse((await readBody(req)) || "{}");
      } catch (e) {
        sendJson(res, 400, { ok: false, error: "请求体不是合法 JSON：" + String((e && e.message) || e) });
        return;
      }
      if (lifetime.signal.aborted) return sendJson(res, 409, { ok: false, error: "路由已停用" });
      if (refresh().error) return sendJson(res, 409, { ok: false, error: cache.error });
      const action = typeof body?.action === "string" ? body.action : "";
      let r;
      if (action === "save") {
        r = upsertTemplate(cache.doc, body.template ?? {});
      } else if (action === "delete") {
        r = removeTemplate(cache.doc, body.id);
      } else if (action === "apply") {
        if (staleSession(body)) return sendJson(res, 409, { ok: false, error: "本对话设置已改变，请重新读取后再套用" });
        r = applyTemplateToSession(cache.doc, body.sessionId, body.id);
      } else if (action === "setDefault") {
        r = setDefaultTemplate(cache.doc, body.id ?? null);
      } else {
        sendJson(res, 400, { ok: false, error: "未知 action：" + action + "（可用：save / delete / apply / setDefault）" });
        return;
      }
      if (!r.ok) {
        sendJson(res, 400, { ok: false, error: r.error });
        return;
      }
      const w = writeRoutes(paths, r.doc);
      if (!w.ok) {
        sendJson(res, 500, { ok: false, error: w.error });
        return;
      }
      if (refresh().error) return sendJson(res, 500, { ok: false, error: cache.error });
      sendJson(res, 200, {
        ok: true,
        templates: listTemplates(cache.doc),
        defaultTemplateId: typeof cache.doc.defaultTemplateId === "string" ? cache.doc.defaultTemplateId : null,
        template: r.template ?? null,
        warnings: [...(r.warnings ?? []), ...w.warnings],
        dataFile: paths.file,
      });
    });


    reg("/match.json", async (req, res) => {
      refresh();
      const url = new URL(req.url ?? "/", "http://localhost");
      const sid = url.searchParams.get("sessionId") ?? "";
      const hint = url.searchParams.get("task") ?? "";
      if (sid === "") {
        sendJson(res, 400, { ok: false, error: "缺少 sessionId" });
        return;
      }
      const live = lookupAgent(sid);
      const s = effectiveFor(live ?? { id: sid }).session;
      const decision=decide(s,ownRouteOf(live),hint);
      if (!toolInstalled.ok || cache.error) { decision.permitted=false; decision.why=cache.error || toolInstalled.error; }
      if(decision.permitted && decision.chosen?.reasoningEffort){
        try {await validateEffort(ctx,decision.chosen,decision.chosen.reasoningEffort)}
        catch(e){decision.permitted=false;decision.why=e.message}
      }
      sendJson(res,200,{ok:true,hint,...decision});
    });


    reg("/paths.json", (req, res) => {
      sendJson(res, 200, { ok: true, dataDir: paths.dir, dataFile: paths.file, backupFile: paths.bak, home: paths.home, homeSource: paths.source });
    });
  }


  installTool();
  installPrompt();
  installRoutes();



  if (cache.error !== null) {
    ctx.logger?.warn?.("dsh-session-hub-router: " + cache.error);
  }
  for (const w of cache.warnings) ctx.logger?.warn?.("dsh-session-hub-router: " + w);


  return () => {
    lifetime.abort();
    for (const d of disposers.splice(0).reverse()) {
      try {
        d();
      } catch {

      }
    }
  };
}
