// 纯 SVG 棋盘渲染器（浏览器 ES 模块，无依赖）。
// 主接谱台用 BoardView 做交互式渲染；40 处实体摆盘卡片用 renderStaticBoard。
// 坐标约定与 src/go/coord.mjs 一致：idx = y*size + x，y=0 在棋盘上方。

import { idxToLabel } from '/src/go/coord.mjs';

export const SVG_NS = 'http://www.w3.org/2000/svg';
const VIEW = 720;
const MARGIN_MAIN = 60;
const MARGIN_COMPACT = 10;
const LETTERS = 'ABCDEFGHJKLMNOPQRST';
let uid = 0;

export function svgEl(tag, attrs = {}, children = []) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v !== null && v !== undefined) node.setAttribute(k, String(v));
  }
  for (const ch of Array.isArray(children) ? children : [children]) {
    if (ch == null) continue;
    node.appendChild(typeof ch === 'string' ? document.createTextNode(ch) : ch);
  }
  return node;
}

export function starPoints(size) {
  if (size === 19) return [3, 9, 15];
  if (size === 13) return [3, 6, 9];
  if (size === 9) return [2, 4, 6];
  const c = Math.floor(size / 2);
  const edge = Math.max(2, Math.floor(size / 4));
  return [...new Set([edge, c, size - 1 - edge])];
}

