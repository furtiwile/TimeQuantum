import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const srcDir = path.join(root, 'src');
const outDir = path.join(root, '.tmp-bench');

const TODAY_STR = '2026-06-15';
const NOW_MS = Date.parse('2026-06-15T17:30:00Z');
const NOW_SEC = Math.floor(NOW_MS / 1000);
const NS_PER_MS = 1_000_000;

// Prevent V8 TurboFan dead-code elimination of pure benchmark return values.
const blackhole = (v) => {
  globalThis.__tqBenchSink = v;
  return v;
};

function parseFlags(argv) {
  let jsonOutPath = null;
  let comparePath = null;
  let quick = false;
  let failOnRegression = false;
  let regressionThresholdPct = 20;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--quick') {
      quick = true;
    } else if (arg === '--fail-on-regression') {
      failOnRegression = true;
    } else if (arg.startsWith('--threshold=')) {
      const n = Number(arg.slice('--threshold='.length));
      if (Number.isFinite(n) && n > 0) regressionThresholdPct = n;
    } else if (arg.startsWith('--json=')) {
      jsonOutPath = arg.slice('--json='.length);
    } else if (arg === '--json') {
      const next = argv[i + 1];
      if (next && !next.startsWith('-')) {
        jsonOutPath = next;
        i += 1;
      } else {
        jsonOutPath = path.join(root, 'dist', 'bench-results.json');
      }
    } else if (arg.startsWith('--compare=')) {
      comparePath = arg.slice('--compare='.length);
    } else if (arg === '--compare') {
      const next = argv[i + 1];
      if (next && !next.startsWith('-')) {
        comparePath = next;
        i += 1;
      }
    }
  }
  return { jsonOutPath, comparePath, quick, failOnRegression, regressionThresholdPct };
}

const flags = parseFlags(process.argv.slice(2));
const recordedSuites = [];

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

function generateScaledSessions(totalSessions, totalDays, taskCount, projectIds, taskProject, timeMod, seed) {
  const rng = createRng(seed);
  const { addDays, parseDayKey } = timeMod;
  const startDay = addDays(TODAY_STR, -(totalDays - 1));
  const weekdays = [];
  for (let d = 0; d < totalDays; d++) {
    const key = addDays(startDay, d);
    const dt = parseDayKey(key);
    const dow = dt.getDay();
    if (dow === 0 || dow === 6) continue;
    weekdays.push(Math.floor(dt.getTime() / 1000));
  }
  const dayPool = weekdays.length > 0 ? weekdays : [Math.floor(parseDayKey(TODAY_STR).getTime() / 1000)];
  const sessions = [];
  for (let i = 0; i < totalSessions; i++) {
    const dayIdx = Math.floor((i * dayPool.length) / totalSessions);
    const dayStartSec = dayPool[dayIdx];
    const slotInDay = i % 14;
    const startSec = dayStartSec + 8 * 3600 + slotInDay * 3600 + Math.floor(rng() * 300);
    const isBreak = slotInDay % 5 === 4;
    const durationSec = isBreak ? 300 + Math.floor(rng() * 900) : 900 + Math.floor(rng() * 2400);
    const taskId = isBreak ? '' : `stress_t_${(dayIdx * 5 + slotInDay) % taskCount}`;
    const projectId = isBreak ? '' : (taskProject.get(taskId) || projectIds[0]);
    sessions.push([startSec, durationSec, taskId, projectId, isBreak ? 1 : 0]);
  }
  sessions.sort((a, b) => a[0] - b[0]);
  return sessions;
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

  const sessions = generateScaledSessions(15_000, TOTAL_DAYS, 5000, projectIds, taskProject, timeMod, 91827364);
  for (let i = 0; i < sessions.length; i++) {
    devices[i % devices.length].sessions.push(sessions[i]);
  }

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
    taskProject,
    projectIds,
  };
}

function summarizeAnalytics(res) {
  const topSum = res.charts?.topTasks?.items
    ? res.charts.topTasks.items.reduce((a, t) => a + Math.round(t.totalMin || 0), 0)
    : 0;
  return `w=${Math.round(res.totals?.workSec || 0)}s b=${Math.round(res.totals?.breakSec || 0)}s s=${res.totals?.sessionCount || 0} a=${res.activityLog?.length || 0} g=${res.charts?.gantt?.segments?.length || 0} t=${topSum}m`;
}

// Student's t critical value at 95% two-sided confidence for common small df.
function tCritical95(df) {
  if (df <= 1) return 12.706;
  if (df === 2) return 4.303;
  if (df === 3) return 3.182;
  if (df === 4) return 2.776;
  if (df === 5) return 2.571;
  if (df <= 7) return 2.365;
  if (df <= 10) return 2.228;
  if (df <= 15) return 2.131;
  if (df <= 20) return 2.086;
  if (df <= 30) return 2.042;
  return 1.96;
}

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  if (sorted.length === 1) return sorted[0];
  const idx = (sorted.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}

