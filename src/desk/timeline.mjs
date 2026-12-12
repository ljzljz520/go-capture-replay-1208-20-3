// 分支棋谱树：把 GQR 提交序列按 parentSeq 组织成树。
// 每个节点只沿自己的具体祖先链派生盘面，因此“同一棋形”出现在两条旁支时，
// 节点盘面与可导出的提子记录严格依附于各自祖先，绝不按棋形哈希共用状态。

import { Board } from '../go/board.mjs';
import { BLACK, WHITE, COLOR_FROM_CHAR, idxToLabel } from '../go/coord.mjs';

export class TreeDesk {
  constructor(meta) {
    this.meta = meta ?? { id: null, size: 19, kind: 'unknown' };
    this.size = this.meta.size ?? 19;
    this.nodes = new Map(); // seq -> Node
    this.order = []; // seq 按谱流到达顺序
    this.lines = new Map(); // branchKey -> seq[]（含共享主线前缀）
  }

  // 应用一条已解析的 H 记录。返回节点；若谱面 cap 与规则推导不一致，
  // 记录到 node.capMismatch（不在此抛断，便于核查脚本汇总）。
  addCommit(h) {
    const parent = h.parentSeq === 0 ? null : this.nodes.get(h.parentSeq);
    if (h.parentSeq !== 0 && !parent) {
      throw new Error(`记录 seq=${h.seq} 的父手 parentSeq=${h.parentSeq} 不存在`);
    }

    const board = parent ? parent.board.clone() : new Board(this.size);
    const before = board.counts();

    let playResult;
    if (h.isPass || h.coordIdx < 0) {
      playResult = { ok: true, idx: -1, color: COLOR_FROM_CHAR[h.color], captured: [], capturedGroups: [], pass: true };
    } else {
      playResult = board.play(h.coordIdx % this.size, Math.floor(h.coordIdx / this.size), COLOR_FROM_CHAR[h.color]);
      if (!playResult.ok) {
        throw new Error(
          `seq=${h.seq} 手号=${h.no} ${h.color} ${h.coord} 在祖先链 ${h.parentSeq} 上非法: ${playResult.reason}`,
        );
      }
    }
    const after = board.counts();

    const actualGroups = playResult.capturedGroups.map((g) => [...g].sort((a, b) => a - b));
    const recordedGroups = h.capGroups.map((g) => [...g].sort((a, b) => a - b));
    const capMismatch =
      JSON.stringify(actualGroups) !== JSON.stringify(recordedGroups)
        ? { actual: actualGroups, recorded: recordedGroups }
        : null;

    const node = {
      seq: h.seq,
      branch: h.branch,
      parentSeq: h.parentSeq,
      no: h.no,
      color: h.color,
      colorCode: COLOR_FROM_CHAR[h.color],
      coord: h.coord,
      coordIdx: h.coordIdx,
      isPass: !!h.isPass,
      hand: h,
      board, // 该手落子并提子后的盘面
      before,
      after,
      placed: h.isPass ? null : { idx: h.coordIdx, c: COLOR_FROM_CHAR[h.color] },
      captured: playResult.captured, // [{idx,c}] 含被提子颜色，可精确撤销/导出
      capturedGroups: actualGroups,
      capLabels: actualGroups.map((g) => g.map((i) => idxToLabel(i, this.size))),
      capMismatch,
      seal: h.seal,
    };
    this.nodes.set(h.seq, node);
    this.order.push(h.seq);
    return node;
  }

  addAll(commits) {
    return commits.map((h) => this.addCommit(h));
  }

  get(seq) {
    const n = this.nodes.get(seq);
    if (!n) throw new Error(`未知手 seq=${seq}`);
    return n;
  }

  // 从根到该节点的完整祖先链（含自身）。
  pathTo(seq) {
    const path = [];
    let cur = this.nodes.get(seq);
    while (cur) {
      path.push(cur.seq);
      cur = cur.parentSeq === 0 ? null : this.nodes.get(cur.parentSeq);
    }
    return path.reverse();
  }

  // 构造某条分支轨的手序列：主线前缀 + 该 branch 的全部节点（按 seq）。
  // branch='main' 时只含 main 节点链。
  lineSeqs(branch) {
    if (this.lines.has(branch)) return this.lines.get(branch);
    const branchNodes = this.order.map((s) => this.nodes.get(s)).filter((n) => n.branch === branch);
    if (branch === 'main') {
      const seqs = branchNodes.map((n) => n.seq);
      this.lines.set(branch, seqs);
      return seqs;
    }
    if (branchNodes.length === 0) throw new Error(`未知分支: ${branch}`);
    // 旁支可能有多段（本任务每个旁支为一条链）；取第一个节点的祖先主线前缀。
    const first = branchNodes[0];
    const prefix = this.pathTo(first.seq).filter((s) => this.nodes.get(s).branch === 'main');
    // 旁支自身按 seq 排序（编码顺序即续读顺序）。
    const own = branchNodes.map((n) => n.seq);
    const seqs = [...prefix, ...own];
    this.lines.set(branch, seqs);
    return seqs;
  }

  branchIds() {
    return [...new Set(this.order.map((s) => this.nodes.get(s).branch))];
  }

  // 返回某手的页面视图数据（board 为副本，调用方可自由渲染）。
  view(seq) {
    const n = this.get(seq);
    return {
      seq: n.seq,
      branch: n.branch,
      parentSeq: n.parentSeq,
      no: n.no,
      color: n.color,
      coord: n.coord,
      isPass: n.isPass,
      board: n.board.clone(),
      before: { ...n.before },
      after: { ...n.after },
      placed: n.placed ? { ...n.placed } : null,
      captured: n.captured.map((c) => ({ ...c })),
      capturedGroups: n.capturedGroups.map((g) => [...g]),
      capLabels: n.capLabels.map((g) => [...g]),
      seal: n.seal,
      confirmOrder: n.hand.events.map((e) => structuredCloneSafe(e)),
      path: this.pathTo(seq),
    };
  }

  // 连续跳转核查：沿同一祖先链从 fromSeq 前进到 toSeq，
  // 逐手返回入盘/移去记载（与裁判台账同构）。
  forwardSteps(fromSeq, toSeq) {
    const path = this.pathTo(toSeq);
    const fromPos = path.indexOf(fromSeq);
    if (fromPos < 0) throw new Error(`fromSeq=${fromSeq} 不在 toSeq=${toSeq} 的祖先链上`);
    const steps = [];
    for (const s of path.slice(fromPos + 1)) {
      const n = this.get(s);
      steps.push(this.refereeEntry(n));
    }
    return steps;
  }

  refereeEntry(n) {
    return {
      seq: n.seq,
      branch: n.branch,
      parentSeq: n.parentSeq,
      no: n.no,
      color: n.color,
      coord: n.coord,
      placed: n.placed ? [n.placed.idx] : [],
      removed: n.captured.map((c) => c.idx),
      removedWithColor: n.captured.map((c) => ({ idx: c.idx, c: c.c })),
      groups: n.capturedGroups.map((g) => [...g]),
      before: { black: n.before.black, white: n.before.white, total: n.before.total },
      after: { black: n.after.black, white: n.after.white, total: n.after.total },
    };
  }

  refereeLedger() {
    return this.order.map((s) => this.refereeEntry(this.get(s)));
  }
}

function structuredCloneSafe(v) {
  return JSON.parse(JSON.stringify(v));
}
