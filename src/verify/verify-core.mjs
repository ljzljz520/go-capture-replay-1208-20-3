// 验证核心：Node 脚本与浏览器“自检”面板共用同一套核查逻辑。
// 依赖通过 readText/readJson 注入（Node 读盘，浏览器 fetch），本模块不碰 node:*。

import { StreamReader, parseStream, canonicalCommits } from '../stream/reader.mjs';
import { TreeDesk } from '../desk/timeline.mjs';
import { Board } from '../go/board.mjs';
import { independentPlay } from '../go/independent-rules.mjs';
import { labelToIdx, idxToLabel, BLACK, WHITE, COLOR_FROM_CHAR } from '../go/coord.mjs';
import { SAMPLE_GAMES, mulberry32 } from '../fixtures/author.mjs';
import { verifyQuizFeature } from './verify-quiz.mjs';

const enc = (v) => JSON.stringify(v);
const c3 = (c) => ({ black: c.black, white: c.white, total: c.total });
const numSorted = (arr) => [...arr].sort((a, b) => a - b);

function fieldSpans(line, baseOffset) {
  const parts = [];
  let start = 0;
  // 按 '|' 切分并记录每字段在全文中的起止偏移
  const indices = [0];
  for (let i = 0; i < line.length; i++) if (line[i] === '|') indices.push(i + 1);
  for (let k = 0; k < indices.length; k++) {
    const s = indices[k];
    const e = k + 1 < indices.length ? indices[k + 1] - 1 : line.length;
    parts.push({ text: line.slice(s, e), start: baseOffset + s, end: baseOffset + e });
  }
  return parts;
}

// 盘点三类记号（手号、提子坐标、闭合记号）内部的所有断口位置。
export function tokenBreakInventory(text) {
  const inv = { moveNo: [], coord: [], seal: [], close: [] };
  let pos = 0;
  while (pos < text.length) {
    let nl = text.indexOf('\n', pos);
    if (nl === -1) nl = text.length;
    const line = text.slice(pos, nl);
    if (line.startsWith('H|')) {
      const f = fieldSpans(line, pos);
      const noField = f[4]; // H|seq|branch|parent|no|color|coord|cap|seal
      for (let k = 1; k < noField.text.length; k++) inv.moveNo.push(noField.start + k);
      const coordField = f[6];
      if (coordField.text !== '-') {
        for (let k = 1; k < coordField.text.length; k++) inv.coord.push(coordField.start + k);
      }
      const capField = f[7];
      if (capField.text !== '-') {
        const re = /[A-HJ-T]\d{1,2}/g;
        let m;
        while ((m = re.exec(capField.text))) {
          const absStart = capField.start + m.index;
          for (let k = 1; k < m[0].length; k++) inv.coord.push(absStart + k);
        }
      }
      const sealField = f[8];
      for (let k = 1; k < sealField.text.length; k++) inv.seal.push(sealField.start + k);
    } else if (line.startsWith('END|')) {
      const f = fieldSpans(line, pos);
      const mark = f[1]; // <<GQR-END>>
      for (let k = 1; k < mark.text.length; k++) inv.close.push(mark.start + k);
    }
    if (nl === text.length) break;
    pos = nl + 1;
  }
  return inv;
}

// 在指定断口把全文切成两包续读，返回与整段规范化结果是否一致。
function cutAndCompare(text, cut, wholeCanon) {
  const r = new StreamReader();
  r.feed(text.slice(0, cut));
  r.feed(text.slice(cut));
  const res = r.finish();
  return enc(canonicalCommits(res.commits)) === wholeCanon;
}

function charFeedCanon(text) {
  const r = new StreamReader();
  for (const ch of Array.from(text)) r.feed(ch);
  return enc(canonicalCommits(r.finish().commits));
}

