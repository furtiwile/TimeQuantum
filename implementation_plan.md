# Implementation Plan — `sp-time-insights` ("Time Insights")

## Goal Description
Build a cross-platform Super Productivity plugin (`sp-time-insights`) that delivers real-time session/break logging, cross-device synced storage, retroactive analysis of built-in SP history, and an interactive **Today / Last 7 Days / Month** analytics dashboard with **Apache ECharts** visualizations.

All 6 charts and all 5 optimization insight modules are individually togglable via `config-schema.json` and an in-dashboard Customize drawer. All charting logic is isolated in `src/charts.ts` behind a clean adapter interface so the charting library can be swapped later without touching analytics or UI code.

---

## User Review Required

> [!IMPORTANT]
> **Keyed `persistDataSynced` + `listSyncedDataKeys`:**
> Super Productivity's plugin API supports `persistDataSynced(dataStr, key)`, `loadSyncedData(key)`, and `listSyncedDataKeys(prefix?)` specifically to avoid a shared index blob that concurrent devices could overwrite. Each device writes exclusively to its own key (`ti:dev:<deviceId>`), and the dashboard discovers all devices via `listSyncedDataKeys('ti:dev:')` (with a fallback `ti:devices` registry if running on an older host without `listSyncedDataKeys`). We set `minSupVersion: "18.15.0"` and declare `"dataSharing": []` so users see a clean zero-external-sharing disclosure on install.

> [!WARNING]
> **Single-File `index.html` Bundle Size with Tree-Shaken ECharts:**
> Because SP loads `index.html` inside an `<iframe srcdoc="...">` with no static asset server, tree-shaken Apache ECharts (`echarts/core` + only Bar, Line, Heatmap, Custom, Tooltip, Grid, Legend, MarkLine, Calendar, and CanvasRenderer) will be inlined directly into `index.html`. Expect `index.html` to be roughly **~450–650 KB minified** (~150–200 KB inside the `.zip`). It remains instant to load on PC and works 100% offline.

> [!NOTE]
> **Strict No-Code-Changes Gate:**
> No files in `c:\Stuff\super-productivity-plugins\sp-time-insights` will be created until you approve this plan.

---

## Architecture Overview

```mermaid
flowchart LR
  subgraph Host["Host Renderer (plugin.js)"]
    Hooks["Hooks: CURRENT_TASK_CHANGE,\nACTION, PERSISTED_DATA_CHANGED"]
    Logger["Session Logger\n(idle clamp + 5m checkpoint)"]
    Store["Storage Layer\n(per-device persistDataSynced\n+ retention/rollup)"]
    Bridge["Message Bridge\n(onMessage / showIndexHtmlAsView)"]
    Hooks --> Logger --> Store
    Bridge --> Store
  end

  subgraph UI["Iframe Dashboard (index.html)"]
    Loader["Data Loader\n(SP history + merged device blobs)"]
    Analytics["analytics.ts\n(pure math: KPIs, histograms,\nheatmaps, callouts, accuracy)"]
    Charts["charts.ts\n(ChartAdapter -> ECharts tree-shaken)"]
    Views["ui.ts\n(Today / Week / Month,\nfilters, toggles, CSV/JSON I/O)"]
    Loader --> Analytics --> Views
    Views --> Charts
  end

  Host <-->|"postMessage bridge"| UI
```

---

## Proposed File Layout

