// 征答答案的流式提取：在谱流碎包续送过程中，只从“已经确认提子”的完整
// H 行收集已确认棋串与计分键。
//
// 不变量：
// 1) 只有 StreamReader 提交（收到换行且 seal 校验通过）的 H 行才计入答案；
//    切在双字节坐标、连续提子标记（'+'/';'）或闭合记号中间的残片留在
//    读取器 pending 中，绝不产生答案键，也不允许提前收卷。
// 2) 无论整段读入还是按任意断口打碎续送，得到的已确认棋串分组与计分键
//    都与 parseStream 整谱解析逐字节相同。
// 3) finish() 前若流未闭合（缺 END），complete 为 false，调用方不得判分。

import { StreamReader, parseStream } from '../stream/reader.mjs';
import { canonGroups, scoringKey } from './quiz-core.mjs';

export class QuizKeyExtractor {
  constructor({ branch = 'main' } = {}) {
    this.branch = branch;
    this.captureHands = []; // 已确认提子手：{seq, capGroups(规范化), key}
    this.reader = new StreamReader({
      onCommit: (h) => {
        if (h.branch !== this.branch) return;
        if (h.capGroups && h.capGroups.length > 0) {
          const groups = canonGroups(h.capGroups);
          this.captureHands.push({ seq: h.seq, no: h.no, groups, key: scoringKey(groups) });
        }
      },
    });
  }

  // 续送一个分包（字符串或字节），透传 StreamReader 的提交/残片状态。
  feed(chunk) {
    const r = this.reader.feed(chunk);
    return {
      committed: r.committed.length,
      pendingChars: r.pendingChars,
      confirmedCaptureHands: this.captureHands.length,
      complete: false,
    };
  }

  // 收卷：必须见到 END 闭合记号且 CRC 校验通过，否则拒绝。
  finish() {
    const result = this.reader.finish();
    const complete = !!result.end && !!result.meta;
    return {
      complete,
      handCount: this.reader.handCount,
      end: result.end,
      captureHands: this.captureHands,
    };
  }

  // 取某条已确认提子手的答案键；残手/未提交时返回 null（调用方应等待，不得判分）。
  keyForSeq(seq) {
    const hit = this.captureHands.find((h) => h.seq === seq);
    return hit ? hit.key : null;
  }

  groupsForSeq(seq) {
    const hit = this.captureHands.find((h) => h.seq === seq);
    return hit ? hit.groups.map((g) => [...g]) : null;
  }
}

// 整谱解析参照：与提取器同口径的已确认提子手答案键表。
export function wholeStreamCaptureKeys(text, branch = 'main') {
  const parsed = parseStream(text);
  if (!parsed.end || !parsed.meta) throw new Error('整谱参照失败：流未闭合');
  return parsed.commits
    .filter((h) => h.branch === branch && h.capGroups && h.capGroups.length > 0)
    .map((h) => ({ seq: h.seq, no: h.no, groups: canonGroups(h.capGroups), key: scoringKey(h.capGroups) }));
}
