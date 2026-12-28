
















import fs from "node:fs";
import path from "node:path";


export const DEFAULT_ARCHIVE_REL = "_ledger-archive";


const MAX_DOCS = 800;

const MAX_DOC_BYTES = 24 * 1024;

const MAX_TOTAL_BYTES = 12 * 1024 * 1024;

const K1 = 1.2;
const B = 0.75;

const ANCHOR_W = 4;

const CJK_RE = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;


export function tokenize(text) {
  const out = [];
  const s = String(text ?? "").toLowerCase();
  for (const m of s.matchAll(/[a-z0-9_][a-z0-9_.$-]{1,}/g)) {
    if (m[0].length >= 2) out.push(m[0]);
  }

  for (const seg of s.matchAll(/[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]+/g)) {
    const cs = [...seg[0]];
    if (cs.length === 1) out.push(cs[0]);
    for (let i = 0; i + 1 < cs.length; i += 1) out.push(cs[i] + cs[i + 1]);
  }
  return out;
}








export function anchorsOf(text) {
  const s = String(text ?? "");
  const set = new Set();
  for (const m of s.matchAll(/\bD\d{1,3}\b/g)) set.add(m[0].toLowerCase());
  for (const m of s.matchAll(/[A-Za-z_][A-Za-z0-9_.$-]{2,}/g)) set.add(m[0].toLowerCase());
  for (const m of s.matchAll(/\d+(?:\.\d+)?\s*(?:%|k|K|token|tok)(?![a-z])/g)) {
    set.add(m[0].replace(/\s+/g, "").toLowerCase());

    const n = m[0].match(/^(\d+(?:\.\d+)?)/);
    if (n) set.add(`${n[1]}%`);
  }
  return [...set].filter((x) => x.length >= 2 && x.length <= 64);
}


function readDocHead(abs) {
  try {
    const st = fs.statSync(abs);
    if (!st.isFile()) return "";
    const fd = fs.openSync(abs, "r");
    try {
      const buf = Buffer.alloc(Math.min(MAX_DOC_BYTES, st.size));
      const n = fs.readSync(fd, buf, 0, buf.length, 0);
      return buf.subarray(0, n).toString("utf8");
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return "";
  }
}


function collectMarkdown(root, relDir, out, cap) {
  const abs = path.resolve(root, relDir);
  let entries;
  try {
    entries = fs.readdirSync(abs, { withFileTypes: true });
  } catch {
    return;
  }
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const e of entries) {
    if (out.length >= cap) return;
    const rel = `${relDir}/${e.name}`.replace(/^\/+/, "");
    if (e.isDirectory()) {
      if (/^(node_modules|\.git|\.dsh.*)$/.test(e.name)) continue;
      collectMarkdown(root, rel, out, cap);
      continue;
    }
    if (!e.isFile() || !/\.(md|markdown|txt)$/i.test(e.name)) continue;
    if (/^INDEX\.(md|markdown|txt)$/i.test(e.name)) continue;
    out.push(rel);
  }
}


