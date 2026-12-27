import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { pathToFileURL, fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const srcDir = path.join(root, 'src');
const outDir = path.join(root, '.tmp-bench');

const TODAY_STR = '2026-12-27';
const NOW_MS = Date.parse('2026-12-27T17:30:00Z');
const NOW_SEC = Math.floor(NOW_MS / 1000);

function walkTs(dir) {
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) results.push(...walkTs(full));
    else if (entry.name.endsWith('.ts')) results.push(full);
  }
  return results;
}

function appendJsExtension(code, outFilePath) {
  const origDir = path.join(root, path.relative(outDir, path.dirname(outFilePath)));
  return code.replace(
    /(from\s+['"]|import\s*\(\s*['"]|import\s+['"])(\.\.?\/[^'"]+)(['"])/g,
    (_, prefix, spec, quote) => {
      if (spec.endsWith('.js') || spec.endsWith('.mjs') || spec.endsWith('.json')) {
        return `${prefix}${spec}${quote}`;
      }
      if (spec.endsWith('/')) return `${prefix}${spec}index.js${quote}`;
      const candidate = path.resolve(origDir, spec);
      if (fs.existsSync(candidate) && fs.statSync(candidate).isDirectory()) {
        return `${prefix}${spec}/index.js${quote}`;
      }
      return `${prefix}${spec}.js${quote}`;
    },
  );
}

function createRng(seed) {
  let s = seed | 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function buildStressDataset(demo, timeMod) {
  const rng = createRng(420261227);
  const { addDays, parseDayKey } = timeMod;
  const projectIds = demo.spData.projects.map((p) => p.id);
  const tagIds = demo.spData.tags.map((t) => t.id);

  const devices = [
    { deviceId: 'stress_ws', label: 'Workstation', sessions: [] },
    { deviceId: 'stress_lp', label: 'Laptop', sessions: [] },
    { deviceId: 'stress_ph', label: 'Phone', sessions: [] },
  ];

  const TOTAL_DAYS = 1095;
  const startDay = addDays(TODAY_STR, -(TOTAL_DAYS - 1));
  const archivedTasks = [];
  const taskTitles = { ...demo.store.taskTitles };
  const taskTags = { ...demo.store.taskTags };
  const taskProject = new Map();

  for (let i = 0; i < 5000; i++) {
    const id = `stress_t_${i}`;
    const projectId = projectIds[i % projectIds.length];
    const t1 = tagIds[i % tagIds.length];
    const t2 = tagIds[(i * 3 + 1) % tagIds.length];
    const tags = t1 === t2 ? [t1] : [t1, t2];
    const dayOffset = Math.floor((i / 5000) * TOTAL_DAYS);
    const day = addDays(startDay, dayOffset);
    const spentMin = 20 + Math.floor(rng() * 140);
    const estMin = Math.max(15, Math.round(spentMin * (0.7 + rng() * 0.7)));
    const createdMs = parseDayKey(day).getTime() - Math.floor(rng() * 5) * 86_400_000;
    const timeSpentOnDay = { [day]: spentMin * 60_000 };
    if (i % 4 === 0 && dayOffset + 1 < TOTAL_DAYS) {
      timeSpentOnDay[addDays(day, 1)] = Math.floor(spentMin * 0.4) * 60_000;
    }
    archivedTasks.push({
      id,
      title: `Task #${i}`,
      projectId,
      tagIds: tags,
      timeSpentOnDay,
      timeEstimate: estMin * 60_000,
      timeSpent: spentMin * 60_000,
      created: createdMs,
      doneOn: parseDayKey(day).getTime() + 17 * 3600_000,
      isDone: true,
    });
    taskTitles[id] = `Task #${i}`;
    taskTags[id] = tags;
    taskProject.set(id, projectId);
  }

  const sessions = [];
  const TOTAL_SESSIONS = 15_000;
  for (let i = 0; i < TOTAL_SESSIONS; i++) {
    const dayIdx = Math.floor((i * TOTAL_DAYS) / TOTAL_SESSIONS);
    const day = addDays(startDay, dayIdx);
    const dayStartSec = Math.floor(parseDayKey(day).getTime() / 1000);
    const slotInDay = i % 14;
    const startSec = dayStartSec + 8 * 3600 + slotInDay * 3600 + Math.floor(rng() * 300);
    const isBreak = slotInDay % 5 === 4;
    const durationSec = isBreak ? 300 + Math.floor(rng() * 900) : 900 + Math.floor(rng() * 2400);
    const taskId = isBreak ? '' : `stress_t_${(dayIdx * 5 + slotInDay) % 5000}`;
    const projectId = isBreak ? '' : (taskProject.get(taskId) || projectIds[0]);
    const tuple = [startSec, durationSec, taskId, projectId, isBreak ? 1 : 0];
    sessions.push(tuple);
    devices[i % devices.length].sessions.push(tuple);
  }
  sessions.sort((a, b) => a[0] - b[0]);

  const completions = [];
  const reschedules = [];
  for (let i = 0; i < 5000; i++) {
    const dayIdx = Math.floor((i * TOTAL_DAYS) / 5000);
    const day = addDays(startDay, dayIdx);
    const sec = Math.floor(parseDayKey(day).getTime() / 1000) + 16 * 3600 + (i % 3600);
    const taskId = `stress_t_${i}`;
    const projectId = taskProject.get(taskId) || projectIds[0];
    completions.push([sec, taskId, projectId, (30 + (i % 90)) * 60_000, (25 + (i % 100)) * 60_000, sec - 86_400 * (1 + (i % 7))]);
    reschedules.push([sec - 3600, taskId, projectId, day, addDays(day, 1 + (i % 4))]);
  }

  return {
    store: { ...demo.store, sessions, deviceBuckets: devices, deviceCount: devices.length, taskTitles, taskTags, completions, reschedules },
    spData: { ...demo.spData, archivedTasks },
    config: demo.config,
    prefs: demo.prefs,
  };
}

function summarizeAnalytics(res) {
  const topSum = res.charts?.topTasks?.items
    ? res.charts.topTasks.items.reduce((a, t) => a + Math.round(t.totalMin || 0), 0)
    : 0;
  return `w=${Math.round(res.totals?.workSec || 0)}s b=${Math.round(res.totals?.breakSec || 0)}s s=${res.totals?.sessionCount || 0} a=${res.activityLog?.length || 0} g=${res.charts?.gantt?.segments?.length || 0} t=${topSum}m`;
}

function stats(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const p50 = sorted[Math.floor(sorted.length * 0.5)];
  const p95 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))];
  const mean = samples.reduce((a, b) => a + b, 0) / samples.length;
  const min = sorted[0];
  const ops = mean > 0 ? 1000 / mean : Infinity;
  return { p50, p95, mean, min, ops };
}