// “刚好只收到半个坐标，盘面先停在原地别动”专项守卫。
export function halfCoordinateGuard(text, label, { driveBoard = true } = {}) {
  const idx = text.indexOf(label);
  if (idx < 0) throw new Error(`谱流中找不到坐标记号 ${label}`);
  // 只在该记号的第一个字符后断开（半个坐标）。
  const cut = idx + 1;
  const prefix = text.slice(0, cut);
  const board = driveBoard ? new Board(19) : null;
  const reader = new StreamReader({
    onCommit: driveBoard
      ? (h) => {
          if (!h.isPass) {
            const r = board.play(h.coordIdx % board.size, Math.floor(h.coordIdx / board.size), COLOR_FROM_CHAR[h.color]);
            if (!r.ok) throw new Error(`守卫回放非法: ${h.seq} ${r.reason}`);
          }
        }
      : null,
  });
  const feedResult = reader.feed(prefix);
  // 只统计以换行收尾的完整 H 行；切在记号中间的残行虽以 'H|' 开头但不算完整行。
  const completeHLines = (prefix.match(/^H\|[^\n]*\n/gm) || []).length;
  const committedBefore = reader.commits.length;
  const boardCountsBefore = board ? board.counts() : null;

  // 续上剩余字节。
  reader.feed(text.slice(cut));
  const finalRes = reader.finish();
  const whole = parseStream(text);
  const finalMatch = enc(canonicalCommits(finalRes.commits)) === enc(canonicalCommits(whole.commits));

  // 用完整谱独立回放得到终盘计数（仅线性谱做盘面级守卫）。
  let boardFinalMatch = true;
  if (driveBoard) {
    const expectedBoard = new Board(whole.meta.size);
    for (const h of whole.commits) {
      if (!h.isPass) {
        const r = expectedBoard.play(h.coordIdx % expectedBoard.size, Math.floor(h.coordIdx / expectedBoard.size), COLOR_FROM_CHAR[h.color]);
        if (!r.ok) throw new Error(`守卫整段回放非法 seq=${h.seq}`);
      }
    }
    const finalBoardCounts = board.counts();
    boardFinalMatch = enc(finalBoardCounts) === enc(expectedBoard.counts());
  }

  return {
    label,
    cutAfterFirstChar: cut - idx,
    completeHLinesInPrefix: completeHLines,
    committedWhileHalf: committedBefore,
    pendingChars: feedResult.pendingChars,
    boardCountsAtHalf: boardCountsBefore,
    boardFrozenAtHalf:
      !driveBoard || (committedBefore === 0 && boardCountsBefore.black === 0 && boardCountsBefore.white === 0),
    finalCanonicalMatch: finalMatch,
    boardFinalMatch,
    pass:
      committedBefore === completeHLines &&
      (!driveBoard || (committedBefore === 0 && boardCountsBefore.black === 0 && boardCountsBefore.white === 0)) &&
      finalMatch &&
      boardFinalMatch,
  };
}

