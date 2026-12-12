// 任意分包边界下的 GQR/1 流式读取器。
//
// 关键不变量：
// 1) 只有收到行结束符 '\n' 的完整行才会被解析/提交；切在坐标、手号或闭合记号
//    中间的残片永远留在 pending 中，绝不触发落子或提子，盘面保持原地。
// 2) 无论整段读入还是按任意字节/字符断口打碎续读，最终提交的手记录序列、
//    被提棋串与确认次序完全一致。
// 3) 提交即按到达顺序回调 onCommit；调用方据此驱动棋盘/谱台。
//
// 热路径：feed 用单调游标在本次累计文本上扫描换行，每行只切出本行区间；
// 一次 feed 结束后仅保留末尾残行（通常不足 200 字符），避免对巨型缓冲
// 反复 slice 余数造成的 O(n²) 拷贝。

import {
  MAGIC,
  CLOSE_MARK,
  StreamFormatError,
  parseHandLine,
  parseHandLineCompact,
  Crc32Sink,
} from './format.mjs';

export class StreamReader {
  constructor({ onCommit = null, strictCrc = true, compact = false, retainCommits = null } = {}) {
    this.onCommit = onCommit;
    this.strictCrc = strictCrc;
    this.compact = compact;
    // 紧凑模式默认不保留富记录（百万手基准只需要回调驱动 VolumeDesk）；
    // 显式传 retainCommits 可覆盖。
    this.retainCommits = retainCommits ?? !compact;
    this.pending = '';
    this.decoder = null;
    this.lineNo = 0;
    this.magicSeen = false;
    this.meta = null;
    this.size = 19;
    this.commits = [];
    this.handCount = 0;
    this.end = null;
    this.crc = new Crc32Sink();
    this.finished = false;
    this.error = null;
    this._newCommits = [];
    // 碎包测试依赖 feed() 返回本次新提交数组；紧凑百万手路径不累积它。
    this.trackNew = !compact;
  }

