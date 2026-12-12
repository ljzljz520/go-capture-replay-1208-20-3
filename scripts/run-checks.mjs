// 全量正确性核查入口：
//   node scripts/run-checks.mjs
// 退出码 0 = 全部通过；报告写入 reports/verification.json。
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { runVerification } from '../src/verify/verify-core.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const readText = (rel) => readFileSync(join(ROOT, 'data', rel), 'utf8');
const readJson = (rel) => JSON.parse(readText(rel));

const t0 = performance.now();
const report = await runVerification({ readText, readJson });
const elapsed = performance.now() - t0;

const lines = [];
const bar = (ok) => (ok ? 'PASS' : 'FAIL');
console.log('═'.repeat(92));
console.log('围棋接谱台 · 全量核查（断口枚举 / 碎包等价 / 40 摆盘 / 裁判跳转 / 分支祖先 / 规则边界）');
console.log('═'.repeat(92));
for (const g of report.groups) {
  const passed = g.checks.filter((c) => c.ok).length;
  console.log(`\n■ ${g.title}  [${passed}/${g.checks.length}]`);
  for (const c of g.checks) {
    console.log(`  ${c.ok ? '✓' : '✗'} [${bar(c.ok)}] ${c.name}`);
    if (!c.ok || process.env.VERBOSE) {
      console.log(`        ${String(c.detail).slice(0, 600)}`);
    }
  }
}
console.log('\n' + '─'.repeat(92));
console.log(`合计 ${report.totals.passed}/${report.totals.checks} 项通过，核查耗时 ${(elapsed / 1000).toFixed(2)}s`);
if (report.ok) console.log('结论：全部核查通过。');
else console.log('结论：存在失败项，见上方 ✗。');

mkdirSync(join(ROOT, 'reports'), { recursive: true });
writeFileSync(
  join(ROOT, 'reports', 'verification.json'),
  JSON.stringify({ ok: report.ok, totals: report.totals, elapsedMs: elapsed, groups: report.groups }, null, 2) + '\n',
);

process.exit(report.ok ? 0 : 1);
