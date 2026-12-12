// 局面征答专项核查（Node 与浏览器 runVerification 共用，不引用 node:*）。

import { parseStream } from '../stream/reader.mjs';
import { splitAtOffsets, charChunks } from '../stream/reader.mjs';
import { TreeDesk } from '../desk/timeline.mjs';
import { buildQuizFromParsed, gradeAnswer, scoringKey, canonGroups } from '../quiz/quiz-core.mjs';
import { QuizKeyExtractor, wholeStreamCaptureKeys } from '../quiz/stream-extract.mjs';
import { GraderRegistry } from '../quiz/grader.mjs';
import { ExamRegistry } from '../quiz/exam.mjs';
import { generateAnswerSheets, liveNeighborPoints } from '../quiz/sheet-gen.mjs';

const enc = (v) => JSON.stringify(v);
const numSorted = (a) => [...a].sort((x, y) => x - y);

function check(name, ok, detail, metrics) {
  return { name, ok, detail, metrics };
}

// 从样例谱构造征答题（每条线性/分支谱取其首个提子手；分支谱取两条旁支首提）。
function buildSampleQuizzes(readText, games) {
  const quizzes = [];
  const texts = {};
  for (const game of games) {
    const text = readText(`records/${game.file}`);
    texts[game.id] = text;
    const parsed = parseStream(text);
    const desk = new TreeDesk(parsed.meta);
    desk.addAll(parsed.commits);
    const captureHands = parsed.commits.filter((h) => h.capGroups && h.capGroups.length > 0);
    for (const h of captureHands) {
      const quizId = `q-${game.id}-${h.branch}-seq${h.seq}`;
      quizzes.push(
        buildQuizFromParsed(parsed, {
          captureSeq: h.seq,
          branch: h.branch,
          quizId,
          title: `${game.title} → ${h.branch} seq=${h.seq} 提子征答`,
          desk,
        }),
      );
    }
  }
  return { quizzes, texts };
}

// 1) 碎包续送：整谱 vs 任意断口/逐字符，已确认棋串与计分键完全一致。
// 分支谱按轨分别核对（每条旁支各有自己的已确认提子手）。
function verifyStreamKeys(game, text) {
  const parsed = parseStream(text);
  const branches = [...new Set(parsed.commits.map((h) => h.branch))];
  const out = [];
  for (const branch of branches) {
    const whole = wholeStreamCaptureKeys(text, branch);
    const wholeTable = enc(whole.map((h) => ({ seq: h.seq, key: h.key, groups: h.groups })));

    // 固定枚举一批断口：每个 H 行内部偏移 + 全局等距偏移，覆盖双字节坐标与
    // 连续提子标记 '+'/';' 的每一处切分点。
    const offsets = new Set();
    const lines = text.split('\n');
    let base = 0;
    for (const line of lines) {
      if (line.startsWith('H|')) {
        // 行内断口 1..line.length-1：切在字符之间，绝不切到行首/换行边界，
        // 这样残片一定是半行，续读后由 StreamReader 拼成完整行再提交。
        for (let k = 1; k < line.length; k++) offsets.add(base + k);
      }
      base += line.length + 1;
    }
    for (let o = 1; o < text.length; o += 37) {
      // 等距断口若落在换行符上则前后挪一位，保持“行内切断”语义。
      if (text[o] === '\n') {
        if (o + 1 < text.length && text[o + 1] !== '\n') offsets.add(o + 1);
        else if (o - 1 > 0) offsets.add(o - 1);
      } else {
        offsets.add(o);
      }
    }
    const chunks = splitAtOffsets(text, [...offsets]);
    const extractor = new QuizKeyExtractor({ branch });
    let pendingEverPositive = false;
    for (const c of chunks) {
      const r = extractor.feed(c);
      if (r.pendingChars > 0) pendingEverPositive = true;
    }
    const fin = extractor.finish();
    const brokenTable = enc(
      fin.captureHands.map((h) => ({ seq: h.seq, key: h.key, groups: h.groups })),
    );

    // 逐字符最大打碎。
    const charExtractor = new QuizKeyExtractor({ branch });
    for (const ch of charChunks(text)) {
      const r = charExtractor.feed(ch);
      if (r.pendingChars > 0) pendingEverPositive = true;
    }
    const charFin = charExtractor.finish();
    const charTable = enc(
      charFin.captureHands.map((h) => ({ seq: h.seq, key: h.key, groups: h.groups })),
    );

    // 与整谱 parseStream 的手记录 capGroups 直接对键。
    const parsedKeys = parsed.commits
      .filter((h) => h.branch === branch && h.capGroups && h.capGroups.length > 0)
      .map((h) => ({ seq: h.seq, key: scoringKey(h.capGroups), groups: canonGroups(h.capGroups) }));
    const parsedTable = enc(parsedKeys);

    out.push(
      check(
        `[${game.id}/${branch}] 碎包续送提取的已确认棋串/计分键与整谱解析一致（${offsets.size} 断口 + 逐字符）`,
        brokenTable === wholeTable && charTable === wholeTable && parsedTable === wholeTable,
        `断口数=${offsets.size}，提子手=${whole.length}，碎包/逐字符/整谱三路口键值逐字节相同；续送过程出现残片=${pendingEverPositive}`,
        { breaks: offsets.size, captureHands: whole.length, pendingSeen: pendingEverPositive },
      ),
    );
    out.push(
      check(
        `[${game.id}/${branch}] 连续提子标记内部切开后续送，多串分组次序不变`,
        brokenTable === wholeTable,
        whole.some((h) => h.groups.length > 1)
          ? `含一手多串提子（如 ${whole.find((h) => h.groups.length > 1).seq}），'+'/';' 任意切开后重组的串分组与确认次序一致`
          : '本轨无多串提子，通用断口枚举已覆盖',
      ),
    );
  }
  return out;
}

