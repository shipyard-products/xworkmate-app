
;(function(){'use strict';const loader=window.__ModuleLoader__;if(!loader||loader.modules?.['dsh-session-hub'])return;
loader.load({id:'dsh-session-hub',factory:function(require){const factories=Object.create(null);
const sheets={"theme":"/* DSH puts the effective theme on body, including portals. Resolve aliases here,\n   not on html and not via a second prefers-color-scheme decision. */\nbody {\n  --sh-text:var(--dsw-alias-label-primary,CanvasText);\n  --sh-muted:var(--dsw-alias-label-secondary,var(--sh-text));\n  --sh-panel:var(--dsw-alias-bg-layer-2,Canvas);\n  --sh-line:var(--dsw-alias-border-l2,color-mix(in srgb,var(--sh-text) 12%,transparent));\n  --sh-stroke:var(--dsw-alias-border-l4,var(--sh-line));\n  --sh-hover:var(--dsw-alias-interactive-bg-hover,var(--sh-line));\n  --sh-active:var(--dsw-alias-interactive-bg-active,var(--sh-stroke));\n  --sh-inset:color-mix(in srgb,var(--sh-text) 5%,var(--sh-panel));\n  --sh-fill:var(--dsw-alias-button-primary-fill,var(--sh-text));\n  --sh-on-fill:var(--dsw-alias-label-primary-foreground,var(--sh-panel));\n  --sh-blue:var(--dsw-alias-state-business-primary,Highlight);\n  --sh-gold:var(--dsw-alias-state-warn-primary,var(--sh-text));\n  --sh-focus:color-mix(in srgb,var(--sh-blue) 74%,var(--sh-text));\n  --sh-warn:color-mix(in srgb,var(--sh-gold) 45%,var(--sh-text));\n  --sh-error:color-mix(in srgb,var(--dsw-alias-state-error-primary,var(--sh-text)) 65%,var(--sh-text));\n  --sh-success:color-mix(in srgb,var(--dsw-alias-state-success-primary,var(--sh-text)) 50%,var(--sh-text));\n  --sh-mask:var(--dsw-alias-bg-mask-1,var(--sh-stroke));\n  --sh-shadow:var(--dsw-shadow-lv3,0 8px 24px var(--sh-stroke));\n  --sh-r:var(--dsw-radius-sm,8px);--sh-menu:var(--dsw-radius-md,12px);\n  --sh-dialog:var(--dsw-radius-xl,20px);\n  --sh-font:var(--dsw-font-family,system-ui,sans-serif);\n  --sh-label:12px;--sh-small:13px;--sh-body:14px;--sh-title:16px;\n  --sh-pad:20px;--sh-gap:8px;--sh-control:32px;--sh-bar:28px;\n}\n.sh-sr{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}\n:is(.dshhubmr-wrap,.dshhubgate-trigger-wrap,.dshhubpp-trigger-wrap,.dshhubpc-wrap){display:inline-flex;align-items:center;flex:none;position:relative}\n/* rc.4: the input.right list and each slot item are display:contents. Only\n   harmonize known entry points alongside an actual hub trigger. Never style\n   generic buttons inside a slot: panels can render inline as well as in portals. */\n@scope ([data-composer-card]:has([data-slot=\"conversation.input.right\"]>[data-slot-item]>:is(.sh-toolbar,.dshhubmr-wrap,.dshhubgate-trigger-wrap,.dshhubpp-trigger-wrap,.dshhubpc-wrap))) {\n  /* Leave the leading tools, activity and send controls to InputBar. Permit\n     the right group to wrap between entries rather than shrink their labels. */\n  div:has(>div>[data-slot=\"conversation.input.right\"]){max-inline-size:100%}\n  div:has(>[data-slot=\"conversation.input.right\"]):has(>[data-slot=\"conversation.input.model\"]){\n    flex-wrap:wrap;justify-content:flex-end;gap:4px;\n  }\n  /* Show the shipped leading model glyph beside the label too. Keep the\n     native compact measurement, effort, chevron, spinner and menu untouched. */\n  [data-slot=\"conversation.input.model\"][data-plugin=\"@deepseek-ai/dsh-client-ui-model-selection\"]>div>button[aria-haspopup=\"menu\"]>svg:first-child{display:block}\n  [data-slot=\"conversation.input.plan\"][data-plugin=\"@deepseek-ai/dsh-client-ui-plan\"]>span>button>span[aria-hidden=\"true\"]{\n    &, &>svg{width:16px;height:16px}\n  }\n}\n/* Our triggers keep their own style even if a host omits its slot anchors. */\n:is(.sh-toolbar,.dshhubmr-wrap,.dshhubgate-trigger-wrap,.dshhubpp-trigger-wrap,.dshhubpc-wrap),\n[data-composer-card] [data-slot=\"conversation.input.right\"]:has(>[data-slot-item]>:is(.sh-toolbar,.dshhubmr-wrap,.dshhubgate-trigger-wrap,.dshhubpp-trigger-wrap,.dshhubpc-wrap))>[data-slot-item]{\n    &>button:is(.sh-launch,.dshhubgate-trigger,.dshhubpp-trigger,.dshhubpc-btn,.dshhubmr-btn),\n    &>.dshck-wrap>button.dshck-btn,\n    &>.dshllb-wrap>button[data-dshllb-toggle],\n    &>button.dsms-toggle[data-dsms-toggle],\n    &>button.dpu-trigger[data-dpu=\"trigger\"],\n    &>span>button.dsagd-trigger,\n    &>.dshcl-entry>button[data-dshcl=\"open-panel\"],\n    &[data-plugin=\"dsh-int-multi-session\"]>button[aria-label],\n    &>.codexSpeedShortcutSeat[data-layout=\"label\"]>button.codexSpeedShortcut,\n    &[data-plugin=\"dsh-isolated-workspaces\"]>div>button.dshws-btn-sm,\n    &[data-plugin=\"dsh-isolated-workspaces\"]>div>span>button.dshws-btn-sm{\n      display:inline-flex;align-items:center;justify-content:center;box-sizing:border-box;gap:4px;\n      height:var(--sh-bar);padding:0 6px;border:0;border-radius:var(--sh-r);box-shadow:none;\n      background:transparent;color:var(--sh-muted);white-space:nowrap;\n      font:500 var(--sh-small)/20px var(--sh-font);\n      &:enabled{cursor:pointer;opacity:1}\n      &:enabled:hover{background:var(--sh-hover);color:var(--sh-text)}\n      &:is(:enabled:active,[aria-expanded=true],[aria-pressed=true],[data-on=\"1\"]){background:var(--sh-active);color:var(--sh-text)}\n      &:is(.dshhubgate-trigger-err,.dshhubpp-trigger-err,.dsagd-trigger-err){color:var(--sh-error)}\n      &:focus-visible{outline:2px solid var(--sh-focus);outline-offset:1px}\n      &>svg,&>span>svg{flex:none;width:16px;height:16px}\n      /* Pure text triggers: add an upload, rocket, gauge, bolt or context\n         glyph without inserting nodes into React's tree or changing names. */\n      &.dpu-trigger{--sh-symbol:url(\"data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'><path d='M8 10V2m-4 4 4-4 4 4M2 10v3a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1v-3' fill='none' stroke='black' stroke-width='1.4' stroke-linecap='round' stroke-linejoin='round'/></svg>\")}\n      &.dsagd-trigger{--sh-symbol:url(\"data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'><path d='M5 9q3-7 9-7 0 6-7 9ZM6 7H2l3-3h3m1 6v4l3-3V8M4 12l-2 2' fill='none' stroke='black' stroke-width='1.4' stroke-linecap='round' stroke-linejoin='round'/></svg>\")}\n      &[data-dshcl=\"open-panel\"]{--sh-symbol:url(\"data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'><path d='M2 12a6.5 6.5 0 1 1 12 0M8 10l3-4' fill='none' stroke='black' stroke-width='1.4' stroke-linecap='round'/></svg>\")}\n      &.codexSpeedShortcut{--sh-symbol:url(\"data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'><path d='M9 1 3 9h4l-1 6 7-9H9Z' fill='none' stroke='black' stroke-width='1.4' stroke-linejoin='round'/></svg>\")}\n      &.dshws-btn-sm:not([title],.dshws-role-pill){--sh-symbol:url(\"data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'><path d='M2 4a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2H7l-4 2v-2a2 2 0 0 1-1-2ZM5 6h6M5 9h3' fill='none' stroke='black' stroke-width='1.4' stroke-linejoin='round' stroke-linecap='round'/></svg>\")}\n      &:is(.dpu-trigger,.dsagd-trigger,[data-dshcl=\"open-panel\"],.codexSpeedShortcut,.dshws-btn-sm:not([title],.dshws-role-pill)):not(:has(svg))::before{\n        content:'';flex:none;width:16px;height:16px;background:currentColor;mask:var(--sh-symbol) center/contain no-repeat;\n      }\n    }\n    &>.dshck-wrap>button.dshck-btn[data-on=\"1\"]>.dshck-dot{color:var(--sh-success)}\n}\n.dshhubgate-trigger-badge{padding:0 5px;border-radius:6px;font-size:var(--sh-label);line-height:18px;background:var(--sh-hover);color:var(--sh-text)}\n.dshhubmr-dot{width:6px;height:6px;flex:none;border-radius:50%;background:var(--sh-blue)}\n.dshhubpc-label{max-width:8em;overflow:hidden;text-overflow:ellipsis}\n.dshhubgate-overlay,.dshhubmr-mask{position:fixed;inset:0;z-index:2147483000;display:flex;align-items:center;justify-content:center;padding:16px;box-sizing:border-box;background:var(--sh-mask);color:var(--sh-text)}\n:is(.dshhubgate-dialog,.dshhubmr-pop,.dshhubpc-pop,.dshhubpp-panel){\n  box-sizing:border-box;display:flex;flex-direction:column;overflow:hidden;overscroll-behavior:contain;\n  max-height:min(86dvh,820px);min-width:0;text-align:start;overflow-wrap:anywhere;\n  border:1px solid var(--sh-line);border-radius:var(--sh-dialog);box-shadow:var(--sh-shadow);\n  background:var(--sh-panel);color:var(--sh-text);font:var(--sh-body)/22px var(--sh-font);\n}\n.dshhubpc-pop,.dshhubpp-panel{position:fixed;z-index:2147483000;border-radius:var(--sh-menu);font-size:var(--sh-small);line-height:20px;--sh-pad:12px}\n:is(.dshhubgate-dialog,.dshhubmr-pop,.dshhubpc-pop,.dshhubpp-panel) :is(button,input,textarea,select,summary){box-sizing:border-box;font-family:inherit;max-width:100%}\n:is(.dshhubgate-dialog,.dshhubmr-pop,.dshhubpc-pop,.dshhubpp-panel) :is(button,select,summary,input[type=radio],input[type=checkbox]){cursor:pointer;accent-color:var(--sh-fill)}\n:is(.dshhubgate-dialog,.dshhubmr-pop,.dshhubpc-pop,.dshhubpp-panel) :is(button,input,select):disabled{cursor:default}\n:is(.dshhubgate-dialog,.dshhubmr-pop,.dshhubpc-pop,.dshhubpp-panel) :is(button,input,textarea,select,summary,[tabindex]):focus-visible{outline:2px solid var(--sh-focus);outline-offset:1px}\n:is(.dshhubgate-head,.dshhubmr-head,.dshhubpp-head,.dshhubpc-head){display:flex;align-items:center;gap:var(--sh-gap);padding:14px var(--sh-pad) 4px;flex:none}\n.dshhubgate-title,.dshhubmr-title,.dshhubpp-title,.dshhubpc-head>span:first-child{color:var(--sh-text);font-size:var(--sh-title);line-height:24px;font-weight:600}\n.dshhubpp-head,.dshhubpc-head{padding-block:10px 6px}\n.dshhubpp-title,.dshhubpc-head>span:first-child{font-size:var(--sh-body)}\n.dshhubgate-head-summary,.dshhubpp-count{flex:1;min-width:0;color:var(--sh-muted);font-size:var(--sh-small)}\n.dshhubmr-title{flex:1}\n.dshhubgate-close,.dshhubpp-icon-btn,.dshhubmr-x,.dshhubmr-rm{display:grid;place-items:center;width:28px;height:28px;flex:none;border:none;background:transparent;border-radius:var(--sh-r);color:var(--sh-muted);padding:0;font:18px/1 var(--sh-font)}\n.dshhubgate-close::after{content:'×'}\n:is(.dshhubgate-close,.dshhubpp-icon-btn,.dshhubmr-x,.dshhubmr-rm,.dshhubgate-caret,.dshhubgate-tpltoggle):hover{background:var(--sh-hover);color:var(--sh-text)}\n:is(.dshhubgate-search,.dshhubgate-input,.dshhubmr-in,.dshhubmr-sel,.dshhubpp-search-input,.dshhubpp-textarea,.dshhubpp-row-textarea){\n  min-width:0;min-height:var(--sh-control);padding:5px 10px;border:1px solid var(--sh-line);border-radius:var(--sh-r);\n  background:var(--sh-inset);color:var(--sh-text);font:var(--sh-small)/20px var(--sh-font)\n}\n:is(.dshhubgate-dialog,.dshhubmr-pop,.dshhubpp-panel) :is(input,textarea)::placeholder{color:var(--sh-muted);opacity:1}\n:is(.dshhubgate-dialog,.dshhubmr-pop,.dshhubpp-panel) :is(input,textarea,select):hover{border-color:var(--sh-stroke)}\n:is(.dshhubgate-btn,.dshhubpp-btn,.dshhubmr-btn2){\n  padding:5px 12px;min-height:var(--sh-control);border:1px solid var(--sh-stroke);border-radius:var(--sh-r);\n  background:transparent;color:var(--sh-text);font:500 var(--sh-small)/20px var(--sh-font);white-space:nowrap\n}\n:is(.dshhubgate-btn,.dshhubpp-btn,.dshhubmr-btn2):enabled:hover{background:var(--sh-hover)}\n:is(.dshhubgate-btn-primary,.dshhubpp-btn-primary,.dshhubmr-btn2[data-primary='1']):enabled{background:var(--sh-fill);color:var(--sh-on-fill);border-color:transparent}\n:is(.dshhubgate-btn-primary,.dshhubpp-btn-primary,.dshhubmr-btn2[data-primary='1']):enabled:hover{background:var(--dsw-alias-button-primary-hover,var(--sh-fill))}\n:is(.dshhubgate-btn,.dshhubpp-btn,.dshhubmr-btn2):disabled{background:var(--sh-inset);border-color:transparent;color:var(--sh-muted);opacity:.72}\n:is(.dshhubgate-tpldanger,.dshhubpp-btn-danger,.dshhubmr-btn2[data-danger='1']):enabled,.dshhubmr-rm:hover{color:var(--sh-error)}\n:is(.dshhubmr-pop,.dshhubgate-dialog,.dshhubpc-pop,.dshhubpp-panel) button:enabled:active{box-shadow:inset 0 0 0 1px currentColor}\n@media(prefers-reduced-motion:no-preference){\n  :is(.dshhubgate-dialog,.dshhubmr-pop,.dshhubpc-pop,.dshhubpp-panel){animation:sh-enter 110ms ease-out}\n  @keyframes sh-enter{from{opacity:0;transform:translateY(2px)}to{opacity:1;transform:none}}\n}\n@media(max-width:720px){\n  body{--sh-pad:12px}\n  .dshhubgate-overlay,.dshhubmr-mask{padding:8px}\n  .dshhubgate-dialog,.dshhubmr-pop{max-height:calc(100dvh - 16px)}\n}\n@container (max-width:720px){\n  .dshhubgate-trigger-badge{display:none}\n}\n@container (max-width:540px){\n  :is(.dshhubgate-trigger,.dshhubpp-trigger,.dshhubpc-btn,.dshhubmr-btn){width:var(--sh-bar)}\n  .dshhubmr-dot{position:absolute;inset-inline-end:1px;top:2px}\n  :is(.dshhubgate-trigger,.dshhubpp-trigger,.dshhubpc-btn,.dshhubmr-btn)>span:not(.dshhubmr-dot){position:absolute;clip-path:inset(50%);width:1px;height:1px;overflow:hidden}\n}\n.sh-toolbar,.sh-toolbar[data-compact='0']>.sh-entries{display:contents}\n.sh-toolbar>.sh-entries[hidden]{display:none}\n.sh-toolbar>.sh-entries[role=menu]:focus:not(:focus-visible){outline:none}\n.sh-toolbar>.sh-entries[role=menu]:not([hidden]){\n  display:grid;box-sizing:border-box;position:fixed;inset:auto;margin:0;z-index:2147482999;\n  width:min(220px,calc(100vw - 16px));overflow:auto;overscroll-behavior:contain;\n  padding:5px;gap:2px;border:1px solid var(--sh-line);border-radius:var(--sh-menu);\n  background:var(--sh-panel);color:var(--sh-text);box-shadow:var(--sh-shadow);\n}\n.sh-toolbar .sh-entries[role=menu]>:is(.dshhubmr-wrap,.dshhubgate-trigger-wrap,.dshhubpp-trigger-wrap,.dshhubpc-wrap){min-width:0;display:flex}\n.sh-toolbar[data-compact='1']>.sh-entries[role=menu]>:is(.dshhubmr-wrap,.dshhubgate-trigger-wrap,.dshhubpp-trigger-wrap,.dshhubpc-wrap)>button[role=menuitem]{\n  width:100%;min-width:0;height:36px;justify-content:flex-start;gap:10px;padding:0 10px;color:var(--sh-text);\n  &:focus-visible{outline-offset:-2px}\n  &>span:not(.dshhubmr-dot){position:static;clip-path:none;width:auto;height:auto}\n  &>.dshhubpc-label,&>.dshhubgate-trigger-badge{margin-inline-start:auto;display:block;color:var(--sh-muted);background:none;font-size:var(--sh-label);padding:0}\n  &>.dshhubpc-label{max-width:8em}\n  &>.dshhubmr-dot{position:static;margin-inline-start:auto}\n}\n.sh-toolbar .sh-entries button:is(.dshhubmr-btn,.dshhubgate-trigger,.dshhubpp-trigger,.dshhubpc-btn),.sh-toolbar .sh-launch{\n  appearance:none;border:0;box-shadow:none;\n  &:not(:focus-visible){outline:none}\n  &>svg{display:block;flex:none;width:16px;height:16px}\n}\n@media(forced-colors:active){body{--sh-focus:Highlight;--sh-line:ButtonText;--sh-stroke:ButtonText;--sh-panel:Canvas;--sh-text:CanvasText;--sh-muted:CanvasText;--sh-fill:Highlight;--sh-on-fill:HighlightText}}\n","gate":".dshhubgate-dialog{width:min(920px,100%)}\n.dshhubgate-head{flex-wrap:wrap}\n.dshhubgate-scope,.dshhubgate-foot,.dshhubgate-savebar,.dshhubgate-searchbar,.dshhubgate-tplbar{padding-inline:var(--sh-pad);flex:none}\n.dshhubgate-scope,.dshhubgate-tplmeta,.dshhubgate-tplmore,.dshhubgate-note,.dshhubgate-saveidle,.dshhubgate-foot{font-size:var(--sh-small);line-height:20px;color:var(--sh-muted)}\n.dshhubgate-searchbar,.dshhubgate-tplbar,.dshhubgate-savebar,.dshhubgate-tplactions,.dshhubgate-tplnew{display:flex;align-items:center;gap:var(--sh-gap);flex-wrap:wrap}\n.dshhubgate-searchbar{padding-block:12px 4px;gap:16px}\n.dshhubgate-search,.dshhubgate-input{flex:1 1 140px}\n.dshhubgate-reading,.dshhubgate-meta,.dshhubgate-kind,.dshhubgate-badge,.dshhubgate-tpltag{font-size:var(--sh-label);font-variant-numeric:tabular-nums;color:var(--sh-muted);line-height:18px}\n.dshhubgate-reading{text-align:end}\n.dshhubgate-tplbar{justify-content:space-between;padding-block:4px 8px;border-bottom:1px solid var(--sh-line)}\n.dshhubgate-tpltoggle,.dshhubgate-tplmore>summary{padding:3px 6px;min-height:28px;margin-inline-start:-6px;background:transparent;color:var(--sh-text);border:0;border-radius:var(--sh-r);font:500 var(--sh-small)/20px var(--sh-font)}\n.dshhubgate-tpltoggle span{display:inline-block;width:18px;text-align:start}\n.dshhubgate-tplmore>summary{width:fit-content}\n.dshhubgate-tplmore>summary:hover{background:var(--sh-hover)}\n.dshhubgate-body{flex:1 1 auto;min-height:56px;overflow:auto;overscroll-behavior:contain;padding:4px calc(var(--sh-pad) - 6px) 12px}\n.dshhubgate-tplworkspace{padding:12px 6px;border-bottom:1px solid var(--sh-line)}\n.dshhubgate-tplgrid{display:grid;grid-template-columns:minmax(0,2fr) minmax(0,3fr);gap:16px}\n.dshhubgate-tpllist{min-width:0;max-height:208px;overflow:auto;background:var(--sh-inset);border:none;padding:4px;margin:0;border-radius:var(--sh-menu)}\n.dshhubgate-tplitem{display:flex;align-items:center;gap:var(--sh-gap);min-height:36px;padding:4px 8px;border-radius:var(--sh-r);cursor:pointer}\n.dshhubgate-tplitem:hover{background:var(--sh-hover)}\n.dshhubgate-tplitem:has(input:checked){background:var(--sh-active);font-weight:500}\n.dshhubgate-tplname{flex:1;min-width:0}\n.dshhubgate-tpldetail{display:grid;gap:var(--sh-gap);align-content:start}\n.dshhubgate-tpltitle,.dshhubgate-tplmeta{margin:0}\n.dshhubgate-tpltitle{font-size:var(--sh-body);line-height:22px;font-weight:600}\n.dshhubgate-tplnew,.dshhubgate-tplnew + p{margin-top:8px}\n.dshhubgate-tplnew label,.dshhubgate-savedot{font-size:var(--sh-small)}\n.dshhubgate-kicker{padding:10px 6px 4px;color:var(--sh-muted);font-size:var(--sh-small);font-weight:500}\n.dshhubgate-row{display:flex;align-items:center;gap:var(--sh-gap);padding:5px 6px;border-radius:var(--sh-r)}\n.dshhubgate-row:hover,.dshhubgate-row:focus-within{background:var(--sh-hover)}\n.dshhubgate-caret,.dshhubgate-caret-spacer{display:grid;place-items:center;flex:0 0 24px;width:24px;height:24px;border:none;border-radius:6px;padding:0;background:transparent;color:var(--sh-muted);font-size:var(--sh-small)}\n.dshhubgate-label-group{display:flex;align-items:baseline;gap:var(--sh-gap);flex:1;min-width:0;flex-wrap:wrap;font-weight:500}\n.dshhubgate-kind{font-weight:400}\n.dshhubgate-badge,.dshhubgate-tpltag{border-radius:999px;background:var(--sh-inset);padding:1px 7px;white-space:nowrap}\n.dshhubgate-meta{flex:none;white-space:nowrap}\n.dshhubgate-modes{display:inline-flex;gap:2px;flex:none;padding:2px;border-radius:var(--sh-r);background:var(--sh-inset)}\n.dshhubgate-mode{min-height:24px;padding:2px 9px;white-space:nowrap;border:0;background:transparent;color:var(--sh-muted);font:var(--sh-label)/18px var(--sh-font);border-radius:6px}\n.dshhubgate-mode:enabled:hover{background:var(--sh-hover);color:var(--sh-text)}\n.dshhubgate-mode-on,.dshhubgate-mode-on:enabled:hover{background:var(--sh-panel);box-shadow:var(--dsw-shadow-lv1,0 1px 2px var(--sh-line));font-weight:600;color:var(--sh-text)}\n.dshhubgate-modes-off{opacity:.68}\n.dshhubgate-tool{padding-inline-start:24px;font-size:var(--sh-small)}\n.dshhubgate-label{flex:0 1 auto;min-width:0;max-width:34%;font-family:var(--ds-font-family-code,monospace)}\n.dshhubgate-desc{flex:1 1 120px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:var(--sh-label);color:var(--sh-muted)}\n.dshhubgate-tool-hidden .dshhubgate-label{text-decoration:line-through}\n:is(.dshhubgate-tool-hidden,.dshhubgate-tool-unmounted,.dshhubgate-group-unmounted){color:var(--sh-muted)}\n.dshhubgate-defdesc,.dshhubgate-def{margin:4px 0 8px 32px;white-space:pre-wrap;font-size:var(--sh-small);color:var(--sh-muted)}\n.dshhubgate-def,.dshhubgate-notice{padding:10px;background:var(--sh-inset);color:var(--sh-text);border-radius:var(--sh-r);font-size:var(--sh-small)}\n.dshhubgate-def{max-height:320px;overflow:auto;font:var(--sh-label)/18px var(--ds-font-family-code,monospace)}\n.dshhubgate-note{padding:8px}\n.dshhubgate-savedot,.dshhubgate-warn{color:var(--sh-warn)}\n.dshhubgate-err,.dshhubgate-tplmeta[role=alert]{color:var(--sh-error)}\n.dshhubgate-savebar{border-top:1px solid var(--sh-line);padding-block:12px 14px}\n.dshhubgate-savebar>span{flex:1}\n@media(max-width:800px){\n  .dshhubgate-row{flex-wrap:wrap;gap:4px 6px}\n  .dshhubgate-tool{padding-inline-start:8px}\n  .dshhubgate-row .dshhubgate-meta{order:5;box-sizing:border-box;flex:0 0 100%;padding-inline-start:30px;white-space:normal;overflow-wrap:anywhere}\n  .dshhubgate-desc{order:4;box-sizing:border-box;flex-basis:100%;padding-inline-start:30px;white-space:normal;overflow-wrap:anywhere}\n  .dshhubgate-label{flex:1;max-width:none}\n}\n@media(max-width:600px),(max-height:520px){\n  .dshhubgate-dialog{overflow:auto;max-height:calc(100dvh - 16px)}\n  .dshhubgate-body{flex:none;overflow:visible}\n  .dshhubgate-head-summary{order:4;flex-basis:100%}\n  .dshhubgate-title{flex:1}\n  .dshhubgate-searchbar{gap:6px}\n  .dshhubgate-reading{text-align:start}\n  .dshhubgate-tplgrid{grid-template-columns:minmax(0,1fr)}\n  .dshhubgate-row .dshhubgate-modes{order:3;margin-inline-start:auto}\n  .dshhubgate-row .dshhubgate-label-group{flex-basis:calc(100% - 32px)}\n}\n","prompts":".dshhubpp-panel{overflow:auto}\n.dshhubpp-search{padding:0 var(--sh-pad) 8px}\n.dshhubpp-search-input,.dshhubpp-textarea{width:100%}\n.dshhubpp-list{flex:1 1 auto;overflow:auto;overscroll-behavior:contain;min-height:48px;padding:2px 6px 6px}\n.dshhubpp-note{padding:10px;color:var(--sh-muted)}\n.dshhubpp-row{display:flex;align-items:center;gap:6px;padding:5px 6px;border-radius:var(--sh-r);cursor:pointer}\n.dshhubpp-row:hover,.dshhubpp-row:focus-within{background:var(--sh-hover)}\n.dshhubpp-row-editing{cursor:default;align-items:flex-start}\n.dshhubpp-dragging{opacity:.5}\n.dshhubpp-over{outline:1px solid var(--sh-focus)}\n.dshhubpp-drag,.dshhubpp-num{flex:none;color:var(--sh-muted);font-size:var(--sh-label);font-variant-numeric:tabular-nums}\n.dshhubpp-drag{cursor:grab;user-select:none}\n.dshhubpp-num{min-width:22px}\n.dshhubpp-text{flex:1;min-width:0;min-height:26px;white-space:pre-wrap;overflow-wrap:anywhere;text-align:start;overflow:hidden;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;line-clamp:2;color:var(--sh-text);font:inherit;background:none;padding:2px;border:none;border-radius:4px}\n.dshhubpp-row-actions{display:flex;flex:none;gap:4px;opacity:0}\n.dshhubpp-row:is(:hover,:focus-within,.dshhubpp-row-editing) .dshhubpp-row-actions{opacity:1}\n.dshhubpp-row-actions .dshhubpp-btn{min-height:26px;font-size:var(--sh-label);padding:2px 6px;border-color:transparent}\n.dshhubpp-row-textarea{flex:1;min-height:72px}\n.dshhubpp-add{display:flex;flex-direction:column;gap:var(--sh-gap);padding:var(--sh-pad);border-top:1px solid var(--sh-line)}\n.dshhubpp-textarea,.dshhubpp-row-textarea{resize:vertical;max-height:160px}\n.dshhubpp-addbar{display:flex;align-items:center;gap:var(--sh-gap)}\n.dshhubpp-hint{flex:1;color:var(--sh-muted);font-size:var(--sh-label)}\n.dshhubpp-notice{padding:0 var(--sh-pad) 10px;color:var(--sh-error)}\n@media(hover:none){.dshhubpp-row-actions{opacity:1}}\n@media(max-width:375px){.dshhubpp-row-actions{flex-direction:column}}\n","presets":".dshhubpc-pop{overflow:auto;padding:0 6px 6px}\n.dshhubpc-head{padding-inline:6px;justify-content:space-between;flex-wrap:wrap;font-size:var(--sh-label);color:var(--sh-muted)}\n.dshhubpc-item{display:flex;align-items:flex-start;gap:var(--sh-gap);width:100%;flex:none;text-align:start;padding:8px;border:0;border-radius:var(--sh-r);background:transparent;color:var(--sh-text);font:inherit}\n.dshhubpc-item[data-cur='1']{background:var(--sh-inset)}\n.dshhubpc-item:enabled:hover{background:var(--sh-hover)}\n.dshhubpc-item:enabled:active{background:var(--sh-active)}\n.dshhubpc-item:disabled{color:var(--sh-muted)}\n.dshhubpc-tick{width:14px;flex:none;text-align:center;color:var(--sh-focus)}\n.dshhubpc-body{min-width:0;display:flex;flex:1;flex-wrap:wrap;gap:2px 8px;align-items:baseline;overflow-wrap:anywhere}\n.dshhubpc-name{font-size:var(--sh-body);font-weight:500}\n.dshhubpc-id,.dshhubpc-desc,.dshhubpc-note{font-size:var(--sh-label);line-height:18px;color:var(--sh-muted)}\n.dshhubpc-id{font-family:var(--ds-font-family-code,monospace)}\n.dshhubpc-desc{width:100%;white-space:normal}\n.dshhubpc-note{margin:6px 6px 0;padding:8px 0 4px;border-top:1px solid var(--sh-line)}\n.dshhubpc-err{color:var(--sh-error)}\n.dshhubpc-warn{color:var(--sh-warn)}\n","router":".dshhubmr-pop{width:min(780px,100%);position:relative;overflow:auto;scroll-padding-block:56px 76px}\n.dshhubmr-head{background:var(--sh-panel);position:sticky;top:0;z-index:1;padding-bottom:8px}\n.dshhubmr-pop>div:not(.dshhubmr-head){padding-inline:var(--sh-pad);flex:none}\n.dshhubmr-sec,.dshhubmr-fold{border-top:1px solid var(--sh-line);padding-block:12px}\n.dshhubmr-foot{padding-bottom:12px}\n.dshhubmr-foot .dshhubmr-sum{color:var(--sh-muted);font-weight:400;font-size:var(--sh-small)}\n.dshhubmr-foot .dshhubmr-mono{padding:6px 0;user-select:text}\n.dshhubmr-sec:first-child{border-top:none}\n.dshhubmr-sech,.dshhubmr-sum{font-size:var(--sh-body);line-height:22px;color:var(--sh-text);font-weight:600}\n.dshhubmr-hint,.dshhubmr-foot{color:var(--sh-muted);font-size:var(--sh-small);line-height:20px}\n.dshhubmr-hint,.dshhubmr-row,.dshhubmr-pre{margin-top:6px}\n.dshhubmr-pop>.dshhubmr-hint{margin-top:0}\n.dshhubmr-source{margin-top:6px;font-size:var(--sh-small);font-weight:600}\n.dshhubmr-fields{min-inline-size:0;border:0;margin:0;padding:0}\n.dshhubmr-fields:first-child>.dshhubmr-fold{border-top:0}\n.dshhubmr-fields+.dshhubmr-fields{border-top:1px solid var(--sh-line)}\n.dshhubmr-quick{font-size:var(--sh-small);max-height:132px;overflow:auto;padding:3px;margin-inline:-3px}\n.dshhubmr-quick .dshhubmr-btn2{white-space:normal;overflow-wrap:anywhere}\n.dshhubmr-confirm span{flex:1 1 190px;font-size:var(--sh-small)}\n.dshhubmr-row,.dshhubmr-radios,.dshhubmr-radios label{display:flex;gap:var(--sh-gap);align-items:center;flex-wrap:wrap}\n.dshhubmr-row{margin-top:10px}\n.dshhubmr-row:is(label),.dshhubmr-radios label{cursor:pointer;font-size:var(--sh-small);min-height:26px}\n.dshhubmr-radios{margin-top:8px;gap:12px}\n.dshhubmr-pop input:is([type=radio],[type=checkbox]){width:16px;height:16px;margin:0}\n.dshhubmr-in[data-w=p]{width:148px}\n.dshhubmr-in[data-w=m]{width:200px}\n.dshhubmr-in[data-w=t],.dshhubmr-in[data-w=n]{flex:1 1 150px}\n.dshhubmr-tbl{margin-top:10px;width:100%;table-layout:fixed;border-collapse:collapse}\n.dshhubmr-tbl :is(th,td){padding:3px;vertical-align:middle;box-sizing:border-box}\n.dshhubmr-tbl th{font:500 var(--sh-small)/20px var(--sh-font);text-align:start;color:var(--sh-muted)}\n.dshhubmr-tbl th:nth-child(2){width:21%}\n.dshhubmr-tbl th:nth-child(3){width:27%}\n.dshhubmr-tbl th:nth-child(4){width:158px}\n.dshhubmr-tbl th:last-child{width:34px}\n.dshhubmr-tbl .dshhubmr-in{width:100%}\n.dshhubmr-tbl textarea[data-w=t]{display:block;field-sizing:content;resize:vertical;overflow-wrap:anywhere;white-space:pre-wrap}\n.dshhubmr-preview{margin-top:6px;width:100%;table-layout:fixed;border-collapse:collapse;font:var(--sh-small)/20px var(--sh-font);color:var(--sh-text);user-select:text}\n.dshhubmr-preview :is(th,td){padding:4px 6px;vertical-align:top;text-align:start;overflow-wrap:anywhere;white-space:pre-wrap}\n.dshhubmr-preview th{color:var(--sh-muted);font-weight:500}\n.dshhubmr-preview th:first-child{width:32%}\n.dshhubmr-preview tr{border-bottom:1px solid var(--sh-line)}\n.dshhubmr-effort span{display:none}\n.dshhubmr-note{display:grid;gap:4px;margin-top:10px;font-size:var(--sh-small);line-height:20px}\n.dshhubmr-note>span{display:flex;justify-content:space-between;color:var(--sh-muted)}\n.dshhubmr-note textarea{width:100%;resize:vertical}\n.dshhubmr-sum{width:fit-content;padding:3px 6px;margin-inline-start:-6px;border-radius:var(--sh-r)}\n.dshhubmr-sum:hover{background:var(--sh-hover)}\n.dshhubmr-foldbody{padding-top:4px}\n.dshhubmr-mono,.dshhubmr-pre{font:var(--sh-label)/18px var(--ds-font-family-code,monospace);white-space:pre-wrap;overflow-wrap:anywhere}\n.dshhubmr-pre{padding:10px;background:var(--sh-inset);color:var(--sh-text);max-height:180px;overflow:auto;border-radius:var(--sh-r)}\n.dshhubmr-err,.dshhubmr-ok,.dshhubmr-warn{margin-block:6px;white-space:pre-wrap;font-size:var(--sh-small)}\n.dshhubmr-err{color:var(--sh-error)}.dshhubmr-ok{color:var(--sh-success)}.dshhubmr-warn{color:var(--sh-warn)}\n.dshhubmr-actions{position:sticky;bottom:0;padding-block:12px 14px;border-top:1px solid var(--sh-line);background:var(--sh-panel)}\n.dshhubmr-actions .dshhubmr-row{margin:0;justify-content:flex-end}\n.dshhubmr-actions .dshhubmr-row .dshhubmr-btn2{display:inline-flex;align-items:center;justify-content:center;height:var(--sh-control);padding-block:0;border:1px solid var(--sh-stroke);font:500 var(--sh-small)/20px var(--sh-font)}\n.dshhubmr-actions .dshhubmr-btn2:disabled{opacity:1}\n.dshhubmr-actions [data-danger]{margin-inline-end:auto}\n@media(max-width:680px){\n  .dshhubmr-preview,.dshhubmr-preview tbody,.dshhubmr-preview tr{display:block}\n  .dshhubmr-preview thead{display:none}\n  .dshhubmr-preview td{display:grid;grid-template-columns:5em minmax(0,1fr);padding-inline:0}\n  .dshhubmr-preview td::before{content:attr(data-label);color:var(--sh-muted)}\n  .dshhubmr-tbl,.dshhubmr-tbl tbody{display:block}\n  .dshhubmr-tbl thead{display:none}\n  .dshhubmr-tbl tr{display:grid;grid-template-columns:1fr 1fr 32px;gap:6px;margin-bottom:10px}\n  .dshhubmr-tbl td{display:block;min-width:0;padding:0}\n  .dshhubmr-tbl td:first-child{grid-column:1/3}\n  .dshhubmr-tbl td:last-child{grid-column:3;grid-row:1}\n  .dshhubmr-tbl .dshhubmr-effort{display:flex;grid-column:1/3;align-items:center;gap:var(--sh-gap)}\n  .dshhubmr-effort span{display:block;flex:none;color:var(--sh-muted);font-size:var(--sh-small)}\n  .dshhubmr-in[data-w=t]{flex-basis:100%}\n  .dshhubmr-actions{position:static}\n  .dshhubmr-btn2{padding-inline:8px}\n}\n@media(max-height:480px){.dshhubmr-actions,.dshhubmr-head{position:static}}\n"};
;((localLoader)=>{





















;(function () {
  'use strict'

  if (typeof window === 'undefined' || !localLoader) return


  if (localLoader.modules && localLoader.modules['dsh-session-hub-gate']) return

  localLoader.load({
    id: 'dsh-session-hub-gate',


    factory: function (require, moduleCss, registerEntry) {
      var React = require('react')
      var h = React.createElement

















      var createPortal = null
      try {
        var ReactDOM = require('react-dom')
        createPortal = ReactDOM.createPortal ?? ReactDOM.default?.createPortal ?? null
      } catch {
        createPortal = null
      }

      var CSS_ID = 'dsh-session-hub-gate-style'
      var API = '/dsh-session-hub-gate'

      function ensureStyles() {
        if (typeof document === 'undefined') return
        if (document.getElementById(CSS_ID)) return
        var style = document.createElement('style')
        style.id = CSS_ID
        style.setAttribute('data-plugin', 'dsh-session-hub-gate')
        style.textContent = moduleCss
        document.head.appendChild(style)
        return style
      }


      function fmtBytes(bytes) {
        var n = Number(bytes)
        if (!isFinite(n) || n <= 0) return '0 B'
        if (n < 1024) return n + ' B'
        if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB'
        return (n / 1024 / 1024).toFixed(1) + ' MB'
      }

      function fmtTokens(bytes) {
        var value = Number(bytes) / 4
        if (!isFinite(value) || value <= 0) return '0 tok'
        return '~' + (value < 1000 ? Math.max(1, Math.round(value)) : (value / 1000).toFixed(1) + 'k') + ' tok'
      }


      function fmtAgo(ts) {
        if (!ts) return '从未'
        var diff = Date.now() - Number(ts)
        if (!isFinite(diff) || diff < 0) return '刚刚'
        var min = Math.floor(diff / 60000)
        if (min < 1) return '刚刚'
        if (min < 60) return min + ' 分钟前'
        var hour = Math.floor(min / 60)
        if (hour < 24) return hour + ' 小时前'
        var day = Math.floor(hour / 24)
        return day + ' 天前'
      }

      function fetchJson(url, options) {
        return fetch(url, options).then(function (r) {
          return r.json().then(function (data) {
            if (!r.ok) {
              var msg = data && data.error ? data.error : 'HTTP ' + r.status
              throw new Error(msg)
            }
            return data
          })
        })
      }


      function prettyJson(value) {
        try {
          return JSON.stringify(value, null, 2)
        } catch (_) {
          return String(value)
        }
      }











      function ToolGateDialog(props) {
        var onClose = props.onClose
        var sessionId = props.sessionId || ''
        var hasSession = sessionId !== ''

        var s = React.useState({
          status: 'idle',
          error: '',
          data: null,

          openGroups: {},

          openTools: {},

          defs: {},

          defState: {},
          notice: '',
          draft: null,
          saving: false,
          templates: [],
          templateAllGroups: [],
          defaultTplId: null,
          tplStatus: 'idle',
          tplError: '',
          tplOpen: false,
          tplId: null,
          tplName: '',
          tplBusy: '',
          tplMessage: '',
          tplConfirm: null,

          filter: '',
        })
        var state = s[0]
        var setState = s[1]



        var requests = React.useRef({ active: false, groups: 0, templates: 0, life: 0, saving: false, templateWrite: false })
        var stateRef = React.useRef(state)
        stateRef.current = state
        var dialogRef = React.useRef(null)
        var bodyRef = React.useRef(null)
        var closeRef = React.useRef(null)
        var toggleRef = React.useRef(null)
        var focusRequest = React.useRef(null)
        var id = React.useId()

        var load = React.useCallback(function (afterSave) {
          var request = requests.current
          if (!request.active) return Promise.resolve(false)
          var version = ++request.groups
          setState(function (prev) {
            return Object.assign({}, prev, { status: 'loading', error: '' })
          })
          var url = API + '/groups' + (sessionId ? '?sessionId=' + encodeURIComponent(sessionId) : '?preview=1')
          return fetchJson(url)
            .then(function (data) {
              if (!request.active || request.groups !== version) return false
              if (!data || (Object.prototype.hasOwnProperty.call(data, 'sessionId') && (data.sessionId || '') !== sessionId)) {
                throw new Error('返回了不同对话的设置')
              }
              setState(function (prev) {
                return Object.assign({}, prev, {
                  status: 'ok', error: '', data: data,

                  draft: afterSave || !isDirty(prev) ? null : prev.draft,
                })
              })
              return true
            })
            .catch(function (err) {
              if (!request.active || request.groups !== version) return false
              setState(function (prev) {
                return Object.assign({}, prev, {
                  status: 'err',
                  error: (afterSave ? '已保存，但刷新失败：' : '读取对话设置失败：') + errorText(err),
                  draft: afterSave ? null : prev.draft,
                })
              })
              return false
            })
        }, [sessionId])

        var loadTemplates = React.useCallback(function (selectedId) {
          var request = requests.current
          if (!request.active) return Promise.resolve(false)
          var version = ++request.templates
          setState(function (prev) {
            return Object.assign({}, prev, { tplStatus: 'loading', tplError: '' })
          })
          return fetchJson(API + '/templates' + (sessionId ? '?sessionId=' + encodeURIComponent(sessionId) : ''))
            .then(function (data) {
              if (!request.active || request.templates !== version) return false
              var templates = data && Array.isArray(data.templates) ? data.templates : []
              var defaultId = data && typeof data.defaultId === 'string' ? data.defaultId : null
              setState(function (prev) {
                var wanted = selectedId || prev.tplId
                var selected = templates.find(function (tpl) { return tpl.id === wanted }) ||
                  templates.find(function (tpl) { return tpl.id === defaultId }) || templates[0]
                return Object.assign({}, prev, {
                  templates: templates,
                  templateAllGroups: cleanIds(data && data.allGroups),
                  defaultTplId: defaultId,
                  tplId: selected ? selected.id : null,
                  tplStatus: 'ok',
                  tplError: '',
                })
              })
              return true
            })
            .catch(function (err) {
              if (!request.active || request.templates !== version) return false
              setState(function (prev) {
                return Object.assign({}, prev, { tplStatus: 'err', tplError: '读取模板失败：' + errorText(err) })
              })
              return false
            })
        }, [sessionId])

        React.useEffect(function () {
          var request = requests.current
          request.active = true
          load()
          loadTemplates()
          return function () {
            request.active = false
            request.groups++
            request.templates++
            request.life++
          }
        }, [load, loadTemplates])

        React.useEffect(function () {
          if (typeof document === 'undefined' || !dialogRef.current) return undefined
          var dialog = dialogRef.current
          var previous = document.activeElement
          if (closeRef.current) closeRef.current.focus()
          function onKey(e) {
            if (e.key === 'Escape') {
              e.preventDefault()
              e.stopPropagation()
              if (stateRef.current.tplConfirm) {
                focusRequest.current = 'more'
                setState(function (prev) { return Object.assign({}, prev, { tplConfirm: null }) })
              } else {
                onClose()
              }
            } else if (e.key === 'Tab') {
              var nodes = [].filter.call(dialog.querySelectorAll('button,input,summary,[tabindex]'), function (node) {
                return !node.disabled && node.tabIndex >= 0 && node.getClientRects().length &&
                  (!node.matches('input[type="radio"]') || node.checked)
              })
              var first = nodes[0]
              var last = nodes[nodes.length - 1]
              if (first && (!dialog.contains(document.activeElement) ||
                  (e.shiftKey ? document.activeElement === first : document.activeElement === last))) {
                e.preventDefault()
                e.stopPropagation()
                ;(e.shiftKey ? last : first).focus()
              }
            }
          }
          document.addEventListener('keydown', onKey, true)
          return function () {
            document.removeEventListener('keydown', onKey, true)

            if (previous && previous.isConnected &&
                (dialog.contains(document.activeElement) || document.activeElement === document.body)) previous.focus()
          }
        }, [onClose])

        React.useEffect(function () {
          var target = focusRequest.current
          if (!target || !dialogRef.current) return
          focusRequest.current = null
          var selector = target === 'confirm' ? '[data-tpl-cancel]' : target === 'more' ? '.dshhubgate-tplmore summary' : '.dshhubgate-tplitem input:checked'
          var element = dialogRef.current.querySelector(selector) || toggleRef.current
          if (element) element.focus()
        }, [state.tplConfirm, state.tplBusy, state.tplId])

        function toggleInList(list, value, on) {
          var i = list.indexOf(value)
          if (on) {
            if (i < 0) list.push(value)
          } else if (i >= 0) {
            list.splice(i, 1)
          }
          return list
        }

        function cleanIds(values) {
          return Array.isArray(values) ? Array.from(new Set(values.filter(function (v) {
            return typeof v === 'string' && v !== ''
          }))) : []
        }

        function catalogIds(data, extra) {
          var groups = data && Array.isArray(data.groups) ? data.groups : []
          return cleanIds(groups.map(function (g) { return g.id }).concat(extra || []))
        }

        function draftFromData(data) {
          var groups = []
          var tools = []
          var lazyGroups = []
          var lazyTools = []
          if (data && Array.isArray(data.groups)) {
            data.groups.forEach(function (g) {
              if (g.hidden) groups.push(g.id)
              if (g.lazy) lazyGroups.push(g.id)
              ;(g.tools || []).forEach(function (t) {
                if (t.hidden) tools.push(t.name)
                if (t.lazy) lazyTools.push(t.name)
              })
            })
          }

          return {
            groups: cleanIds(Array.isArray(data?.hiddenGroups) ? data.hiddenGroups : groups),
            tools: cleanIds(Array.isArray(data?.hiddenTools) ? data.hiddenTools : tools),
            lazyGroups: cleanIds(Array.isArray(data?.lazyGroups) ? data.lazyGroups : lazyGroups),
            lazyTools: cleanIds(Array.isArray(data?.lazyTools) ? data.lazyTools : lazyTools),
            allowedGroups: Array.isArray(data?.allowedGroups) ? cleanIds(data.allowedGroups.concat('ungrouped')) : null,
            knownGroupIds: catalogIds(data),
            exact: false,
          }
        }

        function allowOf(data, draft, extra) {
          if (draft.allowedGroups !== null) return draft.allowedGroups.slice()
          var hidden = new Set(draft.groups)
          return cleanIds(catalogIds(data, (extra || []).concat(draft.knownGroupIds))
            .filter(function (groupId) { return !hidden.has(groupId) }).concat('ungrouped'))
        }

        function draftFromTemplate(tpl, data, allGroups) {
          var isWhitelist = tpl.legacy !== true && Array.isArray(tpl.groups)
          var legacyHidden = cleanIds(tpl.hidden).filter(function (groupId) { return groupId !== 'ungrouped' })
          var known = catalogIds(data, allGroups.concat(isWhitelist ? [] : legacyHidden))
          var allowed = isWhitelist ? cleanIds(tpl.groups.concat('ungrouped')) : null
          var tools = cleanIds(tpl.hiddenTools).filter(function (name) { return name !== 'run_code' && name !== 'describe_tool' })
          var allowedSet = allowed === null ? null : new Set(allowed)
          var hiddenSet = new Set(legacyHidden)
          var hiddenToolSet = new Set(tools)
          return {
            groups: isWhitelist ? known.filter(function (groupId) { return !allowedSet.has(groupId) }) : legacyHidden,
            tools: tools,
            lazyGroups: cleanIds(tpl.lazy).filter(function (groupId) {
              return groupId !== 'ungrouped' && (allowedSet ? allowedSet.has(groupId) : !hiddenSet.has(groupId))
            }),
            lazyTools: cleanIds(tpl.lazyTools).filter(function (name) { return name !== 'run_code' && name !== 'describe_tool' && !hiddenToolSet.has(name) }),
            allowedGroups: allowed,
            knownGroupIds: known,
            exact: isWhitelist,
            legacyTemplate: !isWhitelist,
          }
        }

        function groupMode(draft, groupId) {
          if (draft.allowedGroups === null) return modeIn(draft.groups, draft.lazyGroups, groupId)
          if (!draft.allowedGroups.includes(groupId)) return 'disabled'
          return draft.lazyGroups.includes(groupId) ? 'lazy' : 'resident'
        }

        function sameIds(a, b) {
          if (a.length !== b.length) return false
          var seen = new Set(b)
          return a.every(function (id) { return seen.has(id) })
        }

        function isDirty(cur) {
          if (!cur.data || !cur.draft) return false
          var saved = draftFromData(cur.data)
          var a = cur.draft
          if ((a.allowedGroups === null) !== (saved.allowedGroups === null)) return true
          if (a.allowedGroups === null ? !sameIds(a.groups, saved.groups) : !sameIds(a.allowedGroups, saved.allowedGroups)) return true
          return ['tools', 'lazyGroups', 'lazyTools'].some(function (key) { return !sameIds(a[key], saved[key]) })
        }

        function errorText(err) {
          return err && err.message ? err.message : String(err)
        }

        function modeIn(disabledList, lazyList, id) {
          if (disabledList.indexOf(id) >= 0) return 'disabled'
          if (lazyList.indexOf(id) >= 0) return 'lazy'
          return 'resident'
        }





        function setModeIn(disabledList, lazyList, id, mode) {
          toggleInList(disabledList, id, false)
          toggleInList(lazyList, id, false)
          if (mode === 'disabled') disabledList.push(id)
          else if (mode === 'lazy') lazyList.push(id)
        }


        var MODE_LABEL = { resident: '常驻', lazy: '按需', disabled: '关闭' }













        function modeButtons(current, onPick, disabled, lockedTitle, inherited) {
          return h(
            'span',
            { className: 'dshhubgate-modes' + (disabled ? ' dshhubgate-modes-off' : '') },
            ['resident', 'lazy', 'disabled'].map(function (m) {
              return h(
                'button',
                {
                  key: m,
                  'aria-pressed': current === m,
                  className: 'dshhubgate-mode' + (current === m ? ' dshhubgate-mode-on' : ''),
                  type: 'button',
                  disabled: disabled === true,
                  title: disabled === true ? lockedTitle : inherited && m === 'resident' ? '清除单项设置，跟随组状态' : '设为' + MODE_LABEL[m],
                  onClick: function (e) {
                    e.stopPropagation()
                    if (disabled === true) return
                    onPick(m)
                  },
                },
                inherited && m === 'resident' ? '跟随组' : MODE_LABEL[m],
              )
            }),
          )
        }

        var patchDraft = React.useCallback(function (mutator) {
          if (requests.current.saving) return
          setState(function (prev) {
            if (prev.status !== 'ok' || !prev.data) return prev
            var source = prev.draft || draftFromData(prev.data)
            var draft = Object.assign({}, source, {
              groups: source.groups.slice(), tools: source.tools.slice(),
              lazyGroups: source.lazyGroups.slice(), lazyTools: source.lazyTools.slice(),
              allowedGroups: source.allowedGroups === null ? null : source.allowedGroups.slice(),
              knownGroupIds: source.knownGroupIds.slice(),
            })
            var notice = mutator(draft) || ''
            return Object.assign({}, prev, { draft: draft, notice: notice, error: '' })
          })
        }, [])

        var discardDraft = React.useCallback(function () {
          if (requests.current.saving) return
          setState(function (prev) { return Object.assign({}, prev, { draft: null, notice: '' }) })
        }, [])

        function postJson(route, payload) {
          return fetchJson(API + route, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(payload),
          })
        }

        var saveDraft = React.useCallback(function () {
          var cur = stateRef.current
          var request = requests.current

          if (!hasSession || !request.active || request.saving || request.templateWrite || cur.status !== 'ok' || !isDirty(cur)) return
          var target = cur.draft
          var payload = { sessionId: sessionId, hiddenTools: target.tools, lazyGroups: target.lazyGroups, lazyTools: target.lazyTools }
          if (target.exact) {
            payload.allowedGroups = target.allowedGroups
          } else if (target.legacyTemplate) {
            payload.legacy = true
            payload.hiddenGroups = target.groups
          } else {
            payload.knownGroupIds = target.knownGroupIds


            payload.hiddenGroups = target.allowedGroups === null ? target.groups : target.knownGroupIds.filter(function (groupId) {
              return groupMode(target, groupId) === 'disabled'
            })
          }
          var life = request.life
          request.saving = true
          setState(function (prev) { return Object.assign({}, prev, { saving: true, notice: '', error: '' }) })
          return postJson('/save', payload)
            .then(function () {
              if (request.active && request.life === life) return load(true)
            })
            .catch(function (err) {
              if (!request.active || request.life !== life) return
              setState(function (prev) { return Object.assign({}, prev, { error: '保存对话设置失败：' + errorText(err) }) })
            })
            .finally(function () {
              request.saving = false
              if (!request.active || request.life !== life) return
              setState(function (prev) { return Object.assign({}, prev, { saving: false }) })
            })
        }, [sessionId, hasSession, load])

        function templatePayload(cur, name, templateId) {
          var src = cur.draft || draftFromData(cur.data)
          var allowed = allowOf(cur.data, src, cur.templateAllGroups)
          var payload = {
            name: name,
            groups: allowed,
            hiddenTools: src.tools,
            lazy: src.lazyGroups.filter(function (groupId) { return allowed.includes(groupId) }),
            lazyTools: src.lazyTools,
          }
          if (templateId) payload.id = templateId
          return payload
        }

        function writeTemplate(busy, route, payload, success, affectsDefault) {
          var cur = stateRef.current
          var request = requests.current
          if (!request.active || request.templateWrite || request.saving || cur.tplStatus !== 'ok') return
          var life = request.life
          function current() { return request.active && request.life === life }
          request.templateWrite = true
          setState(function (prev) { return Object.assign({}, prev, { tplBusy: busy, tplError: '', tplMessage: '' }) })
          return postJson(route, payload)
            .then(function (result) {
              if (!current()) return
              setState(function (prev) {
                return Object.assign({}, prev, {
                  tplName: busy === 'create' ? '' : prev.tplName,
                  tplConfirm: null,
                  tplMessage: success,
                })
              })


              return Promise.all([
                loadTemplates(result?.template?.id),
                affectsDefault && cur.data?.source !== 'session' ? load() : null,
              ])
            })
            .catch(function (err) {
              if (!current()) return
              setState(function (prev) { return Object.assign({}, prev, { tplError: '模板操作失败：' + errorText(err) }) })
            })
            .finally(function () {
              request.templateWrite = false
              if (!current()) return
              if ((busy === 'create' || busy === 'delete') &&
                  !dialogRef.current?.contains(document.activeElement)) focusRequest.current = 'selected'
              setState(function (prev) { return Object.assign({}, prev, { tplBusy: '' }) })
            })
        }

        function saveAsTemplate(e) {
          if (e) {
            e.preventDefault()
            e.stopPropagation()
          }
          var cur = stateRef.current
          var name = cur.tplName.trim()
          if (!name || !cur.data || cur.status !== 'ok') return
          return writeTemplate('create', '/templates', templatePayload(cur, name), '已新建模板「' + name + '」', false)
        }

        function overwriteTemplate(tpl) {
          var cur = stateRef.current
          if (!tpl || !cur.data || cur.status !== 'ok') return
          return writeTemplate('overwrite', '/templates', templatePayload(cur, tpl.name, tpl.id),
            '已覆盖模板「' + tpl.name + '」', cur.defaultTplId === tpl.id)
        }

        function toggleDefaultTemplate(tpl) {
          if (!tpl) return
          var makeDefault = stateRef.current.defaultTplId !== tpl.id
          return writeTemplate('default', '/templates/default', { id: makeDefault ? tpl.id : null },
            makeDefault ? '已设为新对话默认' : '已取消新对话默认', true)
        }

        function deleteTemplate(tpl) {
          var cur = stateRef.current
          if (!tpl || cur.tplConfirm !== tpl.id) return
          return writeTemplate('delete', '/templates/delete', { id: tpl.id },
            '已删除模板「' + tpl.name + '」', cur.defaultTplId === tpl.id)
        }

        function applyTemplate(tpl) {
          var cur = stateRef.current
          if (!tpl || !cur.data || cur.status !== 'ok' || requests.current.saving || requests.current.templateWrite) return
          var draft = draftFromTemplate(tpl, cur.data, cur.templateAllGroups)
          var changed = isDirty({ data: cur.data, draft: draft })
          setState(function (prev) {
            return Object.assign({}, prev, {
              draft: draft, notice: '', error: '',
              tplMessage: changed ? '已载入「' + tpl.name + '」的草稿' : '此模板与当前设置相同',
            })
          })
        }

        var dirty = isDirty(state)

        var setGroupMode = React.useCallback(
          function (group, mode) {
            if (!group || group.locked) return
            patchDraft(function (d) {
              setModeIn(d.groups, d.lazyGroups, group.id, mode)
              if (d.allowedGroups !== null) toggleInList(d.allowedGroups, group.id, mode !== 'disabled')
              toggleInList(d.knownGroupIds, group.id, true)
              if (group.mountedCount === 0 && group.toolCount > 0) {
                return '「' + group.label + '」暂未在本对话挂载。草稿已更新；工具挂载后才会应用这项设置。'
              }
            })
          },
          [patchDraft],
        )


        var setToolMode = React.useCallback(
          function (tool, mode) {
            if (!tool || tool.locked) return
            patchDraft(function (d) {
              setModeIn(d.tools, d.lazyTools, tool.name, mode)
            })
          },
          [patchDraft],
        )



        function toggleGroupOpen(groupId) {
          setState(function (prev) {
            var groups = Object.assign({}, prev.openGroups)
            groups[groupId] = !groups[groupId]
            return Object.assign({}, prev, { openGroups: groups })
          })
        }

        function toggleToolOpen(toolName) {
          var request = requests.current
          var cur = stateRef.current
          var willOpen = !cur.openTools[toolName]
          var needFetch = willOpen && cur.defs[toolName] === undefined && cur.defState[toolName] !== 'loading'
          setState(function (prev) {
            var open = Object.assign({}, prev.openTools, { [toolName]: willOpen })
            var status = needFetch ? Object.assign({}, prev.defState, { [toolName]: 'loading' }) : prev.defState
            return Object.assign({}, prev, { openTools: open, defState: status })
          })
          if (!needFetch) return

          var life = request.life
          return fetchJson(API + '/tool?name=' + encodeURIComponent(toolName) +
            (sessionId ? '&sessionId=' + encodeURIComponent(sessionId) : ''))
            .then(function (data) {
              if (!request.active || request.life !== life) return
              setState(function (prev) {
                var defState = Object.assign({}, prev.defState)
                delete defState[toolName]
                return Object.assign({}, prev, {
                  defs: Object.assign({}, prev.defs, { [toolName]: data }), defState: defState,
                })
              })
            })
            .catch(function (err) {
              if (!request.active || request.life !== life) return
              setState(function (prev) {
                return Object.assign({}, prev, { defState: Object.assign({}, prev.defState, { [toolName]: errorText(err) }) })
              })
            })
        }
        var data = state.data








        var viewGroups = (function () {
          var raw = data && Array.isArray(data.groups) ? data.groups : []
          if (!state.draft) return raw
          var dt = state.draft.tools
          var dlt = state.draft.lazyTools
          return raw.map(function (g) {

            var gMode = g.locked ? 'resident' : groupMode(state.draft, g.id)
            var tools = Array.isArray(g.tools)
              ? g.tools.map(function (t) {
                  return Object.assign({}, t, {
                    hidden: modeIn(dt, dlt, t.name) === 'disabled',
                    lazy: modeIn(dt, dlt, t.name) === 'lazy',
                  })
                })
              : g.tools
            var hiddenToolCount = Array.isArray(tools)
              ? tools.filter(function (t) { return t.hidden }).length
              : 0
            var lazyToolCount = Array.isArray(tools)
              ? tools.filter(function (t) { return t.lazy }).length
              : 0
            return Object.assign({}, g, {
              hidden: gMode === 'disabled',
              lazy: gMode === 'lazy',
              mode: gMode,
              tools: tools,
              hiddenToolCount: hiddenToolCount,
              lazyToolCount: lazyToolCount,
            })
          })
        })()

        var groups = viewGroups
        var totalTools = data && typeof data.totalTools === 'number' ? data.totalTools : 0
        var hiddenGroupCount = groups.filter(function (g) { return g.hidden }).length
        var lazyGroupCount = groups.filter(function (g) { return g.lazy }).length
        var hiddenToolCount = groups.reduce(function (sum, g) {
          return sum + (typeof g.hiddenToolCount === 'number' ? g.hiddenToolCount : 0)
        }, 0)
        var lazyToolCount = groups.reduce(function (sum, g) {
          return sum + (typeof g.lazyToolCount === 'number' ? g.lazyToolCount : 0)
        }, 0)

        var summary = totalTools + ' 个工具'
        if (lazyGroupCount > 0) summary += ' · ' + lazyGroupCount + ' 组按需'
        if (hiddenGroupCount > 0) summary += ' · ' + hiddenGroupCount + ' 组关闭'
        if (lazyToolCount > 0) summary += ' · ' + lazyToolCount + ' 个按需'
        if (hiddenToolCount > 0) summary += ' · ' + hiddenToolCount + ' 个关闭'
        if (hiddenGroupCount === 0 && hiddenToolCount === 0 && lazyGroupCount === 0 && lazyToolCount === 0) {
          summary += ' · 全部常驻'
        }


        var body = []
        var lastKind = ''






        var filterText = (state.filter || '').trim().toLowerCase()






        function gModeBytes(g) {
          var m = g.mode || (g.hidden ? 'disabled' : g.lazy ? 'lazy' : 'resident')
          if (m !== 'resident') return 0
          return g.bytes || 0
        }


        function groupNameMatches(g) {
          return filterText === '' || String(g.label).toLowerCase().includes(filterText) || String(g.id).toLowerCase().includes(filterText)
        }
        function groupMatches(g) {
          if (groupNameMatches(g)) return true
          return (g.tools || []).some(function (t) {
            return (
              String(t.name).toLowerCase().includes(filterText) ||
              String(t.description || '').toLowerCase().includes(filterText)
            )
          })
        }

        function toolMatches(t) {
          if (filterText === '') return true
          return (
            String(t.name).toLowerCase().includes(filterText) ||
            String(t.description || '').toLowerCase().includes(filterText)
          )
        }

        groups.forEach(function (g) {
          if (!groupMatches(g)) return
          if (g.kind !== lastKind) {
            lastKind = g.kind
            var kicker = g.kind === 'mcp' ? 'MCP 服务器' : g.kind === 'plugin' ? '插件工具组' : '未归类'
            if (g.label !== kicker) body.push(h('div', { key: 'k-' + g.id, className: 'dshhubgate-kicker' }, kicker))
          }


          var expanded = state.openGroups[g.id] === true || (filterText !== '' && (g.tools || []).some(toolMatches))
          var tools = Array.isArray(g.tools) ? g.tools : []



          var groupUnmounted =
            typeof g.mountedCount === 'number' && g.mountedCount === 0 && g.toolCount > 0


          body.push(
            h(
              'div',
              {
                key: 'g-' + g.id,
                className: 'dshhubgate-row' + (groupUnmounted ? ' dshhubgate-group-unmounted' : ''),
              },
              tools.length > 0
                ? h(
                    'button',
                    {
                      className: 'dshhubgate-caret',
                      type: 'button', 'aria-expanded': expanded, 'aria-label': (expanded ? '收起' : '展开') + g.label,
                      title: expanded ? '收起' : '展开该组的工具',
                      onClick: function () { toggleGroupOpen(g.id) },
                    },
                    expanded ? '▾' : '▸',
                  )
                : h('span', { className: 'dshhubgate-caret-spacer' }),
              h('span', {
                className: 'dshhubgate-label-grow dshhubgate-label-group',
                title: g.kind === 'plugin' ? g.id + ' · 与 MCP 一样可整组设置，不停用插件本身' : g.label,
              }, g.label, h('span', { className: 'dshhubgate-kind' }, g.kind === 'mcp' ? 'MCP 服务器' : g.kind === 'plugin' ? '插件' : '内置或来源未知 · 不可整组改')),

              typeof g.mountedCount === 'number' && g.mountedCount < g.toolCount
                ? h(
                    'span',
                    {
                      className: 'dshhubgate-badge' + (groupUnmounted ? ' dshhubgate-badge-off' : ''),
                      title: groupUnmounted
                        ? '这组工具在当前 preset 里没有任何一个被挂载 —— 改状态不会改变模型能看到的工具'
                        : '本对话只挂载了这些；其余属于全局注册表但当前 preset 未启用',
                    },
                    groupUnmounted ? '本对话未启用' : '本对话 ' + g.mountedCount + '/' + g.toolCount,
                  )
                : null,
              typeof g.hiddenToolCount === 'number' && g.hiddenToolCount > 0
                ? h('span', { className: 'dshhubgate-badge' }, '单关 ' + g.hiddenToolCount)
                : null,
              h(
                'span',
                { className: 'dshhubgate-meta' },
                g.toolCount + ' 个 · ' + fmtBytes(gModeBytes(g)) + ' · ' + fmtTokens(gModeBytes(g)) + ' · ' + fmtAgo(g.lastUsedAt),
              ),
              modeButtons(
                g.mode || (g.hidden ? 'disabled' : g.lazy ? 'lazy' : 'resident'),
                function (m) { setGroupMode(g, m) },
                g.locked === true || state.saving || state.status !== 'ok',
                g.locked ? '系统预设组不可整组改（防新工具静默消失）' : '',
              ),
            ),
          )

          if (!expanded) return


          if (tools.length === 0) {
            body.push(h('div', { key: 'empty-' + g.id, className: 'dshhubgate-note' }, '（该组暂无工具明细）'))
            return
          }

          tools.forEach(function (t) {
            if (!groupNameMatches(g) && !toolMatches(t)) return
            var tOpen = state.openTools[t.name] === true

            var notMounted = t.mounted === false
            var rowClass = 'dshhubgate-row dshhubgate-tool'
              + (t.hidden ? ' dshhubgate-tool-hidden' : '')
              + (notMounted ? ' dshhubgate-tool-unmounted' : '')

            body.push(
              h(
                'div',
                { key: 't-' + t.name, className: rowClass },
                h(
                  'button',
                  {
                    className: 'dshhubgate-caret',
                    type: 'button', 'aria-expanded': tOpen, 'aria-label': (tOpen ? '收起' : '展开') + t.name,
                    title: tOpen ? '收起定义' : '查看工具定义',
                    onClick: function () { toggleToolOpen(t.name) },
                  },
                  tOpen ? '▾' : '▸',
                ),

                modeButtons(
                  t.hidden ? 'disabled' : t.lazy ? 'lazy' : 'resident',
                  function (m) { setToolMode(t, m) },
                  t.locked === true || state.saving || state.status !== 'ok' || notMounted,
                  notMounted
                    ? '本对话没有挂载这个工具（当前 preset 未启用）'
              : t.locked
                      ? t.name === 'describe_tool' ? '按需工具的加载入口，始终常驻' : 'run_code 不可隐藏/按需（PTC 唯一调用通道）'
                      : '',
                  g.hidden || g.lazy,
                ),
                h('span', { className: 'dshhubgate-label', title: t.name }, t.name),
                !notMounted && (g.hidden || (g.lazy && !t.hidden && !t.lazy))
                  ? h('span', { className: 'dshhubgate-badge', title: '组限制优先；单项设置会保留，重新开启组后仍生效' }, g.hidden ? '组已关闭' : '跟随组按需')
                  : null,

                t.description
                  ? h('span', { className: 'dshhubgate-desc', title: t.description }, t.description)
                  : null,
                notMounted ? h('span', { className: 'dshhubgate-badge' }, '未启用') : null,
                t.loaded && !g.hidden && !t.hidden && (t.lazy || g.lazy) ? h('span', { className: 'dshhubgate-badge dshhubgate-badge-on' }, '已加载') : null,
                h(
                  'span',
                  { className: 'dshhubgate-meta' },
                  fmtBytes(t.bytes) + ' · ' + fmtTokens(t.bytes) + ' · ' + fmtAgo(t.lastUsedAt),
                ),
              ),
            )


            if (!tOpen) return

            var def = state.defs[t.name]
            var ds = state.defState[t.name]

            if (ds === 'loading') {
              body.push(h('div', { key: 'def-' + t.name, className: 'dshhubgate-note' }, '加载定义中…'))
            } else if (typeof ds === 'string') {
              body.push(h('div', { key: 'def-' + t.name, className: 'dshhubgate-err' }, '取不到定义：' + ds))
            } else if (def !== undefined) {

              var desc = def.schema && def.schema.description
              if (typeof desc === 'string' && desc !== '') {
                body.push(h('div', { key: 'desc-' + t.name, className: 'dshhubgate-defdesc' }, desc))
              }
              body.push(
                h('div', { key: 'def-' + t.name, className: 'dshhubgate-def' }, prettyJson(def.schema)),
              )
            }
          })
        })









        var residentBytes = 0
        var lazyBytes = 0
        groups.forEach(function (g) {
          var gMode = g.mode || (g.hidden ? 'disabled' : g.lazy ? 'lazy' : 'resident')
          ;(g.tools || []).forEach(function (t) {
            var tMode = gMode === 'disabled' ? 'disabled' : t.hidden ? 'disabled' : t.lazy ? 'lazy' : gMode === 'lazy' ? 'lazy' : 'resident'
            if (tMode === 'resident') residentBytes += t.bytes || 0
            else if (tMode === 'lazy') lazyBytes += t.bytes || 0
          })
        })

        var head = h(
          'div',
          { className: 'dshhubgate-head' },
          h('span', { className: 'dshhubgate-title' }, '工具可见性门控'),
          h('span', { className: 'dshhubgate-head-summary' }, state.status === 'loading' && !data ? '加载中…' : summary),
          h(
            'button',
            {
              className: 'dshhubgate-btn',
              type: 'button',
              onClick: function () {
                setState(function (prev) { return Object.assign({}, prev, { tplConfirm: null, tplMessage: '' }) })
                load()
                loadTemplates()
              },
              disabled: state.status === 'loading' || state.saving || !!state.tplBusy,
            },
            '刷新',
          ),
          h('button', { className: 'dshhubgate-close', type: 'button', ref: closeRef, onClick: onClose, title:'关闭（Esc）', 'aria-label':'关闭' }, h('span', {className:'sh-sr'},'关闭')),
        )








        var searchBar = h(
          'div',
          { className: 'dshhubgate-searchbar' },
          h('input', {
            className: 'dshhubgate-search',
            'aria-label': '搜索插件、MCP、工具名或说明',
            type: 'search',
            placeholder: '搜索插件、MCP、工具名或说明…',
            value: state.filter || '',
            onChange: function (e) {
              var v = e && e.target ? e.target.value : ''
              setState(function (prev) {
                return Object.assign({}, prev, { filter: v })
              })
            },
          }),
          h(
            'div',
            { className: 'dshhubgate-reading' },
            h('div', { className: 'dshhubgate-reading-line' }, '常驻表 ≈ ' + fmtBytes(residentBytes) + ' (' + fmtTokens(residentBytes) + ')'),
            h('div', { className: 'dshhubgate-reading-line dshhubgate-reading-lazy' }, '按需可省 ≈ ' + fmtBytes(lazyBytes) + ' (' + fmtTokens(lazyBytes) + ')'),
          ),
        )

        var errLine = state.error ? h('div', { className: 'dshhubgate-err dshhubgate-scope', role: 'alert' }, state.error) : null

        var selectedTpl = state.templates.find(function (tpl) { return tpl.id === state.tplId })
        var templateBusy = !!state.tplBusy
        var templatesReady = state.tplStatus === 'ok' && !templateBusy && !state.saving
        var canSnapshot = templatesReady && state.status === 'ok' && !!data
        var defaultTpl = state.templates.find(function (tpl) { return tpl.id === state.defaultTplId })

        var tplRow = h('div', { className: 'dshhubgate-tplbar' },
          h('button', {
            type: 'button', className: 'dshhubgate-tpltoggle', ref: toggleRef, id: id + '-tpl-toggle',
            'aria-expanded': state.tplOpen, 'aria-controls': id + '-templates',
            onClick: function () {
              if (!state.tplOpen && bodyRef.current) bodyRef.current.scrollTop = 0
              setState(function (prev) { return Object.assign({}, prev, { tplOpen: !prev.tplOpen, tplConfirm: null }) })
            },
          }, h('span', { 'aria-hidden': true }, state.tplOpen ? '▾' : '▸'),
          '模板' + (state.tplStatus === 'ok' || state.templates.length > 0 ? '（' + state.templates.length + '）' : '')),
          defaultTpl ? h('span', { className: 'dshhubgate-tplmeta' }, '新对话默认：' + defaultTpl.name) : null,
        )

        var tplList = h('section', {
          id: id + '-templates', className: 'dshhubgate-tplworkspace',
          'aria-labelledby': id + '-tpl-toggle', hidden: !state.tplOpen,
        }, state.tplOpen ? h(React.Fragment, null,
          state.tplStatus === 'loading' ? h('p', { className: 'dshhubgate-tplmeta', role: 'status' }, '正在读取模板…') : null,
          state.tplError ? h('div', { className: 'dshhubgate-tplactions' },
            h('p', { className: 'dshhubgate-tplmeta', role: 'alert' }, state.tplError),
            state.tplStatus === 'err' ? h('button', { type: 'button', className: 'dshhubgate-btn', onClick: function () { loadTemplates() } }, '重试') : null,
          ) : null,
          state.tplStatus === 'ok' && !selectedTpl ? h('p', { className: 'dshhubgate-tplmeta' }, '还没有模板。可将当前工具设置存成第一套。') : null,
          selectedTpl ? h('div', { className: 'dshhubgate-tplgrid' },
            h('fieldset', { className: 'dshhubgate-tpllist', 'aria-label': '选择模板' }, state.templates.map(function (tpl) {
              var isDefault = tpl.id === state.defaultTplId
              return h('label', { key: tpl.id, className: 'dshhubgate-tplitem' },
                h('input', {
                  type: 'radio', name: id + '-template', checked: tpl.id === state.tplId,
                  onChange: function () {
                    setState(function (prev) {
                      return Object.assign({}, prev, { tplId: tpl.id, tplConfirm: null, tplMessage: '' })
                    })
                  },
                }),
                h('span', { className: 'dshhubgate-tplname' }, tpl.name),
                isDefault ? h('span', { className: 'dshhubgate-tpltag' }, '默认') : null,
              )
            })),
            h('div', { className: 'dshhubgate-tpldetail', key: selectedTpl.id },
              h('h3', { className: 'dshhubgate-tpltitle' }, selectedTpl.name),
              h('p', { className: 'dshhubgate-tplmeta' }, templateSummary(selectedTpl)),
              h('div', { className: 'dshhubgate-tplactions' },
                h('button', {
                  type: 'button', className: 'dshhubgate-btn', disabled: !canSnapshot,
                  onClick: function () { applyTemplate(selectedTpl) },
                  'aria-describedby': id + '-apply-tip',
                }, '载入草稿'),
                h('button', {
                  type: 'button', className: 'dshhubgate-btn', disabled: !templatesReady,
                  onClick: function () { toggleDefaultTemplate(selectedTpl) },
                }, state.tplBusy === 'default' ? '更新中…' : selectedTpl.id === state.defaultTplId ? '取消默认' : '设为默认'),
              ),
              h('p', { className: 'dshhubgate-tplmeta', id: id + '-apply-tip' }, hasSession
                ? '载入会替换草稿，点底部「保存」后对本对话生效。'
                : '载入会替换预览草稿。设为默认后，新对话将使用该模板。'),
              h('details', { className: 'dshhubgate-tplmore' },
                h('summary', null, '管理此模板'),
                h('div', { className: 'dshhubgate-tplactions' },
                  h('button', {
                    type: 'button', className: 'dshhubgate-btn', disabled: !canSnapshot,
                    onClick: function () { overwriteTemplate(selectedTpl) },
                    title: '用当前工具设置和草稿覆盖此模板，保留名称',
                  }, state.tplBusy === 'overwrite' ? '覆盖中…' : '覆盖模板'),
                  state.tplConfirm !== selectedTpl.id ? h('button', {
                    type: 'button', className: 'dshhubgate-btn dshhubgate-tpldanger', disabled: !templatesReady,
                    onClick: function () {
                      focusRequest.current = 'confirm'
                      setState(function (prev) { return Object.assign({}, prev, { tplConfirm: selectedTpl.id, tplMessage: '' }) })
                    },
                  }, '删除模板…') : null,
                ),
                state.tplConfirm === selectedTpl.id ? h('div', null,
                  h('p', { className: 'dshhubgate-tplmeta', role: 'status' }, '删除共享模板「' + selectedTpl.name + '」？已保存的对话设置会保留。'),
                  h('div', { className: 'dshhubgate-tplactions' },
                    h('button', {
                      type: 'button', className: 'dshhubgate-btn', 'data-tpl-cancel': true, disabled: templateBusy,
                      onClick: function () {
                        focusRequest.current = 'more'
                        setState(function (prev) { return Object.assign({}, prev, { tplConfirm: null }) })
                      },
                    }, '取消'),
                    h('button', {
                      type: 'button', className: 'dshhubgate-btn dshhubgate-tpldanger', disabled: !templatesReady,
                      onClick: function () { deleteTemplate(selectedTpl) },
                    }, state.tplBusy === 'delete' ? '删除中…' : '确认删除'),
                  ),
                ) : null,
              ),
            ),
          ) : null,
          h('form', { className: 'dshhubgate-tplnew', onSubmit: saveAsTemplate },
            h('label', { htmlFor: id + '-tpl-name' }, '新模板名称'),
            h('input', {
              id: id + '-tpl-name', className: 'dshhubgate-input', type: 'text', value: state.tplName, maxLength: 60,
              required: true, disabled: !canSnapshot,
              placeholder: '例如：写作工具',
              onChange: function (e) {
                var value = e.target.value
                setState(function (prev) { return Object.assign({}, prev, { tplName: value }) })
              },
            }),
            h('button', {
              type: 'submit', className: 'dshhubgate-btn', disabled: !canSnapshot || state.tplName.trim() === '',
              title: '用当前工具设置和草稿新建一个共享模板',
            }, state.tplBusy === 'create' ? '新建中…' : '新建模板'),
          ),
          h('p', { className: 'dshhubgate-tplmeta', role: 'status' }, state.tplMessage || '模板库在对话之间共享。新建和覆盖会记录当前草稿。'),
        ) : null)

        function templateSummary(tpl) {
          var allow = tpl.legacy !== true && Array.isArray(tpl.groups)
          var chosen = allow ? cleanIds(tpl.groups).filter(function (id) { return id !== 'ungrouped' }) : []
          var shown = new Set(catalogIds(data))
          var unlisted = data ? chosen.filter(function (id) { return !shown.has(id) }).length : 0
          var hiddenCount = cleanIds(tpl.hiddenTools).length
          var lazyCount = cleanIds(tpl.lazy).length + cleanIds(tpl.lazyTools).length
          return (allow ? (chosen.length ? chosen.length + ' 个自选组开启' : '仅开启系统组') : '兼容旧版模板') +
            (unlisted ? '（' + unlisted + ' 个未列出）' : '') +
            (hiddenCount > 0 ? '，' + hiddenCount + ' 个工具单独关闭' : '') +
            (lazyCount > 0 ? '，' + lazyCount + ' 个按需' : '')
        }

        var footBar = h('div', { className: 'dshhubgate-savebar' },
          h('span', { className: dirty ? 'dshhubgate-savedot' : 'dshhubgate-saveidle', role: 'status' }, state.saving
            ? '正在保存到当前对话…'
            : dirty
              ? (hasSession ? '有改动待保存' : '预览草稿未保存；请先发一条消息')
              : (hasSession ? '对话设置在下一轮生效，模板单独保存。' : '可设置默认模板供新对话使用。')),
          h('button', { className: 'dshhubgate-btn', type: 'button', disabled: !dirty || state.saving, onClick: discardDraft }, '放弃'),
          h('button', {
            className: 'dshhubgate-btn dshhubgate-btn-primary', type: 'button',
            disabled: !hasSession || !dirty || state.saving || templateBusy || state.status !== 'ok',
            onClick: saveDraft,
          }, state.saving ? '保存中…' : '保存'),
        )

        var overlay = h(
          'div',
          {
            className: 'dshhubgate-overlay',
            role: 'dialog',
            'aria-modal': 'true',
            'aria-label': '工具可见性门控',

            onClick: function (e) {
              if (e.target === e.currentTarget) onClose()
            },
            onKeyDown: function (e) { e.stopPropagation() },
          },
          h(
            'div',
            { className: 'dshhubgate-dialog', ref: dialogRef },
            head,
            h('div', { className: 'dshhubgate-scope' }, hasSession
              ? (data?.source === 'default-template' && data.sourceTemplate
                  ? '当前对话：继承默认模板「' + data.sourceTemplate + '」；保存只影响本对话。'
                  : '当前对话：保存只影响本对话。')
              : '新对话预览：建立对话前仅预览，不会修改全局设置。'),
            errLine,

            state.notice
              ? h(
                  'div',
                  { className: 'dshhubgate-notice', style: { margin: '0 16px 8px' } },
                  state.notice,
                  h(
                    'button',
                    {
                      className: 'dshhubgate-btn',
                      type: 'button',
                      style: { marginLeft: '8px' },
                      onClick: function () {
                        setState(function (prev) {
                          return Object.assign({}, prev, { notice: '' })
                        })
                      },
                    },
                    '知道了',
                  ),
                )
              : null,
            searchBar,
            tplRow,
            h(
              'div',
              { className: 'dshhubgate-body', ref: bodyRef },
              tplList,
              !data && (state.status === 'idle' || state.status === 'loading')
                ? h('div', { className: 'dshhubgate-note', role: 'status' }, '正在读取工具设置…')
                : state.status === 'err' && !data
                  ? h('div', { className: 'dshhubgate-note' }, '点击顶部「刷新」重新读取工具设置。')
                  : groups.length === 0
                    ? h('div', { className: 'dshhubgate-note' }, '暂无工具分组。发一条消息后可刷新查看。')
                    : filterText !== '' && body.length === 0
                      ? h('div', { className: 'dshhubgate-note' }, '没有匹配「' + state.filter + '」的工具。')
                      : body,
            ),
            footBar,
          ),
        )


        if (createPortal !== null && typeof document !== 'undefined' && document.body) {
          return createPortal(overlay, document.body)
        }
        return overlay
      }













      function ToolGateTrigger(props) {
        var sessionId = props && props.sessionId ? String(props.sessionId).trim() : ''
        var s = React.useState({ open: false, summarySessionId: null, hiddenGroupCount: 0, hiddenToolCount: 0, status: 'idle' })
        var state = s[0]
        var setState = s[1]


        React.useEffect(function () {
          if (state.open) return
          var url = API + '/groups' + (sessionId ? '?sessionId=' + encodeURIComponent(sessionId) : '?preview=1')
          var cancelled = false
          fetchJson(url)
            .then(function (data) {
              if (cancelled) return
              if (!data || (Object.prototype.hasOwnProperty.call(data, 'sessionId') && (data.sessionId || '') !== sessionId)) return
              var groups = Array.isArray(data.groups) ? data.groups : []
              var hg = groups.filter(function (g) { return g.hidden }).length
              var ht = groups.reduce(function (sum, g) {
                return sum + (typeof g.hiddenToolCount === 'number' ? g.hiddenToolCount : 0)
              }, 0)
              setState(function (prev) {
                return Object.assign({}, prev, { summarySessionId: sessionId, hiddenGroupCount: hg, hiddenToolCount: ht, status: 'ok' })
              })
            })
            .catch(function () {
              if (cancelled) return
              setState(function (prev) {
                return Object.assign({}, prev, { summarySessionId: sessionId, status: 'err', hiddenGroupCount: 0, hiddenToolCount: 0 })
              })
            })
          return function () {
            cancelled = true
          }
        }, [sessionId, state.open])

        var openDialog = React.useCallback(function () {
          setState(function (prev) {
            return Object.assign({}, prev, { open: true })
          })
        }, [])

        var closeDialog = React.useCallback(function () {
          setState(function (prev) {
            return Object.assign({}, prev, { open: false })
          })
        }, [])


        var badge = ''
        var matchingSummary = state.summarySessionId === sessionId
        if (matchingSummary && state.hiddenGroupCount > 0) badge = '已关 ' + state.hiddenGroupCount + ' 组'
        else if (matchingSummary && state.hiddenToolCount > 0) badge = '已关 ' + state.hiddenToolCount + ' 个'

        return h(
          'span',
          { className: 'dshhubgate-trigger-wrap' },
          h(
            'button',
            {
              className:
                'dshhubgate-trigger' +
                (matchingSummary && state.status === 'err' ? ' dshhubgate-trigger-err' : '') +
                (badge ? ' dshhubgate-trigger-on' : ''),
              type: 'button',
              role: props?.hubAnchor ? 'menuitem' : undefined,
              'aria-haspopup': 'dialog',
              'aria-expanded': state.open,
              onClick: openDialog,
              title: !sessionId ? '工具门控：新对话预览' : badge
                ? '工具门控：' + badge + '（点击调整本对话工具）'
                : '工具门控：查看本对话工具设置',
            },
            h('svg', {width:14,height:14,viewBox:'0 0 16 16',fill:'none',stroke:'currentColor',strokeWidth:1.4,strokeLinecap:'round','aria-hidden':true},
              h('path',{d:'M2 5h2m4 0h6M2 11h6m4 0h2'}), h('circle',{cx:6,cy:5,r:2}), h('circle',{cx:10,cy:11,r:2})),
            h('span', { className: 'dshhubgate-trigger-label' }, '工具门控'),
            badge ? h('span', { className: 'dshhubgate-trigger-badge' }, badge) : null,
          ),
          state.open ? h(ToolGateDialog, { key: sessionId, sessionId: sessionId, onClose: closeDialog }) : null,
        )
      }

      return {
        inject: ['slots'],

        apply: function apply(ctx) {
          var style = ensureStyles()
          var unmount
          var disposed = false

          var failures = []

          function mount(slotName, register) {
            try {
              unmount = ctx.slots.inject(slotName, register)
            } catch (err) {
              failures.push(slotName + '：' + (err && err.message ? err.message : err))
              try {
                ctx.logger?.warn?.('[dsh-session-hub-gate] 槽位注册失败：' + slotName)
              } catch (_) {

              }
            }
          }















          mount('conversation.input.right', function () {
            return (registerEntry || ((o, c) => ctx.slots.register(o, c)))(
              {
                name: 'conversation.input.right',
                id: 'dsh-session-hub-gate-bar',

                order: 120,
                label: '工具门控',
              },
              ToolGateTrigger,
            )
          })

          try {
            ctx.logger?.info?.(
              '[dsh-session-hub-gate] 客户端半边已加载' +
                (failures.length ? '，' + failures.length + ' 个槽位注册失败' : ''),
            )
          } catch (_) {

          }

          return function dispose() {
            if (disposed) return
            disposed = true
            try {
              if (typeof unmount === 'function') return unmount()
            } finally {
              style?.remove?.()
            }
          }
        },
      }
    },
  })
})()

})({load:entry=>{factories.gate=entry.factory}});
;((localLoader)=>{






























;(function () {
  'use strict'

  if (typeof window === 'undefined' || !localLoader) return


  if (localLoader.modules && localLoader.modules['dsh-session-hub-prompts']) return

  localLoader.load({
    id: 'dsh-session-hub-prompts',


    factory: function (require, moduleCss, registerEntry) {
      var React = require('react')
      var h = React.createElement

      var createPortal = null
      try {
        var ReactDOM = require('react-dom')
        createPortal = ReactDOM.createPortal || (ReactDOM.default && ReactDOM.default.createPortal) || null
      } catch (_error) {
        createPortal = null
      }

      var NS = 'dsh-session-hub-prompts'
      var API = '/dsh-session-hub-prompts'
      var CSS_ID = 'dsh-session-hub-prompts-style'




      var ZH = {
        button: '提示词',
        buttonTitle: '提示词面板：点开存好的提示词，点一条就插到光标处',
        panelTitle: '提示词',
        itemsCount: '{n} 条',
        searchPlaceholder: '搜索提示词…',
        loading: '读取中…',
        empty: '还没有存过提示词。在下面写一段，Ctrl+Enter 保存。',
        emptyFiltered: '没有匹配的提示词。',
        addPlaceholder: '输入新的提示词…',
        save: '保存',
        saving: '保存中…',
        saveHint: 'Ctrl+Enter 保存',
        cancel: '取消',
        edit: '编辑',
        delete: '删除',
        confirmDelete: '确认删除',
        dragHint: '拖动可排序',
        close: '关闭',
        insertFailed: '插入失败：输入框正忙或内容已变，请重试。',
        insertUnavailable: '这个输入框不支持插入（拿不到输入动作）。',
        busy: '正在发送，等这一轮结束再插入。',
        errorPrefix: '出错：',
      }

      var EN = {
        button: 'Prompts',
        buttonTitle: 'Prompt palette: open your saved prompts and click one to insert it at the caret',
        panelTitle: 'Prompts',
        itemsCount: '{n}',
        searchPlaceholder: 'Search prompts…',
        loading: 'Loading…',
        empty: 'No prompts yet. Write one below and press Ctrl+Enter to save.',
        emptyFiltered: 'No matching prompts.',
        addPlaceholder: 'Write a prompt to save, Ctrl+Enter to save…',
        save: 'Save',
        saving: 'Saving…',
        saveHint: 'Ctrl+Enter to save',
        cancel: 'Cancel',
        edit: 'Edit',
        delete: 'Delete',
        confirmDelete: 'Confirm',
        dragHint: 'Drag to reorder',
        close: 'Close',
        insertFailed: 'Insert failed: the composer is busy or the draft changed. Try again.',
        insertUnavailable: 'This composer exposes no input actions, so insertion is unavailable.',
        busy: 'A message is being sent. Insert once this turn finishes.',
        errorPrefix: 'Error: ',
      }








      function ensureStyles() {
        if (typeof document === 'undefined') return
        if (document.getElementById(CSS_ID)) return
        var style = document.createElement('style')
        style.id = CSS_ID
        style.setAttribute('data-plugin', 'dsh-session-hub-prompts')
        style.textContent = moduleCss
        document.head.appendChild(style)
        return function () { style.remove() }
      }




      function requestJson(route, init) {
        return fetch(API + route, init).then(function (response) {
          return response.text().then(function (raw) {
            var data = null
            try {
              data = raw ? JSON.parse(raw) : null
            } catch (_error) {
              data = null
            }
            if (!response.ok || !data || data.ok === false) {
              return {
                ok: false,
                status: response.status,
                data: data,
                error: (data && data.error) || 'HTTP ' + response.status,
              }
            }
            return { ok: true, status: response.status, data: data }
          })
        }).catch(function (error) {
          return { ok: false, status: 0, error: String(error && error.message ? error.message : error) }
        })
      }

      function postJson(route, body) {
        return requestJson(route, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        })
      }




      function PromptSlot(props) {

        return h(PromptTrigger, Object.assign({}, props, { key: props?.sessionId || '' }))
      }

      function PromptTrigger(props) {
        var t = props && typeof props.t === 'function' ? props.t : function (key) { return ZH[key] || key }
        var inputActions = props && props.inputActions
        var useInput = props && props.useInput


        var phase = 'plain'
        if (typeof useInput === 'function') {
          phase = useInput(function (inputState) {
            return inputState && typeof inputState.phase === 'string' ? inputState.phase : 'plain'
          })
        }
        var busy = phase === 'adjudicating' || phase === 'submitting' || phase === 'sending'

        var stateHook = React.useState(function () {
          return {
            open: false,
            loading: false,
            items: [],
            listError: '',
            query: '',
            draft: '',
            saving: false,
            editingN: 0,
            editText: '',
            armedN: 0,
            dragN: 0,
            overN: 0,
            notice: '',
          }
        })
        var state = stateHook[0]
        var setState = stateHook[1]

        var posHook = React.useState(null)
        var pos = posHook[0]
        var setPos = posHook[1]

        var btnRef = React.useRef(null)
        var panelRef = React.useRef(null)
        var restoreRef = React.useRef(null)
        var armTimer = React.useRef(null)
        var requests = React.useRef({ list: 0, writing: false, active: true })
        React.useEffect(function () {
          var current = requests.current
          current.active = true
          return function () {
            current.active = false
            current.list++
            if (armTimer.current !== null) window.clearTimeout(armTimer.current)
          }
        }, [])

        var patch = React.useCallback(function (next) {
          setState(function (prev) { return Object.assign({}, prev, next) })
        }, [])

        function errorText(result) {
          return t('errorPrefix') + String(result.error || '')
        }


        var measure = React.useCallback(function () {
          var element = props?.hubAnchor?.current || btnRef.current
          if (!element || typeof window === 'undefined') return null
          var rect = element.getBoundingClientRect()
          var vw = window.innerWidth
          var vh = window.innerHeight
          var gap = 10
          var width = Math.min(420, vw - 24)
          var right = vw - rect.right - 8
          right = Math.max(12, Math.min(right, Math.max(12, vw - width - 12)))
          var spaceUp = rect.top - gap - 12
          var spaceDown = vh - rect.bottom - gap - 12
          if (Math.max(spaceUp,spaceDown) < 250) return {mode:'down', width:width, right:right, top:12, maxHeight:vh-24}
          var upward = spaceUp >= 320 || spaceUp >= spaceDown
          if (upward) {
            return {
              mode: 'up',
              width: width,
              right: right,
              bottom: Math.max(12, vh - rect.top + gap),
              maxHeight: Math.max(200, Math.min(520, spaceUp)),
            }
          }
          return {
            mode: 'down',
            width: width,
            right: right,
            top: Math.max(12, rect.bottom + gap),
            maxHeight: Math.max(200, Math.min(520, spaceDown)),
          }
        }, [props?.hubAnchor])

        var close = React.useCallback(function () {
          setState(function (prev) {
            return prev.open
              ? Object.assign({}, prev, { open: false, dragN: 0, overN: 0, armedN: 0, editingN: 0 })
              : prev
          })
          var restore = restoreRef.current
          restoreRef.current = null
          if (restore && restore.isConnected && typeof restore.focus === 'function') {
            try {
              restore.focus({ preventScroll: true })
            } catch (_error) {
              try { restore.focus() } catch (_ignored) {  }
            }
          }
        }, [])

        var loadList = React.useCallback(function () {
          var version = ++requests.current.list
          patch({ loading: true, listError: '' })
          return requestJson('/list', { method: 'GET' }).then(function (result) {
            if (version !== requests.current.list) return
            if (!result.ok) {
              patch({ loading: false, listError: errorText(result) })
              return
            }
            patch({
              loading: false,
              listError: '',
              items: Array.isArray(result.data.items) ? result.data.items : [],
            })
          })
        }, [patch])

        var openPanel = React.useCallback(function () {
          if (typeof document !== 'undefined') restoreRef.current = document.activeElement
          setPos(measure())
          patch({
            open: true,
            query: '',
            draft: '',
            editingN: 0,
            editText: '',
            armedN: 0,
            dragN: 0,
            overN: 0,
            notice: '',
            listError: '',
          })
          loadList()
        }, [loadList, measure, patch])


        React.useEffect(function () {
          if (!state.open) return undefined
          function onPointerDown(event) {
            var panel = panelRef.current
            var button = btnRef.current
            var target = event.target
            if (panel && panel.contains(target)) return
            if (button && button.contains(target)) return
            close()
          }
          function onKeyDown(event) {
            if (event.key !== 'Escape') return
            event.preventDefault()
            event.stopPropagation()
            close()
          }
          function onResize() { setPos(measure()) }
          document.addEventListener('mousedown', onPointerDown, true)
          document.addEventListener('keydown', onKeyDown, true)
          window.addEventListener('resize', onResize)
          return function () {
            document.removeEventListener('mousedown', onPointerDown, true)
            document.removeEventListener('keydown', onKeyDown, true)
            window.removeEventListener('resize', onResize)
          }
        }, [state.open, close, measure])





        function keepEditorFocus(event) {
          var target = event.target
          if (target && target.closest && target.closest('textarea,input')) return
          event.preventDefault()
        }

        function insertItem(item) {
          if (!inputActions
            || typeof inputActions.captureInsertion !== 'function'
            || typeof inputActions.insertText !== 'function') {
            patch({ notice: t('insertUnavailable') })
            return
          }
          if (busy) {
            patch({ notice: t('busy') })
            return
          }
          var applied = false
          try {
            var span = inputActions.captureInsertion()
            applied = inputActions.insertText(item.text, span) === true
          } catch (error) {
            patch({ notice: t('insertFailed') + ' ' + String(error && error.message ? error.message : error) })
            return
          }
          if (applied) {
            patch({ notice: '' })
            close()
          } else {
            patch({ notice: t('insertFailed') })
          }
        }


        function writeList(route, payload, onSuccess, optimistic) {
          var request = requests.current
          if (!request.active || request.writing) return
          request.writing = true
          patch(Object.assign({ saving: route, notice: '' }, optimistic))
          postJson(route, payload).then(function (result) {
            request.writing = false
            if (!request.active) return
            if (!result.ok) {
              patch({ saving: false, notice: errorText(result) })
              if (optimistic) loadList()
              return
            }

            request.list++
            setState(function (prev) {
              return Object.assign({}, prev, {
                saving: false, loading: false, listError: '', items: result.data.items,
              }, onSuccess && onSuccess(prev))
            })
          })
        }

        function moveItem(fromN, toN) {
          var items = state.items.slice()
          var from = -1
          var to = -1
          for (var i = 0; i < items.length; i += 1) {
            if (items[i].n === fromN) from = i
            if (items[i].n === toN) to = i
          }
          if (from < 0 || to < 0 || from === to) {
            patch({ dragN: 0, overN: 0 })
            return
          }
          var moved = items.splice(from, 1)[0]
          items.splice(to, 0, moved)
          writeList('/reorder', { order: items.map(function (item) { return item.n }) }, null,
            { items: items, dragN: 0, overN: 0 })
        }

        function saveNew() {
          var text = state.draft
          if (!text.trim()) return
          writeList('/create', { text: text }, function (prev) {
            return { draft: prev.draft === text ? '' : prev.draft, query: prev.query === state.query ? '' : prev.query }
          })
        }

        function saveEdit() {
          if (!state.editText.trim()) return
          var n = state.editingN
          writeList('/update', { n: n, text: state.editText }, function (prev) {
            return prev.editingN === n && prev.editText === state.editText ? { editingN: 0, editText: '' } : null
          })
        }

        function onDeleteClick(item, event) {
          event.stopPropagation()
          if (state.armedN === item.n) {
            writeList('/delete', { n: item.n }, function () { return { armedN: 0 } })
            return
          }

          patch({ armedN: item.n })
          if (armTimer.current !== null) window.clearTimeout(armTimer.current)
          armTimer.current = window.setTimeout(function () {
            armTimer.current = null
            setState(function (prev) {
              return prev.armedN === item.n ? Object.assign({}, prev, { armedN: 0 }) : prev
            })
          }, 3000)
        }

        var query = state.query.trim().toLowerCase()
        var visible = query === ''
          ? state.items
          : state.items.filter(function (item) {
            return String(item.text).toLowerCase().indexOf(query) >= 0
          })
        var canReorder = query === '' && !state.saving

        function renderRow(item) {
          var editing = state.editingN === item.n
          var armed = state.armedN === item.n

          if (editing) {
            return h('div', {
              key: 'n' + item.n,
              className: 'dshhubpp-row dshhubpp-row-editing',
              onMouseDown: keepEditorFocus,
            },
              h('span', { className: 'dshhubpp-num' }, '#' + item.n),
              h('textarea', {
                className: 'dshhubpp-row-textarea',
                'aria-label': t('edit') + ' #' + item.n,
                value: state.editText,
                autoFocus: true,
                onChange: function (event) { patch({ editText: event.target.value }) },
                onKeyDown: function (event) {
                  if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
                    event.preventDefault()
                    saveEdit()
                  }
                },
              }),
              h('div', { className: 'dshhubpp-row-actions' },
                h('button', {
                  type: 'button',
                  className: 'dshhubpp-btn dshhubpp-btn-primary',
                  disabled: !!state.saving || !state.editText.trim(),
                  onClick: function (event) { event.stopPropagation(); saveEdit() },
                }, t('save')),
                h('button', {
                  type: 'button',
                  className: 'dshhubpp-btn',
                  onClick: function (event) {
                    event.stopPropagation()
                    patch({ editingN: 0, editText: '' })
                  },
                }, t('cancel')),
              ),
            )
          }

          return h('div', {
            key: 'n' + item.n,
            className: 'dshhubpp-row'
              + (state.dragN === item.n ? ' dshhubpp-dragging' : '')
              + (state.overN === item.n ? ' dshhubpp-over' : ''),
            draggable: canReorder,
            title: item.text,
            onMouseDown: keepEditorFocus,
            onClick: function (event) {
              var target = event.target

              if (target && target.closest && target.closest('button,textarea,input,.dshhubpp-drag')) return
              insertItem(item)
            },
            onDragStart: function (event) {
              if (!canReorder) return
              patch({ dragN: item.n })
              try {
                event.dataTransfer.effectAllowed = 'move'
                event.dataTransfer.setData('text/plain', String(item.n))
              } catch (_error) {  }
            },
            onDragOver: function (event) {
              if (!canReorder || state.dragN === 0 || state.dragN === item.n) return
              event.preventDefault()
              if (state.overN !== item.n) patch({ overN: item.n })
            },
            onDragEnd: function () { patch({ dragN: 0, overN: 0 }) },
            onDrop: function (event) {
              event.preventDefault()
              if (!canReorder || state.dragN === 0 || state.dragN === item.n) {
                patch({ dragN: 0, overN: 0 })
                return
              }
              moveItem(state.dragN, item.n)
            },
          },
            h('span', { className: 'dshhubpp-drag', title: t('dragHint'), 'aria-hidden': true }, '⠿'),
            h('span', { className: 'dshhubpp-num' }, '#' + item.n),
            h('button', { className: 'dshhubpp-text', type:'button', onClick:function(event){event.stopPropagation();insertItem(item)} }, String(item.text)),
            h('div', { className: 'dshhubpp-row-actions' },
              h('button', {
                type: 'button',
                className: 'dshhubpp-btn',
                disabled: state.saving === '/delete',
                onClick: function (event) {
                  event.stopPropagation()
                  patch({ editingN: item.n, editText: item.text, armedN: 0 })
                },
              }, t('edit')),
              h('button', {
                type: 'button',
                className: 'dshhubpp-btn' + (armed ? ' dshhubpp-btn-danger' : ''),
                disabled: !!state.saving,
                onClick: function (event) { onDeleteClick(item, event) },
              }, armed ? t('confirmDelete') : t('delete')),
            ),
          )
        }

        var body = null
        if (state.open && pos) {
          var list
          if (state.loading && state.items.length === 0) {
            list = h('div', { className: 'dshhubpp-note' }, t('loading'))
          } else if (visible.length === 0) {
            list = h('div', { className: 'dshhubpp-note' },
              state.items.length === 0 ? t('empty') : t('emptyFiltered'))
          } else {
            list = visible.map(renderRow)
          }

          var panel = h('div', {
            className: 'dshhubpp-panel',
            ref: panelRef,
            role: 'dialog',
            'aria-label': t('panelTitle'),
            style: {
              width: pos.width + 'px',
              right: pos.right + 'px',
              maxHeight: pos.maxHeight + 'px',
              ...(pos.mode === 'up' ? { bottom: pos.bottom + 'px' } : { top: pos.top + 'px' }),
            },
          },
            h('div', { className: 'dshhubpp-head' },
              h('span', { className: 'dshhubpp-title' }, t('panelTitle')),
              h('span', { className: 'dshhubpp-count' }, t('itemsCount', { n: visible.length })),
              h('button', {
                type: 'button',
                className: 'dshhubpp-icon-btn',
                'aria-label': t('close'),
                title: t('close'),
                onMouseDown: keepEditorFocus,
                onClick: function (event) { event.stopPropagation(); close() },
              }, '×'),
            ),
            h('div', { className: 'dshhubpp-search' },
              h('input', {
                className: 'dshhubpp-search-input',
                'aria-label': t('searchPlaceholder'),
                type: 'search',
                value: state.query,
                placeholder: t('searchPlaceholder'),
                onChange: function (event) { patch({ query: event.target.value }) },
              }),
            ),
            h('div', { className: 'dshhubpp-list' }, list),
            h('div', { className: 'dshhubpp-add' },
              h('textarea', {
                className: 'dshhubpp-textarea',
                'aria-label': t('addPlaceholder'),
                value: state.draft,
                rows: 3,
                placeholder: t('addPlaceholder'),
                onChange: function (event) { patch({ draft: event.target.value }) },
                onKeyDown: function (event) {
                  if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
                    event.preventDefault()
                    saveNew()
                  }
                },
              }),
              h('div', { className: 'dshhubpp-addbar' },
                h('span', { className: 'dshhubpp-hint' }, t('saveHint')),
                h('button', {
                  type: 'button',
                  className: 'dshhubpp-btn dshhubpp-btn-primary',
                  disabled: !!state.saving || state.draft.trim() === '',
                  onMouseDown: keepEditorFocus,
                  onClick: function (event) { event.stopPropagation(); saveNew() },
                }, state.saving === '/create' ? t('saving') : t('save')),
              ),
            ),
            state.notice
              ? h('div', { className: 'dshhubpp-notice' }, state.notice)
              : (state.listError ? h('div', { className: 'dshhubpp-notice' }, state.listError) : null),
          )

          body = createPortal && typeof document !== 'undefined' && document.body
            ? createPortal(panel, document.body)
            : panel
        }

        return h('span', { className: 'dshhubpp-trigger-wrap' },
          h('button', {
            ref: btnRef,
            type: 'button',
            role: props?.hubAnchor ? 'menuitem' : undefined,
            className: 'dshhubpp-trigger'
              + (state.open ? ' dshhubpp-trigger-open' : '')
              + (state.listError ? ' dshhubpp-trigger-err' : ''),
            title: t('buttonTitle'),
            'aria-expanded':state.open, 'aria-haspopup':'dialog',
            onMouseDown: keepEditorFocus,
            onClick: function () {
              if (state.open) close()
              else openPanel()
            },
          },
            h('svg', {width:14,height:14,viewBox:'0 0 16 16',fill:'none',stroke:'currentColor',strokeWidth:1.4,strokeLinejoin:'round',strokeLinecap:'round','aria-hidden':true},
              h('path',{d:'M3.5 2.5h9A1.5 1.5 0 0 1 14 4v6a1.5 1.5 0 0 1-1.5 1.5H8L4.5 14v-2.5h-1A1.5 1.5 0 0 1 2 10V4a1.5 1.5 0 0 1 1.5-1.5ZM5 5.7h6M5 8.4h3'})),
            h('span', { className: 'dshhubpp-trigger-label' }, t('button')),
          ),
          body,
        )
      }




      return {
        inject: ['slots', 'locale'],

        apply: function apply(ctx) {
          var removeStyles = ensureStyles()
          var off, offLocale

          var failures = []

          try {
            offLocale = ctx.effect(function () {
              return ctx.locale.register(NS, { zh: ZH, en: EN })
            })
          } catch (error) {
            failures.push('locale：' + (error && error.message ? error.message : error))
          }

          function mount(slotName, options) {
            try {
              function register() {
                const meta=Object.assign({ name: slotName }, options)
                return registerEntry ? registerEntry(meta, PromptSlot) : ctx.slots.register(meta, PromptSlot)
              }
              off = typeof ctx.slots.inject === 'function' ? ctx.slots.inject(slotName, register) : register()
            } catch (error) {
              failures.push(slotName + '：' + (error && error.message ? error.message : error))
              try {
                ctx.logger?.warn?.('[dsh-session-hub-prompts] 槽位注册失败：' + slotName)
              } catch (_ignored) {  }
            }
          }



          mount('conversation.input.right', {
            id: 'dsh-session-hub-prompts-bar',
            order: 130,
            label: '提示词',
            locale: NS,
          })

          try {
            ctx.logger?.info?.('[dsh-session-hub-prompts] 客户端半边已加载'
              + (failures.length ? '，' + failures.length + ' 项失败' : ''))
          } catch (_ignored) {  }

          var disposed = false
          return function dispose() {
            if (disposed) return
            disposed = true
            for (var fn of [off, offLocale, removeStyles]) {
              try { if (typeof fn === 'function') fn() } catch (_) {  }
            }
          }
        },
      }
    },
  })
})()

})({load:entry=>{factories.prompts=entry.factory}});
;((localLoader)=>{



























;(function () {
  'use strict'

  if (typeof window === 'undefined' || !localLoader) return


  if (localLoader.modules && localLoader.modules['dsh-session-hub-presets']) return

  localLoader.load({
    id: 'dsh-session-hub-presets',


    factory: function (require, moduleCss, registerEntry) {
      var React = require('react')
      var h = React.createElement

      var createPortal = null
      try {
        var ReactDOM = require('react-dom')
        createPortal = ReactDOM.createPortal ?? (ReactDOM.default && ReactDOM.default.createPortal) ?? null
      } catch (_) {
        createPortal = null
      }

      var SLOT = 'conversation.input.right'
      var API = '/dsh-session-hub-presets'
      var CSS_ID = 'dsh-session-hub-presets-style'

      function ensureStyles() {
        if (typeof document === 'undefined') return
        if (document.getElementById(CSS_ID)) return
        var style = document.createElement('style')
        style.id = CSS_ID
        style.setAttribute('data-plugin', 'dsh-session-hub-presets')
        style.textContent = moduleCss
        document.head.appendChild(style)
        return function () { style.remove() }
      }

      function labelOf(preset, showName) {
        if (!preset) return '未记录'
        if (showName && preset.name) return preset.name
        return preset.id
      }

      function useNoSessions() { return undefined }


      function PresetBar(props) {
        var sessionId = props && props.sessionId ? String(props.sessionId) : ''


        var useSessions = props.useSessions || useNoSessions
        var projected = useSessions(function (s) { return s.byId[sessionId]?.projectionValues?.agentPreset })
        var [state, setState] = React.useState({ status: 'idle', data: null, error: '' })
        var [open, setOpen] = React.useState(false)
        var [busy, setBusy] = React.useState('')
        var [notice, setNotice] = React.useState('')
        var wrapRef = React.useRef(null)
        var popRef = React.useRef(null)
        var [anchor, setAnchor] = React.useState(null)
        var request = React.useRef(0)
        var switching = React.useRef(null)

        var load = React.useCallback(function () {
          var generation = ++request.current
          if (!sessionId) {
            setState({ status: 'no-session', data: null, error: '' })
            return
          }
          setState(function (s) { return { status: s.data ? 'refreshing' : 'loading', data: s.data, error: '' } })
          var url = API + '/state?sessionId=' + encodeURIComponent(sessionId)
          fetch(url, { headers: { accept: 'application/json' } })
            .then(function (r) { return r.json() })
            .then(function (d) {
              if (generation !== request.current) return
              if (d && d.ok) setState({ status: 'ready', data: d, error: '' })
              else setState({ status: 'error', data: null, error: (d && (d.message || d.code)) || '读取失败' })
            })
            .catch(function (e) {
              if (generation !== request.current) return
              setState({ status: 'error', data: null, error: String((e && e.message) || e) })
            })
        }, [sessionId])

        React.useEffect(function () {
          load()
          return function () { request.current++; switching.current = null }
        }, [load])





        React.useEffect(function () {
          if (!sessionId) return
          function sync() { if (document.visibilityState === 'visible') load() }
          window.addEventListener('focus', sync)
          document.addEventListener('visibilitychange', sync)
          return function () {
            window.removeEventListener('focus', sync)
            document.removeEventListener('visibilitychange', sync)
          }
        }, [load, sessionId])


        React.useEffect(function () {
          if (!open) { setAnchor(null); return }
          var el = props.hubAnchor?.current || wrapRef.current
          if (!el) return
          function measure() {
            const r = el.getBoundingClientRect(), vw=window.innerWidth, vh=window.innerHeight
            const width=Math.min(340,vw-24), up=r.top-20, down=vh-r.bottom-20
            const bounds={width, left:Math.max(12, Math.min(vw-width-12,r.right-width))}
            if (Math.max(up,down)<180) setAnchor({...bounds,top:12,maxHeight:vh-24})
            else if (up>=300 || up>=down) setAnchor({...bounds,bottom:Math.max(12,vh-r.top+8),maxHeight:Math.min(420,up)})
            else setAnchor({...bounds,top:Math.max(12,r.bottom+8),maxHeight:Math.min(420,down)})
          }
          measure()
          window.addEventListener('resize',measure)
          return ()=>window.removeEventListener('resize',measure)
        }, [open, props.hubAnchor])


        React.useEffect(function () {
          if (!open) return
          function onDown(ev) {
            var t = ev.target
            if (wrapRef.current && wrapRef.current.contains(t)) return
            if (popRef.current && popRef.current.contains(t)) return
            setOpen(false)
          }
          function onKey(ev) {
            if(ev.key==='Escape'){setOpen(false); (props.hubAnchor?.current || wrapRef.current?.querySelector('button'))?.focus(); return}
            if(!popRef.current || !['ArrowUp','ArrowDown','Home','End'].includes(ev.key))return
            const opts=[...popRef.current.querySelectorAll('[role=option]:enabled')]
            if(!opts.length)return
            const i=opts.indexOf(document.activeElement),n=opts.length
            ev.preventDefault()
            opts[ev.key==='Home'?0:ev.key==='End'?n-1:ev.key==='ArrowDown'?(i+1)%n:i<0?n-1:(i+n-1)%n].focus()
          }
          document.addEventListener('mousedown', onDown, true)
          document.addEventListener('keydown', onKey)
          return function () {
            document.removeEventListener('mousedown', onDown, true)
            document.removeEventListener('keydown', onKey)
          }
        }, [open])

        var data = state.data
        var presets = data?.presets || []

        var currentId = typeof projected === 'string' && projected ? projected : data?.current
        var current = null
        for (var i = 0; i < presets.length; i++) if (presets[i].id === currentId) current = presets[i]

        var display = current || (currentId ? { id: currentId, name: null } : null)
        var showName = !(data && data.showPresetName === false)
        var text = state.status === 'loading' && !display ? '…' : labelOf(display, showName)
        var message = notice && (!notice.id || notice.id === currentId) ? notice.text : ''

        function pick(preset) {
          if (!preset || switching.current || busy || preset.broken || !data?.canSwitchLive || state.status !== 'ready') return
          if (preset.id === currentId) { setOpen(false); return }
          var operation = {}
          switching.current = operation
          setBusy(preset.id)
          setNotice('')
          fetch(API + '/switch', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ sessionId: sessionId, presetId: preset.id }),
          })
            .then(function (r) { return r.json() })
            .then(function (d) {
              if (switching.current !== operation) return
              if (d && d.ok) {
                setNotice({ id: preset.id, text: d.mode === 'unchanged' ? '已经是这个模式' : '已切到「' + labelOf(preset, true) + '」，下一条消息生效' })
              } else {
                var msg = (d && d.message) || '切换失败'
                setNotice({ text: '切换失败：' + msg })
              }
            })
            .catch(function (e) {
              if (switching.current === operation) setNotice({ text: '切换失败：' + String((e && e.message) || e) })
            })
            .finally(function () {
              if (switching.current !== operation) return
              switching.current = null
              setBusy('')
              load()
            })
        }

        var dead = !!data && !data.canSwitchLive
        var disabled = !!busy || state.status !== 'ready' || dead

        var pop = open && anchor && createPortal
          ? createPortal(
              h('div', {
                ref: popRef,
                className: 'dshhubpc-pop',
                style: anchor, 'aria-label':'Agent 预设',
                role: 'listbox',
              },
                h('div', { className: 'dshhubpc-head' },
                  h('span', null, 'Agent 预设'),
                  h('span', null, dead ? '暂不可切换' : '切换后下一条消息生效'),
                ),
                presets.length === 0
                  ? h('div', { className: 'dshhubpc-note' }, state.error ? h('span', { className: 'dshhubpc-err' }, state.error) : state.status==='loading' ? '正在读取预设…' : state.status==='no-session' ? '请先打开会话。' : '没有可用预设。')
                  : presets.map(function (p) {
                      var cur = p.id === currentId
                      return h('button', {
                        key: p.id,
                        type: 'button',
                        className: 'dshhubpc-item',
                        'data-cur': cur ? '1' : '0',
                        role: 'option',
                        'aria-selected': cur ? 'true' : 'false',
                        disabled: disabled || !!p.broken,
                        onClick: function () { pick(p) },
                        title: p.description || p.id,
                      },
                        h('span', { className: 'dshhubpc-tick' }, cur ? '✓' : busy === p.id ? '…' : ''),
                        h('span', { className: 'dshhubpc-body' },
                          h('span', { className: 'dshhubpc-name' }, labelOf(p, true)),
                          p.name ? h('span', { className: 'dshhubpc-id' }, p.id) : null,
                          p.description ? h('span', { className: 'dshhubpc-desc' }, p.description) : null,
                          p.broken ? h('span', { className: 'dshhubpc-desc dshhubpc-err' }, '该预设激活异常：' + String(p.broken)) : null,
                        ),
                      )
                    }),
                message ? h('div', { className: 'dshhubpc-note' + (/失败/.test(message) ? ' dshhubpc-err' : '') }, message) : null,
                dead
                  ? h('div', { className: 'dshhubpc-note dshhubpc-warn' },
                      data.switchBlocked + '。恢复空闲后重新打开菜单即可刷新。')
                  : null,
              ),
              document.body,
            )
          : null

        return h('span', { className: 'dshhubpc-wrap', ref: wrapRef },
          h('button', {
            type: 'button',
            className: 'dshhubpc-btn',
            role: props.hubAnchor ? 'menuitem' : undefined,
            'data-open': open ? '1' : '0',
            'aria-haspopup':'listbox','aria-expanded':open,
            'data-dead': dead ? '1' : '0',
            title: (display ? labelOf(display, true) + '（' + display.id + '）' : 'Agent 预设') + ' · 点击切换',
            onClick: function () { if (!open) { setNotice(''); load() }; setOpen(!open) },
          },
            h('svg', {width:14,height:14,viewBox:'0 0 16 16',fill:'none',stroke:'currentColor',strokeWidth:1.4,strokeLinejoin:'round',strokeLinecap:'round','aria-hidden':true},
              h('path',{d:'M1.5 5 8 1.8 14.5 5 8 8.2ZM1.5 8.1 8 11.3l6.5-3.2M1.5 11.2 8 14.4l6.5-3.2'})),
            props.hubAnchor && h('span', null, '预设'),
            h('span', {className:'dshhubpc-label'}, text),
          ),
          pop,

          !createPortal && open
            ? h('div', { className: 'dshhubpc-pop', style: { position: 'absolute', bottom: '30px', right: 0 } },
                presets.map(function (p) {
                  return h('button', {
                    key: p.id, type: 'button', className: 'dshhubpc-item',
                    disabled: disabled || !!p.broken,
                    onClick: function () { pick(p) },
                  }, h('span', { className: 'dshhubpc-tick' }, p.id === currentId ? '✓' : ''), h('span', { className: 'dshhubpc-name' }, labelOf(p, true)))
                }),
                h('div', { className: 'dshhubpc-note' }, message || data?.switchBlocked || state.error),
              )
            : null,
        )
      }

      return {



        inject: ['slots'],

        apply: function (ctx) {
          var removeStyles = ensureStyles()
          var off
          var failures = []

          function mount(slotName, register) {
            try {

              off = typeof ctx.slots.inject === 'function' ? ctx.slots.inject(slotName, register) : register()
            } catch (err) {
              failures.push(slotName + '：' + ((err && err.message) || err))
              try { ctx.logger?.warn?.('[dsh-session-hub-presets] 槽位注册失败：' + slotName) } catch (_) {  }
            }
          }

          mount(SLOT, function () {
            return (registerEntry || ((meta,component)=>ctx.slots.register(meta,component)))(
              {
                name: SLOT,
                id: 'dsh-session-hub-presets-bar',

                order: 140,
                label: 'Agent 预设',
              },
              function SessionPreset(props) { return h(PresetBar, { ...props, key: props.sessionId }) },
            )
          })

          try {
            ctx.logger?.info?.(
              '[dsh-session-hub-presets] 客户端半边已加载' +
                (failures.length ? '，' + failures.length + ' 个槽位注册失败' : ''),
            )
          } catch (_) {  }

          return function dispose() {
            try { if (typeof off === 'function') off() } finally { removeStyles?.() }
          }
        },
      }
    },
  })
})()

})({load:entry=>{factories.presets=entry.factory}});
;((localLoader)=>{



































localLoader.load({
  id: "dsh-session-hub-router",
  factory: (require,moduleCss,registerEntry) => {
    "use strict";

    const React = require("react");
    const h = React.createElement;
    const { useState, useEffect, useRef, useCallback } = React;




    let ReactDOM = null;
    try {
      ReactDOM = require("react-dom");
    } catch {
      ReactDOM = null;
    }




    const PLUGIN_ID = "dsh-session-hub-router";
    const CSS_ID = PLUGIN_ID + "/client.css";
    const SLOT = "conversation.input.right";

    const CELL_ID = PLUGIN_ID;

    const API = "/dsh-session-hub-router";
    const API_DIAG = API + "/diag.json";
    const API_MODELS = API + "/models.json";
    const API_SESSION = API + "/session.json";
    const API_SESSION_SET = API + "/session";
    const API_MATCH = API + "/match.json";
    const API_TEMPLATES = API + "/templates.json";


    const ALLOW_INHERIT = "inherit";
    const ALLOW_NONE = "none";
    const ALLOW_LIST = "list";
    const CHOOSE_EFFORT = "由主对话选择";
    const NOTE_LIMIT = 500;

    function describeModel(route) {
      return route.provider + "/" + route.model + " · 思考强度：" + (route.reasoningEffort || CHOOSE_EFFORT);
    }

    function matchText(result) {
      const { chosen, matched, why } = result;
      if (result.ok === false) return why || "试算失败";
      if (!chosen && why?.includes("主动选择") && why.includes("主模型")) return why;
      const outcome = chosen
        ? (result.permitted === false ? "不可直接委派：" : "命中：") + describeModel(chosen) +
          (matched ? "（" + matched.keyword + (why?.includes(matched.reason) ? "" : "，" + matched.reason) + "）" : "")
        : "未命中路由。主对话须主动选择模型，不会自动派给主模型。";
      return why ? outcome + "\n" + why : outcome;
    }




    const diagnostics = {
      slots: {},
      errors: [],
      api: {},
      at: null,
    };

    function recordSlot(id, ok, message) {
      diagnostics.slots[id] = ok ? { ok: true } : { ok: false, message: String(message || "") };
      if (!ok) diagnostics.errors.push(id + ": " + String(message || ""));
    }

    function safeRegister(ctx, options, component) {
      try {
        const d = registerEntry ? registerEntry(options, component) : ctx.slots.register(options, component);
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
      if (e.error && (e.error.message || e.error.code)) {
        return (e.error.code ? e.error.code + ": " : "") + (e.error.message || "");
      }
      try {
        return JSON.stringify(e);
      } catch {
        return String(e);
      }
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
      if (!res.ok || !data || data.ok === false) throw new Error(data?.error || "HTTP " + res.status);
      return data;
    }


    const CSS = moduleCss;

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



















    function isHeadlessClick(popupEl, target) {
      if (popupEl === null || popupEl === undefined) return false;
      try {
        if (typeof popupEl.contains === "function" && popupEl.contains(target)) return true;
      } catch {

      }
      try {
        if (target && typeof target.closest === "function" && target.closest("[data-dshhubmr-toggle]") !== null) {
          return true;
        }
      } catch {

      }
      return false;
    }






    function shouldAutoClose(popupEl, target) {
      return !isHeadlessClick(popupEl, target);
    }

















    function popupPosition(anchor, viewportW, viewportH, preferredH) {
      const MARGIN = 8;






      const num = (v) => (Number.isFinite(v) ? v : null);
      const vw = num(viewportW) ?? 1024;
      const vh = num(viewportH) ?? 768;
      const wantH = num(preferredH) ?? 620;
      const aLeft = num(anchor?.left);
      const aRight = num(anchor?.right);
      const aTop = num(anchor?.top);
      const aBottom = num(anchor?.bottom);

      const W = Math.min(560, Math.max(240, vw - MARGIN * 2));
      const maxH = Math.max(120, Math.min(wantH, vh - MARGIN * 2));

      if (aLeft === null || aTop === null) {
        return { left: Math.round((vw - W) / 2), top: MARGIN, width: W, maxHeight: maxH, placement: "center" };
      }
      const rightEdge = aRight ?? aLeft;
      let left = rightEdge - W;
      left = Math.max(MARGIN, Math.min(left, vw - W - MARGIN));

      const gap = MARGIN;
      const bottom = aBottom ?? aTop;
      const spaceAbove = aTop - gap - MARGIN;
      const spaceBelow = vh - bottom - gap - MARGIN;

      let top;
      let placement;
      if (spaceAbove >= Math.min(maxH, 220) || spaceAbove >= spaceBelow) {
        top = aTop - gap - Math.min(maxH, spaceAbove);
        placement = "above";
      } else {
        top = bottom + gap;
        placement = "below";
      }
      top = Math.max(MARGIN, Math.min(top, vh - maxH - MARGIN));
      return { left: Math.round(left), top: Math.round(top), width: W, maxHeight: maxH, placement };
    }




    function RouteIcon({ size }) {
      const s = size || 13;
      return h(
        "svg",
        {
          width: s, height: s, viewBox: "0 0 24 24", fill: "none",
          stroke: "currentColor", strokeWidth: "2",
          strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": "true",
        },
        h("circle", { cx: "6", cy: "6", r: "2.5" }),
        h("circle", { cx: "18", cy: "18", r: "2.5" }),
        h("path", { d: "M6 8.5v5a3 3 0 0 0 3 3h4" }),
        h("path", { d: "M15.5 16.5 18 18l-2.5 1.5" }),
      );
    }





    let uidSeq = 0;
    function nextUid(prefix) {
      uidSeq += 1;
      return PLUGIN_ID + "-" + prefix + "-" + uidSeq;
    }

    function shortId(sid) {
      const s = String(sid || "");
      return s.length > 18 ? s.slice(0, 8) + "…" + s.slice(-6) : s;
    }


    function splitAllowed(v) {
      if (v === null || v === undefined) return { mode: ALLOW_INHERIT, list: [] };
      if (!Array.isArray(v)) return { mode: ALLOW_INHERIT, list: [] };
      if (v.length === 0) return { mode: ALLOW_NONE, list: [] };
      return { mode: ALLOW_LIST, list: v.map((m) => ({ provider: m.provider || "", model: m.model || "", reasoningEffort: m.reasoningEffort || "" })) };
    }


    function joinAllowed(mode, list) {
      if (mode === ALLOW_INHERIT) return null;
      if (mode === ALLOW_NONE) return [];
      if (!list.length || list.some(m => !m.provider.trim() || !m.model.trim())) {
        throw new Error("请补全子代理白名单的提供方和模型，或选择「禁止」。");
      }
      return list.map((m) => ({
          provider: String(m.provider).trim(),
          model: String(m.model).trim(),
          ...(String(m.reasoningEffort || "").trim() === "" ? {} : { reasoningEffort: String(m.reasoningEffort).trim() }),
        }));
    }









    function toDraft(session) {
      const s = session || {};
      const al = splitAllowed(s.allowedSubagents);
      return {
        allowMode: al.mode,
        allowList: al.list,

        allowSelfSubagent: s.allowSelfSubagent !== false,
        mainModelNote: typeof s.mainModelNote === "string" ? s.mainModelNote : "",
        taskRoutes: (Array.isArray(s.taskRoutes) ? s.taskRoutes : []).map((r) => ({
          task: r.task || "",
          provider: r.provider || "",
          model: r.model || "",
          reasoningEffort: r.reasoningEffort || "",
          notes: r.notes || "",
        })),
      };
    }


    function fromDraft(d) {
      if (d.taskRoutes.length > 64 || (d.allowMode === ALLOW_LIST && d.allowList.length > 64)) {
        throw new Error("路由和白名单各最多 64 条");
      }
      const mainModelNote = (d.mainModelNote || "").trim();
      if (mainModelNote.length > NOTE_LIMIT) throw new Error("主模型说明最多 " + NOTE_LIMIT + " 字");
      const seen = new Set();
      return {
        allowedSubagents: joinAllowed(d.allowMode, d.allowList),
        allowSelfSubagent: d.allowSelfSubagent !== false,
        mainModelNote,
        taskRoutes: d.taskRoutes.map((r, i) => {
          const task = String(r.task).trim();
          if (task === "") throw new Error("第 " + (i + 1) + " 行：说明不能为空");
          if (seen.has(task.toLowerCase())) throw new Error("第 " + (i + 1) + " 行：任务说明重复");
          seen.add(task.toLowerCase());
          const provider = String(r.provider).trim();
          const model = String(r.model).trim();
          if (provider === "" || model === "") {
            throw new Error("第 " + (i + 1) + " 行（" + task + "）：provider 与 model 必须同时填");
          }
          return {
            task,
            provider,
            model,
            ...(String(r.reasoningEffort).trim() === "" ? {} : { reasoningEffort: String(r.reasoningEffort).trim() }),
            ...(String(r.notes).trim() === "" ? {} : { notes: String(r.notes).trim() }),
          };
        }),
      };
    }






    function draftIsEmpty(d) {
      return d.allowMode === ALLOW_INHERIT && d.taskRoutes.length === 0 && d.allowSelfSubagent !== false && !(d.mainModelNote || "").trim();
    }

    function sameSettings(a, b) {
      return JSON.stringify(toDraft(a)) === JSON.stringify(toDraft(b));
    }


    const changes = PLUGIN_ID + ':changed';
    function watchChanges(refresh) {
      let channel;
      try {
        channel = new BroadcastChannel(changes);
        channel.onmessage = ev => { if (ev.data === 'refresh') refresh(); };
      } catch {  }
      window.addEventListener('focus', refresh);
      return { channel, close() { channel?.close(); window.removeEventListener('focus', refresh); } };
    }
    function announceChange(sender) {
      try {
        if (sender) return sender.postMessage('refresh');

        const channel = new BroadcastChannel(changes);
        channel.postMessage('refresh');
        channel.close();
      } catch {  }
    }

    function routePreview(routes, label) {
      if (!routes.length) return h('div', { className: 'dshhubmr-hint' }, '没有任务路由。');
      const notes = routes.some(r => r.notes);
      const cols = ['任务说明', '提供方', '模型', '思考强度', ...(notes ? ['备注'] : [])];
      return h('table', { className: 'dshhubmr-preview', 'aria-label': label },
        h('thead', null, h('tr', null, cols.map(c => h('th', { key: c, scope: 'col' }, c)))),
        h('tbody', null, routes.map((r, i) => h('tr', { key: i },
          [r.task, r.provider, r.model, r.reasoningEffort || CHOOSE_EFFORT, ...(notes ? [r.notes || ''] : [])]
            .map((value, j) => h('td', { key: cols[j], 'data-label': cols[j] }, value))))));
    }















    function ModelRouterPanel({ sessionId, onClose, drafts }) {























      const [draft, setDraft] = useState(() => toDraft(null));
      const [loading, setLoading] = useState(true);
      const [saved, setSaved] = useState(null);
      const [preview, setPreview] = useState("");
      const [pending, setPending] = useState(null);
      const [readFailed, setReadFailed] = useState(false);
      const [dataFile, setDataFile] = useState("");
      const [catalog, setCatalog] = useState(null);
      const providers = catalog || [];
      const [extraEfforts, setExtraEfforts] = useState(() => new Map());
      const requested = useRef(new Set());
      const modelRequests = useRef(null);
      const [modelsError, setModelsError] = useState("");
      const [busy, setBusy] = useState(false);
      const [error, setError] = useState("");
      const [notice, setNotice] = useState("");
      const [warnings, setWarnings] = useState([]);
      const [diag, setDiag] = useState(null);
      const [test, setTest] = useState("");
      const [testResult, setTestResult] = useState(null);

      const [templates, setTemplates] = useState([]);
      const [defaultTemplateId, setDefaultTemplateId] = useState("");
      const [tplPick, setTplPick] = useState("");
      const manualPick = useRef('');
      const [tplName, setTplName] = useState("");
      const [refreshId, setRefreshId] = useState(0);
      const refreshed = useRef(0);
      const channelRef = useRef(null);
      const draftBase = useRef(null);
      const listId = useRef(nextUid("models")).current;
      const alive = useRef(true);
      const readSeq = useRef(0);
      const testSeq = useRef(0);
      const hasSession = !!sessionId;
      const draftKey = sessionId.replace(/^session-(?=[0-9a-zA-Z])/, '');
      const effective = saved?.effective || saved?.session;
      const hasOwn = !draftIsEmpty(toDraft(saved?.session));

      const dirty = hasSession && !!saved && JSON.stringify(draft) !== JSON.stringify(toDraft(effective));
      const conflict = dirty && !sameSettings(draftBase.current, effective);
      const locked = busy || loading || readFailed || !!pending;
      const pickedTemplate = templates.find(t => t.id === tplPick) || null;
      const isDefaultPicked = !!pickedTemplate && defaultTemplateId === tplPick;

      useEffect(() => {
        if (!hasSession || !saved || loading || readFailed) return;
        if (dirty) drafts.set(draftKey, { draft, base: draftBase.current });
        else {
          draftBase.current = effective;
          drafts.delete(draftKey);
        }
      }, [drafts, draftKey, hasSession, dirty, draft, saved, loading, readFailed]);

      useEffect(() => {
        alive.current = true;
        return () => {
          alive.current = false;
          readSeq.current++;
          testSeq.current++;
        };
      }, []);

      const load = useCallback(async ({ keepDraft, library, selected, warnings = [], applied } = {}) => {
        const seq = ++readSeq.current;
        ++testSeq.current;
        setTestResult(null);
        setError("");
        setNotice("");
        setLoading(true);
        try {

          const [d, lib] = await Promise.all([
            hasSession ? fetchJson(API_SESSION + "?sessionId=" + encodeURIComponent(sessionId)) : null,
            library || fetchJson(API_TEMPLATES),
          ]);
          if (!alive.current || seq !== readSeq.current) return false;
          if (d?.error || lib.error) throw new Error(d?.error || lib.error);
          if (hasSession && (d?.sessionId !== sessionId || !d.session || !d.effective)) throw new Error("会话回读不匹配");
          if (!Array.isArray(lib.templates)) throw new Error("模板列表格式错误");
          const list = lib.templates;
          if (applied) {
            const snapshot = list.find(t => t.id === applied);
            if (!snapshot || [d.session, d.effective].some(s => !sameSettings(s, snapshot))) {
              throw new Error("回读的独立设置与套用的模板不一致");
            }
          }
          const def = lib.defaultTemplateId || "";
          const pick = list.find(t => t.id === selected) || list.find(t => t.id === d?.fromTemplate?.id)
            || (d ? list.find(t => sameSettings(t, d.effective)) : list.find(t => t.id === def));
          setTemplates(list);
          setDefaultTemplateId(def);
          if (pick?.id !== manualPick.current) manualPick.current = '';
          setTplPick(pick?.id || "");
          setSaved(d);
          draftBase.current = keepDraft?.base || d?.effective;
          setDraft(hasSession ? keepDraft?.draft || toDraft(d.effective) : toDraft(pick));
          setPreview(d?.promptPreview || "");
          setDataFile(d?.dataFile || lib.dataFile || "");
          setWarnings([...new Set([...warnings, ...(d?.warnings || [])])]);
          setReadFailed(false);
          return true;
        } catch (e) {
          if (alive.current && seq === readSeq.current) {
            setReadFailed(true);
            setError((library ? "操作已提交，回读失败：" : "读取失败：") + errText(e) + "。请重新读取。");
          }
          return false;
        } finally {
          if (alive.current && seq === readSeq.current) setLoading(false);
        }
      }, [sessionId, hasSession]);

      useEffect(() => {
        load({ keepDraft: drafts.get(draftKey) });
      }, [load, drafts, draftKey]);

      useEffect(() => {
        const watch = watchChanges(() => setRefreshId(n => n + 1));
        channelRef.current = watch.channel;
        return () => { channelRef.current = null; watch.close(); };
      }, []);


      useEffect(() => {
        if (locked || refreshed.current === refreshId) return;
        refreshed.current = refreshId;
        load({ keepDraft: drafts.get(draftKey), selected: manualPick.current });
      }, [locked, refreshId, load, drafts, draftKey]);

      function confirmAction(text, run) {
        setPending({ text, run });
      }


      async function commit(body, okText) {
        const sessionWrite = !body.action || body.action === "apply";
        if (locked || (!hasSession && sessionWrite)) return;
        setBusy(true);
        setError("");
        setNotice("");
        try {
          const d = await fetchJson(body.action ? API_TEMPLATES : API_SESSION_SET, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
          });
          if (d.ok !== true) throw new Error("宿主未确认写入");

          const finish = () => {
            if (sessionWrite && drafts.get(draftKey)?.draft === draft) drafts.delete(draftKey);
            announceChange(channelRef.current);
          };
          if (!alive.current) { finish(); return; }
          if (body.action === "save") setTplName("");
          const ok = await load({
            keepDraft: !sessionWrite && dirty ? drafts.get(draftKey) : null,
            library: body.action ? d : null,
            selected: d.template?.id || body.id || tplPick,
            applied: body.action === "apply" ? body.id : null,
            warnings: d.warnings,
          });
          if (ok || !alive.current) finish();
          else announceChange(channelRef.current);
          if (ok) setNotice(okText);
        } catch (e) {
          if (alive.current) setError(errText(e));
        } finally {
          if (alive.current) setBusy(false);
        }
      }


      function saveAsTemplate() {
        const name = String(tplName).trim();
        if (name === "") {
          setError("先给模板起个名字");
          return;
        }
        let payload;
        try {
          payload = fromDraft(draft);
        } catch (e) {
          setError(errText(e));
          return;
        }
        const existing = templates.find(t => t.name === name);
        const run = () => commit(
          { action: "save", template: { id: existing?.id, name, ...payload } },
          "已存为模板「" + name + "」，未写入本对话。",
        );
        if (existing) confirmAction("覆盖模板「" + name + "」？跟随它的对话也会更新。", run);
        else return run();
      }

      function pickTemplate(t) {
        if (locked || !t) return;
        setTplPick(t.id);
        setNotice("");
        if (!hasSession) { manualPick.current = t.id; return setDraft(toDraft(t)); }
        const run = () => commit(
          { action: "apply", id: t.id, sessionId, expectedUpdatedAt: saved.session.updatedAt ?? null },
          "已套用「" + t.name + "」并保存为本对话独立配置。",
        );
        if (dirty || hasOwn) confirmAction((dirty ? "放弃未保存的草稿，" : "") + "用「" + t.name + "」覆盖并保存本对话设置？", run);
        else return run();
      }


      function toggleDefaultTemplate() {
        if (!pickedTemplate) return;
        const next = defaultTemplateId === tplPick ? null : tplPick;
        const action = next ? "将「" + pickedTemplate.name + "」设为默认" : "取消默认模板";
        confirmAction(action + "？影响所有没有独立设置的对话。", () => commit({ action: "setDefault", id: next }, "已" + action + "。"));
      }


      function deletePickedTemplate() {
        if (!pickedTemplate) return;
        confirmAction("删除模板「" + pickedTemplate.name + "」？" + (isDefaultPicked ? "跟随默认的对话会停止继承。" : "已套用的副本不受影响。"),
          () => commit({ action: "delete", id: tplPick }, "模板已删除。"));
      }

      useEffect(() => {
        if (!hasSession) return;
        let gone = false;
        const controller = new AbortController();
        modelRequests.current = controller;
        (async () => {
          try {
            const d = await fetchJson(API_MODELS, { signal: controller.signal });
            if (gone) return;
            setCatalog(Array.isArray(d.providers) ? d.providers : []);
            setModelsError(d.error || "");
          } catch (e) {
            if (!gone) {
              setCatalog([]);
              setModelsError("取模型清单失败：" + errText(e));
            }
          }
        })();
        (async () => {
          try {
            const d = await fetchJson(API_DIAG);
            if (!gone) setDiag(d);
          } catch {

          }
        })();
        return () => {
          gone = true;
          controller.abort();
        };
      }, []);


      const modelKey = r => JSON.stringify([r.provider.trim(), r.model.trim()]);
      const byModel = React.useMemo(() => {
        const map = new Map();
        for (const p of catalog || []) {
          for (const m of Array.isArray(p?.models) ? p.models : []) {
            if (m?.id) map.set(JSON.stringify([p.provider, m.id]), m);
          }
        }
        return map;
      }, [catalog]);
      const missing = JSON.stringify([...new Set(draft.taskRoutes
        .filter(r => r.provider.trim() && r.model.trim()).map(modelKey)
        .filter(key => !byModel.get(key)?.effortKnown))]);
      useEffect(() => {
        if (!hasSession || !catalog || missing === "[]") return;
        const timer = setTimeout(() => {
          for (const key of JSON.parse(missing)) {
            if (requested.current.has(key)) continue;
            requested.current.add(key);
            const [provider, model] = JSON.parse(key);
            fetchJson(API_MODELS + "?" + new URLSearchParams({ provider, model }), { signal: modelRequests.current.signal })
              .then(data => {
                if (alive.current && data.effortKnown && Array.isArray(data.efforts)) {
                  setExtraEfforts(prev => new Map(prev).set(key, data));
                }
              })
              .catch(() => {  });
          }
        }, 400);
        return () => clearTimeout(timer);
      }, [hasSession, catalog, missing]);


      const wrapRef = useRef(null);
      const cancelRef = useRef(null);
      useEffect(() => {
        if (pending) cancelRef.current?.focus();
      }, [pending]);
      useEffect(() => {
        const before=document.activeElement;
        wrapRef.current?.querySelector('.dshhubmr-x')?.focus({preventScroll:true});
        return ()=>{ if (before?.isConnected) before.focus({preventScroll:true}); };
      }, []);
      useEffect(() => {
        function onDown(ev) {
          const el = wrapRef.current;





          if (el && !busy && !isHeadlessClick(el, ev.target)) onClose();
        }
        function onKey(ev) {
          if (ev.key === "Escape" && !busy) {
            if (pending) setPending(null);
            else onClose();
          }
          if (ev.key !== 'Tab' || !wrapRef.current) return;
          const nodes=[...wrapRef.current.querySelectorAll('button:enabled,input:enabled,select:enabled,textarea:enabled,summary')].filter(n=>n.getClientRects().length);
          const edge=ev.shiftKey?nodes[0]:nodes.at(-1);
          if (nodes.length && (document.activeElement===edge || !wrapRef.current.contains(document.activeElement))) {
            ev.preventDefault(); (ev.shiftKey?nodes.at(-1):nodes[0]).focus();
          }
        }
        document.addEventListener("mousedown", onDown);
        document.addEventListener("keydown", onKey);
        return () => {
          document.removeEventListener("mousedown", onDown);
          document.removeEventListener("keydown", onKey);
        };
      }, [onClose, pending, busy]);
















      const providerList = [];
      for (const p of providers) {
        const pid = String(p && p.provider ? p.provider : "");
        if (pid !== "") providerList.push(pid);
      }






      const modelListFor = (provider) => {
        const want = String(provider || "").trim();
        const out = [];
        for (const p of providers) {
          const pid = String(p && p.provider ? p.provider : "");
          if (pid === "") continue;
          if (want !== "" && pid !== want) continue;
          for (const m of (p && Array.isArray(p.models) ? p.models : [])) {
            const mid = String(m && m.id ? m.id : "");
            if (mid !== "" && !out.includes(mid)) out.push(mid);
          }
        }
        return out;
      };













      const listProvider = listId + "-p";
      const listRouteModel = listId + "-rm";
      const listAllowModel = listId + "-am";


      function editRow(group, i, field, value) {
        setDraft(prev => {
          const rows = prev[group].slice();
          const row = rows[i];
          const switched = (field === "provider" || field === "model") && row[field].trim() !== value.trim();
          rows[i] = { ...row, [field]: value, ...(switched ? { reasoningEffort: "" } : {}) };
          return { ...prev, [group]: rows };
        });
      }

      function effortField(route, i) {
        const key = modelKey(route);
        const model = extraEfforts.get(key) || byModel.get(key);
        const value = route.reasoningEffort;
        const props = {
          className: "dshhubmr-in", "data-w": "e", name: "reasoningEffort", value,
          "aria-label": "第 " + (i + 1) + " 行思考强度", "aria-describedby": listId + "-effort",
          onChange: ev => editRow("taskRoutes", i, "reasoningEffort", ev.target.value),
        };
        if (!model?.effortKnown || !Array.isArray(model.efforts)) {
          return h("input", { ...props, maxLength: 60, placeholder: CHOOSE_EFFORT,
            title: "档位未知，可手填模型支持的档位 ID，或留空" });
        }
        const legacy = value && !model.efforts.includes(value);
        return h("select", { ...props, disabled: !model.efforts.length && !legacy,
          title: legacy ? "原档位不在当前目录中，可另选或清空" : !model.efforts.length ? "此模型不支持设置思考强度" : value || CHOOSE_EFFORT },
          h("option", { value: "" }, CHOOSE_EFFORT),
          legacy && h("option", { value }, value + "（旧值）"),
          model.efforts.map(id => h("option", { key: id, value: id }, id)),
        );
      }

      function save() {
        if (!hasSession || !dirty || locked) return;
        try {
          const session = fromDraft(draft);
          if (draftIsEmpty(draft)) return clearAll();
          const run = () => commit({ sessionId, session, expectedUpdatedAt: saved.session.updatedAt ?? null }, "本对话设置已保存。");
          if (conflict) return confirmAction('生效配置已变化，仍用草稿覆盖本对话设置？', run);
          return run();
        } catch (e) {
          setError(errText(e));
        }
      }

      function clearAll() {
        if (!hasSession || locked) return;
        confirmAction((dirty ? "放弃未保存的草稿，" : "") + "清空独立设置并恢复继承？",
          () => commit({ sessionId, clear: true, expectedUpdatedAt: saved.session.updatedAt ?? null }, "已清空本对话的独立设置。"));
      }

      function reload() {
        if (busy || loading) return;
        if (dirty || drafts.has(draftKey)) confirmAction("放弃未保存的草稿并重新读取？", () => load());
        else return load();
      }

      async function runTest() {
        if (!hasSession || locked) return;
        const seq = ++testSeq.current;
        setTestResult(null);
        try {
          const d = await fetchJson(API_MATCH + "?sessionId=" + encodeURIComponent(sessionId) + "&task=" + encodeURIComponent(test));
          if (alive.current && seq === testSeq.current) setTestResult(d);
        } catch (e) {
          if (alive.current && seq === testSeq.current) setTestResult({ ok: false, why: "试算失败：" + errText(e) });
        }
      }







      const input = (value, onChange, width, placeholder, list) =>
        h("input", {
          className: "dshhubmr-in",
          "data-w": width,
          ...(list === undefined || list === null ? {} : { list }),
          value,
          placeholder, 'aria-label':placeholder,
          onChange: (ev) => onChange(ev.target.value),
        });

      const sections = [];


      const same = hasOwn && templates.find(t => sameSettings(t, effective));
      const source = !hasSession
        ? "新对话预览" + (pickedTemplate ? "「" + pickedTemplate.name + "」" : "") + "，未套用。建立对话后可单独保存。"
        : saved?.fromTemplate ? "继承默认模板「" + saved.fromTemplate.name + "」"
        : saved?.inheritedFrom ? "继承父对话 " + shortId(saved.inheritedFrom)
        : hasOwn ? "本对话独立配置" + (same ? "（同「" + same.name + "」）" : "") : "本对话未设置路由";
      const sourceText = readFailed ? "当前配置待核实" : !saved && loading ? "正在读取设置…" : source +
        (hasSession ? " · " + (effective?.taskRoutes?.length || 0) + " 条路由" : "") + (dirty ? "；下方草稿未保存" : "");






      const allowRows = [];

      const allowDatalists = [];
      if (draft.allowMode === ALLOW_LIST) {
        draft.allowList.forEach((m, i) => {
          const listAllowModelRow = listAllowModel + "-" + i;
          allowDatalists.push(
            h("datalist", { id: listAllowModelRow, key: "adm" + i },
              modelListFor(m.provider).slice(0, 300).map((o, j) => h("option", { key: "o" + j, value: o })),
            ),
          );
          allowRows.push(
            h("div", { className: "dshhubmr-row", key: "al" + i },
              input(m.provider, v => editRow("allowList", i, "provider", v), "p", "provider", listProvider),
              input(m.model, v => editRow("allowList", i, "model", v), "m", "model", listAllowModelRow),
              h("button", {
                className: "dshhubmr-rm", type: "button", title: "删掉这一条",
                onClick: () => setDraft({ ...draft, allowList: draft.allowList.filter((_, j) => j !== i) }),
              }, "×"),
            ),
          );
        });
        allowRows.push(
          h("button", {
            className: "dshhubmr-btn2", type: "button", key: "addal",
            onClick: () => setDraft({ ...draft, allowList: draft.allowList.concat([{ provider: "", model: "", reasoningEffort: "" }]) }),
          }, "+ 加一个允许的模型"),
        );
      }


      const allowSection = h("details", { className: "dshhubmr-fold", key: "allow" },
        h("summary", { className: "dshhubmr-sum" }, "子代理白名单"),
        h("div", { className: "dshhubmr-foldbody" },
          h("div", { className: "dshhubmr-hint" },
            "白名单同时约束任务路由和显式选择，包括复用主模型。"),
          h("div", { className: "dshhubmr-radios" },
            h("label", null,
              h("input", {
                type: "radio", name: "dshhubmr-allow", checked: draft.allowMode === ALLOW_INHERIT,
                onChange: () => setDraft({ ...draft, allowMode: ALLOW_INHERIT }),
              }), "不额外限制"),
            h("label", null,
              h("input", {
                type: "radio", name: "dshhubmr-allow", checked: draft.allowMode === ALLOW_NONE,
                onChange: () => setDraft({ ...draft, allowMode: ALLOW_NONE }),
              }), "禁止本模块委派"),
            h("label", null,
              h("input", {
                type: "radio", name: "dshhubmr-allow", checked: draft.allowMode === ALLOW_LIST,
                onChange: () => setDraft({ ...draft, allowMode: ALLOW_LIST }),
              }), "只允许下面这些"),
          ),
          allowRows.length > 0 ? h("div", null, allowRows) : null,
        ),
      );


      const routeRows = [];

      const routeDatalists = [];
      if (draft) {
        draft.taskRoutes.forEach((r, i) => {
          const listRouteModelRow = listRouteModel + "-" + i;
          routeDatalists.push(
            h("datalist", { id: listRouteModelRow, key: "rdm" + i },
              modelListFor(r.provider).slice(0, 300).map((o, j) => h("option", { key: "o" + j, value: o })),
            ),
          );
          routeRows.push(
            h("tr", { key: "tr" + i },
              h("td", null, h('textarea', {
                className: 'dshhubmr-in', 'data-w': 't', rows: 3, value: r.task,
                placeholder: '任务说明或关键词', 'aria-label': '任务说明或关键词',
                onChange: ev => editRow('taskRoutes', i, 'task', ev.target.value),
              })),
              h("td", null, input(r.provider, v => editRow("taskRoutes", i, "provider", v), "p", "provider", listProvider)),
              h("td", null, input(r.model, v => editRow("taskRoutes", i, "model", v), "m", "model", listRouteModelRow)),
              h("td", { className: "dshhubmr-effort" }, h("span", null, "思考强度"), effortField(r, i)),
              h("td", null,
                h("button", {
                  className: "dshhubmr-rm", type: "button", title: "删掉这一行",
                  onClick: () => setDraft({ ...draft, taskRoutes: draft.taskRoutes.filter((_, j) => j !== i) }),
                }, "×"),
              ),
            ),
          );
        });
      }

      if (dirty && (conflict || (!routeRows.length && effective.taskRoutes.length))) {
        sections.push(h('div', { key: 'current', className: 'dshhubmr-sec dshhubmr-current' },
          h('div', { className: 'dshhubmr-sech' }, '当前生效的任务路由'),
          conflict && h('div', { className: 'dshhubmr-hint', role: 'status' }, '生效配置已变化，下方保留了你的草稿。保存时需确认覆盖。'),
          routePreview(effective.taskRoutes, '当前生效的任务路由')));
      }
      sections.push(
        h("div", { className: "dshhubmr-sec", key: "routes" },
          h("div", { className: "dshhubmr-sech" }, !hasSession ? "路由预览" : dirty ? "任务路由草稿" : "任务路由"),
          h("div", { className: "dshhubmr-hint" },
            "先匹配整句，再匹配最长关键词，最后尝试 *。未命中时须主动选择模型。"),
          h("div", { className: "dshhubmr-hint", id: listId + "-effort" },
            "同一模型可按任务设置不同思考强度。留空不锁档，主对话每次委派可通过 reasoning_effort 单独选择。"),
          routeRows.length > 0
            ? h("table", { className: "dshhubmr-tbl" },
                h("thead", null, h("tr", null, ["任务说明", "提供方", "模型", "思考强度", ""].map(name =>
                  h("th", { key: name, scope: "col" }, name)))),
                h("tbody", null, routeRows))
            : null,
          hasSession && h("div", { className: "dshhubmr-row", style: { marginTop: "3px" } },
            h("button", {
              className: "dshhubmr-btn2", type: "button",
              disabled: loading,
              onClick: () => setDraft({ ...draft, taskRoutes: draft.taskRoutes.concat([{ task: "", provider: "", model: "", reasoningEffort: "", notes: "" }]) }),
            }, "+ 添加路由"),














            h("button", {
              className: "dshhubmr-btn2", "data-danger": "1", type: "button",
              disabled: draft.taskRoutes.length === 0,
              title: draft.taskRoutes.length === 0
                ? "还没有路由可删"
                : "删掉最后一条路由（要删指定的一行，用那行右侧的 ×）",
              onClick: () => setDraft({ ...draft, taskRoutes: draft.taskRoutes.slice(0, -1) }),
            }, "删除末行"),
          ),
        ),
      );


      sections.push(
        h("div", { className: "dshhubmr-sec", key: "self" },
          h("div", { className: "dshhubmr-sech" }, "主模型复用"),
          h("label", { className: "dshhubmr-row", style: { gap: "8px", alignItems: "center" } },
            h("input", {
              type: "checkbox",
              checked: draft.allowSelfSubagent !== false,
              onChange: (ev) => setDraft({ ...draft, allowSelfSubagent: ev.target.checked }),
            }),
            h("span", null, "允许子代理使用本对话的主模型"),
          ),
          h("div", { className: "dshhubmr-hint" },
            draft.allowSelfSubagent ? "即使命中主模型，也须显式指定 provider 和 model，并满足白名单。" : "已禁止委派给当前主模型。"),
          draft.allowSelfSubagent && h("label", { className: "dshhubmr-note" },
            h("span", null, "主模型说明（可选）", h("span", null, draft.mainModelNote.length + " / " + NOTE_LIMIT)),
            h("textarea", { className: "dshhubmr-in", name: "mainModelNote", rows: 2, maxLength: NOTE_LIMIT,
              "aria-label": "主模型说明", value: draft.mainModelNote, placeholder: "说明哪些任务适合交给主模型，供主对话选择时参考",
              onChange: ev => setDraft({ ...draft, mainModelNote: ev.target.value }),
            }),
          ),
        ),
      );




      const management = h("details", { className: "dshhubmr-fold" },
          h("summary", { className: "dshhubmr-sum" }, "管理路由模板"),
          h("div", { className: "dshhubmr-hint" },
            hasSession ? "选择模板仅预览，不会替换草稿。套用后保存独立副本，不再跟随默认模板。" : "选择模板仅预览，建立对话后再套用。"),
          h("div", { className: "dshhubmr-row" },
            h("select", {
              className: "dshhubmr-in", "data-w": "t", value: tplPick, "aria-label":"选择路由模板",
              onChange: (ev) => {
                manualPick.current = ev.target.value;
                setTplPick(ev.target.value);
                setNotice("");
                if (!hasSession) setDraft(toDraft(templates.find(t => t.id === ev.target.value)));
              },
            },
              h("option", { value: "" }, templates.length === 0 ? "（还没有模板）" : "（选一个模板）"),
              templates.map((t) => h("option", { key: t.id, value: t.id },
                t.name + (t.id === defaultTemplateId ? "　★默认" : ""))),
            ),
            hasSession && h("button", {
              className: "dshhubmr-btn2", type: "button", disabled: busy || tplPick === "",
              title: tplPick === "" ? "先选一个模板" : "用这个模板覆盖本对话的配置（模板本身不变）",
              onClick: () => pickTemplate(pickedTemplate),
            }, "套用到本对话"),
            hasSession && h("button", {
              className: "dshhubmr-btn2", type: "button", disabled: busy || tplPick === "",
              title: tplPick === "" ? "先选一个模板" : (isDefaultPicked ? "取消默认" : "设为无独立配置对话的默认模板"),
              onClick: toggleDefaultTemplate,
            }, isDefaultPicked ? "取消默认" : "设为默认"),
            hasSession && h("button", {
              className: "dshhubmr-btn2", "data-danger": "1", type: "button", disabled: busy || tplPick === "",
              title: tplPick === "" ? "先选一个模板" : "删掉这个模板",
              onClick: deletePickedTemplate,
            }, "删除模板"),
          ),
          hasSession && h("div", { className: "dshhubmr-row", style: { marginTop: "6px" } },
            h("input", {
              className: "dshhubmr-in", "data-w": "t", value: tplName,
              placeholder: "新模板名称", "aria-label":"新模板名称",
              onChange: (ev) => setTplName(ev.target.value),
            }),
            h("button", {
              className: "dshhubmr-btn2", type: "button", disabled: busy || String(tplName).trim() === "",
              title: "把当前这套配置存成模板",
              onClick: saveAsTemplate,
            }, "存为模板"),
          ),
          pickedTemplate
            ? h("div", { className: "dshhubmr-hint", style: { marginTop: "6px" } },
                "模板预览「" + pickedTemplate.name + "」：" +
                pickedTemplate.taskRoutes.length + " 条路由 · " +
                (pickedTemplate.allowedSubagents === null
                  ? "白名单未设置"
                  : "白名单 " + pickedTemplate.allowedSubagents.length + " 条") +
                " · 主模型复用" + (pickedTemplate.allowSelfSubagent !== false ? "允许" : "禁止"),
                pickedTemplate.allowSelfSubagent !== false && pickedTemplate.mainModelNote &&
                  h("div", null, "主模型说明：" + pickedTemplate.mainModelNote),
                routePreview(pickedTemplate.taskRoutes, '模板预览「' + pickedTemplate.name + '」'))
            : null,
      );

      sections.push(allowSection);


      if (hasSession) sections.push(
        h("div", { className: "dshhubmr-sec", key: "test" },
          h("div", { className: "dshhubmr-sech" }, "路由试算"),
          h("div", { className: "dshhubmr-hint" }, "只匹配已生效的规则，不使用草稿，也不启动子代理。"),
          h("div", { className: "dshhubmr-row" },
            h("input", {
              className: "dshhubmr-in", "data-w": "t", value: test,
              placeholder: "例如：帮我翻译文档", "aria-label":"试算任务说明", onChange: (ev) => { ++testSeq.current; setTestResult(null); setTest(ev.target.value); },
            }),
            h("button", { className: "dshhubmr-btn2", type: "button", onClick: runTest }, "试算"),
          ),
          testResult
            ? h("div", { role: "status", className: "dshhubmr-result " + (testResult.ok === false || testResult.permitted === false ? "dshhubmr-err" : "dshhubmr-ok") }, matchText(testResult))
            : null,
        ),
      );


      if (hasSession) sections.push(
        h("div", { className: "dshhubmr-sec", key: "preview" },
          h("div", { className: "dshhubmr-sech" }, "当前生效的路由说明"),
          preview
            ? h("div", { className: "dshhubmr-pre" }, preview)
            : h("div", { className: "dshhubmr-hint" }, "当前没有发送给主模型的路由说明。"),
        ),
      );

      if (warnings.length > 0) {
        sections.push(h("div", { className: "dshhubmr-warn", key: "warn" },
          "宿主在解读设置时发现这些情况（已按可用的部分生效）：\n· " + warnings.join("\n· ")));
      }











      const diagProblems = [];
      if (diag) {
        if (!diag.toolInstalled) diagProblems.push("委派工具未注册：" + String(diag.toolError || "未知原因"));
        if (!diag.promptInstalled) diagProblems.push("路由说明未接入提示词：" + String(diag.promptError || "未知原因"));
        if (diag.writable && diag.writable.ok !== true) diagProblems.push("数据目录不可写：" + String(diag.writable.error || ""));
        if (diag.dataFileError) diagProblems.push("读设置文件失败：" + String(diag.dataFileError));
      }















      const popup = h("div", {
        className: "dshhubmr-mask",
      },
        h("div", {
          className: "dshhubmr-pop",
          ref: wrapRef,
          role: "dialog",
          "aria-modal":true,
          "aria-label": "本对话的模型路由",
        },
        h("div", { className: "dshhubmr-head" },
          h("div", { className: "dshhubmr-title" }, "子代理模型路由"),
          h("button", { className: "dshhubmr-x", type: "button", disabled: busy, onClick: onClose, title: "关闭（Esc）", "aria-label":"关闭" }, "×"),
        ),
        h("div", { className: "dshhubmr-hint", title: shortId(sessionId) }, "仅用于 " + (diag?.toolName || "delegate") + " 委派，不更改主模型或原生 subagent。"),
        h("div", { className: "dshhubmr-source", role: "status" }, sourceText),
        h("div", { onChange: () => { setNotice(""); setError(""); } },
          h("fieldset", { className: "dshhubmr-fields", disabled: locked },
            templates.length > 0 && h("div", { className: "dshhubmr-row dshhubmr-quick" },
              h("span", null, hasSession ? "套用并保存" : "预览模板"),
              templates.map(t => h("button", {
                key: t.id, type: "button", className: "dshhubmr-btn2", "data-template-id": t.id,
                "aria-label": (hasSession ? "套用并保存「" : "预览「") + t.name + "」",
                title: t.name + "（" + t.taskRoutes.length + " 条路由）" + (hasSession ? "，保存为独立副本" : "，仅预览"),
                onClick: () => pickTemplate(t),
              }, t.name, t.id === defaultTemplateId ? "（默认）" : "", " · " + t.taskRoutes.length + " 条")),
            ),
            management,
          ),
          h("fieldset", { className: "dshhubmr-fields", disabled: locked || !hasSession }, sections),
        ),
        modelsError ? h("div", { className: "dshhubmr-hint" }, "（模型清单不可用：" + modelsError + "　仍可直接手填 provider/model）") : null,

        diagProblems.length > 0 && h('div', {className:'dshhubmr-err', role:'alert'},diagProblems.join('\n')),
        dataFile && h('div', {className:'dshhubmr-foot'},h('details',null,
          h('summary',{className:'dshhubmr-sum'},'数据文件位置'), h('div',{className:'dshhubmr-mono'},dataFile))),
        h("div", { className: "dshhubmr-actions" },
          error && h("div", { className: "dshhubmr-err", role: "alert" }, error),
          !error && notice && h("div", { className: "dshhubmr-ok", role: "status" }, notice),
          pending ? h("div", { className: "dshhubmr-row dshhubmr-confirm" },
            h("span", { role: "alert" }, pending.text),
            h("button", { className: "dshhubmr-btn2", type: "button", "data-cancel": "1", ref: cancelRef, onClick: () => setPending(null) }, "取消"),
            h("button", { className: "dshhubmr-btn2", type: "button", "data-confirm": "1", "data-primary": "1", onClick: () => {
              setPending(null);
              return pending.run();
            } }, "确认"),
          ) : h("div", { className: "dshhubmr-row" },
            hasSession && h("button", {
              className: "dshhubmr-btn2", "data-danger": "1", type: "button", disabled: locked || !hasOwn,
              title: !hasOwn ? "本对话没有独立设置" : "清空本对话独立设置并恢复继承",
              onClick: clearAll,
            }, "清空本对话设置"),
            h("button", {
              className: "dshhubmr-btn2", type: "button", disabled: busy || loading, onClick: reload,
            }, "重新读取"),
            hasSession && h("button", {
              className: "dshhubmr-btn2", "data-primary": "1", type: "button", disabled: locked || !dirty,
              onClick: save,
            }, busy ? "保存中…" : !readFailed && !dirty && hasOwn ? "已保存" : "保存本对话设置"),
          ),
        ),








        h("datalist", { id: listProvider },
          providerList.slice(0, 300).map((o, i) => h("option", { key: "p" + i, value: o })),
        ),
        ...routeDatalists,
        ...allowDatalists,
        ),
      );



      if (ReactDOM !== null && typeof ReactDOM.createPortal === "function" && typeof document !== "undefined") {
        return ReactDOM.createPortal(popup, document.body);
      }
      return popup;
    }




    function ModelRouterButton(props) {
      const sessionId = props && props.sessionId ? String(props.sessionId).trim() : "";
      const [open, setOpen] = useState(false);
      const [configuredId, setConfiguredId] = useState("");
      const hasConfig = !!sessionId && configuredId === sessionId;
      const drafts = useRef(new Map()).current;
      const wrapRef = useRef(null);


      useEffect(() => {
        if (!sessionId || open) return;
        let seq = 0;
        const refresh = async () => {
          const ticket = ++seq;
          try {
            const d = await fetchJson(API_SESSION + "?sessionId=" + encodeURIComponent(sessionId));
            if (ticket !== seq) return;
            const s = d.effective || d.session || {};
            const any = !draftIsEmpty(toDraft(s));
            setConfiguredId(any && !d.error && d.sessionId === sessionId ? sessionId : "");
          } catch {
            if (ticket === seq) setConfiguredId("");
          }
        };
        const watch = watchChanges(refresh);
        refresh();
        return () => { seq++; watch.close(); };
      }, [sessionId, open]);

      return h("div", { className: "dshhubmr-wrap", ref: wrapRef },
        h("button", {
          className: "dshhubmr-btn",
          role: props?.hubAnchor ? 'menuitem' : undefined,
          type: "button",




          "data-dshhubmr-toggle": "1",
          "data-on": hasConfig ? "1" : "0",
          "aria-expanded": open, "aria-haspopup":"dialog",
          title: !sessionId ? "新对话路由预览" : hasConfig ? "本对话已有子代理路由配置（点开修改）" : "给本对话设子代理模型路由",
          onClick: () => setOpen((v) => !v),
        },
          h(RouteIcon, { size: 14 }),
          h("span", null, "路由"),
          hasConfig ? h("span", { className: "dshhubmr-dot" }) : null,
        ),
        open ? h(ModelRouterPanel, { key: sessionId, sessionId, drafts, onClose: () => setOpen(false) }) : null,
      );
    }




    const name = PLUGIN_ID;






    const inject = ["slots"];

    function apply(ctx) {
      const removeCss = installCss(ctx);
      const register = () => safeRegister(
          ctx,
          { name: SLOT, id: CELL_ID, order: 100, label: "模型路由" },
          ModelRouterButton,
        );
      const off = typeof ctx.slots.inject === "function" ? ctx.slots.inject(SLOT, register) : register();

      diagnostics.at = new Date().toISOString();
      let debug;
      try {
        debug = globalThis.__dshSessionHubRouter = {
          plugin: PLUGIN_ID,
          slot: SLOT,
          cellId: CELL_ID,
          diagnostics,

          apiDiag: () => fetchJson(API_DIAG),
          apiSession: (sid) => fetchJson(API_SESSION + "?sessionId=" + encodeURIComponent(sid)),
          apiMatch: (sid, task) => fetchJson(API_MATCH + "?sessionId=" + encodeURIComponent(sid) + "&task=" + encodeURIComponent(task)),










          helpers: {
            splitAllowed,
            joinAllowed,
            toDraft,
            fromDraft,
            draftIsEmpty,



            popupPosition,
            shouldAutoClose,
          },
        };
      } catch {

      }
      return () => {
        if (debug && globalThis.__dshSessionHubRouter === debug) delete globalThis.__dshSessionHubRouter;
        try { if (typeof off === "function") off(); } finally { if (typeof removeCss === "function") removeCss(); }
      };
    }

    return { name, inject, apply };
  },
});

})({load:entry=>{factories.router=entry.factory}});

