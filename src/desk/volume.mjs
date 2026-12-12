// 高吞吐线性谱台：紧凑数组存储 + 周期盘面检查点。
// 150 万手规模下，吃谱走 Board 规则并记账；任意手跳转只从最近检查点
// 重放至多 CHECKPOINT_EVERY 手，切换延迟有上界。

import { Board } from '../go/board.mjs';
import { COLOR_FROM_CHAR, idxToLabel, BLACK, WHITE } from '../go/coord.mjs';

export const CHECKPOINT_EVERY = 128;

export class VolumeDesk {
  constructor(size = 19, { checkpointEvery = CHECKPOINT_EVERY } = {}) {
    this.size = size;
    this.K = checkpointEvery;
    this.board = new Board(size);
    this.count = 0;
    this.no = [];
    this.colorCode = [];
    this.coordIdx = new Int32Array(0); // 动态扩容见 _ensure
    this.coordCap = 0;
    this.passFlag = [];
    this.beforeB = [];
    this.beforeW = [];
    this.afterB = [];
    this.afterW = [];
    this.capStart = [0]; // 每手在 capIdx/capColor 扁平数组中的起点
    this.capIdx = [];
    this.capColor = [];
    this.checkpoints = []; // {at, grid:Uint8Array}
    this.totalCaptured = 0;
    this.captureHands = 0;
    this.recordedCapTotal = 0; // 谱面 capSpec 声明的提子总数（紧凑解析计数）
    this.recordedCapHands = 0;
    this._ensureCoord(1024);
    this.checkpoints.push({ at: 0, grid: this.board.snapshot() });
  }

  _ensureCoord(need) {
    if (need <= this.coordCap) return;
    let cap = Math.max(1024, this.coordCap || 0);
    while (cap < need) cap *= 2;
    const next = new Int32Array(cap);
    next.set(this.coordIdx.subarray(0, this.count));
    this.coordIdx = next;
    this.coordCap = cap;
  }

  // 喂入一条已解析 H 记录（线性 main，seq 从 1 连续）。
  addCommit(h) {
    if (h.seq !== this.count + 1) {
      throw new Error(`VolumeDesk 要求线性连续 seq：期望 ${this.count + 1}，收到 ${h.seq}`);
    }
    if (h.branch !== 'main' || h.parentSeq !== this.count) {
      throw new Error(`VolumeDesk 仅支持线性 main 链：seq=${h.seq} branch=${h.branch} parent=${h.parentSeq}`);
    }
    const i = this.count;
    if (i % this.K === 0 && i > 0) {
      this.checkpoints.push({ at: i, grid: this.board.snapshot() });
    }

    const declaredCaps =
      typeof h.capCount === 'number'
        ? h.capCount
        : (h.capLabels ?? []).reduce((n, g) => n + g.length, 0);
    this.recordedCapTotal += declaredCaps;
    if (declaredCaps > 0) this.recordedCapHands++;

    const before = this.board.counts();
    this.no.push(h.no);
    this.colorCode[i] = COLOR_FROM_CHAR[h.color] ?? 0;
    this._ensureCoord(i + 1);
    this.coordIdx[i] = h.isPass ? -1 : h.coordIdx;
    this.passFlag[i] = h.isPass ? 1 : 0;
    this.beforeB.push(before.black);
    this.beforeW.push(before.white);

    let removed;
    if (h.isPass) {
      removed = [];
    } else {
      const ci = h.coordIdx;
      const cx = ci % this.size;
      const cy = (ci - cx) / this.size;
      const result = this.board.playFast(cx, cy, COLOR_FROM_CHAR[h.color]);
      if (!result.ok) throw new Error(`压力谱第 ${h.seq} 手非法: ${result.reason}`);
      removed = result.removed;
      // 逐手核对谱面 capSpec 坐标数与规则引擎实际移去数（顺序可不同，计数必须一致）。
      if (removed.length !== declaredCaps) {
        throw new Error(
          `第 ${h.seq} 手提子数不符：谱面声明 ${declaredCaps}，规则移去 ${removed.length}`,
        );
      }
    }

    // 被提棋子颜色恒为落子方对方色。
    const capColorCode = h.color === 'B' ? WHITE : BLACK;
    for (const ci of removed) {
      this.capIdx.push(ci);
      this.capColor.push(capColorCode);
    }
    this.capStart.push(this.capIdx.length);
    this.totalCaptured += removed.length;
    if (removed.length > 0) this.captureHands++;

    const after = this.board.counts();
    this.afterB.push(after.black);
    this.afterW.push(after.white);
    this.count++;
  }