// 2) 残手不收卷：只喂到提子 H 行（含坐标/提串）被切断的前缀，答案键不得出现。
function verifyPartialNoGrade(game, text) {
  const parsed = parseStream(text);
  const capHand = parsed.commits.find((h) => h.capGroups && h.capGroups.length > 0);
  if (!capHand) {
    return check(`[${game.id}] 残手守卫（本谱无提子手，跳过）`, true, '无提子手，不适用');
  }
  // 定位该 H 行在全文中的起点（用“前置换行 + 整行”精确匹配，避免坐标子串误命中）。
  const needle = `\n${capHand.raw}`;
  const needleAt = text.indexOf(needle);
  const lineStart = needleAt >= 0 ? needleAt + 1 : text.indexOf(capHand.raw);
  const lineEnd = lineStart + capHand.raw.length; // 不含行尾 '\n'
  const cuts = new Set();
  const pushCut = (pos) => {
    // 切点必须严格落在行内：前缀以半行残片收尾（留在 pending），绝不能切在换行边界上。
    if (pos > lineStart && pos < lineEnd) cuts.add(pos);
  };
  const coordAt = capHand.raw.indexOf(capHand.coord);
  if (coordAt >= 0) pushCut(lineStart + coordAt + 1); // 坐标记号首字符后（半个坐标）
  const plusAt = capHand.raw.indexOf('+');
  if (plusAt >= 0) pushCut(lineStart + plusAt);
  const semiAt = capHand.raw.indexOf(';');
  if (semiAt >= 0) pushCut(lineStart + semiAt + 1);
  pushCut(lineStart + Math.floor(capHand.raw.length / 2));

  const details = [];
  let allGuarded = true;
  for (const cut of cuts) {
    // 阶段一：只喂前缀，残手期间答案键不得出现，且缺 END 闭合时拒绝收卷。
    const partial = new QuizKeyExtractor({ branch: capHand.branch });
    partial.feed(text.slice(0, cut));
    const keyBeforeFinish = partial.keyForSeq(capHand.seq);
    const groupsBefore = partial.groupsForSeq(capHand.seq);
    let finishThrew = false;
    let finishComplete = null;
    try {
      finishComplete = partial.finish().complete;
    } catch {
      finishThrew = true;
    }
    const guarded = keyBeforeFinish === null && groupsBefore === null && (finishThrew || finishComplete === false);
    allGuarded = allGuarded && guarded;
    details.push({ cut, branch: capHand.branch, keyBlocked: keyBeforeFinish === null, finishRejected: finishThrew || finishComplete === false });

    // 阶段二：全新提取器续上剩余字节（finish 后读取器即终结，不可复用），
    // 重组出的答案键必须与整谱解析一致。
    const repaired = new QuizKeyExtractor({ branch: capHand.branch });
    repaired.feed(text.slice(0, cut));
    repaired.feed(text.slice(cut));
    const fin = repaired.finish();
    const repairedKey = fin.captureHands.find((h) => h.seq === capHand.seq)?.key;
    allGuarded = allGuarded && repairedKey === scoringKey(capHand.capGroups);
  }
  return check(
    `[${game.id}] 手里只有残手时不提前收卷：提子行切断期间无答案键，闭合拒绝判分，续读后同键`,
    allGuarded,
    enc(details),
    { cuts: cuts.size, captureSeq: capHand.seq },
  );
}

