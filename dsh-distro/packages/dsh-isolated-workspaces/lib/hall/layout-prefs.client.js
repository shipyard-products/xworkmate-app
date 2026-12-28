// DSH ui-layout/stores.ts + ui-conversation/skeleton/ConversationWidthControls.tsx.
// This module also supplies the server validator. No browser side effects at import.
const FRAME = 'dsh.layout.widths'
const CONTENT = 'dsh.conversation.contentWidth'
const LANG = 'dsh-workspaces/lang'
const LANGUAGE_EVENT = 'dsh-workspaces-language'
const ranges = { sidebar: [264, 420], rightbar: [300, 16384], contentWidth: [640, 16384] }

export function pickLayoutPrefs(input) {
  const result = {}
  if (!input || typeof input !== 'object' || Array.isArray(input)) return result
  for (const [key, [min, max]] of Object.entries(ranges)) {
    if (!Object.hasOwn(input, key)) continue
    const px = input[key]
    if (Number.isFinite(px) && px >= min && px <= max) result[key] = Math.round(px)
  }
  if (Object.hasOwn(input, 'lang') && (input.lang === 'zh' || input.lang === 'en')) result.lang = input.lang
  return result
}

function current(win) {
  const prefs = {}
  try {
    const raw = win.localStorage.getItem(FRAME)
    const frame = raw && raw.length <= 512 ? JSON.parse(raw) : null
    prefs.sidebar = frame?.sidebar // 0 is a transition, not a width preference.
    prefs.rightbar = frame?.rightbar
  } catch {}
  try {
    const raw = win.localStorage.getItem(CONTENT)
    if (raw && raw.length <= 24 && /^\d+(?:\.\d+)?$/.test(raw)) prefs.contentWidth = Number(raw)
  } catch {}
  try { prefs.lang = win.localStorage.getItem(LANG) } catch {}
  const clean = pickLayoutPrefs(prefs)
  if (prefs.sidebar === 0) clean.sidebar = 0
  return clean
}

function restore(win, layout, prefs, before) {
  const { sidebar, rightbar, contentWidth, lang } = prefs
  if (lang && lang !== before.lang) {
    // watchLanguage() re-reads the workspace key. Its synchronous language
    // notification is ignored while applying this snapshot.
    try {
      win.localStorage.setItem(LANG, lang)
      win.dispatchEvent(new win.StorageEvent('storage', { key: LANG, newValue: lang }))
    } catch {}
  }
  if (sidebar || rightbar) {
    // The root snapshot only hydrates at creation. Invoke its bound drag actions
    // on mounted frames, without changing panel visibility or faking input.
    const actions = layout?.panels ?? layout
    if (sidebar) { try { actions?.setSidebar?.(sidebar) } catch {} }
    if (rightbar) { try { actions?.setRightbar?.(rightbar) } catch {} }
    // ui-layout ignores the first null -> number rightbar change when saving.
    // Seed that value for the next mount too, including on older controllers.
    const frame = { sidebar: sidebar ?? before.sidebar ?? 280, rightbar: rightbar ?? before.rightbar ?? null }
    try { win.localStorage.setItem(FRAME, JSON.stringify(frame)) } catch {}
  }
  if (contentWidth) {
    try { win.localStorage.setItem(CONTENT, String(contentWidth)) } catch { return }
    // Existing bodies won't observe a same-document storage write. Reproduce
    // publishWidths once; future mounts/resizes stay under the native observer.
    for (const body of win.document.querySelectorAll('[data-conversation-content]')) {
      const px = Math.min(contentWidth, Math.max(640, body.offsetWidth - 176))
      body.style.setProperty('--dsh-chat-user-width', `${px}px`)
    }
  }
}

/** Install once after detecting space mode. Returns a synchronous disposer. */
export function installLayoutPrefs({ ctx, api, win = window }) {
  const url = api + '/hall/layout-prefs'
  const options = { mode: 'same-origin', credentials: 'same-origin', cache: 'no-store', redirect: 'error' }
  let disposed = false, applying = false, writing = false, retries = 0
  let layout, unsubscribe, mountTimer, saveTimer, saved
  let observed = current(win), pending = {}
  const changed = new Set()

  function schedule(delay) {
    clearTimeout(saveTimer)
    saveTimer = setTimeout(flush, delay)
  }

  async function flush() {
    clearTimeout(saveTimer)
    if (writing || retries > 2 || !Object.keys(pending).length) return
    const patch = pending
    pending = {}
    writing = true
    try {
      const response = await win.fetch(url, { ...options, method: 'POST', keepalive: true,
        headers: { 'content-type': 'application/json' }, body: JSON.stringify(patch) })
      if (!response.ok) throw Error()
      retries = 0
    } catch {
      pending = { ...patch, ...pending }
      retries++
    } finally {
      writing = false
      if (Object.keys(pending).length && !retries) void flush()
      else if (!disposed && retries > 0 && retries <= 2) schedule(500 * retries)
    }
  }

  function sample() {
    if (disposed || applying) return
    const next = current(win)
    for (const key of Object.keys(next)) {
      if (next[key] === observed[key]) continue
      // A rightbar drag can populate the entire cache for the first time.
      // Its incidental default sidebar must not veto a delayed hydration.
      if (key === 'sidebar' && observed.sidebar === undefined && next.sidebar === 280) continue
      changed.add(key) // A drag before the GET resolves wins over the saved value.
      if (key === 'sidebar' && (!next.sidebar || (observed.sidebar === 0 && next.sidebar === 280))) continue
      pending[key] = next[key]
      retries = 0
      schedule(180)
    }
    // Missing/malformed storage is not a resize. In particular, a null
    // rightbar may reappear in DSH's cache on the next sidebar drag.
    Object.assign(observed, next)
  }

  function commit() {
    if (disposed || applying) return
    sample()
    void flush()
  }
  function hidden() { if (win.document.visibilityState === 'hidden') commit() }
  function hydrate() {
    if (disposed || !saved) return
    sample()
    for (const key of changed) delete saved[key]
    applying = true
    try { restore(win, layout, saved, observed) } finally {
      observed = current(win)
      saved = undefined
      applying = false
    }
  }
  // The slots dependency can resolve before ui-layout. Wait briefly for it;
  // no page reload, perpetual poll, global Storage patches or DOM observers.
  function attach(attempt = 0) {
    try { layout = ctx.get('layout') } catch {}
    if (!layout && attempt < 20) {
      mountTimer = setTimeout(() => attach(attempt + 1), 100)
      return
    }
    mountTimer = undefined
    // panelInfo forwards the whole instance subscription (ui-layout/index.ts).
    try { unsubscribe = layout?.panelInfo?.subscribe(sample) } catch {}
    hydrate()
  }
  attach()
  win.addEventListener('pointerup', commit)
  win.addEventListener('pointercancel', commit)
  win.addEventListener('pagehide', commit)
  win.addEventListener(LANGUAGE_EVENT, commit)
  win.document.addEventListener('visibilitychange', hidden)
  void win.fetch(url, options).then(res => res.ok ? res.json() : null).then(result => {
    if (disposed || !result?.ok) return
    saved = pickLayoutPrefs(result.prefs)
    if (!mountTimer) hydrate()
  }).catch(() => {})
  return () => {
    if (disposed) return
    commit()
    disposed = true
    clearTimeout(mountTimer)
    unsubscribe?.()
    win.removeEventListener('pointerup', commit)
    win.removeEventListener('pointercancel', commit)
    win.removeEventListener('pagehide', commit)
    win.removeEventListener(LANGUAGE_EVENT, commit)
    win.document.removeEventListener('visibilitychange', hidden)
  }
}
