// 样例谱与实体摆盘的作者规格。
// 坐标一律用标签字符串（见 src/go/coord.mjs 的映射）。
// 建造脚本会用规则引擎实际复盘这些着法，推导提子串并与规格互相校验后落盘。

// 三个线性样例 + 一个双旁支局。tracks 按编码顺序排列；
// side track 的首手 parent 指向 main 末手（分叉手），后续手父指向前一手。
export const SAMPLE_GAMES = [
  {
    id: 'single-capture',
    file: 'single-capture.gqr',
    kind: 'single',
    title: '样例一 · 角部单提（提 1 子）',
    size: 19,
    tracks: [
      {
        branch: 'main',
        hands: [
          ['B', 'A19'], // 1 封角部气
          ['W', 'B19'], // 2 被提的白子（角上单子）
          ['B', 'C19'], // 3 封第二气
          ['W', 'Q16'], // 4 远场闲手
          ['B', 'B18'], // 5 收最后一气 → 单提 B19
          ['W', 'D4'], // 6
          ['B', 'Q17'], // 7
          ['W', 'D5'], // 8
          ['B', 'R16'], // 9
          ['W', 'E4'], // 10
        ],
      },
    ],
    expectCaptures: { 5: [['B19']] },
  },
  {
    id: 'multi-capture',
    file: 'multi-capture.gqr',
    kind: 'multi',
    title: '样例二 · 一手双串多提（共提 4 子）',
    size: 19,
    tracks: [
      {
        branch: 'main',
        hands: [
          ['B', 'A18'], // 1 封 G1(A19) 的一气
          ['W', 'A19'], // 2 G1 单子入角
          ['B', 'E19'], // 3 封 G2 边串气
          ['W', 'C19'], // 4 G2
          ['B', 'C17'], // 5 封 G2
          ['W', 'D19'], // 6 G2
          ['B', 'D18'], // 7 封 G2
          ['W', 'C18'], // 8 G2 第三子（此时 G2 余 B19/B18 两气）
          ['B', 'B18'], // 9 封 G2 最后两气之一，两串同时只剩 B19
          ['W', 'Q16'], // 10 远场闲手
          ['B', 'B19'], // 11 共享最后一气 → 同时提 A19 与 C19+D19+C18
          ['W', 'Q17'], // 12
        ],
      },
    ],
    expectCaptures: {
      11: [
        ['A19'],
        ['C19', 'D19', 'C18'],
      ],
    },
  },
  {
    id: 'no-capture',
    file: 'no-capture.gqr',
    kind: 'none',
    title: '样例三 · 普通对局（全程不提子）',
    size: 19,
    tracks: [
      {
        branch: 'main',
        hands: [
          ['B', 'Q16'], // 1 右上星
          ['W', 'D4'], // 2 左下星
          ['B', 'D16'], // 3 左上星
          ['W', 'Q4'], // 4 右下星
          ['B', 'Q17'], // 5
          ['W', 'R17'], // 6 靠
          ['B', 'R16'], // 7
          ['W', 'S17'], // 8 长
          ['B', 'Q15'], // 9
          ['W', 'R15'], // 10
          ['B', 'P16'], // 11
          ['W', 'S16'], // 12
          ['B', 'P17'], // 13
          ['W', 'R18'], // 14
          ['B', 'Q18'], // 15
          ['W', 'T17'], // 16
        ],
      },
    ],
    expectCaptures: {},
  },
  {
    id: 'branch-twins',
    file: 'branch-twins.gqr',
    kind: 'branch',
    title: '样例四 · 同形双旁支，下手所提棋串不同',
    size: 19,
    tracks: [
      {
        branch: 'main',
        hands: [
          ['B', 'A18'], // 1 左上小串 Gs 封口
          ['W', 'A19'], // 2 Gs：角上单白，唯余 B19
          ['B', 'C1'], // 3 右下大串 Gb 封口
          ['W', 'D1'], // 4 Gb 底边三连之一
          ['B', 'G1'], // 5 Gb 封口
          ['W', 'F1'], // 6 Gb
          ['B', 'D2'], // 7 Gb 封口
          ['W', 'E1'], // 8 Gb 第三子，三连成型
          ['B', 'F2'], // 9 Gb 封口 → Gb 唯余 E2
          ['W', 'Q16'], // 10 分叉手后的闲手：两条旁支共享同一棋形 P
        ],
      },
      {
        branch: 'A',
        parentBranch: 'main',
        hands: [
          ['B', 'B19'], // 11 旁支 A 下手：提小串 [A19]（1 子）
          ['W', 'Q17'], // 12
          ['B', 'R16'], // 13
          ['W', 'P15'], // 14
        ],
        expectedFirstCapture: [['A19']],
      },
      {
        branch: 'B',
        parentBranch: 'main',
        hands: [
          ['B', 'E2'], // 11 旁支 B 下手：提大串 [D1,E1,F1]（3 子）
          ['W', 'Q17'], // 12
          ['B', 'R16'], // 13
          ['W', 'P15'], // 14
        ],
        expectedFirstCapture: [['D1', 'E1', 'F1']],
      },
    ],
    forkNo: 10,
  },
];

