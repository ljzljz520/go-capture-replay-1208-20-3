// GQR/1 原始谱流格式（Go Queue Record）。
//
// 文本行，UTF-8/ASCII，'\n' 分行（兼容 '\r\n'）。结构：
//   GQR1
//   META|id=<id>|size=<19>|kind=<single|multi|none|branch|stress>
//   H|<seq>|<branch>|<parentSeq>|<no>|<color>|<coord>|<capSpec>|<seal>
//   ...
//   END|<<GQR-END>>|<crc32>
//
// 字段约定：
//   seq       谱流内手记录的流水序号，从 1 开始，按记录到达顺序（碎包/整读一致）
//   branch    分支标识，主线为 main，旁支为 A/B ...
//   parentSeq 父手 seq；主线首手为 0；旁支首手指向分叉手
//   no        手号（对局内手数，分支内从分叉手续编）
//   color     B / W
//   coord     落子坐标标签（见 coord.mjs），Pass 用 '-'
//   capSpec   提子串：'-' 表示无提；否则若干棋串以 ';' 分隔，
//             同一棋串内坐标以 '+' 连接，坐标顺序即确认/移除次序
//   seal      本手闭合记号：hand 规范负载的 crc32 前 4 位十六进制
//   END 行    流闭合记号固定为 <<GQR-END>>，crc32 覆盖全部 H 行（以 '\n' 连接）

import { labelToIdx, fastLabelToIdx } from '../go/coord.mjs';

export const MAGIC = 'GQR1';
export const CLOSE_MARK = '<<GQR-END>>';
export const FIELD_SEP = '|';
export const GROUP_SEP = ';';
export const COORD_SEP = '+';
export const PASS = '-';

export class StreamFormatError extends Error {
  constructor(message, lineNo, line) {
    super(`GQR 格式错误（第 ${lineNo} 行）: ${message}${line ? ` :: ${line.slice(0, 80)}` : ''}`);
    this.name = 'StreamFormatError';
    this.lineNo = lineNo;
  }
}

// 标准 CRC32（IEEE 802.3），返回无符号 32 位整数。
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[i] = c >>> 0;
  }
  return table;
})();

