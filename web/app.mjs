// 围棋接谱台前端控制器（浏览器原生 ES 模块，零构建、零依赖）。
// 复用 Node 侧同一套 src/ 规则、谱流读取、谱树与核查核心，保证页面与 CLI 同构。

import { StreamReader, parseStream, canonicalCommits } from '/src/stream/reader.mjs';
import { TreeDesk } from '/src/desk/timeline.mjs';
import { tokenBreakInventory, halfCoordinateGuard, runVerification } from '/src/verify/verify-core.mjs';
import { idxToLabel, xyToLabel } from '/src/go/coord.mjs';
import { BoardView, renderStaticBoard } from '/web/board-view.mjs';
import { QuizPanel } from '/web/quiz-app.mjs';

const DATA_BASE = '/data';
const enc = (v) => JSON.stringify(v);
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

const STONE_NAME = { 0: '空点', 1: '黑棋', 2: '白棋' };
const COLOR_WORD = { B: '黑方', W: '白方' };

const state = {
  games: new Map(), // id -> { ref, text, parsed, desk }
  gameOrder: [],
  gameId: null,
  branch: 'main',
  seqs: [],
  index: 0,
  boardMode: 'after',
  playing: false,
  playTimer: null,
  boardView: null,
  layouts: null,
  selectedLayoutId: null,
  checksReport: null,
  checksRunning: false,
  perfLoaded: false,
  quizPanel: null,
};

// ---------------- 标签页 ----------------
$('#tabs').addEventListener('click', (e) => {
  const btn = e.target.closest('.tab');
  if (!btn) return;
  $$('.tab').forEach((t) => t.classList.toggle('active', t === btn));
  const tab = btn.dataset.tab;
  $$('.panel').forEach((p) => p.classList.toggle('active', p.id === `panel-${tab}`));
  if (tab === 'perf') renderPerfIfNeeded();
});

// ---------------- 数据装载 ----------------
async function fetchText(rel) {
  const r = await fetch(`${DATA_BASE}/${rel}`);
  if (!r.ok) throw new Error(`加载失败 ${rel}: HTTP ${r.status}`);
  return r.text();
}
async function fetchJson(rel) {
  const r = await fetch(`${DATA_BASE}/${rel}`);
  if (!r.ok) throw new Error(`加载失败 ${rel}: HTTP ${r.status}`);
  return r.json();
}

async function boot() {
  state.boardView = new BoardView($('#boardMount'), {
    onHover: (h) => {
      const el = $('#coordReadout');
      if (!h) { el.textContent = '移动鼠标查看坐标'; return; }
      el.textContent = `${h.label} · ${STONE_NAME[h.value]}`;
    },
  });

  bindDeskControls();
  bindLabControls();
  bindChecksControls();

  const referee = await fetchJson('records/referee.json');
  state.gameOrder = Object.values(referee.games).map((g) => g.id);
  const gameSelect = $('#gameSelect');
  const labSelect = $('#labGameSelect');
  for (const g of Object.values(referee.games)) {
    const opt = document.createElement('option');
    opt.value = g.id;
    opt.textContent = g.title;
    gameSelect.appendChild(opt);
    const opt2 = opt.cloneNode(true);
    labSelect.appendChild(opt2);
  }

  $('#loadState').textContent = '正在载入样例谱…';
  for (const ref of Object.values(referee.games)) {
    const text = await fetchText(`records/${ref.file}`);
    const parsed = parseStream(text);
    const desk = new TreeDesk(parsed.meta);
    desk.addAll(parsed.commits);
    state.games.set(ref.id, { ref, text, parsed, desk });
  }
  $('#loadState').textContent = `已载入 ${state.games.size} 条样例谱（含双旁支分支树）`;

  gameSelect.addEventListener('change', () => loadGame(gameSelect.value));
  $('#labLoad').addEventListener('click', () => {
    const g = state.games.get($('#labGameSelect').value);
    if (g) { $('#labText').value = g.text; labOut(`已载入 ${g.ref.title}（${g.text.length} 字符）`, 'info'); }
  });

  await loadLayouts();
  loadStoredVerification();
  renderPerfIfNeeded();

  state.quizPanel = new QuizPanel({ games: state.games, fetchText });
  await state.quizPanel.init();

  await loadGame(state.gameOrder[0]);
  $('#labText').value = state.games.get(state.gameOrder[0]).text;
}

