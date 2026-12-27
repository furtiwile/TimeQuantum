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

  // 5,000 archived leaf tasks across 3 years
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

  // 15,000 sorted work/break sessions spanning 3 years (~13.7/day)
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
    const taskIdx = (dayIdx * 5 + slotInDay) % 5000;
    const taskId = isBreak ? '' : `stress_t_${taskIdx}`;
    const projectId = isBreak ? '' : (taskProject.get(taskId) || projectIds[0]);
    const tuple = [startSec, durationSec, taskId, projectId, isBreak ? 1 : 0];
    sessions.push(tuple);
    devices[i % devices.length].sessions.push(tuple);
  }
  sessions.sort((a, b) => a[0] - b[0]);

  // 5,000 completions & 5,000 reschedules across 3 years
  const completions = [];
  const reschedules = [];
  for (let i = 0; i < 5000; i++) {
    const dayIdx = Math.floor((i * TOTAL_DAYS) / 5000);
    const day = addDays(startDay, dayIdx);
    const nextDay = addDays(day, 1 + (i % 4));
    const sec = Math.floor(parseDayKey(day).getTime() / 1000) + 16 * 3600 + (i % 3600);
    const taskId = `stress_t_${i}`;
    const projectId = taskProject.get(taskId) || projectIds[0];
    const estMs = (30 + (i % 90)) * 60_000;
    const spentMs = (25 + (i % 100)) * 60_000;
    completions.push([sec, taskId, projectId, estMs, spentMs, sec - 86_400 * (1 + (i % 7))]);
    reschedules.push([sec - 3600, taskId, projectId, day, nextDay]);
  }

  return {
    store: {
      ...demo.store,
      sessions,
      deviceBuckets: devices,
      deviceCount: devices.length,
      taskTitles,
      taskTags,
      completions,
      reschedules,
    },
    spData: {
      ...demo.spData,
      archivedTasks,
    },
    config: demo.config,
    prefs: demo.prefs,
  };
}

function summarizeResult(res) {
  const workSec = Math.round(res.totals?.workSec || 0);
  const breakSec = Math.round(res.totals?.breakSec || 0);
  const sessCount = res.totals?.sessionCount || 0;
  const actLen = res.activityLog ? res.activityLog.length : 0;
  const dailyLen = res.charts?.dailyBars ? res.charts.dailyBars.days.length : 0;
  const ganttSegs = res.charts?.gantt ? res.charts.gantt.segments.length : 0;
  const topSum = res.charts?.topTasks?.items
    ? res.charts.topTasks.items.reduce((a, t) => a + Math.round(t.totalMin || 0), 0)
    : 0;
  const habitsLen = res.charts?.habits?.items ? res.charts.habits.items.length : 0;
  return `work=${workSec}s brk=${breakSec}s sess=${sessCount} act=${actLen} gantt=${ganttSegs} days=${dailyLen} top=${topSum}m hab=${habitsLen}`;
}

function stats(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  const mean = samples.reduce((a, b) => a + b, 0) / samples.length;
  const min = sorted[0];
  return { median, mean, min };
}

function pad(str, len, right = false) {
  const s = String(str);
  return right ? s.padStart(len) : s.padEnd(len);
}

fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });

try {
  const tmpSrcDir = path.join(outDir, 'src');
  for (const file of walkTs(srcDir)) {
    const rel = path.relative(srcDir, file).replace(/\.ts$/, '.js');
    const out = path.join(tmpSrcDir, rel);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    await esbuild.build({
      entryPoints: [file],
      outfile: out,
      bundle: false,
      platform: 'node',
      format: 'esm',
      target: 'node20',
    });
    fs.writeFileSync(out, appendJsExtension(fs.readFileSync(out, 'utf8'), out), 'utf8');
  }

  const analyticsMod = await import(pathToFileURL(path.join(tmpSrcDir, 'application', 'analyticsService.js')).href);
  const demoMod = await import(pathToFileURL(path.join(tmpSrcDir, 'application', 'demo', 'demoData.js')).href);
  const timeMod = await import(pathToFileURL(path.join(tmpSrcDir, 'domain', 'time.js')).href);

  const { computeAnalytics } = analyticsMod;
  const { buildDemoDataset } = demoMod;

  const demo = buildDemoDataset(TODAY_STR);
  const stress = buildStressDataset(demo, timeMod);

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

  const suites = [
    {
      name: `Demo (1-year: ${demo.store.sessions.length} sess, ${demo.spData.archivedTasks.length} arch, ${demo.store.completions.length} comp, ${demo.store.reschedules.length} resch)`,
      dataset: demo,
      warmup: 3,
      iters: 15,
      cases: [
        ['today', baseQuery('today')],
        ['week', baseQuery('week')],
        ['month', baseQuery('month')],
        ['year', baseQuery('year')],
        ['activity', baseQuery('activity', { period: 'month' })],
        ['habits', baseQuery('habits', { period: 'month' })],
      ],
    },
    {
      name: `Stress (3-year: ${stress.store.sessions.length} sess, ${stress.spData.archivedTasks.length} arch, ${stress.store.completions.length} comp, ${stress.store.reschedules.length} resch)`,
      dataset: stress,
      warmup: 2,
      iters: 7,
      cases: [
        ['today', baseQuery('today')],
        ['week', baseQuery('week')],
        ['month', baseQuery('month')],
        ['year', baseQuery('year')],
        ['week (groupBy: tag)', baseQuery('week', { groupBy: 'tag' })],
        ['year (working only)', baseQuery('year', { selectedWorkMode: 'working' })],
      ],
    },
  ];

  console.log(`TimeQuantum computeAnalytics benchmark (today=${TODAY_STR}, nowMs=${NOW_MS})\n`);

  for (const suite of suites) {
    console.log(`=== ${suite.name} ===`);
    console.log(
      `${pad('Case', 22)} ${pad('Median', 10, true)} ${pad('Mean', 10, true)} ${pad('Min', 10, true)}  Checksum`,
    );
    console.log('-'.repeat(124));
    for (const [label, query] of suite.cases) {
      let lastRes = null;
      for (let i = 0; i < suite.warmup; i++) {
        lastRes = computeAnalytics(suite.dataset.store, suite.dataset.spData, suite.dataset.config, query);
      }
      const samples = [];
      for (let i = 0; i < suite.iters; i++) {
        const t0 = performance.now();
        lastRes = computeAnalytics(suite.dataset.store, suite.dataset.spData, suite.dataset.config, query);
        samples.push(performance.now() - t0);
      }
      const { median, mean, min } = stats(samples);
      console.log(
        `${pad(label, 22)} ${pad(`${median.toFixed(2)} ms`, 10, true)} ${pad(`${mean.toFixed(2)} ms`, 10, true)} ${pad(`${min.toFixed(2)} ms`, 10, true)}  ${summarizeResult(lastRes)}`,
      );
    }
    console.log('');
  }
} finally {
  try {
    fs.rmSync(outDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  } catch {
    // Ignore transient Windows file-lock during cleanup
  }
}
