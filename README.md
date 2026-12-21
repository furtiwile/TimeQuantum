# TimeQuantum (`time-quantum`)

A cross-platform **Super Productivity** plugin for real-time session & break tracking, cross-device synced history, retroactive analysis of built-in SP totals, and interactive **Today / Last 7 Days / Month** dashboards powered by tree-shaken **Apache ECharts**.

- **Zero external data sharing** (`"dataSharing": []` in `manifest.json`)
- **Zero Node.js permissions** (no `nodeExecution` prompt; works on Desktop, Web, and Mobile)
- **Single-file self-contained UI** (all JS & ECharts inlined into `index.html`, works 100% offline)
- **Modular architecture** (pure logic separated from `PluginAPI` host code and isolated `charts.ts` adapter)

---

## Features

### Views
- **Today:** Live ticking focus bar, Gantt timeline strip, KPI cards, coaching callouts, and breakdowns.
- **Last 7 Days:** Stacked 7-row Gantt timeline, daily focus bar chart with goal line, histograms, hour-of-day heatmap, and period-over-period comparisons.
- **Month:** Monthly stacked daily bars (zoomable), GitHub-style calendar heatmap, day-of-week × hour productivity heatmap, rolled-up summary support, and estimate accuracy.
- **Year:** 12-month bar trend (combining raw sessions, rolled-up monthly summaries, and SP daily totals) plus a full-year GitHub-style calendar heatmap.
- **Retroactive History:** Immediately displays built-in Super Productivity daily totals (`timeSpentOnDay`, `breakTime`, `breakNr`, `workStart`, `workEnd`) for days before the plugin was installed, marked with a subtle *"Daily total only"* badge.

### Charts & Views *(all individually togglable in **Customize**)*
1. **Daily / 7-day Gantt timeline** (work blocks, explicit/derived breaks, discarded idle time, live ticking bar, zoom slider)
2. **Detailed Activity Log table** (chronological breakdown grouped by date, newest first)
3. **Stacked daily bar chart** (grouped by Project, Task Name, or Tag, with configurable daily goal line)
4. **Focus ratio donut** (deep work / shallow work / breaks / discarded idle)
5. **Top tasks / time sinks leaderboard** (ranked horizontal bars with `% of total` and session averages)
6. **Focus vs. fragmentation trend line** (daily/monthly deep-work %, avg session length, switches/hr)
7. **Break timing & fatigue curve** (avg session length by hour + break length after deep vs. shallow work)
8. **Workday start / end drift** (range bars showing daily schedule drift & 19:00 line)
9. **Session & break length histograms**
10. **Hour-of-day productivity heatmap**
11. **Estimate vs. actual accuracy**
12. **Monthly calendar heatmap** (Month tab)
13. **Year overview** (12-month bars + full-year calendar on Year tab)

### Insight Modules *(all individually togglable in **Customize**)*
1. **Context-switch counter** (task switches, project switches, switches/hour)
2. **Deep-work metrics** (longest uninterrupted session, % time in sessions ≥ threshold)
3. **Smart coaching callouts** (fragmented focus, long stretch without break, high context switching, peak 3-hour window)
4. **Period-over-period comparisons** (current vs. previous day/week/month/year deltas)
5. **Workday span & drift** (avg start/end clock, consistency score, evening spillover after 19:00)
6. **Markdown summary report card** (one-click **Copy Markdown** summary with completed tasks, focus KPIs, and top breakdown)

### Backup & Retention
- Configurable raw session retention (`retentionMonths`, default `12`) with automatic rollup into compact monthly summaries and automatic pruning of unused task/project title caches.
- **Export JSON Backup** (full raw sessions + summaries + title cache), **Export CSV** (RFC-4180 escaped for Excel/Python), **Import JSON Backup** (validates, merges & deduplicates), and **Roll up expired sessions now** button inside **Export / Backup**.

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

To prevent conflicts between Super Productivity's Settings modal and the live dashboard:

- **Rules & Thresholds** live in **Settings → Plugins → TimeQuantum** (`config-schema.json`):
  - `maxBreakGapMinutes` (default `90`)
  - `minSessionSeconds` (default `30`)
  - `dailyGoalMinutes` (default `360` = 6h)
  - `deepWorkThresholdMinutes` (default `25`)
  - `retentionMonths` (default `12`)
  - `onlyActiveDaysInAverages` (default `true`)
  - `minActiveDayMinutes` (default `15`)
  - `autoMonthlyBackup` (default `false` — when enabled, checks once per month if **this device** has backed up the previous month's sessions; if not, prompts with a 1-click **Backup** button, and if yes, stays silent until next month)
- **Visual Chart & Insight Toggles** (all 11) live exclusively in the in-dashboard **Customize** drawer (persisted in `ti:prefs`).

---

## Data Storage & Privacy

Everything is stored locally inside Super Productivity's own storage — **nothing leaves your device** except through your configured SP sync backend.

| Key | Synced? | What's Inside |
| :--- | :--- | :--- |
| `ti_device_id_v1` | **No** (local secret / `localStorage`) | Random device ID so each device writes to its own key without conflicts. |
| `ti:dev:<deviceId>` | **Yes** (`persistDataSynced`) | Compact `sessions` tuples (`[startEpochSec, durationSec, taskId, projectId, kind]`), rolled-up `summaries`, `taskTitles`/`projectTitles` lookup cache, and `activeSession` crash checkpoint. |
| `ti:prefs` | **Yes** (`persistDataSynced`) | Active tab, group-by mode, project/tag filters, and the 11 visual toggles. |

- **Device discovery** uses `PluginAPI.listSyncedDataKeys('ti:dev:')` (with a self-healing `ti:devices` fallback for older hosts).
- **Never collected:** task notes, attachments, URLs, credentials, keystrokes, window titles, screenshots, or external telemetry.

---

## Project Layout

```text
sp-time-insights/
├── manifest.json         # Plugin metadata, permissions, hooks, dataSharing: []
├── config-schema.json    # Draft-07 schema for tracking rules & thresholds
├── package.json          # Scripts & dev dependencies (ts, esbuild, echarts, fflate)
├── tsconfig.json         # Strict TypeScript config (noEmit)
├── scripts/
│   ├── build.mjs         # tsc -> esbuild (plugin.ts & ui.ts) -> safe inline HTML -> flat ZIP
│   └── test.mjs          # Transpiles src/ & tests/ individually -> node --test (+ coverage)
├── src/
│   ├── types.ts          # Shared types, defaults, SESSION_IDX & SESSION_KIND constants
│   ├── storage.ts        # Per-device persistence, merging, dedup, retention rollup
│   ├── logger.ts         # Pure session/break state machine, idle clamping, crash recovery
│   ├── plugin.ts         # Host entry point (IIFE): hooks, header button, onMessage, onUnload
│   ├── analytics.ts      # Pure analytics engine (all charts, insights, SP history blending)
│   ├── charts.ts         # ONLY file importing echarts/* (ChartAdapter + ResizeObserver)
│   ├── export.ts         # JSON backup serialize/parse/validate, CSV export, download helper
│   ├── ui.ts             # Dashboard state, filters, dialogs, live timer, theme observer
│   └── template.html     # Semantic HTML/CSS using SP's injected UI Kit & theme variables
└── tests/
    ├── analytics.test.ts
    ├── export.test.ts
    ├── logger.test.ts
    └── storage.test.ts
```

---

## Where to Add New Things

### Add a new chart
1. Define the chart's data interface and builder helper in `src/analytics.ts`, then include it in `AnalyticsResult.charts`.
2. Add a `showChartMyNewChart: boolean` toggle to `VisualToggles` and `DEFAULT_TOGGLES` in `src/types.ts`.
3. Add a `mountMyNewChart(...)` method to `ChartAdapter` and its ECharts option builder in `src/charts.ts`.
4. Add a label entry to `CHART_TOGGLE_DEFS` and render the card inside `renderCharts()` in `src/ui.ts`.
5. Add unit tests for the new data builder in `tests/analytics.test.ts`.

### Add a new insight / KPI card
1. Compute the metric in `src/analytics.ts` and attach it to `AnalyticsResult.insights`.
2. Add a `showInsight...` toggle in `src/types.ts` (`VisualToggles` + `DEFAULT_TOGGLES`).
3. Add the toggle label to `INSIGHT_TOGGLE_DEFS` and render the card inside `renderKpis()` (or `renderCallouts()`) in `src/ui.ts`.
4. Add unit tests in `tests/analytics.test.ts`.

### Add a new tracking rule or threshold setting
1. Add the JSON Schema property to `config-schema.json`.
2. Add the field and default value to `PluginConfig` / `DEFAULT_CONFIG` in `src/types.ts`.
3. Clamp/normalize it in `normalizeConfig()` in `src/storage.ts`.
4. Read it in `src/logger.ts` or `src/analytics.ts` and test it in `tests/`.

### Swap Apache ECharts for another charting library
1. Only edit `src/charts.ts` (and swap the dependency in `package.json`).
2. Keep the exported `ChartAdapter`, `ChartHandle`, `ChartTheme`, and `readThemeFromCss()` signatures unchanged — `analytics.ts` and `ui.ts` do not import ECharts directly.

### Add a new host ↔ iframe message action
1. Add the message variant to the `HostMessage` union in `src/types.ts`.
2. Handle it in the `PluginAPI.onMessage` `switch` statement in `src/plugin.ts`.
3. Call `sendHostMessage({ type: '...' })` from `src/ui.ts`.

### Add tests
- Create or extend `tests/*.test.ts`. `scripts/test.mjs` automatically discovers every `*.test.ts` file.
- Run `npm run test:coverage` to verify line, branch, and function coverage across `src/`.

---

## Build & SP Plugin Gotchas

- **Flat ZIP root:** `manifest.json`, `config-schema.json`, `plugin.js`, and `index.html` must sit at the root of the ZIP (never nested inside a subfolder). `scripts/build.mjs` handles this automatically.
- **No static file serving for iframes:** All JS/CSS used by `index.html` must be inlined. `scripts/build.mjs` uses `template.replace('/*INLINE_APP*/', () => safeUiJs)` (callback avoids `$&` / `$$` corruption in minified ECharts) and escapes `</script` → `<\/script`.
- **No top-level `await` or ESM `import`/`export` in `plugin.js`:** Bundled as an IIFE; async startup runs inside `PluginAPI.onReady(init)`.
- **Synchronous `onUnload`:** Super Productivity does not await promises returned from `onUnload`, so `plugin.ts` clears the heartbeat timer and fires the final `persistDataSynced` synchronously.
- **Single-writer persistence:** Only `plugin.js` writes to `persistDataSynced`. `ui.ts` sends mutations via `onMessage` to avoid host/iframe write races.
- **Version bumps:** Keep `version` in sync between `package.json` and `manifest.json`.