async function loadLayouts() {
  try {
    state.layouts = await fetchJson('records/physical-layouts.json');
    $('#layoutCount').textContent = `共 ${state.layouts.length} 处 · 24 处作者设计 + 16 处种子随机`;
    const grid = $('#layoutGrid');
    for (const rec of state.layouts) {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'layout-card';
      card.dataset.id = rec.id;
      const mount = document.createElement('div');
      card.appendChild(mount);
      renderStaticBoard(mount, rec);
      const idRow = document.createElement('div');
      idRow.className = 'lc-id';
      idRow.innerHTML = `${rec.id} <span class="lc-badge" data-badge>待核对</span>`;
      card.appendChild(idRow);
      const title = document.createElement('div');
      title.className = 'lc-title';
      title.textContent = rec.title;
      card.appendChild(title);
      const meta = document.createElement('div');
      meta.className = 'lc-meta';
      meta.innerHTML = `<span>${rec.size} 路</span><span>黑${rec.expect.black} / 白${rec.expect.white}</span>`;
      card.appendChild(meta);
      card.addEventListener('click', () => selectLayout(rec.id));
      grid.appendChild(card);
    }
    if (state.checksReport) markLayoutBadges(state.checksReport);
  } catch (e) {
    $('#layoutGrid').innerHTML = `<p class="muted">摆盘记录加载失败：${e.message}</p>`;
  }
}

function selectLayout(id) {
  state.selectedLayoutId = id;
  $$('.layout-card').forEach((c) => c.classList.toggle('selected', c.dataset.id === id));
  const rec = state.layouts.find((r) => r.id === id);
  if (!rec) return;
  const detail = $('#layoutDetail');
  const stoneRows = rec.stones
    .map(([x, y, c]) => `<tr><td>${xyToLabel(x, y, rec.size)}</td><td>${x},${y}</td><td>${c === 1 ? '黑' : '白'}</td></tr>`)
    .join('');
  const probeRows = (rec.probes ?? []).map((p) => {
    const atLabel = xyToLabel(p.at[0], p.at[1], rec.size);
    const expect = (p.expect ?? []).map((g) => g.join('+')).join('；') || '无提';
    return `<tr><td>${p.color === 1 ? '黑' : '白'}</td><td>${atLabel}</td><td>${expect}</td></tr>`;
  }).join('');
  const check = state.checksReport?.groups?.[1]?.checks?.find((c) => c.name.startsWith(`${rec.id} `));
  detail.innerHTML = `
    <strong>${rec.id} · ${rec.title}</strong>（${rec.size} 路，${rec.stones.length} 子：黑 ${rec.expect.black} / 白 ${rec.expect.white}）
    <div class="layout-detail-grid">
      <div><table><thead><tr><th>坐标</th><th>x,y</th><th>颜色</th></tr></thead><tbody>${stoneRows}</tbody></table></div>
      <div><table><thead><tr><th>探针色</th><th>落点</th><th>预期被提串</th></tr></thead><tbody>${probeRows || '<tr><td colspan=3>无显式探针（仍经双引擎全着法交叉核对）</td></tr>'}</tbody></table></div>
    </div>
    <p class="muted" style="margin-bottom:0">${check ? (check.ok ? '✓ 本记录已通过页面/Node 核查：' : '✗ 核查失败：') + check.detail : '运行“运行全部自检”后此处显示逐条核对结论。'}</p>`;
}

function markLayoutBadges(report) {
  const layoutGroup = report.groups?.find((g) => g.id === 'layouts');
  if (!layoutGroup) return;
  for (const c of $$('.layout-card')) {
    const check = layoutGroup.checks.find((x) => x.name.startsWith(`${c.dataset.id} `));
    const badge = $('[data-badge]', c);
    if (check) {
      badge.textContent = check.ok ? '✓ 已核对' : '✗ 失败';
      badge.className = `lc-badge ${check.ok ? 'pass' : 'fail'}`;
    }
  }
}

// ---------------- 对局切换与分支轨 ----------------
function currentGame() {
  return state.games.get(state.gameId);
}

async function loadGame(id) {
  stopPlay();
  state.gameId = id;
  $('#gameSelect').value = id;
  const g = currentGame();
  $('#boardTitle').textContent = g.ref.title;
  $('#labGameSelect').value = id;
  $('#labText').value = g.text;

  const branchWrap = $('#branchTabs');
  branchWrap.innerHTML = '';
  const ids = g.desk.branchIds();
  if (ids.length <= 1) {
    branchWrap.hidden = true;
  } else {
    branchWrap.hidden = false;
    for (const b of ids) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'branch-tab';
      btn.dataset.branch = b;
      const sub = b === 'main' ? '共享主线 1–10' : `旁支 ${b}（祖先指向分叉手）`;
      btn.innerHTML = `${b === 'main' ? '主线' : `旁支 ${b}`}<span class="bt-sub">${sub}</span>`;
      btn.addEventListener('click', () => setBranch(b, 0));
      branchWrap.appendChild(btn);
    }
  }

  const branchCard = $('#branchCard');
  if (g.ref.kind === 'branch') {
    branchCard.hidden = false;
    renderBranchCompare(g);
  } else {
    branchCard.hidden = true;
  }

  setBranch('main', 0);
}

