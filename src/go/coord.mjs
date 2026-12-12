// 坐标体系：
// 内部索引 idx = y * size + x，x 从左到右 0..size-1，y 从上到下 0..size-1。
// 谱面标签使用人类记法：列字母 A..T 跳过 I（A B C D E F G H J K L M N O P Q R S T），
// 行号 1..size 自下而上（1 在底边，size 在顶边），例如 19 路右上角为 T19，左下角为 A1。

export const EMPTY = 0;
export const BLACK = 1;
export const WHITE = 2;

export const COLOR_NAME = { [BLACK]: 'B', [WHITE]: 'W' };
export const COLOR_FROM_CHAR = { B: BLACK, W: WHITE };
export const OPPOSITE = { [BLACK]: WHITE, [WHITE]: BLACK };

const LETTERS = 'ABCDEFGHJKLMNOPQRST'; // 去掉 I，共 19 个
const LABEL_RE_CACHE = new Map();

export function letterForX(x) {
  if (x < 0 || x >= LETTERS.length) throw new Error(`x 越界: ${x}`);
  return LETTERS[x];
}

export function xForLetter(letter) {
  const x = LETTERS.indexOf(letter.toUpperCase());
  if (x < 0) throw new Error(`非法列字母（I 被跳过）: ${letter}`);
  return x;
}

export function labelToXY(label, size = 19) {
  if (typeof label !== 'string') throw new Error(`坐标不是字符串: ${String(label)}`);
  const m = /^([A-HJ-T])(\d{1,2})$/.exec(label.trim().toUpperCase());
  if (!m) throw new Error(`坐标记号无法解析: ${label}`);
  const x = xForLetter(m[1]);
  const row = Number(m[2]);
  if (row < 1 || row > size) throw new Error(`行号 ${row} 超出 ${size} 路棋盘: ${label}`);
  if (x >= size) throw new Error(`列 ${m[1]} 超出 ${size} 路棋盘: ${label}`);
  return { x, y: size - row };
}

export function xyToLabel(x, y, size = 19) {
  if (x < 0 || x >= size || y < 0 || y >= size) {
    throw new Error(`坐标越界: x=${x} y=${y} size=${size}`);
  }
  return `${letterForX(x)}${size - y}`;
}

export function labelToIdx(label, size = 19) {
  const { x, y } = labelToXY(label, size);
  return y * size + x;
}

export function idxToLabel(idx, size = 19) {
  const x = idx % size;
  const y = Math.floor(idx / size);
  return xyToLabel(x, y, size);
}

// 严格判断一个字符串是否为完整坐标记号（不抛异常版本，供流式解析前的判别）。
export function isCompleteCoordinate(label, size = 19) {
  try {
    labelToXY(label, size);
    return true;
  } catch {
    return false;
  }
}

// 热路径快速解析：GQR 坐标为严格 ASCII 记号，直接字符查表，避免正则/大写转换。
const LETTER_X = new Int8Array(128).fill(-1);
for (let i = 0; i < LETTERS.length; i++) LETTER_X[LETTERS.charCodeAt(i)] = i;

export function fastLabelToIdx(label, size = 19) {
  const code0 = label.charCodeAt(0);
  const x = code0 < 128 ? LETTER_X[code0] : -1;
  if (x < 0 || x >= size) throw new Error(`非法列字母: ${label}`);
  const row = Number(label.slice(1));
  if (!Number.isInteger(row) || row < 1 || row > size) throw new Error(`非法行号: ${label}`);
  const y = size - row;
  return y * size + x;
}

// 坐标记号可能的前缀（用于断口枚举与“半个坐标”判定）。
export function coordinatePrefixes(label) {
  return Array.from({ length: label.length + 1 }, (_, k) => label.slice(0, k));
}

export function labelRegex(size = 19) {
  if (LABEL_RE_CACHE.has(size)) return LABEL_RE_CACHE.get(size);
  const maxRow = size;
  const re = new RegExp(`^([A-HJ-T])([1-9]${maxRow >= 10 ? `|[1-9][0-9]` : ''})$`);
  LABEL_RE_CACHE.set(size, re);
  return re;
}
