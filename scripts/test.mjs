import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const testsDir = path.join(root, 'tests');
const outDir = path.join(root, '.tmp-tests');

const wantsCoverage = process.argv.includes('--coverage');

fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });

try {
  const srcDir = path.join(root, 'src');
  const tmpSrcDir = path.join(outDir, 'src');
  const tmpTestsDir = path.join(outDir, 'tests');
  fs.mkdirSync(tmpSrcDir, { recursive: true });
  fs.mkdirSync(tmpTestsDir, { recursive: true });

  // Transpile pure src modules individually so Node reports accurate per-file coverage.
  const srcFiles = fs
    .readdirSync(srcDir)
    .filter((f) => f.endsWith('.ts'))
    .map((f) => path.join(srcDir, f));

  for (const file of srcFiles) {
    const out = path.join(tmpSrcDir, path.basename(file, '.ts') + '.js');
    await esbuild.build({
      entryPoints: [file],
      outfile: out,
      bundle: false,
      platform: 'node',
      format: 'esm',
      target: 'node20',
      sourcemap: wantsCoverage ? 'inline' : false,
    });
  }

  // Rewrite relative imports inside transpiled src/ files to include `.js`
  for (const file of fs.readdirSync(tmpSrcDir).filter((f) => f.endsWith('.js'))) {
    const full = path.join(tmpSrcDir, file);
    const code = fs.readFileSync(full, 'utf8').replace(/(from\s+['"]\.\/[^'"]+)(['"])/g, '$1.js$2');
    fs.writeFileSync(full, code, 'utf8');
  }

  const testFiles = fs
    .readdirSync(testsDir)
    .filter((f) => f.endsWith('.test.ts'))
    .map((f) => path.join(testsDir, f));

  const outFiles = [];
  for (const file of testFiles) {
    const out = path.join(tmpTestsDir, path.basename(file, '.ts') + '.mjs');
    await esbuild.build({
      entryPoints: [file],
      outfile: out,
      bundle: false,
      platform: 'node',
      format: 'esm',
      target: 'node20',
      sourcemap: wantsCoverage ? 'inline' : false,
    });
    const code = fs
      .readFileSync(out, 'utf8')
      .replace(/(from\s+['"]\.\.\/src\/[^'"]+)(['"])/g, '$1.js$2');
    fs.writeFileSync(out, code, 'utf8');
    outFiles.push(out);
  }

  const nodeArgs = ['--test'];
  if (wantsCoverage) {
    nodeArgs.push(
      '--experimental-test-coverage',
      '--test-coverage-exclude=**/*.test.mjs',
    );
  }
  nodeArgs.push(...outFiles);

  execFileSync(process.execPath, nodeArgs, { cwd: root, stdio: 'inherit' });
} finally {
  try {
    fs.rmSync(outDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  } catch {
    // Ignore transient Windows file-lock during cleanup
  }
}
