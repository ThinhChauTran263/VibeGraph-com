import { mkdirSync, copyFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = join(dirname(fileURLToPath(import.meta.url)), '..');

const assetPairs = [
  ['credentials/vibegraph.svg', 'dist/credentials/vibegraph.svg'],
  ['nodes/VibeGraph/vibegraph.svg', 'dist/nodes/VibeGraph/vibegraph.svg'],
  ['nodes/VibeGraphTrigger/vibegraph.svg', 'dist/nodes/VibeGraphTrigger/vibegraph.svg'],
];

for (const [srcRel, destRel] of assetPairs) {
  const src = join(rootDir, srcRel);
  const dest = join(rootDir, destRel);
  if (existsSync(src)) {
    mkdirSync(dirname(dest), { recursive: true });
    copyFileSync(src, dest);
  }
}