export function verifyStreamText(game, text) {
  const gameId = game.id;
  const checks = [];
  const whole = parseStream(text);
  const wholeCanon = enc(canonicalCommits(whole.commits));

  // 1) 全断口两包枚举：每个字符偏移都切一刀。
  const failures = [];
  let tested = 0;
  for (let cut = 1; cut < text.length; cut++) {
    tested++;
    try {
      if (!cutAndCompare(text, cut, wholeCanon)) failures.push(cut);
    } catch (e) {
      failures.push({ cut, error: e.message });
    }
  }
  checks.push({
    name: `[${gameId}] 全偏移断口两包续读（${tested} 个断口）整读/碎读一致`,
    ok: failures.length === 0,
    detail: failures.length ? `不一致断口: ${JSON.stringify(failures.slice(0, 10))}` : `覆盖 ${tested} 个字符断口，全部得到相同落子号/被提棋串/确认次序`,
    metrics: { offsets: tested, failures: failures.length },
  });

  // 2) 逐字符最大打碎。
  const charOk = charFeedCanon(text) === wholeCanon;
  checks.push({
    name: `[${gameId}] 逐字符碎包续读一致性`,
    ok: charOk,
    detail: charOk ? `${text.length} 个字符逐包喂入，规范化提交序列与整段完全相同` : '逐字符喂入结果不一致',
  });

  // 3) 三类记号内部断口点名枚举。
  const inv = tokenBreakInventory(text);
  const tokenFailures = [];
  for (const [cls, cuts] of Object.entries(inv)) {
    let okCount = 0;
    for (const cut of cuts) {
      if (cutAndCompare(text, cut, wholeCanon)) okCount++;
      else tokenFailures.push({ cls, cut });
    }
    checks.push({
      name: `[${gameId}] ${tokenClassName(cls)}内部断口枚举（${cuts.length} 个）`,
      ok: okCount === cuts.length,
      detail: `${okCount}/${cuts.length} 个${tokenClassName(cls)}断口续读一致`,
      metrics: { class: cls, breaks: cuts.length, passed: okCount },
    });
  }

  // 4) 半坐标守卫：分别切在首手坐标与第一个提子坐标的首字符后。
  // 盘面驱动守卫只用于三条线性谱；分支谱的祖先隔离由专门分支核查覆盖
  // （把分支记录线性倒进同盘会在旁支同点处冲突，反证祖先指针的必要）。
  const driveBoard = game.kind !== 'branch';
  const firstMoveCoord = whole.commits[0]?.coord;
  const guards = [];
  if (firstMoveCoord && firstMoveCoord !== '-') {
    guards.push(halfCoordinateGuard(text, firstMoveCoord, { driveBoard }));
  }
  const firstCap = whole.commits.find((h) => h.capLabels.length > 0);
  if (firstCap) {
    const capLabel = firstCap.capLabels[0][0];
    guards.push(halfCoordinateGuard(text, capLabel, { driveBoard: false }));
  }
  for (const g of guards) {
    checks.push({
      name: `[${gameId}] 半个坐标守卫（切在 ${g.label} 首字符后）盘面停在原地`,
      ok: g.pass,
      detail: JSON.stringify({
        label: g.label,
        前缀完整H行: g.completeHLinesInPrefix,
        半坐标时已提交手: g.committedWhileHalf,
        残片字符: g.pendingChars,
        半刻盘面计数: g.boardCountsAtHalf,
        续读最终一致: g.finalCanonicalMatch,
        终盘一致: g.boardFinalMatch,
      }),
      metrics: g,
    });
  }

  return { checks, ok: checks.every((c) => c.ok), inventory: inv };
}

function tokenClassName(cls) {
  return { moveNo: '手号', coord: '提子坐标', seal: '手闭合记号', close: '流闭合记号' }[cls] ?? cls;
}

function canonicalGroupsFromEngine(groups, size) {
  return groups
    .map((g) => [...g].sort((a, b) => a - b).map((i) => idxToLabel(i, size)))
    .sort((a, b) => labelToIdx(a[0], size) - labelToIdx(b[0], size));
}