  _decode(chunk) {
    // 字符串分包直接返回；部分内嵌浏览器（headless-shell）的 TextDecoder
    // 不接受字符串入参，只有真正的字节分包才走解码器。
    if (typeof chunk === 'string') return chunk;
    if (!this.decoder) this.decoder = new TextDecoder('utf-8');
    // 浏览器 fetch().arrayBuffer() 路径可能直接喂 Uint8Array；显式归一到
    // 带偏移与长度的视图，兼容对 BufferSource 校验较严的实现。
    const view = ArrayBuffer.isView(chunk)
      ? new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength)
      : chunk;
    return this.decoder.decode(view, { stream: true });
  }

  // 喂入一个分包（字符串或字节）。返回本次新提交的手记录与当前残片长度。
  feed(chunk) {
    if (this.finished) throw new Error('StreamReader 已 finish，不能继续 feed');
    this._newCommits = [];
    const buf = this.pending + this._decode(chunk);
    let scan = 0;
    let nl;
    while ((nl = buf.indexOf('\n', scan)) !== -1) {
      let line = buf.slice(scan, nl);
      scan = nl + 1;
      if (line.length > 0 && line.charCodeAt(line.length - 1) === 13) line = line.slice(0, -1);
      this.lineNo++;
      this._handleLine(line);
      if (this.error) throw this.error;
    }
    this.pending = buf.slice(scan);
    return {
      committed: this._newCommits,
      pendingChars: this.pending.length,
      pending: this.pending,
    };
  }

  _handleLine(line) {
    if (line.length === 0) return; // 空行忽略（含结尾换行产生的空行）
    const pipeAt = line.indexOf('|');
    const tag = pipeAt === -1 ? line : line.slice(0, pipeAt);

    if (tag === MAGIC || line === MAGIC) {
      if (line !== MAGIC) throw new StreamFormatError('魔数行必须为 GQR1', this.lineNo, line);
      this.magicSeen = true;
      return;
    }
    if (!this.magicSeen) throw new StreamFormatError('缺少 GQR1 魔数', this.lineNo, line);

    if (tag === 'META') {
      const fields = line.split('|');
      const meta = { id: null, size: 19, kind: 'unknown' };
      for (const f of fields.slice(1)) {
        const eq = f.indexOf('=');
        if (eq < 0) throw new StreamFormatError(`META 字段缺少 '=': ${f}`, this.lineNo, line);
        const k = f.slice(0, eq);
        const v = f.slice(eq + 1);
        if (k === 'size') meta.size = Number(v);
        else meta[k] = v;
      }
      if (!Number.isInteger(meta.size) || meta.size < 1) {
        throw new StreamFormatError(`棋盘尺寸非法: ${meta.size}`, this.lineNo, line);
      }
      this.meta = meta;
      this.size = meta.size;
      return;
    }

    if (tag === 'H') {
      const hand = this.compact
        ? parseHandLineCompact(line, this.lineNo, this.size)
        : parseHandLine(line, this.lineNo, this.size);
      const expectedSeq = this.handCount + 1;
      if (hand.seq !== expectedSeq) {
        throw new StreamFormatError(
          `seq 不连续：期望 ${expectedSeq}，收到 ${hand.seq}（碎包/乱序？）`,
          this.lineNo,
          line,
        );
      }
      this.crc.updateHandLine(line);
      this.handCount++;
      if (this.retainCommits) this.commits.push(hand);
      if (this.trackNew) this._newCommits.push(hand);
      if (this.onCommit) this.onCommit(hand, this);
      return;
    }

    if (tag === 'END') {
      const f = line.split('|');
      if (f.length !== 3) throw new StreamFormatError('END 行应为 END|mark|crc', this.lineNo, line);
      const [, mark, crcHex] = f;
      if (mark !== CLOSE_MARK) {
        throw new StreamFormatError(`闭合记号不符: 期望 ${CLOSE_MARK} 实际 ${mark}`, this.lineNo, line);
      }
      const actual = this.crc.hex();
      if (this.strictCrc && crcHex !== actual) {
        throw new StreamFormatError(`流 CRC 不符: 期望 ${crcHex} 实际 ${actual}`, this.lineNo, line);
      }
      this.end = { mark, crc: crcHex, crcActual: actual, crcOk: crcHex === actual };
      return;
    }

    throw new StreamFormatError(`未知行类型: ${tag}`, this.lineNo, line);
  }

  // 结束输入。若末尾有不带换行的残行，尝试作为最后一行处理。
  finish() {
    if (this.finished) return this.result();
    if (this.decoder) {
      const tail = this.decoder.decode();
      if (tail) this.pending += tail;
    }
    if (this.pending.length > 0) {
      let line = this.pending;
      this.pending = '';
      if (line.length > 0 && line.charCodeAt(line.length - 1) === 13) line = line.slice(0, -1);
      this.lineNo++;
      this._handleLine(line);
      if (this.error) throw this.error;
    }
    this.finished = true;
    if (!this.end) {
      this.error = new StreamFormatError('流缺少 END 闭合记号', this.lineNo, '');
      if (this.strictCrc) throw this.error;
    }
    return this.result();
  }

  result() {
    return {
      meta: this.meta,
      commits: this.commits,
      handCount: this.handCount,
      end: this.end,
      complete: !!this.end && !!this.meta,
    };
  }
}

// 整段读入：一次性 feed 全文并 finish。
export function parseStream(text, options = {}) {
  const reader = new StreamReader(options);
  reader.feed(text);
  return reader.finish();
}

// 规范化提交序列，用于“整段 vs 打碎续读”逐手比对。
// 只保留影响落子号、被提棋串与确认次序的字段，raw 行/seal 之外的解析噪音剔除。
export function canonicalCommits(commits) {
  return commits.map((h) => ({
    seq: h.seq,
    branch: h.branch,
    parentSeq: h.parentSeq,
    no: h.no,
    color: h.color,
    coord: h.coord,
    capLabels: h.capLabels,
    capGroups: h.capGroups,
    seal: h.seal,
    confirmOrder: h.events.map((e) =>
      e.type === 'enter'
        ? ['enter', e.coord, e.color]
        : e.type === 'remove-group'
          ? ['remove-group', e.groupIndex, e.coords]
          : ['seal', e.seal],
    ),
  }));
}

// 把文本按给定切分点数组切成多包（切分点为字符偏移）。
export function splitAtOffsets(text, offsets) {
  const sorted = [...new Set(offsets)].filter((o) => o > 0 && o < text.length).sort((a, b) => a - b);
  const chunks = [];
  let start = 0;
  for (const o of sorted) {
    chunks.push(text.slice(start, o));
    start = o;
  }
  chunks.push(text.slice(start));
  return chunks.filter((c) => c.length > 0);
}

// 逐字符碎包（最大程度打碎）。
export function charChunks(text) {
  return Array.from(text);
}
