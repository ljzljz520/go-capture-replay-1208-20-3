// 性能门槛基准：
//   1) 双核量级硬件上 10 秒内吃完 150 万手原始谱流（解析+CRC+规则+计数台账）；
//   2) 来回切换手数的查询 P95 < 45ms（含检查点重放与页面视图模型）。
// 运行：node scripts/bench.mjs [moves]；BENCH_TAG=dual taskset -c 0,1 node scripts/bench.mjs
import { readFileSync, existsSync, writeFileSync, mkdirSync, statSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cpus } from 'node:os';

import { StreamReader } from '../src/stream/reader.mjs';
import { VolumeDesk } from '../src/desk/volume.mjs';
import { mulberry32 } from '../src/desk/stress-gen.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const MOVES = Number(process.argv[2] ?? 1_500_000);
const TAG = process.env.BENCH_TAG ? `-${process.env.BENCH_TAG}` : '';
const STRESS_DIR = join(ROOT, 'data', 'stress');

function findStressFile(moves) {
  const preferred = join(STRESS_DIR, `stress-${moves}.gqr`);
  if (existsSync(preferred)) return preferred;
  if (existsSync(STRESS_DIR)) {
    const f = readdirSync(STRESS_DIR).find((n) => n.startsWith('stress-') && n.endsWith('.gqr'));
    if (f) return join(STRESS_DIR, f);
  }
  return null;
}

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const pos = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[pos];
}

function summarizeLatencies(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const sum = samples.reduce((s, x) => s + x, 0);
  return {
    n: samples.length,
    p50Ms: Number(percentile(sorted, 50).toFixed(4)),
    p95Ms: Number(percentile(sorted, 95).toFixed(4)),
    p99Ms: Number(percentile(sorted, 99).toFixed(4)),
    maxMs: Number(sorted[sorted.length - 1].toFixed(4)),
    meanMs: Number((sum / samples.length).toFixed(4)),
  };
}

function cpusAllowedList() {
  try {
    const status = readFileSync('/proc/self/status', 'utf8');
    const m = status.match(/^Cpus_allowed_list:\s*(.+)$/m);
    return m ? m[1].trim() : null;
  } catch {
    return null;
  }
}

const file = findStressFile(MOVES);
if (!file) {
  console.error(`未找到压力谱 ${STRESS_DIR}/stress-${MOVES}.gqr，请先运行 npm run stress`);
  process.exit(2);
}
const fileMB = statSync(file).size / 1024 / 1024;

// ---------- 1) 吃谱（读盘 + 碎包式整段喂入 + 逐手规则应用与记账） ----------
const readT0 = performance.now();
const text = readFileSync(file, 'utf8');
const readMs = performance.now() - readT0;

const desk = new VolumeDesk(19, { checkpointEvery: 128 });
const ingestT0 = performance.now();
const reader = new StreamReader({
  compact: true,
  retainCommits: false,
  onCommit: (h) => desk.addCommit(h),
});
reader.feed(text);
const result = reader.finish();
const ingestMs = performance.now() - ingestT0;
const totalConsumeMs = readMs + ingestMs;

if (!result.end?.crcOk) throw new Error('压力谱 CRC 校验失败');
if (desk.count !== MOVES) throw new Error(`吃谱手数不符: ${desk.count} != ${MOVES}`);
const stats = desk.stats();
if (stats.recordedCapTotal !== stats.totalCaptured) {
  throw new Error(`谱面提子坐标计数与规则移去数不符: 谱面 ${stats.recordedCapTotal} / 规则 ${stats.totalCaptured}`);
}
if (stats.recordedCapHands !== stats.captureHands) {
  throw new Error(`提子手数不符: 谱面 ${stats.recordedCapHands} / 规则 ${stats.captureHands}`);
}

// 抽 200 个随机手核对检查点重建盘面的计数与台账一致。
const rnd = mulberry32(0xbeef);
const verifySamples = [];
for (let t = 0; t < 200; t++) {
  const i = Math.floor(rnd() * MOVES);
  const v = desk.goto(i);
  if (v.after.black !== desk.afterB[i] || v.after.white !== desk.afterW[i]) {
    throw new Error(`检查点重建计数不符 @${i}`);
  }
  const live = desk.boardAfter(i).counts();
  if (live.black !== v.after.black || live.white !== v.after.white) throw new Error(`重建盘面计数不符 @${i}`);
  verifySamples.push(i);
}
const finalView = desk.goto(MOVES - 1);
if (finalView.after.black !== stats.finalCounts.black || finalView.after.white !== stats.finalCounts.white) {
  throw new Error('终盘计数与实时棋盘不一致');
}

// ---------- 2) 来回切换手数 P95 ----------
// 页面切换的真实查询 = goto（检查点重放 + 前后计数 + 提子坐标）+ 视图模型格子数组。
function buildCells(view) {
  const cells = new Array(view.grid.length);
  for (let i = 0; i < view.grid.length; i++) cells[i] = view.grid[i];
  return cells;
}