export function buildCorpus(root, scopes, opts) {
  const want = new Set(Array.isArray(scopes) && scopes.length > 0 ? scopes : ["decisions", "lessons", "goals", "archive", "stash", "ledger"]);
  const cap = Math.max(1, Math.min(MAX_DOCS, Number(opts?.maxDocs ?? MAX_DOCS)));
  const dirOf = {
    decisions: opts?.decisionsDir ?? "decisions",
    lessons: opts?.lessonsDir ?? "lessons",
    goals: opts?.goalsDir ?? "goals",
    archive: opts?.archiveRel ?? DEFAULT_ARCHIVE_REL,
    stash: opts?.stashDir ?? "_stash",
  };


  const memBase = typeof opts?.memoryBase === "string" && opts.memoryBase !== "" ? path.resolve(root, opts.memoryBase) : root;
  const refs = [];





  const BUDGET = { decisions: 500, lessons: 160, goals: 60, ledger: 1, archive: 120, stash: 100 };
  for (const scope of want) {
    if (scope === "ledger") {
      const rel = opts?.activeRel ?? "LEDGER.md";
      if (fs.existsSync(path.resolve(root, rel))) refs.push({ ref: rel, scope: "ledger" });
      continue;
    }
    const dir = dirOf[scope];
    if (typeof dir !== "string" || dir === "") continue;
    const list = [];
    collectMarkdown(memBase, dir, list, Math.max(1, BUDGET[scope] ?? 80));
    for (const rel of list) refs.push({ ref: rel, scope });
  }
  const docs = [];
  let bytes = 0;
  let truncated = 0;
  for (const { ref, scope } of refs) {
    if (docs.length >= cap || bytes >= MAX_TOTAL_BYTES) {
      truncated += 1;
      continue;
    }
    const text = readDocHead(path.resolve(memBase, ref));
    if (text === "") continue;
    bytes += Buffer.byteLength(text, "utf8");
    const titleLine = text.split("\n").find((l) => /^#{1,3}\s/.test(l) || l.trim() !== "") ?? "";
    docs.push({
      ref,
      scope,
      title: titleLine.replace(/^#{1,3}\s*/, "").replace(/\*\*/g, "").replace(/`/g, "").trim().slice(0, 90),
      text,
    });
  }
  return { docs, truncated };
}


function lineHits(line, qTokens, qAnchors) {
  const low = line.toLowerCase();
  let hit = 0;
  for (const a of qAnchors) if (low.includes(a)) hit += 3;
  for (const t of qTokens) if (low.includes(t)) hit += 1;
  return hit;
}









export function searchDocs(docs, query, opts) {
  const topK = Math.max(1, Math.min(20, Number(opts?.topK ?? 6)));
  const qTokens = [...new Set(tokenize(query))];
  const qAnchors = anchorsOf(query).filter((a) => a.length >= 2);
  if (qTokens.length === 0 && qAnchors.length === 0) return { rows: [], total: 0 };

  const N = docs.length;
  const df = new Map();
  const prepared = docs.map((d) => {
    const low = d.text.toLowerCase();
    const toks = tokenize(`${d.title}\n${d.text}`);
    const tf = new Map();
    for (const t of toks) tf.set(t, (tf.get(t) ?? 0) + 1);
    for (const t of new Set(toks)) df.set(t, (df.get(t) ?? 0) + 1);
    return { d, low, tf, len: toks.length };
  });
  const avgLen = prepared.reduce((s, p) => s + p.len, 0) / Math.max(1, N);

  const scored = [];
  for (const p of prepared) {
    let score = 0;
    let tHits = 0;
    const hits = [];
    for (const t of qTokens) {
      const f = p.tf.get(t) ?? 0;
      if (f === 0) continue;
      const n = df.get(t) ?? 0;
      const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5));
      score += idf * ((f * (K1 + 1)) / (f + K1 * (1 - B + (B * p.len) / Math.max(1, avgLen))));
      tHits += 1;
      hits.push(t);
    }


    let anchorHit = 0;
    for (const a of qAnchors) {
      if (p.low.includes(a)) {
        anchorHit += 1;
        hits.push(a);
      }
    }
    score += anchorHit * ANCHOR_W;





    if (/(完整存档\.md$|capsules\/)/.test(p.d.ref.replace(/\\/g, "/"))) score *= 0.55;


    if (score <= 0) continue;
    scored.push({ ...p.d, score, hits: [...new Set(hits)].slice(0, 8) });
  }



  const byRef = new Map(scored.map((s) => [s.ref, s]));
  const refOfD = new Map();
  for (const s of scored) {
    for (const m of s.text.matchAll(/\bD(\d{1,3})\b/g)) {
      const key = `D${m[1]}`;
      if (!refOfD.has(key)) refOfD.set(key, s);
    }
  }
  const crafted = scored.map((s) => {
    let bonus = 0;
    for (const m of s.text.matchAll(/\bD(\d{1,3})\b/g)) {
      const tgt = refOfD.get(`D${m[1]}`);
      if (tgt !== undefined && tgt.ref !== s.ref) bonus += 0.15;
    }
    return bonus > 0 ? { ...s, score: s.score + Math.min(2, bonus) } : s;
  });
  void byRef;

  crafted.sort((a, b) => b.score - a.score || a.ref.localeCompare(b.ref));

  const top = crafted[0]?.score ?? 0;
  const kept = top > 0 ? crafted.filter((s) => s.score >= top * 0.25) : [];




  const weak = top > 0 && top < 12;
  const rows = kept.slice(0, topK).map((s) => {

    let best = "";
    let bestHit = -1;
    for (const line of s.text.split("\n").slice(0, 400)) {
      const h = lineHits(line, qTokens, qAnchors);
      if (h > bestHit) {
        bestHit = h;
        best = line;
      }
    }
    return {
      ref: s.ref,
      scope: s.scope,
      title: s.title,
      score: Math.round(s.score * 100) / 100,
      hits: s.hits,
      snippet: best.trim().replace(/\s+/g, " ").slice(0, 160),
    };
  });
  return { rows, total: kept.length, weak, topScore: Math.round(top * 100) / 100 };
}
