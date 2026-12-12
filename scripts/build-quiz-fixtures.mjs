// 生成局面征答夹具：
//   data/records/quiz-bank.json    题面快照 + 已确认答案（取自整谱提子手）
//   data/records/quiz-sheets.json  50 张紧挨活棋的答卷与独立 oracle 期望
// 运行：node scripts/build-quiz-fixtures.mjs
import { writeFileSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { parseStream } from '../src/stream/reader.mjs';
import { TreeDesk } from '../src/desk/timeline.mjs';
import { buildQuizFromParsed } from '../src/quiz/quiz-core.mjs';
import { idxToLabel } from '../src/go/coord.mjs';
import { generateAnswerSheets, liveNeighborPoints } from '../src/quiz/sheet-gen.mjs';
import { SAMPLE_GAMES } from '../src/fixtures/author.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const REC_DIR = join(ROOT, 'data', 'records');
mkdirSync(REC_DIR, { recursive: true });

const quizzes = [];
for (const game of SAMPLE_GAMES) {
  const text = readFileSync(join(REC_DIR, game.file), 'utf8');
  const parsed = parseStream(text);
  const desk = new TreeDesk(parsed.meta);
  desk.addAll(parsed.commits);
  for (const h of parsed.commits.filter((x) => x.capGroups && x.capGroups.length > 0)) {
    const quizId = `q-${game.id}-${h.branch}-seq${h.seq}`;
    const quiz = buildQuizFromParsed(parsed, {
      captureSeq: h.seq,
      branch: h.branch,
      quizId,
      title: `${game.title} → ${h.branch} seq=${h.seq} 提子征答`,
      desk,
    });
    quizzes.push(quiz);
  }
}

// 题库存可读标签与紧凑网格，浏览器/Node 都能直接还原。
const bank = {
  generatedBy: 'scripts/build-quiz-fixtures.mjs',
  quizzes: quizzes.map((q) => ({
    quizId: q.quizId,
    version: q.version,
    title: q.title,
    gameId: q.gameId,
    size: q.size,
    branch: q.branch,
    captureSeq: q.captureSeq,
    captureNo: q.captureNo,
    captureCoord: q.captureCoord,
    captureColor: q.captureColor,
    parentSeq: q.parentSeq,
    parentNo: q.parentNo,
    nextMoveIdx: q.nextMoveIdx,
    questionGrid: Array.from(q.questionGrid),
    answerGroups: q.answerGroups.map((g) => [...g]),
    answerLabels: q.answerLabels.map((g) => [...g]),
    answerKey: q.answerKey,
    answerSeals: q.answerSeals,
    liveNeighborIdxs: liveNeighborPoints(q),
    liveNeighborLabels: liveNeighborPoints(q).map((i) => idxToLabel(i, q.size)),
  })),
};

const sheets = generateAnswerSheets(quizzes, { count: 50 });
const sheetFile = {
  generatedBy: 'scripts/build-quiz-fixtures.mjs',
  count: sheets.length,
  sheets: sheets.map((s) => ({
    ...s,
    markedLabels: s.markedIdxs.map((i) => idxToLabel(i, quizzes.find((q) => q.quizId === s.quizId).size)),
  })),
};

writeFileSync(join(REC_DIR, 'quiz-bank.json'), JSON.stringify(bank, null, 2) + '\n', 'utf8');
writeFileSync(join(REC_DIR, 'quiz-sheets.json'), JSON.stringify(sheetFile, null, 2) + '\n', 'utf8');

const fullMarks = sheets.filter((s) => s.expect.fullMarks).length;
console.log('征答夹具生成完成：');
console.log(`  quiz-bank.json    ${quizzes.length} 道征答题（题面截于提子前一手，答案取自已确认提子手）`);
for (const q of bank.quizzes) {
  console.log(`    · ${q.quizId.padEnd(28)} 答案 ${q.answerLabels.map((g) => g.join('+')).join('；')}（键 ${q.answerKey.slice(0, 24)}…）`);
}
console.log(`  quiz-sheets.json  ${sheets.length} 张答卷（满分 ${fullMarks} 张，其余每张含紧挨活棋误标）`);
