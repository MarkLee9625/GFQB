// 用 Chrome CDP（DevTools 协议）把打印专用版 HTML 打成 PDF，替代 `--print-to-pdf` CLI。
//
// 为什么需要它：打印专用版 HTML 里的目录页码估算脚本是异步的（等字体/图片就绪后两帧才跑），
// CLI 的 --print-to-pdf 可能在脚本跑完前就截了 PDF，导致目录页码是预填的旧值。
// 这里通过 Runtime.evaluate 轮询等待页面里的信号（默认约定 window.__swsPageMap）后才打印。
//
// 用法:
//   node print-pdf-cdp.mjs <input.html> <output.pdf> [--wait-js "window.__swsPageMap"] [--timeout 60000]
//
// 参数:
//   <input.html>   打印专用版 HTML
//   <output.pdf>   输出 PDF（父目录不存在会自动创建）
//   --wait-js      Runtime.evaluate 轮询的表达式，为真即开印；默认 window.__swsPageMap
//   --timeout      等待页面的上限毫秒数（默认 60000）；超时仍会打印 PDF，但退出码为 1
//
// 退出码: 0 成功；1 运行失败 / 等待超时（超时仍会尽力产出 PDF）；2 用法或输入错误。
//
// 设计要点:
//   - 不装任何依赖：用 Node 22+ 自带的全局 fetch / WebSocket。
//   - 随机空闲端口 + 一次性 user-data-dir（临时目录），避免与用户已开的 Chrome 冲突。
//   - 打印完成后 child.kill() 并等待退出；Windows 下再用 taskkill /T /F 清掉整棵进程树，
//     最后删除临时 profile，确保不遗留 chrome.exe。
//   - 若 HTML 源码里根本不含 wait-js 引用的全局变量（旧版导出没有异步分页脚本），
//     直接跳过等待并退出码 0，避免无意义地干等超时。
//
// 端口分配 / 连接写法参考 scripts/read-verify/v2e2e/run.mjs 的 cdpOpen()（本机已跑通）。
import { spawn, spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';

const DEFAULT_WAIT_JS = 'window.__swsPageMap';
const DEFAULT_TIMEOUT_MS = 60000;
const CONNECT_TIMEOUT_MS = 30000;
const PRINT_TIMEOUT_MS = 300000; // 40MB 页面 printToPDF 可能要一两分钟，给足余量

const CANDIDATES = [
  process.env.CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].filter(Boolean);

const USAGE =
  '用法: node print-pdf-cdp.mjs <input.html> <output.pdf> ' +
  '[--wait-js "window.__swsPageMap"] [--timeout 60000]';

function resolveBrowser() {
  for (const candidate of CANDIDATES) {
    try {
      if (candidate && fs.existsSync(candidate)) return candidate;
    } catch {
      /* ignore */
    }
  }
  throw new Error('未找到 Chrome/Edge，可用 CHROME_PATH 环境变量指定');
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// 向系统要一个空闲端口：监听 0 让内核分配，拿到后立刻关掉。
function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

async function fetchJson(url, timeoutMs = 3000) {
  const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

// 等 Chrome 的调试端口就绪；子进程提前退出时立刻报错，不空等。
async function waitForChrome(child, port, stderrRef) {
  const deadline = Date.now() + CONNECT_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`Chrome 提前退出（exit ${child.exitCode}）：${stderrRef.text.slice(-800)}`);
    }
    try {
      return await fetchJson(`http://127.0.0.1:${port}/json/version`);
    } catch {
      await sleep(300);
    }
  }
  throw new Error(`等待 Chrome 调试端口 ${port} 超时：${stderrRef.text.slice(-800)}`);
}

async function getPageWebSocketUrl(port) {
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    try {
      const targets = await fetchJson(`http://127.0.0.1:${port}/json/list`);
      const page = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
      if (page) return page.webSocketDebuggerUrl;
    } catch {
      /* retry */
    }
    await sleep(200);
  }
  throw new Error('Chrome 里没有可用的 page target');
}

function connectWebSocket(url) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url); // Node 22+ 全局 WebSocket（undici），无需 ws 依赖
    const timer = setTimeout(() => reject(new Error('WebSocket 连接超时')), 10000);
    socket.addEventListener('open', () => {
      clearTimeout(timer);
      resolve(socket);
    }, { once: true });
    socket.addEventListener('error', () => {
      clearTimeout(timer);
      reject(new Error('WebSocket 连接失败'));
    }, { once: true });
  });
}

