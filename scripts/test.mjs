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

const wantsCoverage = process.argv.includes('--coverage');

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
  const fromDir = path.dirname(outFilePath);
  const srcFromDir = path.join(srcDir, path.relative(path.join(outDir, 'src'), fromDir));
  return code.replace(/(from\s+['"])(\.\.?\/[^'"]+)(['"])/g, (_, prefix, spec, quote) => {
    if (spec.endsWith('.js')) return `${prefix}${spec}${quote}`;
    const candidateDir = path.resolve(fromDir.includes(`${path.sep}tests`) ? path.join(root, path.relative(outDir, fromDir)) : srcFromDir, spec);
    if (fs.existsSync(candidateDir) && fs.statSync(candidateDir).isDirectory()) {
      return `${prefix}${spec}/index.js${quote}`;
    }
    return `${prefix}${spec}.js${quote}`;
  });
}

fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });

try {
  const tmpSrcDir = path.join(outDir, 'src');
  const tmpTestsDir = path.join(outDir, 'tests');
  fs.mkdirSync(tmpTestsDir, { recursive: true });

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
      sourcemap: wantsCoverage ? 'inline' : false,
    });
    fs.writeFileSync(out, appendJsExtension(fs.readFileSync(out, 'utf8'), out), 'utf8');
  }

  const outFiles = [];
  for (const file of fs.readdirSync(testsDir).filter((f) => f.endsWith('.test.ts'))) {
    const out = path.join(tmpTestsDir, path.basename(file, '.ts') + '.mjs');
    await esbuild.build({
      entryPoints: [path.join(testsDir, file)],
      outfile: out,
      bundle: false,
      platform: 'node',
      format: 'esm',
      target: 'node20',
      sourcemap: wantsCoverage ? 'inline' : false,
    });
    fs.writeFileSync(out, appendJsExtension(fs.readFileSync(out, 'utf8'), out), 'utf8');
    outFiles.push(out);
  }

  const nodeArgs = ['--test'];
  if (wantsCoverage) {
    nodeArgs.push('--experimental-test-coverage', '--test-coverage-exclude=**/*.test.mjs');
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