function mountSettings(ctx, api) {
  const React = require('react')
  const h = React.createElement
  const groups = [
    ['会话工具', [
      ['gate', '工具可见性门控', '按插件或 MCP 服务器整组管理工具，也可逐项调整。'],
      ['prompts', '提示词面板', '管理常用提示词，按需插入会话输入框。'],
      ['presets', '预设切换器', '在输入框旁切换当前会话的 Agent 预设。'],
    ]],
    ['模型选择', [
      ['router', '子代理模型路由', '为子代理设置候选模型和默认思考强度，主对话可逐次选择。'],
      ['search', '模型搜索', '在输入框的模型菜单中按关键词查找模型。'],
      ['tags', '分类标签与收藏', '按提供商筛选模型，收藏常用模型。'],
    ]],
    ['输入栏', [
      ['singleEntry', '单入口模式', '把已开启的路由、工具门控、提示词和预设收进「会话中枢」菜单。'],
    ]],
  ]
  const sources = { gate: '工具门控', prompts: '提示词', presets: '预设', router: '子代理路由', picker: '模型筛选与收藏' }
  const statuses = { imported: '已导入', existing: '保留已有数据', missing: '未找到旧数据', native: '沿用宿主预设', deferred: '旧插件运行中，暂缓迁移', partial: '部分导入', error: '导入失败' }
  const css = `
    .dsh-hub-settings {
      --hub-ink:var(--sh-text,var(--dsw-alias-label-primary,CanvasText));
      --hub-muted:var(--sh-muted,var(--dsw-alias-label-secondary,var(--hub-ink)));
      --hub-surface:var(--dsw-alias-settings-card-fill,var(--dsw-alias-bg-layer-2,Canvas));
      --hub-rule:var(--dsw-alias-border-l2,color-mix(in srgb,var(--hub-ink) 12%,transparent));
      --hub-action:var(--sh-fill,var(--dsw-alias-brand-primary,var(--hub-ink)));
      --hub-error:color-mix(in srgb,var(--dsw-alias-state-error-primary,var(--hub-ink)) 65%,var(--hub-ink));
      --hub-sm:var(--sh-small,13px); --hub-body:var(--sh-body,14px); --hub-title:18px; --hub-gap:16px; --hub-radius:var(--sh-dialog,var(--dsw-radius-xl,20px));
      --hub-hover:var(--dsw-alias-interactive-bg-hover,var(--hub-rule));
      --hub-active:var(--dsw-alias-interactive-bg-active,var(--hub-rule));
      display:grid;grid-template-columns:minmax(0,1fr);gap:20px;padding-block:8px;min-width:0;
      font:var(--hub-body)/20px var(--dsw-font-family,system-ui,sans-serif);color:var(--hub-ink);overflow-wrap:anywhere;
    }
    .dsh-hub-settings * {box-sizing:border-box;min-width:0}
    .dsh-hub-settings .hub-heading,.dsh-hub-settings .hub-row,.dsh-hub-settings .hub-source {
      display:flex;align-items:center;justify-content:space-between;gap:var(--hub-gap)
    }
    .dsh-hub-settings .hub-heading {flex-wrap:wrap;gap:8px}
    .dsh-hub-settings h2 {margin:0;font-size:var(--hub-title);font-weight:500;line-height:28px}
    .dsh-hub-settings h3 {margin:0 0 8px;font-size:var(--hub-sm);font-weight:500;line-height:22px}
    .dsh-hub-settings .hub-card {padding-inline:var(--hub-gap);border:.5px solid var(--dsw-alias-settings-card-stroke,var(--hub-rule));border-radius:var(--hub-radius);background:var(--hub-surface);color:var(--hub-ink)}
    .dsh-hub-settings .hub-row {padding-block:10px}
    .dsh-hub-settings .hub-row + .hub-row {border-block-start:.5px solid var(--hub-rule)}
    .dsh-hub-settings .hub-note,.dsh-hub-settings .hub-feedback,.dsh-hub-settings .hub-source {font-size:var(--hub-sm);line-height:20px;color:var(--hub-muted)}
    .dsh-hub-settings .hub-note {margin-block-start:2px}
    .dsh-hub-settings .hub-feedback {margin-inline-start:auto}
    .dsh-hub-settings .hub-problem {color:var(--hub-error);font-size:var(--hub-sm);line-height:20px;margin-block-start:4px}
    .dsh-hub-settings button,.dsh-hub-settings summary {font:inherit;cursor:pointer;color:inherit;background:transparent;border:0;min-height:32px;border-radius:8px;padding:6px 10px}
    .dsh-hub-settings button {flex:none}
    .dsh-hub-settings button.hub-refresh {font-size:var(--hub-sm);box-shadow:inset 0 0 0 1px var(--dsw-alias-settings-card-stroke,var(--hub-rule))}
    .dsh-hub-settings button[role=switch] {padding:6px;display:grid;place-items:center;margin-inline-end:-6px}
    .dsh-hub-settings .hub-track {display:block;width:36px;height:20px;border:1px solid var(--hub-muted);border-radius:20px;padding:2px}
    .dsh-hub-settings .hub-track::after {content:'';display:block;width:14px;height:14px;border-radius:50%;background:var(--hub-muted)}
    .dsh-hub-settings [aria-checked=true] .hub-track {border-color:var(--hub-action);background:var(--hub-action)}
    .dsh-hub-settings [aria-checked=true] .hub-track::after {background:var(--hub-surface);transform:translateX(16px)}
    .dsh-hub-settings [aria-checked=true]:dir(rtl) .hub-track::after {transform:translateX(-16px)}
    .dsh-hub-settings summary {margin-inline:-10px;display:list-item;list-style:revert}
    .dsh-hub-settings summary span {color:var(--hub-muted);font-size:var(--hub-sm);margin-inline-start:12px}
    .dsh-hub-settings .hub-source {padding-block:4px}
    .dsh-hub-settings .hub-source span:last-child {text-align:end}
    .dsh-hub-settings :is(button,summary):focus-visible {outline:2px solid var(--sh-focus,var(--hub-action));outline-offset:2px}
    .dsh-hub-settings :is(button,summary):not([aria-disabled=true]):hover {background:var(--hub-hover)}
    .dsh-hub-settings :is(button,summary):not([aria-disabled=true]):active {background:var(--hub-active);transform:scale(.98)}
    .dsh-hub-settings [aria-disabled=true] {cursor:progress;color:var(--hub-muted)}
    .dsh-hub-settings [aria-disabled=true] .hub-track {opacity:.65}
    @media (prefers-reduced-motion:no-preference) { .dsh-hub-settings .hub-track::after {transition:transform 120ms ease-out} }
    @media (pointer:coarse) { .dsh-hub-settings :is(button,summary) {min-height:44px} }
    @media (forced-colors:active) {
      .dsh-hub-settings .hub-track {forced-color-adjust:none;--hub-muted:ButtonText;--hub-action:Highlight;--hub-surface:HighlightText}
      .dsh-hub-settings button.hub-refresh {border:1px solid ButtonText}
    }`

  function Migration({ report }) {
    if (!report?.modules) return h('div', { className: 'hub-note' }, '暂无自动迁移记录。')
    return h('details', null,
      h('summary', null, '自动迁移简报', h('span', null, `已复制 ${report.copied} 个文件，${report.errors} 个错误`)),
      Object.entries(sources).map(([key, label]) => {
        const item = report.modules[key]
        if (!item) return null
        const parts = [statuses[item.status] || '状态未知']
        if (item.copied) parts.push(`复制 ${item.copied} 个文件`)
        if (item.errors) parts.push(`${item.errors} 个错误`)
        return h('div', { key, className: 'hub-source' }, h('span', null, label), h('span', null, parts.join('，')))
      }))
  }

  function SettingsPage() {
    const prefix = React.useId()
    const [state, update] = React.useState(() => api.get())
    const [feedback, setFeedback] = React.useState('')
    const [failures, setFailures] = React.useState({})
    const [busy, setBusy] = React.useState(false)
    const locked = React.useRef(false)
    React.useEffect(() => {
      const unsubscribe = api.subscribe(next => update({ ...next }))
      update({ ...api.get() })
      return unsubscribe
    }, [])


    async function run(key, label) {
      if (locked.current) return
      locked.current = true
      setBusy(true)
      setFeedback(key ? `正在保存${label}…` : '正在同步…')
      setFailures(prev => ({ ...prev, [key]: '' }))
      try {
        if (key) await api.set(key, !api.get().features[key])
        else await api.refresh()
        if (api.get().configError) { setFeedback(''); return }
        if (!key) setFailures({})
        setFeedback(key ? `已保存${label}偏好` : '已同步')
      } catch (error) {
        const message = `${key ? '保存' : '同步'}失败：${error?.message || String(error)}。请重试。`
        setFailures(prev => ({ ...prev, [key]: message }))
        setFeedback('')
      } finally {
        locked.current = false
        setBusy(false)
        update({ ...api.get() })
      }
    }

    function row([key, label, hint]) {
      const id = `${prefix}-${key}`
      const conflict = state.conflicts?.[key]
      const error = state.errors?.[key]
      return h('div', { key, className: 'hub-row' },
        h('div', null,
          h('div', { id }, label),
          h('div', { id: `${id}-note` },
            h('div', { className: 'hub-note' }, hint),
            conflict && h('div', { className: 'hub-note' },
              h('strong', null, '已由旧插件接管。'), String(conflict),
              !String(conflict).includes('重载') && '停用旧插件并重载后生效。',
              '此开关仅保存会话中枢的启用偏好，不影响旧插件。'),
            error && h('div', { className: 'hub-problem', role: 'alert' }, `功能异常：${error}`),
            failures[key] && h('div', { className: 'hub-problem', role: 'alert' }, failures[key]))),
        h('button', {
          type: 'button', role: 'switch', 'aria-checked': Boolean(state.features[key]),
          'aria-labelledby': id, 'aria-describedby': `${id}-note`, 'aria-disabled': busy,
          disabled:!!state.configError, onClick: () => run(key, label),
        }, h('span', { className: 'hub-track', 'aria-hidden': true })))
    }

    return h('section', { className: 'dsh-hub-settings', 'aria-labelledby': `${prefix}-title` },
      h('style', null, css),
      h('div', null,
        h('div', { className: 'hub-heading' },
          h('h2', { id: `${prefix}-title` }, '会话中枢'),
          h('span', { role: 'status', className: 'hub-feedback' }, feedback),
          h('button', { type: 'button', className: 'hub-refresh', 'aria-disabled': busy, onClick: () => run('') }, '同步设置')),
        failures[''] && h('div', { className: 'hub-problem', role: 'alert' }, failures[''])),
      state.configError && h('div', {role:'alert',className:'hub-problem'},state.configError),
      state.loading && h('div', { role: 'status', className: 'hub-note' }, Object.values(state.errors || {})[0] || '正在读取会话中枢设置…'),
      !state.loading && groups.map(([title, items]) => h('div', { key: title, role: 'group', 'aria-label': title },
        h('h3', null, title), h('div', { className: 'hub-card' }, items.map(row)))),
      !state.loading && h(Migration, { report: state.report }))
  }

  const dispose = ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section', id: 'dsh-session-hub', label: '会话中枢', order: 66,
  }, SettingsPage))
  return () => { if (typeof dispose === 'function') dispose() }
}