// 最简 CDP 客户端：id → Promise，事件只收集不处理。
function createCdpClient(socket) {
  let seq = 0;
  const pending = new Map();
  const events = [];

  socket.addEventListener('message', (event) => {
    let message;
    try {
      message = JSON.parse(String(event.data));
    } catch {
      return;
    }
    if (message.id && pending.has(message.id)) {
      const entry = pending.get(message.id);
      pending.delete(message.id);
      clearTimeout(entry.timer);
      if (message.error) {
        entry.reject(new Error(`${message.error.message || 'CDP 错误'}${message.error.data ? ` (${message.error.data})` : ''}`));
      } else {
        entry.resolve(message.result || {});
      }
      return;
    }
    if (message.method) {
      events.push(message);
      if (events.length > 200) events.shift();
    }
  });

  const rpc = (method, params = {}, timeoutMs = 30000) => new Promise((resolve, reject) => {
    const id = ++seq;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`CDP 调用超时: ${method}（${timeoutMs}ms）`));
    }, timeoutMs);
    pending.set(id, { resolve, reject, timer });
    try {
      socket.send(JSON.stringify({ id, method, params }));
    } catch (error) {
      pending.delete(id);
      clearTimeout(timer);
      reject(error);
    }
  });

  const evaluate = async (expression, timeoutMs = 20000) => {
    const result = await rpc('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: false }, timeoutMs);
    if (result.exceptionDetails) {
      const detail = result.exceptionDetails.exception?.description
        || result.exceptionDetails.text
        || 'Runtime.evaluate 异常';
      throw new Error(String(detail).slice(0, 400));
    }
    return result.result ? result.result.value : undefined;
  };

  return { rpc, evaluate, events };
}

function sameFileUrl(a, b) {
  if (a === b) return true;
  try {
    return decodeURIComponent(a) === decodeURIComponent(b);
  } catch {
    return false;
  }
}

// 从 wait-js 表达式里挑出它依赖的全局变量名；用来判断旧版 HTML 是否根本不会设置它。
function extractGlobalNames(expression) {
  const names = new Set();
  for (const match of expression.matchAll(/\b(?:window|globalThis|self)\.([A-Za-z_$][\w$]*)/g)) {
    names.add(match[1]);
  }
  for (const match of expression.matchAll(/\b(__[A-Za-z_$][\w$]*)\b/g)) {
    names.add(match[1]);
  }
  return [...names];
}

// 如果 wait-js 只依赖 HTML 源码里压根不存在的全局变量，那等待一定超时，直接跳过。
function shouldSkipWait(expression, htmlBuffer) {
  const names = extractGlobalNames(expression);
  if (names.length === 0) return { skip: false, names };
  const missing = names.filter((name) => !htmlBuffer.includes(name));
  if (missing.length === names.length) return { skip: true, names, missing };
  return { skip: false, names, missing };
}

async function stopChrome(child) {
  if (!child || child.exitCode !== null) return;
  try {
    child.kill();
  } catch {
    /* ignore */
  }
  const exited = await waitForExit(child, 3000);
  if (exited) return;
  // Windows 下 chrome.exe 会派生 GPU/renderer 子进程，必须按进程树强杀。
  if (process.platform === 'win32') {
    try {
      spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    } catch {
      /* ignore */
    }
  } else {
    try {
      child.kill('SIGKILL');
    } catch {
      /* ignore */
    }
  }
  await waitForExit(child, 5000);
}

function waitForExit(child, timeoutMs) {
  if (child.exitCode !== null) return Promise.resolve(true);
  return new Promise((resolve) => {
    const onExit = () => {
      clearTimeout(timer);
      resolve(true);
    };
    const timer = setTimeout(() => {
      child.removeListener('exit', onExit);
      resolve(false);
    }, timeoutMs);
    child.once('exit', onExit);
  });
}

async function removeProfile(profileDir) {
  for (let i = 0; i < 6; i++) {
    try {
      fs.rmSync(profileDir, { recursive: true, force: true });
      return true;
    } catch {
      await sleep(300);
    }
  }
  return false;
}

