// 批阅 worker：线程内持有 GraderRegistry 与题快照，主线程只下发题快照一次、
// 之后批量下发薄答卷（quizId/version/markedIdxs），避免重复传输答案数据。

import { parentPort } from 'node:worker_threads';
import { GraderRegistry } from './grader.mjs';

const registry = new GraderRegistry();
const quizCache = new Map(); // quizId@version -> 题快照

parentPort.on('message', (msg) => {
  try {
    if (msg.type === 'prepare') {
      for (const quiz of msg.quizzes) {
        quizCache.set(`${quiz.quizId}@v${quiz.version}`, quiz);
        registry.prepare(quiz);
      }
      parentPort.postMessage({ type: 'ready', id: msg.id });
      return;
    }
    if (msg.type === 'batch') {
      const results = registry.gradeBatch(msg.sheets, (quizId, version) =>
        quizCache.get(`${quizId}@v${version}`) ?? null,
      );
      parentPort.postMessage({ type: 'results', id: msg.id, results });
      return;
    }
    throw new Error(`worker 收到未知消息: ${msg.type}`);
  } catch (e) {
    parentPort.postMessage({ type: 'error', id: msg.id, message: e.message });
  }
});