function renderBranchCompare(g) {
  const forkSeq = g.ref.forkNo; // 分叉手的谱内手号（本夹具即主线 seq=10）
  const fork = g.desk.nodes.get(forkSeq) ?? [...g.desk.nodes.values()].find((n) => n.no === forkSeq && n.branch === 'main');
  $('#branchNote').textContent =
    `主线前 ${fork.no} 手在 seq=${fork.seq}（${fork.coord}）形成完全相同的棋形（黑 ${fork.after.black} / 白 ${fork.after.white}）。` +
    `两条旁支的首手 parentSeq 都指向 seq=${fork.seq}，各自克隆祖先盘面；分包续读到同一棋形时，` +
    `合法盘面与可导出提子记录只服从具体祖先，不存在按棋形哈希的共享缓存。`;
  const wrap = $('#branchCompare');
  wrap.innerHTML = '';
  for (const b of g.desk.branchIds().filter((x) => x !== 'main')) {
    const firstSeq = g.desk.lineSeqs(b).find((s) => g.desk.get(s).branch === b);
    const n = g.desk.get(firstSeq);
    const col = document.createElement('button');
    col.type = 'button';
    col.className = 'bc-col';
    col.dataset.branch = b;
    col.innerHTML = `
      <div class="bc-title">旁支 ${b} · 第 ${n.no} 手 ${n.color} ${n.coord}</div>
      <div class="bc-shape">同一分叉棋形跳出</div>
      <div class="bc-caps">下手所提：${n.capLabels.map((grp) => grp.join('+')).join('；') || '无提'}</div>
      <div class="bc-counts">落子后 黑${n.after.black} / 白${n.after.white}（合计 ${n.after.total}）</div>`;
    col.addEventListener('click', () => {
      const seqs = g.desk.lineSeqs(b);
      setBranch(b, seqs.indexOf(firstSeq));
    });
    wrap.appendChild(col);
  }
}

function setBranch(branch, index = 0) {
  const g = currentGame();
  if (!g) return;
  state.branch = branch;
  state.seqs = g.desk.lineSeqs(branch);
  state.index = Math.max(0, Math.min(index, state.seqs.length - 1));
  $$('.branch-tab').forEach((t) => t.classList.toggle('active', t.dataset.branch === branch));
  $$('.bc-col').forEach((c) => c.classList.toggle('active', c.dataset.branch === branch));
  renderMoveList();
  renderCurrent();
}

function setIndex(i) {
  if (state.seqs.length === 0) return;
  state.index = Math.max(0, Math.min(i, state.seqs.length - 1));
  renderMoveListActive();
  renderCurrent();
}

function currentNode() {
  const g = currentGame();
  return g.desk.get(state.seqs[state.index]);
}

// ---------------- 手序列表 ----------------
function renderMoveList() {
  const g = currentGame();
  const list = $('#moveList');
  list.innerHTML = '';
  const frag = document.createDocumentFragment();
  state.seqs.forEach((seq, i) => {
    const n = g.desk.get(seq);
    const li = document.createElement('li');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'move-item';
    btn.dataset.i = String(i);
    const capText = n.capLabels.map((grp) => grp.join('+')).join(';');
    btn.title = `seq=${n.seq} / 手号 ${n.no} / parent=${n.parentSeq} / ${n.color} ${n.coord}` +
      (capText ? ` / 提 ${capText}` : ' / 无提') + ` / seal ${n.seal}`;
    btn.innerHTML = `
      <span class="mi-idx">${n.seq}</span>
      <span class="mi-color ${n.color}"></span>
      <span class="mi-no">${n.no}</span>
      <span class="mi-coord">${n.isPass ? '<span class="mi-pass">Pass</span>' : n.coord}</span>
      ${capText ? `<span class="mi-cap">${capText}</span>` : '<span></span>'}`;
    btn.addEventListener('click', () => { stopPlay(); setIndex(i); });
    li.appendChild(btn);
    frag.appendChild(li);
  });
  list.appendChild(frag);
  renderMoveListActive();
}

function renderMoveListActive() {
  const list = $('#moveList');
  $$('.move-item', list).forEach((el, i) => {
    const active = i === state.index;
    el.classList.toggle('active', active);
    if (active) {
      const lr = list.getBoundingClientRect();
      const ir = el.getBoundingClientRect();
      if (ir.top < lr.top) list.scrollTop -= lr.top - ir.top;
      else if (ir.bottom > lr.bottom) list.scrollTop += ir.bottom - lr.bottom;
    }
  });
}

// ---------------- 核心渲染：计数 / 手信息 / 棋盘 ----------------
function renderCurrent() {
  const g = currentGame();
  const n = currentNode();
  const i = state.index;
  const total = state.seqs.length;

  $('#seek').max = String(total - 1);
  $('#seek').value = String(i);
  $('#stepLabel').textContent = `第 ${i + 1}/${total} 轨内手 · 谱内手号 ${n.no}`;
  $('#btnFirst').disabled = i === 0;
  $('#btnPrev').disabled = i === 0;
  $('#btnNext').disabled = i === total - 1;
  $('#btnLast').disabled = i === total - 1;
  $('#handPill').textContent = `${g.ref.id} · ${state.branch} · 第 ${n.no} 手`;

  renderCount(n);
  renderHandInfo(n);
  renderBoard(n);
}

