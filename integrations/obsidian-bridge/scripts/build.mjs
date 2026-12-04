import { build } from 'esbuild';
import { copyFile, mkdir, chmod } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const distDir = resolve(rootDir, 'dist');

await mkdir(distDir, { recursive: true });

// 1. Emit declaration files (.d.ts) for programmatic consumers
const tscBin = resolve(
  rootDir,
  'node_modules',
  'typescript',
  'bin',
  'tsc',
);
execFileSync(process.execPath, [tscBin, '--emitDeclarationOnly', '--outDir', distDir], {
  cwd: rootDir,
  stdio: 'inherit',
});

// 2. Bundle Obsidian Desktop Community Plugin (dist/main.js)
await build({
  entryPoints: [resolve(rootDir, 'src/main.ts')],
  outfile: resolve(distDir, 'main.js'),
  bundle: true,
  platform: 'node',
  target: 'es2022',
  format: 'cjs',
  external: [
    'obsidian',
    'electron',
    '@codemirror/*',
    '@lezer/*',
  ],
  sourcemap: false,
  logLevel: 'info',
});

// 3. Bundle Standalone Vault Exporter CLI (dist/export-vault.js)
await build({
  entryPoints: [resolve(rootDir, 'src/export-vault.ts')],
  outfile: resolve(distDir, 'export-vault.js'),
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'cjs',
  banner: {
    js: '#!/usr/bin/env node',
  },
  sourcemap: false,
  logLevel: 'info',
});

// 4. Bundle Library Entry Point (dist/index.js)
await build({
  entryPoints: [resolve(rootDir, 'src/index.ts')],
  outfile: resolve(distDir, 'index.js'),
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'cjs',
  external: ['obsidian'],
  sourcemap: false,
  logLevel: 'info',
});

await copyFile(resolve(rootDir, 'manifest.json'), resolve(distDir, 'manifest.json'));
await copyFile(resolve(rootDir, 'styles.css'), resolve(distDir, 'styles.css'));

try {
  await chmod(resolve(distDir, 'export-vault.js'), 0o755);
} catch {
  // Ignore chmod no-op on Windows
}