const pad = (str, len, right = false) => (right ? String(str).padStart(len) : String(str).padEnd(len));
const fmtOps = (ops) => (ops >= 1000 ? `${Math.round(ops).toLocaleString('en-US')}` : ops.toFixed(1));

function parseJsonOutPath(argv) {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('--json=')) return arg.slice('--json='.length);
    if (arg === '--json') {
      const next = argv[i + 1];
      return next && !next.startsWith('-') ? next : path.join(root, 'dist', 'bench-results.json');
    }
  }
  return null;
}

const jsonOutPath = parseJsonOutPath(process.argv.slice(2));
const recordedSuites = [];

async function runSuite(title, cases) {
  if (typeof global.gc === 'function') global.gc();
  const suiteResults = [];
  console.log(`=== ${title} ===`);
  console.log(
    `${pad('Case', 26)} ${pad('p50', 9, true)} ${pad('p95', 9, true)} ${pad('Mean', 9, true)} ${pad('Min', 9, true)} ${pad('Ops/s', 9, true)} ${pad('Heap Δ', 9, true)}  Checksum`,
  );
  console.log('-'.repeat(138));
  for (const c of cases) {
    const warmup = c.warmup ?? 2;
    const iters = c.iters ?? 7;
    let checksum = '';
    for (let i = 0; i < warmup; i++) {
      const ctx = c.prepare ? c.prepare(i) : undefined;
      checksum = await c.run(ctx);
    }
    if (typeof global.gc === 'function') global.gc();
    const prepared = c.prepare ? Array.from({ length: iters }, (_, i) => c.prepare(i + warmup)) : null;
    const heapBefore = process.memoryUsage().heapUsed;
    const samples = [];
    for (let i = 0; i < iters; i++) {
      if (c.beforeEach) c.beforeEach();
      const t0 = performance.now();
      checksum = await c.run(prepared ? prepared[i] : undefined);
      samples.push(performance.now() - t0);
    }
    const heapDeltaKb = (process.memoryUsage().heapUsed - heapBefore) / 1024 / iters;
    const s = stats(samples);
    const heapStr = `${heapDeltaKb >= 0 ? '+' : ''}${heapDeltaKb.toFixed(1)}K`;
    suiteResults.push({
      label: c.label,
      iters,
      p50Ms: Number(s.p50.toFixed(4)),
      p95Ms: Number(s.p95.toFixed(4)),
      meanMs: Number(s.mean.toFixed(4)),
      minMs: Number(s.min.toFixed(4)),
      opsPerSec: Number.isFinite(s.ops) ? Number(s.ops.toFixed(1)) : null,
      heapDeltaKb: Number(heapDeltaKb.toFixed(2)),
      checksum,
    });
    console.log(
      `${pad(c.label, 26)} ${pad(`${s.p50.toFixed(2)}ms`, 9, true)} ${pad(`${s.p95.toFixed(2)}ms`, 9, true)} ${pad(`${s.mean.toFixed(2)}ms`, 9, true)} ${pad(`${s.min.toFixed(2)}ms`, 9, true)} ${pad(fmtOps(s.ops), 9, true)} ${pad(heapStr, 9, true)}  ${checksum}`,
    );
  }
  recordedSuites.push({ title, cases: suiteResults });
  console.log('');
}

fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });

try {
  const tmpSrcDir = path.join(outDir, 'src');
  for (const file of walkTs(srcDir)) {
    const rel = path.relative(srcDir, file).replace(/\.ts$/, '.js');
    const out = path.join(tmpSrcDir, rel);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    await esbuild.build({ entryPoints: [file], outfile: out, bundle: false, platform: 'node', format: 'esm', target: 'node20' });
    fs.writeFileSync(out, appendJsExtension(fs.readFileSync(out, 'utf8'), out), 'utf8');
  }

  const imp = (rel) => import(pathToFileURL(path.join(tmpSrcDir, rel)).href);
  const { computeAnalytics } = await imp('application/analyticsService.js');
  const { buildDemoDataset } = await imp('application/demo/demoData.js');
  const timeMod = await imp('domain/time.js');
  const hashMod = await imp('domain/hash.js');
  const typesMod = await imp('domain/types/index.js');
  const configMod = await imp('domain/config/index.js');
  const loaderMod = await imp('application/storage/mergedStoreLoader.js');
  const retentionMod = await imp('application/storage/retentionService.js');
  const archiveMod = await imp('application/storage/yearlyArchive.js');
  const compMod = await imp('application/storage/compression.js');
  const editorMod = await imp('application/tracking/sessionEditor.js');
  const loggerMod = await imp('application/tracking/sessionLogger.js');
  const trackerMod = await imp('application/tracking/telemetryTracker.js');

  const demo = buildDemoDataset(TODAY_STR);
  const stress = buildStressDataset(demo, timeMod);
  const { STORAGE_KEYS, DEFAULT_TOGGLES } = typesMod;
  const { createPowerPreset, resolveEffectiveToggles, sessionKey } = configMod;
  const fullToggles = resolveEffectiveToggles(DEFAULT_TOGGLES, createPowerPreset('full', false));
  const ultraToggles = resolveEffectiveToggles(DEFAULT_TOGGLES, createPowerPreset('ultra', true));

  const baseQuery = (tab, extra = {}) => ({
    tab,
    period: 'month',
    anchorDay: TODAY_STR,
    groupBy: 'project',
    selectedProjectId: 'all',
    selectedTagId: 'all',
    selectedWorkMode: 'all',
    workingTagIds: ['tag_deep', 'tag_review', 'tag_bug'],
    nonWorkingTagIds: ['tag_meet'],
    workingProjectIds: [],
    nonWorkingProjectIds: ['proj_life'],
    defaultWorkClassification: 'working',
    workTagConflictRule: 'working_wins',
    nonWorkGanttStyle: 'stripes',
    startOfNextDayDiffMs: 0,
    nowMs: NOW_MS,
    ...extra,
  });

  console.log(`TimeQuantum Benchmark Suite (today=${TODAY_STR}, nowMs=${NOW_MS}, gc=${typeof global.gc === 'function'})\n`);

  // 1. Analytics Views — 1-Year Demo
  await runSuite(`1. Analytics Views — 1-Year Demo (${demo.store.sessions.length} sess, ${demo.spData.archivedTasks.length} arch)`, [
    { label: 'today', warmup: 3, iters: 15, run: () => summarizeAnalytics(computeAnalytics(demo.store, demo.spData, demo.config, baseQuery('today'))) },
    { label: 'week', warmup: 3, iters: 15, run: () => summarizeAnalytics(computeAnalytics(demo.store, demo.spData, demo.config, baseQuery('week'))) },
    { label: 'month', warmup: 3, iters: 15, run: () => summarizeAnalytics(computeAnalytics(demo.store, demo.spData, demo.config, baseQuery('month'))) },
    { label: 'year', warmup: 3, iters: 15, run: () => summarizeAnalytics(computeAnalytics(demo.store, demo.spData, demo.config, baseQuery('year'))) },
    { label: 'activity', warmup: 3, iters: 15, run: () => summarizeAnalytics(computeAnalytics(demo.store, demo.spData, demo.config, baseQuery('activity', { period: 'month' }))) },
    { label: 'habits', warmup: 3, iters: 15, run: () => summarizeAnalytics(computeAnalytics(demo.store, demo.spData, demo.config, baseQuery('habits', { period: 'month' }))) },
  ]);

  // 2. Analytics Views — 3-Year Stress
  let stressYearResult = null;
  await runSuite(`2. Analytics Views — 3-Year Stress (${stress.store.sessions.length} sess, ${stress.spData.archivedTasks.length} arch, ${stress.store.completions.length} comp, ${stress.store.reschedules.length} resch)`, [
    { label: 'today', warmup: 2, iters: 9, run: () => summarizeAnalytics(computeAnalytics(stress.store, stress.spData, stress.config, baseQuery('today'))) },
    { label: 'week', warmup: 2, iters: 9, run: () => summarizeAnalytics(computeAnalytics(stress.store, stress.spData, stress.config, baseQuery('week'))) },
    { label: 'month', warmup: 2, iters: 9, run: () => summarizeAnalytics(computeAnalytics(stress.store, stress.spData, stress.config, baseQuery('month'))) },
    { label: 'year', warmup: 2, iters: 7, run: () => { stressYearResult = computeAnalytics(stress.store, stress.spData, stress.config, baseQuery('year')); return summarizeAnalytics(stressYearResult); } },
    { label: 'week (groupBy: tag)', warmup: 2, iters: 9, run: () => summarizeAnalytics(computeAnalytics(stress.store, stress.spData, stress.config, baseQuery('week', { groupBy: 'tag' }))) },
    { label: 'week (groupBy: task)', warmup: 2, iters: 9, run: () => summarizeAnalytics(computeAnalytics(stress.store, stress.spData, stress.config, baseQuery('week', { groupBy: 'task' }))) },
    { label: 'year (working only)', warmup: 2, iters: 7, run: () => summarizeAnalytics(computeAnalytics(stress.store, stress.spData, stress.config, baseQuery('year', { selectedWorkMode: 'working' }))) },
    { label: 'year (project-filtered)', warmup: 2, iters: 7, run: () => summarizeAnalytics(computeAnalytics(stress.store, stress.spData, stress.config, baseQuery('year', { selectedProjectId: 'proj_api' }))) },
    { label: 'year (Full preset)', warmup: 2, iters: 7, run: () => summarizeAnalytics(computeAnalytics(stress.store, stress.spData, stress.config, baseQuery('year', { toggles: fullToggles }))) },
    { label: 'year (Ultra preset)', warmup: 2, iters: 7, run: () => summarizeAnalytics(computeAnalytics(stress.store, stress.spData, stress.config, baseQuery('year', { toggles: ultraToggles }))) },
  ]);

  // 3. Domain Primitives (time.ts & hash.ts)
  const rngPrim = createRng(99);
  const timestampsMs = Array.from({ length: 20_000 }, () => NOW_MS - Math.floor(rngPrim() * 1095 * 86_400_000));
  const dayKeysForMin = timestampsMs.map((ms) => timeMod.formatDayKey(ms, 0));
  const bigStr250k = 'TimeQuantum-bench-payload-0123456789abcdef\n'.repeat(Math.ceil(250_000 / 43)).slice(0, 250_000);

  await runSuite('3. Domain Primitives (time.ts & hash.ts)', [
    { label: 'formatDayKey x20k', warmup: 2, iters: 11, run: () => { let last = ''; for (let i = 0; i < 20_000; i++) last = timeMod.formatDayKey(timestampsMs[i], 0); return last; } },
    { label: 'minuteOfDay x20k', warmup: 2, iters: 11, run: () => { let sum = 0; for (let i = 0; i < 20_000; i++) sum += timeMod.minuteOfDay(timestampsMs[i], dayKeysForMin[i]); return `sum=${Math.round(sum)}`; } },
    { label: "getRangeDays('year') x500", warmup: 2, iters: 9, run: () => { let cnt = 0; for (let i = 0; i < 500; i++) cnt += timeMod.getRangeDays('year', TODAY_STR).current.length; return `days=${cnt}`; } },
    { label: 'hashString64 (250KB)', warmup: 3, iters: 15, run: () => hashMod.hashString64(bigStr250k) },
    { label: 'hashValue64 (year res)', warmup: 3, iters: 15, run: () => hashMod.hashValue64(stressYearResult) },
  ]);

  // 4. Storage, Sync & Compression
  const makeBlob = (deviceId, sessions, completions = [], reschedules = []) => ({
    schema: 1, deviceId, deviceLabel: deviceId, updatedAt: NOW_MS,
    sessions, summaries: {}, taskTitles: { ...stress.store.taskTitles }, projectTitles: { ...stress.store.projectTitles },
    completions, reschedules, recurringEvents: [], recurringTitles: {}, dailyGoals: {}, planSnapshots: {},
    habits: {}, deletedHabitIds: [], deletedSessionKeys: [], activeSession: null,
  });

  const syncKv = new Map();
  const devBlobs = stress.store.deviceBuckets.map((bucket, idx) =>
    makeBlob(bucket.deviceId, bucket.sessions, stress.store.completions.filter((_, i) => i % 3 === idx), stress.store.reschedules.filter((_, i) => i % 3 === idx)),
  );
  for (let i = 1; i < devBlobs.length; i++) {
    syncKv.set(`${STORAGE_KEYS.DEVICE_KEY_PREFIX}${devBlobs[i].deviceId}`, JSON.stringify(devBlobs[i]));
  }
  const years = ['2024', '2025', '2026'];
  for (const yr of years) {
    const arch = archiveMod.createEmptyYearlyArchive('stress_ws', yr);
    arch.updatedAt = NOW_MS;
    arch.sessions = stress.store.sessions.filter((s) => timeMod.formatDayKey(s[0] * 1000, 0).slice(0, 4) === yr);
    arch.completions = stress.store.completions.filter((c) => timeMod.formatDayKey(c[0] * 1000, 0).slice(0, 4) === yr);
    arch.reschedules = stress.store.reschedules.filter((r) => r[3].slice(0, 4) === yr);
    syncKv.set(archiveMod.archiveKey('stress_ws', yr), archiveMod.compressYearlyArchive(arch));
  }
  const fakeBackend = {
    loadSyncedData: async (k) => (syncKv.has(k) ? syncKv.get(k) : null),
    persistDataSynced: async (k, v) => { syncKv.set(k, v); },
    listSyncedDataKeys: async (prefix = '') => [...syncKv.keys()].filter((k) => k.startsWith(prefix)),
  };

  const benchNotes = {};
  for (let i = 0; i < 500; i++) {
    benchNotes[`stress_t_${i * 10}`] = `Notes for task ${i}: reviewed architecture, updated tests, verified edge cases.\n- Action item ${i}a\n- Action item ${i}b`;
  }
  const baseNotesInfo = { mode: 'after_days', days: 7, recentBytes: 12000, archiveBytes: 8000, recentCount: 250, archiveCount: 250, lastRollupDay: TODAY_STR };
  const rollupCfg = { ...stress.config, retentionMonths: 6 };

  await runSuite('4. Storage, Sync & Compression', [
    {
      label: 'loadMergedStore (cold)',
      warmup: 1, iters: 5,
      beforeEach: () => loaderMod.clearStorageMemoCaches(),
      run: async () => {
        const res = await loaderMod.loadMergedStore(fakeBackend, devBlobs[0].deviceId, devBlobs[0], stress.config, NOW_MS, 0, {}, undefined, false, years);
        return `sess=${res.sessions.length} pend=${res.pendingRollupCount}`;
      },
    },
    {
      label: 'loadMergedStore (warm)',
      warmup: 2, iters: 7,
      run: async () => {
        const res = await loaderMod.loadMergedStore(fakeBackend, devBlobs[0].deviceId, devBlobs[0], stress.config, NOW_MS, 0, {}, undefined, false, years);
        return `sess=${res.sessions.length} pend=${res.pendingRollupCount}`;
      },
    },
    {
      label: 'applyRetentionRollup',
      warmup: 1, iters: 5,
      prepare: () => makeBlob('stress_ws', stress.store.sessions.slice()),
      run: (blob) => `rolled=${retentionMod.applyRetentionRollup(blob, rollupCfg, NOW_MS, 0)}`,
    },
    {
      label: 'extractExpiredArchives',
      warmup: 1, iters: 5,
      prepare: () => makeBlob('stress_ws', stress.store.sessions.slice(), stress.store.completions.slice(), stress.store.reschedules.slice()),
      run: (blob) => `yrs=${archiveMod.extractExpiredToYearlyArchives(blob, rollupCfg, NOW_MS, 0).size}`,
    },
    {
      label: 'compress+decompressNotes',
      warmup: 2, iters: 9,
      run: () => {
        const payload = compMod.compressNotesMap(benchNotes);
        const back = compMod.decompressNotesMap(payload);
        return `bytes=${payload.length} n=${Object.keys(back).length}`;
      },
    },
    {
      label: 'estimateNotesStorage',
      warmup: 1, iters: 5,
      run: () => {
        const res = compMod.estimateNotesStorage(benchNotes, stress.store.sessions, baseNotesInfo, NOW_SEC);
        return `n=${res.totalNotesCount} saved30=${res.estimates[1]?.savedBytes ?? 0}`;
      },
    },
  ]);

  // 5. Live Tracking & Editor
  const dupTarget = stress.store.completions[Math.floor(stress.store.completions.length / 2)];
  const dupTask = { id: dupTarget[1], projectId: dupTarget[2], doneOn: dupTarget[0] * 1000, timeEstimate: dupTarget[3], timeSpent: dupTarget[4] };
  const dupDayKey = timeMod.formatDayKey(dupTarget[0] * 1000, 0);
  const newTask = { id: 'stress_t_new_bench', title: 'Fresh bench task', projectId: 'proj_api', doneOn: NOW_MS, timeEstimate: 1_800_000, timeSpent: 1_500_000 };
  const taskRef = { id: 't_live', title: 'Live focus', projectId: 'proj_api', timeSpent: 0 };
  const loggerCtx = { config: stress.config, startOfNextDayDiffMs: 0, projectTitles: stress.store.projectTitles };
  const splitTarget = stress.store.sessions[Math.floor(stress.store.sessions.length - 10)];
  const splitKey = sessionKey(splitTarget);
  const splitMid = splitTarget[0] + Math.floor(splitTarget[1] / 2);

  await runSuite('5. Live Tracking & Editor', [
    {
      label: 'currentTaskChange (s+e)',
      warmup: 3, iters: 20,
      prepare: () => ({ blob: makeBlob('stress_ws', []), state: { activeBreak: null } }),
      run: ({ blob, state }) => {
        const r1 = loggerMod.handleCurrentTaskChange(blob, state, null, taskRef, NOW_MS - 1_800_000, loggerCtx);
        const r2 = loggerMod.handleCurrentTaskChange(blob, state, { ...taskRef, timeSpent: 1_800_000 }, null, NOW_MS, loggerCtx);
        return `em=${r1.emitted.length + r2.emitted.length} s=${blob.sessions.length}`;
      },
    },
    {
      label: 'watchedAction (brk+idle)',
      warmup: 3, iters: 20,
      prepare: () => ({ blob: makeBlob('stress_ws', []), state: { activeBreak: null } }),
      run: ({ blob, state }) => {
        loggerMod.handleWatchedAction(blob, state, '[TakeABreak] Start Break', NOW_MS - 600_000, stress.config);
        const rEnd = loggerMod.handleWatchedAction(blob, state, '[TakeABreak] End Break', NOW_MS, stress.config);
        const rIdle = loggerMod.handleWatchedAction(blob, state, '[Idle] Trigger Idle', NOW_MS, stress.config);
        return `dirty=${rEnd.dirty} idle=${rIdle.dirty} s=${blob.sessions.length}`;
      },
    },
    {
      label: 'recordCompletion (new)',
      warmup: 3, iters: 15,
      prepare: () => makeBlob('stress_ws', [], stress.store.completions.slice(), []),
      run: (blob) => `added=${trackerMod.recordTaskCompletion(blob, newTask, NOW_MS, TODAY_STR, 0)} len=${blob.completions.length}`,
    },
    {
      label: 'recordCompletion (dup)',
      warmup: 3, iters: 15,
      prepare: () => makeBlob('stress_ws', [], stress.store.completions, []),
      run: (blob) => `added=${trackerMod.recordTaskCompletion(blob, dupTask, NOW_MS, dupDayKey, 0)} len=${blob.completions.length}`,
    },
    {
      label: 'findAvailableTimeSlots',
      warmup: 3, iters: 15,
      run: () => `slots=${editorMod.findAvailableTimeSlots(stress.store.sessions, TODAY_STR, 0, NOW_MS, 300).length}`,
    },
    {
      label: 'findDayGaps',
      warmup: 3, iters: 15,
      run: () => `gaps=${editorMod.findDayGaps(stress.store.sessions, TODAY_STR, 0, 60).length}`,
    },
    {
      label: 'split+mergeSession',
      warmup: 2, iters: 15,
      prepare: () => makeBlob('stress_ws', [splitTarget.slice()]),
      run: (blob) => {
        const okSplit = editorMod.splitSessionInBlob(blob, splitKey, splitMid, 0);
        const okMerge = blob.sessions.length === 2
          ? editorMod.mergeSessionsInBlob(blob, sessionKey(blob.sessions[0]), sessionKey(blob.sessions[1]))
          : false;
        return `split=${okSplit} merge=${okMerge} n=${blob.sessions.length}`;
      },
    },
  ]);

  if (jsonOutPath) {
    const resolvedOut = path.resolve(root, jsonOutPath);
    fs.mkdirSync(path.dirname(resolvedOut), { recursive: true });
    const payload = {
      generatedAt: new Date().toISOString(),
      todayStr: TODAY_STR,
      nowMs: NOW_MS,
      nodeVersion: process.version,
      gcExposed: typeof global.gc === 'function',
      suites: recordedSuites,
    };
    fs.writeFileSync(resolvedOut, JSON.stringify(payload, null, 2) + '\n', 'utf8');
    console.log(`Saved benchmark JSON to ${path.relative(root, resolvedOut)}`);
  }
} finally {
  try {
    fs.rmSync(outDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  } catch {
    // Ignore transient Windows file-lock during cleanup
  }
}
