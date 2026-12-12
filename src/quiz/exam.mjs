// 征答考务台账：出题（含版本化修订）与答卷冻结。
//
// 关键不变量——旧卷不随题改：
//   交卷时把该版本题目的答案快照（棋串、计分键、题面网格、闭合记号）深拷贝
//   进答卷记录；出题人后续 reviseQuestion 只会产生新版本（version+1），
//   已交答卷永远引用并持有旧版本快照，任何重阅都基于冻结时的答案。

import { gradeAnswer, scoringKey } from './quiz-core.mjs';

function deepFreeze(value) {
  if (value && typeof value === 'object') {
    // TypedArray（题面网格 Uint8Array）不能 Object.freeze，其内容随快照独立持有即可。
    if (ArrayBuffer.isView(value)) return value;
    for (const k of Object.keys(value)) deepFreeze(value[k]);
    Object.freeze(value);
  }
  return value;
}

function snapshotQuiz(quiz) {
  const snap = {
    ...quiz,
    questionGrid: new Uint8Array(quiz.questionGrid),
    answerGroups: quiz.answerGroups.map((g) => [...g]),
    answerLabels: quiz.answerLabels.map((g) => [...g]),
    answerSeals: { ...quiz.answerSeals },
  };
  snap.answerKey = scoringKey(snap.answerGroups);
  return deepFreeze(snap);
}

export class ExamRegistry {
  constructor() {
    this.questions = new Map(); // quizId -> 当前版本快照（冻结）
    this.history = new Map(); // quizId -> 各版本快照（冻结）
    this.sheets = new Map(); // sheetId -> 答卷（冻结）
    this._quizSeq = 0;
    this._sheetSeq = 0;
  }

  // 发布新题（quiz 由 buildQuizFromParsed 产出）。返回冻结后的题快照。
  publishQuestion(quizInput) {
    if (this.questions.has(quizInput.quizId)) {
      throw new Error(`题目 ${quizInput.quizId} 已存在；修订请用 reviseQuestion`);
    }
    const quiz = snapshotQuiz({ ...quizInput, version: 1 });
    this.questions.set(quiz.quizId, quiz);
    this.history.set(quiz.quizId, [quiz]);
    return quiz;
  }

  // 修订题目：基于新的解析结果重建题面/答案，版本号 +1；旧版本与旧卷不动。
  reviseQuestion(quizId, quizInput) {
    const versions = this.history.get(quizId);
    if (!versions) throw new Error(`题目 ${quizId} 不存在，无法修订`);
    const nextVersion = versions.length + 1;
    const quiz = snapshotQuiz({ ...quizInput, quizId, version: nextVersion });
    versions.push(quiz);
    this.questions.set(quizId, quiz);
    return quiz;
  }

  getQuestion(quizId) {
    const q = this.questions.get(quizId);
    if (!q) throw new Error(`题目 ${quizId} 不存在`);
    return q;
  }

  // 取指定版本快照（批阅旧卷用）；缺省取当前版本。
  getQuestionVersion(quizId, version) {
    const versions = this.history.get(quizId);
    if (!versions) throw new Error(`题目 ${quizId} 不存在`);
    const q = versions.find((x) => x.version === version);
    if (!q) throw new Error(`题目 ${quizId} 版本 ${version} 不存在`);
    return q;
  }

  listQuestions() {
    return [...this.questions.values()];
  }

  // 学员交卷：冻结标注点与当时题版本答案快照，立即判一次分并一并封存。
  submitSheet({ quizId, studentId, markedIdxs }) {
    const quiz = this.getQuestion(quizId);
    const marks = [...new Set(markedIdxs)].sort((a, b) => a - b);
    for (const idx of marks) {
      if (!Number.isInteger(idx) || idx < 0 || idx >= quiz.size * quiz.size) {
        throw new Error(`答卷标注点越界: ${idx}`);
      }
    }
    const result = gradeAnswer(quiz.answerGroups, marks);
    this._sheetSeq += 1;
    const sheetId = `sheet-${String(this._sheetSeq).padStart(6, '0')}`;
    const sheet = deepFreeze({
      sheetId,
      quizId,
      version: quiz.version,
      studentId: studentId ?? `student-${this._sheetSeq}`,
      submittedAt: new Date(0).toISOString(),
      markedIdxs: marks,
      // 冻结答案事实：题改之后旧卷仍按这份快照判分。
      frozen: {
        answerGroups: quiz.answerGroups.map((g) => [...g]),
        answerLabels: quiz.answerLabels.map((g) => [...g]),
        answerKey: quiz.answerKey,
        answerSeals: { ...quiz.answerSeals },
        captureSeq: quiz.captureSeq,
        captureNo: quiz.captureNo,
      },
      result: deepFreeze({ ...result, groupDetails: result.groupDetails.map((d) => ({ ...d })) }),
    });
    this.sheets.set(sheetId, sheet);
    return sheet;
  }

  getSheet(sheetId) {
    const s = this.sheets.get(sheetId);
    if (!s) throw new Error(`答卷 ${sheetId} 不存在`);
    return s;
  }

  listSheets(quizId = null) {
    const all = [...this.sheets.values()];
    return quizId ? all.filter((s) => s.quizId === quizId) : all;
  }

  // 用卷内冻结答案重新批阅（验证旧卷不受题目修订影响）。
  regrade(sheetId) {
    const sheet = this.getSheet(sheetId);
    const result = gradeAnswer(sheet.frozen.answerGroups, sheet.markedIdxs);
    return { sheet, result, sameKey: scoringKey(sheet.frozen.answerGroups) === sheet.frozen.answerKey };
  }

  // 供 GraderRegistry 使用的版本快照查询。
  quizOf = (quizId, version) => {
    const versions = this.history.get(quizId);
    return versions ? versions.find((q) => q.version === version) ?? null : null;
  };
}