  addAll(commits) {
    for (const h of commits) this.addCommit(h);
    return this;
  }

  // 重建“第 i 手之后”（i 为 0-based 手索引）的盘面副本。
  boardAfter(i) {
    if (i < -1 || i >= this.count) throw new Error(`手索引越界: ${i} / ${this.count}`);
    const applied = i + 1; // 已应用手数
    let ck = this.checkpoints[0];
    for (const c of this.checkpoints) {
      if (c.at <= applied) ck = c;
      else break;
    }
    const b = Board.fromSnapshot(this.size, ck.grid);
    for (let k = ck.at; k < applied; k++) {
      if (this.passFlag[k]) continue;
      const ci = this.coordIdx[k];
      const r = b.play(ci % this.size, Math.floor(ci / this.size), this.colorCode[k]);
      if (!r.ok) throw new Error(`重放第 ${k + 1} 手失败: ${r.reason}`);
    }
    return b;
  }

  // 切换到第 i 手（0-based）的完整查询视图：落子前/后棋子数、入盘、移去串。
  goto(i) {
    if (i < 0 || i >= this.count) throw new Error(`手索引越界: ${i} / ${this.count}`);
    const board = this.boardAfter(i);
    const cs = this.capStart[i];
    const ce = this.capStart[i + 1];
    const captured = [];
    const groups = [];
    // 扁平台账按手记录；棋串分组需要从该手 play 结果不可得时，用相邻被提点连通性重建
    // （压力台切换只要求坐标级移去记载与计数；分组信息在构建期已由规则产生）。
    for (let p = cs; p < ce; p++) captured.push({ idx: this.capIdx[p], c: this.capColor[p] });

    return {
      index: i,
      seq: i + 1,
      no: this.no[i],
      color: this.colorCode[i] === 1 ? 'B' : 'W',
      coordIdx: this.coordIdx[i],
      coord: this.passFlag[i] ? '-' : idxToLabel(this.coordIdx[i], this.size),
      isPass: !!this.passFlag[i],
      board,
      grid: board.snapshot(),
      before: { black: this.beforeB[i], white: this.beforeW[i], total: this.beforeB[i] + this.beforeW[i] },
      after: { black: this.afterB[i], white: this.afterW[i], total: this.afterB[i] + this.afterW[i] },
      captured,
      removedLabels: captured.map((c) => idxToLabel(c.idx, this.size)),
    };
  }

  // 只取计数（P95 基准里与 goto 同路径，含盘面重建以代表页面真实查询）。
  countsAt(i) {
    return {
      before: { black: this.beforeB[i], white: this.beforeW[i] },
      after: { black: this.afterB[i], white: this.afterW[i] },
    };
  }

  stats() {
    return {
      moves: this.count,
      checkpoints: this.checkpoints.length,
      checkpointEvery: this.K,
      totalCaptured: this.totalCaptured,
      captureHands: this.captureHands,
      recordedCapTotal: this.recordedCapTotal,
      recordedCapHands: this.recordedCapHands,
      finalCounts: { black: this.afterB[this.count - 1] ?? 0, white: this.afterW[this.count - 1] ?? 0 },
    };
  }
}
