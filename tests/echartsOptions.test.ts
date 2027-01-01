import assert from 'node:assert/strict';
import test from 'node:test';
import type { ChartTheme } from '../src/domain/interfaces';
import {
  baseTooltip,
  buildDonutOption,
  chartKey,
  escapeHtml,
  readThemeFromCss,
} from '../src/infrastructure/echarts/chartCore';
import { buildCalendarHeatmapOption } from '../src/infrastructure/echarts/calendarCharts';
import { buildGanttOption } from '../src/infrastructure/echarts/ganttChart';
import {
  buildDailyBarsOption,
  buildWeeklyTrendOption,
  buildWorkdayDriftOption,
  buildYearMonthlyBarsOption,
} from '../src/infrastructure/echarts/dailyAndWeeklyCharts';
import {
  buildBreakdownDonutOption,
  buildEstimateAccuracyOption,
  buildFatigueCurveOption,
  buildFocusRatioOption,
  buildFocusTrendOption,
  buildHistogramOption,
  buildHourHeatmapOption,
  buildTopTasksOption,
} from '../src/infrastructure/echarts/insightCharts';
import {
  buildDeviceBreakdownOption,
  buildGoalHistoryOption,
  buildHabitsOption,
  buildHabitsTrendOption,
  buildPlanAdherenceOption,
  buildRescheduleOption,
  buildTagTrendOption,
  buildVelocityOption,
} from '../src/infrastructure/echarts/habitsAndTelemetryCharts';

const darkTheme: ChartTheme = {
  isDark: true,
  bg: '#141414',
  cardBg: '#1f1f1f',
  text: '#f1f5f9',
  textMuted: '#94a3b8',
  divider: 'rgba(255,255,255,0.12)',
  primary: '#3b82f6',
  success: '#10b981',
  warning: '#f59e0b',
  danger: '#ef4444',
  fontFamily: 'system-ui',
};

const lightTheme: ChartTheme = {
  ...darkTheme,
  isDark: false,
  bg: '#ffffff',
  cardBg: '#f8fafc',
  text: '#0f172a',
};

test('chartCore helpers escape HTML, build deterministic keys, donuts, and read theme from CSS', () => {
  assert.equal(escapeHtml(`<script>"a"&'b'</script>`), '&lt;script&gt;&quot;a&quot;&amp;&#39;b&#39;&lt;/script&gt;');
  assert.equal(baseTooltip(darkTheme).backgroundColor, '#27272a');
  assert.equal(baseTooltip(lightTheme).backgroundColor, '#ffffff');
  assert.equal(chartKey({ a: 1 }, darkTheme), chartKey({ a: 1 }, darkTheme));
  assert.notEqual(chartKey({ a: 1 }, darkTheme), chartKey({ a: 1 }, lightTheme));

  const emptyDonut = buildDonutOption([], '0m', 'No data', darkTheme) as {
    series: Array<{ data: Array<{ name: string }> }>;
    tooltip: { formatter: (p: { name?: string }) => string };
  };
  assert.equal(emptyDonut.series[0].data[0].name, 'No data');
  assert.equal(emptyDonut.tooltip.formatter({ name: 'No data' }), '');

  const donut = buildDonutOption(
    [
      { name: '<b>Alpha</b>', value: 60, itemStyle: { color: '#3b82f6' } },
      { name: 'Beta', value: 30, itemStyle: { color: '#10b981' } },
    ],
    '1h 30m',
    '2 items',
    lightTheme,
  ) as { tooltip: { formatter: (p: { name?: string; value?: number; percent?: number }) => string } };
  const html = donut.tooltip.formatter({ name: '<b>Alpha</b>', value: 60, percent: 67 });
  assert.ok(html.includes('&lt;b&gt;Alpha&lt;/b&gt;'));
  assert.ok(html.includes('67%'));

  // readThemeFromCss fallback with mocked DOM globals
  const origDoc = (globalThis as { document?: unknown }).document;
  const origWin = (globalThis as { window?: unknown }).window;
  const origGcs = (globalThis as { getComputedStyle?: unknown }).getComputedStyle;
  (globalThis as { document?: unknown }).document = { documentElement: {} };
  (globalThis as { window?: unknown }).window = { matchMedia: () => ({ matches: true }) };
  (globalThis as { getComputedStyle?: unknown }).getComputedStyle = () => ({
    getPropertyValue: (name: string) => (name === '--c-primary' ? '#ff0000' : ''),
  });
  try {
    const read = readThemeFromCss();
    assert.equal(read.isDark, true);
    assert.equal(read.primary, '#ff0000');

    // readThemeFromCss without window falls back safely to light theme
    delete (globalThis as { window?: unknown }).window;
    assert.equal(readThemeFromCss().isDark, false);
  } finally {
    if (origDoc === undefined) delete (globalThis as { document?: unknown }).document;
    else (globalThis as { document?: unknown }).document = origDoc;
    if (origWin === undefined) delete (globalThis as { window?: unknown }).window;
    else (globalThis as { window?: unknown }).window = origWin;
    if (origGcs === undefined) delete (globalThis as { getComputedStyle?: unknown }).getComputedStyle;
    else (globalThis as { getComputedStyle?: unknown }).getComputedStyle = origGcs;
  }

  // Non-finite value and percent in donut tooltip render safely as 0m and 0%
  const nonFiniteTip = donut.tooltip.formatter({ name: 'NaN slice', value: Number.NaN, percent: Number.NaN });
  assert.ok(nonFiniteTip.includes('0m'));
  assert.ok(nonFiniteTip.includes('0%'));
  assert.ok(!nonFiniteTip.includes('NaN%'));
});

