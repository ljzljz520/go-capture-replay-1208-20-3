// 浏览器端到端冒烟：用 Playwright + 无头 Chromium 打开接谱台，
// 真实点击/切换/运行浏览器内 112 项自检，核对计数表、分支祖先、实验室、局面征答与性能面板。
//
// 运行（本容器已用 --no-save 安装 playwright 并下载 chromium）：
//   node scripts/ui-smoke.mjs
// 若在其它机器：npm i --no-save playwright && npx playwright install chromium
// 若系统缺少 Chromium 运行库且无 root，可把 deb 解包到本地前缀并设置
// CHROME_LD_PATH 指向其 aarch64-linux-gnu / x86_64-linux-gnu 目录。

import { spawn } from 'node:child_process';
import { existsSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.UI_PORT ?? 8137);
const BASE = process.env.UI_BASE ?? `http://127.0.0.1:${PORT}`;
const CHROME_BIN = process.env.CHROME_BIN
  ?? ['/home/node/.cache/ms-playwright/chromium-1140/chrome-linux/chrome',
      '/root/.cache/ms-playwright/chromium-1140/chrome-linux/chrome']
    .find((p) => existsSync(p))
  ?? null;
const CHROME_LD_PATH = process.env.CHROME_LD_PATH
  ?? (existsSync('/home/node/chrome-deps/root/usr/lib/aarch64-linux-gnu')
    ? '/home/node/chrome-deps/root/usr/lib/aarch64-linux-gnu:/home/node/chrome-deps/root/lib/aarch64-linux-gnu'
    : undefined);

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok: !!ok, detail: String(detail).slice(0, 500) });
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${String(detail).slice(0, 160)}` : ''}`);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitForServer() {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(BASE + '/');
      if (r.ok) return true;
    } catch { /* 等待 */ }
    await sleep(250);
  }
  return false;
}