function fmtDelta(d) {
  if (d > 0) return { text: `+${d}`, cls: 'pos' };
  if (d < 0) return { text: String(d), cls: 'neg' };
  return { text: '0', cls: 'zero' };
}

function renderCount(n) {
  const b = n.before;
  const a = n.after;
  $('#cbB').textContent = b.black;
  $('#cbW').textContent = b.white;
  $('#cbT').textContent = b.total;
  $('#cbE').textContent = b.empty;
  $('#caB').textContent = a.black;
  $('#caW').textContent = a.white;
  $('#caT').textContent = a.total;
  $('#caE').textContent = a.empty;

  const dB = a.black - b.black;
  const dW = a.white - b.white;
  const dT = a.total - b.total;
  const dE = a.empty - b.empty;
  const setDelta = (id, d) => {
    const el = $(id);
    const f = fmtDelta(d);
    el.textContent = f.text;
    el.className = f.cls;
  };
  setDelta('#cdB', dB);
  setDelta('#cdW', dW);
  setDelta('#cdT', dT);
  setDelta('#cdE', dE);

  const capCount = n.captured.length;
  if (n.isPass) {
    $('#countHint').textContent = `本手为 ${COLOR_WORD[n.color]} 停一手（Pass）：不入盘、不提子，落子前后棋子数完全相同（黑 ${b.black} / 白 ${b.white}）。`;
  } else {
    const capText = n.capLabels.map((grp) => grp.join('+')).join('；');
    $('#countHint').textContent =
      `本手 ${COLOR_WORD[n.color]} 在 ${n.coord} 入盘 1 子（${n.color === 'B' ? '黑棋' : '白棋'} +1）` +
      (capCount ? `，并移去对方 ${capCount} 子（${capText}）` : '，未提子') +
      `；合计棋子数 ${b.total} → ${a.total}。当前视图为「${state.boardMode === 'after' ? '落子后' : '落子前'}盘面」。`;
  }
}

function renderHandInfo(n) {
  $('#curNo').textContent = `第 ${n.no} 手（seq ${n.seq}）`;
  $('#curColor').innerHTML = `<span class="color-dot ${n.color}"></span>${COLOR_WORD[n.color]}`;
  $('#curCoord').textContent = n.isPass ? 'Pass（停一手）' : n.coord;
  $('#curSeal').textContent = n.seal;
  const box = $('#curCaps');
  box.innerHTML = '';
  if (n.capLabels.length === 0) {
    const none = document.createElement('span');
    none.className = 'cap-none';
    none.textContent = '本手无提子';
    box.appendChild(none);
  } else {
    for (const grp of n.capLabels) {
      const g = document.createElement('span');
      g.className = 'cap-group';
      g.textContent = grp.join(' + ');
      box.appendChild(g);
    }
    const cnt = document.createElement('span');
    cnt.className = 'muted';
    cnt.style.alignSelf = 'center';
    cnt.textContent = `共移去 ${n.captured.length} 子 / ${n.capLabels.length} 串`;
    box.appendChild(cnt);
  }
}

function renderBoard(n) {
  const g = currentGame();
  const size = g.ref.size;
  const showGhost = $('#optGhost').checked;
  const showCoords = $('#optCoords').checked;
  const showLast = $('#optLast').checked;

  if (state.boardMode === 'after') {
    state.boardView.update({
      size,
      grid: n.board.grid,
      lastIdx: n.placed ? n.placed.idx : -1,
      lastColor: n.colorCode,
      ghosts: n.captured,
      nextIdx: -1,
      showCoords,
      showGhost,
      showLast,
    });
  } else {
    const parent = n.parentSeq === 0 ? null : g.desk.nodes.get(n.parentSeq);
    const beforeGrid = parent ? parent.board.grid : new Uint8Array(size * size);
    state.boardView.update({
      size,
      grid: beforeGrid,
      lastIdx: -1,
      ghosts: [],
      nextIdx: n.isPass ? -1 : n.coordIdx,
      showCoords,
      showGhost: false,
      showLast: false,
    });
  }
}

