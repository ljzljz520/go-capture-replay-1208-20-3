// 局面征答面板控制器：浏览器原生 ES 模块，复用 Node 侧同一套
// quiz-core / stream-extract / exam / grader 实现，保证页面与 CLI 同构。

import { parseStream } from '/src/stream/reader.mjs';
import { TreeDesk } from '/src/desk/timeline.mjs';
import { BoardView } from '/web/board-view.mjs';
import { idxToLabel } from '/src/go/coord.mjs';
import { buildQuizFromParsed, gradeAnswer, scoringKey } from '/src/quiz/quiz-core.mjs';
import { QuizKeyExtractor, wholeStreamCaptureKeys } from '/src/quiz/stream-extract.mjs';
import { ExamRegistry } from '/src/quiz/exam.mjs';
import { GraderRegistry } from '/src/quiz/grader.mjs';

const $ = (sel) => document.querySelector(sel);

const STONE_NAME = { 0: '空点', 1: '黑棋', 2: '白棋' };

export class QuizPanel {
  constructor({ games, fetchText }) {
    this.games = games; // id -> { ref, text, parsed, desk }
    this.fetchText = fetchText;
    this.registry = new ExamRegistry();
    this.grader = new GraderRegistry();
    this.quizzes = [];
    this.current = null;
    this.marks = new Set();
    this.viewMode = 'answer';
    this.boardView = null;
  }

  async init() {
    // 用已载入的整谱构建全部征答题（答案只取自已确认提子手）。
    for (const g of this.games.values()) {
      for (const h of g.parsed.commits.filter((x) => x.capGroups && x.capGroups.length > 0)) {
        const quizId = `q-${g.ref.id}-${h.branch}-seq${h.seq}`;
        const quiz = buildQuizFromParsed(g.parsed, {
          captureSeq: h.seq,
          branch: h.branch,
          quizId,
          title: `${g.ref.title} → ${h.branch} seq=${h.seq} 提子征答`,
          desk: g.desk,
        });
        this.registry.publishQuestion(quiz);
        this.quizzes.push(quiz);
      }
    }

    const select = $('#quizSelect');
    for (const q of this.quizzes) {
      const opt = document.createElement('option');
      opt.value = q.quizId;
      opt.textContent = q.title;
      select.appendChild(opt);
    }
    select.addEventListener('change', () => this.selectQuiz(select.value));

    this.boardView = new BoardView($('#quizBoardMount'), {
      onHover: (h) => {
        const el = $('#quizCoordReadout');
        if (!h) { el.textContent = '在盘上点击交点圈点'; return; }
        el.textContent = `${h.label} · ${STONE_NAME[h.value]}${this.marks.has(h.idx) ? ' · 已标注' : ''}`;
      },
      onCellClick: (hit) => this.toggleMark(hit.idx),
    });

    $('#btnQuizSubmit').addEventListener('click', () => this.submit());
    $('#btnQuizClear').addEventListener('click', () => { this.marks.clear(); this.render(); });
    $('#btnQuizRevise').addEventListener('click', () => this.revise());
    $('#btnQuizStreamDemo').addEventListener('click', () => this.streamDemo());
    $('#quizViewSeg').addEventListener('click', (e) => {
      const btn = e.target.closest('.seg-btn');
      if (!btn) return;
      this.viewMode = btn.dataset.mode;
      [...$('#quizViewSeg').children].forEach((b) => b.classList.toggle('active', b === btn));
      this.render();
    });
    $('#quizOptCoords').addEventListener('change', () => this.render());

    await this.selectQuiz(this.quizzes[0].quizId);
  }

  async selectQuiz(quizId) {
    this.current = this.registry.getQuestion(quizId);
    this.marks.clear();
    this.viewMode = 'answer';
    [...$('#quizViewSeg').children].forEach((b) => b.classList.toggle('active', b.dataset.mode === 'answer'));
    $('#quizSelect').value = quizId;
    $('#quizResultCard').hidden = true;
    this.renderMeta();
    this.renderSheetList();
    this.render();
  }

  toggleMark(idx) {
    if (this.viewMode !== 'answer') return;
    if (this.marks.has(idx)) this.marks.delete(idx);
    else this.marks.add(idx);
    this.render();
  }