let serverProc = null;
if (!process.env.UI_BASE) {
  serverProc = spawn(process.execPath, [join(ROOT, 'scripts', 'serve.mjs'), String(PORT)], {
    cwd: ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  serverProc.stdout.on('data', () => {});
  serverProc.stderr.on('data', (d) => console.log('[serve]', String(d).trim()));
}
if (!(await waitForServer())) {
  console.error('静态服务器未就绪');
  process.exit(2);
}

const t0 = performance.now();
let playwright;
try {
  playwright = await import('playwright');
} catch {
  console.error('未安装 playwright：请先 `npm i --no-save playwright && npx playwright install chromium`');
  process.exit(2);
}

const launchOpts = {
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--lang=zh-CN'],
  env: { ...process.env, ...(CHROME_LD_PATH ? { LD_LIBRARY_PATH: CHROME_LD_PATH } : {}) },
};
if (CHROME_BIN) launchOpts.executablePath = CHROME_BIN;
const browser = await playwright.chromium.launch(launchOpts);
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
const consoleErrors = [];
const pageErrors = [];
const failedRequests = [];
page.on('console', (msg) => { if (msg.type() === 'error') consoleErrors.push(msg.text()); });
page.on('pageerror', (err) => pageErrors.push(String(err && err.stack || err)));
page.on('requestfailed', (req) => {
  const u = req.url();
  if (!u.includes('favicon')) failedRequests.push(`${u} :: ${req.failure()?.errorText}`);
});

try {
  await page.goto(BASE + '/', { waitUntil: 'networkidle', timeout: 30000 });
  await page.waitForSelector('#gameSelect option[value="single-capture"]', { state: 'attached', timeout: 15000 });
  await page.waitForFunction(() => document.querySelector('#caT')?.textContent === '1', { timeout: 15000 });
  await sleep(300);

  // ---------- 初始手：单提谱第 1 手 B A19 ----------
  check('首屏加载 4 个样例对局', await page.locator('#gameSelect option').count() === 4);
  check('棋盘 SVG 已渲染棋子', await page.locator('#boardMount svg circle.stone-black, #boardMount svg circle.stone-white').count() >= 1);
  const paintBlack = await page.$eval('#boardMount svg', (svg) => {
    const c = svg.querySelector('circle.stone-black');
    if (!c) return { ok: false, reason: 'no black stone' };
    const raw = c.getAttribute('style') || '';
    const m = /url\(\s*["']?#([^"')]+)["']?\s*\)/.exec(raw);
    if (!m) return { ok: false, reason: '缺少内联渐变填充', fill: raw || getComputedStyle(c).fill };
    return { ok: !!svg.querySelector(`#${CSS.escape(m[1])}`), id: m[1] };
  });
  check('棋子渐变填充挂载到本 SVG 渐变定义（不是空心环）', paintBlack.ok, JSON.stringify(paintBlack));
  check('第 1 手落子前计数 0/0/0/361',
    (await page.textContent('#cbT')) === '0' && (await page.textContent('#cbE')) === '361',
    `cbT=${await page.textContent('#cbT')} cbE=${await page.textContent('#cbE')}`);
  check('第 1 手落子后计数 黑1/白0/合计1/空360',
    (await page.textContent('#caB')) === '1' && (await page.textContent('#caW')) === '0' &&
    (await page.textContent('#caT')) === '1' && (await page.textContent('#caE')) === '360');
  await page.screenshot({ path: join(ROOT, 'reports', 'ui-01-desk-single.png') });

  // ---------- 切到单提 climax：第 5 手 B B18 提 B19 ----------
  await page.click('#moveList .move-item[data-i="4"]');
  await page.waitForFunction(() => document.querySelector('#curCaps .cap-group')?.textContent.includes('B19'), { timeout: 5000 });
  check('切到第 5 手：提子徽章为 B19', (await page.textContent('#curCaps')).includes('B19'));
  check('第 5 手落子前 黑2/白2/合计4',
    (await page.textContent('#cbB')) === '2' && (await page.textContent('#cbW')) === '2' && (await page.textContent('#cbT')) === '4');
  check('第 5 手落子后 黑3/白1/合计4（提 1 子，总数不变）',
    (await page.textContent('#caB')) === '3' && (await page.textContent('#caW')) === '1' && (await page.textContent('#caT')) === '4');
  check('白棋变化 -1 标红', (await page.getAttribute('#cdW', 'class'))?.includes('neg') && (await page.textContent('#cdW')) === '-1');
  check('棋盘显示被提白子虚环', await page.locator('#boardMount svg circle.ghost-ring.w').count() >= 1);
  check('最后一手红色标记存在', await page.locator('#boardMount svg circle.stone-last-ring').count() === 1);

  // 落子前视图：应显示将落点 B18 的虚线环，且计数表不变
  await page.click('#boardModeSeg .seg-btn[data-mode="before"]');
  await page.waitForSelector('#boardMount svg circle.next-ring', { timeout: 5000 });
  check('落子前视图显示将落点提示环', await page.locator('#boardMount svg circle.next-ring').count() === 1);
  check('落子前视图计数表仍直接展示前后两栏', (await page.textContent('#caT')) === '4');
  await page.click('#boardModeSeg .seg-btn[data-mode="after"]');

  // 键盘来回切换
  await page.keyboard.press('ArrowRight');
  await page.waitForFunction(() => document.querySelector('#stepLabel')?.textContent.includes('第 6/10'), { timeout: 5000 });
  check('→ 键切换到第 6 手', (await page.textContent('#stepLabel')).includes('第 6/10'));
  await page.keyboard.press('ArrowLeft');
  await page.waitForFunction(() => document.querySelector('#stepLabel')?.textContent.includes('第 5/10'), { timeout: 5000 });
  check('← 键回到第 5 手', (await page.textContent('#stepLabel')).includes('第 5/10'));

  // 末手 + 手号跳转
  await page.click('#btnLast');
  await page.waitForFunction(() => document.querySelector('#stepLabel')?.textContent.includes('第 10/10'), { timeout: 5000 });
  check('末手按钮到第 10/10', (await page.textContent('#stepLabel')).includes('第 10/10'));
  await page.fill('#jumpNo', '5');
  await page.click('#btnJump');
  await page.waitForFunction(() => document.querySelector('#stepLabel')?.textContent.includes('第 5/10'), { timeout: 5000 });
  check('跳转谱内手号 5 回到提子手', (await page.textContent('#curCaps')).includes('B19'));

  // ---------- 分支同形双旁支 ----------
  await page.selectOption('#gameSelect', 'branch-twins');
  await page.waitForSelector('#branchTabs .branch-tab[data-branch="B"]', { timeout: 5000 });
  await page.waitForFunction(() => document.querySelectorAll('#moveList .move-item').length === 10, { timeout: 5000 });
  check('分支局显示 A/B 旁支标签', await page.locator('#branchTabs .branch-tab').count() === 3);
  check('同形分叉对照卡可见', await page.locator('#branchCard:not([hidden]) .bc-col').count() === 2);

  await page.click('.bc-col[data-branch="B"]');
  await page.waitForFunction(() => document.querySelector('#curCaps .cap-group')?.textContent.replace(/\s/g, '').includes('D1+E1+F1'), { timeout: 5000 });
  check('旁支 B 首手从同形跳出提 D1+E1+F1（3 子串）',
    (await page.textContent('#curCaps')).replace(/\s/g, '').includes('D1+E1+F1'));
  check('旁支 B 首手后计数 黑6/白2/合计8',
    (await page.textContent('#caB')) === '6' && (await page.textContent('#caW')) === '2' && (await page.textContent('#caT')) === '8');
  check('旁支 B 轨手序 = 主线 10 + 旁支 4 = 14', await page.locator('#moveList .move-item').count() === 14);
  await page.screenshot({ path: join(ROOT, 'reports', 'ui-02-branch-B.png') });
  const paintBranch = await page.$eval('#boardMount svg', (svg) => {
    const out = {};
    for (const cls of ['stone-black', 'stone-white']) {
      const c = svg.querySelector(`circle.${cls}`);
      if (!c) { out[cls] = 'missing'; continue; }
      const m = /url\(\s*["']?#([^"')]+)["']?\s*\)/.exec(c.getAttribute('style') || '');
      out[cls] = m && svg.querySelector(`#${CSS.escape(m[1])}`) ? 'gradient-ok' : `bad:${c.getAttribute('style')}`;
    }
    return out;
  });
  check('分支棋盘黑白棋子均正确填充渐变', paintBranch['stone-black'] === 'gradient-ok' && paintBranch['stone-white'] === 'gradient-ok', JSON.stringify(paintBranch));

  await page.click('.bc-col[data-branch="A"]');
  await page.waitForFunction(() => document.querySelector('#curCaps .cap-group')?.textContent.includes('A19'), { timeout: 5000 });
  check('旁支 A 首手从同一棋形跳出仅提 A19', (await page.textContent('#curCaps')).replace(/\s/g, '').includes('A19'));
  check('旁支 A 首手后计数 黑6/白4/合计10（与 B 不同）',
    (await page.textContent('#caB')) === '6' && (await page.textContent('#caW')) === '4' && (await page.textContent('#caT')) === '10');

  // 同手号 11 在两条旁支各指不同 seq；在 B 轨用手号跳转应到 seq15 的三提
  await page.click('#branchTabs .branch-tab[data-branch="B"]');
  await page.waitForFunction(() => document.querySelectorAll('#moveList .move-item').length === 14, { timeout: 5000 });
  await page.fill('#jumpNo', '11');
  await page.click('#btnJump');
  await page.waitForFunction(() => document.querySelector('#curCaps .cap-group')?.textContent.replace(/\s/g, '').includes('D1+E1+F1'), { timeout: 5000 });
  check('B 轨跳转手号 11 命中 B 祖先的三提（非 A 的 A19）',
    (await page.textContent('#handPill')).includes('B') &&
    (await page.textContent('#curCaps')).replace(/\s/g, '').includes('D1+E1+F1'));

  // ---------- 自检面板：40 摆盘 + 浏览器内 112 项 ----------
  await page.click('.tab[data-tab="checks"]');
  await page.waitForSelector('#layoutGrid .layout-card', { timeout: 10000 });
  check('40 处实体摆盘卡片全部渲染（含迷你 SVG）',
    await page.locator('#layoutGrid .layout-card').count() === 40 &&
    await page.locator('#layoutGrid .layout-card svg').count() === 40);
  await page.click('#layoutGrid .layout-card[data-id="L12"]');
  await page.waitForFunction(() => document.querySelector('#layoutDetail')?.textContent.includes('L12'), { timeout: 5000 });
  check('摆盘卡片点击显示明细与探针表', (await page.textContent('#layoutDetail')).includes('T1'));

  await page.click('#btnRunChecks');
  await page.waitForFunction(
    () => document.querySelector('#checksSummary')?.textContent?.includes('112/112') &&
          document.querySelector('#checksSummary')?.textContent?.includes('浏览器实时运行') &&
          document.querySelector('#checksSummary')?.textContent?.includes('1,778'),
    { timeout: 180000 },
  );
  await sleep(500);
  const failRows = await page.locator('#checkGroups .check-row.fail').count();
  check('浏览器内实时运行 runVerification：112/112 通过且无失败行', failRows === 0, `failRows=${failRows}`);
  check('核查汇总动态列出 1,778 个全字符两包切口', (await page.textContent('#checksSummary')).includes('全字符两包切口 1,778 个全部一致'));
  const groupHeaders = await page.locator('.check-group .cg-count').allTextContents();
  const expectedCounts = ['31/31', '40/40', '17/17', '4/4', '20/20'];
  check('五个核查分组计数齐全', groupHeaders.length === 5 && expectedCounts.every((c) => groupHeaders.some((t) => t.trim().startsWith(c))), groupHeaders.join(' | '));
  await page.screenshot({ path: join(ROOT, 'reports', 'ui-03-checks.png'), fullPage: true });

  // ---------- 谱流实验室 ----------
  await page.click('.tab[data-tab="lab"]');
  await page.waitForSelector('#labText', { timeout: 5000 });
  // 当前文本框是 branch-twins 谱（切对局时同步）
  check('实验室文本框已载入分支谱', (await page.inputValue('#labText')).startsWith('GQR1'));
  await page.click('#labCuts');
  await page.waitForFunction(
    () => [...document.querySelectorAll('#labResult .lab-line')].some((l) => l.textContent.includes('全部与整段一致')),
    { timeout: 60000 },
  );
  const labBadAfterCuts = await page.locator('#labResult .lab-line.bad').count();
  check('全断口枚举（含四类记号内部断口）全部一致', labBadAfterCuts === 0, `badLines=${labBadAfterCuts}`);
  check('断口偏移 chips 已渲染', await page.locator('#labResult .break-chip').count() > 100);

  await page.click('#labChar');
  await page.waitForFunction(
    () => {
      const t = document.querySelector('#labResult')?.textContent ?? '';
      return t.includes('逐字符碎包') && t.includes('与整段读入完全一致');
    },
    { timeout: 30000 },
  );
  const charBadLines = await page.locator('#labResult .lab-line.bad').count();
  check('逐字符碎包续读与整段一致', charBadLines === 0, `badLines=${charBadLines}`);

  await page.click('#labHalf');
  await page.waitForFunction(() => document.querySelector('#labResult')?.textContent.includes('守卫结论'), { timeout: 15000 });
  const halfText = await page.textContent('#labResult');
  check('半个坐标守卫通过（残片不解析、盘面冻结、续读一致）', halfText.includes('通过：残片不解析、盘面冻结、续读一致'),
    halfText.match(/守卫结论[^\n]*/)?.[0] ?? '');

  // 固定包长
  await page.fill('#chunkSize', '3');
  await page.click('#labChunk');
  await page.waitForFunction(
    () => [...document.querySelectorAll('#labResult .lab-line.ok')].some((l) => l.textContent.includes('固定包长 3')),
    { timeout: 30000 },
  );
  check('固定 3 字符包长续读一致', true);

  // ---------- 局面征答 ----------
  await page.click('.tab[data-tab="quiz"]');
  await page.waitForFunction(() => document.querySelectorAll('#quizSelect option').length === 4, { timeout: 10000 });
  const quizCount = await page.locator('#quizSelect option').count();
  check('征答下拉列出 4 道提子征答题', quizCount === 4, `quizCount=${quizCount}`);
  await page.waitForSelector('#quizBoardMount svg circle.stone-black, #quizBoardMount svg circle.stone-white', { timeout: 10000 });
  check('征答题面棋盘已渲染', await page.locator('#quizBoardMount svg circle.stone-black').count() >= 1);
  check('题面显示提子手将落点提示环', await page.locator('#quizBoardMount svg circle.next-ring').count() === 1);

  // 首题 single-capture seq5，答案 B19（列 B→x=1，行 19→y=0，idx=1）。
  await page.selectOption('#quizSelect', 'q-single-capture-main-seq5');
  await page.waitForFunction(() => document.querySelector('#quizMeta')?.textContent.includes('seq 5'), { timeout: 5000 });
  // B19: label 列 B -> x=1, 行 19 -> y=0 => idx=1。计算该交点像素并点击。
  const b19Box = await page.evaluate(() => {
    const svg = document.querySelector('#quizBoardMount svg');
    const rect = svg.getBoundingClientRect();
    const VB = 720, MARGIN = 60, SIZE = 19;
    const step = (VB - MARGIN * 2) / (SIZE - 1);
    const x = 1, y = 0; // B19
    const vx = MARGIN + x * step, vy = MARGIN + y * step;
    return { clientX: rect.left + (vx / VB) * rect.width, clientY: rect.top + (vy / VB) * rect.height };
  });
  await page.mouse.click(b19Box.clientX, b19Box.clientY);
  await page.waitForSelector('#quizBoardMount svg circle.quiz-mark', { timeout: 5000 });
  check('点击 B19 后出现征答标注', (await page.locator('#quizMarks').textContent()).includes('B19'));

  await page.click('#btnQuizSubmit');
  await page.waitForSelector('#quizResultCard:not([hidden]) .quiz-score', { timeout: 5000 });
  const perfectText = await page.textContent('#quizResultBody');
  check('全对答卷判 100 分且整题满分', perfectText.includes('100 分') && perfectText.includes('整题满分'), perfectText.slice(0, 80));
  check('满分卷 tp 含 B19 且无 fp/fn', perfectText.includes('B19') && !perfectText.match(/多标（fp）<\/th><td>(?!—)/));
  check('批阅标注为绿色 ok', await page.locator('#quizBoardMount svg circle.quiz-mark-ok').count() === 1);

  // 误标旁边活棋：点 A18（idx=19，题面上是黑棋活子，紧邻答案 B19）。
  const a18Box = await page.evaluate(() => {
    const svg = document.querySelector('#quizBoardMount svg');
    const rect = svg.getBoundingClientRect();
    const VB = 720, MARGIN = 60, SIZE = 19;
    const step = (VB - MARGIN * 2) / (SIZE - 1);
    const x = 0, y = 1; // A18
    const vx = MARGIN + x * step, vy = MARGIN + y * step;
    return { clientX: rect.left + (vx / VB) * rect.width, clientY: rect.top + (vy / VB) * rect.height };
  });
  await page.mouse.click(a18Box.clientX, a18Box.clientY);
  await page.click('#btnQuizSubmit');
  await page.waitForFunction(() => document.querySelector('#quizResultBody')?.textContent.includes('多标（fp）'), { timeout: 5000 });
  const noisyText = await page.textContent('#quizResultBody');
  check('误标紧挨活棋 A18 落入 fp 且分数下降', noisyText.includes('A18') && !noisyText.includes('100 分'), noisyText.slice(0, 100));
  check('fp 明细识别为紧挨活棋误标', noisyText.includes('紧挨活棋误标'));
  check('错误标注显示红色 bad', await page.locator('#quizBoardMount svg circle.quiz-mark-bad').count() >= 1);
  await page.screenshot({ path: join(ROOT, 'reports', 'ui-05-quiz.png') });

  // 实战回看视图。
  await page.click('#quizViewSeg .seg-btn[data-mode="replay"]');
  await page.waitForSelector('#quizBoardMount svg circle.ghost-ring', { timeout: 5000 });
  check('实战回看显示提子后的被提虚环', await page.locator('#quizBoardMount svg circle.ghost-ring').count() >= 1);
  await page.click('#quizViewSeg .seg-btn[data-mode="answer"]');

  // 碎包续送演示。
  await page.click('#btnQuizStreamDemo');
  await page.waitForFunction(
    () => document.querySelector('#quizStreamOut')?.textContent.includes('与题目计分键一致：true'),
    { timeout: 15000 },
  );
  const streamText = await page.textContent('#quizStreamOut');
  check('碎包演示：残手期无键、续读后与题目计分键一致',
    streamText.includes('null（不收卷、不判分）') && streamText.includes('与题目计分键一致：true'));

  // 改题后旧卷冻结：记录当前旧卷分数，改题，确认旧卷条目仍在且版本为 v1。
  const beforeSheets = await page.locator('#quizSheetList .quiz-sheet-item').count();
  await page.click('#btnQuizRevise');
  await page.waitForFunction(() => document.querySelector('#quizVersionPill')?.textContent.includes('v2'), { timeout: 5000 });
  const afterSheets = await page.locator('#quizSheetList .quiz-sheet-item').count();
  const oldEntry = await page.locator('#quizSheetList .quiz-sheet-item').last().textContent();
  check('改题产生 v2 且历史答卷数量不减少', (await page.textContent('#quizVersionPill')).includes('v2') && afterSheets === beforeSheets);
  check('旧卷仍锁定 v1 版本', oldEntry.includes('v1'), oldEntry);

  // ---------- 性能面板 ----------
  await page.click('.tab[data-tab="perf"]');
  await page.waitForSelector('.perf-card .gate-badge.pass', { timeout: 15000 });
  const passBadges = await page.locator('.perf-card .gate-badge.pass').count();
  check('性能面板展示两份报告且双门槛均 PASS', passBadges === 2, `passBadges=${passBadges}`);
  check('性能面板含双核 taskset 环境信息', (await page.textContent('#perfGrid')).includes('Cpus_allowed_list: 0-1'));
  await page.screenshot({ path: join(ROOT, 'reports', 'ui-04-perf.png') });

  // ---------- 控制台健康 ----------
  check('浏览器无未捕获 pageerror', pageErrors.length === 0, pageErrors.slice(0, 3).join(' || '));
  check('无关键资源请求失败', failedRequests.length === 0, failedRequests.slice(0, 3).join(' || '));
  // console.error 可能包含 favicon 之类；列出但不直接判死
  const meaningfulConsoleErrors = consoleErrors.filter((t) => !/favicon|Failed to load resource.*favicon/i.test(t));
  check('浏览器 console 无错误（favicon 除外）', meaningfulConsoleErrors.length === 0, meaningfulConsoleErrors.slice(0, 3).join(' || '));
} catch (e) {
  check('E2E 执行异常', false, e.stack || String(e));
  try { await page.screenshot({ path: join(ROOT, 'reports', 'ui-error.png'), fullPage: true }); } catch {}
} finally {
  const durationMs = performance.now() - t0;
  const ok = results.every((r) => r.ok);
  const report = {
    ok,
    durationMs: Math.round(durationMs),
    browser: CHROME_BIN ? 'playwright-chromium' : 'playwright-default',
    base: BASE,
    totals: { passed: results.filter((r) => r.ok).length, checks: results.length },
    consoleErrors,
    pageErrors,
    failedRequests,
    results,
    generatedAt: new Date().toISOString(),
  };
  mkdirSync(join(ROOT, 'reports'), { recursive: true });
  writeFileSync(join(ROOT, 'reports', 'ui-smoke.json'), JSON.stringify(report, null, 2) + '\n');
  await browser.close();
  if (serverProc) serverProc.kill('SIGTERM');
  console.log('─'.repeat(80));
  console.log(`UI 冒烟：${report.totals.passed}/${report.totals.checks} 通过，耗时 ${(durationMs / 1000).toFixed(1)}s；报告 reports/ui-smoke.json`);
  process.exit(ok ? 0 : 1);
}