// ---------------- 传输控制 ----------------
function bindDeskControls() {
  $('#btnFirst').addEventListener('click', () => { stopPlay(); setIndex(0); });
  $('#btnLast').addEventListener('click', () => { stopPlay(); setIndex(state.seqs.length - 1); });
  $('#btnPrev').addEventListener('click', () => { stopPlay(); setIndex(state.index - 1); });
  $('#btnNext').addEventListener('click', () => { stopPlay(); setIndex(state.index + 1); });
  $('#seek').addEventListener('input', (e) => setIndex(Number(e.target.value)));
  $('#btnPlay').addEventListener('click', togglePlay);
  $('#btnJump').addEventListener('click', jumpToNo);
  $('#jumpNo').addEventListener('keydown', (e) => { if (e.key === 'Enter') jumpToNo(); });

  $('#boardModeSeg').addEventListener('click', (e) => {
    const btn = e.target.closest('.seg-btn');
    if (!btn) return;
    state.boardMode = btn.dataset.mode;
    $$('#boardModeSeg .seg-btn').forEach((b) => b.classList.toggle('active', b === btn));
    renderBoard(currentNode());
    renderCount(currentNode());
  });
  for (const id of ['optGhost', 'optCoords', 'optLast']) {
    $(`#${id}`).addEventListener('change', () => renderBoard(currentNode()));
  }

  document.addEventListener('keydown', (e) => {
    const tag = (e.target.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select' || e.target.isContentEditable) return;
    if (e.key === 'ArrowLeft') { e.preventDefault(); stopPlay(); setIndex(state.index - 1); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); stopPlay(); setIndex(state.index + 1); }
    else if (e.key === 'Home') { e.preventDefault(); stopPlay(); setIndex(0); }
    else if (e.key === 'End') { e.preventDefault(); stopPlay(); setIndex(state.seqs.length - 1); }
    else if (e.code === 'Space' && tag !== 'button') { e.preventDefault(); togglePlay(); }
  });
}

function jumpToNo() {
  const no = Number($('#jumpNo').value);
  if (!Number.isInteger(no) || no < 1) return;
  const idx = state.seqs.findIndex((s) => currentGame().desk.get(s).no === no);
  if (idx < 0) {
    $('#countHint').textContent = `当前「${state.branch}」轨没有谱内手号 ${no}（旁支手号与主线续编，请先切换分支标签）。`;
    return;
  }
  stopPlay();
  setIndex(idx);
}

function togglePlay() {
  if (state.playing) { stopPlay(); return; }
  if (state.index >= state.seqs.length - 1) setIndex(0);
  state.playing = true;
  $('#btnPlay').textContent = '⏸ 暂停';
  state.playTimer = setInterval(() => {
    if (state.index >= state.seqs.length - 1) { stopPlay(); return; }
    setIndex(state.index + 1);
  }, 850);
}

function stopPlay() {
  state.playing = false;
  if (state.playTimer) { clearInterval(state.playTimer); state.playTimer = null; }
  const btn = $('#btnPlay');
  if (btn) btn.textContent = '▶ 自动播放';
}

// ---------------- 谱流实验室 ----------------
function labOut(html, cls = 'info') {
  const box = $('#labResult');
  const line = document.createElement('div');
  line.className = `lab-line ${cls}`;
  line.textContent = html;
  box.appendChild(line);
  return line;
}
function labClear() { $('#labResult').innerHTML = ''; }
function labKV(obj) {
  const box = $('#labResult');
  const dl = document.createElement('dl');
  dl.className = 'lab-kv';
  for (const [k, v] of Object.entries(obj)) {
    const dt = document.createElement('dt');
    dt.textContent = k;
    const dd = document.createElement('dd');
    dd.textContent = typeof v === 'string' ? v : JSON.stringify(v);
    dl.appendChild(dt); dl.appendChild(dd);
  }
  box.appendChild(dl);
}
function compareCanonical(text) {
  const whole = parseStream(text);
  const wholeCanon = enc(canonicalCommits(whole.commits));
  return { whole, wholeCanon };
}
function cutCompare(text, cut, wholeCanon) {
  const r = new StreamReader();
  r.feed(text.slice(0, cut));
  r.feed(text.slice(cut));
  const res = r.finish();
  return enc(canonicalCommits(res.commits)) === wholeCanon;
}

