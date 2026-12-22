# TimeQuantum (`time-quantum`)

A cross-platform **Super Productivity** plugin for real-time session & break tracking, long-term habit persistence, compressed task notes archiving, cross-device synced history, and interactive analytics powered by tree-shaken **Apache ECharts**.

- **Zero external data sharing** (`"dataSharing": []` in `manifest.json`)
- **Zero Node.js permissions** (no `nodeExecution` prompt; works on Desktop, Web, and Mobile)
- **Single-file self-contained UI** (all JS & ECharts inlined into `index.html`, works 100% offline)
- **Clean Architecture & SOLID** (`domain/` → `application/` → `infrastructure/` → `entrypoints/`, isolated `echartsAdapter.ts`)

---

## Features

### Views
- **Today:** Live ticking focus banner, proportional Gantt timeline with inline labels, KPI cards, coaching callouts, and breakdowns.
- **Last 7 Days:** Stacked 7-row Gantt timeline, daily focus bar chart with goal line, histograms, hour-of-day heatmap, and period-over-period comparisons.
- **Month:** Monthly stacked daily bars (zoomable), calendar heatmap, day-of-week × hour productivity heatmap, rolled-up summary support, and estimate accuracy.
- **Year:** 12-month bar trend (combining raw sessions, rolled-up monthly summaries, and SP daily totals) plus a full-year calendar heatmap.
- **Activity** *(far right of toolbar)*: Dedicated scrollable monthly activity breakdown grouped by day (newest first) with sticky collapsible day headers, daily focus/break totals, search (task, parent, project), filter pills (`All`, `Work`, `Breaks`, `Idle`, `Has Notes`), subtask `Parent →` labels, and clickable rows to read full notes.
- **Habits** *(far right of toolbar)*: Dedicated habit analytics & management view tracking Super Productivity `simpleCounters` long-term, with streaks, focus correlation (active vs. inactive days), status chips (`Active` / `Disabled`), single-habit deletion, one-click **Remove disabled**, and **Deleted / Ignored Habits** restoration (tombstoned across devices).
- **Retroactive History:** Immediately displays built-in Super Productivity daily totals (`timeSpentOnDay`, `breakTime`, `breakNr`, `workStart`, `workEnd`) for days before the plugin was installed, marked with a subtle *"Daily total only"* badge.

### Charts & Views *(individually toggleable in **Customize**)*
1. **Daily / 7-day Gantt timeline** (work blocks, explicit/derived breaks, discarded idle time, live ticking bar, zoom slider, proportional inline labels on wide bars, click-to-open notes)
2. **Stacked daily bar chart** (grouped by Project, Task Name, or Tag, with configurable daily goal line)
3. **Focus ratio donut** (deep work / shallow work / breaks / discarded idle)
4. **Top tasks / time sinks leaderboard** (ranked horizontal bars with `% of total` and session averages)
5. **Focus vs. fragmentation trend line** (daily/monthly deep-work %, avg session length, switches/hr)
6. **Break timing & fatigue curve** (avg session length by hour + break length after deep vs. shallow work)
7. **Workday start / end drift** (range bars showing daily schedule drift & 19:00 line)
8. **Session & break length histograms**
9. **Hour-of-day productivity heatmap**
10. **Estimate vs. actual accuracy**
11. **Monthly calendar heatmap** (Month tab)
12. **Year overview** (12-month bars + full-year calendar on Year tab)
13. **Habits & focus correlation** (compact card on other tabs + full view on **Habits** tab)

### Insight Modules *(individually toggleable in **Customize**)*
1. **Context-switch counter** (task switches, project switches, switches/hour)
2. **Deep-work metrics** (longest uninterrupted session, % time in sessions ≥ threshold)
3. **Smart coaching callouts** (fragmented focus, long stretch without break, high context switching, peak 3-hour window)
4. **Period-over-period comparisons** (current vs. previous day/week/month/year deltas)
5. **Workday span & drift** (avg start/end clock, consistency score, evening spillover after 19:00)
6. **Markdown summary report card** (one-click **Copy Markdown** summary including active habits)

