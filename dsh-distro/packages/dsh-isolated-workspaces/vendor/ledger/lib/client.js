















































window.__ModuleLoader__.load({
  id: "dsh-ledger-memory",
  factory: (require) => {
    "use strict";

    const React = require("react");
    const h = React.createElement;
    const { useState, useEffect, useCallback, useRef } = React;




    const PLUGIN_ID = "dsh-ledger-memory";
    const SLOT = "settings.section";

    const SECTION_ID = "project-ledger";

    const SECTION_ORDER = 45;






    const LABEL = "项目台账（台账 / 压缩 / 日志）";
    const API_BASE = "/" + PLUGIN_ID + "-settings";
    const API_CONFIG = API_BASE + "/config.json";

    const API_BROADCAST = API_BASE + "/broadcast.json";

    const API_EXTENSIONS = API_BASE + "/extensions.json";
    const CSS_ID = PLUGIN_ID + "/client.css";


    const TIERS_PLACEHOLDER = "0.3, 0.5, 0.7";























    const PANEL_TABS = [
      {
        key: "general",
        title: "常规",
        hint: "日常真正会调的那几项。其余都能用，不必动。",
        keys: ["highFidelityCompactRatio", "settingPrecedence", "autoCompact", "midTurnCompact", "maxActiveLines", "turnEndOffer"],
      },
      {
        key: "inject",
        title: "注入",
        hint: "决定模型每一回合会看到多少、看到什么。",
        keys: ["blockInjection", "fileAnchor", "maxReadChars", "capsuleMaxChars"],
      },
      {
        key: "extensions",
        title: "扩展记忆",
        hint: "按项目管理你自己的记忆单元（Boss 机制、术语表、约定…）。",
        kind: "extensions",
      },
      { key: "advanced", title: "高级", hint: "排障与极端调优用。改错了会变吵、变慢。", rest: true },
    ];










    const HIDDEN_KEYS = ["diagFile", "mode"];


    const diagnostics = { slots: {}, errors: [], at: null };

    function recordSlot(id, ok, message) {
      diagnostics.slots[id] = ok ? { ok: true } : { ok: false, message: String(message || "") };
      if (!ok) diagnostics.errors.push(id + ": " + String(message || ""));
    }

    function safeRegister(ctx, options, component) {
      try {
        const d = ctx.slots.register(options, component);
        recordSlot(options.id || options.key || "(unnamed)", true);
        return typeof d === "function" ? d : () => {};
      } catch (e) {
        recordSlot(options.id || options.key || "(unnamed)", false, e && e.message ? e.message : String(e));
        return () => {};
      }
    }

    function errText(e) {
      if (e === undefined || e === null) return "未知错误";
      if (typeof e === "string") return e;
      if (e.message) return e.message;
      try {
        return JSON.stringify(e);
      } catch {
        return String(e);
      }
    }













    function parseTiers(text) {
      if (typeof text !== "string") return [];
      return text
        .split(/[,，\s]+/)
        .map((s) => s.trim())
        .filter((s) => s !== "")
        .map((s) => Number(s))
        .filter((n) => Number.isFinite(n) && n > 0 && n < 1);
    }


    function formatTiers(arr) {
      if (!Array.isArray(arr)) return "";
      return arr.filter((n) => Number.isFinite(n)).join(", ");
    }







    function valueToPatch(spec, uiValue) {
      if (spec.kind === "levels") return { [spec.key]: uiValue };
      if (spec.kind === "tiers") return { [spec.key]: parseTiers(uiValue) };
      if (spec.kind === "number") {
        const n = Number(uiValue);
        return { [spec.key]: Number.isFinite(n) ? n : undefined };
      }


      if (spec.kind === "choice") {
        return { [spec.key]: typeof uiValue === "string" && uiValue !== "" ? uiValue : undefined };
      }
      return { [spec.key]: uiValue };
    }


















    function settingsToUi(spec, settings) {
      const v = settings === undefined ? undefined : settings[spec.key];
      if (spec.kind === "tiers") return formatTiers(v);
      if (spec.kind === "levels") return v === undefined || v === null ? {} : v;
      if (spec.kind === "number") return v === undefined || v === null ? "" : String(v);



      if (spec.kind === "choice") return typeof v === "string" ? v : "";
      return v === true;
    }


    function sameValue(a, b) {
      if (a === b) return true;
      if (Array.isArray(a) && Array.isArray(b)) {
        return a.length === b.length && a.every((x, i) => x === b[i]);
      }
      if (a && b && typeof a === "object" && typeof b === "object") {
        const ka = Object.keys(a);
        const kb = Object.keys(b);
        return ka.length === kb.length && ka.every((k) => sameValue(a[k], b[k]));
      }
      return false;
    }








    function diffPatch(specs, draft, saved) {
      const out = {};
      for (const spec of specs) {
        const next = valueToPatch(spec, draft[spec.key]);
        const prev = saved === undefined ? undefined : saved[spec.key];
        if (next[spec.key] === undefined) continue;
        if (!sameValue(next[spec.key], prev)) Object.assign(out, next);
      }
      return out;
    }




    async function fetchJson(url, options) {
      const opts = Object.assign({ credentials: "same-origin", cache: "no-store" }, options || {});
      const res = await fetch(url, opts);
      const text = await res.text();
      let data;
      try {
        data = text ? JSON.parse(text) : {};
      } catch {
        throw new Error("宿主返回的不是 JSON（HTTP " + res.status + "）：" + text.slice(0, 200));
      }
      if (!res.ok && data && data.ok !== true) throw new Error(data.error || "HTTP " + res.status);
      return data;
    }

    function postJson(url, body) {
      return fetchJson(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    }




    const CSS = `























.pl-settings {
  display: flex; flex-direction: column;













  height: auto; min-height: 0;
  padding: 0;
  color: var(--dsw-alias-label-primary);
  font-size: 14.5px; line-height: 22px;
  container-type: inline-size;
}

.pl-settings--plain { height: auto; padding: 4px 2px 18px; gap: 14px; }















.pl-settings__tabs {





  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(96px, 1fr));
  gap: 4px; padding: 4px;
  background: var(--dsw-alias-bg-module-platform, var(--dsw-alias-bg-layer-1));
  border-radius: 12px;
  margin-bottom: 14px;
}
.pl-settings__tab {
  min-width: 0; min-height: 36px;
  display: inline-flex; align-items: center; justify-content: center; gap: 6px;
  padding: 7px 8px;
  font: inherit; font-size: 13.5px; line-height: 20px; white-space: nowrap;
  cursor: pointer;
  background: transparent; border: 0; border-radius: 9px;
  color: var(--dsw-alias-label-secondary, var(--dsw-alias-label-primary));
  transition: color .15s, background-color .15s, box-shadow .15s;
}
.pl-settings__tab:hover {
  color: var(--dsw-alias-label-primary);
  background: color-mix(in srgb, currentColor 6%, transparent);
}
.pl-settings__tab:focus-visible {
  outline: 2px solid var(--dsw-alias-border-l3, var(--dsw-alias-brand-primary)); outline-offset: 1px;
}
.pl-settings__tab--on,
.pl-settings__tab--on:hover {




  background: var(--dsw-alias-bg-layer-1, #fff);
  color: var(--dsw-alias-label-primary);
  font-weight: 600;
  box-shadow: 0 1px 3px #0001;
}

.pl-settings__tab-badge {
  flex: none; min-width: 16px; padding: 0 5px;
  font-size: 12px; font-weight: 500; line-height: 18px; text-align: center;
  border-radius: 999px;
  background: color-mix(in srgb, currentColor 8%, transparent);
  color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary, var(--dsw-alias-label-primary)));
}

.pl-settings__tab--on .pl-settings__tab-badge {
  background: color-mix(in srgb, currentColor 12%, transparent);
  color: var(--dsw-alias-label-primary);
}






.pl-settings__switch {
  position: relative;
  display: inline-flex; align-items: center; flex: none;
  width: 40px; height: 24px; cursor: pointer;
}
.pl-settings__switch input {
  position: absolute; inset: 0; width: 100%; height: 100%;
  margin: 0; opacity: 0; cursor: pointer; z-index: 1;
}
.pl-settings__switch-track {
  display: block; box-sizing: border-box;
  width: 40px; height: 24px; padding: 2px;
  border-radius: 999px;
  background: color-mix(in srgb, currentColor 14%, transparent);
  border: 1px solid var(--dsw-alias-border-l2);
  transition: background-color .16s, border-color .16s;
}
.pl-settings__switch-knob {
  display: block; width: 18px; height: 18px; border-radius: 999px;



  background: #fff;
  border: 1px solid color-mix(in srgb, currentColor 22%, transparent);
  box-shadow: 0 1px 2px #0003;
  transition: transform .16s;
}
.pl-settings__switch--on .pl-settings__switch-track {
  background: color-mix(in srgb, currentColor 34%, transparent);
  border-color: color-mix(in srgb, currentColor 42%, transparent);
}
.pl-settings__switch--on .pl-settings__switch-knob { transform: translateX(16px); }
.pl-settings__switch input:focus-visible + .pl-settings__switch-track {
  outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px;
}
.pl-settings__switch input:disabled { cursor: not-allowed; }
.pl-settings__switch input:disabled + .pl-settings__switch-track { opacity: .45; }




.pl-settings__ctl-wrap--num {












  --pl-num-w: 72px;
  display: flex; align-items: center; gap: 8px; min-width: 0;
  flex: none; flex-wrap: nowrap; justify-content: flex-end;
}
.pl-settings__range-input {












  flex: 0 0 var(--pl-num-w);
  width: var(--pl-num-w); min-width: 0; max-width: var(--pl-num-w);
  height: 24px;
  margin: 0; padding: 0;
  background: transparent; border: 0; border-radius: 0;
  cursor: pointer;
  -webkit-appearance: none; appearance: none;
}

.pl-settings__range-input::-webkit-slider-runnable-track {
  height: 4px;
  border: 0;
  border-radius: 999px;
  background: color-mix(in srgb, currentColor 18%, transparent);
}


.pl-settings__range-input::-webkit-slider-thumb {
  -webkit-appearance: none; appearance: none;
  width: 14px; height: 14px;
  margin-top: -5px;
  border-radius: 999px;
  background: #fff;
  border: 1px solid color-mix(in srgb, currentColor 45%, transparent);
  box-shadow: 0 1px 3px #0003;
  cursor: pointer;
}

.pl-settings__range-input::-moz-range-track {
  height: 4px; border: 0; border-radius: 999px;
  background: color-mix(in srgb, currentColor 18%, transparent);
}
.pl-settings__range-input::-moz-range-thumb {
  width: 14px; height: 14px; border-radius: 999px;
  background: #fff;
  border: 1px solid color-mix(in srgb, currentColor 45%, transparent);
  box-shadow: 0 1px 3px #0003;
  cursor: pointer;
}
.pl-settings__range-input:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 4px;
}
.pl-settings__range-input:disabled { opacity: .45; cursor: not-allowed; }
.pl-settings__num-box {
  display: inline-flex; align-items: center; gap: 4px; flex: none;
}
.pl-settings__unit {




  display: inline-block;
  box-sizing: border-box;
  min-width: 2.6em;
  text-align: left;
  font-size: 13px; color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary));
  white-space: nowrap;
}


.pl-settings__btn--primary {
  background: color-mix(in srgb, currentColor 10%, transparent);
  border-color: color-mix(in srgb, currentColor 32%, transparent);
  color: var(--dsw-alias-label-primary);
  font-weight: 600;
}
.pl-settings__btn--primary:hover:not(:disabled) {
  background: color-mix(in srgb, currentColor 15%, transparent);
}
.pl-settings__btn--danger {
  color: #b3261e;
  border-color: color-mix(in srgb, #b3261e 38%, transparent);
}
.pl-settings__btn--danger:hover:not(:disabled) {
  background: color-mix(in srgb, #b3261e 9%, transparent);
}
.pl-settings__btn:disabled { opacity: .5; cursor: not-allowed; }




.pl-ext { display: flex; flex-direction: column; gap: 12px; }
.pl-ext__top {
  display: flex; align-items: flex-end; gap: 10px; flex-wrap: wrap;
  justify-content: space-between;
}
.pl-ext__pick { display: inline-flex; flex-direction: column; gap: 4px; font-size: 13px; color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary)); }
.pl-ext__pick select,
.pl-ext__input {
  font: inherit; font-size: 14px; line-height: 20px;
  min-height: 30px; padding: 4px 8px;
  color: var(--dsw-alias-label-primary);
  background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--dsw-alias-border-l2); border-radius: 8px;
  min-width: 180px;
}
.pl-ext__input { flex: 1 1 220px; min-width: 0; }
.pl-ext__card {
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 12px;
  padding: 2px 16px;
}
.pl-ext__card-head {
  display: flex; align-items: baseline; justify-content: space-between; gap: 10px;
  padding: 12px 0 8px;
  border-bottom: 1px solid var(--dsw-alias-border-l2);
}
.pl-ext__card-title { font-size: 14.5px; font-weight: 600; color: var(--dsw-alias-label-primary); }
.pl-ext__card-hint { font-size: 13px; color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary)); }
.pl-ext__card-body { display: flex; flex-direction: column; gap: 10px; padding: 12px 0; }
.pl-ext__field { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.pl-ext__flabel {
  flex: none; min-width: 96px; font-size: 14px;
  color: var(--dsw-alias-label-secondary, var(--dsw-alias-label-primary));
}
.pl-ext__modehint {
  font-size: 13px; line-height: 19px;
  color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary));
  padding-left: 106px;
}
.pl-ext__form-actions { display: flex; justify-content: flex-end; padding-top: 2px; }
.pl-ext__list { display: flex; flex-direction: column; }
.pl-ext__item {
  display: flex; align-items: flex-start; gap: 12px; justify-content: space-between;
  padding: 10px 0; flex-wrap: wrap;
}
.pl-ext__item + .pl-ext__item { border-top: 1px solid var(--dsw-alias-border-l2); }
.pl-ext__item-main { display: flex; flex-direction: column; gap: 3px; flex: 1 1 260px; min-width: 0; }
.pl-ext__item-name { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; font-size: 14.5px; font-weight: 500; color: var(--dsw-alias-label-primary); }
.pl-ext__badge {
  padding: 0 6px; border-radius: 999px;
  font-size: 12px; font-weight: 500; line-height: 18px;
  background: color-mix(in srgb, currentColor 9%, transparent);
  color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary));
}
.pl-ext__badge--on { background: color-mix(in srgb, currentColor 18%, transparent); color: var(--dsw-alias-label-primary); }
.pl-ext__item-desc { font-size: 13.5px; line-height: 20px; color: var(--dsw-alias-label-secondary, var(--dsw-alias-label-primary)); }
.pl-ext__item-usage {
  font-size: 12.5px; line-height: 18px; word-break: break-all;
  color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary));
}
.pl-ext__item-actions { display: flex; align-items: center; gap: 8px; flex: none; }
.pl-ext__confirm {
  display: flex; flex-direction: column; gap: 8px;
  padding: 10px 12px; border-radius: 10px;
  border: 1px solid color-mix(in srgb, #b3261e 40%, transparent);
  background: color-mix(in srgb, #b3261e 6%, transparent);
}
.pl-ext__confirm-text { font-size: 14px; line-height: 21px; color: var(--dsw-alias-label-primary); }
.pl-ext__confirm-actions { display: flex; justify-content: flex-end; gap: 8px; }












.pl-settings__scroll {
  display: flex; flex-direction: column; gap: 14px;
  padding: 14px 2px 18px;
}
.pl-settings__intro {
  max-width: 720px; padding: 10px 12px;
  font-size: 14px; line-height: 21px;
  color: var(--dsw-alias-label-secondary, var(--dsw-alias-label-primary));
  background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--dsw-alias-border-l1); border-radius: 10px;
}




.pl-settings__card {
  display: flex; flex-direction: column;
  border: 1px solid var(--dsw-alias-border-l2); border-radius: 12px;
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  overflow: hidden;
}
.pl-settings__card-head {
  display: flex; align-items: baseline; gap: 8px; flex-wrap: wrap;
  padding: 11px 14px;
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-primary);
  border-bottom: 1px solid var(--dsw-alias-border-l1);
}
.pl-settings__card-title {
  font-size: 14.5px; font-weight: 600; line-height: 22px;
  color: var(--dsw-alias-label-primary);
}
.pl-settings__card-hint {
  font-size: 13px; line-height: 19px;
  color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary, var(--dsw-alias-label-primary)));
}
.pl-settings__card-body { display: flex; flex-direction: column; }




.pl-settings__row {
  display: flex; flex-wrap: wrap; align-items: center;
  justify-content: space-between; gap: 8px 14px;
  min-height: 34px; box-sizing: border-box;
  padding: 10px 14px;
  color: var(--dsw-alias-label-primary);
}

.pl-settings__row + .pl-settings__row,
.pl-settings__row--stack + .pl-settings__row {
  border-top: 1px solid var(--dsw-alias-border-l2);
}
.pl-settings__row--stack { flex-direction: column; align-items: stretch; }


.pl-settings__row--emphasis { border-left: 3px solid var(--dsw-alias-brand-primary); }
.pl-settings__row--stack.pl-settings__row--emphasis { border-left: 3px solid var(--dsw-alias-brand-primary); }










.pl-settings__main { flex: 1 1 200px; min-width: 0; display: flex; flex-direction: column; gap: 3px; }











.pl-settings__row:not(.pl-settings__row--stack) {








  --pl-ctl-w: 192px;
  display: grid;
  grid-template-columns: minmax(0, 1fr) var(--pl-ctl-w);
  align-items: center;
  column-gap: 12px; row-gap: 2px;
}




.pl-settings__row:not(.pl-settings__row--stack) > .pl-settings__label-line {
  grid-column: 1; grid-row: 1;
}
.pl-settings__row:not(.pl-settings__row--stack) > .pl-settings__ctl {
  grid-column: 2; grid-row: 1;

  justify-content: flex-end;
  min-width: 0;
}
.pl-settings__row:not(.pl-settings__row--stack) > .pl-settings__hint {
  grid-column: 1 / -1; grid-row: 2;
}
.pl-settings__row:not(.pl-settings__row--stack) > .pl-settings__scope-warn {
  grid-column: 1 / -1; grid-row: 3;
}

.pl-settings__row--stack > .pl-settings__main { flex: 0 1 auto; }
.pl-settings__label-line { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.pl-settings__label {
  font-size: 14.5px; font-weight: 500; line-height: 22px;
  color: var(--dsw-alias-label-primary);
}

.pl-settings__hint {
  font-size: 13px; line-height: 19px;
  color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary, var(--dsw-alias-label-primary)));
}
.pl-settings__hint-text {
  display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2;
  overflow: hidden;
}
.pl-settings__hint--open .pl-settings__hint-text {
  display: block; -webkit-line-clamp: unset; overflow: visible;
}
.pl-settings__hint-more {
  display: inline-flex; align-items: center; gap: 3px;
  margin-top: 2px; padding: 0; border: 0; background: none;
  font: inherit; font-size: 13px; line-height: 19px; cursor: pointer;
  color: var(--dsw-alias-label-secondary, var(--dsw-alias-label-primary));
}

.pl-settings__hint-more::after {
  content: ""; width: 5px; height: 5px; margin-top: -2px;
  border: solid currentColor; border-width: 0 1.5px 1.5px 0;
  transform: rotate(45deg); transition: transform .15s;
}
.pl-settings__hint--open .pl-settings__hint-more::after { margin-top: 2px; transform: rotate(-135deg); }
.pl-settings__hint-more:hover { color: var(--dsw-alias-label-primary); }
.pl-settings__hint-more:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 1px; border-radius: 3px;
}



.pl-settings__tag {
  flex: none; padding: 0 6px; border-radius: 999px;
  font-size: 11.5px; font-weight: 500; line-height: 18px;
  background: var(--dsw-alias-bg-module-platform, var(--dsw-alias-bg-layer-2));
  color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary, var(--dsw-alias-label-primary)));
  border: 1px solid var(--dsw-alias-border-l2);
}
.pl-settings__scope-warn {
  margin-top: 4px; padding: 6px 10px; border-radius: 8px;
  font-size: 13px; line-height: 19px;
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-secondary, var(--dsw-alias-label-primary));
  border-left: 3px solid var(--dsw-alias-state-warn-primary);
}


.pl-settings__ctl { flex: 0 0 auto; display: flex; align-items: center; gap: 8px; }
.pl-settings__ctl-wrap { display: flex; flex-direction: column; align-items: flex-end; gap: 3px; }
.pl-settings__range {
  font-size: 12px; line-height: 17px; white-space: nowrap;
  color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary, var(--dsw-alias-label-primary)));
  font-variant-numeric: tabular-nums;
}
.pl-settings__levels { display: flex; flex-wrap: wrap; gap: 12px; padding-top: 2px; }
.pl-settings__lvl {
  display: flex; align-items: center; gap: 6px;
  font-size: 13.5px; line-height: 20px; color: var(--dsw-alias-label-primary);
}
.pl-settings__num {


  width: var(--pl-num-w, 72px); box-sizing: border-box; padding: 5px 9px;
  font: inherit; font-size: 14px; border-radius: 8px;
  background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary);
  border: 1px solid var(--dsw-alias-border-l2);






  -moz-appearance: textfield;
  appearance: textfield;
}
.pl-settings__num::-webkit-outer-spin-button,
.pl-settings__num::-webkit-inner-spin-button {
  -webkit-appearance: none;
  appearance: none;
  margin: 0;
}
.pl-settings__num:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 0;
  border-color: transparent;
}
.pl-settings__num:disabled { opacity: .55; cursor: not-allowed; }
.pl-settings__num--wide { width: 176px; }












.pl-settings .pl-settings__num { border-radius: 8px; }
.pl-settings .pl-settings__range-input { border-radius: 0; background: transparent; }
.pl-settings .pl-settings__switch input { border-radius: 0; }


.pl-settings__row input[type="checkbox"],
.pl-settings__row input[type="radio"],
.pl-settings__lvl input[type="checkbox"] {
  flex: none; width: 15px; height: 15px; margin: 0;
  accent-color: var(--dsw-alias-brand-primary); cursor: pointer;
}
.pl-settings__row input:disabled,
.pl-settings__lvl input:disabled { cursor: not-allowed; opacity: .55; }


.pl-settings__choices { display: flex; flex-direction: column; gap: 6px; width: 100%; padding-top: 2px; }
.pl-settings__choice {
  display: flex; gap: 9px; align-items: flex-start; cursor: pointer;
  padding: 9px 11px; border-radius: 9px;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  transition: border-color .15s, background-color .15s;
}
.pl-settings__choice:hover { border-color: var(--dsw-alias-label-secondary, var(--dsw-alias-border-l1)); }
.pl-settings__choice--on {
  border-color: var(--dsw-alias-brand-primary);
  background: var(--dsw-alias-bg-layer-2);
}
.pl-settings__choice input { margin-top: 3px; }
.pl-settings__choice-body { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.pl-settings__choice-label { font-size: 14px; line-height: 21px; color: var(--dsw-alias-label-primary); }
.pl-settings__choice-hint {
  font-size: 13px; line-height: 19px;
  color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary, var(--dsw-alias-label-primary)));
}





.pl-settings__bar {
  flex: none; display: flex; flex-wrap: wrap; align-items: center; gap: 8px;
  padding: 12px 2px 2px;
  border-top: 1px solid var(--dsw-alias-border-l1);
}
.pl-settings__bar-msg { flex: none; padding: 0 2px 8px; font-size: 13.5px; line-height: 20px; }

.pl-settings__btn--push { margin-left: auto; }

.pl-settings__btn {
  display: inline-flex; align-items: center; justify-content: center;
  min-height: 32px; padding: 6px 16px;
  font: inherit; font-size: 14px; font-weight: 500; cursor: pointer;
  border-radius: 8px;





  background: color-mix(in srgb, currentColor 17%, transparent);
  color: var(--dsw-alias-label-primary);
  border: 1px solid color-mix(in srgb, currentColor 30%, transparent);
  transition: opacity .15s, border-color .15s, background-color .15s;
}
.pl-settings__btn:hover:not(:disabled) {
  background: color-mix(in srgb, currentColor 23%, transparent);
}
.pl-settings__btn:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px;
}
.pl-settings__btn:disabled { opacity: .45; cursor: not-allowed; }
.pl-settings__btn--ghost {
  background: transparent; color: var(--dsw-alias-label-primary);
  border: 1px solid var(--dsw-alias-border-l2);
}
.pl-settings__btn--ghost:hover:not(:disabled) {
  opacity: 1; border-color: var(--dsw-alias-label-secondary, var(--dsw-alias-border-l1));
}

.pl-settings__msg { font-size: 13.5px; line-height: 20px; }
.pl-settings__msg--ok { color: var(--dsw-alias-state-success-primary); }
.pl-settings__msg--err { color: var(--dsw-alias-state-error-primary); }
.pl-settings__msg--warn { color: var(--dsw-alias-state-warn-primary); }

.pl-settings__note {
  padding: 10px 12px; border-radius: 10px;
  font-size: 13.5px; line-height: 20px;
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-secondary, var(--dsw-alias-label-primary));
  border: 1px solid var(--dsw-alias-border-l1);
}
.pl-settings__mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }











@container (max-width: 640px) {
  .pl-settings__ctl-wrap--num { --pl-num-w: 64px; }
  .pl-settings__row:not(.pl-settings__row--stack) { --pl-ctl-w: 176px; }
}
@container (max-width: 460px) {
  .pl-settings__ctl-wrap--num { --pl-num-w: 56px; }
  .pl-settings__row:not(.pl-settings__row--stack) { --pl-ctl-w: 160px; }
  .pl-settings__row { gap: 6px 10px; padding: 9px 11px; }
}
@container (max-width: 360px) {

  .pl-settings__main { flex: 1 1 100%; }
  .pl-settings__ctl { flex: 1 1 100%; justify-content: flex-start; }
  .pl-settings__ctl-wrap { align-items: flex-start; }
  .pl-settings__row { padding: 10px 11px; }
  .pl-settings__card-head { padding: 10px 11px; }
  .pl-settings__tab { padding: 5px 9px; }
  .pl-settings__btn { padding: 6px 12px; }
}
`;

    function installCss(ctx) {
      return ctx.effect(() => {
        if (typeof document === "undefined") return () => {};
        if (document.querySelector('style[data-plugin-css="' + CSS_ID + '"]') !== null) return () => {};
        const tag = document.createElement("style");
        tag.dataset.plugin = PLUGIN_ID;
        tag.dataset.pluginCss = CSS_ID;
        tag.textContent = CSS;
        document.head.appendChild(tag);
        return () => {
          tag.remove();
        };
      }, PLUGIN_ID + ": styles");
    }















    const HINT_FOLD_CHARS = 60;

    function firstSentence(text) {
      const s = typeof text === "string" ? text : "";
      if (s.length <= HINT_FOLD_CHARS) return s;



      const shorter = (v) => typeof v === "string" && v.length < s.length;

      const tail = s.slice(HINT_FOLD_CHARS);


      const m = /[。！？]/.exec(tail);
      if (m !== null) {
        const cand = s.slice(0, HINT_FOLD_CHARS + m.index + 1);
        if (shorter(cand)) return cand;
      }






      const weak = /[；;—–⇒\s]/.exec(tail);
      if (weak !== null) {
        const cand = s.slice(0, HINT_FOLD_CHARS + weak.index);
        if (shorter(cand)) return cand;
      }








      const cut = Math.min(HINT_FOLD_CHARS - 1, s.length - 1);
      return s.slice(0, Math.max(1, cut)) + "…";
    }


    function Hint(props) {
      const text = typeof props.text === "string" ? props.text : "";
      const [open, setOpen] = useState(false);
      if (text === "") return null;



      const st = props.style;

      if (text.length <= HINT_FOLD_CHARS) {
        return h(
          "div",
          { className: "pl-settings__hint", style: st },
          h("span", { className: "pl-settings__hint-text" }, text)
        );
      }
      return h(
        "div",
        { className: "pl-settings__hint" + (open ? " pl-settings__hint--open" : ""), style: st },
        h("span", { className: "pl-settings__hint-text" }, text),
        h(
          "button",
          {
            className: "pl-settings__hint-more",
            type: "button",
            "aria-expanded": open,
            onClick: () => setOpen(!open),
          },
          open ? "收起" : "展开"
        )
      );
    }


    function ScopeTag(props) {
      if (props.scopeNote !== "project-first" || props.projectFirst !== true) return null;
      return h("span", { className: "pl-settings__tag" }, "仅影响本项目");
    }


    function ScopeNote(props) {
      if (props.scopeNote !== "project-first" || props.projectFirst !== true) return null;
      return h(
        "div",
        { className: "pl-settings__scope-warn", style: props.style },
        "本项以项目清单为准，每个项目使用自身 .dsh-ledger.json 中的取值。" +
          "实际生效值见每回合注入的「当前设置」快照。"
      );
    }




























    function Row(props) {
      const cls =
        "pl-settings__row" +
        (props.stack === true ? " pl-settings__row--stack" : "") +
        (props.emphasis === true ? " pl-settings__row--emphasis" : "");
      const stack = props.stack === true;



      const rowStyle = stack
        ? {
            display: "flex",
            flexDirection: "column",
            alignItems: "stretch",
            justifyContent: "flex-start",
            flexWrap: "nowrap",
            gap: "6px",
            minWidth: 0,
            boxSizing: "border-box",
          }
        : {
            display: "grid",

            gridTemplateColumns: "minmax(0, 1fr) var(--pl-ctl-w, 192px)",
            columnGap: "12px",
            rowGap: "3px",
            alignItems: "center",
            justifyContent: "normal",
            minWidth: 0,
            boxSizing: "border-box",
          };

      const labelStyle = {
        display: "flex",
        alignItems: "center",
        flexWrap: "nowrap",
        gap: "6px",
        minWidth: 0,
        ...(stack ? {} : { gridColumn: "1", gridRow: "1" }),
      };

      const ctlStyle = {
        display: "flex",
        alignItems: "center",
        flexWrap: "nowrap",
        gap: "8px",
        minWidth: 0,

        ...(stack ? { justifyContent: "flex-start" } : { gridColumn: "2", gridRow: "1", justifyContent: "flex-end" }),
      };


      const fullRow = stack ? {} : { gridColumn: "1 / -1" };

      return h("div", { className: cls, style: rowStyle }, [
        h(
          "div",
          { key: "l", className: "pl-settings__label-line", style: labelStyle },
          h("span", { key: "t", className: "pl-settings__label" }, props.label),
          h(ScopeTag, { key: "g", scopeNote: props.scopeNote, projectFirst: props.projectFirst })
        ),
        h("div", { key: "c", className: "pl-settings__ctl", style: ctlStyle }, props.children),
        props.hint
          ? h(Hint, {
              key: "h",
              text: props.hint,
              style: { ...fullRow, ...(stack ? {} : { gridRow: "2" }), minWidth: 0 },
            })
          : null,
        h(ScopeNote, {
          key: "s",
          scopeNote: props.scopeNote,
          projectFirst: props.projectFirst,
          style: { ...fullRow, ...(stack ? {} : { gridRow: "3" }), minWidth: 0 },
        }),
      ]);
    }










    function BoolRow(props) {
      const { spec, value, onChange, disabled } = props;
      return h(
        Row,
        {
          label: spec.label,
          hint: spec.hint,
          emphasis: spec.emphasis,
          scopeNote: spec.scopeNote,
          projectFirst: props.projectFirst,
        },
        [
          h(
            "label",
            {
              key: "sw",
              className: "pl-settings__switch" + (value === true ? " pl-settings__switch--on" : ""),
            },
            [
              h("input", {
                key: "c",
                type: "checkbox",
                checked: value === true,
                disabled: disabled === true,
                "aria-label": spec.label,
                onChange: (e) => onChange(e.target.checked),
              }),
              h("span", { key: "t", className: "pl-settings__switch-track", "aria-hidden": "true" }, [
                h("span", { key: "k", className: "pl-settings__switch-knob" }),
              ]),
            ]
          ),
        ]
      );
    }















    function NumberRow(props) {
      const { spec, value, onChange, disabled } = props;
      const hasRange = typeof spec.min === "number" && typeof spec.max === "number";
      const step =
        typeof spec.step === "number" && spec.step > 0
          ? spec.step
          : hasRange && spec.max > spec.min
            ? Number(((spec.max - spec.min) / 50).toPrecision(2))
            : 1;
      const num = typeof value === "number" ? value : Number(value);
      const safe = Number.isFinite(num) ? num : spec.min;

      const slider = hasRange
        ? h("input", {
            key: "r",
            className: "pl-settings__range-input",
            type: "range",
            min: spec.min,
            max: spec.max,
            step,
            value: safe,
            disabled: disabled === true,
            "aria-label": spec.label,
            onChange: (e) => onChange(e.target.value),


            style: {
              flex: "0 0 var(--pl-num-w, 72px)",
              width: "var(--pl-num-w, 72px)",
              minWidth: 0,
              maxWidth: "var(--pl-num-w, 72px)",
              margin: 0,
              padding: 0,
              boxSizing: "border-box",
            },
          })
        : null;

      return h(
        Row,
        {
          label: spec.label,
          hint: spec.hint,
          emphasis: spec.emphasis,
          scopeNote: spec.scopeNote,
          projectFirst: props.projectFirst,
        },
        [
          h(
            "div",
            {
              key: "w",
              className: "pl-settings__ctl-wrap pl-settings__ctl-wrap--num",





              style: {
                display: "flex",
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "flex-end",
                flexWrap: "nowrap",
                gap: "8px",
                flex: "none",
                minWidth: 0,
                maxWidth: "100%",
              },
            },
            [
              slider,
              h(
                "div",
                {
                  key: "n",
                  className: "pl-settings__num-box",

                  style: {
                    display: "inline-flex",
                    alignItems: "center",
                    gap: "4px",
                    flex: "none",
                    whiteSpace: "nowrap",
                  },
                },
                [
                  h("input", {
                    key: "i",
                    className: "pl-settings__num",
                    type: "number",
                    value: safe,
                    min: spec.min,
                    max: spec.max,
                    step,
                    disabled: disabled === true,
                    "aria-label": spec.label + "（精确值）",
                    onChange: (e) => onChange(e.target.value),


                    style: {
                      width: "var(--pl-num-w, 72px)",
                      minWidth: 0,
                      maxWidth: "var(--pl-num-w, 72px)",
                      boxSizing: "border-box",
                      flex: "none",
                    },
                  }),
                  spec.unit
                    ? h(
                        "span",
                        {
                          key: "u",
                          className: "pl-settings__unit",

                          style: { minWidth: "2.6em", textAlign: "left", flex: "none", whiteSpace: "nowrap" },
                        },
                        spec.unit
                      )
                    : null,
                ]
              ),
            ]
          ),
        ]
      );
    }









    function ChoiceRow(props) {
      const { spec, value, onChange, disabled } = props;
      const opts = Array.isArray(spec.options) ? spec.options : [];
      return h(
        Row,
        {
          label: spec.label,
          hint: spec.hint,
          stack: true,
          emphasis: spec.emphasis,
          scopeNote: spec.scopeNote,
          projectFirst: props.projectFirst,
        },
        [
          h(
            "div",
            { key: "g", className: "pl-settings__choices", role: "radiogroup", "aria-label": spec.label },
            opts.map((o) =>
              h(
                "label",
                {
                  key: String(o.value),
                  className:
                    "pl-settings__choice" + (String(o.value) === String(value) ? " pl-settings__choice--on" : ""),
                },
                [
                  h("input", {
                    key: "r",
                    type: "radio",
                    name: spec.key,
                    value: o.value,
                    checked: String(o.value) === String(value),
                    disabled: disabled === true,
                    onChange: () => onChange(o.value),
                  }),
                  h("span", { key: "t", className: "pl-settings__choice-body" }, [
                    h("span", { key: "l", className: "pl-settings__choice-label" }, o.label || String(o.value)),
                    o.hint ? h("span", { key: "h", className: "pl-settings__choice-hint" }, o.hint) : null,
                  ]),
                ]
              )
            )
          ),
        ]
      );
    }


    function TiersRow(props) {
      const { spec, value, onChange, disabled } = props;
      return h(
        Row,
        {
          label: spec.label,
          hint: spec.hint,
          emphasis: spec.emphasis,
          scopeNote: spec.scopeNote,
          projectFirst: props.projectFirst,
        },
        [
          h("input", {
            key: "t",
            className: "pl-settings__num pl-settings__num--wide",
            type: "text",
            value: value,
            placeholder: TIERS_PLACEHOLDER,
            disabled: disabled === true,
            "aria-label": spec.label,
            onChange: (e) => onChange(e.target.value),
          }),
        ]
      );
    }


    function LevelsRow(props) {
      const { spec, value, onChange, disabled } = props;
      const levels = ["L0", "L1", "L2", "L3", "L4"];
      const names = {
        L0: "L0 里程碑",
        L1: "L1 回合摘要",
        L2: "L2 文件流水",
        L3: "L3 工具流水",
        L4: "L4 用户原话",
      };
      return h(
        "div",
        {
          className:
            "pl-settings__row pl-settings__row--stack" +
            (spec.emphasis === true ? " pl-settings__row--emphasis" : ""),

          style: {
            display: "flex",
            flexDirection: "column",
            alignItems: "stretch",
            flexWrap: "nowrap",
            gap: "6px",
            minWidth: 0,
            boxSizing: "border-box",
          },
        },
        h(
          "div",
          {
            className: "pl-settings__main",
            style: { display: "flex", flexDirection: "column", gap: "3px", minWidth: 0, flex: "0 1 auto" },
          },
          h(
            "div",
            {
              className: "pl-settings__label-line",
              style: { display: "flex", alignItems: "center", flexWrap: "nowrap", gap: "6px", minWidth: 0 },
            },
            h("span", { className: "pl-settings__label" }, spec.label),
            h(ScopeTag, { scopeNote: spec.scopeNote, projectFirst: props.projectFirst })
          ),
          spec.hint ? h(Hint, { text: spec.hint, style: { minWidth: 0 } }) : null,
          h(ScopeNote, { scopeNote: spec.scopeNote, projectFirst: props.projectFirst, style: { minWidth: 0 } })
        ),
        h(
          "div",
          {
            className: "pl-settings__levels",
            role: "group",
            "aria-label": spec.label,

            style: { display: "flex", flexWrap: "wrap", alignItems: "center", gap: "12px", minWidth: 0 },
          },
          levels.map((k) =>
            h(
              "label",
              {
                key: k,
                className: "pl-settings__lvl",
                style: { display: "flex", alignItems: "center", gap: "6px", flexWrap: "nowrap" },
              },
              h("input", {
                type: "checkbox",
                checked: value[k] === true,
                disabled: disabled === true,
                onChange: (e) => onChange(Object.assign({}, value, { [k]: e.target.checked })),
              }),
              h("span", null, names[k])
            )
          )
        )
      );
    }

    function controlFor(spec, draft, setDraft, disabled, projectFirst) {
      const value = draft[spec.key];
      const set = (v) => setDraft(Object.assign({}, draft, { [spec.key]: v }));
      const common = { key: spec.key, spec, value, disabled, projectFirst };
      if (spec.kind === "boolean") return h(BoolRow, { ...common, onChange: set });
      if (spec.kind === "choice") return h(ChoiceRow, { ...common, onChange: set });
      if (spec.kind === "number") return h(NumberRow, { ...common, onChange: set });
      if (spec.kind === "tiers") return h(TiersRow, { ...common, onChange: set });
      if (spec.kind === "levels") return h(LevelsRow, { ...common, onChange: set });
      return null;
    }














    function buildPages(data) {
      const specs = Array.isArray(data.specs) ? data.specs : [];















      const byKey = new Map();
      for (const spec of specs) {
        if (spec !== null && typeof spec === "object" && typeof spec.key === "string") {
          if (!byKey.has(spec.key)) byKey.set(spec.key, spec);
        }
      }

      const hidden = new Set(HIDDEN_KEYS);
      const named = new Set();
      const pages = [];

      for (const tab of PANEL_TABS) {
        if (tab.rest === true) continue;
        const picked = [];
        for (const k of Array.isArray(tab.keys) ? tab.keys : []) {
          const spec = byKey.get(k);
          if (spec === undefined) continue;
          if (hidden.has(k)) continue;
          picked.push(spec);
          named.add(k);
        }
        pages.push({ key: tab.key, title: tab.title, hint: tab.hint, kind: tab.kind, specs: picked });
      }


      const restTab = PANEL_TABS.find((t) => t.rest === true);
      if (restTab !== undefined) {
        const rest = [];
        for (const [k, spec] of byKey) {
          if (named.has(k) || hidden.has(k)) continue;
          rest.push(spec);
        }
        pages.push({ key: restTab.key, title: restTab.title, hint: restTab.hint, specs: rest });
      }



      const seen = new Set();
      for (const p of pages) for (const s of p.specs) seen.add(s.key);
      const orphans = [];
      for (const [k, spec] of byKey) {
        if (seen.has(k) || hidden.has(k)) continue;
        orphans.push(spec);
      }
      if (orphans.length > 0 && pages.length > 0) {
        pages[pages.length - 1].specs = pages[pages.length - 1].specs.concat(orphans);
      }

      return pages;
    }
















    function ExtensionsPage() {
      const [view, setView] = useState({ loading: true, error: null, data: null });
      const [root, setRoot] = useState("");
      const [msg, setMsg] = useState(null);
      const [busy, setBusy] = useState(false);
      const [pending, setPending] = useState(null);
      const [form, setForm] = useState({ open: false, name: "", description: "", mode: "", inject: false });
      const alive = useRef(true);

      const load = useCallback(() => {
        fetchJson(API_EXTENSIONS)
          .then((data) => {
            if (!alive.current) return;
            setView({ loading: false, error: null, data });
            const first = Array.isArray(data?.projects) && data.projects.length > 0 ? data.projects[0].root : "";
            setRoot((cur) => (cur !== "" && (data?.projects ?? []).some((p) => p.root === cur) ? cur : first));
            if (data?.modes?.length > 0) setForm((f) => (f.mode === "" ? Object.assign({}, f, { mode: data.modes[0].key }) : f));
          })
          .catch((e) => {
            if (!alive.current) return;
            setView({ loading: false, error: errText(e), data: null });
          });
      }, []);

      useEffect(() => {
        alive.current = true;
        load();
        return () => {
          alive.current = false;
        };
      }, [load]);

      const data = view.data ?? {};
      const modes = Array.isArray(data.modes) ? data.modes : [];
      const projects = Array.isArray(data.projects) ? data.projects : [];
      const cur = projects.find((p) => p.root === root) ?? projects[0];


      const send = useCallback(
        (body, okText) => {
          setBusy(true);
          setMsg(null);
          const effectiveRoot = cur?.root ?? root;
          postJson(API_EXTENSIONS, Object.assign({ root: effectiveRoot }, body))
            .then((r) => {
              if (!alive.current) return;
              setBusy(false);
              if (r?.ok === true) {
                setMsg({ kind: "ok", text: okText });
                setPending(null);
                load();
              } else if (r?.needConfirm === true) {
                const matchedExt = ((view.data?.projects ?? []).find((p) => p.root === effectiveRoot) ?? (view.data?.projects ?? [])[0])?.extensions?.find((x) => x.id === body.id);
                setPending({ id: body.id, name: matchedExt?.name ?? body.id ?? "", usage: r?.usage, reason: r?.reason });
              } else {
                setMsg({ kind: "err", text: String(r?.reason ?? r?.error ?? "操作被拒绝。") });
              }
            })
            .catch((e) => {
              if (!alive.current) return;
              setBusy(false);
              setMsg({ kind: "err", text: "请求失败：" + errText(e) });
            });
        },
        [root, load, view.data, cur?.root]
      );

      const card = (title, hint, body) =>
        h(
          "div",
          { className: "pl-ext__card" },
          [
            h("div", { key: "h", className: "pl-ext__card-head" }, [
              h("span", { key: "t", className: "pl-ext__card-title" }, title),
              hint ? h("span", { key: "s", className: "pl-ext__card-hint" }, hint) : null,
            ]),
            h("div", { key: "b", className: "pl-ext__card-body" }, body),
          ]
        );

      if (view.loading) return h("div", { className: "pl-ext" }, h("div", { className: "pl-settings__note" }, "正在读取扩展记忆…"));
      if (view.error !== null) {
        return h(
          "div",
          { className: "pl-ext" },
          [
            h("div", { key: "e", className: "pl-settings__msg pl-settings__msg--err" }, "读取扩展记忆失败：" + view.error),
            h(
              "div",
              { key: "n", className: "pl-settings__note" },
              "扩展记忆是附加能力：读不到它时，台账、压缩、日志全部照常工作。"
            ),
          ]
        );
      }

      if (projects.length === 0) {
        return h(
          "div",
          { className: "pl-ext" },
          h(
            "div",
            { className: "pl-settings__note" },
            "当前没有可配置的项目。扩展记忆按项目存放，需要先有一个用本插件登记过台账的项目，并在一个活跃的对话里打开过它。"
          )
        );
      }
      const list = Array.isArray(cur.extensions) ? cur.extensions : [];
      const modeOf = (k) => modes.find((m) => m.key === k);

      return h(
        "div",
        { className: "pl-ext" },
        [

          h("div", { key: "top", className: "pl-ext__top" }, [
            h("label", { key: "l", className: "pl-ext__pick" }, [
              h("span", { key: "s" }, "项目"),
              h(
                "select",
                {
                  key: "sel",
                  value: cur.root,
                  disabled: busy === true,
                  onChange: (e) => {
                    setRoot(e.target.value);
                    setPending(null);
                    setMsg(null);
                  },
                },
                projects.map((p) => h("option", { key: p.root, value: p.root }, p.name))
              ),
            ]),
            h(
              "button",
              {
                key: "add",
                type: "button",
                className: "pl-settings__btn pl-settings__btn--primary",
                disabled: busy === true || modes.length === 0,
                onClick: () => setForm({ open: !form.open, name: "", description: "", mode: modes[0]?.key ?? "", inject: false }),
              },
              form.open ? "取消新建" : "新建扩展记忆"
            ),
          ]),

          msg === null
            ? null
            : h("div", { key: "m", className: "pl-settings__msg pl-settings__msg--" + msg.kind }, msg.text),


          pending === null
            ? null
            : h("div", { key: "pc", className: "pl-ext__confirm" }, [
                h(
                  "div",
                  { key: "t", className: "pl-ext__confirm-text" },
                  `「${pending.name || pending.id}」里已经有内容（${pending.usage?.detail ?? "有数据"}）。` +
                    "确认删除吗？删除后该单元的文件会被移走，核心记忆不受影响。"
                ),
                h("div", { key: "a", className: "pl-ext__confirm-actions" }, [
                  h(
                    "button",
                    {
                      key: "no",
                      type: "button",
                      className: "pl-settings__btn",
                      disabled: busy === true,
                      onClick: () => setPending(null),
                    },
                    "先不删"
                  ),
                  h(
                    "button",
                    {
                      key: "yes",
                      type: "button",
                      className: "pl-settings__btn pl-settings__btn--danger",
                      disabled: busy === true,
                      onClick: () => send({ op: "delete", id: pending.id, confirm: true }, "已删除。"),
                    },
                    "确认删除"
                  ),
                ]),
              ]),


          form.open === false
            ? null
            : card(
                "新建扩展记忆",
                "给它一个名字、说明它管什么，再选一套管理规则。",
                [
                  h("div", { key: "r1", className: "pl-ext__field" }, [
                    h("span", { key: "l", className: "pl-ext__flabel" }, "名称"),
                    h("input", {
                      key: "i",
                      className: "pl-ext__input",
                      type: "text",
                      value: form.name,
                      placeholder: "例如：Boss 机制记录",
                      disabled: busy === true,
                      onChange: (e) => setForm(Object.assign({}, form, { name: e.target.value })),
                    }),
                  ]),
                  h("div", { key: "r2", className: "pl-ext__field" }, [
                    h("span", { key: "l", className: "pl-ext__flabel" }, "说明"),
                    h("input", {
                      key: "i",
                      className: "pl-ext__input",
                      type: "text",
                      value: form.description,
                      placeholder: "例如：每个 Boss 的技能、弱点、掉落",
                      disabled: busy === true,
                      onChange: (e) => setForm(Object.assign({}, form, { description: e.target.value })),
                    }),
                  ]),
                  h("div", { key: "r3", className: "pl-ext__field" }, [
                    h("span", { key: "l", className: "pl-ext__flabel" }, "模式"),
                    h(
                      "select",
                      {
                        key: "s",
                        className: "pl-ext__input",
                        value: form.mode,









                        disabled: busy === true,
                        onChange: (e) => setForm(Object.assign({}, form, { mode: e.target.value })),
                      },
                      modes.map((m) => h("option", { key: m.key, value: m.key }, m.label))
                    ),
                  ]),
                  (() => {
                    const m = modeOf(form.mode);
                    return m === undefined
                      ? null
                      : h("div", { key: "mh", className: "pl-ext__modehint" }, m.hint);
                  })(),
                  h("div", { key: "r4", className: "pl-ext__field" }, [
                    h("span", { key: "l", className: "pl-ext__flabel" }, "每回合注入内容摘要"),
                    h(
                      "label",
                      { key: "sw", className: "pl-settings__switch" + (form.inject === true ? " pl-settings__switch--on" : "") },
                      [
                        h("input", {
                          key: "c",
                          type: "checkbox",
                          checked: form.inject === true,
                          disabled: busy === true,
                          "aria-label": "每回合注入内容摘要",
                          onChange: (e) => setForm(Object.assign({}, form, { inject: e.target.checked })),
                        }),
                        h("span", { key: "t", className: "pl-settings__switch-track", "aria-hidden": "true" }, [
                          h("span", { key: "k", className: "pl-settings__switch-knob" }),
                        ]),
                      ]
                    ),
                  ]),
                  h(
                    "div",
                    { key: "act", className: "pl-ext__form-actions" },
                    h(
                      "button",
                      {
                        type: "button",
                        className: "pl-settings__btn pl-settings__btn--primary",
                        disabled: busy === true || form.name.trim() === "",
                        onClick: () =>
                          send(
                            { op: "create", name: form.name, description: form.description, mode: form.mode, inject: form.inject },
                            "已创建。"
                          ),
                      },
                      "创建"
                    )
                  ),
                ]
              ),


          card(
            "这个项目里的扩展记忆",
            list.length === 0 ? "还没有。扩展是可选的，不建也不影响核心记忆。" : `${list.length} 个`,
            list.length === 0
              ? h("div", { className: "pl-settings__note" }, "点右上角「新建扩展记忆」加一个。")
              : h(
                  "div",
                  { className: "pl-ext__list" },
                  list.map((x) =>
                    h("div", { key: x.id, className: "pl-ext__item" }, [
                      h("div", { key: "m", className: "pl-ext__item-main" }, [
                        h("div", { key: "n", className: "pl-ext__item-name" }, [
                          h("span", { key: "s" }, x.name),
                          h("span", { key: "b", className: "pl-ext__badge" }, x.modeLabel),
                          x.inject === true ? h("span", { key: "j", className: "pl-ext__badge pl-ext__badge--on" }, "注入中") : null,
                        ]),
                        x.description ? h("div", { key: "d", className: "pl-ext__item-desc" }, x.description) : null,
                        h(
                          "div",
                          { key: "u", className: "pl-ext__item-usage" },
                          (x.usage?.hasContent === true
                            ? `已有内容（${x.usage.detail}）`
                            : "还没有内容") + ` · ${x.storagePath}`
                        ),
                      ]),
                      h("div", { key: "a", className: "pl-ext__item-actions" }, [
                        h(
                          "button",
                          {
                            key: "t",
                            type: "button",
                            className: "pl-settings__btn",
                            disabled: busy === true,
                            onClick: () => send({ op: "update", id: x.id, inject: x.inject !== true }, x.inject === true ? "已关闭注入。" : "已开启注入。"),
                          },
                          x.inject === true ? "停止注入" : "开启注入"
                        ),
                        h(
                          "button",
                          {
                            key: "d",
                            type: "button",
                            className: "pl-settings__btn pl-settings__btn--danger",
                            disabled: busy === true,
                            onClick: () => {
                              if (x.usage?.hasContent === true) {
                                setPending({ id: x.id, name: x.name, usage: x.usage });
                                setMsg(null);
                              } else {
                                send({ op: "delete", id: x.id }, "已删除。");
                              }
                            },
                          },
                          "删除"
                        ),
                      ]),
                    ])
                  )
                )
          ),

          Array.isArray(cur.inconsistent) && cur.inconsistent.length > 0
            ? h(
                "div",
                { key: "inc", className: "pl-settings__note" },
                "注册表与磁盘不一致（不会自动修复，以免覆盖你以为存在的东西）：" + cur.inconsistent.join("；")
              )
            : null,
        ]
      );
    }


    function renderPage(page, draft, setDraft, disabled, projectFirst) {
      if (page === undefined || page === null) return null;
      const head = h(
        "div",
        { key: "h", className: "pl-settings__card-head" },
        h("span", { key: "t", className: "pl-settings__card-title" }, page.title),
        page.hint ? h("span", { key: "s", className: "pl-settings__card-hint" }, page.hint) : null
      );

      if (page.kind === "extensions") {
        return h(
          "div",
          { key: page.key, className: "pl-settings__card", role: "tabpanel" },
          [head, h("div", { key: "b", className: "pl-settings__card-body" }, h(ExtensionsPage, {}))]
        );
      }
      return h(
        "div",
        { key: page.key, className: "pl-settings__card", role: "tabpanel" },
        head,
        h(
          "div",
          { key: "b", className: "pl-settings__card-body" },
          page.specs.map((spec) => controlFor(spec, draft, setDraft, disabled, projectFirst))
        )
      );
    }







    function SettingsPage() {
      const [view, setView] = useState({ loading: true, error: null, data: null });
      const [draft, setDraft] = useState(null);
      const [saving, setSaving] = useState(false);
      const [broadcasting, setBroadcasting] = useState(false);
      const [msg, setMsg] = useState(null);

      const [pageIndex, setPageIndex] = useState(0);
      const alive = useRef(true);


      const load = useCallback(() => {
        fetchJson(API_CONFIG)
          .then((data) => {
            if (!alive.current) return;
            setView({ loading: false, error: null, data });
            setDraft(buildDraft(data));
          })
          .catch((e) => {
            if (!alive.current) return;
            setView({ loading: false, error: errText(e), data: null });
          });
      }, []);

      useEffect(() => {
        alive.current = true;
        load();
        return () => {
          alive.current = false;
        };
      }, [load]);

      const onSave = useCallback(() => {
        if (view.data === null || draft === null) return;
        const patch = diffPatch(view.data.specs, draft, view.data.settings);
        if (Object.keys(patch).length === 0) {
          setMsg({ kind: "warn", text: "没有改动。" });
          return;
        }
        setSaving(true);
        setMsg(null);
        postJson(API_CONFIG, { settings: patch })
          .then((r) => {
            if (!alive.current) return;
            setSaving(false);

            const next = Object.assign({}, view.data, { settings: r.settings });
            setView(Object.assign({}, view, { data: next }));
            setDraft(buildDraft(next));
            const extra = [];
            if (Array.isArray(r.clamped) && r.clamped.length > 0) extra.push("已夹紧：" + r.clamped.join("、"));
            if (Array.isArray(r.dropped) && r.dropped.length > 0) extra.push("已忽略：" + r.dropped.join("、"));
            setMsg({
              kind: extra.length > 0 ? "warn" : "ok",
              text: "已保存。" + (extra.length > 0 ? " " + extra.join(" ") : ""),
            });
          })
          .catch((e) => {
            if (!alive.current) return;
            setSaving(false);
            setMsg({ kind: "err", text: "保存失败：" + errText(e) });
          });
      }, [view, draft]);






      const onCancel = useCallback(() => {
        if (view.data === null) return;
        setDraft(buildDraft(view.data));
        setMsg({ kind: "warn", text: "已放弃未保存的改动。" });
      }, [view]);










      const onRestoreDefaults = useCallback(() => {
        if (view.data === null) return;
        const defs = view.data.defaults;
        if (defs === null || typeof defs !== "object") {
          setMsg({ kind: "err", text: "当前宿主版本未提供默认值，无法恢复默认。" });
          return;
        }
        const next = {};
        for (const spec of view.data.specs) {
          const hasDef = Object.prototype.hasOwnProperty.call(defs, spec.key);
          next[spec.key] = hasDef ? settingsToUi(spec, defs) : draft === null ? undefined : draft[spec.key];
        }
        setDraft(next);
        setMsg({ kind: "warn", text: "已填入默认值，按「保存」后才会生效。" });
      }, [view, draft]);







      const onBroadcast = useCallback(() => {
        if (broadcasting) return;
        setBroadcasting(true);
        setMsg(null);
        postJson(API_BROADCAST, {})
          .then((r) => {
            if (!alive.current) return;
            setBroadcasting(false);
            setMsg({ kind: "ok", text: r.text || "已请求推送。" });

            load();
          })
          .catch((e) => {
            if (!alive.current) return;
            setBroadcasting(false);
            setMsg({ kind: "err", text: "推送失败：" + errText(e) });
          });
      }, [broadcasting, load]);

      if (view.loading) {
        return h(
          "div",
          { className: "pl-settings pl-settings--plain" },
          h("div", { className: "pl-settings__intro" }, "正在读取设置…")
        );
      }
      if (view.error !== null) {
        return h(
          "div",
          { className: "pl-settings pl-settings--plain" },
          h("div", { className: "pl-settings__msg pl-settings__msg--err" }, "读取设置失败：" + view.error),
          h(
            "div",
            { className: "pl-settings__note" },
            "本界面只影响设置面板本身，台账功能不受影响，插件仍照常工作。"
          )
        );
      }

      const data = view.data;
      const disabled = data.writable !== true || saving;
      const dirty = draft !== null && Object.keys(diffPatch(data.specs, draft, data.settings)).length > 0;
      const projectFirst = data.settings?.settingPrecedence === "project";

      const pages = buildPages(data);
      const safeIndex = pages.length === 0 ? 0 : Math.min(Math.max(pageIndex, 0), pages.length - 1);
      const current = pages[safeIndex];


      const onTabKeyDown = (event, index) => {
        if (pages.length === 0) return;
        const next =
          event.key === "ArrowRight"
            ? (index + 1) % pages.length
            : event.key === "ArrowLeft"
              ? (index + pages.length - 1) % pages.length
              : event.key === "Home"
                ? 0
                : event.key === "End"
                  ? pages.length - 1
                  : -1;
        if (next < 0) return;
        event.preventDefault();
        setPageIndex(next);
        const el = document.getElementById(SECTION_ID + "-tab-" + pages[next].key);
        if (el !== null && typeof el.focus === "function") el.focus();
      };

      return h(
        "div",
        { className: "pl-settings" },


        pages.length > 0
          ? h(
              "div",
              { className: "pl-settings__tabs", role: "tablist", "aria-label": "设置分类" },
              pages.map((p, i) =>
                h(
                  "button",
                  {
                    key: p.key,
                    id: SECTION_ID + "-tab-" + p.key,
                    type: "button",
                    role: "tab",
                    "aria-selected": i === safeIndex,
                    tabIndex: i === safeIndex ? 0 : -1,
                    className: "pl-settings__tab" + (i === safeIndex ? " pl-settings__tab--on" : ""),
                    onClick: () => setPageIndex(i),
                    onKeyDown: (e) => onTabKeyDown(e, i),
                  },
                  p.title,
                  h("span", { className: "pl-settings__tab-badge" }, String(p.specs.length))
                )
              )
            )
          : null,


        h(
          "div",
          { className: "pl-settings__scroll" },
          h(
            "div",
            { className: "pl-settings__intro" },



            (projectFirst
              ? "当前配置来源为「以项目清单为准」：面板上的取值主要决定新项目登记成什么。" +
                "带「仅影响本项目」标记的项，已登记项目一律使用自身 .dsh-ledger.json 中的取值。"
              : "当前配置来源为「以设置面板为准」（默认）：面板上的修改立即对全部项目生效。" +
                "项目清单中写过的同名取值已由面板覆盖。") +
            "某个项目实际生效的数值，见每回合注入的「当前设置」快照。"
          ),
          data.writable !== true
            ? h(
                "div",
                { className: "pl-settings__note" },
                (data.why || "当前无法保存设置。") + "（下方显示的仍是实际生效的值。）"
              )
            : null,
          draft === null ? null : renderPage(current, draft, setDraft, disabled, projectFirst)
        ),


        msg === null
          ? null
          : h(
              "div",
              { className: "pl-settings__bar-msg" },
              h("span", { className: "pl-settings__msg pl-settings__msg--" + msg.kind }, msg.text)
            ),
        h(
          "div",
          { className: "pl-settings__bar" },
          h(
            "button",
            {
              className: "pl-settings__btn",
              type: "button",
              disabled: disabled || !dirty,
              onClick: onSave,
            },
            saving ? "保存中…" : "保存"
          ),
          h(
            "button",
            {
              className: "pl-settings__btn pl-settings__btn--ghost",
              type: "button",
              disabled: saving,
              onClick: onCancel,
            },
            "取消"
          ),
          h(
            "button",
            {
              className: "pl-settings__btn pl-settings__btn--ghost",
              type: "button",
              disabled: disabled,
              onClick: onRestoreDefaults,
            },
            "恢复默认"
          ),
          h(
            "button",
            {
              className: "pl-settings__btn pl-settings__btn--ghost pl-settings__btn--push",
              type: "button",
              disabled: broadcasting,
              onClick: onBroadcast,
            },
            broadcasting ? "推送中…" : "推送到所有对话"
          )
        )
      );
    }



    function buildDraft(data) {
      const draft = {};
      for (const spec of data.specs) draft[spec.key] = settingsToUi(spec, data.settings);
      return draft;
    }




    const name = PLUGIN_ID;






    const inject = ["slots"];

    function apply(ctx) {
      installCss(ctx);

      ctx.slots.inject(SLOT, () =>
        safeRegister(
          ctx,
          { name: SLOT, id: SECTION_ID, order: SECTION_ORDER, label: LABEL },
          () => h(SettingsPage, null)
        )
      );

      diagnostics.at = new Date().toISOString();
      try {
        globalThis.__dshProjectLedgerSettings = {
          plugin: PLUGIN_ID,
          slot: SLOT,
          sectionId: SECTION_ID,
          label: LABEL,
          api: API_CONFIG,
          diagnostics,
          apiConfig: () => fetchJson(API_CONFIG),





          helpers: {
            parseTiers,
            formatTiers,
            valueToPatch,
            settingsToUi,
            sameValue,
            diffPatch,
            buildDraft,


            buildPages,


            firstSentence,
            HINT_FOLD_CHARS,
          },
        };
      } catch {

      }










      registerBoard(ctx);
    }





















    const BOARD_ID = "ledger-board";
    const BOARD_API = "/" + PLUGIN_ID + "-board";


    function LedgerIcon(props) {
      const size = (props && props.size) || 20;
      return h(
        "svg",
        {
          width: size,
          height: size,
          viewBox: "0 0 24 24",
          fill: "none",
          stroke: "currentColor",
          strokeWidth: 1.7,
          strokeLinecap: "round",
          strokeLinejoin: "round",
          "aria-hidden": "true",
        },
        h("path", { d: "M5 4.5A1.5 1.5 0 0 1 6.5 3H18a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H6.5A1.5 1.5 0 0 1 5 19.5z" }),
        h("path", { d: "M9 3v6l2-1.4L13 9V3" }),
        h("path", { d: "M9 14h6M9 17.5h4" })
      );
    }

    async function boardFetch(pathAndQuery, init) {
      const response = await fetch(BOARD_API + pathAndQuery, Object.assign({ credentials: "same-origin" }, init || {}));
      let json;
      try { json = await response.json(); }
      catch { throw new Error("服务端未返回 JSON（HTTP " + response.status + "）。请检查连接或授权后重试。"); }
      if (!response.ok || !json || json.ok === false) {
        const error = new Error(json?.error || json?.reason || "请求失败（HTTP " + response.status + "）");
        error.status = response.status;
        error.payload = json;
        throw error;
      }
      return json;
    }



    const boardDrafts = new Map();
    const BOARD_DRAFT_LIMIT = 24;
    const BOARD_DRAFT_CHARS = 2000000;
    let boardLastLocation = null;
    let boardPendingWrite = null;
    const boardWriteOutcomes = new Map();
    const boardWriteListeners = new Set();
    function boardPublishWrite() {
      for (const listener of boardWriteListeners) listener();
    }
    function boardRememberOutcome(key, outcome) {
      boardWriteOutcomes.delete(key);
      boardWriteOutcomes.set(key, outcome);

      for (const oldKey of boardWriteOutcomes.keys()) {
        if (boardWriteOutcomes.size <= 48) break;
        if (!boardDrafts.has(oldKey) && boardPendingWrite?.key !== oldKey) boardWriteOutcomes.delete(oldKey);
      }
    }
    const boardKey = (target) => JSON.stringify([target.root, target.kind, target.entry || ""]);
    const boardClone = (value) => JSON.parse(JSON.stringify(value));
    const boardKinds = [
      ["active", "台账"], ["decisions", "决策"], ["lessons", "经验教训"],
      ["goals", "目标树"], ["journal", "流水"],




      ["archive", "归档"], ["principles", "根本原则"],
    ];
    const boardKindLabel = (kind) => boardKinds.find((item) => item[0] === kind)?.[1] || kind;





    function boardCurrentSession(snapshot) {
      const candidates = Object.values(snapshot?.byId || {}).filter((row) => (row.retainedBy?.mainView || 0) > 0);
      return candidates.length === 1 ? candidates[0].id : undefined;
    }
    function LedgerBoard(props) {

      return typeof props?.useSessions === "function"
        ? h(LedgerBoardWithSession, props)
        : h(LedgerBoardView, { currentSid: undefined, hasSessionHook: false });
    }
    function LedgerBoardWithSession(props) {
      const currentSid = props.useSessions(boardCurrentSession);
      return h(LedgerBoardView, { currentSid, hasSessionHook: true });
    }




    const MD_SAFE_LINK = /^(https?:\/\/|mailto:|\/|#)/i;

    function mdInline(text, keyBase) {
      const out = [];
      const re = /(`[^`]+`)|(\*\*[^*]+\*\*)|(\*[^*]+\*)|(\[([^\]]+)\]\(([^)\s]+)\))/g;
      let last = 0;
      let match;
      let n = 0;
      const pushText = (piece) => { if (piece) out.push(piece); };
      while ((match = re.exec(text))) {
        pushText(text.slice(last, match.index));
        const key = keyBase + "-i" + (n++);
        if (match[1]) out.push(h("code", { key }, match[1].slice(1, -1)));
        else if (match[2]) out.push(h("strong", { key }, match[2].slice(2, -2)));
        else if (match[3]) out.push(h("em", { key }, match[3].slice(1, -1)));
        else if (match[4]) {
          const label = match[5];
          const href = match[6];
          out.push(MD_SAFE_LINK.test(href)
            ? h("a", { key, href, target: "_blank", rel: "noreferrer noopener" }, label)
            : label);
        }
        last = match.index + match[0].length;
      }
      pushText(text.slice(last));
      return out;
    }



    function renderMarkdown(text, keyBase) {
      const src = String(text ?? "").replace(/\r\n?/g, "\n");
      const lines = src.split("\n");
      const blocks = [];
      let i = 0;
      let n = 0;
      const nextKey = () => (keyBase || "md") + "-b" + (n++);
      while (i < lines.length) {
        const line = lines[i];
        if (!line.trim()) { i++; continue; }
        const fence = /^\s*```(.*)$/.exec(line);
        if (fence) {
          const code = [];
          i++;
          while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) code.push(lines[i++]);
          i++;
          blocks.push(h("pre", { key: nextKey() }, h("code", null, code.join("\n"))));
          continue;
        }
        const heading = /^(#{1,6})\s+(.*)$/.exec(line);
        if (heading) {
          const level = Math.min(heading[1].length, 4);
          blocks.push(h("h" + level, { key: nextKey() }, mdInline(heading[2], nextKey())));
          i++;
          continue;
        }
        if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) { blocks.push(h("hr", { key: nextKey() })); i++; continue; }
        if (/^\s*>\s?/.test(line)) {
          const quote = [];
          while (i < lines.length && /^\s*>\s?/.test(lines[i])) quote.push(lines[i++].replace(/^\s*>\s?/, ""));
          blocks.push(h("blockquote", { key: nextKey() }, h("p", null, mdInline(quote.join(" "), nextKey()))));
          continue;
        }
        if (/^\s*(?:[-*+]|\d+[.)])\s+/.test(line)) {
          const ordered = /^\s*\d+[.)]\s+/.test(line);
          const items = [];
          while (i < lines.length && /^\s*(?:[-*+]|\d+[.)])\s+/.test(lines[i])) {
            items.push(lines[i++].replace(/^\s*(?:[-*+]|\d+[.)])\s+/, ""));
          }
          blocks.push(h(ordered ? "ol" : "ul", { key: nextKey() },
            items.map((item, index) => h("li", { key: nextKey() + "-" + index }, mdInline(item, nextKey())))));
          continue;
        }

        if (line.includes("|") && i + 1 < lines.length && /^\s*\|?[\s:|-]+\|[\s:|-]*$/.test(lines[i + 1]) && lines[i + 1].includes("-")) {
          const splitRow = (row) => row.replace(/^\s*\|/, "").replace(/\|\s*$/, "").split("|").map((cell) => cell.trim());
          const head = splitRow(line);
          i += 2;
          const body = [];
          while (i < lines.length && lines[i].includes("|") && lines[i].trim()) body.push(splitRow(lines[i++]));
          blocks.push(h("table", { key: nextKey() },
            h("thead", null, h("tr", null, head.map((cell) => h("th", { key: nextKey() }, mdInline(cell, nextKey()))))),
            h("tbody", null, body.map((cells) => h("tr", { key: nextKey() },
              cells.map((cell) => h("td", { key: nextKey() }, mdInline(cell, nextKey()))))))));
          continue;
        }
        const para = [];
        while (i < lines.length && lines[i].trim() && !/^\s*(?:```|#{1,6}\s|>|[-*+]\s|\d+[.)]\s)/.test(lines[i])) para.push(lines[i++]);
        blocks.push(h("p", { key: nextKey() }, mdInline(para.join(" "), nextKey())));
      }
      return h("div", { className: "plb-md" }, blocks);
    }


    function normalizePlainText(text) {
      let out = String(text ?? "").replace(/\r\n?/g, "\n").replace(/[ \t]+$/gm, "");
      out = out.replace(/^[•·‧∙]\s*/gm, "- ");
      out = out.replace(/^[－—–]\s+/gm, "- ");
      out = out.replace(/^(\d+)、\s*/gm, "$1. ");
      out = out.replace(/\n{3,}/g, "\n\n");
      return out.trim() ? out.trim() + "\n" : "";
    }


    function validateMarkdown(text) {
      const problems = [];
      const src = String(text ?? "");
      const fences = (src.match(/^\s*```/gm) || []).length;
      if (fences % 2) problems.push("围栏代码块 ``` 没有闭合（共 " + fences + " 个 ```，应为偶数）。");
      if (/\t/.test(src)) problems.push("正文里有制表符 Tab；台账按空格对齐，建议改成空格。");
      if (/\n{4,}/.test(src)) problems.push("连续 3 个以上空行；协议里段间只留一个空行。");
      return { ok: problems.length === 0, problems };
    }

    function LedgerBoardView({ currentSid, hasSessionHook }) {
      const [target, setTarget] = useState(() => boardLastLocation || { root: "", kind: "active", entry: "" });
      const [board, setBoard] = useState(null);
      const [projects, setProjects] = useState([]);
      const [draft, setDraft] = useState(null);
      const [loading, setLoading] = useState(true);
      const [saving, setSaving] = useState(false);
      const [previewing, setPreviewing] = useState(false);
      const [preview, setPreview] = useState(null);
      const [msg, setMsg] = useState(null);
      const [refresh, setRefresh] = useState(0);
      const [query, setQuery] = useState("");
      const [filter, setFilter] = useState("");
      const [search, setSearch] = useState({ items: [], total: 0, busy: false, error: "" });
      const [offset, setOffset] = useState(0);
      const [draftCount, setDraftCount] = useState(boardDrafts.size);
      const [writeEpoch, setWriteEpoch] = useState(0);

      const [inputMode, setInputMode] = useState("md");
      const [showRendered, setShowRendered] = useState(true);
      const requestSeq = useRef(0);
      const searchSeq = useRef(0);
      const previewSeq = useRef(0);
      const mounted = useRef(false);
      const submitting = useRef(false);
      const locationRef = useRef(target);
      const editorRef = useRef(null);
      locationRef.current = target;
      const selected = board?.selected;
      const key = boardKey(target);
      const dirty = boardDrafts.has(key);
      const structured = ["goals", "lessons", "decisions", "section"].includes(selected?.editor?.type);
      const journal = target.kind === "journal";
      const canWrite = !loading && selected?.ok === true && selected?.writable === true &&
        typeof selected?.etag === "string" && selected.etag !== "" && !!target.root;
      const locked = saving || previewing || !!boardPendingWrite;
      const stale = dirty && draft?.ifMatch !== selected?.etag;
      const rows = board?.rows || [];
      const offKinds = new Set(rows.filter((item) => item.unregistered).map((item) => item.kind));
      const row = rows.find((item) => item.kind === target.kind);


      const unregistered = Boolean(row?.unregistered);
      const readFailed = !loading && !unregistered && (Boolean(row?.unavailable) || Boolean(selected && selected.ok !== true));
      const items = (row?.items || []).filter((item) =>
        (item.key + " " + item.title).toLocaleLowerCase().includes(filter.toLocaleLowerCase()));

      const textNow = draft?.text ?? selected?.text ?? "";
      const mdProblems = structured || !textNow ? [] : validateMarkdown(textNow).problems;

      useEffect(() => {
        mounted.current = true;
        const changed = () => { setWriteEpoch((value) => value + 1); setDraftCount(boardDrafts.size); };
        boardWriteListeners.add(changed);
        return () => {
          boardWriteListeners.delete(changed);
          mounted.current = false;
          requestSeq.current += 1; searchSeq.current += 1; previewSeq.current += 1;
        };
      }, []);

      useEffect(() => {
        const controller = new AbortController();
        const seq = ++requestSeq.current;
        const fresh = () => mounted.current && seq === requestSeq.current;

        if (boardPendingWrite) {
          setLoading(true);
          setDraft(boardDrafts.has(boardKey(target)) ? boardClone(boardDrafts.get(boardKey(target))) : null);
          return () => controller.abort();
        }
        const outcome = boardWriteOutcomes.get(boardKey(target));
        if (outcome) setMsg(outcome);
        setLoading(true); setBoard(null); setDraft(boardDrafts.has(boardKey(target)) ? boardClone(boardDrafts.get(boardKey(target))) : null); setPreview(null);
        const params = new URLSearchParams({ kind: target.kind, entry: target.entry || "" });
        if (target.root) params.set("root", target.root);
        else if (currentSid) params.set("sid", currentSid);
        (async () => {
          try {
            const data = await boardFetch("/board.json?" + params, { signal: controller.signal });
            if (!fresh()) return;
            if (Array.isArray(data.projects)) setProjects(data.projects);

            if (data.needPick || (!target.root && (!currentSid || data.followed === true))) {
              setMsg({ kind: "info", text: "请选择项目。最近活跃只可作排序参考，不代表当前会话。" });
              return;
            }
            if (!target.root && data.root) {
              const resolved = { ...target, root: data.root };
              boardLastLocation = resolved; setTarget(resolved);
              return;
            }
            if (data.root !== target.root) throw new Error("服务端回执项目与请求不一致，已停止加载。");
            setBoard(data);
            if (data.selected?.ok !== true) {


              setMsg(data.selected?.unregistered
                ? { kind: "info", text: "这一类记忆未在本项目登记（记忆清单没有对应键，磁盘上也没有同名文件）。看板不展示、也不写入。" }
                : { kind: "err", text: data.selected?.reason || "条目读取失败；没有用空白内容替代原文。" });
              return;
            }
            const cached = boardDrafts.get(boardKey(target));
            setDraft(cached ? boardClone(cached) : {
              text: journal ? "" : data.selected.text || "",
              fields: boardClone(data.selected.editor?.fields || {}),
              editorType: data.selected.editor?.type || "markdown",
              ifMatch: data.selected.etag,
            });
            if (cached && !outcome) setMsg({ kind: "info", text: "已恢复未保存草稿。若原文已被其他会话修改，请先下载草稿再重新载入。" });
          } catch (error) {
            if (!fresh() || error.name === "AbortError") return;
            setMsg({ kind: "err", text: (outcome ? outcome.text + " 随后重新读取失败：" : "") + errText(error) });

            if (!target.root && currentSid) {
              try {
                const catalog = await boardFetch("/board.json", { signal: controller.signal });
                if (fresh() && Array.isArray(catalog.projects)) setProjects(catalog.projects);
              } catch {  }
            }
          } finally { if (fresh()) setLoading(false); }
        })();
        return () => controller.abort();
      }, [target.root, target.kind, target.entry, target.root ? undefined : currentSid, refresh, writeEpoch]);

      useEffect(() => {
        const seq = ++searchSeq.current;
        const controller = new AbortController();
        if (!target.root || !query.trim()) {
          setSearch({ items: [], total: 0, busy: false, error: "" });
          return () => controller.abort();
        }
        setSearch({ items: [], total: 0, busy: true, error: "" });
        if (boardPendingWrite) return () => controller.abort();
        const timer = setTimeout(async () => {
          try {
            const params = new URLSearchParams({ root: target.root, q: query.trim(), offset: String(offset), limit: "40" });
            const result = await boardFetch("/search.json?" + params, { signal: controller.signal });
            if (mounted.current && seq === searchSeq.current) setSearch({
              items: result.items || [], total: result.total || 0, busy: false, error: "",
              errors: Array.isArray(result.errors) ? result.errors : [],
            });
          } catch (error) {
            if (mounted.current && seq === searchSeq.current && error.name !== "AbortError")
              setSearch({ items: [], total: 0, busy: false, error: errText(error) });
          }
        }, 250);
        return () => { clearTimeout(timer); controller.abort(); };
      }, [target.root, query, offset, refresh, writeEpoch]);

      function navigate(next) {
        if (submitting.current || boardPendingWrite || locked) return;
        const destination = { root: next.root ?? target.root, kind: next.kind ?? target.kind, entry: next.entry ?? target.entry };
        if (boardKey(destination) === boardKey(target)) return;
        requestSeq.current += 1; previewSeq.current += 1;
        boardLastLocation = destination;
        setLoading(true); setBoard(null); setPreview(null); setMsg(null); setFilter(""); setTarget(destination);
        if (destination.root !== target.root) { setQuery(""); setOffset(0); searchSeq.current += 1; }
      }
      function changeDraft(patch) {
        if (!canWrite || locked || !draft) return;
        const next = { ...draft, ...patch };
        if (!boardDrafts.has(key) && boardDrafts.size >= BOARD_DRAFT_LIMIT) {
          setMsg({ kind: "err", text: "已暂存 24 份草稿。请先保存或下载并放弃一份草稿，再继续编辑；已有草稿不会被驱逐。" }); return;
        }
        let chars = JSON.stringify(next).length;
        for (const [otherKey, value] of boardDrafts) if (otherKey !== key) chars += JSON.stringify(value).length;
        if (chars > BOARD_DRAFT_CHARS) {
          setMsg({ kind: "err", text: "本页草稿容量已满（约 200 万字符），此次输入未接受。请先下载或保存已有草稿。" }); return;
        }
        boardDrafts.set(key, boardClone(next)); setDraft(next); setDraftCount(boardDrafts.size);
        setPreview(null); previewSeq.current += 1;
        setMsg((previous) => previous?.source === "preview" ? null : previous);
      }
      function payload() {
        return {
          root: target.root, kind: target.kind, entry: target.entry || "",
          mode: journal ? "append" : "replace", ifMatch: draft?.ifMatch,
          ...(structured ? { fields: draft.fields } : { content: draft.text }),
        };
      }
      async function submit(isPreview) {
        if (!canWrite || !draft || submitting.current || boardPendingWrite || locked) return;
        const capturedKey = key;
        const captured = boardDrafts.get(key);
        const body = payload();
        const seq = ++previewSeq.current;
        submitting.current = true;
        if (isPreview) setPreviewing(true);
        else { setSaving(true); boardPendingWrite = { key: capturedKey }; boardPublishWrite(); }
        const requestController = new AbortController();
        const timeout = setTimeout(() => requestController.abort(), 30000);
        try {
          const result = await boardFetch(isPreview ? "/preview.json" : "/board.json", {
            method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: requestController.signal,
          });
          if (!isPreview) {
            if (boardDrafts.get(capturedKey) === captured) boardDrafts.delete(capturedKey);
            const warnings = [result.warning, result.backupFailed ? "备份失败：" + errText(result.backupFailed) : null,
              result.backup?.ok === false ? "备份失败：" + (result.backup.reason || "原因未知") : null].filter(Boolean);
            boardRememberOutcome(capturedKey, {
              kind: warnings.length ? "warn" : "ok",
              text: "正文已保存到「" + boardKindLabel(body.kind) + "」" + (body.entry ? " / " + body.entry : "") +
                "，修订 " + (result.revision ?? "—") + "。" + (warnings.length ? " 注意：" + warnings.map(errText).join("；") + " 请检查回执，不要重复提交。" : ""),
            });
          }
          if (!mounted.current || boardKey(locationRef.current) !== capturedKey) return;
          if (isPreview) {
            if (seq === previewSeq.current) setPreview(result.text || "");
            setMsg({ kind: "ok", source: "preview", text: "格式校验通过。下方是服务端生成的实际 Markdown；预览没有写入文件。" });
          } else {
            setDraftCount(boardDrafts.size);
            setMsg(boardWriteOutcomes.get(capturedKey));

          }
        } catch (error) {
          const outcome = {
            kind: "err", text: (requestController.signal.aborted ? "请求超过 30 秒，已停止等待。" : errText(error)) +
              (isPreview ? " 预览未完成，草稿已保留。" : " 草稿及原版本凭据已保留。写入结果可能未知；先刷新核对，不要盲目重试追加。"),
          };
          if (!isPreview) boardRememberOutcome(capturedKey, outcome);
          if (mounted.current && boardKey(locationRef.current) === capturedKey) setMsg(outcome);
        } finally {
          clearTimeout(timeout);
          submitting.current = false;
          if (!isPreview) { boardPendingWrite = null; boardPublishWrite(); }
          if (mounted.current) { setSaving(false); setPreviewing(false); }
        }
      }
      function discard() {
        if (locked || submitting.current || boardPendingWrite) return;
        if (dirty && !window.confirm("放弃这一条未保存的草稿，并重新读取磁盘原文？其他草稿不会受影响。")) return;
        boardDrafts.delete(key); boardWriteOutcomes.delete(key); setDraftCount(boardDrafts.size); setMsg(null); setLoading(true); setRefresh((value) => value + 1);
      }
      function downloadDraft() {
        if (!draft) return;
        const asFields = ["goals", "lessons", "decisions", "section"].includes(draft.editorType);
        const data = asFields ? JSON.stringify({ ...target, fields: draft.fields, ifMatch: draft.ifMatch,
          note: "未保存草稿；fields 为结构化字段，不是协议 Markdown。" }, null, 2) : draft.text;
        const url = URL.createObjectURL(new Blob([data], { type: asFields ? "application/json;charset=utf-8" : "text/markdown;charset=utf-8" }));
        const anchor = document.createElement("a");
        anchor.href = url; anchor.download = "ledger-" + target.kind + "-" + (target.entry || "draft").replace(/[^a-z0-9_-]/gi, "_") + (asFields ? ".json" : ".md");
        anchor.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
      const button = (text, onClick, disabled, primary, extra) => h("button", {
        type: "button", onClick, disabled: !!disabled, className: "plb-button" + (primary ? " plb-primary" : ""), ...extra,
      }, text);
      const fieldLabel = {
        title: "标题", body: "正文（支持 Markdown，编号与标题级别由系统保留）", parent: "父目标 ID（根目标填 -）", status: "状态", kr: "关键结果（每行一条）",
        lessons: "目标教训（每行一条）", type: "类型", kind: "分类", symptom: "观察到的症状", cause: "根因（教训必填）",
        source: "证据出处（经验必填）", fix: "正确做法 / 修改入口", scope: "适用范围", files: "相关文件（每行一个）",
      };
      function renderField(name) {
        const value = draft?.fields?.[name];
        const editor = selected.editor;

        if (name === "type") return h("div", { key: name, className: "plb-field" },
          h("span", null, "类型（由条目身份固定）"), h("strong", null, editor.fields.type || value),
          h("span", { className: "plb-muted" }, "经验 / 教训不能原地互换；如需另一类型，请新增对应条目。"));
        const options = name === "status" ? editor.statuses : name === "kind"
          ? (editor.fields.type === "经验" ? editor.experienceKinds : editor.lessonKinds) : null;
        const array = ["kr", "lessons", "files"].includes(name);
        const multiline = array || ["body", "symptom", "cause", "source", "fix", "scope"].includes(name);
        const onChange = (event) => {
          const fields = { ...draft.fields, [name]: array ? event.target.value.split("\n") : event.target.value };
          changeDraft({ fields });
        };
        return h("label", { key: name, className: "plb-field" + (name === "body" ? " plb-wide" : "") }, h("span", null, fieldLabel[name] || name),
          options ? h("select", { value: value ?? "", onChange, disabled: !canWrite || locked },
            !(options || []).includes(value) ? h("option", { value: value ?? "" }, value || "请选择") : null,
            options.map((item) => h("option", { key: item, value: item }, item)))
            : h(multiline ? "textarea" : "input", {
              value: array ? (Array.isArray(value) ? value.join("\n") : value || "") : value ?? "",
              onChange, readOnly: !canWrite || locked, rows: name === "body" ? 12 : multiline ? 3 : undefined,
            }));
      }
      const draftLocations = Array.from(boardDrafts.keys()).map((draftKey) => {
        const [root, kind, entry] = JSON.parse(draftKey); return { root, kind, entry, draftKey };
      });
      return h("section", { className: "plb-board", "aria-label": "项目台账工作台", "aria-busy": loading || saving },
        h("style", null, `
          .plb-board{height:100%;min-height:0;overflow:auto;box-sizing:border-box;padding:16px;padding-top:max(16px,var(--dsh-frame-top-clearance,0px));padding-inline-start:max(16px,var(--dsh-frame-leading-clearance,0px));background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font-size:13px;line-height:1.5;container-type:inline-size}
          .plb-board *{box-sizing:border-box}.plb-head,.plb-actions,.plb-tabs{display:flex;align-items:center;gap:8px;flex-wrap:wrap}.plb-head h2{font-size:18px;margin:0}.plb-context{overflow-wrap:anywhere;margin:8px 0;color:var(--dsw-alias-label-secondary)}
          .plb-board input,.plb-board select,.plb-board textarea,.plb-button{font:inherit;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l2);border-radius:6px;padding:7px 9px;max-width:100%;min-width:0}.plb-board textarea{resize:vertical}.plb-board input:focus-visible,.plb-board textarea:focus-visible,.plb-board select:focus-visible,.plb-button:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}
          .plb-button{cursor:pointer;min-height:34px;text-align:left}.plb-button:disabled{opacity:.55;cursor:not-allowed}.plb-primary{border-color:var(--dsw-alias-brand-primary);font-weight:600}.plb-button[aria-current=true],.plb-button[aria-pressed=true]{border-color:var(--dsw-alias-brand-primary);background:var(--dsw-alias-bg-layer-2)}
          .plb-tabs{margin:12px 0}.plb-grid{display:grid;grid-template-columns:minmax(180px,260px) minmax(0,1fr);gap:16px}.plb-nav{min-width:0}.plb-nav input{width:100%;margin-bottom:8px}.plb-list{display:flex;flex-direction:column;gap:4px;max-height:55vh;overflow:auto}.plb-list .plb-button{white-space:normal;overflow-wrap:anywhere}.plb-editor{min-width:0;display:flex;flex-direction:column;gap:10px}.plb-editor h3{margin:0;font-size:15px}.plb-text{width:100%;min-height:260px;font-family:ui-monospace,monospace!important}.plb-form{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}.plb-field{display:flex;flex-direction:column;gap:4px}.plb-field textarea{min-height:82px}.plb-notice{padding:10px 12px;margin:8px 0;border:1px solid var(--dsw-alias-border-l2);border-radius:6px;overflow-wrap:anywhere}.plb-error{color:var(--dsw-alias-state-error-primary)}.plb-muted{color:var(--dsw-alias-label-secondary);font-size:12px}.plb-preview{white-space:pre-wrap;overflow-wrap:anywhere;max-height:55vh;overflow:auto;padding:12px;border:1px solid var(--dsw-alias-border-l2);border-radius:6px}.plb-searchbox{flex:1;min-width:180px!important}.plb-snippet{display:block;font-size:12px;color:var(--dsw-alias-label-secondary);margin-top:3px}.plb-project{flex:1;max-width:620px!important}.plb-drafts{margin:8px 0}.plb-drafts summary{cursor:pointer}
          .plb-wide{grid-column:1/-1}
          @container (max-width:650px){.plb-grid{grid-template-columns:minmax(0,1fr)}.plb-list{max-height:220px}.plb-form{grid-template-columns:minmax(0,1fr)}.plb-text{min-height:220px}}
          @media(max-width:700px){.plb-board{padding:12px;padding-top:max(12px,var(--dsh-frame-top-clearance,0px));padding-inline-start:max(12px,var(--dsh-frame-leading-clearance,0px))}.plb-board input,.plb-board textarea,.plb-board select{font-size:16px}.plb-button{min-height:40px}}
          /* ── 目录条目：序号列固定、标题单行省略（原先 key 与 title 拼在一个按钮里 ⇒ 换行参差、看着顶格）── */
          .plb-list .plb-item{display:grid;grid-template-columns:auto minmax(0,1fr);align-items:baseline;gap:8px;padding:6px 10px;min-height:30px}
          .plb-item .plb-key{font:600 11px/1.7 ui-monospace,monospace;font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-secondary);white-space:nowrap}
          .plb-item .plb-title{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
          .plb-item[aria-current=true] .plb-title{font-weight:600}
          .plb-list .plb-plain{white-space:normal;overflow-wrap:anywhere;text-align:left}
          /* ── 收敛观感：更少的边框、更稳的层级 ── */
          .plb-board{padding:14px;font-size:13.5px;line-height:1.6}
          .plb-head{gap:10px}
          .plb-head h2{font-size:16px;font-weight:600;letter-spacing:.01em}
          .plb-tabs{margin:10px 0 8px;gap:4px;padding:3px;border-radius:9px;background:var(--dsw-alias-bg-layer-1)}
          .plb-tabs .plb-button{border-color:transparent;background:transparent;min-height:28px;padding:4px 10px;border-radius:7px}
          .plb-tabs .plb-button[aria-pressed=true]{background:var(--dsw-alias-bg-layer-2);border-color:transparent}
          .plb-tabs .plb-button[data-off=true]{color:var(--dsw-alias-label-secondary)}
          .plb-nav h3,.plb-editor h3{font-size:12px;font-weight:650;letter-spacing:.06em;color:var(--dsw-alias-label-secondary);margin:0 0 6px}
          .plb-list{gap:2px;max-height:60vh;padding-right:2px}
          .plb-list .plb-button{padding:6px 10px;min-height:30px;border-color:transparent;background:transparent;border-radius:7px}
          .plb-list .plb-button:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2)}
          .plb-list .plb-button[aria-current=true]{background:var(--dsw-alias-bg-layer-2);border-color:transparent;box-shadow:inset 2px 0 0 var(--dsw-alias-brand-primary)}
          .plb-editor{gap:12px}
          .plb-preview{border-color:transparent;background:var(--dsw-alias-bg-layer-1);border-radius:9px;padding:14px}
          /* ── Markdown 渲染体 ── */
          .plb-md{overflow-wrap:anywhere;font-size:13.5px;line-height:1.75;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-1);border-radius:9px;padding:14px;max-height:58vh;overflow:auto}
          .plb-md>:first-child{margin-top:0}.plb-md>:last-child{margin-bottom:0}
          .plb-md h1,.plb-md h2,.plb-md h3,.plb-md h4{margin:1.05em 0 .4em;line-height:1.35;font-weight:650}
          .plb-md h1{font-size:19px}.plb-md h2{font-size:16.5px}.plb-md h3{font-size:15px}.plb-md h4{font-size:13.5px}
          .plb-md p{margin:.5em 0}
          .plb-md ul,.plb-md ol{margin:.45em 0;padding-left:1.4em}
          .plb-md li{margin:.2em 0}
          .plb-md code{font-family:ui-monospace,monospace;font-size:.92em;padding:.1em .34em;border-radius:4px;background:var(--dsw-alias-bg-layer-2)}
          .plb-md pre{margin:.65em 0;padding:10px 12px;border-radius:8px;background:var(--dsw-alias-bg-layer-2);overflow:auto;max-height:45vh}
          .plb-md pre code{padding:0;background:none}
          .plb-md blockquote{margin:.65em 0;padding:.1em 0 .1em .8em;border-left:2px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-label-secondary)}
          .plb-md hr{border:0;border-top:1px solid var(--dsw-alias-border-l2);margin:.9em 0}
          .plb-md table{border-collapse:collapse;margin:.65em 0;font-size:12.5px}
          .plb-md th,.plb-md td{border:1px solid var(--dsw-alias-border-l2);padding:4px 8px;text-align:left}
          .plb-md th{background:var(--dsw-alias-bg-layer-2);font-weight:600}
          .plb-md a{color:var(--dsw-alias-brand-primary);text-decoration:underline}
          /* ── 编辑模式分段器 ── */
          .plb-seg{display:inline-flex;gap:2px;padding:2px;border-radius:8px;background:var(--dsw-alias-bg-layer-1)}
          .plb-seg .plb-button{border-color:transparent;background:transparent;min-height:26px;padding:3px 10px;font-size:12px;border-radius:6px}
          .plb-seg .plb-button[aria-pressed=true]{background:var(--dsw-alias-bg-layer-2);font-weight:600}
          .plb-fieldset{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
        `),
        h("header", { className: "plb-head" }, h(LedgerIcon, { size: 22 }), h("h2", null, "项目台账"),
          h("select", { className: "plb-project", "aria-label": "选择项目", value: target.root, disabled: locked,
            onChange: (event) => navigate({ root: event.target.value, kind: "active", entry: "" }) },
            h("option", { value: "", disabled: true }, "选择项目…"),
            target.root && !projects.some((project) => project.root === target.root) ? h("option", { value: target.root }, target.root) : null,
            projects.map((project) => h("option", { key: project.root, value: project.root }, (project.name || project.root) + " — " + project.root))),
          button("定位当前会话项目", () => { boardLastLocation = null; navigate({ root: "", kind: "active", entry: "" }); setRefresh((value) => value + 1); }, locked || !currentSid),
          button(loading ? "读取中…" : "刷新（保留草稿）", () => { setLoading(true); setRefresh((value) => value + 1); }, locked || loading)),
        h("p", { className: "plb-context" }, target.root ? "已固定项目：" + target.root + " · " + (board?.layout === "v3" ? "V3" : board ? "V2" : "读取中") + " · 修订 " + (board?.revision ?? "—")
          : currentSid ? "正在解析当前主会话的项目；未登记时请显式选择。" : hasSessionHook ? "没有唯一的当前主会话。请选择项目，不会按最近活动猜测。" : "当前环境未提供会话选择接口。请选择项目；最近活跃仅作列表参考。"),
        h("div", { className: "plb-actions" }, h("input", { className: "plb-searchbox", type: "search", value: query,
          "aria-label": "搜索本项目全部六类记忆", placeholder: "搜索全部记忆：编号、标题、正文…", disabled: !target.root || locked,
          onChange: (event) => { setQuery(event.target.value); setOffset(0); } }), query ? button("清除搜索", () => { setQuery(""); setOffset(0); }, locked) : null),
        button("进入编辑器", () => { editorRef.current?.focus(); editorRef.current?.scrollIntoView({ block: "start", behavior: "auto" }); }, false),
        h("nav", { className: "plb-tabs", "aria-label": "记忆类别" }, boardKinds.map(([kind, title]) =>
          button(title, () => navigate({ kind, entry: "" }), locked || kind === target.kind, false,
            { key: kind, "aria-current": kind === target.kind ? "true" : undefined,
              "data-off": offKinds.has(kind) ? "true" : undefined,
              title: offKinds.has(kind) ? "本项目未登记这一类记忆（正常状态，不是读取失败）" : undefined }))),
        h("p", { className: "plb-muted" }, "切换条目会保留未保存草稿。仅本页面内暂存（最多 24 份）；刷新浏览器、关闭页面或插件重载会丢失，请保存或下载。"),
        h("details", { className: "plb-drafts" },
          h("summary", null, "记忆枢纽（Ledger Core）跨平台桌面端与同系列插件（DSH / Antigravity / Codex / Pi）"),
          h("div", { className: "plb-list" },
            h("p", { className: "plb-muted" }, "想在一个桌面界面统一查看本机所有 Coding Agent 的项目、工具流水与各平台独立设置？安装纯独立桌面控制台「记忆枢纽」（关闭即退出，绝不影响本插件独立运行；安装后自动发现本机已有插件）："),
            h("p", { className: "plb-muted" }, "· 桌面控制台（记忆枢纽）下载与更新：",
              h("a", { href: "https://github.com/18477514055/ledger-memory/releases", target: "_blank", rel: "noreferrer noopener" }, "GitHub Releases (18477514055/ledger-memory)")),
            h("p", { className: "plb-muted" }, "· 同系列插件 npm 更新（国内镜像 npmmirror）：", h("code", null, "npm install dsh-ledger-memory --registry=https://registry.npmmirror.com")),
            h("p", { className: "plb-muted" }, "· 同系列生态（DSH / Antigravity / Codex / Pi）：",
              h("a", { href: "https://github.com/18477514055/ledger-memory", target: "_blank", rel: "noreferrer noopener" }, "github.com/18477514055/ledger-memory")))),
        draftCount > 0 ? h("details", { className: "plb-drafts" }, h("summary", null, "未保存草稿（" + draftCount + "）"),
          h("div", { className: "plb-list" }, draftLocations.map((item) => button(
            boardKindLabel(item.kind) + " · " + (item.entry || "全文 / 追加") + " — " + item.root,
            () => navigate(item), locked, false, { key: item.draftKey })))) : null,
        boardPendingWrite ? h("div", { className: "plb-notice", role: "status" }, "页面内有一笔保存尚未返回。暂时禁止编辑与切换；最多等待 30 秒，可下载草稿备份，不要重复提交。",
          draft ? button("下载待确认草稿", downloadDraft, false) : null) : null,
        rows.some((item) => item.unavailable) ? h("div", { className: "plb-notice plb-error", role: "alert" }, "部分记忆类别读取失败：", rows.filter((item) => item.unavailable).map((item) =>
          h("div", { key: item.kind }, boardKindLabel(item.kind) + "：" + (item.reason || "原因未知")))) : null,
        msg ? h("div", { className: "plb-notice" + (msg.kind === "err" ? " plb-error" : ""), role: msg.kind === "err" || msg.kind === "warn" ? "alert" : "status", "aria-live": "polite" }, msg.text +
          (dirty && msg.source !== "preview" && (msg.kind === "ok" || msg.kind === "warn") ? " 此为上次写入回执，不代表当前草稿已保存或通过校验。" : "")) : null,
        h("div", { className: "plb-grid" },
          h("aside", { className: "plb-nav", "aria-label": query.trim() ? "搜索结果" : "条目目录" },
            query.trim() ? h(React.Fragment, null,
              h("h3", null, "全项目搜索"),
              h("p", { role: "status" }, search.busy ? "正在搜索…" : search.error || ((search.errors?.length ? "已读取部分中找到 " : "共 ") + search.total + " 条")),
              search.errors?.length ? h("div", { className: "plb-notice plb-error", role: "alert" }, "搜索结果不完整，以下内容未读取成功：", search.errors.map((item, index) =>
                h("div", { key: index }, typeof item === "string" ? item : boardKindLabel(item.kind) + (item.key ? " / " + item.key : "") + "：" + (item.reason || item.error || "原因未知")))) : null,
              h("div", { className: "plb-list" }, search.items.map((item, index) =>
                button(h(React.Fragment, null, boardKindLabel(item.kind) + " · " + (item.key || "全文") + " · " + item.title,
                  h("span", { className: "plb-snippet" }, item.snippet)),
                  () => navigate({ kind: item.kind, entry: item.key || "" }), locked, false, { key: item.kind + ":" + item.key + ":" + index, className: "plb-button plb-plain" }))),
              !search.busy && !search.error && !search.errors?.length && search.total === 0 ? h("p", { className: "plb-muted" }, "没有匹配条目。试试编号、较短的关键词，或清除搜索浏览目录。") : null,
              h("div", { className: "plb-actions" }, button("上一页", () => setOffset(Math.max(0, offset - 40)), locked || search.busy || offset === 0),
                button("下一页", () => setOffset(offset + 40), locked || search.busy || offset + 40 >= search.total)))
              : h(React.Fragment, null, h("h3", null, boardKindLabel(target.kind) + "目录"),
                unregistered ? null : h("input", { type: "search", "aria-label": "筛选当前类别编号或标题", placeholder: "筛选编号 / 标题", value: filter, onChange: (event) => setFilter(event.target.value) }),
                h("div", { className: "plb-list" },
                  unregistered ? null : button(row?.card ? "选择下方卡片" : journal ? "阅读流水 / 追加新记录" : target.kind === "archive" ? "归档总览" : "全文", () => navigate({ entry: "" }), locked || !target.entry, false, { className: "plb-button plb-plain" }),
                  items.map((item) => button(
                    h(React.Fragment, null,
                      h("span", { className: "plb-key" }, item.key),
                      h("span", { className: "plb-title", title: item.title }, item.title)),
                    () => navigate({ entry: item.key }), locked || item.key === target.entry, false,
                    { key: item.key, className: "plb-button plb-item", "aria-current": item.key === target.entry ? "true" : undefined }))),
                row?.unavailable ? h("p", { className: "plb-error", role: "alert" }, "此类别读取失败：" + (row.reason || "原因未知")) :
                  unregistered ? h("p", { className: "plb-muted" }, "未登记：记忆清单里没有「" + boardKindLabel(target.kind) + "」，磁盘上也没有同名文件。看板不展示、也不写入这一类；要启用请在项目的 .dsh-ledger.json 里登记它。") :
                    !loading && items.length === 0 ? h("p", { className: "plb-muted" }, filter ? "没有匹配的编号或标题。" : "此类暂无可定位条目；可阅读全文。新增卡片请使用对应台账工具。") : null)),
          h("main", { className: "plb-editor", "aria-label": "条目编辑器", ref: editorRef, tabIndex: -1 },
            h("h3", null, boardKindLabel(target.kind) + (target.entry ? " / " + target.entry : " / 全文")),
            loading ? h("p", { role: "status" }, "正在读取所选条目…") : !selected || selected.ok !== true ? h(React.Fragment, null,
              h("p", null, unregistered
                ? "这一类记忆未在本项目登记，因此没有可读条目，也不会写入。"
                : "请选择项目或条目。" + (readFailed ? "读取失败时编辑器保持关闭。" : "")),
              draft ? h("div", { className: "plb-actions" }, h("span", null, "未保存草稿仍在，可先下载备份。"),
                button("下载保留的草稿", downloadDraft, locked), button("放弃此草稿并重读", discard, locked)) : null) : h(React.Fragment, null,
              !canWrite ? h("div", { className: "plb-notice" }, target.kind === "principles"
                ? "根本原则只读。修改须由用户通过授权卡或 /ledger principles 批准，看板不会绕过授权。"
                : selected.reason || (selected.etag ? "此条目只读；请从左侧选择具体条目。" : "缺少版本凭据，已禁用保存；请刷新或检查宿主版本。")) : null,
              stale ? h("div", { className: "plb-notice plb-error", role: "alert" }, "原文版本已变化，草稿没有覆盖新原文。先下载草稿，再放弃草稿并重新编辑；保存会拒绝旧版本。") : null,
              journal ? h(React.Fragment, null,
                h("details", { open: !dirty }, h("summary", null, "已存流水（只读）"), renderMarkdown(selected.text || "暂无流水", "journal")),
                h("label", { className: "plb-field" }, h("span", null, "追加新记录（只提交下面的新内容，不重复旧流水）"),
                  h("textarea", { className: "plb-text", value: draft?.text || "", readOnly: !canWrite || locked, placeholder: "在这里输入本次新增的记录…", onChange: (event) => changeDraft({ text: event.target.value }) })))
                : structured && draft ? h("div", { className: "plb-form" },
                  (selected.editor.type === "goals" ? ["title", "parent", "status", "kr", "lessons"]
                    : selected.editor.type === "lessons" ? ["type", "kind", "title", "symptom", "cause", "source", "fix", "scope", "files"]
                      : ["title", "body"]).map(renderField))
                  : h(React.Fragment, null,
                    h("div", { className: "plb-fieldset" },
                      h("div", { className: "plb-seg", role: "group", "aria-label": "输入方式" },
                        h("button", { type: "button", className: "plb-button", "aria-pressed": inputMode === "md" ? "true" : "false",
                          onClick: () => setInputMode("md"), disabled: !canWrite || locked }, "Markdown"),
                        h("button", { type: "button", className: "plb-button", "aria-pressed": inputMode === "text" ? "true" : "false",
                          onClick: () => { if (inputMode !== "text") changeDraft({ text: normalizePlainText(draft?.text ?? selected.text ?? "") }); setInputMode("text"); },
                          disabled: !canWrite || locked }, "纯文本")),
                      h("button", { type: "button", className: "plb-button", "aria-pressed": showRendered ? "true" : "false",
                        onClick: () => setShowRendered((value) => !value) }, showRendered ? "隐藏渲染" : "显示渲染")),
                    canWrite ? h("textarea", {
                      className: "plb-text",
                      "aria-label": inputMode === "md" ? "条目 Markdown 正文" : "条目纯文本正文（保存前自动转 Markdown）",
                      value: textNow, readOnly: locked, spellCheck: false,
                      placeholder: inputMode === "md"
                        ? "直接写 Markdown： # 标题 / - 列表 / ``` 代码块 / | 表格 | 都会被渲染成阅读视图…"
                        : "直接写纯文本；切回 Markdown 或保存前，会统一经校验器规范成 Markdown…",
                      onChange: (event) => changeDraft({ text: event.target.value }),
                    }) : h("p", { className: "plb-muted" }, "只读：下面是渲染后的阅读视图；原始文本可用「下载草稿」导出。"),
                    mdProblems.length ? h("div", { className: "plb-notice plb-error", role: "alert" },
                      "保存前请先处理：", h("ul", null, mdProblems.map((text, index) => h("li", { key: index }, text)))) : null,
                    showRendered ? renderMarkdown(textNow, "edit") : null),
              structured ? h("p", { className: "plb-muted" }, "只填写字段即可；编号与协议格式由服务端保留并生成。保存前可预览实际 Markdown。" +
                (selected.editor.type === "lessons" ? " 症状、根因、证据、做法和范围可分行输入；协议要求单行，服务端会把换行与相邻空白折成空格，预览显示最终结果。" : "")) : null,
              h("div", { className: "plb-actions" },
                button(previewing ? "校验中…" : "校验 / 格式预览", () => submit(true), !canWrite || locked || stale),
                button(saving ? "保存中…" : journal ? "追加新记录" : target.entry ? "保存此条目" : "保存全文", () => submit(false), !canWrite || locked || !dirty || stale, true),
                button("下载草稿", downloadDraft, !draft),
                button(dirty ? "放弃此草稿并重读" : "重新读取", discard, locked),
                dirty ? h("span", { className: "plb-muted", role: "status" }, "未保存 · 草稿已暂存") : null),
              preview !== null ? h("section", { "aria-label": "服务端格式预览" }, h("h3", null, "格式预览（尚未写入）"),
                h("pre", { className: "plb-preview" }, preview),
                h("h3", null, "渲染结果"), renderMarkdown(preview, "preview")) : null))));
    }








    function registerBoard(ctx) {
    try {

      ctx.effect(() => {
        const beforeUnload = (event) => {
          if (!boardDrafts.size && !boardPendingWrite) return;
          event.preventDefault(); event.returnValue = "";
        };
        window.addEventListener("beforeunload", beforeUnload);
        return () => window.removeEventListener("beforeunload", beforeUnload);
      }, "ledger-board: unsaved draft navigation warning");














      const offMain = ctx.slots.inject("main", () =>
        ctx.slots.register({ name: "main", key: BOARD_ID }, (bprops) =>
          h(LedgerBoard, Object.assign({}, bprops))
        )
      );








      const offSeat = ctx.slots.inject("sidebar.panellist", () =>
        ctx.slots.register(
          { name: "sidebar.panellist", id: BOARD_ID, order: 8, label: "项目台账" },
          (panelProps) => h(LedgerIcon, Object.assign({ size: 18 }, panelProps))
        )
      );


      try {
        globalThis.__dshProjectLedgerBoard = {
          plugin: PLUGIN_ID,
          ok: true,
          panelId: BOARD_ID,
          slots: ["sidebar.panellist", "main"],
        };
      } catch {}
      try {
        ctx.effect(
          () => () => {
            try {
              offMain && offMain();
            } catch {}
            try {
              offSeat && offSeat();
            } catch {}
          },
          PLUGIN_ID + ": 看板座位持有"
        );
      } catch {}
    } catch (e) {

      try {
        globalThis.__dshProjectLedgerBoard = {
          plugin: PLUGIN_ID,
          ok: false,
          message: String((e && e.message) || e),
        };
      } catch {}
      try {
        ctx.logger?.warn?.("[" + PLUGIN_ID + "] 看板注册失败：" + String((e && e.message) || e));
      } catch {}
    }
    }

    return { name, inject, apply };
  },
});