const SWITCH_N = 5000;
const hot = [0, 1, 17, 12345, 999999, MOVES - 1, MOVES - 17, 777777];
// 预热（V8 优化 + 检查点缓存行为稳定）。
for (let k = 0; k < 300; k++) desk.goto((rnd() * MOVES) | 0);

const gotoSamples = [];
const viewSamples = [];
let prev = 0;
const switchRnd = mulberry32(0xc0ffee);
for (let t = 0; t < SWITCH_N; t++) {
  let i;
  const mode = t % 4;
  if (mode === 0) i = hot[Math.floor(switchRnd() * hot.length)]; // 热点来回
  else if (mode === 1) i = prev; // 回到上一手（典型来回切换）
  else if (mode === 2) i = (prev + ((switchRnd() * 513) | 0) - 256 + MOVES) % MOVES; // 邻近跳
  else i = (switchRnd() * MOVES) | 0; // 全区间随机
  prev = i;

  const t0 = performance.now();
  const v = desk.goto(i);
  gotoSamples.push(performance.now() - t0);

  const t1 = performance.now();
  buildCells(v);
  viewSamples.push(performance.now() - t1);
}
const gotoLat = summarizeLatencies(gotoSamples);
const payloadLat = summarizeLatencies(viewSamples);

// 端到端“切换响应”（goto + 视图模型）合并样本按每次请求分别计时更贴近页面：
const e2eSamples = [];
const e2eRnd = mulberry32(0x1234);
for (let t = 0; t < 2000; t++) {
  const i = (e2eRnd() * MOVES) | 0;
  const t0 = performance.now();
  const v = desk.goto(i);
  buildCells(v);
  e2eSamples.push(performance.now() - t0);
}
const e2eLat = summarizeLatencies(e2eSamples);

// ---------- 判定与报告 ----------
const gateIngest = ingestMs < 10_000;
const gateP95 = e2eLat.p95Ms < 45;
const gate = gateIngest && gateP95;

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
  input: { file: file.replace(ROOT + '/', ''), moves: MOVES, sizeMB: Number(fileMB.toFixed(2)) },
  ingestion: {
    readFileMs: Number(readMs.toFixed(2)),
    consumeMs: Number(ingestMs.toFixed(2)),
    endToEndMs: Number(totalConsumeMs.toFixed(2)),
    throughputMovesPerSec: Math.round(MOVES / (ingestMs / 1000)),
    gate10s: gateIngest,
    stats,
    checkpointCount: desk.checkpoints.length,
    checkpointEvery: desk.K,
    randomRebuildChecks: verifySamples.length,
  },
  switching: {
    requests: SWITCH_N,
    gotoOnly: gotoLat,
    viewPayloadOnly: payloadLat,
    gotoPlusViewModel: e2eLat,
    gateP95Under45Ms: gateP95,
  },
  gate: {
    consume1_500_000Under10s: gateIngest,
    switchP95Under45ms: gateP95,
    pass: gate,
  },
};

mkdirSync(join(ROOT, 'reports'), { recursive: true });
const outPath = join(ROOT, 'reports', `bench-report${TAG}.json`);
writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n');

console.log('═'.repeat(88));
console.log(`百万手性能基准（${TAG || '本机默认'}，CPU 允许列表: ${report.environment.cpusAllowedList ?? 'n/a'}，${report.environment.cpuModel}）`);
console.log('═'.repeat(88));
console.log(`输入 ${report.input.file}：${MOVES.toLocaleString()} 手 / ${fileMB.toFixed(1)} MB`);
console.log(`吃谱：读盘 ${readMs.toFixed(0)}ms + 解析/CRC/规则/记账 ${ingestMs.toFixed(0)}ms（端到端 ${totalConsumeMs.toFixed(0)}ms）`);
console.log(`吞吐 ${report.ingestion.throughputMovesPerSec.toLocaleString()} 手/秒；检查点 ${stats.checkpoints} 个；提子手 ${stats.captureHands.toLocaleString()}，移去 ${stats.totalCaptured.toLocaleString()} 子`);
console.log(`切换 P95：goto=${gotoLat.p95Ms}ms，goto+视图模型=${e2eLat.p95Ms}ms（P50 ${e2eLat.p50Ms} / P99 ${e2eLat.p99Ms} / max ${e2eLat.maxMs}），样本 ${e2eLat.n}`);
console.log('─'.repeat(88));
console.log(`门槛：10s 吃完 150 万手 => ${gateIngest ? 'PASS' : 'FAIL'}（${ingestMs.toFixed(0)}ms）；P95<45ms => ${gateP95 ? 'PASS' : 'FAIL'}（${e2eLat.p95Ms}ms）`);
console.log(`报告已写入 ${outPath.replace(ROOT + '/', '')}`);
process.exit(gate ? 0 : 1);
