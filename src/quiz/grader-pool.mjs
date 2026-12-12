// 双核批阅线程池：固定 worker 数（默认 2，对应 taskset -c 0,1 的双核量级），
// 题快照只下发一次，答卷按块均分；提供与同程 GraderRegistry 同构的结果。
// 仅 Node 侧使用（依赖 node:worker_threads），浏览器面板走同程批阅。

import { Worker } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import { GraderRegistry } from './grader.mjs';

const WORKER_URL = fileURLToPath(new URL('./grader-worker.mjs', import.meta.url));

let msgSeq = 0;

export class GraderPool {
  constructor({ workers = 2 } = {}) {
    this.size = workers;
    this.workers = [];
    this._pending = new Map();
    for (let i = 0; i < workers; i++) {
      const w = new Worker(WORKER_URL);
      w.on('message', (m) => {
        const p = this._pending.get(m.id);
        if (!p) return;
        this._pending.delete(m.id);
        if (m.type === 'error') p.reject(new Error(m.message));
        else p.resolve(m);
      });
      w.on('error', (e) => {
        for (const [, p] of this._pending) p.reject(e);
        this._pending.clear();
      });
      this.workers.push(w);
    }
    this.local = new GraderRegistry();
  }

  _call(w, msg) {
    const id = ++msgSeq;
    return new Promise((resolve, reject) => {
      this._pending.set(id, { resolve, reject });
      w.postMessage({ ...msg, id });
    });
  }

  // 下发题快照（每个版本仅一次）。
  async prepare(quizzes) {
    await Promise.all(this.workers.map((w) => this._call(w, { type: 'prepare', quizzes })));
    for (const q of quizzes) this.local.prepare(q);
  }

  // 并行批量批阅，保持输入顺序。sheets: [{sheetId, quizId, version, markedIdxs}]
  async gradeBatch(sheets, quizOf) {
    if (this.workers.length === 0 || sheets.length < this.workers.length * 32) {
      return this.local.gradeBatch(sheets, quizOf);
    }
    const chunks = Array.from({ length: this.workers.length }, () => []);
    sheets.forEach((s, i) => chunks[i % this.workers.length].push(s));
    const replies = await Promise.all(
      chunks.filter((c) => c.length > 0).map((w, i) => this._call(this.workers[i], { type: 'batch', sheets: w })),
    );
    // 按 sheetId 回填，恢复原顺序。
    const byId = new Map();
    for (const r of replies) for (const x of r.results) byId.set(x.sheetId, x);
    return sheets.map((s) => byId.get(s.sheetId));
  }

  // 同程批阅（无 worker 开销的小批量/浏览器同构路径）。
  gradeLocal(sheets, quizOf) {
    return this.local.gradeBatch(sheets, quizOf);
  }

  async terminate() {
    await Promise.all(this.workers.map((w) => w.terminate()));
    this.workers = [];
  }
}