function computeStats(samples) {
  const n = samples.length;
  const sorted = [...samples].sort((a, b) => a - b);
  const mean = samples.reduce((a, b) => a + b, 0) / n;
  const variance = n > 1 ? samples.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1) : 0;
  const stdDev = Math.sqrt(variance);
  const cvPct = mean > 0 ? (stdDev / mean) * 100 : 0;
  const sem = n > 0 ? stdDev / Math.sqrt(n) : 0;
  const moe = tCritical95(n - 1) * sem;
  const rmePct = mean > 0 ? (moe / mean) * 100 : 0;
  const q1 = percentile(sorted, 0.25);
  const q3 = percentile(sorted, 0.75);
  const iqr = q3 - q1;
  const hiFence = q3 + 1.5 * iqr;
  const loFence = q1 - 1.5 * iqr;
  const outliers = iqr > 0 ? sorted.filter((x) => x > hiFence || x < loFence).length : 0;

  return {
    p50: percentile(sorted, 0.5),
    p95: percentile(sorted, 0.95),
    p99: percentile(sorted, 0.99),
    mean,
    min: sorted[0],
    max: sorted[n - 1],
    stdDev,
    cvPct,
    rmePct,
    outliers,
    ops: mean > 0 ? 1000 / mean : Infinity,
  };
}

const pad = (str, len, right = false) => (right ? String(str).padStart(len) : String(str).padEnd(len));
const fmtOps = (ops) => (ops >= 1000 ? `${Math.round(ops).toLocaleString('en-US')}` : ops.toFixed(1));
const fmtMs = (ms) => (ms < 0.01 ? `${(ms * 1000).toFixed(1)}µs` : `${ms.toFixed(2)}ms`);

function resolveGitMeta() {
  const run = (args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  try {
    const sha = run(['rev-parse', 'HEAD']);
    if (!sha) return null;
    const branch = run(['rev-parse', '--abbrev-ref', 'HEAD']);
    const dirty = run(['status', '--porcelain']).length > 0;
    return { sha, shortSha: sha.slice(0, 7), branch, dirty };
  } catch {
    return null;
  }
}

function buildEnvironment() {
  return {
    nodeVersion: process.version,
    platform: process.platform,
    arch: process.arch,
    osRelease: os.release(),
    cpuModel: os.cpus()[0]?.model?.trim() || 'unknown',
    cpuCount: os.cpus().length,
    totalMemMb: Math.round(os.totalmem() / 1_048_576),
    gcExposed: typeof global.gc === 'function',
  };
}

function loadBaseline(compareFile) {
  if (!compareFile) return null;
  const resolved = path.resolve(process.cwd(), compareFile);
  if (!fs.existsSync(resolved)) {
    throw new Error(`Baseline file not found: ${resolved}`);
  }
  const raw = JSON.parse(fs.readFileSync(resolved, 'utf8'));
  const map = new Map();
  for (const suite of raw.suites || []) {
    for (const c of suite.cases || []) {
      map.set(`${suite.title}::${c.label}`, c);
    }
  }
  return { map, environment: raw.environment || null, version: raw.version || raw.bundleSizes?.version || null };
}

const manifestMeta = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
const appVersion = manifestMeta.version;
const gitMeta = resolveGitMeta();
const envMeta = buildEnvironment();
const baseline = loadBaseline(flags.comparePath);
const baselineMap = baseline ? baseline.map : null;
const regressions = [];

async function transpileFilesParallel(files, transformOne, concurrency = 16) {
  let nextIdx = 0;
  const worker = async () => {
    while (nextIdx < files.length) {
      const idx = nextIdx++;
      await transformOne(files[idx]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, files.length) }, worker));
}

