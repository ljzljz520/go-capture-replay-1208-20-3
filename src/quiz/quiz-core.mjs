// 局面征答核心：出题、判分键规范化与严格判分。
//
// 玩法：出题人在某条已确认提子手（captureSeq）的“前一手”盘面截出题面，
// 学员在盘上标出接下来会被吃掉的棋串；判分答案只取自谱流中已经确认提子的
// 那一手（H 行 capSpec 解析出的 capGroups），不依赖学员侧再推一遍规则。
//
// 本模块不引用 node:*，Node 脚本与浏览器面板共用同一份实现。

import { idxToLabel } from '../go/coord.mjs';

// 棋串规范化：组内 idx 升序，组间按首点 idx 升序。
// 计分键是内容敏感的——任何解析/续读路径只要得到相同的已确认棋串集合，
// 就必须产生完全相同的键。
export function canonGroups(groups) {
  return groups
    .map((g) => [...new Set(g)].sort((a, b) => a - b))
    .filter((g) => g.length > 0)
    .sort((a, b) => a[0] - b[0]);
}

export function canonGroupsToLabels(groups, size) {
  return canonGroups(groups).map((g) => g.map((i) => idxToLabel(i, size)));
}

// 计分键：规范化棋串的确定性 JSON。整谱解析与任意碎包续读产出的键逐字节一致。
export function scoringKey(groups) {
  return JSON.stringify(canonGroups(groups));
}

export function flattenGroups(groups) {
  const out = [];
  for (const g of groups) for (const i of g) out.push(i);
  return out;
}

// 严格判分：答案事实 = 已确认提子手的被提棋串（点集合 + 棋串分组）。
//
// 返回：
//   score        点级 IoU（交/并），0..1，空题对空答案才为 1
//   score100     百分制取整（四舍五入）
//   tp/fp/fn     标对/多标/漏标的点（均升序）
//   groupsTotal  答案棋串数
//   groupsExact  被整串标全且未混入串外点的棋串数（串级全对才计数）
//   fullMarks    是否整题满分：点集合与分组同时完全正确
//   groupDetails 每串 {group, marked, exact, missing}
export function gradeAnswer(answerGroups, markedIdxs) {
  const groups = canonGroups(answerGroups);
  const marked = [...new Set(markedIdxs)].sort((a, b) => a - b);

  const answerSet = new Set();
  for (const g of groups) for (const i of g) answerSet.add(i);
  const markedSet = new Set(marked);

  const tp = [];
  const fp = [];
  const fn = [];
  for (const i of marked) (answerSet.has(i) ? tp : fp).push(i);
  for (const i of answerSet) if (!markedSet.has(i)) fn.push(i);
  tp.sort((a, b) => a - b);
  fn.sort((a, b) => a - b);

  const groupDetails = groups.map((g) => {
    const gset = new Set(g);
    const hit = marked.filter((i) => gset.has(i));
    const extra = hit.length !== g.length ? g.filter((i) => !markedSet.has(i)) : [];
    return {
      group: [...g],
      marked: hit,
      exact: hit.length === g.length,
      missing: extra,
    };
  });
  const groupsExact = groupDetails.filter((d) => d.exact).length;

  const union = new Set(answerSet);
  for (const i of marked) union.add(i);
  const score = union.size === 0 ? 1 : tp.length / union.size;

  // 整题满分：每个点标对，且每个棋串作为一个整体被完整标出（不多不少）。
  const fullMarks =
    fp.length === 0 && fn.length === 0 && groups.every((g) => groupDetails.find((d) => d.group[0] === g[0]).exact);

  return {
    score,
    score100: Math.round(score * 100),
    tp,
    fp,
    fn,
    groupsTotal: groups.length,
    groupsExact,
    fullMarks,
    groupDetails,
  };
}

// 从一次完整谱流解析结果（parseStream 的 result）构造征答题。
// parsed 必须包含闭合 END（complete），captureHand 必须是已确认的提子手。
// 题面盘面 = captureSeq 父手落子后的盘面（即提子手的“前一手”）。
export function buildQuizFromParsed(parsed, { captureSeq, quizId, title, branch = 'main', desk }) {
  if (!parsed?.end || !parsed.meta) {
    throw new Error('出题失败：谱流尚未完整闭合，残手阶段不能提前截题');
  }
  const hand = parsed.commits.find((h) => h.seq === captureSeq && h.branch === branch);
  if (!hand) throw new Error(`出题失败：找不到 ${branch} 轨 seq=${captureSeq} 的手记录`);
  if (!hand.capGroups || hand.capGroups.length === 0) {
    throw new Error(`出题失败：seq=${captureSeq} 不是已确认提子手，无 capSpec 提串可作答案`);
  }
  if (!desk) throw new Error('出题失败：需要已吃完整谱的谱树 desk 以截取题面盘面');

  const node = desk.get(hand.seq);
  const parentNode = hand.parentSeq === 0 ? null : desk.nodes.get(hand.parentSeq);
  if (!parentNode) throw new Error(`出题失败：提子手 seq=${captureSeq} 缺少父手，无法截取前一手题面`);

  const groups = canonGroups(hand.capGroups);
  const size = parsed.meta.size;
  const frozen = {
    quizId,
    version: 1,
    title: title ?? `${parsed.meta.id} · seq${captureSeq} 提子征答`,
    gameId: parsed.meta.id,
    size,
    branch,
    captureSeq: hand.seq,
    captureNo: hand.no,
    captureCoord: hand.coord,
    captureColor: hand.color,
    parentSeq: hand.parentSeq,
    parentNo: parentNode.no,
    questionGrid: parentNode.board.snapshot(),
    nextMoveIdx: hand.coordIdx,
    answerGroups: groups,
    answerLabels: canonGroupsToLabels(groups, size),
    answerKey: scoringKey(groups),
    answerSeals: { hand: hand.seal, stream: parsed.end.crc },
    createdAt: new Date(0).toISOString(),
  };
  return frozen;
}
