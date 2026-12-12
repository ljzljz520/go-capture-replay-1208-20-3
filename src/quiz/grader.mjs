// 征答批阅热路径：为每道题预编译答案隶属表，阅卷时单次线性扫描答卷标记点，
// 复用划痕数组、不在热路径上分配多余对象。语义与 quiz-core.gradeAnswer 完全一致，
// verify 会对两套实现做逐卷交叉核对。

import { canonGroups } from './quiz-core.mjs';

export class QuizGrader {
  constructor(quiz) {
    this.quizId = quiz.quizId;
    this.version = quiz.version;
    this.size = quiz.size;
    this.n = quiz.size * quiz.size;
    this.groups = canonGroups(quiz.answerGroups);
    this.answerCount = this.groups.reduce((s, g) => s + g.length, 0);
    // 点 -> 所属棋串序号（-1 表示非答案点）。
    this.owner = new Int16Array(this.n).fill(-1);
    this.groups.forEach((g, gi) => {
      for (const idx of g) this.owner[idx] = gi;
    });
    this.key = JSON.stringify(this.groups);
    // 复用划痕：每串命中数。
    this._hit = new Uint32Array(this.groups.length);
  }

  // 批阅一份答卷（markedIdxs 为学员标注的点数组）。返回与 gradeAnswer 同构的结果。
  grade(markedIdxs) {
    const groups = this.groups;
    const owner = this.owner;
    const hit = this._hit;
    hit.fill(0);
    const tp = [];
    const fp = [];

    let markedUnique = 0;
    let prev = -1;
    const sorted = markedIdxs.slice().sort((a, b) => a - b);
    for (const idx of sorted) {
      if (idx === prev) continue;
      prev = idx;
      markedUnique++;
      const gi = owner[idx];
      if (gi >= 0) {
        hit[gi]++;
        tp.push(idx);
      } else {
        fp.push(idx);
      }
    }

    const fn = [];
    let groupsExact = 0;
    const groupDetails = new Array(groups.length);
    for (let gi = 0; gi < groups.length; gi++) {
      const g = groups[gi];
      const exact = hit[gi] === g.length;
      if (exact) groupsExact++;
      const markedInGroup = exact ? g.slice() : tp.filter((i) => owner[i] === gi);
      const missing = exact ? [] : g.filter((i) => hit[gi] !== g.length && !this._inSorted(tp, i));
      if (!exact) for (const i of g) if (!this._inSorted(tp, i)) fn.push(i);
      groupDetails[gi] = { group: g.slice(), marked: markedInGroup, exact, missing };
    }
    fn.sort((a, b) => a - b);

    // fp 与答案集合不交，并集大小 = 答案点数 + 多标点数。
    const unionSize = this.answerCount + fp.length;
    const score = unionSize === 0 ? 1 : tp.length / unionSize;
    const fullMarks = fp.length === 0 && fn.length === 0 && groupsExact === groups.length;

    return {
      quizId: this.quizId,
      version: this.version,
      score,
      score100: Math.round(score * 100),
      tp,
      fp,
      fn,
      groupsTotal: groups.length,
      groupsExact,
      fullMarks,
      groupDetails,
      markedCount: markedUnique,
    };
  }

  _inSorted(sortedArr, idx) {
    let lo = 0;
    let hi = sortedArr.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (sortedArr[mid] < idx) lo = mid + 1;
      else hi = mid;
    }
    return lo < sortedArr.length && sortedArr[lo] === idx;
  }
}

// 题库预编译：quizId@version -> QuizGrader。
export class GraderRegistry {
  constructor() {
    this.graders = new Map();
  }

  prepare(quiz) {
    const key = `${quiz.quizId}@v${quiz.version}`;
    let grader = this.graders.get(key);
    if (!grader) {
      grader = new QuizGrader(quiz);
      this.graders.set(key, grader);
    }
    return grader;
  }

  gradeSheet(quiz, sheet) {
    return this.prepare(quiz).grade(sheet.markedIdxs);
  }

  // 批量批阅：sheets 形如 [{sheetId, quizId, version, markedIdxs}]，
  // quizOf(quizId, version) 返回对应（不可变）题快照。
  gradeBatch(sheets, quizOf) {
    const results = new Array(sheets.length);
    for (let i = 0; i < sheets.length; i++) {
      const sheet = sheets[i];
      const quiz = quizOf(sheet.quizId, sheet.version);
      if (!quiz || quiz.version !== sheet.version) {
        throw new Error(`批阅失败：答卷 ${sheet.sheetId} 对应的题版本 ${sheet.quizId}@v${sheet.version} 不存在`);
      }
      const r = this.gradeSheet(quiz, sheet);
      r.sheetId = sheet.sheetId;
      results[i] = r;
    }
    return results;
  }
}