// 3) 双批阅器（纯函数 gradeAnswer vs 热路径 QuizGrader）逐卷一致。
function verifyGraderParity(quizzes, sheets) {
  const registry = new GraderRegistry();
  const mismatches = [];
  for (const sheet of sheets) {
    const quiz = quizzes.find((q) => q.quizId === sheet.quizId);
    const fast = registry.gradeSheet(quiz, sheet);
    const pure = gradeAnswer(quiz.answerGroups, sheet.markedIdxs);
    if (
      fast.score100 !== pure.score100 ||
      fast.fullMarks !== pure.fullMarks ||
      fast.groupsExact !== pure.groupsExact ||
      enc(numSorted(fast.tp)) !== enc(numSorted(pure.tp)) ||
      enc(numSorted(fast.fp)) !== enc(numSorted(pure.fp)) ||
      enc(numSorted(fast.fn)) !== enc(numSorted(pure.fn))
    ) {
      mismatches.push(sheet.sheetId);
    }
  }
  return check(
    `征答 · 热路径批阅器与纯函数判分在 ${sheets.length} 卷上结论逐卷一致`,
    mismatches.length === 0,
    mismatches.length ? `分歧答卷: ${mismatches.slice(0, 10).join(', ')}` : 'score100/fullMarks/串级全对/tp/fp/fn 全部相同',
    { sheets: sheets.length, mismatches: mismatches.length },
  );
}

// 4) 50 张紧挨活棋答卷：每张含噪卷确有活棋误标，且严格按实际被提棋串计分。
function verifyFiftySheets(quizzes, sheets) {
  const noisy = sheets.filter((s) => s.expect.score100 < 100);
  let liveNoiseOk = 0;
  const failures = [];
  for (const sheet of sheets) {
    const quiz = quizzes.find((q) => q.quizId === sheet.quizId);
    const live = new Set(liveNeighborPoints(quiz));
    const hasLiveFalsePositive = sheet.expect.fp.some((i) => live.has(i));
    if (sheet.expect.score100 < 100) {
      if (hasLiveFalsePositive) liveNoiseOk++;
      else failures.push(`${sheet.sheetId} 缺少活棋误标`);
    }
    // 严格性：任一活棋误标必然落在 fp，绝不可能进 tp。
    const tpSet = new Set(sheet.expect.tp);
    for (const i of sheet.expect.fp) {
      if (live.has(i) && tpSet.has(i)) failures.push(`${sheet.sheetId} 活棋点 ${i} 被误判为标对`);
    }
    // 期望分数必须等于点级 IoU*100。
    const union = new Set([...quiz.answerGroups.flat(), ...sheet.markedIdxs]);
    const expectedScore = Math.round((sheet.expect.tp.length / union.size) * 100);
    if (expectedScore !== sheet.expect.score100) failures.push(`${sheet.sheetId} 分数不符`);
  }
  const fullMarkSheets = sheets.filter((s) => s.expect.fullMarks).length;
  return check(
    `征答 · 50 张紧挨活棋答卷全部含活棋误标且严格按实际被提棋串计分`,
    failures.length === 0 && sheets.length === 50 && noisy.length === liveNoiseOk,
    `答卷=${sheets.length}，含噪卷=${noisy.length}（全部带活棋误标），满分卷=${fullMarkSheets}；失败=${failures.length}`,
    { sheets: sheets.length, noisy: noisy.length, liveNoise: liveNoiseOk, fullMarkSheets },
  );
}