All new files live under `c:\Stuff\super-productivity-plugins\sp-time-insights\`:

```text
sp-time-insights/
├── package.json              # Dev deps: typescript, esbuild, echarts, @super-productivity/plugin-api
├── tsconfig.json             # Strict TS config (noEmit for typecheck)
├── manifest.json             # Plugin metadata, permissions, hooks, entry points
├── config-schema.json        # Draft-07 schema for thresholds, retention, & all 11 feature toggles
├── scripts/
│   └── build.mjs             # tsc --noEmit -> esbuild (plugin.ts & ui.ts) -> inline index.html -> flat .zip
├── src/
│   ├── types.ts              # Shared domain models (SessionRecord, BreakRecord, MonthlySummary, Settings)
│   ├── storage.ts            # Per-device keyed persistDataSynced, dedup/merge, retention & rollup
│   ├── logger.ts             # Pure session/break state machine, idle delta clamping, crash recovery
│   ├── plugin.ts             # Host entry: registers hooks, header button, menu entry, message handlers
│   ├── analytics.ts          # Pure analytics engine (Today/Week/Month, KPIs, histograms, callouts)
│   ├── charts.ts             # ONLY file importing echarts/* — clean ChartAdapter interface
│   ├── export.ts             # JSON raw backup export/import + CSV export helpers
│   ├── ui.ts                 # Dashboard state, filters, live Today timer, Customize toggles, DOM rendering
│   └── template.html         # Semantic layout + CSS using SP theme variables (--bg, --text-color, etc.)
└── tests/
    ├── logger.test.ts        # Session transitions, idle clamping, micro-click filter, crash recovery
    ├── storage.test.ts       # Multi-device merge, dedup, retention window & monthly rollup
    └── analytics.test.ts     # Hybrid breaks, day-start offset, histograms, context switches, callouts
```

---

## Proposed Changes (By Component)

### 1. Project Setup, Manifest & Settings

#### [NEW] `package.json`
- Scripts:
  - `"typecheck": "tsc --noEmit"`
  - `"build": "node scripts/build.mjs"` (runs `tsc --noEmit` first, exits non-zero on error, then bundles & zips)
  - `"test": "node --test"` (after compiling tests via `esbuild` into a temp dir or using `--experimental-strip-types` / small test script in `scripts/test.mjs`)
- Dev dependencies: `typescript`, `esbuild`, `@super-productivity/plugin-api`, `echarts`, `fflate` (cross-platform `.zip` creation in `scripts/build.mjs`).

#### [NEW] `manifest.json`
- `id`: `"time-insights"` (lowercase kebab-case)
- `name`: `"Time Insights"`
- `manifestVersion`: `1`
- `minSupVersion`: `"18.15.0"`
- `iFrame`: `true`, `sidePanel`: `false`, `isSkipMenuEntry`: `false` *(SP automatically adds the sidebar menu entry when `iFrame: true` and `isSkipMenuEntry: false`, so `plugin.js` only registers the header button)*
- `jsonSchemaCfg`: `"config-schema.json"`
- `dataSharing`: `[]` *(explicitly declares zero off-device sharing so the install dialog doesn't show "This plugin doesn't say what data it sends")*
- `permissions`:
  - `getTasks`, `getArchivedTasks`, `getAllProjects`, `getAllTags`, `getAppState`, `getConfig`, `getDayContext`
  - `persistDataSynced`, `loadSyncedData`, `listSyncedDataKeys`, `getSecret`, `setSecret`
  - `registerHook`, `registerHeaderButton`, `onMessage`, `onReady`, `onUnload`, `showSnack`
- `hooks`: `["currentTaskChange", "action", "persistedDataChanged", "dayChange"]`
- No `nodeExecution` permission (cross-platform, zero Node execution prompt).

#### [NEW] `config-schema.json`
Contains **tracking rules & thresholds only** (no duplicate visual toggles—visual chart/insight toggles live exclusively in the in-dashboard **Customize** drawer backed by `ti:prefs` so Settings and Customize can never conflict):
- `maxBreakGapMinutes` (default `90`, min `10`, max `360`)
- `minSessionSeconds` (default `30`, min `0`, max `600`)
- `dailyGoalMinutes` (default `360` = 6h, min `30`, max `960`)
- `deepWorkThresholdMinutes` (default `25`, min `10`, max `120`)
- `retentionMonths` (default `12`, min `1`, max `60`)
- `onlyActiveDaysInAverages` (boolean, default `true`) — when `true`, daily averages & workday consistency only count active days; when `false`, divides by all calendar days in the range
- `minActiveDayMinutes` (integer, default `15`, min `1`, max `480`) — minimum tracked time on a day to qualify as an active day (prevents a quick 3-minute Sunday check-in from skewing averages or workday span)

All **11 visual toggles** (6 charts + 5 insights, all default `true`) live in `ti:prefs` and are toggled live from the in-dashboard **Customize** drawer:
- Charts: `showChartGantt`, `showChartDailyBars`, `showChartHistograms`, `showChartHourHeatmap`, `showChartEstimateAccuracy`, `showChartMonthCalendar`
- Insights: `showInsightContextSwitches`, `showInsightDeepWork`, `showInsightCallouts`, `showInsightPeriodComparison`, `showInsightWorkdaySpan`

---

### 2. Core Data Model & Storage (`src/types.ts`, `src/storage.ts`)

Compact tuple encoding keeps monthly payloads at ~20–25 KB per device:

```ts
// [startEpochSec, durationSec, taskId, projectId, kind]
// kind: 0 = work, 1 = explicit_break, 2 = idle_discarded
export type SessionTuple = [number, number, string, string, 0 | 1 | 2];

