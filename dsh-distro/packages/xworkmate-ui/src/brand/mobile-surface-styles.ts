/**
 * Cloud-Web mobile UI/UX polish stylesheet.
 *
 * HARD ISOLATION CONTRACT:
 * Every single CSS rule in this file MUST be scoped under
 * `html[data-xw-surface="cloud-web"]` AND `@media (max-width: 768px)` (or
 * `@media (pointer: coarse)` nested/paired with `html[data-xw-surface="cloud-web"]`),
 * so Desktop shells (`XWorkmate.app`, `127.0.0.1`, `localhost`, `[::1]`,
 * `data-platform="darwin"|"win32"|"linux"`) receive zero visual or layout changes.
 */
export const CLOUD_WEB_MOBILE_CSS = `
@media (max-width: 768px) {
  /* 1. Viewport, Safe Area & Horizontal Overflow Guard */
  html[data-xw-surface="cloud-web"],
  html[data-xw-surface="cloud-web"] body {
    width: 100%;
    max-width: 100vw;
    min-height: 100dvh;
    overflow-x: clip;
    -webkit-text-size-adjust: 100%;
  }

  html[data-xw-surface="cloud-web"] [data-sidebar-drawer] {
    height: 100dvh;
    max-height: 100dvh;
    max-width: 100vw;
    overflow-x: clip;
    --dsh-frame-top-clearance: max(env(safe-area-inset-top, 0px), 0px);
    --dsh-frame-leading-clearance: 52px;
  }

  /* 2. Sidebar Drawer Width, Touch Targets & Non-Overlapping Toggle */
  html[data-xw-surface="cloud-web"] [data-sidebar-drawer] > [class*="_sidebarCol"],
  html[data-xw-surface="cloud-web"] [data-sidebar-drawer] [class*="_sidebarCol"] {
    width: min(85vw, 320px) !important;
    max-width: min(85vw, 320px) !important;
    height: 100dvh;
    padding-top: env(safe-area-inset-top, 0px);
    padding-bottom: env(safe-area-inset-bottom, 0px);
    box-sizing: border-box;
  }

  html[data-xw-surface="cloud-web"] [data-sidebar-drawer][data-sidebar-collapsed] [class*="_leadingSeat"] {
    top: max(8px, env(safe-area-inset-top, 0px)) !important;
    left: max(8px, env(safe-area-inset-left, 0px)) !important;
    z-index: 75;
  }

  html[data-xw-surface="cloud-web"] [data-sidebar-drawer]:not([data-sidebar-collapsed]) [class*="_leadingSeat"] {
    opacity: 0;
    pointer-events: none;
  }

  html[data-xw-surface="cloud-web"] [data-sidebar-opener],
  html[data-xw-surface="cloud-web"] [data-sidebar-toggle] {
    min-width: 40px;
    min-height: 40px;
    touch-action: manipulation;
  }

  html[data-xw-surface="cloud-web"] [data-sidebar-drawer] [class*="_sidebarCol"] [class*="_iconButton"] {
    min-width: 32px;
    min-height: 32px;
    flex-shrink: 0;
    touch-action: manipulation;
  }

  html[data-xw-surface="cloud-web"] [data-sidebar-drawer] [class*="_panelRow"] {
    min-height: 40px;
    touch-action: manipulation;
  }

  html[data-xw-surface="cloud-web"] [data-conversation-header-leading],
  html[data-xw-surface="cloud-web"] [data-conversation-header-corner] {
    gap: 4px;
    min-width: 0;
  }

  html[data-xw-surface="cloud-web"] [data-sidebar-drawer] [data-global-panel] {
    padding-top: calc(max(52px, env(safe-area-inset-top, 0px) + 48px));
    padding-bottom: env(safe-area-inset-bottom, 0px);
    box-sizing: border-box;
    max-width: 100vw;
    overflow-x: clip;
  }

  /* 3. Compact Hero & Composer Above-the-Fold + Safe-Area Bottom */
  html[data-xw-surface="cloud-web"] [data-content-phase="hero"] {
    padding-inline: 12px;
    padding-top: max(12px, env(safe-area-inset-top, 0px));
    box-sizing: border-box;
  }

  html[data-xw-surface="cloud-web"] [data-content-phase="hero"] .xw-hero-identity {
    gap: 8px;
    font-size: 18px;
    line-height: 1.3;
    flex-wrap: wrap;
    justify-content: center;
    text-align: center;
  }

  html[data-xw-surface="cloud-web"] [data-composer-dock] {
    padding-inline: 10px;
    padding-bottom: max(10px, env(safe-area-inset-bottom, 0px));
    box-sizing: border-box;
    max-width: 100%;
  }

  html[data-xw-surface="cloud-web"] [data-composer-card] {
    width: 100%;
    max-width: 100%;
    box-sizing: border-box;
    border-radius: 14px;
  }

  html[data-xw-surface="cloud-web"] [data-composer-input],
  html[data-xw-surface="cloud-web"] [data-composer-card] [contenteditable="true"],
  html[data-xw-surface="cloud-web"] [data-composer-card] textarea {
    font-size: max(16px, 1rem) !important;
    line-height: 1.45;
  }

  /* Prevent iOS Safari auto-zoom on form controls */
  html[data-xw-surface="cloud-web"] input:not([type="checkbox"]):not([type="radio"]):not([type="range"]),
  html[data-xw-surface="cloud-web"] textarea,
  html[data-xw-surface="cloud-web"] select {
    font-size: max(16px, 1rem) !important;
  }

  /* Constrain Model Picker & Popovers Inside Mobile Viewport */
  html[data-xw-surface="cloud-web"] [data-model-menu],
  html[data-xw-surface="cloud-web"] .xw-popover-panel {
    max-width: calc(100vw - 24px) !important;
    box-sizing: border-box;
  }

  html[data-xw-surface="cloud-web"] [data-model-menu] {
    max-height: min(68dvh, 460px);
    overflow-y: auto;
    overscroll-behavior: contain;
  }

  html[data-xw-surface="cloud-web"] [data-model-menu-pane] {
    min-height: 40px;
  }

  html[data-xw-surface="cloud-web"] [data-conversation-scroll],
  html[data-xw-surface="cloud-web"] [data-conversation-content] {
    max-width: 100%;
    overflow-x: clip;
    padding-inline: 10px;
    box-sizing: border-box;
  }

  /* 4. Chat Bubble Wrapping, Markdown Tables & Code Blocks */
  html[data-xw-surface="cloud-web"] [data-message-bubble],
  html[data-xw-surface="cloud-web"] [data-chat-flow],
  html[data-xw-surface="cloud-web"] [data-chat-turn] {
    min-width: 0;
    max-width: 100%;
    overflow-wrap: anywhere;
    word-break: break-word;
  }

  html[data-xw-surface="cloud-web"] [data-message-bubble] a,
  html[data-xw-surface="cloud-web"] [data-message-bubble] code:not(pre code),
  html[data-xw-surface="cloud-web"] [data-chat-flow] a,
  html[data-xw-surface="cloud-web"] [data-chat-flow] code:not(pre code) {
    overflow-wrap: anywhere;
    word-break: break-word;
  }

  html[data-xw-surface="cloud-web"] [data-message-bubble] pre,
  html[data-xw-surface="cloud-web"] [data-chat-flow] pre {
    max-width: 100%;
    overflow-x: auto;
    -webkit-overflow-scrolling: touch;
    box-sizing: border-box;
  }

  html[data-xw-surface="cloud-web"] [data-message-bubble] table,
  html[data-xw-surface="cloud-web"] [data-chat-flow] table {
    display: block;
    max-width: 100%;
    overflow-x: auto;
    -webkit-overflow-scrolling: touch;
    border-collapse: collapse;
  }

  html[data-xw-surface="cloud-web"] [data-message-bubble] img,
  html[data-xw-surface="cloud-web"] [data-chat-flow] img {
    max-width: 100%;
    height: auto;
  }

  /* 5. Horizontal Touch-Scroll Strips */
  html[data-xw-surface="cloud-web"] .xw-catalog-filters,
  html[data-xw-surface="cloud-web"] .xw-carousel-tabs,
  html[data-xw-surface="cloud-web"] .xw-about-filters,
  html[data-xw-surface="cloud-web"] .xw-catalog-header-actions,
  html[data-xw-surface="cloud-web"] .xw-detail-hero-actions,
  html[data-xw-surface="cloud-web"] .xw-detail-export-group {
    flex-wrap: nowrap;
    max-width: 100%;
    overflow-x: auto;
    -webkit-overflow-scrolling: touch;
    scrollbar-width: none;
    padding-bottom: 2px;
  }

  html[data-xw-surface="cloud-web"] .xw-catalog-filters::-webkit-scrollbar,
  html[data-xw-surface="cloud-web"] .xw-carousel-tabs::-webkit-scrollbar,
  html[data-xw-surface="cloud-web"] .xw-about-filters::-webkit-scrollbar,
  html[data-xw-surface="cloud-web"] .xw-catalog-header-actions::-webkit-scrollbar,
  html[data-xw-surface="cloud-web"] .xw-detail-hero-actions::-webkit-scrollbar,
  html[data-xw-surface="cloud-web"] .xw-detail-export-group::-webkit-scrollbar {
    display: none;
  }

  html[data-xw-surface="cloud-web"] :is(
    .xw-catalog-filters > *,
    .xw-carousel-tabs > *,
    .xw-about-filters > *,
    .xw-catalog-header-actions > *,
    .xw-detail-hero-actions > *,
    .xw-detail-export-group > *
  ) {
    flex: 0 0 auto;
    white-space: nowrap;
  }

  /* 6. Single-Column Responsive Layouts (Bot Team, Scenario Detail, Theme Studio, About) */
  html[data-xw-surface="cloud-web"] .xw-bot-team-panel {
    padding: calc(12px + max(env(safe-area-inset-top, 0px), var(--dsh-frame-top-clearance, 0px))) 12px max(24px, env(safe-area-inset-bottom, 0px));
    max-width: 100vw;
    overflow-x: clip;
  }

  html[data-xw-surface="cloud-web"] .xw-panel-card,
  html[data-xw-surface="cloud-web"] .xw-detail-hero-content {
    padding: 14px;
  }

  html[data-xw-surface="cloud-web"] .xw-catalog-grid,
  html[data-xw-surface="cloud-web"] .xw-catalog-slot-grid,
  html[data-xw-surface="cloud-web"] .xw-bot-team-cards-grid,
  html[data-xw-surface="cloud-web"] .xw-config-dims-grid,
  html[data-xw-surface="cloud-web"] .xw-starter-grid,
  html[data-xw-surface="cloud-web"] .xw-theme-grid {
    grid-template-columns: minmax(0, 1fr);
  }

  html[data-xw-surface="cloud-web"] .xw-catalog-toolbar,
  html[data-xw-surface="cloud-web"] .xw-about-toolbar,
  html[data-xw-surface="cloud-web"] .xw-about-hero-top,
  html[data-xw-surface="cloud-web"] .xw-detail-topbar,
  html[data-xw-surface="cloud-web"] .xw-detail-export-bar {
    flex-direction: column;
    align-items: stretch;
  }

  html[data-xw-surface="cloud-web"] .xw-catalog-search,
  html[data-xw-surface="cloud-web"] .xw-about-search,
  html[data-xw-surface="cloud-web"] .xw-theme-search {
    flex: 0 0 auto;
    width: 100%;
    max-width: none;
    min-width: 0;
    height: 40px;
    min-height: 40px;
    box-sizing: border-box;
  }

  html[data-xw-surface="cloud-web"] .xw-theme-studio,
  html[data-xw-surface="cloud-web"] .xw-about-hero {
    padding: 14px 12px;
  }

  html[data-xw-surface="cloud-web"] .xw-about-page {
    padding-bottom: max(20px, env(safe-area-inset-bottom, 0px));
    max-width: 100%;
    overflow-x: clip;
  }

  /* 7. Mobile Touch Target Sizing (>=40px) */
  html[data-xw-surface="cloud-web"] :is(
    .xw-chip-btn,
    .xw-filter-pill,
    .xw-frosted-btn,
    .xw-scenario-btn-primary,
    .xw-carousel-tab,
    .xw-carousel-nav-btn,
    .xw-inspiration-toggle-btn,
    .xw-home-mini-btn,
    .xw-home-tab-btn,
    .xw-home-primary-btn,
    .xw-about-pill,
    .xw-nav-item,
    .xw-session-terminal,
    .xw-submit-btn
  ) {
    min-height: 40px;
    touch-action: manipulation;
  }

  html[data-xw-surface="cloud-web"] .xw-carousel-nav-btn,
  html[data-xw-surface="cloud-web"] .xw-icon-button {
    min-width: 40px;
    min-height: 40px;
  }

  html[data-xw-surface="cloud-web"] .xw-inspiration-host {
    max-width: 100%;
    padding-inline: 10px;
  }

  html[data-xw-surface="cloud-web"] .xw-inspiration-header {
    gap: 6px;
  }

  html[data-xw-surface="cloud-web"] .xw-inspiration-header-right,
  html[data-xw-surface="cloud-web"] .xw-home-microbar {
    display: flex;
    flex-wrap: nowrap;
    max-width: 100%;
    overflow-x: auto;
    -webkit-overflow-scrolling: touch;
    scrollbar-width: none;
    gap: 6px;
  }

  html[data-xw-surface="cloud-web"] .xw-inspiration-header-right::-webkit-scrollbar,
  html[data-xw-surface="cloud-web"] .xw-home-microbar::-webkit-scrollbar {
    display: none;
  }

  html[data-xw-surface="cloud-web"] .xw-carousel-nav {
    flex-wrap: nowrap;
    flex: 0 0 auto;
    gap: 4px;
  }

  html[data-xw-surface="cloud-web"] :is(.xw-inspiration-header-right > *, .xw-home-microbar > *) {
    flex: 0 0 auto;
    white-space: nowrap;
  }

  html[data-xw-surface="cloud-web"] .xw-inspiration-header-right :is(.xw-carousel-nav-btn, .xw-home-mini-btn, .xw-inspiration-toggle-btn) {
    min-height: 36px;
    padding-inline: 8px;
  }

  html[data-xw-surface="cloud-web"] .xw-inspiration-header-right .xw-carousel-nav-btn {
    min-width: 34px;
    padding-inline: 0;
  }

  html[data-xw-surface="cloud-web"] .xw-inspiration-footer {
    flex-direction: column;
    align-items: stretch;
    gap: 8px;
  }

  html[data-xw-surface="cloud-web"] .xw-home-hero-controls {
    margin-left: 0;
    width: 100%;
  }

  html[data-xw-surface="cloud-web"] .xw-home-microbar {
    justify-content: flex-start;
  }

  html[data-xw-surface="cloud-web"] .xw-attached-scenario-bar {
    max-width: 100%;
    padding: 8px 10px;
  }

  /* 8. Ensure Bottom Controls Clear Safe Area */
  html[data-xw-surface="cloud-web"] [data-shell-bottom] {
    padding-bottom: env(safe-area-inset-bottom, 0px);
  }
}

@media (pointer: coarse) {
  html[data-xw-surface="cloud-web"] :is(
    [data-sidebar-opener],
    [data-sidebar-toggle],
    .xw-chip-btn,
    .xw-filter-pill,
    .xw-about-pill,
    .xw-carousel-tab
  ) {
    min-height: 40px;
    touch-action: manipulation;
  }
}
`