// 40 处实体摆盘记录。stones 为 [x, y, c]，x/y 为 0-based 左上原点。
// probes 中 expect 为被提棋串标签集合（顺序无关，核对时按 idx 规范化）。
function S(x, y, c) {
  return [x, y, c];
}
const B = 1;
const W = 2;

export const DESIGNED_LAYOUTS = [
  {
    id: 'L01',
    title: '角部单提前一瞬（同单提样例）',
    size: 19,
    stones: [S(0, 0, W), S(0, 1, B), S(2, 0, B), S(1, 1, B)],
    probes: [{ color: B, at: [1, 0], expect: [['A19']] }],
  },
  {
    id: 'L02',
    title: '顶边三连串最后一气',
    size: 19,
    stones: [
      S(1, 0, W), S(2, 0, W), S(3, 0, W),
      S(0, 0, B), S(4, 0, B), S(1, 1, B), S(2, 1, B),
    ],
    probes: [{ color: B, at: [3, 1], expect: [['B19', 'C19', 'D19']] }],
  },
  {
    id: 'L03',
    title: '一点双提：角单串与边三串共享最后一气',
    size: 19,
    stones: [
      S(0, 0, W), S(0, 1, B),
      S(2, 0, W), S(3, 0, W), S(2, 1, W),
      S(4, 0, B), S(2, 2, B), S(3, 1, B), S(1, 1, B),
      S(15, 3, W),
    ],
    probes: [{ color: B, at: [1, 0], expect: [['A19'], ['C19', 'D19', 'C18']] }],
  },
  {
    id: 'L04',
    title: '双旁支同形分叉摆盘（两个各剩一气的棋串）',
    size: 19,
    stones: [
      S(0, 0, W), S(0, 1, B),
      S(2, 18, B), S(6, 18, B), S(3, 17, B), S(5, 17, B),
      S(3, 18, W), S(4, 18, W), S(5, 18, W),
      S(15, 3, W),
    ],
    probes: [
      { color: B, at: [1, 0], expect: [['A19']] },
      { color: B, at: [4, 17], expect: [['D1', 'E1', 'F1']] },
    ],
  },
  {
    id: 'L05',
    title: '左下角竖二串收气',
    size: 19,
    stones: [
      S(0, 18, W), S(0, 17, W),
      S(1, 18, B), S(1, 17, B),
    ],
    probes: [{ color: B, at: [0, 16], expect: [['A1', 'A2']] }],
  },
  {
    id: 'L06',
    title: '中央 2×2 白块收最后一气',
    size: 19,
    stones: [
      S(3, 15, W), S(4, 15, W), S(3, 14, W), S(4, 14, W),
      S(2, 15, B), S(5, 15, B), S(2, 14, B), S(5, 14, B), S(3, 13, B),
      S(3, 16, B), S(4, 16, B),
    ],
    probes: [{ color: B, at: [4, 13], expect: [['D4', 'E4', 'D5', 'E5']] }],
  },
  {
    id: 'L07',
    title: '右边二连白串',
    size: 19,
    stones: [
      S(18, 9, W), S(18, 10, W),
      S(17, 9, B), S(17, 10, B), S(18, 8, B),
    ],
    probes: [{ color: B, at: [18, 11], expect: [['T10', 'T9']] }],
  },
  {
    id: 'L08',
    title: '9 路角部单提',
    size: 9,
    stones: [S(0, 0, W), S(0, 1, B), S(2, 0, B)],
    probes: [{ color: B, at: [1, 0], expect: [['A9']] }],
  },
  {
    id: 'L09',
    title: '13 路边三串',
    size: 13,
    stones: [
      S(5, 0, W), S(6, 0, W), S(7, 0, W),
      S(4, 0, B), S(8, 0, B), S(5, 1, B), S(6, 1, B),
    ],
    probes: [{ color: B, at: [7, 1], expect: [['F13', 'G13', 'H13']] }],
  },
  {
    id: 'L10',
    title: '中心单子三气收紧',
    size: 19,
    stones: [S(9, 9, W), S(8, 9, B), S(10, 9, B), S(9, 8, B)],
    probes: [{ color: B, at: [9, 10], expect: [['K10']] }],
  },
  {
    id: 'L11',
    title: '左上 L 形三串',
    size: 19,
    stones: [
      S(1, 0, W), S(2, 0, W), S(1, 1, W),
      S(0, 0, B), S(3, 0, B), S(2, 1, B), S(1, 2, B),
    ],
    probes: [{ color: B, at: [0, 1], expect: [['B19', 'C19', 'B18']] }],
  },
  {
    id: 'L12',
    title: '双独立单提同盘（两个角各一个待提子）',
    size: 19,
    stones: [
      S(0, 0, W), S(0, 1, B),
      S(18, 18, W), S(17, 18, B),
    ],
    probes: [
      { color: B, at: [1, 0], expect: [['A19']] },
      { color: B, at: [18, 17], expect: [['T1']] },
    ],
  },
  {
    id: 'L13',
    title: '13 路中央四串',
    size: 13,
    stones: [
      S(6, 6, W), S(7, 6, W), S(6, 7, W), S(7, 7, W),
      S(5, 6, B), S(8, 6, B), S(5, 7, B), S(8, 7, B), S(6, 5, B),
      S(6, 8, B), S(7, 8, B),
    ],
    probes: [{ color: B, at: [7, 5], expect: [['G7', 'H7', 'G6', 'H6']] }],
  },
  {
    id: 'L14',
    title: '底边四连串',
    size: 19,
    stones: [
      S(4, 18, W), S(5, 18, W), S(6, 18, W), S(7, 18, W),
      S(3, 18, B), S(8, 18, B), S(4, 17, B), S(5, 17, B), S(6, 17, B),
    ],
    probes: [{ color: B, at: [7, 17], expect: [['E1', 'F1', 'G1', 'H1']] }],
  },
  {
    id: 'L15',
    title: '9 路双提（共享气的两串）',
    size: 9,
    stones: [
      S(0, 0, W), S(0, 1, B),
      S(2, 0, W), S(3, 0, W), S(2, 1, W),
      S(4, 0, B), S(2, 2, B), S(3, 1, B), S(1, 1, B),
    ],
    probes: [{ color: B, at: [1, 0], expect: [['A9'], ['C9', 'D9', 'C8']] }],
  },
  {
    id: 'L16',
    title: '右边角上提二连',
    size: 19,
    stones: [
      S(18, 0, W), S(18, 1, W),
      S(17, 0, B), S(17, 1, B),
    ],
    probes: [{ color: B, at: [18, 2], expect: [['T19', 'T18']] }],
  },
];