function mountPicker(ctx, features) {
  const noop = () => {};
  const legacy = () => window.__dshModelSearchInstalled || document.querySelector('.dsh-ms-bar');
  if (typeof document === 'undefined' || (!features.search && !features.tags) || legacy()) return noop;
  const menuSelector = '[data-model-menu][role="group"]';
  const listSelector = ':scope > [role="menu"][id$="-models"]';
  const rowSelector = 'button[role="menuitemradio"][title]';
  const menus = new Map();
  let ended = false;
  const css = document.createElement('style');
  css.textContent = `
    [data-hub-skip] { display:none!important }
    .sh-picker:not([hidden]) { display:flex; flex-direction:column; flex:none; gap:8px;
      padding:8px 8px 7px; border-bottom:1px solid var(--dsw-alias-border-l2); min-width:0;
      max-height:min(140px,32dvh); overflow:auto; box-sizing:border-box;
      color:var(--dsw-alias-label-primary); font:inherit; font-size:13px; line-height:18px }
    .sh-picker input, .sh-picker button, .sh-picker-star { box-sizing:border-box; margin:0;
      background:transparent; border:1px solid transparent; font:inherit; color:inherit }
    .sh-picker input { width:100%; flex:none; height:30px; padding:0 10px; border-radius:8px;
      background:var(--dsw-alias-interactive-bg-hover) }
    .sh-picker input:focus { border-color:var(--dsw-alias-border-l3); background:var(--dsw-specific-menu) }
    .sh-picker input::placeholder { color:var(--dsw-alias-label-secondary) }
    .sh-picker-tags:not(:empty) { display:flex; flex-wrap:wrap; flex:none; gap:6px;
      max-height:56px; overflow-y:auto; overscroll-behavior:contain }
    .sh-picker-tags:empty, .sh-picker [role=status]:empty { display:none }
    .sh-picker button { flex:none; font-size:12px; line-height:20px; padding:0 9px;
      border:1px solid var(--dsw-alias-border-l2); border-radius:999px; corner-shape:round;
      color:var(--dsw-alias-label-secondary); cursor:pointer; white-space:nowrap;
      max-width:min(180px,100%); overflow:hidden; text-overflow:ellipsis }
    .sh-picker button:hover, .sh-picker-star:hover { background:var(--dsw-alias-interactive-bg-hover);
      color:var(--dsw-alias-label-primary); border-color:var(--dsw-alias-border-l3) }
    .sh-picker button:active, .sh-picker-star:active { background:var(--dsw-alias-interactive-bg-active) }
    .sh-picker button[aria-pressed=true] {
      --pill-fill:color-mix(in srgb,var(--dsw-alias-state-business-primary) 92%,var(--dsw-alias-label-primary));
      background:var(--pill-fill); border-color:var(--pill-fill); font-weight:500;
      color:var(--dsw-alias-label-primary-foreground) }
    .sh-picker button[data-fav][aria-pressed=true] { --pill-fill:var(--dsw-alias-state-warn-primary);
      color:var(--dsw-static-neutral-bluish-1000) }
    .sh-picker button[aria-pressed=true]:hover { box-shadow:inset 0 0 0 1px currentColor }
    .sh-picker :focus-visible, .sh-picker-star:focus-visible {
      outline:2px solid var(--dsw-alias-state-business-primary); outline-offset:-2px }
    .sh-picker button[aria-pressed=true]:focus-visible { outline:1px solid currentColor; outline-offset:-3px }
    .sh-picker [role=status] { overflow-wrap:anywhere }
    .sh-picker [data-reset] { align-self:flex-start; padding:2px 9px; border-radius:6px }
    [data-hub-active] { background:var(--dsw-alias-interactive-bg-hover)!important }
    .sh-picker-star { position:absolute; inset-inline-end:25px; margin-block-start:5px;
      width:24px; height:24px; padding:0; border-radius:6px; cursor:pointer;
      font:15px/1 var(--dsw-font-family,system-ui); color:var(--dsw-alias-label-secondary);
      opacity:0; pointer-events:none }
    .sh-picker-star + button { column-gap:32px }
    .sh-picker-star[aria-pressed=true] {
      color:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 62%,var(--dsw-alias-label-primary)) }
    .sh-picker-star:focus-visible,
    [role=menu]:not([data-hub-keys]) .sh-picker-star:is(:hover,:has(+ button:hover)),
    [data-hub-keys] .sh-picker-star:has(+ button:is([data-highlighted],[data-hub-active])) {
      opacity:1; pointer-events:auto }
    .sh-picker-star:disabled { cursor:default; pointer-events:none; color:var(--dsw-alias-label-dimmed) }
    @media (hover:none), (any-pointer:coarse) {
      .sh-picker input { font-size:16px }
      .sh-picker button { min-height:25px }
      .sh-picker-star { opacity:1; pointer-events:auto }
    }
    @media (forced-colors:active) {
      .sh-picker button[aria-pressed=true] { border-color:Highlight; text-decoration:underline }
    }`;
  (document.head || document.documentElement).append(css);


  const cache = 'dsh-session-hub/favorites/v1';
  const favKey = (p, m) => JSON.stringify([p, m]);
  const favorites = new Map();
  let ready = false, online = false, note = '', revision = 0;
  function loadItems(data) {
    favorites.clear();
    const items = Array.isArray(data) ? data : data?.items;
    if (!Array.isArray(items)) return;
    for (const item of items) {
      const p = typeof item?.p === 'string' && item.p.trim().slice(0, 200);
      const m = typeof item?.m === 'string' && item.m.trim().slice(0, 200);
      if (p && m) favorites.set(favKey(p, m), { p, m });
      if (favorites.size === 500) break;
    }
  }
  function refresh() { if (!ended) for (const view of menus.values()) view.update(); }
  function save() {
    const at = ++revision;
    const body = JSON.stringify({ items: [...favorites.values()] });
    let cached = false;
    try { localStorage.setItem(cache, body); cached = true; } catch {  }
    const fallback = cached ? '收藏仅保存在此浏览器' : '收藏未保存，仅本次有效';
    if (!online) { note = fallback; return; }


    mountPicker.pending = (mountPicker.pending || Promise.resolve()).then(async () => {
      let result = '';
      try {
        const r = await fetch('/dsh-session-hub/favorites/save.json', {
          method: 'POST', headers: { 'content-type': 'application/json' }, body, cache: 'no-store',
          signal: AbortSignal.timeout(6000),
        });
        if (!r.ok || !(await r.json()).ok) throw Error();
      } catch { result = fallback; }
      if (ended || at !== revision) return;
      note = result;
      refresh();
    });
  }
  async function initFavorites() {
    try { loadItems(JSON.parse(localStorage.getItem(cache) ?? localStorage.getItem('dsh-int-model-search/favorites/v1'))); }
    catch {  }
    try {
      await mountPicker.pending;
      if (ended || legacy()) return;
      const r = await fetch('/dsh-session-hub/favorites.json', { cache: 'no-store', signal: AbortSignal.timeout(6000) });
      const data = await r.json();
      if (ended || legacy()) return;
      if (!r.ok || !data.ok || !Array.isArray(data.items)) throw Error();
      online = true;
      if (data.existed === false && !data.items.length && favorites.size) save();
      else {
        loadItems(data.items);
        try { localStorage.setItem(cache, JSON.stringify({ items: data.items })); } catch {  }
      }
    } catch { online = false; }
    ready = true;
    refresh();
  }
  function toggleFavorite(row) {
    if (ended || !ready || !row?.el.isConnected || row.el.disabled) return;
    if (!favorites.delete(row.key)) {
      if (favorites.size >= 500) { revision++; note = '收藏已满，请先取消一个收藏'; refresh(); return; }
      favorites.set(row.key, { p: row.p, m: row.m });
    }
    note = '';
    save();
    refresh();
  }

  function attach(card, list) {
    const bar = document.createElement('div');
    bar.className = 'sh-picker';
    const field = document.createElement('input');
    field.type = 'search';
    field.placeholder = '搜索模型、ID 或提供方';
    field.spellcheck = false;
    field.setAttribute('aria-label', field.placeholder);
    field.setAttribute('aria-controls', list.id);
    field.autocomplete = 'off';
    const strip = document.createElement('div');
    strip.className = 'sh-picker-tags';
    strip.setAttribute('role', 'group');
    strip.setAttribute('aria-label', '筛选提供方或收藏（Alt+T）');
    if (features.tags) bar.append(strip);
    const status = document.createElement('div');
    status.setAttribute('role', 'status');
    const reset = document.createElement('button');
    reset.type = 'button';
    reset.dataset.reset = '';
    reset.textContent = '清空筛选';
    bar.append(status, reset);
    list.before(bar);

    const stars = new Map();
    const fav = Symbol('favorites');
    const buttons = new Map();
    let tag = null, catalog = [], visible = [], search = null, marked = null, ownsActive = false;
    let fullCatalog = false, disposed = false, skipped = new Set();
    const valid = () => !disposed && card.isConnected && card.matches(menuSelector) &&
      card.querySelector(listSelector) === list && bar.parentNode === card;
    const focus = el => el?.focus({ preventScroll: true });
    const moveIn = () => focus(search || buttons.get(tag) || buttons.get(fav) || visible[0]?.el);
    const active = () => visible.find(r => r.el === document.activeElement) ||
      visible.find(r => r.el.hasAttribute('data-highlighted')) || visible[0];
    function highlight() {


      const narrowed = tag !== null || search === field;
      const current = narrowed ? active()?.el : list.querySelector('[data-highlighted]');
      const next = narrowed && current && !current.hasAttribute('data-highlighted') ? current : null;
      if (marked !== next) {
        marked?.removeAttribute('data-hub-active');
        marked = next;
        marked?.setAttribute('data-hub-active', '');
      }
      if (search && (narrowed || ownsActive)) {
        if (current?.id) search.setAttribute('aria-activedescendant', current.id);
        else search.removeAttribute('aria-activedescendant');
      }
      ownsActive = !!search && narrowed;
    }
    function clear() {
      if (!valid()) return;
      tag = null;
      field.value = '';
      moveIn();
      if (search && search !== field && search.value && !search.readOnly) {

        search.parentElement.parentElement.querySelector('button')?.click();
      }
      update();
    }
    reset.onclick = clear;
    field.oninput = () => { list.scrollTop = 0; update(); };
    function renderTags() {
      const providers = new Map();
      let saved = 0;
      for (const row of catalog) {
        if (!providers.has(row.id)) providers.set(row.id, { name: row.p, count: 0 });
        providers.get(row.id).count++;
        if (favorites.has(row.key)) saved++;
      }

      const counts = new Map();
      if (providers.size > 1 || (catalog.length && favorites.size)) counts.set(fav, { name: '★ 收藏', count: saved });
      if (providers.size > 1) {
        counts.set(null, { name: '全部', count: catalog.length });
        for (const [id, entry] of providers) counts.set(id, entry);
      }
      if (!counts.has(tag)) tag = null;
      for (const [id, b] of buttons) if (!counts.has(id)) {
        buttons.delete(id);
        if (document.activeElement === b) moveIn();
        b.remove();
      }
      for (const [id, { name, count }] of counts) {
        let b = buttons.get(id);
        if (!b) {
          b = document.createElement('button');
          b.type = 'button';
          if (id === fav) b.dataset.fav = '';
          b.onclick = () => {
            if (!valid() || buttons.get(id) !== b) return;
            tag = tag === id ? null : id;
            list.scrollTop = 0;
            if (document.activeElement !== b) focus(search || b);
            update();
          };
          strip.append(b);
          buttons.set(id, b);
        }
        const label = `${name} ${id === fav && !ready ? '…' : count}`;
        if (b.textContent !== label) {
          b.textContent = label;
          b.title = `${label} · Alt+T 转到标签，Alt+S 收藏高亮模型`;
        }
        b.setAttribute('aria-pressed', String(tag === id));
      }
    }
    function renderStars(rows) {


      const kept = new Set();
      for (const row of rows) {
        const { el, key, p, m } = row;
        kept.add(el);
        let star = stars.get(el);
        if (!star) {
          star = document.createElement('button');
          star.type = 'button';
          star.className = 'sh-picker-star';
          star.tabIndex = -1;
          star.onmousedown = e => e.preventDefault();
          stars.set(el, star);
        }
        if (el.previousElementSibling !== star) el.before(star);
        const on = favorites.has(key);
        const title = `${on ? '取消收藏' : '加入收藏'}：${p} / ${m} (Alt+S)`;
        if (star.title !== title) star.title = title;
        star.setAttribute('aria-label', star.title);
        star.setAttribute('aria-pressed', String(on));
        star.onclick = () => { if (star.isConnected && valid() && visible.includes(row)) toggleFavorite(row); };
        if (star.disabled !== (!ready || el.disabled)) star.disabled = !ready || el.disabled;
        if (star.hidden !== el.hasAttribute('data-hub-skip')) star.hidden = !star.hidden;
        const mark = on ? '★' : '☆';
        if (star.textContent !== mark) star.textContent = mark;
      }
      for (const [el, star] of stars) if (!kept.has(el)) { star.remove(); stars.delete(el); }
    }
    function update() {
      if (!valid()) return;
      const native = card.querySelector('input[role="searchbox"]');
      if (features.search && !native) {
        if (field.getAttribute('aria-controls') !== list.id) field.setAttribute('aria-controls', list.id);
        if (!field.isConnected) bar.prepend(field);
        search = field;
      } else {
        search = native;
        if (document.activeElement === field) moveIn();
        field.remove();
        field.value = '';
      }
      const q = field.value.trim().toLowerCase();
      const rows = [];
      const sections = list.querySelectorAll(':scope > section[role="group"][aria-labelledby]');
      for (const group of sections) {
        const p = document.getElementById(group.getAttribute('aria-labelledby'))?.textContent.trim().slice(0, 200);
        if (!p) continue;
        for (const el of group.querySelectorAll(rowSelector)) {
          const label = el.querySelector('[data-model-id][data-provider-id]');
          const id = label?.dataset.providerId || p;
          const m = el.title.trim().slice(0, 200);
          rows.push({ el, group, id, p, m, key: favKey(p, m), modelId: label?.dataset.modelId });
        }
      }



      if (!native?.value) fullCatalog = rows.length > 0;
      if (!native?.value || !fullCatalog) catalog = rows.map(({ id, p, key }) => ({ id, p, key }));
      if (features.tags) renderTags();
      const groups = new Set(), hiddenRows = new Set();
      visible = [];
      for (const r of rows) {
        const hit = !list.hidden && !r.group.hidden && !r.el.hidden &&
          (tag === null || (tag === fav ? favorites.has(r.key) : tag === r.id)) &&
          (!q || [r.p, r.m, r.el.textContent, r.id, r.modelId && `${r.id}/${r.modelId}`].join(' ').toLowerCase().includes(q));
        if (!hit && r.el.contains(document.activeElement)) moveIn();
        if (!hit) hiddenRows.add(r.el);
        else {
          groups.add(r.group);
          if (!r.el.disabled) visible.push(r);
        }
      }
      if (tag || q) for (const group of sections) if (!groups.has(group)) hiddenRows.add(group);

      for (const el of skipped) if (!hiddenRows.has(el)) el.removeAttribute('data-hub-skip');
      for (const el of hiddenRows) el.toggleAttribute('data-hub-skip', true);
      skipped = hiddenRows;
      if (features.tags) renderStars(rows);
      highlight();
      const empty = !groups.size && !!(tag || q) && !list.hidden;
      let msg = note;
      if (empty) {
        msg = '没有符合筛选条件的模型';
        if (tag === fav && !favorites.size) msg = ready ? '还没有收藏，点模型旁的 ☆ 添加' : '正在读取收藏…';
        else if (tag === fav && !search?.value) msg = `当前列表中找不到已收藏的 ${favorites.size} 个模型`;
      }
      if (status.textContent !== msg) status.textContent = msg;
      if (!empty && document.activeElement === reset) moveIn();
      if (reset.hidden !== !empty) reset.hidden = !empty;
      const hidden = !bar.contains(field) && !buttons.size && !msg && !empty;
      if (bar.hidden !== hidden) bar.hidden = hidden;
    }

    function pointer() { list.removeAttribute('data-hub-keys'); }
    function keydown(e) {
      if (e.isComposing || e.keyCode === 229 || e.defaultPrevented || !valid()) return;
      if (features.tags) list.toggleAttribute('data-hub-keys', true);
      const key = e.key, onTag = strip.contains(e.target);
      const consume = () => { e.preventDefault(); e.stopPropagation(); };
      if (e.altKey && !e.ctrlKey && !e.metaKey && features.tags) {
        if (key.toLowerCase() === 's') { consume(); if (!e.repeat) toggleFavorite(active()); return; }
        if (key.toLowerCase() === 't' && buttons.size) { consume(); (buttons.get(tag) || buttons.get(fav)).focus(); return; }
      }
      if ((e.ctrlKey || e.metaKey) && key.toLowerCase() === 'f' && search && features.search) {
        consume(); search.select(); search.focus(); return;
      }
      if ((e.altKey || e.ctrlKey || e.metaKey) && key !== 'Enter') return;
      if (key === 'Escape' && (tag || field.value)) {
        consume(); tag = null; field.value = ''; moveIn(); update(); return;
      }
      if (onTag && (key === 'ArrowLeft' || key === 'ArrowRight')) {
        consume();
        const tags = [...buttons.values()];
        tags[(tags.indexOf(e.target) + (key === 'ArrowLeft' ? -1 : 1) + tags.length) % tags.length]?.focus();
        return;
      }
      if (key === 'Tab' && !e.shiftKey && (onTag || e.target === search) && !reset.hidden) {
        consume(); reset.focus(); return;
      }
      if (onTag && key === 'Tab' && !e.shiftKey) {
        const target = search || active()?.el;
        if (target) { consume(); focus(target); }
        return;
      }
      if (!onTag && !tag && search !== field) return;
      if (key === 'ArrowDown' || key === 'ArrowUp') {
        consume();
        if (!visible.length) return;
        const i = onTag ? (key === 'ArrowUp' ? 0 : -1) : visible.indexOf(active());
        const next = visible[(i + (key === 'ArrowUp' ? -1 : 1) + visible.length) % visible.length].el;

        focus(next);
        if (search) focus(search);
        next.scrollIntoView({ block: 'nearest' });
      } else if ((e.target === search || e.target.matches(rowSelector)) &&
        (key === 'Enter' || (key === 'Tab' && !e.shiftKey))) {
        consume(); active()?.el.click();
      }
    }
    card.addEventListener('keydown', keydown, true);
    card.addEventListener('pointermove', pointer);
    card.addEventListener('pointerdown', pointer);
    const watch = new MutationObserver(changes => {
      if (!valid()) { scan(); return; }
      if (changes.every(c => c.attributeName === 'data-highlighted')) { highlight(); return; }
      if (changes.every(c => bar.contains(c.target) || c.target.closest?.('.sh-picker-star') ||
        (c.type === 'childList' && [...c.addedNodes, ...c.removedNodes].every(n => n.matches?.('.sh-picker-star'))))) return;
      if (window.__dshModelSearchInstalled || card.querySelector('.dsh-ms-bar')) { stop(); return; }
      update();
    });
    watch.observe(card, { childList: true, subtree: true, characterData: true, attributes: true,
      attributeFilter: ['data-highlighted', 'data-provider-id', 'data-model-id', 'value', 'title', 'disabled', 'hidden',
        'role', 'id', 'aria-labelledby'] });
    update();
    return { valid, update, dispose() {
      disposed = true;
      watch.disconnect();
      card.removeEventListener('keydown', keydown, true);
      card.removeEventListener('pointermove', pointer);
      card.removeEventListener('pointerdown', pointer);
      pointer();
      for (const star of stars.values()) star.remove();
      for (const el of skipped) el.removeAttribute('data-hub-skip');
      tag = null;
      search = card.querySelector('input[role="searchbox"]');
      highlight();
      if (bar.contains(document.activeElement)) focus(search || active()?.el || list.querySelector(rowSelector + ':not(:disabled)'));
      bar.remove();
    } };
  }

  function scan() {
    if (ended) return;
    if (legacy()) { stop(); return; }
    for (const [card, view] of menus) {
      if (!view.valid()) {
        view.dispose(); menus.delete(card);
      }
    }
    for (const card of document.querySelectorAll(menuSelector)) {
      const list = card.querySelector(listSelector);
      if (list && !menus.has(card) && !card.querySelector('.sh-picker')) menus.set(card, attach(card, list));
    }
  }

  const portal = '[data-model-menu],.dsh-ms-bar';
  const hasPortal = n => n.matches?.(portal) || (n.childElementCount && n.querySelector(portal));
  const observer = new MutationObserver(changes => {
    if (changes.some(c => c.attributeName === 'data-model-menu' || c.target.matches?.('[data-model-menu]') ||
      (c.type === 'attributes' && c.target.parentElement?.matches('[data-model-menu]')) ||
      [...c.addedNodes, ...c.removedNodes].some(hasPortal))) scan();
  });
  function stop() {
    ended = true;
    observer.disconnect();
    for (const view of menus.values()) view.dispose();
    menus.clear();
    css.remove();
  }
  observer.observe(document.documentElement, { subtree: true, childList: true, attributeFilter: ['data-model-menu', 'role', 'id'] });
  scan();
  if (features.tags) initFavorites();
  return stop;
}