function buildProbeExpression(waitExpr) {
  // 包一层 try/catch：页面还没加载完时表达式抛错只算“未就绪”，不打断轮询。
  return '(() => { try { return {' +
    'href: String(location.href),' +
    'ready: String(document.readyState),' +
    'ok: !!(' + waitExpr + '),' +
    'err: "",' +
    'title: String(document.title || ""),' +
    'toc: document.querySelectorAll(".toc-item").length' +
    '}; } catch (e) { return {' +
    'href: String(location.href), ready: String(document.readyState), ok: false,' +
    'err: String((e && e.message) || e), title: String(document.title || ""), toc: -1' +
    '}; } })()';
}

async function collectDiagnostics(evaluate) {
  const out = {};
  try {
    out.globals = await evaluate('Object.keys(window).filter(k => k.startsWith("__")).slice(0, 20)', 5000);
    out.firstTocPages = await evaluate(
      '[...document.querySelectorAll(".toc-page-number")].slice(0, 8).map(e => e.textContent)', 5000
    );
  } catch {
    /* 诊断失败不影响主流程 */
  }
  return out;
}

let activeChild = null;
process.on('SIGINT', () => {
  if (activeChild && activeChild.exitCode === null) {
    try {
      if (process.platform === 'win32') {
        spawnSync('taskkill', ['/PID', String(activeChild.pid), '/T', '/F'], { stdio: 'ignore' });
      } else {
        activeChild.kill('SIGKILL');
      }
    } catch {
      /* ignore */
    }
  }
  process.exit(130);
});