  renderMeta() {
    const q = this.current;
    $('#quizVersionPill').textContent = `版本 v${q.version}`;
    $('#quizBoardTitle').textContent = `题面：${q.gameId} 第 ${q.parentNo} 手后（下一手 ${q.captureColor} ${q.captureCoord}）`;
    $('#quizTitle').textContent = q.title;
    $('#quizMeta').innerHTML = `
      <dt>对局</dt><dd>${q.gameId}（${q.branch} 轨）</dd>
      <dt>题面手</dt><dd>第 ${q.parentNo} 手后盘面</dd>
      <dt>提子手</dt><dd>第 ${q.captureNo} 手 · ${q.captureColor} ${q.captureCoord}（seq ${q.captureSeq}）</dd>
      <dt>答案来源</dt><dd>谱流已确认提子手 capSpec（seal ${q.answerSeals.hand}）</dd>
      <dt>计分键</dt><dd><code>${q.answerKey}</code></dd>`;
  }

  render() {
    const q = this.current;
    const showCoords = $('#quizOptCoords').checked;
    if (this.viewMode === 'answer') {
      const markState = this._lastMarkState ?? null;
      this.boardView.update({
        size: q.size,
        grid: q.questionGrid,
        lastIdx: -1,
        ghosts: [],
        nextIdx: q.nextMoveIdx,
        marks: [...this.marks],
        markState,
        showCoords,
        showGhost: false,
        showLast: false,
      });
    } else {
      // 实战回看：提子手落子后的盘面 + 被提点虚环。
      const game = this.games.get(q.gameId);
      const node = game.desk.get(q.captureSeq);
      this.boardView.update({
        size: q.size,
        grid: node.board.grid,
        lastIdx: q.nextMoveIdx,
        lastColor: q.captureColor === 'B' ? 1 : 2,
        ghosts: node.captured,
        marks: [],
        markState: null,
        showCoords,
        showGhost: true,
        showLast: true,
      });
    }
    const list = $('#quizMarks');
    if (this.marks.size === 0) {
      list.innerHTML = '<p class="muted">尚未标注。点击棋盘交点圈出你判断会被提掉的棋子。</p>';
    } else {
      list.innerHTML = [...this.marks].sort((a, b) => a - b)
        .map((i) => `<span class="quiz-mark-chip">${idxToLabel(i, q.size)}</span>`).join('');
    }
  }

  submit() {
    const q = this.current;
    const sheet = this.registry.submitSheet({
      quizId: q.quizId,
      studentId: `web-student-${Date.now() % 100000}`,
      markedIdxs: [...this.marks],
    });
    // 用热路径批阅器再阅一次，证明两条判分路径同构。
    const fast = this.grader.gradeSheet(q, sheet);
    if (fast.score100 !== sheet.result.score100 || fast.fullMarks !== sheet.result.fullMarks) {
      throw new Error('热路径批阅器与纯函数判分分歧');
    }
    this._lastMarkState = this.buildMarkState(sheet);
    this.renderResult(sheet);
    this.renderSheetList();
    this.render();
  }

  buildMarkState(sheet) {
    const map = new Map();
    for (const i of sheet.result.tp) map.set(i, 'ok');
    for (const i of sheet.result.fp) map.set(i, 'bad');
    for (const i of sheet.result.fn) map.set(i, 'miss');
    return map;
  }