function mountToolbar(ctx, api) {
  const React=require('react'), h=React.createElement, slot='conversation.input.right'
  let entries=[]
  const listeners=new Set()
  const changed=()=>{for(const fn of listeners)fn()}
  const subscribe=fn=>{listeners.add(fn);return ()=>listeners.delete(fn)}
  const read=()=>entries
  const compactMode=()=>!!api.get().features.singleEntry
  function register(meta,Component) {
    if(meta.name!==slot || entries.some(e=>e.id===meta.id))throw Error('重复或无效的中枢入口')
    const entry={...meta,Component}
    entries=[...entries,entry].sort((a,b)=>a.order-b.order)
    changed()
    return ()=>{entries=entries.filter(e=>e!==entry);changed()}
  }
  function Toolbar(props) {
    const items=React.useSyncExternalStore(subscribe,read)
    const compact=React.useSyncExternalStore(api.subscribe,compactMode)
    const [expanded,setExpanded]=React.useState(false)
    const trigger=React.useRef(null), list=React.useRef(null), initial=React.useRef(0)
    const id=React.useId()
    const open=compact && expanded && items.length>0
    const buttons=()=>[...list.current.querySelectorAll('[role=menuitem]:enabled')]
    const restore=()=>trigger.current?.focus({preventScroll:true})
    const show=index=>{initial.current=index;setExpanded(true)}
    React.useLayoutEffect(()=>{setExpanded(false)},[props.sessionId,compact,items])
    React.useLayoutEffect(()=>{
      if(!open)return
      const menu=list.current,anchor=trigger.current
      const place=()=>{
        const r=anchor.getBoundingClientRect(), vw=window.innerWidth, vh=window.innerHeight
        const above=r.top-16,below=vh-r.bottom-16,up=above>=menu.scrollHeight+2 || above>=below
        const available=Math.max(above,below)
        menu.style.maxHeight=Math.max(0,available<120?vh-16:(up?above:below))+'px'
        menu.style.left=Math.max(8,Math.min(vw-menu.offsetWidth-8,r.right-menu.offsetWidth))+'px'
        menu.style.top=Math.max(8,Math.min(vh-menu.offsetHeight-8,up?r.top-menu.offsetHeight-8:r.bottom+8))+'px'
      }

      if(menu.showPopover){menu.setAttribute('popover','manual');menu.showPopover()}
      place()
      const target=initial.current===null?menu:buttons().at(initial.current)
      target?.focus({preventScroll:true})
      const outside=e=>{if(!menu.contains(e.target)&&!anchor.contains(e.target))setExpanded(false)}
      const controller=new AbortController(), options={capture:true,signal:controller.signal}
      document.addEventListener('pointerdown',outside,options)
      document.addEventListener('focusin',outside,options)
      window.addEventListener('resize',place,options)
      document.addEventListener('scroll',place,options)
      const observer=new ResizeObserver(place)
      observer.observe(anchor);observer.observe(menu)
      return ()=>{
        observer.disconnect();controller.abort()
        if(menu.hidePopover && menu.matches(':popover-open'))menu.hidePopover()
        menu.removeAttribute('popover')
        for(const key of ['top','left','maxHeight'])menu.style[key]=''
      }
    },[open])
    if(!items.length)return null
    function navigate(e) {
      if(!open || !list.current.contains(e.target))return
      if(e.key==='Tab'){setExpanded(false);return}
      const nodes=buttons(),n=nodes.length,i=nodes.indexOf(document.activeElement)
      if(!n || !['Escape','Home','End','ArrowDown','ArrowUp'].includes(e.key))return
      e.preventDefault();e.stopPropagation()
      if(e.key==='Escape'){setExpanded(false);restore();return}
      nodes[e.key==='Home'?0:e.key==='End'?n-1:e.key==='ArrowDown'?(i+1)%n:i<0?n-1:(i+n-1)%n].focus()
    }
    return h('div',{className:'sh-toolbar','data-compact':compact?'1':'0'},
      compact && h('button',{className:'sh-launch',ref:trigger,type:'button',title:'会话中枢',
        'aria-haspopup':'menu','aria-expanded':open,'aria-controls':id,
        onClick:e=>open?setExpanded(false):show(e.detail?null:0),
        onKeyDown:e=>{if(['ArrowDown','ArrowUp'].includes(e.key)){e.preventDefault();show(e.key==='ArrowDown'?0:-1)}}},
        h('svg',{width:16,height:16,viewBox:'0 0 16 16',fill:'none',stroke:'currentColor',strokeWidth:1.35,'aria-hidden':true},
          [2,9].flatMap(x=>[2,9].map(y=>h('rect',{key:x+':'+y,x,y,width:5,height:5,rx:1.4})))),
        h('span',null,'会话中枢')),
      h('div',{key:'entries',id,ref:list,className:'sh-entries',hidden:compact&&!open,
        role:compact?'menu':'group',tabIndex:compact?-1:undefined,'aria-label':'会话中枢',onKeyDown:navigate,
        onClickCapture:e=>{
          if(!open || !list.current.contains(e.target) || !e.target.closest('[role=menuitem]'))return
          restore();setExpanded(false)
        }},items.map(({id,Component})=>h(Component,{...props,key:id,hubAnchor:compact?trigger:null}))))
  }
  const dispose=ctx.slots.inject(slot,()=>ctx.slots.register({name:slot,id:'dsh-session-hub-bar',order:100,label:'会话中枢',locale:'dsh-session-hub-prompts'},Toolbar))
  return {register,dispose:()=>{listeners.clear();dispose?.()}}
}

