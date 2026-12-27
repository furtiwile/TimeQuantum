import type { VisualToggles } from '../../../../domain/types';

export interface ToggleDef {
  key: keyof VisualToggles;
  title: string;
  desc: string;
}

export interface ChartGroupDef {
  label: string;
  items: ReadonlyArray<ToggleDef>;
}

export type PowerBoolKey =
  | 'localOnlyHeartbeat'
  | 'deferMaintenanceToUiOpen'
  | 'enableActionHook'
  | 'enableTaskEventHooks'
  | 'syncNotesOnDevice'
  | 'liveUiRefresh'
  | 'lazyMountCharts'
  | 'disableChartAnimations'
  | 'capChartDpr';

export interface PowerToggleDef {
  key: PowerBoolKey;
  title: string;
  desc: string;
}

export const CHART_GROUPS: ReadonlyArray<ChartGroupDef> = [
  {
    label: 'Timelines & Daily',
    items: [
      { key: 'showChartGantt', title: 'Timeline (Gantt)', desc: 'Shows each work block, break, and idle span on a clock axis so you can see exactly when you focused during Today or the last 7 days.' },
      { key: 'showChartDailyBars', title: 'Daily Focus Bars', desc: 'Stacked bar chart of total tracked work per day, colored by Project, Tag, or Task, with your daily focus goal line overlaid.' },
      { key: 'showChartMonthCalendar', title: 'Monthly Calendar Heatmap', desc: 'Day-by-day color intensity grid shown on the Month tab to spot strong weeks, gaps, and rest days.' },
      { key: 'showChartYearOverview', title: 'Year Overview', desc: '12-month bar totals plus a full-year GitHub-style calendar heatmap shown on the Year tab.' },
    ],
  },
  {
    label: 'Focus & Patterns',
    items: [
      { key: 'showChartFocusRatio', title: 'Focus Ratio', desc: 'Donut split between Deep Work (at or above your deep-work threshold), Shallow Work, Breaks, and discarded Idle time.' },
      { key: 'showChartTopTasks', title: 'Breakdown', desc: 'Ranked list and donut showing where your time went, grouped by Project, Tag, or Task (with weekly target bars if set).' },
      { key: 'showChartHistograms', title: 'Session & Break Lengths', desc: 'Distribution histograms showing how long your focus blocks and breaks usually last.' },
      { key: 'showChartFatigueCurve', title: 'Break Timing & Fatigue Curve', desc: 'Plots average session length by hour of day and compares break recovery after deep vs. shallow blocks.' },
      { key: 'showChartWorkdayDrift', title: 'Workday Start / End Drift', desc: 'Tracks when you start and finish each day over time, with configurable reference lines (avg, median, p25/p75, or earliest/latest).' },
      { key: 'showChartHourHeatmap', title: 'Hour-of-Day Heatmap', desc: 'Highlights which hours across the day consistently produce your highest focused minutes.' },
    ],
  },
  {
    label: 'Trends & Habits',
    items: [
      { key: 'showChartWeeklyTrend', title: 'Last 12 Weeks', desc: 'Long-term weekly focus totals compared against your weekly target (daily goal × workdays).' },
      { key: 'showChartFocusTrend', title: 'Focus vs. Fragmentation Trend', desc: 'Tracks deep-work percentage, average session length, and context switches per hour over time.' },
      { key: 'showChartHabits', title: 'Habits & Focus Correlation', desc: 'Displays habit streaks, clickable day heatmaps, and how much more or less you focus on active vs. inactive habit days.' },
    ],
  },
  {
    label: 'Planning & Telemetry',
    items: [
      { key: 'showChartEstimateAccuracy', title: 'Estimate vs. Actual Accuracy', desc: 'Compares your planned task time estimates against actual tracked time to calibrate future estimates.' },
      { key: 'showChartVelocity', title: 'Task Completion & Velocity', desc: 'Shows how many tasks you complete each day and your average creation-to-completion cycle time.' },
      { key: 'showChartGoalHistory', title: 'Daily Goal History', desc: 'Records which past days hit your daily focus goal snapshot (even if you later change your goal) plus streaks.' },
      { key: 'showChartPlanAdherence', title: 'Plan Adherence', desc: 'Snapshots tasks planned for today once per day and compares planned completions against unplanned work.' },
      { key: 'showChartReschedule', title: 'Reschedules & Recurring Tasks', desc: 'Counts tasks pushed to later days plus recurring task outcomes (done, skipped/"won\'t do", or auto-replaced missed).' },
      { key: 'showChartTagTrend', title: 'Historical Tag Breakdown', desc: 'Tracks time per tag using frozen tag snapshots so renaming or removing tags later never rewrites history.' },
      { key: 'showChartDeviceBreakdown', title: 'Per-Device Breakdown', desc: 'Splits tracked focus time across your synced devices using the friendly labels set in Power & Device.' },
    ],
  },
];

export const CHART_TOGGLE_DEFS: ReadonlyArray<[keyof VisualToggles, string]> = CHART_GROUPS.flatMap((g) =>
  g.items.map((item) => [item.key, item.title] as [keyof VisualToggles, string]),
);