test('buildGanttOption handles work, live, break, idle, non-work hollow/stripes, tooltip, and renderItem', () => {
  const opt = buildGanttOption(
    {
      rows: ['2026-12-21'],
      minMinute: 540,
      maxMinute: 720,
      isLive: true,
      nonWorkStyle: 'hollow',
      segments: [
        { dayKey: '2026-12-21', projectId: 'p1', taskId: 't1', rowIndex: 0, startMin: 540, endMin: 600, durationSec: 3600, startSec: 1797843600, endSec: 1797847200, rawDurationSec: 3600, sessionKey: '1797843600:3600:t1:0', kind: 'work', label: 'Build <UI>', color: '#3b82f6', parentTitle: 'Sprint', hasNotes: true, isNonWork: true },
        { dayKey: '2026-12-21', projectId: '', taskId: '', rowIndex: 0, startMin: 600, endMin: 615, durationSec: 900, startSec: 1797847200, endSec: 1797848100, rawDurationSec: 900, sessionKey: '', kind: 'break', label: 'Break', color: '#999' },
        { dayKey: '2026-12-21', projectId: '', taskId: '', rowIndex: 0, startMin: 615, endMin: 630, durationSec: 900, startSec: 1797848100, endSec: 1797849000, rawDurationSec: 900, sessionKey: '1797848100:900:t1:2', kind: 'idle', label: 'Idle', color: '#999' },
        { dayKey: '2026-12-21', projectId: 'p1', taskId: 't2', rowIndex: 0, startMin: 630, endMin: 660, durationSec: 1800, startSec: 1797849000, endSec: 1797850800, rawDurationSec: 1800, sessionKey: '', kind: 'live', label: 'Live Task', color: '#10b981' },
      ],
    },
    darkTheme,
  ) as {
    tooltip: { formatter: (p: { value?: Array<number | string> }) => string };
    series: Array<{
      data: Array<{ value: Array<number | string>; itemStyle: Record<string, unknown> }>;
      renderItem: (params: unknown, api: unknown) => { type: string; children?: unknown[] } | null;
    }>;
  };
  assert.equal(opt.series[0].data.length, 4);
  const tip = opt.tooltip.formatter({ value: opt.series[0].data[0].value });
  assert.ok(tip.includes('&lt;UI&gt;'));
  assert.ok(tip.includes('Non-Working'));
  assert.ok(tip.includes('Click to edit · Shift+click for notes'));
  assert.equal(opt.tooltip.formatter({}), '');

  // Stripes mode falls back to base color cleanly in Node (no document)
  const stripes = buildGanttOption(
    {
      rows: ['2026-12-21'],
      minMinute: 540,
      maxMinute: 600,
      isLive: false,
      nonWorkStyle: 'stripes',
      segments: [{ dayKey: '2026-12-21', projectId: 'p1', taskId: 't1', rowIndex: 0, startMin: 540, endMin: 600, durationSec: 3600, startSec: 1797843600, endSec: 1797847200, rawDurationSec: 3600, sessionKey: '1797843600:3600:t1:0', kind: 'work', label: 'Off', color: '#abc', isNonWork: true }],
    },
    lightTheme,
  ) as { series: Array<{ data: Array<{ itemStyle: { color: string } }> }> };
  assert.equal(stripes.series[0].data[0].itemStyle.color, '#abc');

  const wideGroup = opt.series[0].renderItem(
    { coordSys: { x: 0, y: 0, width: 500, height: 100 } },
    {
      value: (idx: number) => opt.series[0].data[0].value[idx],
      coord: ([x]: [number, number]) => [x === 540 ? 10 : 210, 50],
      size: () => [10, 40],
      style: () => ({}),
    },
  );
  assert.equal(wideGroup?.type, 'group');

  const clippedOut = opt.series[0].renderItem(
    { coordSys: { x: 400, y: 0, width: 100, height: 100 } },
    {
      value: (idx: number) => opt.series[0].data[1].value[idx],
      coord: () => [10, 50],
      size: () => [10, 40],
      style: () => ({}),
    },
  );
  assert.equal(clippedOut, null);

  // maxMinute <= minMinute and non-finite coords are guarded cleanly
  const badBounds = buildGanttOption(
    { rows: ['2026-12-21'], minMinute: 600, maxMinute: 600, isLive: false, segments: [] },
    darkTheme,
  ) as { xAxis: { min: number; max: number } };
  assert.ok(badBounds.xAxis.max > badBounds.xAxis.min);
  const nonFiniteCoord = opt.series[0].renderItem(
    { coordSys: { x: 0, y: 0, width: 500, height: 100 } },
    {
      value: (idx: number) => opt.series[0].data[0].value[idx],
      coord: () => [Number.NaN, 50],
      size: () => [10, Number.NaN],
      style: () => ({}),
    },
  );
  assert.equal(nonFiniteCoord, null);
});