function bindLabControls() {
  $('#labWhole').addEventListener('click', () => {
    const text = $('#labText').value;
    labClear();
    const t0 = performance.now();
    try {
      const parsed = parseStream(text);
      const ms = (performance.now() - t0).toFixed(1);
      labOut(`① 整段读入完成：${parsed.commits.length} 手 H 记录，${text.length} 字符，耗时 ${ms}ms`, 'ok');
      labKV({
        谱头: `${parsed.meta?.id ?? '?'} / ${parsed.meta?.size} 路 / kind=${parsed.meta?.kind ?? '?'}`,
        流闭合: parsed.end ? `${parsed.end.mark} crc=${parsed.end.crc}（${parsed.end.crcOk ? '校验通过' : '不符'}）` : '缺少 END',
        首手: parsed.commits[0] ? `no=${parsed.commits[0].no} ${parsed.commits[0].color} ${parsed.commits[0].coord} seal=${parsed.commits[0].seal}` : '无',
        末手: parsed.commits.at(-1) ? `no=${parsed.commits.at(-1).no} ${parsed.commits.at(-1).color} ${parsed.commits.at(-1).coord} seal=${parsed.commits.at(-1).seal}` : '无',
      });
    } catch (e) {
      labOut(`① 整段读入失败：${e.message}`, 'bad');
    }
  });

  $('#labChar').addEventListener('click', () => {
    const text = $('#labText').value;
    labClear();
    if (text.length > 200_000) { labOut('逐字符模式只用于样例谱（当前文本超过 20 万字符；百万手压力谱请用 `npm run bench`）。', 'bad'); return; }
    try {
      const { wholeCanon } = compareCanonical(text);
      const t0 = performance.now();
      const r = new StreamReader();
      for (const ch of Array.from(text)) r.feed(ch);
      const res = r.finish();
      const ok = enc(canonicalCommits(res.commits)) === wholeCanon;
      labOut(`② 逐字符碎包：${text.length} 个字符逐包喂入，提交 ${res.commits.length} 手，耗时 ${(performance.now() - t0).toFixed(1)}ms`, ok ? 'ok' : 'bad');
      labOut(ok ? '落子号 / 被提棋串 / 确认次序与整段读入完全一致。' : '规范化结果不一致！', ok ? 'ok' : 'bad');
    } catch (e) { labOut(`② 逐字符续读异常：${e.message}`, 'bad'); }
  });

  $('#labChunk').addEventListener('click', () => {
    const text = $('#labText').value;
    const size = Math.max(1, Math.min(4096, Number($('#chunkSize').value) || 7));
    labClear();
    try {
      const { wholeCanon } = compareCanonical(text);
      const chunks = [];
      for (let s = 0; s < text.length; s += size) chunks.push(text.slice(s, s + size));
      const t0 = performance.now();
      const r = new StreamReader();
      for (const c of chunks) r.feed(c);
      const res = r.finish();
      const ok = enc(canonicalCommits(res.commits)) === wholeCanon;
      labOut(`③ 固定包长 ${size} 字符：切成 ${chunks.length} 包顺序续读，提交 ${res.commits.length} 手，耗时 ${(performance.now() - t0).toFixed(1)}ms`, ok ? 'ok' : 'bad');
      labOut(ok ? '与整段读入的规范化提交序列逐手完全一致。' : '规范化结果不一致！', ok ? 'ok' : 'bad');
    } catch (e) { labOut(`③ 固定包长续读异常：${e.message}`, 'bad'); }
  });

  $('#labCuts').addEventListener('click', async () => {
    const text = $('#labText').value;
    labClear();
    if (text.length > 200_000) { labOut('全断口枚举需对每个字符偏移切两包，仅适用于样例谱（≤20 万字符）。', 'bad'); return; }
    const btn = $('#labCuts');
    btn.disabled = true;
    try {
      const { wholeCanon } = compareCanonical(text);
      await new Promise((r) => setTimeout(r, 30));
      const inv = tokenBreakInventory(text);

      // 全偏移两包枚举
      const t0 = performance.now();
      const failures = [];
      for (let cut = 1; cut < text.length; cut++) {
        try { if (!cutCompare(text, cut, wholeCanon)) failures.push(cut); }
        catch { failures.push(cut); }
      }
      labOut(`④ 全字符偏移断口：${text.length - 1} 个切口逐一两包续读，${failures.length === 0 ? '全部与整段一致' : `失败 ${failures.length} 个`}，耗时 ${(performance.now() - t0).toFixed(0)}ms`, failures.length === 0 ? 'ok' : 'bad');
      if (failures.length) labOut(`失败切口（前 20）：${failures.slice(0, 20).join(', ')}`, 'bad');

      // 记号内部断口点名
      const nameMap = { moveNo: '手号', coord: '提子坐标（含落子坐标）', seal: '手闭合记号', close: '流闭合记号' };
      for (const [cls, cuts] of Object.entries(inv)) {
        let pass = 0;
        for (const cut of cuts) if (cutCompare(text, cut, wholeCanon)) pass++;
        labOut(`· ${nameMap[cls]} 内部断口 ${cuts.length} 个：${pass}/${cuts.length} 续读一致`, pass === cuts.length ? 'ok' : 'bad');
        const h = document.createElement('h3');
        h.textContent = `${nameMap[cls]}断口偏移（字符位置）`;
        $('#labResult').appendChild(h);
        const chipBox = document.createElement('div');
        chipBox.className = 'break-list';
        for (const c of cuts) {
          const chip = document.createElement('span');
          chip.className = 'break-chip';
          chip.textContent = c;
          chip.title = `切在偏移 ${c}：…${text.slice(Math.max(0, c - 8), c + 8).replace(/\n/g, '↵')}…`;
          chipBox.appendChild(chip);
        }
        $('#labResult').appendChild(chipBox);
      }
    } catch (e) {
      labOut(`④ 断口枚举异常：${e.message}`, 'bad');
    } finally {
      btn.disabled = false;
    }
  });

  $('#labHalf').addEventListener('click', () => {
    const text = $('#labText').value;
    labClear();
    try {
      const whole = parseStream(text);
      const label = whole.commits[0]?.coord && whole.commits[0].coord !== '-'
        ? whole.commits[0].coord
        : whole.commits.find((h) => h.capLabels.length)?.capLabels[0][0];
      if (!label) { labOut('谱中找不到可用坐标记号。', 'bad'); return; }
      const labGameId = $('#labGameSelect').value;
      const kind = state.games.get(labGameId)?.ref.kind;
      const guard = halfCoordinateGuard(text, label, { driveBoard: kind !== 'branch' });
      labOut(`⑤ 半个坐标守卫：在坐标 ${label} 的第一个字符后断开（恰好只收到半个坐标）`, guard.pass ? 'ok' : 'bad');
      labKV({
        目标坐标: guard.label,
        前缀中完整H行数: guard.completeHLinesInPrefix,
        收到半个坐标时已提交手数: guard.committedWhileHalf,
        缓冲区残片字符数: guard.pendingChars,
        半刻盘面计数: guard.boardCountsAtHalf ? JSON.stringify(guard.boardCountsAtHalf) : '未驱动盘面',
        盘面是否停在原地: guard.boardFrozenAtHalf ? '是（未落任何子）' : '否',
        续读最终规范化一致: guard.finalCanonicalMatch ? '是' : '否',
        终盘回放一致: guard.boardFinalMatch ? '是' : '否（未驱动）',
        守卫结论: guard.pass ? '通过：残片不解析、盘面冻结、续读一致' : '未通过',
      });
    } catch (e) {
      labOut(`⑤ 半坐标守卫异常：${e.message}`, 'bad');
    }
  });
}