export const KPI_FEATURE_DEFS: ReadonlyArray<ToggleDef> = [
  { key: 'showInsightContextSwitches', title: 'Context-switch counter', desc: 'Shows total task switches and average switches per focused hour in the KPI row.' },
  { key: 'showInsightDeepWork', title: 'Deep-work & longest session KPI', desc: 'Displays the percentage of time spent in deep-work blocks and your longest uninterrupted session.' },
  { key: 'showInsightPeriodComparison', title: 'Period-over-period delta', desc: 'Adds green/red % change badges comparing the current range to the previous matching period.' },
  { key: 'showInsightWorkdaySpan', title: 'Workday span & consistency', desc: 'Shows your average start–end workday hours and a 0–100 schedule consistency score.' },
  { key: 'showFeatureSessionSplitMerge', title: 'Session split & merge controls', desc: 'Adds "Split in half" in the Edit Entry dialog and a merge button between adjacent Activity log rows.' },
  { key: 'showFeatureProjectGoals', title: 'Per-project weekly target bars', desc: 'Shows mini goal progress bars under projects inside the Breakdown list (configure targets in Goals).' },
  { key: 'showFeatureComparePeriods', title: 'Compare two periods button', desc: 'Shows the side-by-side period comparison icon in the top bar.' },
  { key: 'showWorkModeBadge', title: 'Active work-mode badge', desc: 'Shows a subtle pill next to the status line when filtered to Working or Non-Working.' },
];

export const CALLOUT_TOGGLE_DEFS: ReadonlyArray<ToggleDef> = [
  { key: 'showCalloutFragmentedFocus', title: 'Fragmented focus / strong deep work', desc: 'Highlights days with strong deep-work ratio (60%+) or warns when most time is fragmented into short blocks.' },
  { key: 'showCalloutLongStretch', title: 'Long stretch without break', desc: 'Alerts when a single session or back-to-back run goes long without a pause.' },
  { key: 'showCalloutHighSwitching', title: 'High context switching', desc: 'Flags periods where rapid task switching may be hurting sustained focus.' },
  { key: 'showCalloutPeakWindow', title: 'Peak focus window', desc: 'Calls out the clock window where you accumulate the most focused minutes.' },
  { key: 'showCalloutBestDeepWindow', title: 'Best deep-work window', desc: 'Identifies the time of day that produces your longest uninterrupted deep-work sessions.' },
  { key: 'showCalloutInterruptedTask', title: 'Interrupted task alert', desc: 'Highlights tasks repeatedly paused early or switched away from.' },
];

export const INSIGHT_TOGGLE_DEFS: ReadonlyArray<[keyof VisualToggles, string]> = [
  ...KPI_FEATURE_DEFS,
  { key: 'showInsightCallouts' as keyof VisualToggles, title: 'Smart coaching callouts (all)', desc: '' },
  ...CALLOUT_TOGGLE_DEFS,
].map((item): [keyof VisualToggles, string] => [item.key, item.title]);

export const DISPLAY_POWER_DEFS: ReadonlyArray<PowerToggleDef> = [
  { key: 'lazyMountCharts', title: 'Lazy-load charts on scroll', desc: 'Defers creating ECharts canvases until a card approaches the viewport. Significantly cuts initial open time and memory on phones and laptops.' },
  { key: 'disableChartAnimations', title: 'Disable chart animations', desc: 'Renders charts immediately without transition frames for snappier switches and lower GPU/CPU draw.' },
  { key: 'capChartDpr', title: 'Cap chart resolution to 1×', desc: 'Draws canvases at 1× pixel density instead of 2×–3× Retina scaling (4×–9× fewer pixels per chart — major GPU & battery win).' },
  { key: 'liveUiRefresh', title: 'Live auto-refresh while open', desc: 'Ticks the active timer banner every 15s and auto-refreshes when SP data changes. Turn off to refresh manually via the Refresh button.' },
];

export const BACKGROUND_POWER_DEFS: ReadonlyArray<PowerToggleDef> = [
  { key: 'localOnlyHeartbeat', title: 'Local-only heartbeat checkpoint', desc: 'Writes only a ~150B local checkpoint instead of stringifying, gzipping, and syncing your entire history while a timer is running.' },
  { key: 'deferMaintenanceToUiOpen', title: 'Defer startup & daily scans', desc: 'Skips cold-start archive, habits, telemetry, and rollup scans until you open TimeQuantum — keeps app boot fast on mobile and laptops.' },
  { key: 'enableActionHook', title: 'Track breaks & reschedules (ACTION hook)', desc: 'Biggest idle battery win when turned off. Loses explicit SP break clicks and real-time reschedules; derived break gaps between sessions still work.' },
  { key: 'enableTaskEventHooks', title: 'Track completions & recurring skips', desc: 'Records task completion velocity and recurring "won\'t do" deletions immediately. Session tracking and time totals stay unaffected when off.' },
  { key: 'syncNotesOnDevice', title: 'Sync & compress task notes here', desc: 'When off, this device skips loading and DEFLATE-compressing task notes. Notes edited here still sync normally from your other devices.' },
];