### Live Refresh & Hover Protection
- Throttled background refreshes (**10s** interval while a task is actively tracked, paused when hidden/minimized).
- **Per-chart & per-section diffing:** unchanged charts and DOM sections are skipped completely.
- **Hover-safe updates:** hovering a chart defers redraws until `pointerleave` (or until the configurable **Force-refresh hovered chart after idle** timeout in **Customize**, default `180s`, `0 = Off`), with background update animations disabled so bars don't flash.
- All display dates use **`dd/mm/yy`** (`dd/mm` on compact chart axes, `mm/yy` for month labels) while internal storage keys stay `YYYY-MM-DD`.

### Backup, Notes Compression & Retention
- Configurable raw session retention (`retentionMonths`, default `12`) with automatic rollup into compact monthly summaries and pruning of unused title/parent/note caches.
- Full task notes are compressed together as a **`deflate1:<base64>`** blob via `fflate` in a separate key (`ti:notes:<deviceId>`) and written **only when a note actually changes**.
- **Export JSON Backup** / **Import JSON Backup** includes raw sessions, monthly summaries, titles, subtask parent links, compressed/merged task notes, habits, and deleted habit tombstones in a single file with deduplication/merge.
- **Export CSV** (RFC-4180 escaped for Excel/Python) and **Roll up expired sessions now** inside **Export / Backup**.

---

## Requirements

- **Node.js** 20.15+ (tested on Node 24)
- **Super Productivity** `18.15.0` or newer (`minSupVersion` in `manifest.json`)

---

## Quick Start (Build, Test, Install)

```bash
# 1. Install dev dependencies
npm install

# 2. Typecheck (strict TypeScript, noEmit)
npm run typecheck

# 3. Run unit tests
npm test

# 4. Run unit tests with per-file coverage report
npm run test:coverage

# 5. Typecheck, bundle, inline ECharts into index.html, and build flat ZIP
npm run build
```