function activateHub(ctx) {
  const stop = new AbortController(), listeners = new Set(), mounted = new Map()
  let pickerOff, pickerMode = '', closed = false, retry, pending = Promise.resolve()
  let state = {features:{}, report:null, conflicts:{}, errors:{}, loading:true}
  const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('dsh-session-hub:refresh') : null
  const warn = (key,error) => console.warn('[dsh-session-hub]',key,error?.message || '加载失败')
  const notify = () => {
    for (const fn of listeners) try { fn(state) } catch (error) { warn('settings',error) }
  }
  async function sync(next) {
    const {features,conflicts,errors}=next
    const enabled = k => !!features[k] && !conflicts[k] && !errors[k]
    for (const [k,factory] of Object.entries(factories)) {
      if (closed) return
      try {
        if (!enabled(k)) {
          const old = mounted.get(k)
          if (old) { mounted.delete(k); await old.dispose() }
        } else if (!mounted.has(k)) {
          const mod = factory(require,sheets[k],toolbar.register)
          const fiber = ctx.plugin({name:`dsh-session-hub-${k}`,inject:mod.inject,apply:child=>mod.apply(child)})
          mounted.set(k,fiber)
          await fiber
        }
      } catch(error) {
        warn(k,error)
        const old = mounted.get(k)
        mounted.delete(k)
        try { await old?.dispose() } catch(e) {warn(k,e)}
        errors[k]='界面注册失败，请刷新后重试。'
      }
    }
    if (closed) return
    const flags = {search:enabled('search'),tags:enabled('tags')}
    const mode = JSON.stringify(flags)
    if (mode!==pickerMode) {
      try {
        pickerOff?.(); pickerOff=undefined
        if (flags.search || flags.tags) pickerOff=mountPicker(ctx,flags)
        pickerMode=mode
      } catch(error) {
        pickerMode=''; warn('picker',error)
        for (const k of ['search','tags']) if(flags[k]) errors[k]='模型菜单挂载失败，请刷新后重试。'
      }
    }
    state = next
    notify()
  }

  function update(change) {
    const operation = pending.then(async()=>{
      if (closed) return
      const res = await fetch('/dsh-session-hub/'+(change?'settings':'state'),{
        method:change?'POST':'GET', credentials:'same-origin', cache:'no-store',
        ...(change ? {headers:{'Content-Type':'application/json'},body:JSON.stringify(change)} : {}),
        signal:AbortSignal.any([stop.signal,AbortSignal.timeout(12000)])
      })
      const next = await res.json()
      if (!res.ok || !next.ok || !next.features) throw Error(next.error||'未能连接会话中枢')
      if (closed) return
      clearTimeout(retry)
      await sync(next)
      if (change && !closed) channel?.postMessage('refresh')
      return state
    })
    pending = operation.catch(()=>{})
    return operation
  }
  const api = {
    get:()=>state, set:(key,enabled)=>update({key,enabled}), refresh:()=>update(),
    subscribe(fn){listeners.add(fn); return ()=>listeners.delete(fn)}
  }
  const refresh = ()=>update().catch(error=>{
    if (closed) return
    warn('refresh',error)
    if (state.loading) {
      state={...state,errors:Object.fromEntries(['gate','prompts','presets','router','search','tags'].map(k=>[k,'暂时无法连接宿主，正在重试。']))}
      notify()
    }
    clearTimeout(retry); retry=setTimeout(refresh,8000)
  })
  const theme = document.createElement('style')
  theme.dataset.plugin='dsh-session-hub'
  theme.textContent=sheets.theme
  document.head.append(theme)
  let off,toolbar
  try {
    toolbar=mountToolbar(ctx,api)
    off=mountSettings(ctx,api)
  } catch(error) { toolbar?.dispose(); theme.remove(); channel?.close(); throw error }
  if (channel) channel.onmessage=refresh
  window.addEventListener('focus',refresh,{signal:stop.signal})
  refresh()
  return async()=>{
    closed=true; clearTimeout(retry); stop.abort(); channel?.close(); listeners.clear()
    off?.(); toolbar.dispose(); pickerOff?.(); theme.remove()
    await pending
    for (const fiber of mounted.values()) try { await fiber.dispose() } catch(e) {warn('dispose',e)}
    mounted.clear()
  }
}

return {inject:['slots'],apply:activateHub};}});})();