  renderResult(sheet) {
    const r = sheet.result;
    const q = this.current;
    const card = $('#quizResultCard');
    card.hidden = false;
    const fpLive = r.fp.filter((i) => {
      const answerSet = new Set(q.answerGroups.flat());
      const x = i % q.size;
      const y = (i - x) / q.size;
      const nbs = [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]];
      return nbs.some(([nx, ny]) => nx >= 0 && nx < q.size && ny >= 0 && ny < q.size &&
        answerSet.has(ny * q.size + nx) && q.questionGrid[ny * q.size + nx] !== 0);
    });
    $('#quizResultBody').innerHTML = `
      <div class="quiz-score ${r.fullMarks ? 'good' : r.score100 >= 50 ? 'warn' : 'bad'}">
        ${r.score100} 分${r.fullMarks ? ' · 整题满分' : ''}
      </div>
      <table class="quiz-result-table">
        <tr><th>棋串全对</th><td>${r.groupsExact} / ${r.groupsTotal} 串</td></tr>
        <tr><th>标对（tp）</th><td>${r.tp.map((i) => idxToLabel(i, q.size)).join('、') || '—'}</td></tr>
        <tr><th>多标（fp）</th><td>${r.fp.map((i) => idxToLabel(i, q.size)).join('、') || '—'}</td></tr>
        <tr><th>其中紧挨活棋误标</th><td>${fpLive.map((i) => idxToLabel(i, q.size)).join('、') || '—'}</td></tr>
        <tr><th>漏标（fn）</th><td>${r.fn.map((i) => idxToLabel(i, q.size)).join('、') || '—'}</td></tr>
        <tr><th>实战被提棋串</th><td>${q.answerLabels.map((g) => g.join('+')).join('；')}</td></tr>
        <tr><th>答卷冻结版本</th><td>v${sheet.version}（题改后此卷分数不变）</td></tr>
      </table>`;
  }

  // 出题人改题：用同谱另一道提子手的答案替换当前题，产生 v2；旧卷保持 v1。
  revise() {
    const q = this.current;
    const other = this.quizzes.find((x) => x.answerKey !== q.answerKey);
    if (!other) return;
    this.registry.reviseQuestion(q.quizId, { ...other, title: `${q.title}（已修订）` });
    const revised = this.registry.getQuestion(q.quizId);
    // 同步当前面板使用的题对象与下拉项。
    const idx = this.quizzes.findIndex((x) => x.quizId === q.quizId);
    this.quizzes[idx] = revised;
    this.current = revised;
    this.marks.clear();
    this._lastMarkState = null;
    $('#quizResultCard').hidden = true;
    this.renderMeta();
    this.renderSheetList();
    this.render();
    $('#quizStreamOut').innerHTML = `<div class="lab-line ok">题目已修订为 v${revised.version}，新答案键 <code>${revised.answerKey}</code>；历史答卷仍锁定在旧版本。</div>`;
  }

  // 碎包续送演示：把当前题所在谱按 3 字符打碎，逐包喂提取器，
  // 展示残手期无答案键、闭合后与整谱同键。
  async streamDemo() {
    const q = this.current;
    const game = this.games.get(q.gameId);
    const text = game.text;
    const out = $('#quizStreamOut');
    out.innerHTML = '<div class="lab-line">正在按 3 字符碎包续送…</div>';
    await new Promise((r) => setTimeout(r, 20));
    const extractor = new QuizKeyExtractor({ branch: q.branch });
    let pendingSeen = 0;
    for (let s = 0; s < text.length; s += 3) {
      const r = extractor.feed(text.slice(s, s + 3));
      if (r.pendingChars > 0) pendingSeen++;
    }
    const fin = extractor.finish();
    const brokenKey = fin.captureHands.find((h) => h.seq === q.captureSeq)?.key;
    const whole = wholeStreamCaptureKeys(text, q.branch);
    const wholeKey = whole.find((h) => h.seq === q.captureSeq)?.key;
    const partialKey = (() => {
      const ex = new QuizKeyExtractor({ branch: q.branch });
      const raw = game.parsed.commits.find((h) => h.seq === q.captureSeq).raw;
      const lineStart = text.indexOf(`\n${raw}`) + 1;
      ex.feed(text.slice(0, lineStart + raw.indexOf(q.captureCoord) + 1)); // 半个坐标
      return ex.keyForSeq(q.captureSeq);
    })();
    const ok = brokenKey === wholeKey && wholeKey === q.answerKey && partialKey === null && fin.complete;
    out.innerHTML = `
      <div class="lab-line ${ok ? 'ok' : 'bad'}">碎包续送（3 字符/包，出现残片 ${pendingSeen} 次）</div>
      <div class="lab-line ${partialKey === null ? 'ok' : 'bad'}">半个坐标残手期答案键：${partialKey === null ? 'null（不收卷、不判分）' : partialKey}</div>
      <div class="lab-line ${brokenKey === wholeKey ? 'ok' : 'bad'}">续读闭合后键 = 整谱键 = <code>${wholeKey}</code></div>
      <div class="lab-line ${wholeKey === q.answerKey ? 'ok' : 'bad'}">与题目计分键一致：${wholeKey === q.answerKey}</div>`;
  }

  renderSheetList() {
    const q = this.current;
    const sheets = this.registry.listSheets(q.quizId);
    const ol = $('#quizSheetList');
    if (sheets.length === 0) {
      ol.innerHTML = '<li class="muted">暂无答卷。</li>';
      return;
    }
    ol.innerHTML = sheets.slice().reverse().map((s) => `
      <li class="quiz-sheet-item">
        <span>${s.sheetId} · v${s.version} · ${s.studentId}</span>
        <strong class="${s.result.fullMarks ? 'good' : ''}">${s.result.score100} 分</strong>
      </li>`).join('');
  }
}