### Installing in Super Productivity
1. Run `npm run build`. This creates `dist/time-quantum-v0.1.0.zip` (and prints its SHA-256).
2. Open Super Productivity (**Settings → Plugins → Community → Install from file**).
   *(Tip: test changes on https://test-app.super-productivity.com/ before installing on your main data.)*
3. Select `dist/time-quantum-v0.1.0.zip`.
4. Open **TimeQuantum** from the top header bar or the sidebar menu.
5. Re-uploading a newer ZIP with the same `id` (`time-quantum`) replaces the installed version cleanly.

### Debugging
- Press `F12` or `Ctrl+Shift+I` inside Super Productivity to inspect console logs and errors.
- `plugin.js` runs in the main renderer; `index.html` runs inside an iframe.

---

## Settings Split (Rules vs. Visual Toggles)

- **Rules & Thresholds** live in **Settings → Plugins → TimeQuantum** (`config-schema.json`):
  - `maxBreakGapMinutes` (default `90`)
  - `minSessionSeconds` (default `30`)
  - `dailyGoalMinutes` (default `360` = 6h)
  - `deepWorkThresholdMinutes` (default `25`)
  - `retentionMonths` (default `12`)
  - `onlyActiveDaysInAverages` (default `true`)
  - `minActiveDayMinutes` (default `15`)
  - `autoMonthlyBackup` (default `false` — checks once per month if **this device** backed up the previous month and prompts with a 1-click **Backup** button if not)
- **Visual Chart, Insight & Live-Refresh Controls** live exclusively in the in-dashboard **Customize** drawer (persisted in `ti:prefs`), including **Force-refresh hovered chart after idle (seconds)**.

---

## Data Storage & Privacy

Everything is stored locally inside Super Productivity's own storage — **nothing leaves your device** except through your configured SP sync backend.

| Key | Synced? | What's Inside |
| :--- | :--- | :--- |
| `ti_device_id_v1` | **No** (local secret / `localStorage`) | Random device ID so each device writes to its own key without conflicts. |
| `ti_last_auto_backup_month_v1:<deviceId>` | **No** (local secret / `localStorage`) | Last `YYYY-MM` backed up on this device for the optional monthly reminder. |
| `ti:dev:<deviceId>` | **Yes** (`persistDataSynced`) | Compact `sessions` tuples (`[startEpochSec, durationSec, taskId, projectId, kind]`), rolled-up `summaries`, `taskTitles`/`projectTitles`/`taskParents` caches, `habits`, `deletedHabitIds`, and `activeSession` checkpoint. |
| `ti:notes:<deviceId>` | **Yes** (`persistDataSynced`) | Whole-map `deflate1:<base64>` compressed task notes (only written when a note changes; pruned with `retentionMonths`). |
| `ti:prefs` | **Yes** (`persistDataSynced`) | Active tab, group-by mode, project/tag filters, `hoverIdleRefreshSeconds`, and visual toggles. |

- **Device discovery** uses `PluginAPI.listSyncedDataKeys('ti:dev:')` and `PluginAPI.listSyncedDataKeys('ti:notes:')` (with a self-healing `ti:devices` fallback for older hosts).
- **Never collected:** attachments, URLs, credentials, keystrokes, window titles, screenshots, or external telemetry.

---

## Project Layout

```text
TimeQuantum/
├── manifest.json             # Plugin metadata, permissions, hooks, icon, dataSharing: []
├── icon.svg                  # Matching Material `insights` SVG icon
├── config-schema.json        # Draft-07 schema for tracking rules & thresholds
├── package.json              # Scripts & dev dependencies (ts, esbuild, echarts, fflate)
├── tsconfig.json             # Strict TypeScript config (noEmit)
├── scripts/
│   ├── build.mjs             # tsc -> esbuild (plugin.ts & ui.ts) -> safe inline HTML -> flat ZIP
│   └── test.mjs              # Transpiles src/ & tests/ individually -> node --test (+ coverage)
├── src/
│   ├── domain/
│   │   ├── types.ts          # Core entities, defaults, STORAGE_KEYS, HostMessage
│   │   ├── interfaces.ts     # Segregated ports & analytics/chart contracts
│   │   ├── time.ts           # Date math & dd/mm/yy display formatting helpers
│   │   └── config.ts         # Normalization, validation, clamping, blob parsing
│   ├── application/
│   │   ├── sessionLogger.ts  # Session/break state machine, idle clamping, parent tracking
│   │   ├── retentionService.ts # Dedup, retention rollup, habits tombstones, backup merge
│   │   ├── compression.ts    # fflate deflate+Base64 notes compression, merge, pruning
│   │   ├── exportService.ts  # JSON backup serialize/parse/validate & CSV export
│   │   ├── analyticsService.ts # Analytics orchestrator & re-exports
│   │   └── analytics/
│   │       ├── shared.ts     # Filters, leaf tasks, hybrid breaks, grouping helpers
│   │       ├── timelineBuilders.ts # Gantt, daily bars, heatmap, span/drift, activity log
│   │       ├── insightBuilders.ts  # Estimates, trends, top tasks, fatigue, callouts, report
│   │       └── habitsAnalytics.ts  # Habit streaks & focus correlation
│   ├── infrastructure/
│   │   ├── syncedStorage.ts  # Multi-device blob & notes discovery/merging
│   │   ├── browserDownload.ts # File download adapter (PluginAPI / Blob fallback)
│   │   ├── pluginLogger.ts   # Structured logger wrapper
│   │   └── echartsAdapter.ts # ONLY file importing echarts/* (diffing, hover defer, click, inline Gantt labels)
│   └── entrypoints/
│       ├── plugin.ts         # Host entry point (IIFE): hooks, header button, onMessage, onUnload
│       ├── template.html     # Semantic HTML/CSS using SP's injected UI Kit & theme variables
│       ├── ui.ts             # Slim dashboard orchestrator
│       └── ui/
│           ├── dom.ts        # $, el, createSectionDiffer
│           ├── hostClient.ts # postMessage iframe bridge
│           ├── toolbar.ts    # Filter selects, toolbar sync, date stepping
│           ├── kpisView.ts   # Status line, banners, live banner, KPIs, callouts
│           ├── chartsView.ts # Chart grid mounting, in-place updates, disposal
│           ├── habitsView.ts # Dedicated Habits tab & compact card
│           ├── activityLogView.ts # Dedicated scrollable Activity tab
│           ├── reportCardView.ts  # Markdown summary report card
│           ├── notesDialog.ts     # Scrollable notes viewer dialog
│           └── dialogs.ts         # Customize & Export/Backup dialogs
└── tests/
    ├── analytics.test.ts
    ├── compression.test.ts
    ├── export.test.ts
    ├── logger.test.ts
    └── storage.test.ts
```

---

## Where to Add New Things

### Add a new chart
1. Define the chart's data interface in `src/domain/interfaces.ts` and builder inside `src/application/analytics/`.
2. Wire it into `AnalyticsResult.charts` in `src/application/analyticsService.ts`.
3. Add a `showChart...` toggle to `VisualToggles` and `DEFAULT_TOGGLES` in `src/domain/types.ts`.
4. Add a `mount...` method to `ChartAdapter` (`src/domain/interfaces.ts`) and its ECharts option builder in `src/infrastructure/echartsAdapter.ts`.
5. Register the toggle in `src/entrypoints/ui/dialogs.ts` and render it in `src/entrypoints/ui/chartsView.ts`.
6. Add unit tests in `tests/analytics.test.ts`.

### Add a new insight / KPI card
1. Compute the metric in `src/application/analytics/insightBuilders.ts` and expose it in `AnalyticsResult.insights`.
2. Add a `showInsight...` toggle in `src/domain/types.ts`.
3. Register the toggle in `src/entrypoints/ui/dialogs.ts` and render it in `src/entrypoints/ui/kpisView.ts`.
4. Add unit tests in `tests/analytics.test.ts`.

### Add a new tracking rule or threshold setting
1. Add the JSON Schema property to `config-schema.json`.
2. Add the field and default value to `PluginConfig` / `DEFAULT_CONFIG` in `src/domain/types.ts`.
3. Clamp/normalize it in `normalizeConfig()` in `src/domain/config.ts`.
4. Read it in `src/application/sessionLogger.ts` or `src/application/analytics/` and add tests.

### Swap Apache ECharts for another charting library
1. Only edit `src/infrastructure/echartsAdapter.ts` (and swap the dependency in `package.json`).
2. Keep the exported `ChartAdapter`, `ChartHandle`, `ChartTheme`, and `readThemeFromCss()` signatures unchanged.

### Add a new host ↔ iframe message action
1. Add the message variant to `HostMessage` in `src/domain/types.ts`.
2. Handle it in `PluginAPI.onMessage` inside `src/entrypoints/plugin.ts`.
3. Call `sendHostMessage({ type: '...' })` from `src/entrypoints/ui/`.

---

## Build & SP Plugin Gotchas

- **Flat ZIP root:** `manifest.json`, `config-schema.json`, `icon.svg`, `plugin.js`, and `index.html` must sit at the root of the ZIP (never nested inside a subfolder). `scripts/build.mjs` handles this automatically.
- **No static file serving for iframes:** All JS/CSS used by `index.html` must be inlined. `scripts/build.mjs` uses `template.replace('/*INLINE_APP*/', () => safeUiJs)` (callback avoids `$&` / `$$` corruption in minified ECharts) and escapes `</script` → `<\/script`.
- **No top-level `await` or ESM `import`/`export` in `plugin.js`:** Bundled as an IIFE; async startup runs inside `PluginAPI.onReady(init)`.
- **Synchronous `onUnload`:** Super Productivity does not await promises returned from `onUnload`, so `plugin.ts` clears the heartbeat timer and fires the final `persistDataSynced` synchronously.
- **Single-writer persistence:** Only `plugin.js` writes to `persistDataSynced`. `ui.ts` sends mutations via `onMessage` to avoid host/iframe write races.
- **Version bumps:** Keep `version` in sync between `package.json` and `manifest.json`.

---

## License

Copyright (C) 2026 **furtiwile**

This program is free software: you can redistribute it and/or modify it under the terms of the **GNU Affero General Public License** as published by the Free Software Foundation, version 3 (`AGPL-3.0-only`). See [LICENSE](LICENSE) for the full text.

