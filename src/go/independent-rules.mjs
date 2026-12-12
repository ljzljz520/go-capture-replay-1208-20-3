// 独立的第二套规则实现：刻意用最直白的逐子 BFS，不与 Board 共享算法，
// 用于在所有样例手和 40 处实体摆盘上交叉核对提子结果。

import { EMPTY, BLACK, WHITE } from './coord.mjs';

export function independentPlay(size, stones, move) {
  // stones: Map(idx -> color) 或 Uint8Array；move: {idx, color}
  const grid = new Uint8Array(size * size);
  if (stones instanceof Uint8Array) grid.set(stones);
  else for (const [i, c] of stones) grid[i] = c;

  const n = size;
  const idx = move.idx;
  if (grid[idx] !== EMPTY) return { ok: false, reason: 'occupied' };

  const neighbors = (i) => {
    const x = i % n;
    const y = (i - x) / n;
    const out = [];
    if (x > 0) out.push(i - 1);
    if (x + 1 < n) out.push(i + 1);
    if (y > 0) out.push(i - n);
    if (y + 1 < n) out.push(i + n);
    return out;
  };

  const groupInfo = (start, color) => {
    const seen = new Set([start]);
    const stack = [start];
    const libs = new Set();
    const group = [];
    while (stack.length) {
      const cur = stack.pop();
      group.push(cur);
      for (const nb of neighbors(cur)) {
        const v = grid[nb];
        if (v === EMPTY) libs.add(nb);
        else if (v === color && !seen.has(nb)) {
          seen.add(nb);
          stack.push(nb);
        }
      }
    }
    return { group: group.sort((a, b) => a - b), liberties: [...libs].sort((a, b) => a - b) };
  };

  grid[idx] = move.color;
  const enemy = move.color === BLACK ? WHITE : BLACK;
  const removedGroups = [];
  const removed = [];
  const scanned = new Set();

  for (const nb of neighbors(idx)) {
    if (grid[nb] !== enemy || scanned.has(nb)) continue;
    const info = groupInfo(nb, enemy);
    for (const g of info.group) scanned.add(g);
    if (info.liberties.length === 0) {
      removedGroups.push(info.group);
      for (const g of info.group) {
        removed.push({ idx: g, c: grid[g] });
        grid[g] = EMPTY;
      }
    }
  }

  if (removed.length === 0) {
    const own = groupInfo(idx, move.color);
    if (own.liberties.length === 0) {
      grid[idx] = EMPTY;
      return { ok: false, reason: 'suicide', grid };
    }
  }

  return {
    ok: true,
    removed: removed.sort((a, b) => a.idx - b.idx),
    removedGroups: removedGroups.map((g) => [...g].sort((a, b) => a - b)),
    grid,
  };
}

// 在给定实体摆盘上，枚举所有空点的合法落子及提子结果（核对用）。
export function enumerateCaptures(size, grid) {
  const results = [];
  for (let idx = 0; idx < size * size; idx++) {
    if (grid[idx] !== EMPTY) continue;
    for (const color of [BLACK, WHITE]) {
      const r = independentPlay(size, grid, { idx, color });
      if (r.ok && r.removed.length > 0) {
        results.push({ idx, color, groups: r.removedGroups });
      }
    }
  }
  return results;
}