export function verifyPhysicalLayouts(layouts) {
  const checks = [];
  let probeTotal = 0;
  let crossMoveTotal = 0;
  for (const rec of layouts) {
    const problems = [];
    const stones = rec.stones.map(([x, y, c]) => ({ x, y, c }));
    const board = Board.fromStones(rec.size, stones);

    // 逐格核对实体摆盘。
    if (board.counts().black !== rec.expect.black || board.counts().white !== rec.expect.white) {
      problems.push(`计数不符 board=${enc(board.counts())} record=${enc(rec.expect)}`);
    }
    for (const [x, y, c] of rec.stones) {
      if (board.atXY(x, y) !== c) problems.push(`格子 [${x},${y}] 颜色不符`);
    }
    if (board.toStoneList().length !== rec.stones.length) problems.push('石子列表长度不符');

    // 双引擎对该摆盘上“所有能提子的落子”逐一交叉核对。
    for (let idx = 0; idx < rec.size * rec.size; idx++) {
      if (board.grid[idx] !== 0) continue;
      const x = idx % rec.size;
      const y = Math.floor(idx / rec.size);
      for (const color of [BLACK, WHITE]) {
        const a = board.clone().play(x, y, color);
        const b = independentPlay(rec.size, board.grid, { idx, color });
        if (a.ok !== b.ok) {
          problems.push(`双引擎合法性分歧 @${idxToLabel(idx, rec.size)} ${color}: board=${a.ok}/${a.reason} ind=${b.ok}/${b.reason}`);
          continue;
        }
        if (a.ok) {
          crossMoveTotal++;
          const ga = canonicalGroupsFromEngine(a.capturedGroups, rec.size);
          const gb = canonicalGroupsFromEngine(b.removedGroups, rec.size);
          if (enc(ga) !== enc(gb)) {
            problems.push(`双引擎提串分歧 @${idxToLabel(idx, rec.size)} ${COLOR_FROM_CHAR[color] === 1 ? 'B' : 'W'}: ${enc(ga)} vs ${enc(gb)}`);
          }
        }
      }
    }

    // 显式探针与作者预期。
    for (const probe of rec.probes ?? []) {
      probeTotal++;
      const r = board.play(probe.at[0], probe.at[1], probe.color);
      if (!r.ok) {
        problems.push(`探针 @[${probe.at}] 非法: ${r.reason}`);
        continue;
      }
      const got = canonicalGroupsFromEngine(r.capturedGroups, rec.size);
      const want = probe.expect
        .map((g) => g.map((l) => labelToIdx(l, rec.size)).sort((a, b) => a - b).map((i) => idxToLabel(i, rec.size)))
        .sort((a, b) => labelToIdx(a[0], rec.size) - labelToIdx(b[0], rec.size));
      if (enc(got) !== enc(want)) problems.push(`探针提串不符 got=${enc(got)} want=${enc(want)}`);
      const ind = independentPlay(rec.size, Board.fromStones(rec.size, stones).grid, {
        idx: probe.at[1] * rec.size + probe.at[0],
        color: probe.color,
      });
      const indGot = canonicalGroupsFromEngine(ind.removedGroups, rec.size);
      if (enc(indGot) !== enc(want)) problems.push(`独立引擎探针不符 ${enc(indGot)}`);
    }

    checks.push({
      name: `${rec.id} ${rec.title}`,
      ok: problems.length === 0,
      detail: problems.length ? problems.join('；') : `${rec.size}路 ${rec.stones.length} 子，黑${rec.expect.black}/白${rec.expect.white} 逐格一致；双引擎全提子着法交叉核对通过${(rec.probes ?? []).length ? `；${(rec.probes ?? []).length} 个指定探针符合` : ''}`,
      metrics: { id: rec.id, stones: rec.stones.length, probes: (rec.probes ?? []).length },
    });
  }
  return { checks, ok: checks.every((c) => c.ok), metrics: { layouts: layouts.length, probes: probeTotal, crossCaptureMoves: crossMoveTotal } };
}

function normRefereeEntry(e) {
  return {
    seq: e.seq,
    branch: e.branch,
    parentSeq: e.parentSeq,
    no: e.no,
    color: e.color,
    coord: e.coord,
    placed: e.placed,
    removed: e.removed,
    groups: e.groups,
    before: e.before,
    after: e.after,
  };
}