async function main() {
  let parsed;
  try {
    parsed = parseArgs({
      args: process.argv.slice(2),
      allowPositionals: true,
      options: {
        'wait-js': { type: 'string' },
        timeout: { type: 'string' },
        help: { type: 'boolean', short: 'h' },
      },
    });
  } catch (error) {
    console.error(`[print-pdf-cdp] 参数错误: ${error.message}\n${USAGE}`);
    return 2;
  }
  const { values, positionals } = parsed;
  if (values.help) {
    console.log(USAGE);
    return 0;
  }
  if (positionals.length !== 2) {
    console.error(`[print-pdf-cdp] 需要 2 个位置参数\n${USAGE}`);
    return 2;
  }

  const inputAbs = path.resolve(positionals[0]);
  const outputAbs = path.resolve(positionals[1]);
  if (!fs.existsSync(inputAbs)) {
    console.error(`[print-pdf-cdp] 输入不存在: ${inputAbs}`);
    return 2;
  }
  const waitExpr = (values['wait-js'] ?? DEFAULT_WAIT_JS).trim();
  if (!waitExpr) {
    console.error('[print-pdf-cdp] --wait-js 不能为空字符串（不需要等待请用 --wait-js "true"）');
    return 2;
  }
  const timeoutMs = values.timeout === undefined ? DEFAULT_TIMEOUT_MS : Number(values.timeout);
  if (!Number.isFinite(timeoutMs) || timeoutMs < 1000) {
    console.error('[print-pdf-cdp] --timeout 必须是 >= 1000 的毫秒数');
    return 2;
  }

  fs.mkdirSync(path.dirname(outputAbs), { recursive: true });

  const browser = resolveBrowser();
  const htmlBuffer = fs.readFileSync(inputAbs); // 只用来做静态判断，40MB 也只是一次顺序读
  const skipInfo = shouldSkipWait(waitExpr, htmlBuffer);
  const fileUrl = pathToFileURL(inputAbs).href;
  console.log(`[print-pdf-cdp] 浏览器: ${browser}`);
  console.log(`[print-pdf-cdp] 输入: ${inputAbs}（${(htmlBuffer.length / 1048576).toFixed(1)}MB）`);
  if (skipInfo.skip) {
    console.log(`[print-pdf-cdp] 输入 HTML 不含 ${skipInfo.missing.join('、')}（旧版导出，没有异步分页脚本），跳过等待`);
  } else {
    console.log(`[print-pdf-cdp] 等待条件: ${waitExpr}（上限 ${timeoutMs}ms）`);
  }

  const port = await getFreePort();
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sws-print-cdp-'));
  const stderrRef = { text: '' };
  const startedAt = Date.now();
  let child = null;
  let socket = null;
  let exitCode = 0;

  try {
    child = spawn(browser, [
      '--headless=new',
      '--disable-gpu',
      '--disable-extensions',
      '--no-first-run',
      '--no-default-browser-check',
      '--log-level=3',
      `--remote-debugging-port=${port}`,
      '--remote-allow-origins=*',
      `--user-data-dir=${profileDir}`,
      'about:blank',
    ], { stdio: ['ignore', 'ignore', 'pipe'] });
    activeChild = child;
    child.stderr.on('data', (chunk) => {
      stderrRef.text = (stderrRef.text + chunk.toString('utf8')).slice(-8000);
    });

    const versionInfo = await waitForChrome(child, port, stderrRef);
    console.log(`[print-pdf-cdp] ${versionInfo.Browser || 'Chrome'}，调试端口 ${port}`);
    const wsUrl = await getPageWebSocketUrl(port);
    socket = await connectWebSocket(wsUrl);
    console.log('[print-pdf-cdp] CDP 已连接（page target WebSocket）');

    const { rpc, evaluate, events } = createCdpClient(socket);
    await rpc('Page.enable', {});
    await rpc('Runtime.enable', {});

    const nav = await rpc('Page.navigate', { url: fileUrl }, 60000);
    if (nav.errorText) {
      throw new Error(`页面加载失败: ${nav.errorText}`);
    }

    // ---- 轮询页面就绪 ----
    const probeExpression = buildProbeExpression(waitExpr);
    const deadline = Date.now() + timeoutMs;
    let lastState = null;
    let readyOk = false;   // 只有真的满足条件才置真，不能靠超时后猜
    let timedOut = false;
    let syntaxError = null;
    while (Date.now() < deadline) {
      let state;
      try {
        state = await evaluate(probeExpression, 20000);
      } catch (error) {
        if (/SyntaxError|Invalid or unexpected token|Unexpected token/i.test(error.message)) {
          syntaxError = error.message;
          break; // 表达式本身写错了，重试没有意义
        }
        await sleep(500); // 导航期间执行上下文销毁 / 渲染进程忙：稍后重试
        continue;
      }
      if (state) {
        lastState = state;
        const atTarget = sameFileUrl(state.href, fileUrl) || state.href.startsWith(fileUrl);
        // 旧版 HTML 无异步分页脚本 / --wait-js "true" 时，只等页面 load 完成；
        // 正常情况等 wait-js 表达式为真（此时页面通常也已不是 loading）。
        const need = (skipInfo.skip || waitExpr === 'true')
          ? state.ready === 'complete'
          : (state.ok && state.ready !== 'loading');
        if (atTarget && need) {
          readyOk = true;
          break;
        }
      }
      await sleep(300);
    }
    if (syntaxError) throw new Error(`--wait-js 表达式有语法错误: ${syntaxError}`);
    if (!readyOk) {
      timedOut = true;
      const atTarget = lastState
        && (sameFileUrl(lastState.href, fileUrl) || lastState.href.startsWith(fileUrl));
      if (!atTarget) {
        console.error(`[print-pdf-cdp] [WARN] 等待页面导航超时（${timeoutMs}ms），当前 href=${lastState ? lastState.href : '未知'}`);
      } else {
        console.error(`[print-pdf-cdp] [WARN] 等待 --wait-js 超时（${timeoutMs}ms）：${waitExpr}`);
      }
      if (lastState) {
        console.error(`[print-pdf-cdp] 页面状态: ready=${lastState.ready} toc-item=${lastState.toc} title=${lastState.title}`);
        if (lastState.err) console.error(`[print-pdf-cdp] 表达式报错: ${lastState.err}`);
      }
      const diagnostics = await collectDiagnostics(evaluate);
      if (diagnostics.globals) console.error(`[print-pdf-cdp] 页面上的 __ 全局变量: ${JSON.stringify(diagnostics.globals)}`);
      if (diagnostics.firstTocPages) console.error(`[print-pdf-cdp] 目录前几个页码: ${JSON.stringify(diagnostics.firstTocPages)}`);
      const pageErrors = events
        .filter((m) => m.method === 'Runtime.exceptionThrown' || (m.method === 'Runtime.consoleAPICalled' && m.params?.type === 'error'))
        .slice(-3)
        .map((m) => (m.method === 'Runtime.exceptionThrown'
          ? String(m.params?.exceptionDetails?.exception?.description || m.params?.exceptionDetails?.text || '')
          : (m.params?.args || []).map((a) => String(a?.value ?? a?.description ?? '')).join(' ')));
      if (pageErrors.length) console.error(`[print-pdf-cdp] 页面错误: ${pageErrors.join(' | ').slice(0, 800)}`);
      console.error('[print-pdf-cdp] 仍会打印当前状态的 PDF，便于事后看图；退出码 1');
      exitCode = 1;
    } else {
      console.log(`[print-pdf-cdp] 页面就绪: ready=${lastState.ready} toc-item=${lastState.toc}（${Date.now() - startedAt}ms）`);
    }

    // 给字体栅格化/重排留一点稳定时间
    await sleep(150);

    // 落一份「目录页码快照」（与即将打印的 DOM 同状态），后续可用 toc-accuracy.py
    // 直接核对目录页码与 PDF 实际页，不必再开浏览器。
    try {
      const snapshot = await evaluate(
        'JSON.stringify({' +
        'pageMap: window.__swsPageMap || null,' +
        'totalPages: window.__swsTotalPages || null,' +
        'items: Array.prototype.map.call(' +
        'document.querySelectorAll(".toc-item[data-target-id]"), function (li) {' +
        'var n = li.querySelector(".toc-page-number");' +
        'var t = li.querySelector(".toc-title");' +
        'return [li.getAttribute("data-target-id"), t ? t.textContent.trim() : "", n ? n.textContent.trim() : null];' +
        '})' +
        '})',
        20000
      );
      if (snapshot) {
        const mapPath = outputAbs + '.toc.json';
        fs.writeFileSync(mapPath, snapshot, 'utf-8');
        console.log(`[print-pdf-cdp] 目录页码快照 -> ${mapPath}`);
      }
    } catch (error) {
      console.warn(`[print-pdf-cdp] [WARN] 目录页码快照失败（不影响打印）: ${error.message}`);
    }

    // ---- 打印 ----
    console.log('[print-pdf-cdp] 调用 Page.printToPDF（大页面可能需要 1~2 分钟）...');
    const pdf = await rpc('Page.printToPDF', {
      printBackground: true,
      preferCSSPageSize: true,
      displayHeaderFooter: false,
    }, PRINT_TIMEOUT_MS);
    if (!pdf || typeof pdf.data !== 'string' || pdf.data.length === 0) {
      throw new Error('Page.printToPDF 没有返回数据');
    }
    const buffer = Buffer.from(pdf.data, 'base64');
    if (buffer.subarray(0, 5).toString('latin1') !== '%PDF-') {
      throw new Error(`输出不是合法 PDF（文件头: ${buffer.subarray(0, 16).toString('latin1')}）`);
    }
    fs.writeFileSync(outputAbs, buffer);
    const seconds = ((Date.now() - startedAt) / 1000).toFixed(1);
    console.log(`[print-pdf-cdp] OK ${(buffer.length / 1048576).toFixed(2)}MB -> ${outputAbs}（耗时 ${seconds}s）`);
    if (timedOut) {
      console.error('[print-pdf-cdp] [WARN] PDF 是在等待超时后打印的，目录页码可能未校准');
    }
    return exitCode;
  } catch (error) {
    console.error(`[print-pdf-cdp] 失败: ${error.message}`);
    if (stderrRef.text) console.error(`[print-pdf-cdp] Chrome stderr（尾部）: ${stderrRef.text.slice(-1200)}`);
    return 1;
  } finally {
    if (socket) {
      try {
        socket.close();
      } catch {
        /* ignore */
      }
    }
    await stopChrome(child);
    activeChild = null;
    const removed = await removeProfile(profileDir);
    if (!removed) {
      console.error(`[print-pdf-cdp] [WARN] 临时 profile 未能删除（可忽略）: ${profileDir}`);
    }
  }
}

main().then((code) => process.exit(code)).catch((error) => {
  console.error(`[print-pdf-cdp] 未捕获异常: ${error && error.stack ? error.stack : error}`);
  process.exit(1);
});
