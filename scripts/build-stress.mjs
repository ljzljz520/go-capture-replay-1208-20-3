// 生成 150 万手压力谱文件（一次性）：
//   node scripts/build-stress.mjs [moves]
import { writeFileSync, mkdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { generateStressStream } from '../src/desk/stress-gen.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = join(ROOT, 'data', 'stress');
mkdirSync(OUT_DIR, { recursive: true });
const moves = Number(process.argv[2] ?? 1_500_000);
const outFile = join(OUT_DIR, `stress-${moves}.gqr`);
const metaFile = join(OUT_DIR, `stress-${moves}.json`);

const t0 = performance.now();
const { text, stats } = generateStressStream({ moves });
writeFileSync(outFile, text, 'utf8');
const elapsed = performance.now() - t0;
const sizeMB = statSync(outFile).size / 1024 / 1024;
writeFileSync(metaFile, JSON.stringify({ file: `stress-${moves}.gqr`, moves, generatedMs: elapsed, sizeMB, stats }, null, 2) + '\n');
console.log(`压力谱已写入 ${outFile}`);
console.log(`  ${moves} 手 / ${sizeMB.toFixed(1)} MB / 生成耗时 ${(elapsed / 1000).toFixed(1)}s`);
console.log(`  落子 ${stats.placed}，Pass ${stats.passes}，提子手 ${stats.captureHands}，移去棋子 ${stats.captures}`);
console.log(`  终盘 ${JSON.stringify(stats.finalCounts)}，CRC ${stats.crc}`);
