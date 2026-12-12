// 生成全部落盘夹具：
//   data/records/<game>.gqr      原始谱流（含手号/提子坐标/手闭合记号/流闭合记号+CRC）
//   data/records/referee.json    裁判逐手记载（入盘/移去/前后棋子数）
//   data/records/physical-layouts.json  40 处实体摆盘记录
// 运行：node scripts/build-fixtures.mjs
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { Board } from '../src/go/board.mjs';
import { independentPlay } from '../src/go/independent-rules.mjs';
import { idxToLabel, labelToIdx, COLOR_FROM_CHAR } from '../src/go/coord.mjs';
import { encodeStream } from '../src/stream/format.mjs';
import { SAMPLE_GAMES, buildPhysicalRecords } from '../src/fixtures/author.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const REC_DIR = join(ROOT, 'data', 'records');
mkdirSync(REC_DIR, { recursive: true });

function canonLabelGroups(groups, size) {
  // 每组按 idx 升序转标签，组间按最小 idx 排序，便于与作者规格做无序核对。
  return groups
    .map((g) => [...g].sort((a, b) => a - b).map((i) => idxToLabel(i, size)))
    .sort((a, b) => labelToIdx(a[0], size) - labelToIdx(b[0], size));
}

function canonExpect(expect, size) {
  return expect
    .map((g) => [...g].map((label) => labelToIdx(label, size)).sort((a, b) => a - b))
    .map((g) => g.map((i) => idxToLabel(i, size)))
    .sort((a, b) => labelToIdx(a[0], size) - labelToIdx(b[0], size));
}

const referee = { generatedBy: 'scripts/build-fixtures.mjs', games: {} };
const summary = [];

for (const game of SAMPLE_GAMES) {
  const size = game.size;
  const encodedHands = [];
  const entries = [];
  let seq = 0;
  let mainBoard = null;
  let mainLastSeq = 0;
  const mainCount = game.tracks[0].hands.length;

  for (const track of game.tracks) {
    const isMain = track.branch === 'main';
    const board = isMain ? new Board(size) : mainBoard.clone();
    let parentSeq = isMain ? 0 : mainLastSeq;

    track.hands.forEach(([colorChar, coordLabel], idx) => {
      seq += 1;
      const no = isMain ? idx + 1 : mainCount + idx + 1;
      const before = board.counts();
      let result;
      let coordIdx = -1;
      if (coordLabel === '-') {
        result = { ok: true, captured: [], capturedGroups: [], pass: true };
      } else {
        coordIdx = labelToIdx(coordLabel, size);
        result = board.play(coordIdx % size, Math.floor(coordIdx / size), COLOR_FROM_CHAR[colorChar]);
        if (!result.ok) {
          throw new Error(`[${game.id}] ${track.branch} 第 ${idx + 1} 手 ${colorChar} ${coordLabel} 非法: ${result.reason}`);
        }
      }
      const after = board.counts();
      const capLabels = result.capturedGroups.map((g) => g.map((i) => idxToLabel(i, size)));

      encodedHands.push({
        seq,
        branch: track.branch,
        parentSeq,
        no,
        color: colorChar,
        coord: coordLabel,
        capLabels,
      });

      entries.push({
        seq,
        branch: track.branch,
        parentSeq,
        no,
        color: colorChar,
        coord: coordLabel,
        placed: coordLabel === '-' ? [] : [coordIdx],
        removed: result.captured.map((c) => c.idx),
        removedLabels: result.captured.map((c) => idxToLabel(c.idx, size)),
        groups: result.capturedGroups.map((g) => [...g].sort((a, b) => a - b)),
        groupLabels: capLabels,
        before: { black: before.black, white: before.white, total: before.total },
        after: { black: after.black, white: after.white, total: after.total },
      });

      parentSeq = seq;
    });

    if (isMain) {
      mainBoard = board;
      mainLastSeq = seq;
    }
  }

  // 作者显式预期核对。
  if (game.expectCaptures) {
    for (const [noKey, want] of Object.entries(game.expectCaptures)) {
      const entry = entries.find((e) => e.no === Number(noKey) && e.branch === 'main');
      if (!entry) throw new Error(`[${game.id}] 找不到手号 ${noKey}`);
      const got = canonLabelGroups(entry.groups, size);
      const wantCanon = canonExpect(want, size);
      if (JSON.stringify(got) !== JSON.stringify(wantCanon)) {
        throw new Error(`[${game.id}] 手 ${noKey} 提串不符: got=${JSON.stringify(got)} want=${JSON.stringify(wantCanon)}`);
      }
    }
  }
  for (const track of game.tracks) {
    if (track.expectedFirstCapture) {
      const firstNo = mainCount + 1;
      const entry = entries.find((e) => e.branch === track.branch && e.no === firstNo);
      const got = canonLabelGroups(entry.groups, size);
      const want = canonExpect(track.expectedFirstCapture, size);
      if (JSON.stringify(got) !== JSON.stringify(want)) {
        throw new Error(`[${game.id}] 旁支 ${track.branch} 首提不符: got=${JSON.stringify(got)} want=${JSON.stringify(want)}`);
      }
    }
  }

  const text = encodeStream({ meta: { id: game.id, size, kind: game.kind }, hands: encodedHands });
  writeFileSync(join(REC_DIR, game.file), text, 'utf8');
  referee.games[game.id] = {
    id: game.id,
    file: game.file,
    kind: game.kind,
    title: game.title,
    size,
    forkNo: game.forkNo ?? mainCount,
    entries,
  };
  const capHands = entries.filter((e) => e.removed.length > 0).length;
  const totalRemoved = entries.reduce((s, e) => s + e.removed.length, 0);
  summary.push(`  ${game.file.padEnd(18)} ${String(entries.length).padStart(3)} 手, 提子手 ${capHands}, 共移去 ${totalRemoved} 子`);
}