// 确定性伪随机，保证 40 条记录可复现。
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

// 生成 L17..L40 的随机实体摆盘（只摆子、不构成谱着），尺寸混合 9/13/19。
export function buildRandomLayouts() {
  const out = [];
  const sizes = [19, 9, 13, 19, 13, 9];
  for (let k = 0; k < 24; k++) {
    const id = `L${String(17 + k).padStart(2, '0')}`;
    const size = sizes[k % sizes.length];
    const rnd = mulberry32(0x51a7 + k * 7919);
    const density = 0.12 + rnd() * 0.22;
    const stones = [];
    const occupied = new Set();
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        if (rnd() < density) {
          const c = rnd() < 0.5 ? B : W;
          stones.push(S(x, y, c));
          occupied.add(y * size + x);
        }
      }
    }
    // 偶尔补一个对角小串，让记录里出现棋串结构。
    if (k % 3 === 0 && size >= 9) {
      const cx = 2 + Math.floor(rnd() * (size - 4));
      const cy = 2 + Math.floor(rnd() * (size - 4));
      const c = k % 2 ? B : W;
      for (const [dx, dy] of [[0, 0], [1, 0], [0, 1]]) {
        const x = cx + dx;
        const y = cy + dy;
        const i = y * size + x;
        if (!occupied.has(i)) {
          stones.push(S(x, y, c));
          occupied.add(i);
        }
      }
    }
    const black = stones.filter((s) => s[2] === B).length;
    const white = stones.filter((s) => s[2] === W).length;
    out.push({
      id,
      title: `随机实体摆盘 ${k + 1}/24（${size} 路，${stones.length} 子）`,
      size,
      stones,
      expect: { black, white, total: black + white },
    });
  }
  return out;
}

export function buildPhysicalRecords() {
  const designed = DESIGNED_LAYOUTS.map((r) => {
    const black = r.stones.filter((s) => s[2] === B).length;
    const white = r.stones.filter((s) => s[2] === W).length;
    return { ...r, expect: { black, white, total: black + white } };
  });
  return [...designed, ...buildRandomLayouts()];
}