test('calendar, daily, weekly, drift, and year chart option builders produce valid options', () => {
  const cal = buildCalendarHeatmapOption(
    '2026-12',
    [['2026-12-21', 90]],
    Number.NaN,
    22,
    true,
    darkTheme,
    (v) => `<b>${v}</b>`,
  ) as {
    visualMap: { max: number };
    tooltip: { formatter: (p: { value?: [string, number] }) => string };
  };
  assert.equal(cal.visualMap.max, 1);
  assert.ok(cal.tooltip.formatter({ value: ['2026-12-21', 90] }).includes('&lt;b&gt;90&lt;/b&gt;'));
  assert.equal(cal.tooltip.formatter({}), '');

  const dailyEmpty = buildDailyBarsOption(
    { days: ['2026-12-21'], dailyOnlyDays: ['2026-12-21'], series: [], goalMinutes: 240 },
    lightTheme,
  ) as { series: Array<{ name: string }>; tooltip: { formatter: (p: unknown[]) => string } };
  assert.equal(dailyEmpty.series[0].name, 'Tracked');
  assert.ok(dailyEmpty.tooltip.formatter([{ dataIndex: 0, seriesName: 'Tracked', value: 30, color: '#3b82f6' }]).includes('Daily total only'));

  const dailyLong = buildDailyBarsOption(
    {
      days: Array.from({ length: 12 }, (_, i) => `2026-12-${String(i + 1).padStart(2, '0')}`),
      dailyOnlyDays: [],
      series: [{ id: 'p1', name: 'Alpha', color: '#3b82f6', valuesMin: Array(12).fill(30) }],
      goalMinutes: 60,
    },
    darkTheme,
  ) as { dataZoom?: unknown[] };
  assert.ok(Array.isArray(dailyLong.dataZoom));

  const drift = buildWorkdayDriftOption(
    { labels: ['21/12'], startMin: [540], endMin: [1020], spanMin: [480], startRefMin: 550, endRefMin: 1000, startRefLabel: 'Avg start', endRefLabel: 'Avg end' },
    darkTheme,
  ) as { tooltip: { formatter: (p: Array<{ dataIndex?: number }>) => string } };
  assert.ok(drift.tooltip.formatter([{ dataIndex: 0 }]).includes('09:00'));

  const driftNonFinite = buildWorkdayDriftOption(
    { labels: ['21/12'], startMin: [Number.NaN], endMin: [Number.POSITIVE_INFINITY], spanMin: [0], startRefMin: null, endRefMin: null, startRefLabel: '', endRefLabel: '' },
    lightTheme,
  ) as { yAxis: { min: number; max: number } };
  assert.equal(Number.isFinite(driftNonFinite.yAxis.min), true);
  assert.equal(Number.isFinite(driftNonFinite.yAxis.max), true);

  const hist = buildHistogramOption({ title: 'Sessions', labels: ['<5m'], counts: [2], unit: '<b>sess</b>' }, darkTheme, '#3b82f6') as {
    tooltip: { formatter: (p: Array<{ name?: string; value?: number }>) => string };
  };
  assert.ok(hist.tooltip.formatter([{ name: '<5m', value: 2 }]).includes('&lt;b&gt;sess&lt;/b&gt;'));

  const heatBad = buildHourHeatmapOption({ days: ['Mon'], hours: [9], cells: [[0, 0, 30]], maxMinutes: Number.NaN }, darkTheme) as {
    visualMap: { max: number };
  };
  assert.equal(heatBad.visualMap.max, 1);

  const driftEmpty = buildWorkdayDriftOption(
    { labels: [], startMin: [], endMin: [], spanMin: [], startRefMin: null, endRefMin: null, startRefLabel: '', endRefLabel: '' },
    lightTheme,
  ) as { yAxis: { min: number; max: number } };
  assert.equal(driftEmpty.yAxis.min, 480);

  const yearOpt = buildYearMonthlyBarsOption(
    { year: '2026', months: ['2026-01'], monthTotalsMin: [120], calendarCells: [], maxDayMin: 60 },
    darkTheme,
  ) as { tooltip: { formatter: (p: Array<{ dataIndex?: number; value?: number }>) => string } };
  assert.ok(yearOpt.tooltip.formatter([{ dataIndex: 0, value: 120 }]).includes('2h'));

  const weekly = buildWeeklyTrendOption(
    {
      weeks: [{ label: 'W51', startDay: '2026-12-15', endDay: '2026-12-21', totalMin: 600, isSelected: true }],
      weeklyGoalMin: 1200,
      avgWeeklyMin: 600,
    },
    darkTheme,
  ) as { tooltip: { formatter: (p: Array<{ dataIndex?: number }>) => string } };
  assert.ok(weekly.tooltip.formatter([{ dataIndex: 0 }]).includes('10h'));
});