export function verifyRefereeAndJumps(game, text, refereeGame) {
  const checks = [];
  const parsed = parseStream(text);
  const desk = new TreeDesk(parsed.meta);
  desk.addAll(parsed.commits);

  // 1) 谱树导出的逐手台账与裁判记载逐字段一致。
  const ledger = desk.refereeLedger().map(normRefereeEntry);
  const ref = refereeGame.entries.map(normRefereeEntry);
  const ledgerOk = enc(ledger) === enc(ref);
  checks.push({
    name: `[${game.id}] 谱树逐手台账与裁判记载完全一致（${ref.length} 手）`,
    ok: ledgerOk,
    detail: ledgerOk ? '落子号、入盘坐标、被提棋串（含次序）、落子前后黑白子数全部吻合' : `差异: ${firstDiff(ledger, ref)}`,
  });

  const bySeq = new Map(ref.map((e) => [e.seq, e]));

  // 2) 每条轨相邻手的“入盘/移去”与父子盘面差分逐手核对（等价于逐手裁判核查）。
  let adjacent = 0;
  for (const branch of desk.branchIds()) {
    const seqs = desk.lineSeqs(branch);
    for (let i = 1; i < seqs.length; i++) {
      const prevSeq = seqs[i - 1];
      const seq = seqs[i];
      const node = desk.get(seq);
      const parentNode = desk.get(node.parentSeq);
      if (node.parentSeq !== prevSeq) {
        checks.push({ name: `[${game.id}] 轨 ${branch} 相邻链`, ok: false, detail: `seq ${seq} 父=${node.parentSeq} 但轨上一前手=${prevSeq}` });
        continue;
      }
      const d = parentNode.board.diff(node.board);
      const entered = d.entered.map((p) => p.idx).sort((a, b) => a - b);
      const removed = d.removed.map((p) => p.idx).sort((a, b) => a - b);
      const wantPlaced = node.placed ? [node.placed.idx] : [];
      const wantRemoved = node.captured.map((c) => c.idx).sort((a, b) => a - b);
      adjacent++;
      if (enc(entered) !== enc(wantPlaced) || enc(removed) !== enc(wantRemoved)) {
        checks.push({
          name: `[${game.id}] 第 ${node.no} 手盘面差分`,
          ok: false,
          detail: `入盘 got=${enc(entered)} want=${enc(wantPlaced)}；移去 got=${enc(removed)} want=${enc(wantRemoved)}`,
        });
      }
      const re = bySeq.get(seq);
      if (re && (enc(c3(node.before)) !== enc(re.before) || enc(c3(node.after)) !== enc(re.after))) {
        checks.push({ name: `[${game.id}] seq=${seq} 计数`, ok: false, detail: '前后计数与裁判不符' });
      }
    }
  }
  checks.push({
    name: `[${game.id}] ${adjacent} 个相邻跳转的入盘/移去差分全部符合裁判逐手记载`,
    ok: !checks.some((c) => !c.ok && c.name.includes('盘面差分')),
    detail: '父盘面→子盘面的净变化恰好等于该手入盘 1 子（Pass 为 0）与被移去坐标集合',
    metrics: { adjacentSteps: adjacent },
  });

  // 3) 连续多手跳转：forwardSteps 聚合的逐手事件序列与裁判切片一致。
  const rnd = mulberry32(0x9e37 + game.id.length * 131);
  let jumpCases = 0;
  const jumpFailures = [];
  for (const branch of desk.branchIds()) {
    const seqs = desk.lineSeqs(branch);
    const pairs = [[0, seqs.length - 1]];
    for (let t = 0; t < 24; t++) {
      const i = Math.floor(rnd() * seqs.length);
      const j = Math.floor(rnd() * seqs.length);
      if (i < j) pairs.push([i, j]);
    }
    for (const [i, j] of pairs) {
      if (i === j) continue;
      jumpCases++;
      const steps = desk.forwardSteps(seqs[i], seqs[j]).map(normRefereeEntry);
      const want = seqs.slice(i + 1, j + 1).map((s) => normRefereeEntry(bySeq.get(s)));
      if (enc(steps) !== enc(want)) jumpFailures.push(`${branch}:${seqs[i]}->${seqs[j]}`);
    }
  }
  checks.push({
    name: `[${game.id}] 连续跳转 ${jumpCases} 段的逐手事件序列与裁判切片一致`,
    ok: jumpFailures.length === 0,
    detail: jumpFailures.length ? `失败跳转: ${jumpFailures.slice(0, 8).join(', ')}` : '任意跨多手前进跳转，途经每一手的入盘/移去/计数次序均可按祖先链精确复原',
    metrics: { jumps: jumpCases },
  });

  // 4) 随机来回切换落点核查（模拟页面 P95 场景的正确性侧）。
  const landings = [];
  const landingFailures = [];
  for (let t = 0; t < 160; t++) {
    const branch = desk.branchIds()[Math.floor(rnd() * desk.branchIds().length)];
    const seqs = desk.lineSeqs(branch);
    const seq = seqs[Math.floor(rnd() * seqs.length)];
    const v = desk.view(seq);
    const re = bySeq.get(seq);
    landings.push(seq);
    if (enc(c3(v.before)) !== enc(re.before) || enc(c3(v.after)) !== enc(re.after)) landingFailures.push(`counts@${seq}`);
    if (enc(numSorted(v.captured.map((c) => c.idx))) !== enc(numSorted(re.removed))) {
      landingFailures.push(`captures@${seq}`);
    }
  }
  checks.push({
    name: `[${game.id}] 160 次随机来回切换落点的前后棋子数/提子全部可直接查出`,
    ok: landingFailures.length === 0,
    detail: landingFailures.length ? landingFailures.join(';') : '每次切换都返回该手落子前/后黑白子数与移去坐标',
    metrics: { landings: 160 },
  });

  // 5) 分支祖先专项（仅 branch-twins）。
  if (game.id === 'branch-twins') {
    const forkEntry = ref.find((e) => e.branch === 'main' && e.no === game.forkNo);
    const forkSeq = forkEntry.seq;
    const forkGrid = desk.get(forkSeq).board.snapshot();
    const aFirst = desk.get(11);
    const bFirst = desk.get(15);
    const sameShape = enc(forkGrid) === enc(aFirst.board ? desk.get(aFirst.parentSeq).board.snapshot() : null)
      && enc(forkGrid) === enc(desk.get(bFirst.parentSeq).board.snapshot());
    const aCap = desk.view(11).capLabels;
    const bCap = desk.view(15).capLabels;
    const ancestorOk =
      sameShape &&
      enc(aCap) === enc([['A19']]) &&
      enc(bCap) === enc([['D1', 'E1', 'F1']]) &&
      desk.get(15).board.atIdx(labelToIdx('A19', 19)) === WHITE && // B 支未下 B19，A19 仍在盘
      desk.get(15).board.atIdx(labelToIdx('Q17', 19)) === 0; // A 支的 Q17 不属于 B 祖先

    // 忽略 parent 指针、把记录按到达顺序线性倒进同一块盘的错误做法。
    // 先只倒到 B 支首手（seq=15）：此时已混入 A 支全部着法，计数必与 B 祖先台账分歧。
    const naiveToB = new Board(game.size);
    for (const h of parsed.commits.filter((h) => h.seq <= 15)) {
      if (h.isPass) continue;
      const r = naiveToB.play(h.coordIdx % game.size, Math.floor(h.coordIdx / game.size), COLOR_FROM_CHAR[h.color]);
      if (!r.ok) throw new Error(`线性反例倒到 seq=${h.seq} 意外失败: ${r.reason}`);
    }
    const naiveAtB = c3(naiveToB.counts());
    const correctB = bySeq.get(15).after;
    const naiveDiverges = naiveAtB.black !== correctB.black || naiveAtB.white !== correctB.white;

    // 继续把两条旁支后续也线性倒完：同一坐标 Q17 在 A/B 两支各下一次，必然占用冲突。
    const naiveFull = new Board(game.size);
    let naiveError = null;
    for (const h of parsed.commits) {
      if (h.isPass) continue;
      const r = naiveFull.play(h.coordIdx % game.size, Math.floor(h.coordIdx / game.size), COLOR_FROM_CHAR[h.color]);
      if (!r.ok) { naiveError = `seq=${h.seq} ${r.reason}`; break; }
    }
    const crossBranchConflict = naiveError === 'seq=16 occupied';

    checks.push({
      name: '[branch-twins] 同形分叉：两条旁支下手所提棋串不同且状态依具体祖先',
      ok: ancestorOk && naiveDiverges && crossBranchConflict,
      detail: enc({
        分叉手: `seq=${forkSeq} no=${game.forkNo}`,
        共享棋形快照一致: sameShape,
        A支下手提串: aCap,
        B支下手提串: bCap,
        B支盘面仍保留A19: desk.get(15).board.atIdx(0) === WHITE,
        线性乱序倒到B首手得到: naiveAtB,
        裁判记载B首手后: correctB,
        忽略祖先在B首手即分歧: naiveDiverges,
        线性续倒在旁支同点冲突: naiveError,
        冲突符合预期: crossBranchConflict,
      }),
      metrics: { forkSeq, aCap, bCap, naiveAtB, correctB },
    });
  }

  return { checks, ok: checks.every((c) => c.ok) };
}