export function crc32Bytes(bytes, crc = 0xffffffff) {
  let c = crc >>> 0;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// GQR 全部为 ASCII 文本；逐字符 CRC 省去 TextEncoder 分配（百万手热路径）。
export function crc32Ascii(text, crc = 0xffffffff) {
  let c = crc >>> 0;
  for (let i = 0; i < text.length; i++) {
    c = CRC_TABLE[(c ^ text.charCodeAt(i)) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

export function crc32Text(text) {
  return crc32Bytes(new TextEncoder().encode(text));
}

export function crc32Hex(text) {
  return crc32Ascii(text).toString(16).padStart(8, '0');
}

// 增量 CRC 计算器：逐行 updateHandLine。
export class Crc32Sink {
  constructor() {
    this.crc = 0xffffffff;
    this.count = 0;
  }
  updateText(text) {
    this.crc = crc32Ascii(text, this.crc);
  }
  // 与 crc32(lines.join('\n')) 等价。
  updateHandLine(line) {
    if (this.count > 0) this.crc = crc32Ascii('\n', this.crc);
    this.crc = crc32Ascii(line, this.crc);
    this.count++;
  }
  value() {
    return (this.crc ^ 0xffffffff) >>> 0;
  }
  hex() {
    return this.value().toString(16).padStart(8, '0');
  }
}

export function encodeCapSpec(groups) {
  if (!groups || groups.length === 0) return PASS;
  return groups
    .map((g) => (Array.isArray(g) ? g.join(COORD_SEP) : g))
    .join(GROUP_SEP);
}

// 解析 capSpec 为坐标标签二维数组（保留棋串与次序）。
export function parseCapSpec(spec) {
  if (spec === PASS || spec === '') return [];
  return spec.split(GROUP_SEP).map((group) => group.split(COORD_SEP));
}

// 构造一条 H 行（seal 自动计算，seal 只覆盖除 seal 外的规范字段）。
export function encodeHand(h) {
  const cap = encodeCapSpec(h.capLabels);
  const payload = [
    'H',
    h.seq,
    h.branch ?? 'main',
    h.parentSeq ?? 0,
    h.no,
    h.color,
    h.coord ?? PASS,
    cap,
  ].join(FIELD_SEP);
  const seal = crc32Hex(payload).slice(0, 4);
  return `${payload}${FIELD_SEP}${seal}`;
}

export function encodeMeta(meta) {
  return ['META', `id=${meta.id}`, `size=${meta.size}`, `kind=${meta.kind ?? 'unknown'}`].join(FIELD_SEP);
}

export function encodeStream({ meta, hands }) {
  const lines = [MAGIC, encodeMeta(meta)];
  const crc = new Crc32Sink();
  for (const h of hands) {
    const line = encodeHand(h);
    lines.push(line);
    crc.updateHandLine(line);
  }
  lines.push(['END', CLOSE_MARK, crc.hex()].join(FIELD_SEP));
  return lines.join('\n') + '\n';
}

// 解析一条完整 H 行；失败抛 StreamFormatError。返回结构化手记录。
export function parseHandLine(line, lineNo, size = 19) {
  const f = line.split(FIELD_SEP);
  if (f.length !== 9 || f[0] !== 'H') {
    throw new StreamFormatError('H 行字段数应为 9', lineNo, line);
  }
  const [, seqS, branch, parentS, noS, color, coord, capSpec, seal] = f;
  const seq = Number(seqS);
  const parentSeq = Number(parentS);
  const no = Number(noS);
  if (!Number.isInteger(seq) || seq < 1) throw new StreamFormatError('seq 必须为正整数', lineNo, line);
  if (!Number.isInteger(parentSeq) || parentSeq < 0) throw new StreamFormatError('parentSeq 必须为非负整数', lineNo, line);
  if (!Number.isInteger(no) || no < 1) throw new StreamFormatError('手号 no 必须为正整数', lineNo, line);
  if (color !== 'B' && color !== 'W') throw new StreamFormatError(`颜色非法: ${color}`, lineNo, line);

  let coordIdx = -1;
  let coordLabel = PASS;
  if (coord !== PASS) {
    try {
      coordIdx = labelToIdx(coord, size);
    } catch (e) {
      throw new StreamFormatError(e.message, lineNo, line);
    }
    coordLabel = coord;
  }

  let capLabels = [];
  let capIdxGroups = [];
  if (capSpec !== PASS) {
    capLabels = parseCapSpec(capSpec);
    capIdxGroups = capLabels.map((g) =>
      g.map((label) => {
        try {
          return labelToIdx(label, size);
        } catch (e) {
          throw new StreamFormatError(`提子坐标非法: ${label} (${e.message})`, lineNo, line);
        }
      }),
    );
  }

  const payload = line.slice(0, line.lastIndexOf(FIELD_SEP));
  const expectSeal = crc32Hex(payload).slice(0, 4);
  if (seal !== expectSeal) {
    throw new StreamFormatError(`手闭合记号校验失败: 期望 ${expectSeal} 实际 ${seal}`, lineNo, line);
  }

  // 确认次序事件：先入盘，再按谱面记录的棋串次序逐串移去，最后闭合确认。
  const events = [];
  events.push({ type: 'enter', coord: coord === PASS ? null : coordIdx, color });
  capIdxGroups.forEach((group, gi) => {
    events.push({ type: 'remove-group', groupIndex: gi, coords: group });
  });
  events.push({ type: 'seal', seal });

  return {
    seq,
    branch,
    parentSeq,
    no,
    color,
    coord: coordLabel,
    coordIdx,
    isPass: coord === PASS,
    capSpec,
    capLabels,
    capGroups: capIdxGroups,
    seal,
    events,
    raw: line,
    lineNo,
  };
}

// 热路径整数区间解析（避免为 seq/parent/no/seal 切出临时字符串）。
function intRange(line, a, b) {
  let v = 0;
  for (let i = a; i < b; i++) {
    const d = line.charCodeAt(i) - 48;
    if (d < 0 || d > 9) return Number.NaN;
    v = v * 10 + d;
  }
  return v;
}

// 百万手快路径解析：字段/闭合记号校验与 parseHandLine 同等严格，
// 但只产出线性谱台需要的扁平字段，不构造棋串数组与确认事件。
export function parseHandLineCompact(line, lineNo, size = 19) {
  // 找出 8 个分隔符位置，把 9 个字段圈成区间 [b[k]+1, b[k+1])。
  const pipes = [];
  for (let i = 0; i < line.length; i++) {
    if (line.charCodeAt(i) === 124) {
      pipes.push(i);
      if (pipes.length === 8) break;
    }
  }
  if (pipes.length !== 8 || line.charCodeAt(0) !== 72 /* 'H' */) {
    throw new StreamFormatError('H 行字段数应为 9', lineNo, line);
  }
  const f = (k) => [k === 0 ? 0 : pipes[k - 1] + 1, k === 8 ? line.length : pipes[k]];
  const [s1, e1] = f(1); // seq
  const [s2, e2] = f(2); // branch
  const [s3, e3] = f(3); // parentSeq
  const [s4, e4] = f(4); // no
  const [s5, e5] = f(5); // color
  const [s6, e6] = f(6); // coord
  const [s7, e7] = f(7); // capSpec
  const [s8, e8] = f(8); // seal

  const seq = intRange(line, s1, e1);
  const parentSeq = intRange(line, s3, e3);
  const no = intRange(line, s4, e4);
  if (!Number.isInteger(seq) || seq < 1) throw new StreamFormatError('seq 必须为正整数', lineNo, line);
  if (!Number.isInteger(parentSeq) || parentSeq < 0) throw new StreamFormatError('parentSeq 必须为非负整数', lineNo, line);
  if (!Number.isInteger(no) || no < 1) throw new StreamFormatError('手号 no 必须为正整数', lineNo, line);

  const colorCode = line.charCodeAt(s5);
  if (e5 - s5 !== 1 || (colorCode !== 66 /* B */ && colorCode !== 87 /* W */)) {
    throw new StreamFormatError(`颜色非法: ${line.slice(s5, e5)}`, lineNo, line);
  }
  const color = colorCode === 66 ? 'B' : 'W';

  const isPass = e6 - s6 === 1 && line.charCodeAt(s6) === 45 /* '-' */;
  let coordIdx = -1;
  if (!isPass) {
    try {
      coordIdx = fastLabelToIdx(line.slice(s6, e6), size);
    } catch (e) {
      throw new StreamFormatError(e.message, lineNo, line);
    }
  }

  // 提子总数 = 坐标记号个数（'+' 计数 + 每组首坐标）；capSpec='-' 为 0。
  let capCount = 0;
  if (!(e7 - s7 === 1 && line.charCodeAt(s7) === 45)) {
    capCount = 1;
    for (let i = s7; i < e7; i++) {
      const ch = line.charCodeAt(i);
      if (ch === 43 /* '+' */) capCount++;
      else if (ch === 59 /* ';' */) capCount++; // 新棋串的首坐标
    }
  }

  // 手闭合记号：覆盖前 8 字段负载（即最后一个 '|' 之前的整段）。
  const payloadEnd = pipes[7];
  const expectSeal = crc32Ascii(line.slice(0, payloadEnd)).toString(16).padStart(8, '0').slice(0, 4);
  const seal = line.slice(s8, e8);
  if (seal.length !== 4 || seal !== expectSeal) {
    throw new StreamFormatError(`手闭合记号校验失败: 期望 ${expectSeal} 实际 ${seal}`, lineNo, line);
  }

  return {
    seq,
    branch: line.slice(s2, e2),
    parentSeq,
    no,
    color,
    coord: isPass ? PASS : line.slice(s6, e6),
    coordIdx,
    isPass,
    capCount,
    seal,
    lineNo,
  };
}