// ---------------- 自检面板 ----------------
function bindChecksControls() {
  $('#btnRunChecks').addEventListener('click', runChecksLive);
}

async function runChecksLive() {
  if (state.checksRunning) return;
  state.checksRunning = true;
  const btn = $('#btnRunChecks');
  btn.disabled = true;
  $('#checksSummary').className = 'checks-summary info';
  $('#checksSummary').textContent = '正在浏览器内运行同一核查核心：全字符切口逐一两包枚举 + 四类记号内部断口 + 40 摆盘双引擎 + 裁判跳转 + 规则边界…';
  await new Promise((r) => setTimeout(r, 40));
  const t0 = performance.now();
  try {
    const report = await runVerification({
      readText: (rel) => fetchText(rel),
      readJson: (rel) => fetchJson(rel),
    });
    report.elapsedMs = performance.now() - t0;
    state.checksReport = report;
    renderCheckReport(report, `浏览器实时运行，耗时 ${(report.elapsedMs / 1000).toFixed(2)}s`);
    markLayoutBadges(report);
    if (state.selectedLayoutId) selectLayout(state.selectedLayoutId);
  } catch (e) {
    $('#checksSummary').className = 'checks-summary';
    $('#checksSummary').innerHTML = `<span style="color:var(--fail)">自检运行失败：${escapeHtml(e.message)}</span>`;
  } finally {
    state.checksRunning = false;
    btn.disabled = false;
  }
}