// 把盘面绘制进给定 <svg>（会清空原有内容）。
// opts: { size, grid(Uint8Array|number[]), lastIdx, lastColor, ghosts:[{idx,c}],
//         nextIdx, showCoords, showGhost, showLast, compact, onHover,
//         marks:[idx] 学员标注点, markState:Map(idx->'ok'|'bad'|'miss') 批阅标记 }
export function renderBoardInto(svg, opts) {
  const {
    size = 19,
    grid,
    lastIdx = -1,
    lastColor = 1,
    ghosts = [],
    nextIdx = -1,
    showCoords = true,
    showGhost = true,
    showLast = true,
    compact = false,
    onHover = null,
    marks = [],
    markState = null,
  } = opts;

  while (svg.firstChild) svg.removeChild(svg.firstChild);
  svg.setAttribute('viewBox', `0 0 ${VIEW} ${VIEW}`);
  svg.setAttribute('role', 'img');
  svg.dataset.size = String(size);

  const gid = `board-grad-${++uid}`;
  const margin = compact ? MARGIN_COMPACT : MARGIN_MAIN;
  const span = VIEW - margin * 2;
  const step = span / (size - 1);
  const px = (x) => margin + x * step;
  const py = (y) => margin + y * step;
  const stoneR = step * 0.45;

  // 渐变定义
  const defs = svgEl('defs');
  const gBlack = svgEl('radialGradient', { id: `${gid}-b`, cx: '35%', cy: '30%', r: '75%' });
  gBlack.appendChild(svgEl('stop', { offset: '0%', 'stop-color': '#5b6370' }));
  gBlack.appendChild(svgEl('stop', { offset: '55%', 'stop-color': '#23272f' }));
  gBlack.appendChild(svgEl('stop', { offset: '100%', 'stop-color': '#0a0c10' }));
  const gWhite = svgEl('radialGradient', { id: `${gid}-w`, cx: '35%', cy: '30%', r: '75%' });
  gWhite.appendChild(svgEl('stop', { offset: '0%', 'stop-color': '#ffffff' }));
  gWhite.appendChild(svgEl('stop', { offset: '70%', 'stop-color': '#f1ede2' }));
  gWhite.appendChild(svgEl('stop', { offset: '100%', 'stop-color': '#c9c2b1' }));
  defs.appendChild(gBlack);
  defs.appendChild(gWhite);
  svg.appendChild(defs);

  // 棋盘底色
  svg.appendChild(svgEl('rect', { x: 0, y: 0, width: VIEW, height: VIEW, rx: 12, fill: '#ecc889' }));

  // 网格线
  const gridG = svgEl('g');
  for (let i = 0; i < size; i++) {
    const p = margin + i * step;
    gridG.appendChild(svgEl('line', {
      x1: margin, y1: p, x2: margin + span, y2: p, class: 'board-grid-line',
      'stroke-width': i === 0 || i === size - 1 ? 1.8 : 1,
    }));
    gridG.appendChild(svgEl('line', {
      x1: p, y1: margin, x2: p, y2: margin + span, class: 'board-grid-line',
      'stroke-width': i === 0 || i === size - 1 ? 1.8 : 1,
    }));
  }
  svg.appendChild(gridG);

  // 星位
  const starG = svgEl('g');
  const starR = Math.max(2.6, step * 0.095);
  for (const sx of starPoints(size)) {
    for (const sy of starPoints(size)) {
      starG.appendChild(svgEl('circle', { cx: px(sx), cy: py(sy), r: starR, class: 'board-star' }));
    }
  }
  svg.appendChild(starG);

  // 坐标标记
  if (showCoords && !compact) {
    const coordG = svgEl('g');
    const font = Math.max(11, Math.min(16, step * 0.36));
    for (let x = 0; x < size; x++) {
      const label = LETTERS[x];
      coordG.appendChild(svgEl('text', { x: px(x), y: margin - 22, 'text-anchor': 'middle', 'dominant-baseline': 'central', class: 'board-coord', 'font-size': font }, label));
      coordG.appendChild(svgEl('text', { x: px(x), y: margin + span + 22, 'text-anchor': 'middle', 'dominant-baseline': 'central', class: 'board-coord', 'font-size': font }, label));
    }
    for (let y = 0; y < size; y++) {
      const row = size - y; // 行号自下而上
      coordG.appendChild(svgEl('text', { x: margin - 24, y: py(y), 'text-anchor': 'middle', 'dominant-baseline': 'central', class: 'board-coord', 'font-size': font }, String(row)));
      coordG.appendChild(svgEl('text', { x: margin + span + 24, y: py(y), 'text-anchor': 'middle', 'dominant-baseline': 'central', class: 'board-coord', 'font-size': font }, String(row)));
    }
    svg.appendChild(coordG);
  }

  // 提子虚环（先画，压在底色上、石子下的层级也可；这里画在石子之后以保证可见）
  const ghostG = svgEl('g');
  if (showGhost) {
    for (const g of ghosts) {
      const x = g.idx % size;
      const y = Math.floor(g.idx / size);
      ghostG.appendChild(svgEl('circle', {
        cx: px(x), cy: py(y), r: stoneR * 0.92,
        class: `ghost-ring ${g.c === 1 ? 'b' : 'w'}`,
      }));
    }
  }
  svg.appendChild(ghostG);

  // 落子前视图的“将落点”提示环
  if (nextIdx >= 0) {
    const x = nextIdx % size;
    const y = Math.floor(nextIdx / size);
    svg.appendChild(svgEl('circle', { cx: px(x), cy: py(y), r: stoneR * 0.95, class: 'next-ring' }));
  }

  // 棋子（渐变 id 每次渲染唯一，用内联 style 引用，避免被样式表里的固定 url 覆盖）
  const stoneG = svgEl('g');
  for (let idx = 0; idx < grid.length; idx++) {
    const v = grid[idx];
    if (v === 0) continue;
    const x = idx % size;
    const y = Math.floor(idx / size);
    const c = svgEl('circle', {
      cx: px(x), cy: py(y), r: stoneR,
      class: `stone ${v === 1 ? 'stone-black' : 'stone-white'}`,
      style: `fill:url(#${gid}-${v === 1 ? 'b' : 'w'})`,
    });
    stoneG.appendChild(c);
  }
  svg.appendChild(stoneG);

  // 最后一手标记
  const markerG = svgEl('g');
  if (showLast && lastIdx >= 0 && grid[lastIdx] !== 0) {
    const x = lastIdx % size;
    const y = Math.floor(lastIdx / size);
    const cx = px(x), cy = py(y);
    markerG.appendChild(svgEl('circle', { cx, cy, r: stoneR * 0.52, class: 'stone-last-ring' }));
    if (lastColor === 2) {
      markerG.appendChild(svgEl('circle', { cx, cy, r: stoneR * 0.16, class: 'stone-last-dot' }));
    }
  }
  svg.appendChild(markerG);

  // 征答标注层：学员标注的点用实心色块环；批阅后 ok/bad/miss 用绿/红/橙区分。
  const markG = svgEl('g');
  const markSet = new Set(marks);
  for (const idx of markSet) {
    const x = idx % size;
    const y = Math.floor(idx / size);
    const state = markState ? markState.get(idx) : null;
    const cls = state ? `quiz-mark quiz-mark-${state}` : 'quiz-mark quiz-mark-plain';
    markG.appendChild(svgEl('circle', { cx: px(x), cy: py(y), r: stoneR * 0.62, class: cls }));
    if (state === 'ok' || state === 'bad') {
      markG.appendChild(svgEl('text', {
        x: px(x), y: py(y), 'text-anchor': 'middle', 'dominant-baseline': 'central',
        class: `quiz-mark-x ${state}`, 'font-size': stoneR * 0.9,
      }, state === 'ok' ? '✓' : '✗'));
    } else if (state === 'miss') {
      markG.appendChild(svgEl('text', {
        x: px(x), y: py(y), 'text-anchor': 'middle', 'dominant-baseline': 'central',
        class: 'quiz-mark-x miss', 'font-size': stoneR * 0.8,
      }, '!'));
    }
  }
  svg.appendChild(markG);

  // 悬停命中层（透明圆仅用于光标；命中计算在 BoardView 上统一处理）
  if (onHover) {
    const hitG = svgEl('g');
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        hitG.appendChild(svgEl('circle', { cx: px(x), cy: py(y), r: step * 0.5, class: 'cell-hit' }));
      }
    }
    svg.appendChild(hitG);
  }
}