function firstDiff(a, b, path = '$') {
  if (typeof a !== typeof b) return `${path} 类型不同`;
  if (Array.isArray(a)) {
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
      if (enc(a[i]) !== enc(b[i])) return firstDiff(a[i], b[i], `${path}[${i}]`);
    }
  } else if (a && typeof a === 'object') {
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (enc(a[k]) !== enc(b[k])) return firstDiff(a[k], b[k], `${path}.${k}`);
    }
  } else if (a !== b) return `${path}: ${enc(a)} !== ${enc(b)}`;
  return '未定位';
}

export function verifyRuleBoundaries() {
  const checks = [];

  // 自杀禁止且回滚。
  {
    const size = 9;
    const board = new Board(size);
    const center = 4 * size + 4;
    for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
      board.grid[(4 + dy) * size + (4 + dx)] = WHITE;
    }
    const before = board.snapshot();
    const r = board.play(4, 4, BLACK);
    const rolledBack = enc(board.snapshot()) === enc(before);
    const ind = independentPlay(size, before, { idx: center, color: BLACK });
    checks.push({
      name: '规则边界 · 自杀手被拒且盘面原样回滚（双引擎一致）',
      ok: !r.ok && r.reason === 'suicide' && rolledBack && !ind.ok && ind.reason === 'suicide',
      detail: `主引擎 reason=${r.reason}；独立引擎 reason=${ind.reason}；回滚=${rolledBack}`,
    });
  }

  // 简单劫：黑单子 Q 只剩劫点 K 一气（其余三邻皆白），黑提掉白棋后
  // koPoint=K；白立即回提被禁且盘面不变；他处劫材交换后白可在 K 提回 Q。
  {
    const size = 9;
    const Q = 1 * size + 2; // C8 [x=2,y=1]：被回提的黑单子
    const K = 2 * size + 2; // C7 [x=2,y=2]：劫点/白回提点
    const board = Board.fromStones(size, [
      { idx: Q, c: BLACK },
      { idx: 1 * size + 1, c: WHITE }, // B8 [1,1]
      { idx: 1 * size + 3, c: WHITE }, // D8 [3,1]
      { idx: 0 * size + 2, c: WHITE }, // C9 [2,0]
    ]);
    board.koPoint = K;
    const blocked = board.play(2, 2, WHITE);
    const unchanged = board.atIdx(Q) === BLACK && board.atIdx(K) === 0;
    const threat1 = board.play(8, 8, WHITE); // 劫材（右下角）
    const answer = board.play(8, 7, BLACK); // 黑应劫
    const preRecaptureGrid = board.snapshot();
    const recapture = board.play(2, 2, WHITE);
    const capturedQ = recapture.ok && recapture.captured.some((c) => c.idx === Q && c.c === BLACK);
    const indFinal = independentPlay(size, preRecaptureGrid, { idx: K, color: WHITE });
    const indCapturesQ = indFinal.ok && indFinal.removed.some((c) => c.idx === Q && c.c === BLACK);
    checks.push({
      name: '规则边界 · 单劫立即回提被禁，劫材交换后可提回（双引擎一致）',
      ok:
        !blocked.ok && blocked.reason === 'ko' && unchanged &&
        threat1.ok && answer.ok && recapture.ok && capturedQ && indCapturesQ,
      detail: enc({
        立即回提: blocked.reason,
        禁手时盘面不变: unchanged,
        劫材白: threat1.ok,
        黑应: answer.ok,
        交换后回提: recapture.ok ? recapture.captured.map((c) => idxToLabel(c.idx, size)) : recapture.reason,
        独立引擎: indFinal.ok ? indFinal.removed.map((c) => idxToLabel(c.idx, size)) : indFinal.reason,
      }),
    });
  }

  // 越界/占用。
  {
    const b = new Board(19);
    b.play(3, 3, BLACK);
    const occupied = b.play(3, 3, WHITE);
    const oob = b.play(20, 0, BLACK);
    checks.push({
      name: '规则边界 · 占用点与越界落子拒绝',
      ok: !occupied.ok && occupied.reason === 'occupied' && !oob.ok && oob.reason === 'out-of-bounds',
      detail: `occupied=${occupied.reason}, oob=${oob.reason}`,
    });
  }

  // 撤销精确还原（用单提样例的前 5 手）。
  {
    const text = globalThis.__VERIFY_TEXT__?.['single-capture.gqr'];
    if (text) {
      const parsed = parseStream(text);
      const b = new Board(19);
      const records = [];
      for (const h of parsed.commits.slice(0, 5)) {
        const r = b.play(h.coordIdx % 19, Math.floor(h.coordIdx / 19), COLOR_FROM_CHAR[h.color]);
        if (!r.ok) throw new Error('撤销测试回放失败');
        records.push({ idx: r.idx, color: r.color, captured: r.captured });
      }
      const afterCapture = b.counts();
      const capRecord = records[4];
      b.undoMove(capRecord);
      const restored = b.atIdx(labelToIdx('B19', 19)) === WHITE && b.counts().white === 2;
      b.undoMove(records[3]);
      checks.push({
        name: '规则边界 · 提子手撤销后被提白子与计数精确还原',
        ok: restored && afterCapture.white === 1,
        detail: `提子后 W=${afterCapture.white}；撤销第5手后 B19=${b.atIdx(labelToIdx('B19', 19)) === WHITE} W=${b.counts().white}`,
      });
    }
  }

  return { checks, ok: checks.every((c) => c.ok) };
}