// 5) 旧卷不随题改：修订出题后，已交答卷的冻结答案、分数与重阅结论不变。
function verifyImmutability(quizzes) {
  const first = quizzes[0];
  const registry = new ExamRegistry();
  registry.publishQuestion(first);
  const sheet = registry.submitSheet({
    quizId: first.quizId,
    studentId: 'immutable-student',
    markedIdxs: first.answerGroups.flat().slice(0, Math.max(1, first.answerGroups.flat().length - 1)),
  });
  const before = {
    version: sheet.version,
    key: sheet.frozen.answerKey,
    score100: sheet.result.score100,
    groups: sheet.frozen.answerGroups.map((g) => [...g]),
  };

  // 出题人改题：用一道不同提子手的题修订成新版本。
  const other = quizzes.find((q) => q.answerKey !== first.answerKey) ?? quizzes[1];
  registry.reviseQuestion(first.quizId, {
    ...other,
    title: `${first.title}（已修订）`,
  });
  const current = registry.getQuestion(first.quizId);
  const oldSheet = registry.getSheet(sheet.sheetId);
  const regraded = registry.regrade(sheet.sheetId);

  // 新交一卷应按新版本判；旧卷必须保持旧版本答案与分数。
  const newSheet = registry.submitSheet({
    quizId: first.quizId,
    studentId: 'after-revision',
    markedIdxs: current.answerGroups.flat(),
  });

  const ok =
    current.version === first.version + 1 &&
    oldSheet.version === before.version &&
    oldSheet.frozen.answerKey === before.key &&
    enc(oldSheet.frozen.answerGroups) === enc(before.groups) &&
    oldSheet.result.score100 === before.score100 &&
    regraded.result.score100 === before.score100 &&
    regraded.sameKey &&
    newSheet.version === current.version &&
    newSheet.result.fullMarks === true;
  return check(
    '征答 · 出题人事后改题，已交旧卷的答案快照与得分绝对不变（新版本只影响新卷）',
    ok,
    enc({
      旧卷版本: oldSheet.version,
      当前题版本: current.version,
      旧卷计分键不变: oldSheet.frozen.answerKey === before.key,
      旧卷分数: before.score100,
      重阅分数: regraded.result.score100,
      新卷按新版本满分: newSheet.result.fullMarks,
    }),
  );
}

// 6) 题面截取正确性：题面 = 提子前一手盘面，答案串在题面上都还在盘上，
//    且题面不含提子手落子；回放一手后的移去集合恰好等于答案。
function verifyQuestionShape(quizzes) {
  const failures = [];
  for (const q of quizzes) {
    const answerIdxs = q.answerGroups.flat();
    for (const i of answerIdxs) {
      if (q.questionGrid[i] === 0) failures.push(`${q.quizId}: 答案点 ${i} 在题面上不存在`);
    }
    if (q.nextMoveIdx >= 0 && q.questionGrid[q.nextMoveIdx] !== 0) {
      failures.push(`${q.quizId}: 提子手落点已在题面上`);
    }
    if (q.answerGroups.length === 0) failures.push(`${q.quizId}: 答案为空`);
    if (q.answerKey !== scoringKey(q.answerGroups)) failures.push(`${q.quizId}: 计分键不匹配`);
  }
  return check(
    `征答 · ${quizzes.length} 道题的题面均截在提子前一手，答案棋串在题面存活且计分键自洽`,
    failures.length === 0,
    failures.length ? failures.slice(0, 8).join('；') : '题面网格、提子手落点、答案分组与 answerKey 全部一致',
    { quizzes: quizzes.length },
  );
}

export function verifyQuizFeature({ readText, games }) {
  const checks = [];
  const { quizzes, texts } = buildSampleQuizzes(readText, games);

  for (const game of games) checks.push(...verifyStreamKeys(game, texts[game.id]));
  for (const game of games) checks.push(verifyPartialNoGrade(game, texts[game.id]));
  checks.push(verifyQuestionShape(quizzes));

  const sheets = generateAnswerSheets(quizzes, { count: 50 });
  checks.push(verifyFiftySheets(quizzes, sheets));
  checks.push(verifyGraderParity(quizzes, sheets));
  checks.push(verifyImmutability(quizzes));

  return {
    checks,
    ok: checks.every((c) => c.ok),
    quizzes,
    sheets,
  };
}
