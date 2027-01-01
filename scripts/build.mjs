import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';
import { zipSync, strToU8 } from 'fflate';

const isDemo = process.argv.includes('--demo');
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const dist = path.join(root, 'dist');
const outDir = isDemo ? path.join(root, 'dist-demo') : dist;

// 1. Typecheck first
console.log('Running tsc --noEmit...');
const tscBin = path.join(root, 'node_modules', 'typescript', 'bin', 'tsc');
execFileSync(process.execPath, [tscBin, '--noEmit'], { cwd: root, stdio: 'inherit' });

const rawManifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
const manifest = isDemo
  ? {
      ...rawManifest,
      id: 'time-quantum-demo',
      name: 'TimeQuantum (Demo)',
      description: 'Standalone 1-year demo showcase for TimeQuantum (in-memory only, never modifies your data).',
      permissions: ['registerHeaderButton', 'onMessage', 'onReady', 'showSnack', 'showIndexHtmlAsView', 'downloadFile', 'log'],
      hooks: [],
      jsonSchemaCfg: undefined,
    }
  : rawManifest;
const manifestBytes = Buffer.from(JSON.stringify(manifest, null, 2), 'utf8');
const buildDefine = {
  __PLUGIN_VERSION__: JSON.stringify(manifest.version),
  __DEMO_MODE__: JSON.stringify(isDemo),
};

fs.mkdirSync(outDir, { recursive: true });

// 2. Bundle plugin host -> <outDir>/plugin.js (IIFE, no import/export, no top-level await)
const pluginEntry = isDemo ? 'plugin-demo.ts' : 'plugin.ts';
console.log(`Bundling src/entrypoints/${pluginEntry}...`);
await esbuild.build({
  entryPoints: [path.join(root, 'src', 'entrypoints', pluginEntry)],
  outfile: path.join(outDir, 'plugin.js'),
  bundle: true,
  format: 'iife',
  target: 'es2020',
  minify: true,
  legalComments: 'none',
  define: buildDefine,
});

// 3. Bundle ui.ts -> in-memory JS string (includes tree-shaken Apache ECharts)
console.log('Bundling src/entrypoints/ui.ts...');
const uiResult = await esbuild.build({
  entryPoints: [path.join(root, 'src', 'entrypoints', 'ui.ts')],
  bundle: true,
  write: false,
  format: 'iife',
  target: 'es2020',
  minify: true,
  legalComments: 'none',
  define: buildDefine,
});
const uiJs = uiResult.outputFiles[0].text;

// 4. Assemble CSS & HTML partials in exact cascade/DOM order, minify, and inline JS safely
const uiRoot = path.join(root, 'src', 'entrypoints', 'ui');
const CSS_FILES = [
  'styles/layout.css',
  'styles/calendarAndKpis.css',
  'styles/chartsAndStatus.css',
  'styles/activityAndDialogs.css',
  'styles/workAndControls.css',
  'styles/dropdownsAndOverlays.css',
  'styles/responsive.css',
  'styles/settings.css',
  'styles/settingsResponsive.css',
];
const SETTINGS_PANEL_FILES = [
  'markup/settings/generalPanel.html',
  'markup/settings/dashboardPanel.html',
  'markup/settings/goalsPanel.html',
  'markup/settings/powerPanel.html',
  'markup/settings/dataPanel.html',
];
const readPartial = (rel) => fs.readFileSync(path.join(uiRoot, rel), 'utf8');

const safeUiJs = uiJs.replace(/<\/script/gi, '<\\/script');
const shellHtml = readPartial('markup/shell.html');
if (!shellHtml.includes('/*INLINE_APP*/')) {
  throw new Error('src/entrypoints/ui/markup/shell.html is missing /*INLINE_APP*/ placeholder');
}
const rawCss = CSS_FILES.map(readPartial).join('\n');
const minCss = esbuild.transformSync(rawCss, { loader: 'css', minify: true }).code.trim();
const settingsPanelsHtml = SETTINGS_PANEL_FILES.map(readPartial).join('\n');
const settingsDialogHtml = readPartial('markup/settingsDialog.html').replace(
  '/*INLINE_SETTINGS_PANELS*/',
  () => settingsPanelsHtml,
);