// 总入口。deps: { readText(rel): Promise<string>|string, readJson(rel): Promise<any>|any }
export async function runVerification(deps) {
  const groups = [];
  const textCache = {};
  for (const g of SAMPLE_GAMES) textCache[g.file] = await deps.readText(`records/${g.file}`);
  globalThis.__VERIFY_TEXT__ = textCache; // 供 verifyRuleBoundaries 的撤销测试取用

  const refereeJson = await deps.readJson('records/referee.json');
  const layouts = await deps.readJson('records/physical-layouts.json');

  const streamGroup = { id: 'streams', title: '一、原始谱流断口枚举与整段/碎包续读等价', checks: [] };
  for (const game of SAMPLE_GAMES) {
    const r = verifyStreamText(game, textCache[game.file]);
    streamGroup.checks.push(...r.checks);
  }
  groups.push(streamGroup);

  const layoutResult = verifyPhysicalLayouts(layouts);
  groups.push({ id: 'layouts', title: `二、${layouts.length} 处实体摆盘记录逐一核对`, checks: layoutResult.checks, metrics: layoutResult.metrics });

  const refereeGroup = { id: 'referee', title: '三、裁判逐手记载核查与连续跳转（含双旁支祖先）', checks: [] };
  for (const game of SAMPLE_GAMES) {
    const rg = refereeJson.games[game.id];
    const r = verifyRefereeAndJumps(game, textCache[game.file], rg);
    refereeGroup.checks.push(...r.checks);
  }
  groups.push(refereeGroup);

  const ruleResult = verifyRuleBoundaries();
  groups.push({ id: 'rules', title: '四、规则边界与双引擎交叉', checks: ruleResult.checks });

  // verify-quiz 内按同步方式取文本；这里统一走已 await 落盘的 textCache，
  // 避免浏览器 fetch（Promise）被当作分包喂进 StreamReader。
  const quizResult = verifyQuizFeature({
    readText: (rel) => {
      const file = rel.replace(/^records\//, '');
      if (textCache[file] !== undefined) return textCache[file];
      const v = deps.readText(rel);
      if (typeof v?.then === 'function') {
        throw new Error(`verify-quiz 需要同步文本，缓存未命中: ${rel}`);
      }
      return v;
    },
    games: SAMPLE_GAMES,
  });
  groups.push({ id: 'quiz', title: '五、局面征答：碎包答案键、残手不收卷、严格判分与旧卷冻结', checks: quizResult.checks });

  const allChecks = groups.flatMap((g) => g.checks);
  return {
    ok: allChecks.every((c) => c.ok),
    groups,
    totals: { checks: allChecks.length, passed: allChecks.filter((c) => c.ok).length },
  };
}
