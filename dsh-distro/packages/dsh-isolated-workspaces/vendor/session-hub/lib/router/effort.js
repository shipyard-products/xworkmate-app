

const pending = new WeakMap();
const LOOKUP_MS = 1500;

export function effortIds(model) {
  const choices = model?.reasoning?.efforts;
  if (!Array.isArray(choices)) return [];
  return [...new Set(choices.map((choice) => choice?.id)
    .filter((id) => typeof id === "string" && id.trim() !== ""))];
}

function unknown() {
  return { efforts: [], effortKnown: false };
}

async function lookup(ctx, provider, model) {
  let timer;
  try {
    const llm = ctx.get("llm");
    if (typeof llm?.resolveModelInfo !== "function") return unknown();
    const controller = new AbortController();

    const timeout = new Promise((resolve) => {
      timer = setTimeout(() => {
        resolve(null);
        controller.abort();
      }, LOOKUP_MS);
    });
    const info = await Promise.race([llm.resolveModelInfo(provider, model, controller.signal), timeout]);
    if (!info || (info.provider != null && info.provider !== provider) ||
        (info.id != null && info.id !== model)) return unknown();


    if (info.reasoning === undefined && info.id === model) return { efforts: [], effortKnown: true };
    const efforts = effortIds(info);
    return efforts.length ? { efforts, effortKnown: true } : unknown();
  } catch {
    return unknown();
  } finally {
    clearTimeout(timer);
  }
}

export async function modelEfforts(ctx, route) {
  const { provider, model } = route ?? {};
  if (!provider || !model || typeof ctx?.get !== "function") return unknown();
  let queries = pending.get(ctx);
  if (!queries) pending.set(ctx, queries = new Map());
  const key = JSON.stringify([provider, model]);
  let query = queries.get(key);
  if (!query) {
    query = lookup(ctx, provider, model).finally(() => queries.delete(key));
    queries.set(key, query);
  }
  const { efforts, effortKnown } = await query;
  return { efforts: [...efforts], effortKnown };
}

export async function validateEffort(ctx, route, effort) {
  if (effort == null) return "";
  if (typeof effort !== "string") throw new TypeError("delegate: reasoning_effort 必须是字符串");
  const id = effort.trim();
  if (!id) return "";
  const { efforts, effortKnown } = await modelEfforts(ctx, route);
  if (effortKnown && !efforts.includes(id)) {
    const hint = efforts.length ? `可选档位：${efforts.join("、")}` : "请留空，使用模型默认值";
    throw new Error(`delegate: ${route.provider}/${route.model} 不支持思考档位 ${id}。${hint}`);
  }
  return id;
}
