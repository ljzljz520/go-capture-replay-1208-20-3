// 局面征答批阅性能基准：
//   双核（BENCH_TAG=dual taskset -c 0,1）批阅 6000 份答卷 < 1.3 秒。
// 运行：node scripts/quiz-bench.mjs [sheets]；BENCH_TAG=dual taskset -c 0,1 node scripts/quiz-bench.mjs
import { writeFileSync, mkdirSync, readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cpus } from 'node:os';

import { parseStream } from '../src/stream/reader.mjs';
import { TreeDesk } from '../src/desk/timeline.mjs';
import { buildQuizFromParsed } from '../src/quiz/quiz-core.mjs';
import { generateAnswerSheets } from '../src/quiz/sheet-gen.mjs';
import { GraderPool } from '../src/quiz/grader-pool.mjs';
import { GraderRegistry } from '../src/quiz/grader.mjs';
import { gradeAnswer } from '../src/quiz/quiz-core.mjs';
import { SAMPLE_GAMES } from '../src/fixtures/author.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const TOTAL = Number(process.argv[2] ?? 6000);
const TAG = process.env.BENCH_TAG ? `-${process.env.BENCH_TAG}` : '';
const GATE_MS = 1300;

function cpusAllowedList() {
  try {
    return readFileSync('/proc/self/status', 'utf8').match(/^Cpus_allowed_list:\s*(.+)$/m)?.[1].trim() ?? null;
  } catch {
    return null;
  }
}

// 从样例谱构建题快照。
const quizzes = [];
for (const game of SAMPLE_GAMES) {
  const text = readFileSync(join(ROOT, 'data', 'records', game.file), 'utf8');
  const parsed = parseStream(text);
  const desk = new TreeDesk(parsed.meta);
  desk.addAll(parsed.commits);
  for (const h of parsed.commits.filter((x) => x.capGroups && x.capGroups.length > 0)) {
    quizzes.push(
      buildQuizFromParsed(parsed, {
        captureSeq: h.seq,
        branch: h.branch,
        quizId: `q-${game.id}-${h.branch}-seq${h.seq}`,
        desk,
      }),
    );
  }
}
if (quizzes.length === 0) throw new Error('没有可用征答题');

// 50 张夹具形态按轮转放大到 6000 张（保持“紧挨活棋”的标记分布）。
const baseSheets = generateAnswerSheets(quizzes, { count: 50 });
const sheets = [];
for (let k = 0; k < TOTAL; k++) {
  const base = baseSheets[k % baseSheets.length];
  sheets.push({
    sheetId: `bulk-${String(k + 1).padStart(6, '0')}`,
    quizId: base.quizId,
    version: base.version,
    markedIdxs: base.markedIdxs,
  });
}
const quizOf = (quizId, version) => quizzes.find((q) => q.quizId === quizId && q.version === version) ?? null;

// 正确性预检：同程批阅与纯函数判分一致。
const probe = new GraderRegistry();
for (const s of sheets.slice(0, 200)) {
  const q = quizOf(s.quizId, s.version);
  const a = probe.gradeSheet(q, s);
  const b = gradeAnswer(q.answerGroups, s.markedIdxs);
  if (a.score100 !== b.score100 || a.fullMarks !== b.fullMarks) {
    throw new Error(`批阅预检分歧 @${s.sheetId}`);
  }
}

// ---------- 同程（单线程）基准 ----------
const local = new GraderRegistry();
for (const q of quizzes) local.prepare(q);
// 预热触发 JIT。
for (let w = 0; w < 3; w++) local.gradeBatch(sheets.slice(0, 500), quizOf);
const localT0 = performance.now();
const localResults = local.gradeBatch(sheets, quizOf);
const localMs = performance.now() - localT0;

// ---------- 双核 worker 池基准 ----------
const pool = new GraderPool({ workers: 2 });
await pool.prepare(quizzes);
// 预热：worker 就绪 + JIT。
await pool.gradeBatch(sheets.slice(0, 500), quizOf);
const poolT0 = performance.now();
const poolResults = await pool.gradeBatch(sheets, quizOf);
const poolMs = performance.now() - poolT0;
await pool.terminate();

// 双路结果一致。
let parityOk = localResults.length === poolResults.length;
for (let i = 0; i < localResults.length && parityOk; i++) {
  parityOk =
    localResults[i].score100 === poolResults[i].score100 &&
    localResults[i].fullMarks === poolResults[i].fullMarks &&
    localResults[i].groupsExact === poolResults[i].groupsExact;
}
const scoreDist = {};
for (const r of poolResults) scoreDist[r.score100] = (scoreDist[r.score100] ?? 0) + 1;

const gate = poolMs < GATE_MS;
const report = {
  generatedAt: new Date().toISOString(),
  environment: {
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    cpus: cpus().length,
    cpuModel: cpus()[0]?.model ?? null,
    cpusAllowedList: cpusAllowedList(),
    benchTag: TAG || 'default',
  },
  workload: {
    sheets: TOTAL,
    quizzes: quizzes.length,
    avgMarksPerSheet: Number((sheets.reduce((s, x) => s + x.markedIdxs.length, 0) / TOTAL).toFixed(2)),
  },
  grading: {
    localMs: Number(localMs.toFixed(3)),
    poolMs: Number(poolMs.toFixed(3)),
    poolWorkers: 2,
    throughputPerSec: Math.round(TOTAL / (poolMs / 1000)),
    scoreDistribution: scoreDist,
    localPoolParity: parityOk,
    gateUnder1300Ms: gate,
  },
  gate: { dualCore6000Under1_3s: gate, pass: gate && parityOk },
};

mkdirSync(join(ROOT, 'reports'), { recursive: true });
const outPath = join(ROOT, 'reports', `quiz-bench${TAG}.json`);
writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n');

console.log('═'.repeat(88));
console.log(`局面征答批阅基准（${TAG || '本机默认'}，CPU 允许列表: ${report.environment.cpusAllowedList ?? 'n/a'}）`);
console.log('═'.repeat(88));
console.log(`答卷 ${TOTAL} 张 / 题 ${quizzes.length} 道 / 平均每张标注 ${report.workload.avgMarksPerSheet} 点`);
console.log(`同程批阅 ${localMs.toFixed(2)}ms；双核池批阅 ${poolMs.toFixed(2)}ms（${report.grading.throughputPerSec.toLocaleString()} 卷/秒）`);
console.log(`双路结果一致=${parityOk}；分数分布=${JSON.stringify(scoreDist)}`);
console.log('─'.repeat(88));
console.log(`门槛：双核批阅 ${TOTAL} 卷 < ${GATE_MS}ms => ${gate ? 'PASS' : 'FAIL'}（${poolMs.toFixed(2)}ms）`);
console.log(`报告已写入 ${outPath.replace(ROOT + '/', '')}`);
process.exit(gate && parityOk ? 0 : 1);