async function runSuite(title, cases) {
  if (typeof global.gc === 'function') global.gc();
  const suiteResults = [];
  console.log(`=== ${title} ===`);
  const cmpHeader = baselineMap ? ` ${pad('vs base', 10, true)}` : '';
  console.log(
    `${pad('Case', 28)} ${pad('p50', 9, true)} ${pad('p95', 9, true)} ${pad('p99', 9, true)} ${pad('Mean', 9, true)} ${pad('±RME', 7, true)} ${pad('Ops/s', 9, true)} ${pad('Heap Δ', 9, true)}${cmpHeader}  Checksum`,
  );
  console.log('-'.repeat(baselineMap ? 154 : 143));

  for (const c of cases) {
    const warmup = flags.quick ? Math.max(1, Math.min(2, c.warmup ?? 2)) : (c.warmup ?? 3);
    const iters = flags.quick ? Math.max(5, Math.ceil((c.iters ?? 11) * 0.5)) : (c.iters ?? 11);
    const batch = c.batch ?? 1;
    let checksum = '';

    for (let i = 0; i < warmup; i++) {
      const ctx = c.prepare ? c.prepare(i) : undefined;
      for (let b = 0; b < batch; b++) {
        checksum = blackhole(await c.run(ctx));
      }
    }

    if (typeof global.gc === 'function') global.gc();
    const prepared = c.prepare ? Array.from({ length: iters }, (_, i) => c.prepare(i + warmup)) : null;
    const heapBefore = process.memoryUsage().heapUsed;
    const samples = [];

    for (let i = 0; i < iters; i++) {
      if (c.beforeEach) c.beforeEach();
      const arg = prepared ? prepared[i] : undefined;
      const t0 = process.hrtime.bigint();
      for (let b = 0; b < batch; b++) {
        checksum = blackhole(await c.run(arg));
      }
      const elapsedNs = Number(process.hrtime.bigint() - t0);
      samples.push(elapsedNs / NS_PER_MS / batch);
    }

    const heapDeltaKb = (process.memoryUsage().heapUsed - heapBefore) / 1024 / (iters * batch);
    const s = computeStats(samples);
    const heapStr = `${heapDeltaKb >= 0 ? '+' : ''}${heapDeltaKb.toFixed(1)}K`;
    const rmeStr = `${s.rmePct.toFixed(1)}%`;
    const unstable = s.cvPct > 20 ? ' ~' : '';

    let cmpStr = '';
    if (baselineMap) {
      const prev = baselineMap.get(`${title}::${c.label}`);
      if (prev && prev.p50Ms > 0) {
        const deltaPct = ((s.p50 - prev.p50Ms) / prev.p50Ms) * 100;
        const sign = deltaPct > 0 ? '+' : '';
        cmpStr = ` ${pad(`${sign}${deltaPct.toFixed(1)}%`, 10, true)}`;
        if (deltaPct > flags.regressionThresholdPct) {
          regressions.push({ suite: title, label: c.label, baseMs: prev.p50Ms, currMs: s.p50, deltaPct });
        }
      } else {
        cmpStr = ` ${pad('new', 10, true)}`;
      }
    }

    suiteResults.push({
      label: c.label,
      iters,
      batch,
      p50Ms: Number(s.p50.toFixed(4)),
      p95Ms: Number(s.p95.toFixed(4)),
      p99Ms: Number(s.p99.toFixed(4)),
      meanMs: Number(s.mean.toFixed(4)),
      minMs: Number(s.min.toFixed(4)),
      maxMs: Number(s.max.toFixed(4)),
      stdDevMs: Number(s.stdDev.toFixed(4)),
      cvPct: Number(s.cvPct.toFixed(2)),
      rmePct: Number(s.rmePct.toFixed(2)),
      outliers: s.outliers,
      opsPerSec: Number.isFinite(s.ops) ? Number(s.ops.toFixed(1)) : null,
      heapDeltaKb: Number(heapDeltaKb.toFixed(2)),
      checksum,
    });

    console.log(
      `${pad(c.label, 28)} ${pad(fmtMs(s.p50), 9, true)} ${pad(fmtMs(s.p95), 9, true)} ${pad(fmtMs(s.p99), 9, true)} ${pad(fmtMs(s.mean), 9, true)} ${pad(rmeStr, 7, true)} ${pad(fmtOps(s.ops), 9, true)} ${pad(heapStr, 9, true)}${cmpStr}  ${checksum}${unstable}`,
    );
  }
  recordedSuites.push({ title, cases: suiteResults });
  console.log('');
}

function cleanupOutDir() {
  try {
    fs.rmSync(outDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  } catch {
    // Ignore transient Windows file-lock during cleanup
  }
}

process.on('SIGINT', () => {
  cleanupOutDir();
  process.exit(130);
});
process.on('SIGTERM', () => {
  cleanupOutDir();
  process.exit(143);
});
process.stdout.on('error', (err) => {
  if (err && err.code === 'EPIPE') {
    cleanupOutDir();
    process.exit(0);
  }
});

fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });

try {
  const tmpSrcDir = path.join(outDir, 'src');
  const transpileStartMs = performance.now();
  await transpileFilesParallel(walkTs(srcDir), async (file) => {
    const rel = path.relative(srcDir, file).replace(/\.ts$/, '.js');
    const out = path.join(tmpSrcDir, rel);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    await esbuild.build({ entryPoints: [file], outfile: out, bundle: false, platform: 'node', format: 'esm', target: 'node20' });
    fs.writeFileSync(out, appendJsExtension(fs.readFileSync(out, 'utf8'), out), 'utf8');
  });
  const transpileMs = Math.round(performance.now() - transpileStartMs);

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
  const backupMod = await imp('application/storage/backupService.js');
  const exportMod = await imp('application/storage/exportService.js');
  const compMod = await imp('application/storage/compression.js');
  const editorMod = await imp('application/tracking/sessionEditor.js');
  const loggerMod = await imp('application/tracking/sessionLogger.js');
  const trackerMod = await imp('application/tracking/telemetryTracker.js');
  const ganttMod = await imp('infrastructure/echarts/ganttChart.js');
  const calendarMod = await imp('infrastructure/echarts/calendarCharts.js');
  const dailyWeeklyMod = await imp('infrastructure/echarts/dailyAndWeeklyCharts.js');
  const insightMod = await imp('infrastructure/echarts/insightCharts.js');
  const habitsTelMod = await imp('infrastructure/echarts/habitsAndTelemetryCharts.js');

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

  const gitLabel = gitMeta ? `${gitMeta.shortSha}${gitMeta.dirty ? '*' : ''}` : 'no-git';
  console.log(
    `TimeQuantum v${appVersion} (${gitLabel}) | ${envMeta.cpuModel} (${envMeta.cpuCount}c) | ${envMeta.platform}/${envMeta.arch} | ${envMeta.nodeVersion} | gc=${envMeta.gcExposed} | mode=${flags.quick ? 'quick' : 'full'} | transpile=${transpileMs}ms`,
  );
  if (baseline?.environment?.cpuModel && baseline.environment.cpuModel !== envMeta.cpuModel) {
    console.log(
      `WARNING: CPU model differs from baseline ("${baseline.environment.cpuModel}" vs "${envMeta.cpuModel}").`,
    );
  }
  console.log('');

  // 1. Analytics Views — 1-Year Demo
  await runSuite(`1. Analytics Views — 1-Year Demo (${demo.store.sessions.length} sess, ${demo.spData.archivedTasks.length} arch)`, [
    { label: 'today', warmup: 4, iters: 21, run: () => summarizeAnalytics(computeAnalytics(demo.store, demo.spData, demo.config, baseQuery('today'))) },
    { label: 'week', warmup: 4, iters: 21, run: () => summarizeAnalytics(computeAnalytics(demo.store, demo.spData, demo.config, baseQuery('week'))) },
    { label: 'month', warmup: 4, iters: 19, run: () => summarizeAnalytics(computeAnalytics(demo.store, demo.spData, demo.config, baseQuery('month'))) },
    { label: 'year', warmup: 3, iters: 13, run: () => summarizeAnalytics(computeAnalytics(demo.store, demo.spData, demo.config, baseQuery('year'))) },
    { label: 'activity', warmup: 4, iters: 21, run: () => summarizeAnalytics(computeAnalytics(demo.store, demo.spData, demo.config, baseQuery('activity', { period: 'month' }))) },
    { label: 'habits', warmup: 4, iters: 21, run: () => summarizeAnalytics(computeAnalytics(demo.store, demo.spData, demo.config, baseQuery('habits', { period: 'month' }))) },
  ]);

  // 2. Analytics Views — 3-Year Stress
  const liveStressStore = {
    ...stress.store,
    activeSession: {
      taskId: 'stress_t_1',
      taskTitle: 'Task #1',
      projectId: stress.projectIds[0],
      startMs: NOW_MS - 1_800_000,
    },
  };
  const scaledHabits = {};
  const habitStartDay = timeMod.addDays(TODAY_STR, -364);
  for (let h = 0; h < 50; h++) {
    const countOnDay = {};
    for (let d = 0; d < 365; d++) {
      if ((d + h) % 3 !== 0) {
        countOnDay[timeMod.addDays(habitStartDay, d)] = h % 5 === 0 ? 1_200_000 : 1;
      }
    }
    scaledHabits[`bench_habit_${h}`] = {
      id: `bench_habit_${h}`,
      title: `Habit #${h}`,
      type: h % 5 === 0 ? 'StopWatch' : 'ClickCounter',
      isEnabled: h < 45,
      countOnDay,
    };
  }
  const scaledHabitsStore = { ...stress.store, habits: scaledHabits };
  const scaledHabitsSp = { ...stress.spData, simpleCounters: {} };

  let stressWeekResult = null;
  let stressMonthResult = null;
  let stressYearResult = null;
  await runSuite(`2. Analytics Views — 3-Year Stress (${stress.store.sessions.length} sess, ${stress.spData.archivedTasks.length} arch, ${stress.store.completions.length} comp, ${stress.store.reschedules.length} resch)`, [
    { label: 'today (warm SpIndex)', warmup: 3, iters: 15, run: () => summarizeAnalytics(computeAnalytics(stress.store, stress.spData, stress.config, baseQuery('today'))) },
    {
      label: 'today (cold SpIndex)',
      warmup: 2, iters: 11,
      prepare: () => ({ ...stress.spData }),
      run: (freshSp) => summarizeAnalytics(computeAnalytics(stress.store, freshSp, stress.config, baseQuery('today'))),
    },
    { label: 'today (live activeSession)', warmup: 3, iters: 15, run: () => summarizeAnalytics(computeAnalytics(liveStressStore, stress.spData, stress.config, baseQuery('today'))) },
    { label: 'week', warmup: 3, iters: 15, run: () => { stressWeekResult = computeAnalytics(stress.store, stress.spData, stress.config, baseQuery('week')); return summarizeAnalytics(stressWeekResult); } },
    { label: 'month', warmup: 3, iters: 13, run: () => { stressMonthResult = computeAnalytics(stress.store, stress.spData, stress.config, baseQuery('month')); return summarizeAnalytics(stressMonthResult); } },
    { label: 'month (diffMs=+4h)', warmup: 3, iters: 13, run: () => summarizeAnalytics(computeAnalytics(stress.store, stress.spData, stress.config, baseQuery('month', { startOfNextDayDiffMs: 4 * 3_600_000 }))) },
    { label: 'year', warmup: 3, iters: 9, run: () => { stressYearResult = computeAnalytics(stress.store, stress.spData, stress.config, baseQuery('year')); return summarizeAnalytics(stressYearResult); } },
    { label: 'year (diffMs=+4h)', warmup: 3, iters: 9, run: () => summarizeAnalytics(computeAnalytics(stress.store, stress.spData, stress.config, baseQuery('year', { startOfNextDayDiffMs: 4 * 3_600_000 }))) },
    { label: 'habits (50 habits, 365d)', warmup: 3, iters: 13, run: () => summarizeAnalytics(computeAnalytics(scaledHabitsStore, scaledHabitsSp, stress.config, baseQuery('habits', { period: 'year' }))) },
    { label: 'week (groupBy: tag)', warmup: 3, iters: 15, run: () => summarizeAnalytics(computeAnalytics(stress.store, stress.spData, stress.config, baseQuery('week', { groupBy: 'tag' }))) },
    { label: 'week (groupBy: task)', warmup: 3, iters: 15, run: () => summarizeAnalytics(computeAnalytics(stress.store, stress.spData, stress.config, baseQuery('week', { groupBy: 'task' }))) },
    { label: 'year (working only)', warmup: 3, iters: 9, run: () => summarizeAnalytics(computeAnalytics(stress.store, stress.spData, stress.config, baseQuery('year', { selectedWorkMode: 'working' }))) },
    { label: 'year (project-filtered)', warmup: 3, iters: 9, run: () => summarizeAnalytics(computeAnalytics(stress.store, stress.spData, stress.config, baseQuery('year', { selectedProjectId: 'proj_api' }))) },
    { label: 'year (Full preset)', warmup: 3, iters: 9, run: () => summarizeAnalytics(computeAnalytics(stress.store, stress.spData, stress.config, baseQuery('year', { toggles: fullToggles }))) },
    { label: 'year (Ultra preset)', warmup: 3, iters: 9, run: () => summarizeAnalytics(computeAnalytics(stress.store, stress.spData, stress.config, baseQuery('year', { toggles: ultraToggles }))) },
  ]);

  // 3. Algorithmic Scaling Curve (verifies O(log N) slicing & lookup)
  const scaleSizes = [1_000, 5_000, 15_000, 50_000];
  const scaleStores = scaleSizes.map((n) => {
    const sess = generateScaledSessions(n, 1095, 5000, stress.projectIds, stress.taskProject, timeMod, 7000 + n);
    return { n, sessions: sess, store: { ...stress.store, sessions: sess } };
  });
  await runSuite('3. Algorithmic Scaling Curve (1k → 50k sessions)', [
    ...scaleStores.map(({ n, store }) => ({
      label: `today (${n / 1000}k sess)`,
      warmup: 3, iters: 15,
      run: () => summarizeAnalytics(computeAnalytics(store, stress.spData, stress.config, baseQuery('today'))),
    })),
    ...scaleStores.map(({ n, sessions }) => ({
      label: `availSlots (${n / 1000}k sess)`,
      warmup: 4, iters: 19, batch: 50,
      run: () => `slots=${editorMod.findAvailableTimeSlots(sessions, TODAY_STR, 0, NOW_MS, 300).length}`,
    })),
  ]);

  // 4. Domain Primitives (time.ts & hash.ts)
  const rngPrim = createRng(99);
  const timestampsMs = Array.from({ length: 20_000 }, () => NOW_MS - Math.floor(rngPrim() * 1095 * 86_400_000));
  const dayKeysForMin = timestampsMs.map((ms) => timeMod.formatDayKey(ms, 0));
  const bigStr250k = 'TimeQuantum-bench-payload-0123456789abcdef\n'.repeat(Math.ceil(250_000 / 43)).slice(0, 250_000);

  await runSuite('4. Domain Primitives (time.ts & hash.ts)', [
    { label: 'formatDayKey x20k', warmup: 3, iters: 17, run: () => { let last = ''; for (let i = 0; i < 20_000; i++) last = timeMod.formatDayKey(timestampsMs[i], 0); return last; } },
    { label: 'minuteOfDay x20k', warmup: 3, iters: 17, run: () => { let sum = 0; for (let i = 0; i < 20_000; i++) sum += timeMod.minuteOfDay(timestampsMs[i], dayKeysForMin[i]); return `sum=${Math.round(sum)}`; } },
    { label: "getRangeDays('year') x500", warmup: 3, iters: 15, run: () => { let cnt = 0; for (let i = 0; i < 500; i++) cnt += timeMod.getRangeDays('year', TODAY_STR).current.length; return `days=${cnt}`; } },
    { label: 'hashString64 (250KB)', warmup: 4, iters: 19, batch: 5, run: () => hashMod.hashString64(bigStr250k) },
    { label: 'hashValue64 (year res)', warmup: 4, iters: 19, batch: 3, run: () => hashMod.hashValue64(stressYearResult) },
  ]);

  // 5. Storage, Sync & Compression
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
  const years = ['2023', '2024', '2025', '2026'];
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
  const baseNotesInfo = { recentBytes: 12000, archiveBytes: 8000, archiveCompressed: true, lastRollupDay: TODAY_STR };
  const rollupCfg = { ...stress.config, retentionMonths: 6 };

  const rawNotesBytes = Buffer.byteLength(compMod.serializeNotesPlain(benchNotes), 'utf8');
  const packedNotesSample = compMod.compressNotesMap(benchNotes);
  const packedNotesBytes = Buffer.byteLength(packedNotesSample, 'utf8');
  const notesSavedPct = rawNotesBytes > 0 ? Number((((rawNotesBytes - packedNotesBytes) / rawNotesBytes) * 100).toFixed(1)) : 0;
  const notesCompression = { rawBytes: rawNotesBytes, compressedBytes: packedNotesBytes, savedPct: notesSavedPct, noteCount: Object.keys(benchNotes).length };

  const readBundleSizes = () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
    const pluginPath = path.join(root, 'dist', 'plugin.js');
    const htmlPath = path.join(root, 'dist', 'index.html');
    const zipPath = path.join(root, 'dist', `time-quantum-v${manifest.version}.zip`);
    if (!fs.existsSync(pluginPath) && !fs.existsSync(htmlPath) && !fs.existsSync(zipPath)) return null;
    const readPair = (p) => {
      if (!fs.existsSync(p)) return { bytes: null, gzipBytes: null };
      const buf = fs.readFileSync(p);
      return { bytes: buf.length, gzipBytes: gzipSync(buf, { level: 9 }).length };
    };
    const plugin = readPair(pluginPath);
    const html = readPair(htmlPath);
    const zipBytes = fs.existsSync(zipPath) ? fs.statSync(zipPath).size : null;
    return {
      version: manifest.version,
      pluginJsBytes: plugin.bytes,
      pluginJsGzipBytes: plugin.gzipBytes,
      indexHtmlBytes: html.bytes,
      indexHtmlGzipBytes: html.gzipBytes,
      zipBytes,
    };
  };

  await runSuite('5. Storage, Sync & Compression', [
    {
      label: 'loadMergedStore (cold)',
      warmup: 1, iters: 7,
      beforeEach: () => loaderMod.clearStorageMemoCaches(),
      run: async () => {
        const res = await loaderMod.loadMergedStore(fakeBackend, devBlobs[0].deviceId, devBlobs[0], stress.config, NOW_MS, 0, {}, undefined, false, years);
        return `sess=${res.sessions.length} pend=${res.pendingRollupCount}`;
      },
    },
    {
      label: 'loadMergedStore (warm)',
      warmup: 2, iters: 11,
      run: async () => {
        const res = await loaderMod.loadMergedStore(fakeBackend, devBlobs[0].deviceId, devBlobs[0], stress.config, NOW_MS, 0, {}, undefined, false, years);
        return `sess=${res.sessions.length} pend=${res.pendingRollupCount}`;
      },
    },
    {
      label: 'dedupSessions (15k single)',
      warmup: 3, iters: 15,
      run: () => `len=${retentionMod.deduplicateSessions([stress.store.sessions]).length}`,
    },
    {
      label: 'dedupSessions (3 devices)',
      warmup: 3, iters: 13,
      run: () => `len=${retentionMod.deduplicateSessions(devBlobs.map((b) => b.sessions)).length}`,
    },
    {
      label: 'applyRetentionRollup',
      warmup: 2, iters: 9,
      prepare: () => makeBlob('stress_ws', stress.store.sessions.slice()),
      run: (blob) => `rolled=${retentionMod.applyRetentionRollup(blob, rollupCfg, NOW_MS, 0)}`,
    },
    {
      label: 'extractExpiredArchives',
      warmup: 2, iters: 9,
      prepare: () => makeBlob('stress_ws', stress.store.sessions, stress.store.completions.slice(), stress.store.reschedules.slice()),
      run: (blob) => `yrs=${archiveMod.extractExpiredToYearlyArchives(blob, rollupCfg, NOW_MS, 0).size}`,
    },
    {
      label: 'compress+decompressNotes',
      warmup: 3, iters: 13,
      run: () => {
        const packed = compMod.compressNotesMap(benchNotes);
        const restored = compMod.decompressNotesMap(packed);
        return `raw=${rawNotesBytes}B packed=${packed.length}B saved=${notesSavedPct}% n=${Object.keys(restored).length}`;
      },
    },
    {
      label: 'estimateNotesStorage',
      warmup: 2, iters: 9,
      run: () => {
        const rep = compMod.estimateNotesStorage(benchNotes, stress.store.sessions, baseNotesInfo, NOW_SEC);
        return `n=${rep.totalNotesCount} saved30=${rep.estimates[1].savedBytes}`;
      },
    },
    {
      label: 'backupSerialize+parse',
      warmup: 1, iters: 5,
      run: () => {
        const payload = backupMod.buildBackupPayload(stress.store, NOW_MS, stress.prefs);
        const json = exportMod.serializeBackupJson(payload);
        const parsed = exportMod.parseBackupJson(json);
        return `kb=${Math.round(json.length / 1024)} sess=${parsed.sessions.length}`;
      },
    },
    {
      label: 'buildSessionsCsv (15k)',
      warmup: 2, iters: 7,
      run: () => {
        const csv = exportMod.buildSessionsCsv(stress.store.sessions, stress.store.taskTitles, stress.store.projectTitles, 0);
        return `kb=${Math.round(csv.length / 1024)}`;
      },
    },
  ]);

  // 6. Live Tracking & Editor (batched for accurate sub-ms timing)
  const sampleTaskA = { id: 'live_a', title: 'Task A', projectId: 'proj_api', timeSpent: 0 };
  const sampleTaskB = { id: 'live_b', title: 'Task B', projectId: 'proj_api', timeSpent: 1_800_000 };
  const loggerCtx = { config: stress.config, startOfNextDayDiffMs: 0, projectTitles: stress.store.projectTitles };
  const dupComp = stress.store.completions[stress.store.completions.length - 1];
  const dupDayKey = timeMod.formatDayKey(dupComp[0] * 1000, 0);
  const dupTask = { id: dupComp[1], title: 'Dup', projectId: dupComp[2], timeEstimate: dupComp[3], timeSpent: dupComp[4], doneOn: dupComp[0] * 1000 };
  const newTask = { id: 'brand_new_task', title: 'New', projectId: 'proj_api', timeEstimate: 1_800_000, timeSpent: 1_500_000, doneOn: NOW_MS };
  const splitTarget = [NOW_SEC - 7200, 3600, 'stress_t_1', 'proj_api', 0];
  const splitKey = sessionKey(splitTarget);
  const splitMid = splitTarget[0] + 1800;

  await runSuite('6. Live Tracking & Editor', [
    {
      label: 'currentTaskChange (s+e)',
      warmup: 3, iters: 15, batch: 200,
      prepare: () => ({ blob: makeBlob('stress_ws', []), state: loggerMod.createLoggerState() }),
      run: ({ blob, state }) => {
        blob.sessions.length = 0;
        loggerMod.handleCurrentTaskChange(blob, state, null, sampleTaskA, NOW_MS - 1_800_000, loggerCtx);
        const res = loggerMod.handleCurrentTaskChange(blob, state, sampleTaskB, null, NOW_MS, loggerCtx);
        return `em=${res.emitted.length} s=${blob.sessions.length}`;
      },
    },
    {
      label: 'watchedAction (brk+idle)',
      warmup: 3, iters: 15, batch: 200,
      prepare: () => ({ blob: makeBlob('stress_ws', []), state: loggerMod.createLoggerState() }),
      run: ({ blob, state }) => {
        blob.sessions.length = 0;
        loggerMod.handleWatchedAction(blob, state, '[TakeABreak] Start Break', NOW_MS - 600_000, stress.config);
        const endBrk = loggerMod.handleWatchedAction(blob, state, '[TakeABreak] End Break', NOW_MS - 300_000, stress.config);
        const idle = loggerMod.handleWatchedAction(blob, state, '[Idle] Trigger Idle', NOW_MS - 120_000, stress.config);
        const reset = loggerMod.handleWatchedAction(blob, state, '[Idle] Reset', NOW_MS, stress.config);
        return `brk=${endBrk.dirty} idle=${idle.dirty} rst=${reset.dirty} s=${blob.sessions.length}`;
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
      warmup: 3, iters: 15, batch: 100,
      prepare: () => makeBlob('stress_ws', [], stress.store.completions, []),
      run: (blob) => `added=${trackerMod.recordTaskCompletion(blob, dupTask, NOW_MS, dupDayKey, 0)} len=${blob.completions.length}`,
    },
    {
      label: 'findAvailableTimeSlots',
      warmup: 3, iters: 15, batch: 100,
      run: () => `slots=${editorMod.findAvailableTimeSlots(stress.store.sessions, TODAY_STR, 0, NOW_MS, 300).length}`,
    },
    {
      label: 'findDayGaps',
      warmup: 3, iters: 15, batch: 100,
      run: () => `gaps=${editorMod.findDayGaps(stress.store.sessions, TODAY_STR, 0, 60).length}`,
    },
    {
      label: 'split+mergeSession',
      warmup: 3, iters: 15, batch: 100,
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

  // 7. Chart Option Builders (ECharts data-prep)
  const benchTheme = {
    isDark: true,
    bg: '#121212',
    cardBg: '#1e1e1e',
    text: '#f1f5f9',
    textMuted: '#94a3b8',
    divider: 'rgba(148,163,184,0.22)',
    primary: '#3b82f6',
    success: '#10b981',
    warning: '#f59e0b',
    danger: '#ef4444',
    fontFamily: 'system-ui, -apple-system, sans-serif',
  };
  const summarizeOpt = (opt) => {
    const ser = Array.isArray(opt?.series) ? opt.series : [];
    const pts = ser.reduce((sum, s) => sum + (Array.isArray(s?.data) ? s.data.length : 0), 0);
    return `ser=${ser.length} pts=${pts}`;
  };
  const ganttData = stressWeekResult.charts.gantt;
  const dailyBarsYear = stressYearResult.charts.dailyBars;
  const yearOv = stressYearResult.charts.yearOverview;
  const heatmapYear = stressYearResult.charts.hourHeatmap;
  const driftData =
    stressYearResult.charts.workdayDrift.labels.length > 0
      ? stressYearResult.charts.workdayDrift
      : stressMonthResult.charts.workdayDrift;
  const habitsYear = stressYearResult.charts.habits;
  const tagTrendYear = stressYearResult.charts.tagTrend;
  const goalHistoryYear = stressYearResult.charts.goalHistory;

  await runSuite('7. Chart Option Builders (ECharts data-prep)', [
    {
      label: `gantt (week, ${ganttData.segments.length} segs)`,
      warmup: 3, iters: 15, batch: 25,
      run: () => summarizeOpt(ganttMod.buildGanttOption(ganttData, benchTheme)),
    },
    {
      label: `dailyBars (year, ${dailyBarsYear.days.length}d)`,
      warmup: 3, iters: 15, batch: 25,
      run: () => summarizeOpt(dailyWeeklyMod.buildDailyBarsOption(dailyBarsYear, benchTheme)),
    },
    {
      label: `yearCalendar (${yearOv.calendarCells.length}d)`,
      warmup: 3, iters: 15, batch: 50,
      run: () => summarizeOpt(calendarMod.buildCalendarHeatmapOption(yearOv.year, yearOv.calendarCells, yearOv.maxDayMin, 14, true, benchTheme)),
    },
    {
      label: `hourHeatmap (year, ${heatmapYear.cells.length}c)`,
      warmup: 3, iters: 15, batch: 50,
      run: () => summarizeOpt(insightMod.buildHourHeatmapOption(heatmapYear, benchTheme)),
    },
    {
      label: `workdayDrift (${driftData.labels.length}d)`,
      warmup: 3, iters: 15, batch: 50,
      run: () => summarizeOpt(dailyWeeklyMod.buildWorkdayDriftOption(driftData, benchTheme)),
    },
    {
      label: 'habitsOption + Trend',
      warmup: 3, iters: 15, batch: 25,
      run: () => {
        const o1 = habitsTelMod.buildHabitsOption(habitsYear, benchTheme);
        const o2 = habitsTelMod.buildHabitsTrendOption(habitsYear, benchTheme);
        return `opt=(${summarizeOpt(o1)}) trend=(${summarizeOpt(o2)})`;
      },
    },
    {
      label: `tagTrend (year, ${tagTrendYear.days.length}d)`,
      warmup: 3, iters: 15, batch: 25,
      run: () => summarizeOpt(habitsTelMod.buildTagTrendOption(tagTrendYear, benchTheme)),
    },
    {
      label: `goalHistory (year, ${goalHistoryYear.days.length}d)`,
      warmup: 3, iters: 15, batch: 25,
      run: () => summarizeOpt(habitsTelMod.buildGoalHistoryOption(goalHistoryYear, benchTheme)),
    },
  ]);

  if (baselineMap) {
    if (regressions.length > 0) {
      console.log(`Regressions detected (>${flags.regressionThresholdPct}% slower on p50):`);
      for (const r of regressions) {
        console.log(`  - [${r.suite}] ${r.label}: ${fmtMs(r.baseMs)} -> ${fmtMs(r.currMs)} (+${r.deltaPct.toFixed(1)}%)`);
      }
      if (flags.failOnRegression) process.exitCode = 1;
    } else {
      console.log(`No regressions detected (threshold: +${flags.regressionThresholdPct}%).`);
    }
  }

  const bundleSizes = readBundleSizes();
  if (flags.jsonOutPath) {
    const resolvedOut = path.resolve(process.cwd(), flags.jsonOutPath);
    fs.mkdirSync(path.dirname(resolvedOut), { recursive: true });
    const payload = {
      generatedAt: new Date().toISOString(),
      version: appVersion,
      git: gitMeta,
      environment: envMeta,
      todayStr: TODAY_STR,
      nowMs: NOW_MS,
      nodeVersion: process.version,
      gcExposed: typeof global.gc === 'function',
      notesCompression,
      ...(bundleSizes ? { bundleSizes } : {}),
      suites: recordedSuites,
    };
    fs.writeFileSync(resolvedOut, JSON.stringify(payload, null, 2) + '\n', 'utf8');
    console.log(`Saved benchmark JSON to ${path.relative(process.cwd(), resolvedOut)}`);
  }
} finally {
  cleanupOutDir();
}