// 由鼠标事件坐标换算棋盘交点（与 renderBoardInto 的几何一致）。
export function boardPointerHit(svg, clientX, clientY, size, compact = false) {
  const margin = compact ? MARGIN_COMPACT : MARGIN_MAIN;
  const span = VIEW - margin * 2;
  const step = span / (size - 1);
  const rect = svg.getBoundingClientRect();
  const vx = ((clientX - rect.left) / rect.width) * VIEW;
  const vy = ((clientY - rect.top) / rect.height) * VIEW;
  const x = Math.round((vx - margin) / step);
  const y = Math.round((vy - margin) / step);
  if (x < 0 || x >= size || y < 0 || y >= size) return null;
  const idx = y * size + x;
  return { x, y, idx, label: idxToLabel(idx, size) };
}

export class BoardView {
  constructor(mount, { onHover = null, onCellClick = null } = {}) {
    this.mount = mount;
    this.onHover = onHover;
    this.onCellClick = onCellClick;
    this.lastOpts = null;
    this.svg = document.createElementNS(SVG_NS, 'svg');
    this.svg.setAttribute('xmlns', SVG_NS);
    mount.appendChild(this.svg);
    // 监听器只绑定一次；每次 update 替换 lastOpts，避免重复渲染造成监听堆积。
    this.svg.addEventListener('pointermove', (e) => {
      if (!this.onHover || !this.lastOpts) return;
      const hit = boardPointerHit(this.svg, e.clientX, e.clientY, this.lastOpts.size ?? 19, false);
      if (!hit) { this.onHover(null); return; }
      const grid = this.lastOpts.grid;
      this.onHover({ ...hit, value: grid ? grid[hit.idx] ?? 0 : 0 });
    });
    this.svg.addEventListener('pointerleave', () => { if (this.onHover) this.onHover(null); });
    this.svg.addEventListener('click', (e) => {
      if (!this.onCellClick || !this.lastOpts) return;
      const hit = boardPointerHit(this.svg, e.clientX, e.clientY, this.lastOpts.size ?? 19, false);
      if (hit) this.onCellClick(hit);
    });
  }

  update(opts) {
    this.lastOpts = opts;
    renderBoardInto(this.svg, { ...opts, onHover: null });
  }
}

// 静态迷你棋盘（摆盘卡片用）。
export function renderStaticBoard(container, rec) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('xmlns', SVG_NS);
  svg.classList.add('lc-svg');
  svg.style.width = '100%';
  svg.style.height = 'auto';
  container.appendChild(svg);
  const grid = new Uint8Array(rec.size * rec.size);
  for (const [x, y, c] of rec.stones) grid[y * rec.size + x] = c;
  renderBoardInto(svg, { size: rec.size, grid, compact: true, showCoords: false });
  return svg;
}
