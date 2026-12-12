// 棋盘与围棋规则：落子、提串、自杀禁止、简单劫。
// 所有变更只通过 play() 发生；非法落子不改动盘面。

import { EMPTY, BLACK, WHITE, OPPOSITE, labelToXY, xyToLabel } from './coord.mjs';

const NEIGHBOR_DELTAS = [
  [-1, 0],
  [1, 0],
  [0, -1],
  [0, 1],
];

export class Board {
  constructor(size = 19) {
    this.size = size;
    this.n = size * size;
    this.grid = new Uint8Array(this.n); // 0 空 / 1 黑 / 2 白
    this.koPoint = -1; // 上一手形成的单劫禁着点（idx），-1 表示无
    this.moveCount = 0;
    this.bCount = 0;
    this.wCount = 0;
    // 复用的泛洪划痕与时间戳，避免百万手热路径上反复分配。
    this._seen = new Uint32Array(this.n);
    this._libSeen = new Uint32Array(this.n);
    this._enemySeen = new Uint32Array(this.n);
    this._stamp = 0;
    this._libStamp = 0;
    this._enemyStamp = 0;
    // playFast 热路径复用划痕栈/缓冲，避免百万手分配。
    this._stack = [];
    this._groupBuf = [];
    this._removedBuf = [];
    this._neighBuf = new Int32Array(4);
  }

  static fromSnapshot(size, grid) {
    const b = new Board(size);
    if (grid.length !== b.n) throw new Error(`快照长度 ${grid.length} 与 ${size}x${size} 不符`);
    b.grid.set(grid);
    for (let i = 0; i < b.n; i++) {
      if (grid[i] === BLACK) b.bCount++;
      else if (grid[i] === WHITE) b.wCount++;
    }
    return b;
  }

  static fromStones(size, stones) {
    const b = new Board(size);
    for (const s of stones) {
      const idx = typeof s.idx === 'number' ? s.idx : s.y * size + s.x;
      if (b.grid[idx] !== EMPTY) throw new Error(`实体摆盘出现重复子: idx=${idx}`);
      b.grid[idx] = s.c;
      if (s.c === BLACK) b.bCount++;
      else if (s.c === WHITE) b.wCount++;
    }
    return b;
  }

  clone() {
    const b = new Board(this.size);
    b.grid.set(this.grid);
    b.koPoint = this.koPoint;
    b.moveCount = this.moveCount;
    b.bCount = this.bCount;
    b.wCount = this.wCount;
    return b;
  }

  snapshot() {
    return new Uint8Array(this.grid);
  }

  inBoundsIdx(idx) {
    return Number.isInteger(idx) && idx >= 0 && idx < this.n;
  }

  atIdx(idx) {
    return this.grid[idx];
  }

  atXY(x, y) {
    return this.grid[y * this.size + x];
  }

  idxOf(x, y) {
    return y * this.size + x;
  }

  neighbors(idx) {
    const size = this.size;
    const x = idx % size;
    const y = (idx - x) / size;
    const out = [];
    if (x > 0) out.push(idx - 1);
    if (x + 1 < size) out.push(idx + 1);
    if (y > 0) out.push(idx - size);
    if (y + 1 < size) out.push(idx + size);
    return out;
  }

  counts() {
    return { black: this.bCount, white: this.wCount, empty: this.n - this.bCount - this.wCount, total: this.bCount + this.wCount };
  }