async function loadStoredVerification() {
  try {
    const r = await fetch('/reports/verification.json');
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const report = await r.json();
    state.checksReport = report;
    renderCheckReport(report, `仓库 Node 核查报告（${report.totals.passed}/${report.totals.checks} 通过，${(report.elapsedMs / 1000).toFixed(2)}s）；点击按钮可在本浏览器重跑`);
    markLayoutBadges(report);
  } catch {
    $('#checksSummary').textContent = '未找到 reports/verification.json；可点击上方按钮在浏览器内运行全部自检。';
  }
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function renderCheckReport(report, source) {
  const summary = $('#checksSummary');
  const passed = report.totals?.passed ?? report.groups.flatMap((g) => g.checks).filter((c) => c.ok).length;
  const total = report.totals?.checks ?? report.groups.reduce((n, g) => n + g.checks.length, 0);
  const ok = report.ok ?? passed === total;
  const offsetCuts = report.groups
    .flatMap((g) => g.checks)
    .reduce((n, c) => n + (c.metrics?.offsets ?? 0), 0);
  const cutNote = offsetCuts > 0 ? ` · 全字符两包切口 ${offsetCuts.toLocaleString('zh-CN')} 个全部一致` : '';
  summary.className = 'checks-summary';
  summary.innerHTML = `核查结论：<strong style="color:${ok ? 'var(--ok)' : 'var(--fail)'}">${passed}/${total} 项通过</strong> · ${escapeHtml(source)}${cutNote}`;

  const root = $('#checkGroups');
  root.innerHTML = '';
  for (const group of report.groups) {
    const gPass = group.checks.filter((c) => c.ok).length;
    const sec = document.createElement('div');
    sec.className = 'check-group';
    const head = document.createElement('button');
    head.type = 'button';
    head.className = 'cg-head';
    head.innerHTML = `<span class="cg-caret">▼</span><h3>${escapeHtml(group.title)}</h3>
      <span class="cg-count ${gPass === group.checks.length ? '' : 'fail'}">${gPass}/${group.checks.length}</span>`;
    const body = document.createElement('div');
    body.className = 'cg-body';
    for (const c of group.checks) {
      const row = document.createElement('div');
      row.className = `check-row ${c.ok ? 'ok' : 'fail'}`;
      const icon = document.createElement('span');
      icon.className = 'check-icon';
      icon.textContent = c.ok ? '✓' : '✗';
      const name = document.createElement('span');
      name.className = 'check-name';
      name.textContent = c.name;
      row.appendChild(icon);
      row.appendChild(name);
      if (c.detail) {
        const d = document.createElement('div');
        d.className = 'check-detail';
        d.textContent = c.detail;
        row.appendChild(d);
      }
      body.appendChild(row);
    }
    head.addEventListener('click', () => sec.classList.toggle('collapsed'));
    sec.appendChild(head);
    sec.appendChild(body);
    root.appendChild(sec);
  }
}

// ---------------- 性能面板 ----------------
let perfPromise = null;
function renderPerfIfNeeded() {
  if (!perfPromise) perfPromise = loadPerfReports();
  return perfPromise;
}

async function loadPerfReports() {
  const grid = $('#perfGrid');
  const specs = [
    { url: '/reports/bench-report-dual.json', title: '双核绑定基准（taskset -c 0,1）', tag: 'dual' },
    { url: '/reports/bench-report.json', title: '本机默认基准（多核）', tag: 'default' },
  ];
  const cards = [];
  for (const spec of specs) {
    try {
      const r = await fetch(spec.url);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      cards.push({ spec, report: await r.json() });
    } catch (e) {
      cards.push({ spec, error: e.message });
    }
  }
  grid.innerHTML = '';
  for (const { spec, report, error } of cards) {
    const card = document.createElement('div');
    card.className = 'card perf-card';
    if (error) {
      card.innerHTML = `<h2>${spec.title}</h2><p class="muted">报告缺失（${error}）。运行 <code>npm run bench:dual</code> 生成。</p>`;
    } else {
      card.innerHTML = perfCardHtml(report, spec.title);
    }
    grid.appendChild(card);
  }
  state.perfLoaded = true;
}

function metric(label, value, sub = '', good = null) {
  const cls = good === true ? 'good' : good === false ? 'bad' : '';
  return `<div class="metric"><div class="m-label">${label}</div><div class="m-value ${cls}">${value}</div>${sub ? `<div class="m-sub">${sub}</div>` : ''}</div>`;
}

function perfCardHtml(r, title) {
  const ing = r.ingestion;
  const sw = r.switching.gotoPlusViewModel;
  const gate1 = r.gate.consume1_500_000Under10s;
  const gate2 = r.gate.switchP95Under45ms;
  const env = r.environment ?? {};
  return `
    <h2>${escapeHtml(title)}
      <span class="gate-badge ${r.gate.pass ? 'pass' : 'fail'}">${r.gate.pass ? '双门槛 PASS' : '存在 FAIL'}</span>
    </h2>
    <div class="metric-grid">
      ${metric('吃谱耗时（150 万手）', `${ing.consumeMs} ms`, `门槛 &lt; 10000ms · 读盘 ${ing.readFileMs}ms`, gate1)}
      ${metric('吞吐', `${ing.throughputMovesPerSec.toLocaleString()} 手/秒`, `${r.input.sizeMB} MB · CRC+解析+规则+台账`)}
      ${metric('切换 P95（goto+视图）', `${sw.p95Ms} ms`, `门槛 &lt; 45ms · P50 ${sw.p50Ms} / P99 ${sw.p99Ms} / max ${sw.maxMs}`, gate2)}
      ${metric('切换样本', `${r.switching.requests + 2000} 次`, `goto 单独 P95 ${r.switching.gotoOnly.p95Ms}ms`)}
      ${metric('检查点', `${ing.checkpointCount} 个`, `每 ${ing.checkpointEvery} 手一个，跳转最多重放 ${ing.checkpointEvery} 手`)}
      ${metric('提子移去', `${ing.stats.totalCaptured.toLocaleString()} 子`, `${ing.stats.captureHands.toLocaleString()} 个提子手 · 谱面计数 ${ing.stats.recordedCapTotal?.toLocaleString?.() ?? ing.stats.totalCaptured}`)}
    </div>
    <div class="perf-env">
      ${escapeHtml(env.node ?? '')} · ${escapeHtml(env.platform ?? '')}/${escapeHtml(env.arch ?? '')} · CPU ${env.cpus} 核（${escapeHtml(env.cpuModel ?? 'unknown')}）<br/>
      Cpus_allowed_list: ${escapeHtml(env.cpusAllowedList ?? 'n/a')} · 报告时间 ${escapeHtml(r.generatedAt ?? '')}
    </div>`;
}

boot().catch((e) => {
  console.error(e);
  $('#loadState').textContent = `启动失败：${e.message}`;
});