// 40 处实体摆盘：写入前用两套规则核对所有显式探针。
const layouts = buildPhysicalRecords();
if (layouts.length !== 40) throw new Error(`实体摆盘数量应为 40，实际 ${layouts.length}`);
let probeCount = 0;
for (const rec of layouts) {
  for (const probe of rec.probes ?? []) {
    probeCount++;
    const stones = rec.stones.map(([x, y, c]) => ({ x, y, c }));
    const board = Board.fromStones(rec.size, stones);
    const r = board.play(probe.at[0], probe.at[1], probe.color);
    if (!r.ok) throw new Error(`摆盘 ${rec.id} 探针落子非法: ${r.reason}`);
    const got = canonLabelGroups(r.capturedGroups, rec.size);
    const want = canonExpect(probe.expect, rec.size);
    if (JSON.stringify(got) !== JSON.stringify(want)) {
      throw new Error(`摆盘 ${rec.id} 探针提串不符: got=${JSON.stringify(got)} want=${JSON.stringify(want)}`);
    }
    // 独立第二实现交叉核对同一探针。
    const ind = independentPlay(rec.size, Board.fromStones(rec.size, stones).grid, {
      idx: probe.at[1] * rec.size + probe.at[0],
      color: probe.color,
    });
    if (!ind.ok) throw new Error(`摆盘 ${rec.id} 独立规则探针失败: ${ind.reason}`);
    const indCanon = canonLabelGroups(ind.removedGroups, rec.size);
    if (JSON.stringify(indCanon) !== JSON.stringify(want)) {
      throw new Error(`摆盘 ${rec.id} 独立规则与预期不符: ${JSON.stringify(indCanon)}`);
    }
  }
}

writeFileSync(join(REC_DIR, 'physical-layouts.json'), JSON.stringify(layouts, null, 2) + '\n', 'utf8');
writeFileSync(join(REC_DIR, 'referee.json'), JSON.stringify(referee, null, 2) + '\n', 'utf8');

console.log('夹具生成完成：');
for (const line of summary) console.log(line);
console.log(`  physical-layouts.json  ${layouts.length} 处摆盘, ${probeCount} 个显式提子探针（双引擎一致）`);
console.log(`  referee.json           ${Object.keys(referee.games).length} 局裁判逐手台账`);