  // 求从 start 出发、颜色为 color 的整块棋串及其气。
  // 返回 { group: number[]（idx 升序）, liberties: number[]（去重升序） }
  inspectGroup(start, color) {
    const size = this.size;
    const stamp = ++this._stamp;
    const libStamp = ++this._libStamp;
    const group = [];
    const liberties = [];
    const stack = [start];
    this._seen[start] = stamp;
    while (stack.length) {
      const idx = stack.pop();
      group.push(idx);
      const x = idx % size;
      const y = (idx - x) / size;
      for (const [dx, dy] of NEIGHBOR_DELTAS) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || nx >= size || ny < 0 || ny >= size) continue;
        const ni = ny * size + nx;
        const v = this.grid[ni];
        if (v === EMPTY) {
          if (this._libSeen[ni] !== libStamp) {
            this._libSeen[ni] = libStamp;
            liberties.push(ni);
          }
        } else if (v === color && this._seen[ni] !== stamp) {
          this._seen[ni] = stamp;
          stack.push(ni);
        }
      }
    }
    group.sort((a, b) => a - b);
    liberties.sort((a, b) => a - b);
    return { group, liberties };
  }

  // 仅判断能否落子，不改盘面。
  canPlay(x, y, color, { ko = true } = {}) {
    const idx = this.idxOf(x, y);
    if (this.grid[idx] !== EMPTY) return { ok: false, reason: 'occupied' };
    if (ko && idx === this.koPoint) return { ok: false, reason: 'ko' };
    const probe = this.clone();
    return probe.play(x, y, color, { ko: false, _probe: true });
  }

  // 落子。合法时返回 { ok:true, captured:[{idx,c}], capturedGroups:[[idx...]], koPoint }。
  // 非法时返回 { ok:false, reason } 且盘面保持不变。
  play(x, y, color, options = {}) {
    const { ko = true, _probe = false } = options;
    const size = this.size;
    if (x < 0 || x >= size || y < 0 || y >= size) return { ok: false, reason: 'out-of-bounds' };
    const idx = y * size + x;
    if (this.grid[idx] !== EMPTY) return { ok: false, reason: 'occupied' };
    if (ko && idx === this.koPoint) return { ok: false, reason: 'ko' };

    this.grid[idx] = color;
    if (color === BLACK) this.bCount++;
    else this.wCount++;

    const enemy = OPPOSITE[color];
    const capturedEntries = [];
    const capturedGroups = [];
    const enemyStamp = ++this._enemyStamp;

    // 固定邻居扫描顺序，保证多提时棋串次序稳定、可核对。
    const scanOrder = [];
    const x0 = idx % size;
    const y0 = (idx - x0) / size;
    for (const [dx, dy] of NEIGHBOR_DELTAS) {
      const nx = x0 + dx;
      const ny = y0 + dy;
      if (nx < 0 || nx >= size || ny < 0 || ny >= size) continue;
      scanOrder.push(ny * size + nx);
    }

    for (const ni of scanOrder) {
      if (this.grid[ni] !== enemy || this._enemySeen[ni] === enemyStamp) continue;
      const { group, liberties } = this.inspectGroup(ni, enemy);
      for (const g of group) this._enemySeen[g] = enemyStamp;
      if (liberties.length === 0) {
        const removed = [];
        for (const gi of group) {
          const c = this.grid[gi];
          this.grid[gi] = EMPTY;
          if (c === BLACK) this.bCount--;
          else this.wCount--;
          removed.push({ idx: gi, c });
          capturedEntries.push({ idx: gi, c });
        }
        capturedGroups.push(group);
      }
    }

    // 自杀判定：本手没有提子且自己棋串无气。
    if (capturedEntries.length === 0) {
      const own = this.inspectGroup(idx, color);
      if (own.liberties.length === 0) {
        this.grid[idx] = EMPTY; // 回滚
        if (color === BLACK) this.bCount--;
        else this.wCount--;
        return { ok: false, reason: 'suicide' };
      }
    }

    // 简单劫：仅当本手恰好提 1 子、落子方新串只有 1 子（即单子互提形状）时，
    // 被提点成为下一手的禁着点。
    let nextKo = -1;
    if (capturedEntries.length === 1) {
      const own = this.inspectGroup(idx, color);
      if (own.group.length === 1) {
        nextKo = capturedEntries[0].idx;
      }
    }
    this.koPoint = nextKo;
    if (!_probe) this.moveCount++;

    return {
      ok: true,
      idx,
      color,
      captured: capturedEntries,
      capturedGroups,
      koPoint: nextKo,
    };
  }

  // 热路径落子（VolumeDesk 百万手吃谱专用）：语义与 play 完全一致，
  // 但复用泛洪栈与缓冲，不分配棋串/气数组、不排序、不构造捕获对象。
  // 返回 { ok:true, idx, color, removed:number[], koPoint }；
  // removed 为被移去棋子 idx 列表（被提者恒为对方色），使用内部复用缓冲，
  // 调用方须在下次调用前消费完毕。非法时返回 { ok:false, reason } 且盘面不变。
  playFast(x, y, color) {
    const size = this.size;
    const n = this.n;
    if (x < 0 || x >= size || y < 0 || y >= size) return { ok: false, reason: 'out-of-bounds' };
    const idx = y * size + x;
    if (this.grid[idx] !== EMPTY) return { ok: false, reason: 'occupied' };
    if (idx === this.koPoint) return { ok: false, reason: 'ko' };

    this.grid[idx] = color;
    if (color === BLACK) this.bCount++;
    else this.wCount++;

    const enemy = OPPOSITE[color];
    const grid = this.grid;
    const seen = this._seen;
    const libSeen = this._libSeen;
    const enemySeen = this._enemySeen;
    const stack = this._stack;
    const groupBuf = this._groupBuf;
    const removed = this._removedBuf;
    removed.length = 0;

    const x0 = idx % size;
    const neigh = this._neighBuf;
    let nc = 0;
    if (x0 > 0) neigh[nc++] = idx - 1;
    if (x0 + 1 < size) neigh[nc++] = idx + 1;
    if (idx >= size) neigh[nc++] = idx - size;
    if (idx < n - size) neigh[nc++] = idx + size;

    const enemyStamp = ++this._enemyStamp;
    for (let ni = 0; ni < nc; ni++) {
      const start = neigh[ni];
      if (grid[start] !== enemy || enemySeen[start] === enemyStamp) continue;

      const gStamp = ++this._stamp;
      const lStamp = ++this._libStamp;
      groupBuf.length = 0;
      stack.length = 0;
      stack.push(start);
      seen[start] = gStamp;
      let liberties = 0;

      while (stack.length) {
        const p = stack.pop();
        groupBuf.push(p);
        enemySeen[p] = enemyStamp;
        const col = p % size;

        if (col > 0) {
          const q = p - 1;
          const v = grid[q];
          if (v === EMPTY) {
            if (libSeen[q] !== lStamp) { libSeen[q] = lStamp; liberties++; }
          } else if (v === enemy && seen[q] !== gStamp) {
            seen[q] = gStamp;
            stack.push(q);
          }
        }
        if (col + 1 < size) {
          const q = p + 1;
          const v = grid[q];
          if (v === EMPTY) {
            if (libSeen[q] !== lStamp) { libSeen[q] = lStamp; liberties++; }
          } else if (v === enemy && seen[q] !== gStamp) {
            seen[q] = gStamp;
            stack.push(q);
          }
        }
        if (p >= size) {
          const q = p - size;
          const v = grid[q];
          if (v === EMPTY) {
            if (libSeen[q] !== lStamp) { libSeen[q] = lStamp; liberties++; }
          } else if (v === enemy && seen[q] !== gStamp) {
            seen[q] = gStamp;
            stack.push(q);
          }
        }
        if (p < n - size) {
          const q = p + size;
          const v = grid[q];
          if (v === EMPTY) {
            if (libSeen[q] !== lStamp) { libSeen[q] = lStamp; liberties++; }
          } else if (v === enemy && seen[q] !== gStamp) {
            seen[q] = gStamp;
            stack.push(q);
          }
        }
      }

      if (liberties === 0) {
        for (let k = 0; k < groupBuf.length; k++) {
          const g = groupBuf[k];
          const c = grid[g];
          grid[g] = EMPTY;
          if (c === BLACK) this.bCount--;
          else this.wCount--;
          removed.push(g);
        }
      }
    }

    let nextKo = -1;
    if (removed.length === 0) {
      const own = this._floodOwnFast(idx, color);
      if (own.liberties === 0) {
        grid[idx] = EMPTY; // 自杀回滚
        if (color === BLACK) this.bCount--;
        else this.wCount--;
        return { ok: false, reason: 'suicide' };
      }
    } else if (removed.length === 1) {
      const own = this._floodOwnFast(idx, color);
      if (own.size === 1) nextKo = removed[0];
    }

    this.koPoint = nextKo;
    this.moveCount++;
    return { ok: true, idx, color, removed, koPoint: nextKo };
  }

  // playFast 专用：泛洪己方棋串，返回格子数与气数（复用栈/划痕）。
  _floodOwnFast(start, color) {
    const size = this.size;
    const n = this.n;
    const grid = this.grid;
    const seen = this._seen;
    const libSeen = this._libSeen;
    const stack = this._stack;
    const stamp = ++this._stamp;
    const lStamp = ++this._libStamp;
    stack.length = 0;
    stack.push(start);
    seen[start] = stamp;
    let sizeCount = 0;
    let liberties = 0;

    while (stack.length) {
      const p = stack.pop();
      sizeCount++;
      const col = p % size;

      if (col > 0) {
        const q = p - 1;
        const v = grid[q];
        if (v === EMPTY) {
          if (libSeen[q] !== lStamp) { libSeen[q] = lStamp; liberties++; }
        } else if (v === color && seen[q] !== stamp) {
          seen[q] = stamp;
          stack.push(q);
        }
      }
      if (col + 1 < size) {
        const q = p + 1;
        const v = grid[q];
        if (v === EMPTY) {
          if (libSeen[q] !== lStamp) { libSeen[q] = lStamp; liberties++; }
        } else if (v === color && seen[q] !== stamp) {
          seen[q] = stamp;
          stack.push(q);
        }
      }
      if (p >= size) {
        const q = p - size;
        const v = grid[q];
        if (v === EMPTY) {
          if (libSeen[q] !== lStamp) { libSeen[q] = lStamp; liberties++; }
        } else if (v === color && seen[q] !== stamp) {
          seen[q] = stamp;
          stack.push(q);
        }
      }
      if (p < n - size) {
        const q = p + size;
        const v = grid[q];
        if (v === EMPTY) {
          if (libSeen[q] !== lStamp) { libSeen[q] = lStamp; liberties++; }
        } else if (v === color && seen[q] !== stamp) {
          seen[q] = stamp;
          stack.push(q);
        }
      }
    }
    return { size: sizeCount, liberties };
  }

  // 按坐标标签落子的便捷封装。
  playLabel(label, color, options) {
    const { x, y } = labelToXY(label, this.size);
    return this.play(x, y, color, options);
  }

  // 精确撤销一手：移除本手落子，放回被提棋串及其颜色。
  // record 形如 { idx, color, captured:[{idx,c}] }。
  undoMove(record) {
    if (this.grid[record.idx] !== record.color) {
      throw new Error(`撤销失败：落子点 ${record.idx} 当前棋子与本手颜色不符`);
    }
    this.grid[record.idx] = EMPTY;
    if (record.color === BLACK) this.bCount--;
    else this.wCount--;
    for (const cap of record.captured) {
      if (this.grid[cap.idx] !== EMPTY) {
        throw new Error(`撤销失败：被提点位 ${cap.idx} 非空`);
      }
      this.grid[cap.idx] = cap.c;
      if (cap.c === BLACK) this.bCount++;
      else this.wCount++;
    }
    this.koPoint = -1;
    this.moveCount = Math.max(0, this.moveCount - 1);
  }

  // 两个盘面的逐点差异（用于连续跳转的入盘/移去核对）。
  diff(other) {
    const entered = []; // other 有、本盘无（跳转后新入盘）
    const removed = []; // 本盘有、other 无（跳转后移去）
    const changed = [];
    for (let i = 0; i < this.n; i++) {
      const a = this.grid[i];
      const b = other.grid[i];
      if (a === b) continue;
      changed.push({ idx: i, from: a, to: b });
      if (a === EMPTY && b !== EMPTY) entered.push({ idx: i, c: b });
      if (a !== EMPTY && b === EMPTY) removed.push({ idx: i, c: a });
    }
    entered.sort((p, q) => p.idx - q.idx);
    removed.sort((p, q) => p.idx - q.idx);
    return { entered, removed, changed };
  }

  toStoneList() {
    const stones = [];
    for (let i = 0; i < this.n; i++) {
      if (this.grid[i] !== EMPTY) stones.push({ idx: i, x: i % this.size, y: Math.floor(i / this.size), c: this.grid[i] });
    }
    return stones;
  }

  // 导出为可读网格（B/W/.），每行自上而下。
  toAscii() {
    const rows = [];
    for (let y = 0; y < this.size; y++) {
      let row = '';
      for (let x = 0; x < this.size; x++) {
        const v = this.grid[y * this.size + x];
        row += v === BLACK ? 'B' : v === WHITE ? 'W' : '.';
      }
      rows.push(row);
    }
    return rows.join('\n');
  }

  labelsOf(idxs) {
    return idxs.map((i) => xyToLabel(i % this.size, Math.floor(i / this.size), this.size));
  }
}