export interface ActiveSessionCheckpoint {
  taskId: string;
  projectId: string;
  startMs: number;
  startTimeSpentMs: number;
  lastHeartbeatMs: number;
  dayKey: string;
}

export interface MonthlySummary {
  month: string; // 'YYYY-MM'
  workSec: number;
  breakSec: number;
  breakCount: number;
  sessionCount: number;
  deepWorkSec: number;
  contextSwitches: number;
  byProject: Record<string, number>;
  // Histogram bucket counts for long-term trend retention
  sessionBuckets: number[];
  breakBuckets: number[];
  hourTotalsSec: number[]; // length 24
}

export interface DeviceBlob {
  schema: 1;
  deviceId: string;
  updatedAt: number;
  sessions: SessionTuple[];
  summaries: Record<string, MonthlySummary>;
  taskTitles: Record<string, string>;
  projectTitles: Record<string, string>;
  activeSession?: ActiveSessionCheckpoint | null;
}
```

Key behaviors in `src/storage.ts`:
- **Single-Writer Ownership:** Only `plugin.js` ever writes to `persistDataSynced` (`ti:dev:<deviceId>`, `ti:prefs`). The iframe (`ui.ts`) sends requests over `onMessage` (`savePrefs`, `importBackup`, `pruneNow`) so the host and iframe can never race on writes.
- **Zero-Conflict Multi-Device Discovery (`listSyncedDataKeys`):** Each device stores its machine-local `deviceId` via `getSecret`/`setSecret` (`ti_device_id_v1`, automatically purged on uninstall, with `localStorage` fallback). Devices write *only* to `ti:dev:<deviceId>`. To load all devices' sessions, `storage.ts` uses `PluginAPI.listSyncedDataKeys('ti:dev:')` (eliminating any shared index blob race!), with a self-healing `ti:devices` fallback only if `typeof PluginAPI.listSyncedDataKeys !== 'function'`. Handle `loadSyncedData(key) === null` gracefully since a key can disappear between listing and loading.
- **Retention & Auto-Rollup:**
  - Runs on plugin startup (and after import/config change), never during a hot task switch.
  - Any `SessionTuple` older than `retentionMonths` (default `12`) is folded into `summaries['YYYY-MM']` and pruned from `sessions`. Any `taskTitles` / `projectTitles` entries no longer referenced by remaining `sessions` or `summaries` are pruned at the same time so deleted tasks stay readable within the retention window without unbounded growth.
  - Optional pre-prune warning banner inside the dashboard ("X sessions from YYYY-MM will be rolled up soon — Export raw JSON backup").
- **Deduplication:** When merging across devices or importing a JSON backup, deduplicate tuples by composite key `${startSec}:${taskId}:${kind}` (keeping the longer/reconciled record if duplicates differ).
- **UI Preferences key (`ti:prefs`):** Stores selected tab, selected project/tag filters, and any quick overrides toggled in the in-dashboard Customize drawer.

---

### 3. Real-Time Logger & Hybrid Break Detection (`src/logger.ts`, `src/plugin.ts`)

- **Session Start / Switch / Stop (`Hooks.CURRENT_TASK_CHANGE`):**
  - Handles `{ previous, current }` transitions.
  - Uses `getDayContext()` (`todayStr`, `startOfNextDayDiffMs`) so late-night work before the configured day-start offset is attributed to the right logical workday.
  - **Idle reconciliation on close (midnight-safe):** Snapshots total `task.timeSpent` (not single-day `timeSpentOnDay[dayKey]`) on session start and computes `spTimeDelta = task.timeSpent - startTimeSpent` on close—completely immune to midnight or day-start-offset rollovers. If `wallClockDelta > spTimeDelta + toleranceMs` (e.g., 15s), clamps the work session to `spTimeDelta` (so discarded idle time never inflates focus stats) and records the remainder as `kind = 2` (`idle_discarded`) so the timeline stays honest.
  - **Micro-click filter:** Drops work tuples shorter than `minSessionSeconds` (default `30s`).
  - **Explicit breaks (`Hooks.ACTION` with fast sync guard):** Uses an immediate synchronous filter `if (!WATCHED_ACTIONS.has(action.type)) return;` so high-frequency NgRx ticks incur ~0 overhead. Treats explicit Pomodoro/Take-a-Break action strings as best-effort enrichment, with implicit gap detection as the reliable backbone.
- **Crash / Restart Recovery:**
  - Persists `activeSession` checkpoint immediately when a task starts, updates `lastHeartbeatMs` every **5 minutes** (debounced, only while a task is active).
  - On `onReady`, if an orphaned `activeSession` exists and isn't currently running, closes it at `lastHeartbeatMs` (clamped by `timeSpentOnDay` delta) and clears the checkpoint.
- **Host Registration & Lifecycle (`src/plugin.ts`):**
  - Compiled as an IIFE (`no import/export`, `no top-level await`). Registers hooks and `registerHeaderButton({ id: 'time-insights-btn', label: 'Time Insights', icon: 'insights', onClick: () => PluginAPI.showIndexHtmlAsView() })` synchronously at load.
  - All async startup (`getSecret`, `loadSyncedData`, `getDayContext`, crash checkpoint recovery, retention rollup) runs inside `PluginAPI.onReady(async () => { ... })`.
  - Listens to `Hooks.DAY_CHANGE` (`{ todayStr }`) to re-read `getDayContext()` when the logical day rolls over or `startOfNextDayDiffMs` changes.
  - Listens to `Hooks.PERSISTED_DATA_CHANGED` (idempotently) to refresh cached device blobs after remote sync.
  - Registers `PluginAPI.onUnload?.(() => { ... })` synchronously: clears heartbeat interval and fires any final `persistDataSynced` call *without* awaiting before it (since SP does not await returned promises from `onUnload`).
  - Handles `onMessage` requests from the iframe (`getSnapshot`, `savePrefs`, `importBackup`, `pruneNow`).

---

### 4. Analytics Engine (`src/analytics.ts`)

Pure, side-effect-free TypeScript functions (100% unit-testable in Node):
- **Retroactive SP Blending (No Parent/Subtask Double-Counting):** Merges `sessions` + `summaries` with SP's built-in `timeSpentOnDay`, `breakTime`, `breakNr`, `workStart`, and `workEnd` (from `getTasks()`, `getArchivedTasks()`, `getAllProjects()`, `getAppState()`). Only sums **leaf tasks** (`!task.subTaskIds?.length`) so parent tasks that aggregate subtask times are never double-counted. Any day/month that has SP totals but zero logged sessions is flagged with `source: 'daily_only'` so the UI displays a subtle badge.
- **Hybrid Break Derivation:** Combines explicit `kind = 1` break tuples with implicit gaps between consecutive work sessions on the same logical workday where `0 < gap <= maxBreakGapMinutes * 60` (avoiding double-counting overlapping explicit breaks).
- **Datasets Produced:**
  1. `buildGanttData(range)` — work blocks, break blocks, idle blocks, and live ticking anchor for `Today`; 7 stacked day rows for `Week`.
  2. `buildDailyBars(range, groupBy: 'project' | 'tag')` — stacked durations per day + `dailyGoalMinutes` line.
  3. `buildHistograms(range)` — session length buckets (`<5m`, `5–15m`, `15–25m`, `25–45m`, `45–60m`, `60–90m`, `90m+`) and break length buckets (`<2m`, `2–5m`, `5–15m`, `15–30m`, `30–60m`, `60m+`).
  4. `buildHourHeatmap(range)` — 7×24 (or day×hour) focus intensity matrix.
  5. `buildEstimateAccuracy(tasks, range)` — estimated vs. actual ms per project and top tasks, variance %.
  6. `buildMonthCalendar(month)` — daily totals array for GitHub-style calendar grid.
- **Insights Produced:**
  - Context switches (task switches & project switches, total + per hour).
  - Deep work (longest uninterrupted work session, % of work time in sessions ≥ `deepWorkThresholdMinutes`).
  - Smart coaching callouts (rule-based, deterministic: e.g., fragmented focus, stretch > 2h without break, peak focus 3-hour window, afternoon slump).
  - Period-over-period comparisons (current vs. previous week/month deltas).
  - Workday span & drift (avg start/end clock, std-dev consistency score, evening spillover past 19:00).
  - **Configurable active-day averaging:** Controlled by `onlyActiveDaysInAverages` (default `true`) and `minActiveDayMinutes` (default `15`). When enabled, daily averages and workday consistency count only days with `>= minActiveDayMinutes` tracked and display `"X active days"` alongside the average; when disabled, averages divide by all calendar days in the range.

---

### 5. Isolated Charting Adapter (`src/charts.ts`)

**Only file in the repo that imports `echarts`.**

Tree-shaken imports:
```ts
import * as echarts from 'echarts/core';
import { BarChart, HeatmapChart, CustomChart, LineChart } from 'echarts/charts';
import {
  GridComponent,
  TooltipComponent,
  LegendComponent,
  MarkLineComponent,
  CalendarComponent,
  VisualMapComponent,
  DataZoomComponent,
} from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';
```

Includes a `ResizeObserver` per mounted container so ECharts canvases resize smoothly when the Super Productivity window resizes or the sidebar toggles, plus `DataZoomComponent` on the Gantt timeline and dense 30-day charts for zooming into busy periods.

Exposes a library-agnostic interface consumed by `src/ui.ts`:
```ts
export interface ChartHandle {
  update(data: unknown, theme: ChartTheme): void;
  resize(): void;
  dispose(): void;
}

