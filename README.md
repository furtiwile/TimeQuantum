# TimeQuantum

A local-first **Super Productivity** plugin for real-time session & break tracking, long-term habit & telemetry persistence, in-plugin editing, and interactive analytics powered by tree-shaken **Apache ECharts**.

- **Zero external data sharing** (`"dataSharing": []`)
- **No Node.js permissions** (works on Desktop, Web, and Mobile)
- **Fully self-contained** (JS & ECharts inlined into `index.html`, works 100% offline)

---

## Key Features

- **Views & Global Timeframe** — Switch between **Overview**, **Activity**, and **Habits** across **Today**, **7 Days**, **Month**, and **Year** with a day/month/year calendar picker.
- **20 Toggleable Charts & Insights** — Gantt timeline (with zoom clipping, inline labels, and configurable edge padding), stacked daily bars, focus ratio & breakdown donuts, 12-week trend, focus vs. fragmentation, fatigue curve, workday start/end drift, histograms, hour/month/year heatmaps, estimate accuracy, habits & focus correlation, task completion & velocity, daily goal history, reschedules & recurring outcomes (`done` / `skipped` / `missed`), plan adherence, historical tag breakdown, and per-device breakdown.
- **In-Plugin Editing** — Add/edit work sessions, convert derived break gaps, autocomplete task titles, pick times with themed `HH:MM` and calendar popovers, handle overnight day-end spillover, and undo deletes for 10 seconds.
- **Long-Term Storage & Split Compression** — Syncs per-device blobs (`ti:dev:<id>`) with automatic retention rollups, JSON/CSV export & import, and split task notes (plain JSON for recent days + daily-rolled DEFLATE archive) with an on-demand size/savings estimator.
- **Performance & UX** — Adaptive refresh throttling, hover-safe deferred chart updates, in-place DOM/chart diffing, startup defaults (view, timeframe, grouping, project/tag filters), and editable friendly device labels.

---

## Installation

1. Download the latest `time-quantum-v*.zip` from [Releases](../../releases) (or build it locally below).
2. In Super Productivity: **Settings → Plugins → Community → Install from file** → select the ZIP.
3. Open **TimeQuantum** from the header bar or sidebar.

> **Requires:** Super Productivity `18.15.0+` (and Node.js `20.15+` to build from source).

---

## Development

```bash
npm install          # Install dev dependencies
npm run typecheck    # Strict TypeScript check
npm test             # Run unit tests
npm run test:coverage
npm run build        # Bundle & write flat ZIP + SHA-256 to dist/
```

To publish a new release, bump `version` in **both** `manifest.json` and `package.json` and push to `main`. GitHub Actions builds the ZIP, generates its SHA-256, and creates the release automatically.

---

## Architecture

```text
src/
├── domain/          # Core types, config normalization, time helpers, interfaces
├── application/     # Pure analytics, session logger, editor, telemetry, compression, retention
├── infrastructure/  # ECharts adapter (isolated), synced storage, download & logger adapters
└── entrypoints/     # plugin.ts (host IIFE) + ui.ts & UI components (iframe)
```

---

## License

Copyright (C) 2026 **furtiwile**

Licensed under the **GNU Affero General Public License v3.0** (`AGPL-3.0-only`). See [LICENSE](LICENSE).
