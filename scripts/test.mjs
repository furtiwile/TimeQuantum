import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const srcDir = path.join(root, 'src');
const testsDir = path.join(root, 'tests');
const outDir = path.join(root, '.tmp-tests');

const cliArgs = process.argv.slice(2);
const wantsCoverage = cliArgs.includes('--coverage');
const filterArgs = cliArgs.filter((a) => !a.startsWith('-'));

function matchesFilter(testSourcePath) {
  if (filterArgs.length === 0) return true;
  const rel = path.relative(root, testSourcePath).replace(/\\/g, '/');
  const base = path.basename(rel);
  return filterArgs.some((raw) => {
    const norm = raw.replace(/\\/g, '/').replace(/^\.\//, '');
    return rel === norm || base === norm || rel.includes(norm);
  });
}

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

fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });

try {
  const tmpSrcDir = path.join(outDir, 'src');
  const tmpTestsDir = path.join(outDir, 'tests');
  fs.mkdirSync(tmpTestsDir, { recursive: true });

  await transpileFilesParallel(walkTs(srcDir), async (file) => {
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
      sourcemap: wantsCoverage ? 'inline' : false,
    });
    fs.writeFileSync(out, appendJsExtension(fs.readFileSync(out, 'utf8'), out), 'utf8');
  });

  const outFiles = [];
  await transpileFilesParallel(walkTs(testsDir), async (file) => {
    const isTest = file.endsWith('.test.ts');
    const rel = path.relative(testsDir, file).replace(/\.ts$/, isTest ? '.mjs' : '.js');
    const out = path.join(tmpTestsDir, rel);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    await esbuild.build({
      entryPoints: [file],
      outfile: out,
      bundle: false,
      platform: 'node',
      format: 'esm',
      target: 'node20',
      sourcemap: wantsCoverage ? 'inline' : false,
    });
    fs.writeFileSync(out, appendJsExtension(fs.readFileSync(out, 'utf8'), out), 'utf8');
    if (isTest && matchesFilter(file)) outFiles.push(out);
  });
  outFiles.sort();

  if (filterArgs.length > 0 && outFiles.length === 0) {
    throw new Error(`No test files matched filters: ${filterArgs.join(', ')}`);
  }

  const nodeArgs = ['--test'];
  if (wantsCoverage) {
    nodeArgs.push('--experimental-test-coverage', '--test-coverage-exclude=**/*.test.mjs');
  }
  nodeArgs.push(...outFiles);

  execFileSync(process.execPath, nodeArgs, { cwd: root, stdio: 'inherit' });
} finally {
  cleanupOutDir();
}
