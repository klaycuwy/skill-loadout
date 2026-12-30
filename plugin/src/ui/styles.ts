export const PANEL_STYLES = /* css */ `
:root {
  /* Used as small text, also on its own tint: at least 4.5:1 there (checked in panel.test.ts). */
  --ss-warning: #a14606;
  --ss-on-warning: #fff;
  --ss-warning-bg: rgba(217, 119, 6, 0.11);
  --ss-warning-border: rgba(217, 119, 6, 0.34);
  --ss-success: #16a34a;
  --ss-success-bg: rgba(22, 163, 74, 0.1);
  --ss-success-border: rgba(22, 163, 74, 0.32);
  --ss-danger: var(--orca-destructive, #dc2626);
  --ss-danger-bg: color-mix(in srgb, var(--orca-destructive, #dc2626) 11%, transparent);
  --ss-danger-border: color-mix(in srgb, var(--orca-destructive, #dc2626) 36%, transparent);
  --ss-primary-soft: color-mix(in srgb, var(--orca-primary, #3b82f6) 14%, transparent);
  --ss-primary-border: color-mix(in srgb, var(--orca-primary, #3b82f6) 36%, transparent);
  --ss-radius: var(--orca-radius, 8px);
  --ss-ok: #16a34a;
  --ss-hover: color-mix(in srgb, var(--orca-foreground) 5%, transparent);
  --ss-hairline: color-mix(in srgb, var(--orca-border) 80%, transparent);
  --ss-ease: cubic-bezier(0.2, 0, 0, 1);
  --ss-radius-sm: calc(var(--ss-radius) - 2px);
}

/* Keep global coverage in a separate row from the workspace switches. */
.global-coverage {
  display: flex;
  gap: 6px;
  align-items: center;
  flex-wrap: wrap;
  color: var(--orca-muted-foreground);
}
.local-banner, .local-item {
  display: flex;
  gap: 8px;
  align-items: flex-start;
  padding: 9px;
  border: 1px solid var(--ss-hairline);
  border-radius: var(--ss-radius);
  margin-bottom: 7px;
}
.local-banner { background: var(--ss-primary-soft); border-color: var(--ss-primary-border); }
.local-banner > div, .local-item > div { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.local-banner small, .local-item small { display: block; margin-top: 4px; opacity: .85; }
.local-view .install-row { justify-content: space-between; }
.local-view h4 { margin: 10px 0 6px; }
.local-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font: 11px monospace;
  padding: 4px 6px;
  margin: 5px 4px 0 0;
  border-radius: var(--ss-radius-sm);
  background: var(--ss-primary-soft);
  color: inherit;
  max-width: 100%;
  overflow-wrap: anywhere;
  border: 1px solid transparent;
}
.local-chip img { flex: none; }
.local-chip span { min-width: 0; }
.local-chip:enabled { cursor: pointer; border-color: var(--ss-primary-border); }
.local-chip:disabled { opacity: 1; }
.local-warning { color: var(--ss-warning); }
.local-muted { opacity: .65; }

html.dark {
  --ss-warning: #f59e0b;
  --ss-on-warning: #111;
  --ss-warning-bg: rgba(245, 158, 11, 0.12);
  --ss-warning-border: rgba(245, 158, 11, 0.32);
  --ss-success: #34d399;
  --ss-success-bg: rgba(52, 211, 153, 0.11);
  --ss-success-border: rgba(52, 211, 153, 0.3);
  --ss-primary-soft: color-mix(in srgb, var(--orca-primary, #60a5fa) 16%, transparent);
  --ss-primary-border: color-mix(in srgb, var(--orca-primary, #60a5fa) 40%, transparent);
  --ss-ok: #34d399;
  --ss-hover: color-mix(in srgb, var(--orca-foreground) 6%, transparent);
}

*, *::before, *::after {
  box-sizing: border-box;
}

html {
  scrollbar-gutter: stable;
  scrollbar-width: thin;
  scrollbar-color: color-mix(in srgb, var(--orca-foreground) 22%, transparent) transparent;
}

html, body {
  margin: 0;
  padding: 0;
  background: var(--orca-background);
  color: var(--orca-foreground);
  font-family: var(--orca-font-sans, -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif);
  font-size: 13px;
  line-height: 1.45;
  -webkit-font-smoothing: antialiased;
}

button, input {
  font: inherit;
  color: inherit;
}

button {
  cursor: pointer;
}

button:disabled {
  cursor: not-allowed;
  opacity: 0.48;
}

button:focus-visible, input:focus-visible {
  outline: 2px solid var(--orca-ring, var(--orca-primary));
  outline-offset: 1px;
}

.icon {
  display: block;
  flex-shrink: 0;
}

.panel {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 14px 12px 12px;
  min-height: 100vh;
}

/* Header */
.panel-header {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.header-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.panel-title {
  margin: 0;
  font-size: 14px;
  font-weight: 650;
  letter-spacing: -0.015em;
  line-height: 1.2;
  color: var(--orca-foreground);
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.brand {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.brand-mark {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  flex-shrink: 0;
  border-radius: 7px;
  /* Orca's own app icon: a black tile with a silver glyph and a soft top highlight. */
  color: #ececec;
  background: linear-gradient(180deg, #3a3a3a 0%, #161616 48%, #050505 100%);
  border: 1px solid rgba(255, 255, 255, 0.14);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.22), 0 1px 2px rgba(0, 0, 0, 0.3);
}

.header-actions {
  display: flex;
  align-items: center;
  gap: 3px;
  flex-shrink: 0;
}

.target-row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  padding: 6px 8px;
  border-radius: var(--ss-radius-sm);
  background: var(--ss-hover);
}

.target-label {
  font-size: 12px;
  color: var(--orca-muted-foreground);
  white-space: nowrap;
  flex-shrink: 0;
}

.target-label + .target-name {
  margin-left: -8px;
}

.target-name {
  font-size: 12px;
  font-weight: 600;
  color: var(--orca-foreground);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}

.location-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  margin-left: auto;
  min-width: 0;
  /* A server name can be long: 130px stay free for "Workspace:" and the start of the worktree name. */
  max-width: min(55%, calc(100% - 130px));
  font-size: 11px;
  color: var(--orca-muted-foreground);
  white-space: nowrap;
  flex-shrink: 1;
  font-variant-numeric: tabular-nums;
}

.location-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}

.location-chip--remote {
  color: var(--orca-muted-foreground);
}

.location-chip--local {
  color: var(--orca-muted-foreground);
  /* "This computer" is short and always shown in full; the worktree name gives way instead. */
  flex-shrink: 0;
  max-width: none;
}

.status-dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  flex-shrink: 0;
  background: var(--ss-ok);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--ss-ok) 22%, transparent);
}

/* Icon Buttons */
.icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: var(--ss-radius-sm);
  background: transparent;
  color: var(--orca-muted-foreground);
  transition: background-color 120ms ease, color 120ms ease, border-color 120ms ease, opacity 120ms ease;
}

.icon-btn:hover:not(:disabled) {
  background: var(--orca-accent);
  color: var(--orca-accent-foreground);
}

.icon-btn--sm {
  width: 22px;
  height: 22px;
}

.icon-btn--accent {
  background: var(--orca-primary);
  color: var(--orca-primary-foreground);
}

.icon-btn--accent:hover:not(:disabled) {
  filter: brightness(1.08);
  background: var(--orca-primary);
  color: var(--orca-primary-foreground);
}

.icon-btn--danger {
  color: var(--orca-muted-foreground);
}

.icon-btn--danger:hover:not(:disabled),
.icon-btn--danger:focus-visible {
  background: var(--ss-danger-bg);
  color: var(--ss-danger);
}

/* Spinner */
.spinner {
  display: inline-block;
  border: 2px solid color-mix(in srgb, currentColor 24%, transparent);
  border-top-color: currentColor;
  border-radius: 999px;
  animation: ss-spin 0.72s linear infinite;
  flex-shrink: 0;
}

.header-spinner {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  color: var(--orca-primary);
}

@keyframes ss-spin {
  to { transform: rotate(360deg); }
}

/* Category Grid */
.category-section {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.category-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.category-heading {
  font-size: 11px;
  font-weight: 600;
  color: var(--orca-muted-foreground);
  letter-spacing: 0.02em;
}

.cat-all-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border-radius: 6px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--orca-muted-foreground);
  font-size: 11px;
  font-weight: 500;
  line-height: 1.4;
  transition: background-color 140ms var(--ss-ease), border-color 140ms var(--ss-ease), color 140ms var(--ss-ease);
}

.cat-all-btn:hover:not(:disabled) {
  background: var(--ss-hover);
  color: var(--orca-foreground);
}

.cat-all-btn--active {
  background: var(--ss-primary-soft);
  border-color: var(--ss-primary-border);
  color: var(--orca-foreground);
}

.cat-all-count {
  color: var(--orca-muted-foreground);
  font-size: 10.5px;
  font-variant-numeric: tabular-nums;
}

.category-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px;
}

@media (max-width: 300px) {
  .category-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}

@media (max-width: 280px) {
  .panel {
    padding: 12px 10px 10px;
  }

  .header-top {
    gap: 4px;
  }

  .brand {
    gap: 5px;
  }

  .brand-mark {
    width: 22px;
    height: 22px;
    border-radius: 6px;
  }

  .panel-title {
    font-size: 13px;
  }

  .header-actions {
    gap: 1px;
  }

  .header-actions .icon-btn {
    width: 22px;
    height: 22px;
  }

  /* The recycle bin count sits on the corner of this small button: keep the dots clear of it. */
  .header-actions .icon-btn[data-action="toggle-more"] svg {
    transform: translateY(4px);
  }
}

.cat-chip {
  display: flex;
  align-items: center;
  min-width: 0;
  height: 30px;
  border-radius: 8px;
  background: var(--orca-card);
  border: 1px solid var(--orca-border);
  color: var(--orca-muted-foreground);
  transition: background-color 140ms var(--ss-ease), border-color 140ms var(--ss-ease), color 140ms var(--ss-ease), opacity 140ms var(--ss-ease), box-shadow 140ms var(--ss-ease);
}

.cat-chip[draggable="true"] {
  cursor: grab;
}

.cat-chip--dragging {
  opacity: 0.4;
  cursor: grabbing;
}

.cat-chip--drag-over {
  border-color: var(--orca-primary);
  box-shadow: 0 0 0 1px var(--orca-primary);
}

.cat-chip--active {
  background: var(--ss-primary-soft);
  border-color: var(--ss-primary-border);
  color: var(--orca-foreground);
}

.cat-chip--renaming {
  padding: 0 4px 0 8px;
  gap: 5px;
  border-color: var(--orca-primary);
  background: var(--orca-background);
}

.cat-rename-input {
  flex: 1 1 auto;
  min-width: 0;
  height: 22px;
  padding: 0 4px;
  border: 0;
  background: transparent;
  color: var(--orca-foreground);
  font-size: 11.5px;
  font-weight: 500;
  outline: none;
}

.icon-btn--xs {
  width: 20px;
  height: 20px;
  border-radius: 5px;
}

.cat-chip-label {
  flex: 1 1 auto;
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  height: 100%;
  padding: 0 4px 0 9px;
  border: 0;
  background: transparent;
  color: inherit;
  font-size: 11.5px;
  font-weight: 500;
  line-height: 1.4;
  border-radius: 7px 0 0 7px;
  white-space: nowrap;
}

.cat-chip:not(.cat-chip--active):not(.cat-chip--renaming):hover {
  border-color: color-mix(in srgb, var(--orca-foreground) 22%, var(--orca-border));
  background: var(--ss-hover);
}

.cat-chip:not(.cat-chip--active) .cat-chip-label:hover:not(:disabled) {
  color: var(--orca-foreground);
}

.cat-chip-name {
  flex: 1 1 auto;
  min-width: 0;
  text-align: left;
  overflow: hidden;
  text-overflow: ellipsis;
}

.cat-chip-count {
  flex-shrink: 0;
  margin-left: auto;
  color: var(--orca-muted-foreground);
  font-size: 10.5px;
  font-variant-numeric: tabular-nums;
}

.cat-dot,
.tag-dot {
  width: 7px;
  height: 7px;
  border-radius: 999px;
  flex-shrink: 0;
  background: color-mix(in srgb, var(--cat, var(--orca-muted-foreground)) 78%, var(--orca-muted-foreground));
}

.cat-check {
  display: inline-flex;
  flex-shrink: 0;
  color: var(--orca-primary);
  margin-left: -2px;
}

.cat-globe-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  width: 22px;
  height: 22px;
  margin-right: 4px;
  padding: 0;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--orca-muted-foreground);
  opacity: 0.45;
  transition: opacity 140ms var(--ss-ease), background-color 140ms var(--ss-ease), color 140ms var(--ss-ease);
}

.cat-globe-btn:hover:not(:disabled) {
  opacity: 1;
  background: var(--ss-hover);
  color: var(--orca-foreground);
}

.cat-globe-btn--global {
  opacity: 1;
  color: var(--orca-foreground);
}

.cat-globe-btn--global:hover:not(:disabled) {
  background: var(--ss-hover);
  color: var(--orca-foreground);
}

.cat-chip--active .cat-globe-btn {
  color: var(--orca-muted-foreground);
}

.cat-chip--active .cat-globe-btn:hover:not(:disabled) {
  opacity: 1;
  background: var(--ss-hover);
  color: var(--orca-foreground);
}

.cat-chip--active .cat-globe-btn--global {
  opacity: 1;
  color: var(--orca-foreground);
}

/* Header ⋯ menu */
.more-host {
  position: relative;
  display: inline-flex;
}

.more-menu {
  position: absolute;
  z-index: 40;
  top: calc(100% + 4px);
  right: 0;
  width: max-content;
  min-width: 148px;
  max-width: calc(100vw - 20px);
  padding: 4px;
  border-radius: 8px;
  background: var(--orca-popover, var(--orca-card));
  border: 1px solid var(--orca-border);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.24);
}

.menu-end {
  display: inline-flex;
  margin-left: auto;
  color: var(--orca-muted-foreground);
  font-variant-numeric: tabular-nums;
}

/* Library filter above the categories */
.filter-box {
  display: flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  padding: 0 4px 0 8px;
  border: 1px solid var(--orca-input, var(--orca-border));
  border-radius: var(--ss-radius-sm);
  color: var(--orca-muted-foreground);
}

.filter-box:focus-within {
  border-color: var(--orca-ring, var(--orca-primary));
}

.filter-input {
  flex: 1;
  min-width: 0;
  height: 100%;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--orca-foreground);
  font-size: 12px;
}

.filter-input:focus-visible {
  outline: none;
}

.filter-input::placeholder {
  color: var(--orca-muted-foreground);
}

.filter-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding: 18px 12px;
  text-align: center;
  font-size: 12px;
  color: var(--orca-muted-foreground);
}

.filter-empty p {
  margin: 0;
  overflow-wrap: anywhere;
}

/* Category Context Menu */
.cat-context-menu {
  position: fixed;
  z-index: 40;
  min-width: 132px;
  padding: 4px;
  border-radius: 8px;
  background: var(--orca-popover, var(--orca-card));
  border: 1px solid var(--orca-border);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.24);
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.cat-menu-item {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 6px 8px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--orca-foreground);
  font-size: 12px;
  font-weight: 500;
  text-align: left;
  transition: background-color 120ms var(--ss-ease);
}

.cat-menu-item:hover {
  background: var(--ss-hover);
}

.cat-context-menu--leaving {
  opacity: 0;
  transform: translateY(-3px);
  pointer-events: none;
  transition: opacity 120ms var(--ss-ease), transform 120ms var(--ss-ease);
}

.tag-badge--pick {
  padding: 1px 6px;
  margin: -1px -6px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  font: inherit;
  font-size: 11px;
  font-weight: 500;
  cursor: pointer;
  transition: background-color 120ms var(--ss-ease);
}

.tag-badge--pick:hover:not(:disabled) {
  background: var(--ss-hover);
}

.tag-badge--uncategorized {
  color: var(--orca-muted-foreground);
  opacity: 0.75;
}

.tag-badge--uncategorized .tag-dot {
  background: transparent;
  box-shadow: inset 0 0 0 1px var(--orca-muted-foreground);
}

.tag-badge--uncategorized:hover:not(:disabled) {
  opacity: 1;
}

.tag-badge-caret {
  display: inline-flex;
  flex-shrink: 0;
  width: 0;
  margin-left: -5px;
  overflow: hidden;
  opacity: 0;
  transform: rotate(90deg);
  transition: width 120ms var(--ss-ease), margin-left 120ms var(--ss-ease), opacity 120ms var(--ss-ease), transform 160ms var(--ss-ease);
}

.tag-badge--pick:hover:not(:disabled) .tag-badge-caret,
.tag-badge--open .tag-badge-caret {
  width: 10px;
  margin-left: -2px;
  opacity: 0.8;
}

.tag-badge--open .tag-badge-caret {
  transform: rotate(-90deg);
}

.tag-badge--open {
  background: var(--ss-hover);
}

.skill-cat-picker {
  margin-top: 8px;
  padding: 8px;
  border-radius: 8px;
  background: var(--orca-background);
  border: 1px solid var(--orca-border);
  animation: ss-picker-in 140ms var(--ss-ease);
}

@keyframes ss-picker-in {
  from { opacity: 0; transform: translateY(-3px); }
  to { opacity: 1; transform: none; }
}

.skill-cat-picker-title {
  margin: 0 0 6px 2px;
  font-size: 11px;
  color: var(--orca-muted-foreground);
}

.skill-cat-picker-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}

.pick-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  max-width: 100%;
  height: 24px;
  padding: 0 8px;
  border-radius: 6px;
  border: 1px solid var(--orca-border);
  background: var(--orca-card);
  color: var(--orca-foreground);
  font: inherit;
  font-size: 11.5px;
  font-weight: 500;
  cursor: pointer;
  transition: background-color 120ms var(--ss-ease), border-color 120ms var(--ss-ease);
}

.pick-chip:hover:not(:disabled) {
  background: var(--ss-hover);
  border-color: color-mix(in srgb, var(--cat, var(--orca-border)) 55%, var(--orca-border));
}

.pick-chip-label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pick-chip--current {
  background: var(--ss-primary-soft);
  border-color: var(--ss-primary-border);
  color: var(--orca-primary);
  cursor: default;
}

.pick-chip--has {
  color: var(--orca-muted-foreground);
}

.pick-chip--new {
  border-style: dashed;
  color: var(--orca-muted-foreground);
}

.pick-chip:disabled:not(.pick-chip--current) {
  opacity: 0.5;
  cursor: default;
}

@media (prefers-reduced-motion: reduce) {
  .skill-cat-picker { animation: none; }
  .tag-badge-caret, .cat-context-menu--leaving { transition: none; }
}

.tag-badge--pick:disabled {
  cursor: default;
}

.icon-btn--active {
  background: var(--ss-primary-soft);
  color: var(--orca-primary);
}

.icon-btn--badge-host {
  position: relative;
}

.icon-btn-badge {
  position: absolute;
  top: -3px;
  right: -3px;
  min-width: 14px;
  height: 14px;
  padding: 0 3px;
  border-radius: 999px;
  background: var(--orca-primary);
  color: var(--orca-primary-foreground);
  font-size: 9.5px;
  font-weight: 650;
  line-height: 14px;
  text-align: center;
  font-variant-numeric: tabular-nums;
  pointer-events: none;
  box-shadow: 0 0 0 1.5px var(--orca-background);
}

/* Trash drawer */
.trash-box {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 9px 10px;
  border-radius: var(--ss-radius);
  border: 1px solid var(--orca-border);
  background: var(--orca-card);
}

.trash-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.trash-title-group {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--orca-foreground);
  font-size: 12px;
  font-weight: 600;
}

.trash-count {
  font-size: 11px;
  font-weight: 500;
  color: var(--orca-muted-foreground);
  font-variant-numeric: tabular-nums;
}

.trash-empty-btn {
  height: 22px;
  padding: 0 7px;
  border: 1px solid var(--orca-border);
  border-radius: var(--ss-radius-sm);
  background: transparent;
  color: var(--orca-muted-foreground);
  font-size: 11px;
  transition: background-color 120ms ease, color 120ms ease, border-color 120ms ease;
}

.trash-empty-btn:hover:not(:disabled) {
  background: var(--ss-danger-bg);
  border-color: var(--ss-danger-border);
  color: var(--ss-danger);
}

.trash-loading {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 2px;
  font-size: 12px;
  color: var(--orca-muted-foreground);
}

.trash-empty-hint {
  margin: 0;
  padding: 4px 2px;
  font-size: 12px;
  color: var(--orca-muted-foreground);
  line-height: 1.5;
}

.trash-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  max-height: 300px;
  overflow-y: auto;
  border: 1px solid var(--orca-border);
  border-radius: var(--ss-radius-sm);
}

.trash-item {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 7px 8px;
}

.trash-item + .trash-item {
  border-top: 1px solid var(--orca-border);
}

.trash-item-main {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
}

.trash-item-info {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
  flex: 1;
}

.trash-name-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
}

.trash-name {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--orca-foreground);
  word-break: break-all;
}

.trash-meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  font-size: 11px;
  color: var(--orca-muted-foreground);
  font-variant-numeric: tabular-nums;
}

.trash-tags {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px;
}

.trash-tag {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 0 5px;
  height: 17px;
  border-radius: 999px;
  background: var(--ss-hover);
  color: var(--orca-muted-foreground);
  font-size: 10.5px;
}

.trash-desc {
  font-size: 11.5px;
  color: var(--orca-muted-foreground);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.trash-item-actions {
  display: flex;
  align-items: center;
  gap: 2px;
  flex-shrink: 0;
}

.trash-inline-confirm {
  margin-top: 2px;
}

/* Install from GitHub */
.install-box {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 9px 10px;
  border-radius: var(--ss-radius);
  border: 1px solid var(--ss-primary-border);
  background: var(--orca-card);
}

.install-row {
  display: flex;
  align-items: center;
  gap: 6px;
}

.install-input {
  flex: 1;
  min-width: 0;
  height: 26px;
  padding: 0 8px;
  border: 1px solid var(--orca-input, var(--orca-border));
  border-radius: var(--ss-radius-sm);
  background: var(--orca-background);
  font-size: 12px;
}

.install-input::placeholder {
  color: var(--orca-muted-foreground);
}

.install-source {
  font-size: 11.5px;
  color: var(--orca-muted-foreground);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.install-empty {
  margin: 0;
  font-size: 12px;
  color: var(--orca-muted-foreground);
}

.install-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  max-height: 320px;
  overflow-y: auto;
  border: 1px solid var(--orca-border);
  border-radius: var(--ss-radius-sm);
}

.install-item + .install-item {
  border-top: 1px solid var(--orca-border);
}

.install-label {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 6px 8px;
  cursor: pointer;
}

.install-item--disabled .install-label {
  cursor: not-allowed;
  opacity: 0.6;
}

.install-label input {
  margin: 2px 0 0;
  flex-shrink: 0;
  accent-color: var(--orca-primary);
}

.install-text {
  display: flex;
  flex-direction: column;
  min-width: 0;
  gap: 1px;
}

.install-name-row {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.install-name {
  font-size: 12.5px;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.install-desc {
  font-size: 11.5px;
  color: var(--orca-muted-foreground);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.install-badge {
  flex-shrink: 0;
  padding: 0 5px;
  border-radius: 4px;
  font-size: 10.5px;
  line-height: 16px;
}

.install-badge--success {
  color: var(--ss-success);
  background: var(--ss-success-bg);
}

.install-badge--warning {
  color: var(--ss-warning);
  background: var(--ss-warning-bg);
}

.install-badge--danger {
  color: var(--ss-danger);
  background: var(--ss-danger-bg);
}

.install-warning {
  margin: 0;
  font-size: 11.5px;
  color: var(--ss-warning);
}

/* skills.sh live search inside the install box */
.install-search-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 11px;
  color: var(--orca-muted-foreground);
}

.install-search-error {
  margin: 0;
  padding: 6px 8px;
  border-radius: var(--ss-radius-sm);
  border: 1px solid var(--ss-warning-border);
  background: var(--ss-warning-bg);
  color: var(--ss-warning);
  font-size: 11.5px;
}

.install-search-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  max-height: 320px;
  overflow-y: auto;
  border: 1px solid var(--orca-border);
  border-radius: var(--ss-radius-sm);
}

.install-search-row {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 8px;
}

.install-search-row + .install-search-row {
  border-top: 1px solid var(--orca-border);
}

.install-search-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.install-search-name {
  font-size: 12.5px;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.install-search-source {
  font-size: 11px;
  color: var(--orca-muted-foreground);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.install-search-count {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  flex-shrink: 0;
  font-size: 11px;
  color: var(--orca-muted-foreground);
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}

.install-search-add {
  flex-shrink: 0;
  width: 22px;
  height: 22px;
  padding: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1px solid transparent;
  border-radius: var(--ss-radius-sm);
  background: var(--orca-primary);
  color: var(--orca-primary-foreground);
  transition: filter 120ms var(--ss-ease);
}

.install-search-add:hover:not(:disabled) {
  filter: brightness(1.08);
}

.install-search-confirm {
  padding: 8px 10px;
}

.install-box .dialog-btn {
  gap: 5px;
}

/* Callouts & Confirmations */
.callout {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 9px 11px;
  border-radius: var(--ss-radius);
  border: 1px solid var(--orca-border);
  background: var(--orca-card);
  font-size: 12px;
}

.callout--warning {
  background: var(--ss-warning-bg);
  border-color: var(--ss-warning-border);
}

.callout--danger {
  background: var(--ss-danger-bg);
  border-color: var(--ss-danger-border);
}

.callout--success {
  background: var(--ss-success-bg);
  border-color: var(--ss-success-border);
}

.callout--accent {
  background: var(--ss-primary-soft);
  border-color: var(--ss-primary-border);
}

.callout-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.callout-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--orca-foreground);
}

.callout--warning .callout-title { color: var(--ss-warning); }
.callout--danger .callout-title { color: var(--ss-danger); }
.callout--success .callout-title { color: var(--ss-success); }
.callout--accent .callout-title { color: var(--orca-primary); }

.callout-body {
  margin: 0;
  color: var(--orca-foreground);
  line-height: 1.48;
  word-break: break-word;
}

.callout-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  margin-top: 2px;
}

/* A command to run on another machine: wraps instead of scrolling in a narrow panel. */
.command-box {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  padding: 6px 8px;
  border: 1px solid var(--orca-border);
  border-radius: var(--ss-radius-sm);
  background: var(--orca-card);
}

.command-text {
  flex: 1;
  min-width: 0;
  color: var(--orca-foreground);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11px;
  line-height: 1.5;
  overflow-wrap: anywhere;
  user-select: all;
}

/* Confirmation / Dialog buttons (only place text buttons appear) */
.dialog-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 4px 10px;
  border-radius: var(--ss-radius-sm);
  font-size: 11.5px;
  font-weight: 500;
  border: 1px solid var(--orca-border);
  background: var(--orca-secondary);
  color: var(--orca-secondary-foreground);
  transition: filter 120ms ease, background-color 120ms ease;
}

.dialog-btn:hover:not(:disabled) {
  filter: brightness(1.06);
}

.dialog-btn--primary {
  background: var(--orca-primary);
  border-color: var(--orca-primary);
  color: var(--orca-primary-foreground);
}

.dialog-btn--warning {
  background: var(--ss-warning);
  border-color: var(--ss-warning);
  color: var(--ss-on-warning);
}

.dialog-btn--danger {
  background: var(--ss-danger);
  border-color: var(--ss-danger);
  color: var(--orca-destructive-foreground, #fff);
}

.dialog-btn--ghost {
  background: transparent;
  color: var(--orca-muted-foreground);
}

.dialog-btn--ghost:hover:not(:disabled) {
  background: var(--orca-accent);
  color: var(--orca-accent-foreground);
}

.details-box {
  margin-top: 2px;
}

.details-box summary {
  cursor: pointer;
  font-size: 11.5px;
  color: var(--orca-muted-foreground);
  user-select: none;
}

.details-pre {
  margin: 6px 0 0;
  padding: 7px 8px;
  border-radius: var(--ss-radius-sm);
  background: var(--orca-background);
  border: 1px solid var(--orca-border);
  font-family: var(--orca-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace);
  font-size: 11px;
  line-height: 1.4;
  max-height: 140px;
  overflow: auto;
  white-space: pre-wrap;
  word-break: break-all;
  color: var(--orca-foreground);
}

.doctor-issues {
  margin: 0;
  padding-left: 15px;
  display: flex;
  flex-direction: column;
  gap: 2px;
  font-size: 11.5px;
  color: var(--orca-foreground);
}

/* Skill List & Cards */
.skill-section {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.section-heading {
  margin: 2px 0 0;
  font: inherit;
}

.section-label {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  margin: 0;
  padding: 4px 4px;
  border: 0;
  border-radius: var(--ss-radius-sm);
  background: transparent;
  font: inherit;
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.02em;
  text-align: left;
  color: var(--orca-muted-foreground);
  cursor: pointer;
  transition: color 140ms ease, background-color 140ms ease;
}

.section-label:hover {
  color: var(--orca-foreground);
  background: var(--ss-hover);
}

.section-label:focus-visible {
  outline: 2px solid var(--orca-ring, #737373);
  outline-offset: 1px;
}

.section-chevron {
  display: inline-flex;
  margin-right: -2px;
  transition: transform 140ms ease;
}

.section-label[aria-expanded="true"] .section-chevron {
  transform: rotate(90deg);
}

@media (prefers-reduced-motion: reduce) {
  .section-label,
  .section-chevron {
    transition: none;
  }
}

.section-count {
  font-weight: 500;
  opacity: 0.75;
  font-variant-numeric: tabular-nums;
}
.skill-list {
  display: flex;
  flex-direction: column;
  gap: 5px;
  container-type: inline-size;
  container-name: skill-list;
}

.skill-group {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.skill-card {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  column-gap: 8px;
  row-gap: 5px;
  padding: 7px 10px 7px 12px;
  border-radius: var(--ss-radius);
  background: var(--orca-card);
  color: var(--orca-card-foreground, var(--orca-foreground));
  border: 1px solid var(--ss-hairline);
  transition: border-color 160ms var(--ss-ease), background-color 160ms var(--ss-ease), box-shadow 160ms var(--ss-ease);
}

.skill-card:hover {
  border-color: color-mix(in srgb, var(--orca-foreground) 16%, var(--orca-border));
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.08);
}

.skill-row-1 {
  grid-column: 1;
  grid-row: 1;
  display: flex;
  align-items: center;
  min-width: 0;
}

.skill-card--global .skill-row-1 {
  grid-column: 1 / -1;
}

.skill-card > .agent-controls {
  grid-column: 2;
  grid-row: 1;
  align-self: center;
}

.skill-card > :where(:not(.skill-row-1):not(.agent-controls)) {
  grid-column: 1 / -1;
}

.skill-title-wrap {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  flex: 1;
}

.skill-title {
  font-size: 13px;
  font-weight: 600;
  letter-spacing: -0.005em;
  color: var(--orca-card-foreground, var(--orca-foreground));
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.skill-card--expanded .skill-title {
  white-space: normal;
  word-break: break-word;
}

.skill-title--toggle {
  display: block;
  max-width: 100%;
  padding: 0;
  border: 0;
  background: transparent;
  text-align: left;
}

.skill-title--toggle:hover {
  color: var(--orca-primary);
}


/* Agent Logo Buttons */
.agent-controls {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-shrink: 0;
}

.agent-btn {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border-radius: 7px;
  border: 0;
  background: transparent;
  transition: opacity 140ms var(--ss-ease), box-shadow 140ms var(--ss-ease), transform 100ms var(--ss-ease);
}

.agent-tile {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 100%;
  border-radius: 6px;
  overflow: hidden;
  background: #ffffff;
  transition: opacity 140ms var(--ss-ease), filter 140ms var(--ss-ease);
}

.agent-tile--full {
  background: transparent;
}

.agent-logo {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.agent-logo--padded {
  padding: 1.5px;
  object-fit: contain;
}

.agent-logo--codebuddy {
  padding: 1px;
  object-fit: contain;
}

.agent-btn--on {
  box-shadow: 0 0 0 1.5px var(--orca-background), 0 0 0 3px var(--orca-primary);
}

.agent-btn--on .agent-tile {
  filter: none;
  opacity: 1;
}

.agent-btn--off {
  box-shadow: 0 0 0 1px var(--orca-border);
}

.agent-btn--off .agent-tile {
  filter: grayscale(1);
  opacity: 0.38;
}

.agent-btn--off:hover:not(:disabled) {
  box-shadow: 0 0 0 1.5px var(--orca-background), 0 0 0 3px color-mix(in srgb, var(--orca-foreground) 22%, transparent);
}

.agent-btn--off:hover:not(:disabled) .agent-tile {
  opacity: 0.9;
  filter: grayscale(0.2);
}

.agent-btn--on:hover:not(:disabled) {
  filter: brightness(1.05);
}

.agent-btn:active:not(:disabled) {
  transform: scale(0.92);
}

.agent-btn--pending:disabled {
  opacity: 1;
}

.agent-spinner-overlay {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 6px;
  background: color-mix(in srgb, var(--orca-background) 70%, transparent);
  color: var(--orca-primary);
}

.agent-divider {
  width: 1px;
  height: 14px;
  background: var(--orca-border);
  margin: 0 2px;
  flex-shrink: 0;
}

.all-agents-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border-radius: 7px;
  border: 1px solid var(--orca-border);
  background: transparent;
  color: var(--orca-muted-foreground);
  transition: background-color 140ms var(--ss-ease), color 140ms var(--ss-ease), border-color 140ms var(--ss-ease);
}

.all-agents-btn:hover:not(:disabled) {
  background: var(--ss-hover);
  color: var(--orca-foreground);
  border-color: color-mix(in srgb, var(--orca-foreground) 24%, var(--orca-border));
}

.all-agents-btn--on {
  background: var(--ss-primary-soft);
  border-color: var(--ss-primary-border);
  color: var(--orca-primary);
}

.all-agents-btn--on:hover:not(:disabled) {
  background: color-mix(in srgb, var(--orca-primary) 22%, transparent);
  border-color: var(--orca-primary);
  color: var(--orca-primary);
}

.all-agents-btn--some {
  border-style: dashed;
  border-color: var(--ss-primary-border);
  color: var(--orca-primary);
}

/* Short summary & expanded description & hover actions */
.skill-summary {
  margin: 0;
  font-size: 11.5px;
  line-height: 1.35;
  color: var(--orca-muted-foreground);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.skill-desc {
  margin: 0;
  font-size: 11.5px;
  line-height: 1.45;
  color: var(--orca-muted-foreground);
  word-break: break-word;
}

.card-actions {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  flex-shrink: 0;
  max-width: 0;
  margin-left: 0;
  overflow: hidden;
  opacity: 0;
  pointer-events: none;
  transition: opacity 140ms var(--ss-ease), max-width 140ms var(--ss-ease), margin-left 140ms var(--ss-ease);
}

.skill-card:hover .card-actions,
/* Only keyboard focus: a mouse click restores focus too, and must not leave the buttons showing. */
.skill-card:has(:focus-visible) .card-actions,
.skill-card--open .card-actions {
  max-width: 56px;
  margin-left: 6px;
  opacity: 1;
  pointer-events: auto;
}

@media (hover: none) and (pointer: coarse) {
  .card-actions {
    max-width: 56px;
    margin-left: 6px;
    opacity: 1;
    pointer-events: auto;
  }
}

/* Narrow sidebar reflow:
 * - Medium-narrow (276–360px container): Title gets full row 1; bottom row pairs Category (left)
 *   with Agent controls (right) so visual weight stays balanced and card height stays compact.
 * - Ultra-narrow (<= 275px container): Stacks cleanly into one column with Agent controls
 *   right-aligned to preserve a balanced Z-shaped visual rhythm.
 */
@container skill-list (max-width: 360px) {
  .skill-card {
    grid-template-columns: minmax(0, 1fr) auto;
    column-gap: 8px;
    row-gap: 6px;
    padding: 8px 10px 8px 12px;
  }

  .skill-row-1 {
    grid-column: 1 / -1;
    grid-row: 1;
  }

  .skill-row-3 {
    grid-column: 1;
    align-self: center;
  }

  .skill-card--global .skill-row-3 {
    grid-column: 1 / -1;
  }

  .skill-card > .agent-controls {
    grid-column: 2;
    grid-row: auto;
    justify-self: end;
    align-self: center;
    padding: 1px 0;
  }
}

@container skill-list (max-width: 275px) {
  .skill-card {
    grid-template-columns: minmax(0, 1fr);
    padding: 8px 10px 8px 11px;
  }

  .skill-row-3 {
    grid-column: 1 / -1;
  }

  .skill-card > .agent-controls {
    grid-column: 1 / -1;
    justify-self: end;
    flex-wrap: wrap;
    padding: 2px 2px 2px 0;
  }
}

@container skill-list (max-width: 210px) {
  .skill-card {
    padding: 7px 8px 7px 9px;
  }

  .agent-controls {
    gap: 4px;
  }

  .agent-btn,
  .all-agents-btn {
    width: 22px;
    height: 22px;
    border-radius: 6px;
  }

  .agent-tile {
    border-radius: 5px;
  }
}

/* Row 3: meta (category badges & warnings) */
.skill-row-3 {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  min-width: 0;
}

.skill-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 10px;
  min-width: 0;
  flex: 1;
}

.tag-badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  max-width: 100%;
  min-width: 0;
  font-size: 11px;
  font-weight: 500;
  line-height: 1.45;
  white-space: nowrap;
  color: var(--orca-muted-foreground);
}

.tag-badge-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}

.skill-status {
  display: flex;
  min-width: 0;
}

.tag-badge--accent {
  background: var(--ss-primary-soft);
  color: var(--orca-primary);
  border-color: var(--ss-primary-border);
}

.tag-badge--success {
  background: var(--ss-success-bg);
  color: var(--ss-success);
  border-color: var(--ss-success-border);
}

.tag-badge--warning {
  background: var(--ss-warning-bg);
  color: var(--ss-warning);
  border-color: var(--ss-warning-border);
}

.tag-badge--neutral {
  background: var(--orca-muted);
  color: var(--orca-muted-foreground);
  border-color: var(--orca-border);
}

.status-line {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11.5px;
  line-height: 1.4;
}

.status-line--warning,
.status-line--danger {
  flex-basis: 100%;
  align-items: flex-start;
  padding: 5px 8px;
  border-radius: var(--ss-radius-sm);
}

/* A conflict names the folder in the way; long paths must wrap. */
.status-line > span {
  min-width: 0;
  overflow-wrap: anywhere;
}

.status-action {
  flex-shrink: 0;
  margin-left: auto;
  padding: 0 6px;
  border: 1px solid currentColor;
  border-radius: 5px;
  background: transparent;
  color: inherit;
  font-size: 11px;
  line-height: 16px;
}

/* Fixed: seen wherever the list is scrolled to. */
.restore-toast {
  position: fixed;
  right: 8px;
  bottom: 8px;
  left: 8px;
  z-index: 30;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 7px 8px 7px 11px;
  border: 1px solid var(--ss-success);
  border-radius: var(--ss-radius-sm);
  background: var(--orca-card, var(--orca-background));
  color: var(--orca-card-foreground, var(--orca-foreground));
  box-shadow: 0 4px 14px rgb(0 0 0 / 0.25);
  font-size: 12px;
}
.restore-toast > span { min-width: 0; overflow-wrap: anywhere; }

/* "Turned off globally": in a narrow panel the restore button goes below the words. */
.status-line--off { flex-wrap: wrap; }
.status-line--off .status-action { margin-left: 3px; }

/* Buttons with long labels go below the text in a narrow panel instead of squeezing it. */
.status-line--restore { flex-wrap: wrap; }
.status-line--restore > span { flex: 1 1 140px; }
.status-line--restore .status-action + .status-action { margin-left: 0; }

.status-line--warning .icon,
.status-line--danger .icon {
  margin-top: 2px;
}

.status-line--warning { color: var(--ss-warning); background: var(--ss-warning-bg); }
.status-line--danger { color: var(--ss-danger); background: var(--ss-danger-bg); }
.missing-info .status-line--warning { flex-basis: auto; padding: 0; background: none; }
.status-line--success { color: var(--ss-success); }
.status-line--neutral { color: var(--orca-muted-foreground); }

.skill-notice {
  font-size: 11.5px;
  color: var(--ss-warning);
  line-height: 1.4;
}
.skill-notice--neutral { color: var(--orca-muted-foreground); }

.coupled-hint {
  font-size: 11.5px;
  color: var(--orca-muted-foreground);
  padding: 0 4px;
}

/* Inline tag editor */
.tag-editor {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-top: 4px;
  padding-top: 7px;
  border-top: 1px solid var(--orca-border);
}

.tag-input {
  width: 100%;
  padding: 5px 8px;
  border-radius: var(--ss-radius-sm);
  border: 1px solid var(--orca-input, var(--orca-border));
  background: var(--orca-background);
  color: var(--orca-foreground);
  font-size: 12px;
}

.tag-input::placeholder {
  color: var(--orca-muted-foreground);
  opacity: 0.75;
}

.tag-error {
  font-size: 11.5px;
  color: var(--ss-danger);
}

/* Empty State */
.empty-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: 8px;
  padding: 32px 16px 28px;
  border-radius: var(--ss-radius);
  border: 1px dashed var(--orca-border);
  color: var(--orca-muted-foreground);
}

.empty-state-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 44px;
  height: 44px;
  border-radius: 12px;
  background: var(--ss-primary-soft);
  color: var(--orca-primary);
}

.empty-state-btn {
  gap: 5px;
  margin-top: 4px;
}

.empty-state-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--orca-foreground);
}

.empty-state-desc {
  margin: 0;
  font-size: 12px;
  max-width: 320px;
  line-height: 1.5;
}

/* Missing from library */
.missing-section {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-top: 8px;
  border-top: 1px solid var(--orca-border);
}

.section-heading {
  margin: 0;
  font-size: 12px;
  font-weight: 600;
  color: var(--orca-foreground);
}

.section-sub {
  margin: 0;
  font-size: 11.5px;
  color: var(--orca-muted-foreground);
}

.missing-card {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 10px;
  border-radius: var(--ss-radius);
  background: var(--orca-card);
  border: 1px solid var(--orca-border);
}

.missing-card > .callout {
  flex-basis: 100%;
}

.missing-info {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.missing-name {
  font-size: 12.5px;
  font-weight: 500;
  color: var(--orca-foreground);
  word-break: break-word;
}

/* Footer */
.panel-footer {
  margin-top: auto;
  padding-top: 8px;
  border-top: 1px solid var(--ss-hairline);
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.update-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-height: 24px;
}

.update-left {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.update-right {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

.version-hash {
  display: inline-flex;
  align-items: center;
  padding: 0 5px;
  border-radius: 4px;
  background: var(--ss-hover);
  font-family: var(--orca-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace);
  font-size: 10.5px;
  line-height: 18px;
  color: var(--orca-muted-foreground);
}

.up-to-date-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  border-radius: 999px;
  color: var(--ss-success);
}

.update-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 22px;
  padding: 0 7px;
  border: 0;
  border-radius: 999px;
  background: var(--orca-primary);
  color: var(--orca-primary-foreground);
  font-size: 11px;
  font-weight: 600;
  line-height: 1;
  transition: filter 120ms ease;
}

.update-btn:hover:not(:disabled) {
  filter: brightness(1.08);
}

.commit-list {
  margin: 0;
  padding-left: 14px;
  display: flex;
  flex-direction: column;
  gap: 2px;
  font-size: 11.5px;
}

.footer-hint {
  margin: 0;
  font-size: 11px;
  line-height: 1.45;
  color: var(--orca-muted-foreground);
}

.footer-hint--small {
  font-size: 10.5px;
  opacity: 0.8;
}

/* Category colours: .cat-cN sets --cat for the small dot only (see CATEGORY_COLORS in ui/messages.ts) */
.cat-c0 { --cat: #2dd4bf; }
.cat-c1 { --cat: #a78bfa; }
.cat-c2 { --cat: #fb923c; }
.cat-c3 { --cat: #34d399; }
.cat-c4 { --cat: #f472b6; }
.cat-c5 { --cat: #a3e635; }
.cat-c6 { --cat: #fbbf24; }
.cat-c7 { --cat: #38bdf8; }
.cat-c8 { --cat: #f87171; }
.cat-c9 { --cat: #818cf8; }

@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after {
    transition-duration: 0ms !important;
    animation-duration: 0ms !important;
  }
  .spinner { animation-duration: 0.72s !important; }
}
`
