// 征答答卷夹具生成：50 张“旁边紧挨活棋”的答卷。
//
// 每张含噪答卷都强制注入至少一个与答案点正交相邻、且题面盘上确有棋子的
// “活棋”误标点（emptyNeighbor 之外的 occupied 邻点），用于检验判分严格按
// 已确认被提棋串算、不会把旁边活棋吞进答案。
//
// 纯函数 + 确定性随机（mulberry32），Node 夹具脚本与浏览器自检共用。

import { gradeAnswer } from './quiz-core.mjs';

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

function neighborsOf(idx, size) {
  const x = idx % size;
  const y = (idx - x) / size;
  const out = [];
  if (x > 0) out.push(idx - 1);
  if (x + 1 < size) out.push(idx + 1);
  if (y > 0) out.push(idx - size);
  if (y + 1 < size) out.push(idx + size);
  return out;
}

// 找与任一答案点相邻、题面盘上有棋子（活棋）且本身不在答案集合内的点。
export function liveNeighborPoints(quiz) {
  const size = quiz.size;
  const answerSet = new Set();
  for (const g of quiz.answerGroups) for (const i of g) answerSet.add(i);
  const live = new Set();
  for (const ai of answerSet) {
    for (const nb of neighborsOf(ai, size)) {
      if (!answerSet.has(nb) && quiz.questionGrid[nb] !== 0) live.add(nb);
    }
  }
  return [...live].sort((a, b) => a - b);
}

// 题面上的空点（学员最容易随手多标的地方）。
function emptyPoints(quiz) {
  const out = [];
  for (let i = 0; i < quiz.size * quiz.size; i++) {
    if (quiz.questionGrid[i] === 0) out.push(i);
  }
  return out;
}

function shuffle(arr, rnd) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// 生成 50 张答卷。quizzes 为冻结题快照数组（4 道样例题轮转）。
export function generateAnswerSheets(quizzes, { count = 50, seed = 0x71a5c } = {}) {
  const rnd = mulberry32(seed);
  const sheets = [];
  const empties = quizzes.map((q) => emptyPoints(q));
  const lives = quizzes.map((q) => liveNeighborPoints(q));

  for (let k = 0; k < count; k++) {
    const quiz = quizzes[k % quizzes.length];
    const qi = k % quizzes.length;
    const answerIdxs = quiz.answerGroups.flat().sort((a, b) => a - b);
    const live = lives[qi];
    const empty = empties[qi].filter((i) => !answerIdxs.includes(i));
    const mode = k % 5;
    let marked;

    switch (mode) {
      case 0: {
        // 全对
        marked = answerIdxs.slice();
        break;
      }
      case 1: {
        // 全对 + 1 个紧挨答案点的活棋误标
        marked = answerIdxs.concat([live[Math.floor(rnd() * live.length)]]);
        break;
      }
      case 2: {
        // 漏标一串里的若干点 + 1 个活棋误标
        const keep = answerIdxs.filter(() => rnd() > 0.25);
        const fallback = keep.length ? keep : answerIdxs.slice(0, 1);
        marked = fallback.concat([live[Math.floor(rnd() * live.length)]]);
        break;
      }
      case 3: {
        // 漏标 + 活棋误标 + 随机空点误标
        const keep = answerIdxs.filter(() => rnd() > 0.4);
        const fallback = keep.length ? keep : answerIdxs.slice(0, 1);
        const extraEmpty = shuffle(empty, rnd).slice(0, 1 + Math.floor(rnd() * 2));
        marked = fallback.concat([live[Math.floor(rnd() * live.length)]], extraEmpty);
        break;
      }
      default: {
        // 只标活棋与空点（一个答案点都不碰）
        const extraEmpty = shuffle(empty, rnd).slice(0, 1 + Math.floor(rnd() * 3));
        marked = [live[Math.floor(rnd() * live.length)]].concat(extraEmpty);
      }
    }

    // 去重排序，保证确定性。
    marked = [...new Set(marked)].sort((a, b) => a - b);
    const expect = gradeAnswer(quiz.answerGroups, marked);
    sheets.push({
      sheetId: `sheet-${String(k + 1).padStart(4, '0')}`,
      quizId: quiz.quizId,
      version: quiz.version,
      studentId: `student-${String(k + 1).padStart(3, '0')}`,
      markedIdxs: marked,
      // 夹具携带独立 oracle（由 quiz-core 纯函数在生成期算出）的期望结论，
      // 批阅热路径与 worker 结果必须与之逐字段相等。
      expect: {
        score100: expect.score100,
        fullMarks: expect.fullMarks,
        groupsExact: expect.groupsExact,
        groupsTotal: expect.groupsTotal,
        tp: expect.tp,
        fp: expect.fp,
        fn: expect.fn,
      },
    });
  }
  return sheets;
}
