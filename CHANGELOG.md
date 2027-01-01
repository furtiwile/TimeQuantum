# Changelog

## v0.2.2

**Gantt Timeline & Editing**
- Click any Gantt segment (work, explicit breaks, derived gaps, discarded idle) to edit or recover it with full parity to the Activity tab
- Shift+click noted Gantt bars for the formatted notes reader, plus inline Copy / View reader buttons in the Activity Editor
- Click an empty Gantt slot to open Add Entry pre-filled with the bounded open gap (DST-, day-cutoff-, cross-midnight-, and live-session-aware)
- Added `+ Add Entry` button to the Gantt header, luminance-based bar label contrast, explicit ZRender cursors, `HH:MM` slider labels, and clipped corner radii
- Enabled the `Notes` filter pill and idle recovery button in the Activity Log; fixed non-adjacent merge checks and single-day in-place collapse

**Enhanced Data & Backup (zero new permissions)**
- Per-device backup health card tracking last full backup, last 5 backups history, exact deltas, and a 30-day overdue reminder (`Off`/`7d`/`14d`/`30d`)
- Default 1-click `.json.gz` backups with plain `.json`, Sessions CSV, Habits CSV, and collapsible Custom / Selective Export
- Canonical `integrityHash` checksums plus `taskRepeatCfgIds`, `noteUpdatedAt`, and `habitEditUpdatedAt`
- Dry-run **Verify Backup File** (loads cold yearly archives without mutating live data) and checked-by-default safety backup before import

**Core Fixes & Data Integrity**
- Preserved `taskNotes` and `taskRepeatCfgIds` in `YearlyArchiveBlob` before hot-note pruning; merged orphan remote notes
- Recomputed `MonthlySummary` authoritatively from yearly archives (fixes double-counting on backup re-import & historical edits)
- Timestamped LWW for multi-device notes and habit edits, plus guarded `updateTask` note write-back (`updateTask` permission added to `manifest.json`)
- Fixed crash recovery discarding valid work as `IDLE_DISCARDED`, `BREAK` + `IDLE_DISCARDED` double-logging, Month/Year `periodGoalMin`, live session double-counting, filtered break derivation, MTD/YTD pacing, future-day streaks/habits, DST/overlap math, `hashValue64` collisions, and CSV formula injection
- Fixed Activity Editor task-switch corruption, `00:00–00:00` 24h wrap, popover stacking, `CloseWatcher` Escape handling, Compare 31st-day bug, and mobile dialog scrolling
- Isolated demo builds into `dist-demo/`, switched bundled JS to pure ASCII, and removed `additionalProperties: false` from `config-schema.json`

**Performance & Power Efficiency**
- Cached `combinedOwnNotes` for `mergedStoreMemo` hits, split `ownStoreDirty` vs `remoteStoreDirty`, serialized `runMaintenance`/archive RMW, and fixed `A -> B -> A` lost write in `flushPersistOwnBlob`
- Restricted `dailyOnly` scans, reused `workSecByDay` in `buildWeeklyTrend`, gated analytics by active tab/toggles, and added cached `getLocalHourInfo` + habit memoization
- Preserved ECharts `dataZoom`/legend state, added `selectKey` projections, skipped redundant `ResizeObserver`/offscreen repaints, paused live timers & deferred `DATA_CHANGED` when unfocused or dialogs are open, and honored `disableChartAnimations` / `prefers-reduced-motion`