const assembledHtml = shellHtml
  .replace('/*INLINE_STYLES*/', () => minCss)
  .replace('/*INLINE_MAIN*/', () => readPartial('markup/main.html'))
  .replace('/*INLINE_SETTINGS_DIALOG*/', () => settingsDialogHtml)
  .replace('/*INLINE_DIALOGS*/', () => readPartial('markup/dialogs.html'));

const INLINE_TAGS = new Set(['span', 'strong', 'em', 'a', 'kbd', 'code', 'b', 'i']);
const getPrevTagName = (str, idx) => {
  const start = str.lastIndexOf('<', idx);
  if (start === -1) return '';
  const m = str.slice(start + 1, idx).match(/^\/?([a-z0-9]+)/i);
  return m ? m[1].toLowerCase() : '';
};
const getNextTagName = (str, idx) => {
  const m = str.slice(idx + 1).match(/^\/?([a-z0-9]+)/i);
  return m ? m[1].toLowerCase() : '';
};
const htmlMinifiedTemplate = assembledHtml.replace(
  /(<style>[\s\S]*?<\/style>|<script[\s\S]*?<\/script>)|<!--[\s\S]*?-->|>\s+</g,
  (match, preserved, offset, source) => {
    if (preserved) return preserved;
    if (match.startsWith('<!--')) return '';
    if (
      INLINE_TAGS.has(getPrevTagName(source, offset)) ||
      INLINE_TAGS.has(getNextTagName(source, offset + match.length - 1))
    ) {
      return '> <';
    }
    return '><';
  },
);
const leftover = [...htmlMinifiedTemplate.matchAll(/\/\*INLINE_[A-Z0-9_]*\*\//g)]
  .map((m) => m[0])
  .filter((tok) => tok !== '/*INLINE_APP*/');
if (leftover.length > 0) {
  throw new Error(`Unreplaced template placeholders: ${leftover.join(', ')}`);
}
const indexHtml = htmlMinifiedTemplate.replace('/*INLINE_APP*/', () => safeUiJs);
fs.writeFileSync(path.join(outDir, 'index.html'), indexHtml, 'utf8');

// 5. Copy manifest, config-schema (non-demo only) & icon
const iconBytes = fs.readFileSync(path.join(root, 'icon.svg'));
const schemaBytes = isDemo ? null : fs.readFileSync(path.join(root, 'config-schema.json'));
fs.writeFileSync(path.join(outDir, 'manifest.json'), manifestBytes);
if (schemaBytes) fs.writeFileSync(path.join(outDir, 'config-schema.json'), schemaBytes);
fs.writeFileSync(path.join(outDir, 'icon.svg'), iconBytes);

// 6. Create flat ZIP archive at <outDir>/<id>-v<version>.zip
const pluginBytes = fs.readFileSync(path.join(outDir, 'plugin.js'));
const indexBytes = strToU8(indexHtml);

const zipped = zipSync(
  {
    'manifest.json': new Uint8Array(manifestBytes),
    ...(schemaBytes ? { 'config-schema.json': new Uint8Array(schemaBytes) } : {}),
    'icon.svg': new Uint8Array(iconBytes),
    'plugin.js': new Uint8Array(pluginBytes),
    'index.html': indexBytes,
  },
  { level: 9 },
);

const zipName = `${manifest.id}-v${manifest.version}.zip`;
const zipPath = path.join(outDir, zipName);
fs.writeFileSync(zipPath, zipped);
if (isDemo) {
  fs.mkdirSync(dist, { recursive: true });
  fs.copyFileSync(zipPath, path.join(dist, zipName));
}

const sha256 = createHash('sha256').update(zipped).digest('hex');
const kb = (n) => `${(n / 1024).toFixed(1)} KB`;

console.log('\nBuild complete:');
console.log(`  plugin.js          : ${kb(pluginBytes.length)}`);
console.log(`  index.html         : ${kb(indexBytes.length)} (includes tree-shaken ECharts)`);
console.log(`  manifest.json      : ${kb(manifestBytes.length)}`);
if (schemaBytes) console.log(`  config-schema.json : ${kb(schemaBytes.length)}`);
console.log(`  icon.svg           : ${kb(iconBytes.length)}`);
console.log(`  ${zipName} : ${kb(zipped.length)}`);
console.log(`  SHA-256            : ${sha256}`);