export interface ChartAdapter {
  mountGantt(el: HTMLElement, data: GanttData, theme: ChartTheme): ChartHandle;
  mountDailyBars(el: HTMLElement, data: DailyBarsData, theme: ChartTheme): ChartHandle;
  mountHistogram(el: HTMLElement, data: HistogramData, theme: ChartTheme): ChartHandle;
  mountHourHeatmap(el: HTMLElement, data: HourHeatmapData, theme: ChartTheme): ChartHandle;
  mountEstimateAccuracy(el: HTMLElement, data: EstimateAccuracyData, theme: ChartTheme): ChartHandle;
  mountMonthCalendar(el: HTMLElement, data: MonthCalendarData, theme: ChartTheme): ChartHandle;
}
```
Reads Super Productivity's computed CSS theme variables (`--bg`, `--card-bg`, `--text-color`, `--text-color-muted`, `--divider-color`, `--c-primary`, `--is-dark-theme`) at mount time and watches for live theme changes via `MutationObserver` on `document.documentElement` so charts re-theme immediately when the user switches dark/light mode.

`src/template.html` leverages Super Productivity's injected **UI Kit** (`@layer sp-ui-kit` classes: `.page-header`, `.stack`, `.row`, `.actions`, `.grid`, `.card`, `.callout`, `.chip`, `.btn-primary`, `.btn-outline`, `.btn-text`, `.btn-icon`, `<dialog>`, and Material Symbols `.material-icons`) so custom CSS stays minimal (widening `.page` to `max-width: 1280px` for the dashboard grid).

---

### 6. Dashboard UI & Export/Import (`src/ui.ts`, `src/export.ts`, `src/template.html`)

- **Top bar:** Tab switcher (`Today` | `Last 7 Days` | `Month`), date/month stepper, Project filter, Tag filter, `Refresh`, `Export / Backup`, and `Customize` (in-dashboard popover to toggle all 6 charts & 5 insights instantly, syncing to prefs).
- **Live ticking bar (Today tab only):** A lightweight `setInterval` *inside `index.html`* updates the active task's running duration while the dashboard is open; cleared immediately on tab/view close.
- **Data Export & Import (`src/export.ts`):**
  - **Export Raw JSON Backup:** Downloads all devices' raw `sessions` + `summaries` as `time-insights-backup-YYYY-MM-DD.json`.
  - **Export CSV:** Downloads flattened session rows (`date, start, end, duration_min, task, project, kind`) for Excel/Python.
  - **Import JSON Backup:** File picker that parses, validates schema, deduplicates, merges into local/imported device blob, and refreshes charts.
- **Subtle resolution badges:** When viewing pre-install dates (where only SP `timeSpentOnDay` exists), displays `"Daily total only (logged before plugin install)"` rather than empty or misleading charts.

---

### 7. Build & Packaging Pipeline (`scripts/build.mjs`)

1. Run `tsc --noEmit` (aborts build on any type error).
2. `esbuild` bundle `src/plugin.ts` → `dist/plugin.js` (IIFE, ES2020, minified).
3. `esbuild` bundle `src/ui.ts` → in-memory JS string (IIFE, ES2020, minified, tree-shaken ECharts included).
4. Inject the bundled JS into `src/template.html` safely using a replacement callback (`html.replace('/*INLINE_APP*/', () => safeJs)`) after escaping `</script` → `<\/script` (prevents `$&`/`$$` corruption and premature `</script>` closing) → write `dist/index.html`.
5. Copy `manifest.json` and `config-schema.json` into `dist/`.
6. Create a flat `.zip` archive (`dist/time-insights-v0.1.0.zip`) using `fflate.zipSync` containing only `manifest.json`, `config-schema.json`, `plugin.js`, and `index.html` at the ZIP root.

---

## Verification Plan

### Automated Tests
After scaffolding, run:
```bash
npm run typecheck
npm test
npm run build
```
Test coverage targets:
- **`logger.test.ts`**: Task start/pause/switch transitions, idle time clamping against `timeSpentOnDay`, micro-click filtering, explicit break events, crash checkpoint recovery, day-start offset (`startOfNextDayDiffMs`).
- **`storage.test.ts`**: Per-device blob isolation, cross-device merge & deduplication, configurable retention window & automatic monthly rollup, backup JSON round-trip.
- **`analytics.test.ts`**: Hybrid break derivation (no double-counting), daily bar grouping by project & tag, session/break histograms, hour heatmap indexing, context switch count, deep-work %, callout rules, retroactive `daily_only` blending.
- **Build verification**: Confirm `dist/time-insights-v0.1.0.zip` contains flat root entries (`manifest.json`, `config-schema.json`, `plugin.js`, `index.html`) and report exact bundle sizes.

### Manual Verification
1. Install `dist/time-insights-v0.1.0.zip` in Super Productivity via **Settings → Plugins → Community → Install from file**.
2. Confirm no `nodeExecution` permission prompt appears and **Time Insights** appears in both the header bar and sidebar menu.
3. Verify pre-install SP history populates immediately with `"Daily total only"` badges where applicable.
4. Start/switch/pause a task, take a short break, and verify the **Today** Gantt timeline shows the live ticking block, completed session block, and break gap.
5. Toggle individual charts & insights from **Settings** and from the in-dashboard **Customize** drawer; confirm changes persist across closing/reopening the view.
6. Test **Export JSON**, **Export CSV**, and **Import JSON** (verify imported data deduplicates cleanly).
7. Verify dark and light theme readability in Super Productivity Desktop.