test('insight, habit, and telemetry chart option builders run cleanly', () => {
  assert.ok(buildHistogramOption({ title: 'Sessions', labels: ['<5m'], counts: [2], unit: 'sessions' }, darkTheme, '#3b82f6'));
  assert.ok(buildHourHeatmapOption({ days: ['Mon', '2026-12-21'], hours: [9], cells: [[0, 0, 30]], maxMinutes: 30 }, darkTheme));
  assert.ok(
    buildEstimateAccuracyOption(
      { items: [{ id: 't1', label: 'A very long task title exceeding eighteen chars', estimatedMin: 60, actualMin: 90, variancePct: 50 }], overallVariancePct: 50 },
      darkTheme,
    ),
  );
  assert.ok(buildFocusTrendOption({ labels: ['21/12'], deepWorkPct: [50], avgSessionMin: [30], switchesPerHr: [2] }, lightTheme));
  assert.ok(
    buildTopTasksOption(
      { items: [{ id: '1', label: 'Long breakdown item exceeding twenty chars', color: '#3b82f6', totalMin: 90, pctOfTotal: 100, sessionCount: 2, avgSessionMin: 45 }], totalMin: 90 },
      darkTheme,
    ),
  );
  assert.ok(buildFatigueCurveOption({ hours: [9], sessionCountByHour: [2], avgSessionMinByHour: [30], avgBreakAfterDeepMin: 10, avgBreakAfterShallowMin: 5 }, darkTheme));
  assert.ok(buildFocusRatioOption({ deepWorkMin: 60, shallowWorkMin: 30, breakMin: 10, idleMin: 5 }, darkTheme));
  assert.ok(buildFocusRatioOption({ deepWorkMin: 0, shallowWorkMin: 0, breakMin: 0, idleMin: 0 }, lightTheme));
  assert.ok(
    buildBreakdownDonutOption(
      {
        items: Array.from({ length: 8 }, (_, i) => ({
          id: `t${i}`,
          label: `Task ${i}`,
          color: '#3b82f6',
          totalMin: 10,
          pctOfTotal: 12,
          sessionCount: 1,
          avgSessionMin: 10,
        })),
        totalMin: 80,
      },
      darkTheme,
    ),
  );

  const habitData = {
    period: 'month' as const,
    days: Array.from({ length: 12 }, (_, i) => `2026-12-${String(i + 1).padStart(2, '0')}`),
    calendarCells: [],
    maxDayValue: 3,
    trendKind: 'week' as const,
    trendBuckets: [{ label: 'W1', activeEntries: 3, totalValue: 3 }],
    items: [{ id: 'h1', title: 'Read', type: 'StopWatch', isStopwatch: true, isEnabled: true, activeDays: 3, totalValue: 30, currentStreak: 2, bestStreak: 2, avgFocusOnActiveMin: 120, avgFocusOnInactiveMin: 90, focusDeltaMin: 30, values: Array(12).fill(1) }],
  };
  const habitTrendOpt = buildHabitsTrendOption(habitData, darkTheme) as {
    tooltip: { formatter: (p: Array<{ dataIndex?: number }>) => string };
  };
  assert.equal(habitTrendOpt.tooltip.formatter([{}]), '');
  assert.ok(habitTrendOpt.tooltip.formatter([{ dataIndex: 0 }]).includes('3 check-ins'));
  assert.ok(buildHabitsOption(habitData, lightTheme));
  assert.ok(buildVelocityOption({ days: ['2026-12-21'], completedCounts: [2], accuracyPctByDay: [80], totalCompleted: 2, avgCycleHours: 1.5 }, darkTheme));
  assert.ok(buildTagTrendOption({ days: ['2026-12-21'], series: [{ id: 'tag1', name: 'Deep', color: '#8b5cf6', valuesMin: [45] }] }, darkTheme));
  assert.ok(
    buildRescheduleOption(
      {
        rescheduleByDay: { days: ['2026-12-21'], counts: [1] },
        totalReschedules: 1,
        doneCount: 2,
        skippedCount: 1,
        missedCount: 0,
        recurringItems: [{ repeatCfgId: 'r1', title: 'Standup', done: 2, skipped: 1, missed: 0 }],
      },
      darkTheme,
    ),
  );
  assert.ok(buildRescheduleOption({ rescheduleByDay: { days: ['2026-12-21'], counts: [1] }, totalReschedules: 1, doneCount: 0, skippedCount: 0, missedCount: 0, recurringItems: [] }, lightTheme));
  assert.ok(buildGoalHistoryOption({ days: ['2026-12-21'], actualMin: [120], goalMin: [60], hitCount: 1, currentStreak: 1, bestStreak: 1 }, darkTheme));
  assert.ok(buildDeviceBreakdownOption({ items: [{ deviceId: 'd1', label: 'Laptop', workMin: 60, color: '#3b82f6' }], totalMin: 60 }, darkTheme));
  assert.ok(buildPlanAdherenceOption({ days: ['2026-12-21'], plannedCounts: [3], completedPlannedCounts: [2], unplannedCompletedCounts: [1], adherencePct: 67 }, darkTheme));

  // Missing dataIndex fallbacks & non-finite guards added in Round-7
  const estOpt = buildEstimateAccuracyOption(
    { items: [{ id: 't1', label: 'Est', estimatedMin: 60, actualMin: 90, variancePct: 50 }], overallVariancePct: 50 },
    darkTheme,
  ) as { tooltip: { formatter: (p: Array<{ dataIndex?: number }>) => string } };
  assert.equal(estOpt.tooltip.formatter([{}]), '');

  const topOpt = buildTopTasksOption(
    { items: [{ id: '1', label: 'Top', color: '#3b82f6', totalMin: 60, pctOfTotal: 100, sessionCount: 1, avgSessionMin: 60 }], totalMin: Number.NaN },
    darkTheme,
  ) as { tooltip: { formatter: (p: Array<{ dataIndex?: number }>) => string } };
  assert.equal(topOpt.tooltip.formatter([{}]), '');

  const weekOpt = buildWeeklyTrendOption(
    { weeks: [{ label: 'W1', startDay: '2026-12-15', endDay: '2026-12-21', totalMin: 60, isSelected: true }], weeklyGoalMin: Number.NaN, avgWeeklyMin: 60 },
    darkTheme,
  ) as { tooltip: { formatter: (p: Array<{ dataIndex?: number }>) => string } };
  assert.equal(weekOpt.tooltip.formatter([{}]), '');

  const donutBadTotal = buildBreakdownDonutOption({ items: [], totalMin: Number.NaN }, lightTheme) as {
    title: { text: string };
  };
  assert.equal(donutBadTotal.title.text, '0m');
});
