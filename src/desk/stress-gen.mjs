// 百万手压力谱生成器：用真实规则引擎跑出一条确定性的超长合法对局。
// 随机合法落子 + 密集对弈中的提子/再开盘，使谱流同时覆盖解析、CRC、
// 规则提串与计数记账热路径。生成结果写入 data/stress/stress-1.5m.gqr。

import { Board } from '../go/board.mjs';
import { BLACK, WHITE, idxToLabel } from '../go/coord.mjs';
import {
  MAGIC,
  CLOSE_MARK,
  Crc32Sink,
  crc32Hex,
  encodeMeta,
  encodeCapSpec,
} from '../stream/format.mjs';

export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function generateStressStream({ moves = 1_500_000, size = 19, seed = 20261212 } = {}) {
  const board = new Board(size);
  const rnd = mulberry32(seed);
  const lines = [MAGIC, encodeMeta({ id: 'stress-1.5m', size, kind: 'stress' })];
  const crc = new Crc32Sink();
  const stats = { moves: 0, placed: 0, passes: 0, captures: 0, captureHands: 0, candidatePlays: 0 };

  const tryMove = (colorCode) => {
    for (let t = 0; t < 24; t++) {
      const idx = (rnd() * board.n) | 0;
      const x = idx % size;
      const y = (idx - x) / size;
      const r = board.play(x, y, colorCode);
      stats.candidatePlays++;
      if (r.ok) return r;
    }
    for (let idx = 0; idx < board.n; idx++) {
      if (board.grid[idx] !== 0) continue;
      const x = idx % size;
      const y = (idx - x) / size;
      const r = board.play(x, y, colorCode);
      stats.candidatePlays++;
      if (r.ok) return r;
    }
    return null;
  };

  for (let i = 0; i < moves; i++) {
    const colorCode = i % 2 === 0 ? BLACK : WHITE;
    const colorChar = colorCode === BLACK ? 'B' : 'W';
    const r = tryMove(colorCode);

    let coordLabel = '-';
    let capSpec = '-';
    if (!r) {
      stats.passes++;
    } else {
      stats.placed++;
      coordLabel = idxToLabel(r.idx, size);
      if (r.capturedGroups.length > 0) {
        capSpec = encodeCapSpec(r.capturedGroups.map((g) => g.map((idx) => idxToLabel(idx, size))));
        stats.captures += r.captured.length;
        stats.captureHands++;
      }
    }

    const seq = i + 1;
    const payload = ['H', seq, 'main', i, seq, colorChar, coordLabel, capSpec].join('|');
    const seal = crc32Hex(payload).slice(0, 4);
    const line = `${payload}|${seal}`;
    lines.push(line);
    crc.updateHandLine(line);
    stats.moves++;
  }

  lines.push(['END', CLOSE_MARK, crc.hex()].join('|'));
  return {
    text: lines.join('\n') + '\n',
    stats: { ...stats, finalCounts: board.counts(), crc: crc.hex() },
  };
}
