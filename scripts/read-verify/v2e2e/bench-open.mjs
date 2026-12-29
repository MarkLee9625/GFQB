// 打开速度对照：同内容 v1 整包 vs v2 分块，headless 同口径测量。
// 指标：骨架出现时间（__T0 起，侧边栏列表出现）、当时 JS 堆、静置 10s 后堆。
// 用法: node scripts/read-verify/v2e2e/bench-open.mjs <v1.html> <v2.html>
import { spawn } from 'node:child_process';
import * as path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TMP = path.join(HERE, '.tmp');
const [V1HTML, V2HTML] = process.argv.slice(2);
if (!V1HTML || !V2HTML) {
  console.error('用法: node bench-open.mjs <v1.html> <v2.html>');
  process.exit(2);
}
const BROWSER = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';

async function measure(file, port, label) {
  const profile = path.join(TMP, `bench-${Date.now()}-${port}`);
  const child = spawn(
    BROWSER,
    [
      '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
      '--log-level=3', `--remote-debugging-port=${port}`, '--remote-allow-origins=*',
      `--user-data-dir=${profile}`, 'about:blank',
    ],
    { stdio: 'ignore' }
  );
  try {
    let wsUrl = '';
    for (let i = 0; i < 60 && !wsUrl; i++) {
      try {
        const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
        wsUrl = ((targets.find((t) => t.type === 'page') || {}).webSocketDebuggerUrl) || '';
      } catch { /* retry */ }
      if (!wsUrl) await new Promise((r) => setTimeout(r, 500));
    }
    if (!wsUrl) throw new Error('CDP 连接失败');
    const ws = new WebSocket(wsUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', () => resolve(), { once: true });
      ws.addEventListener('error', (e) => reject(e), { once: true });
    });
    let seq = 0;
    const pending = new Map();
    ws.addEventListener('message', (ev) => {
      try {
        const m = JSON.parse(String(ev.data));
        if (m.id && pending.has(m.id)) {
          pending.get(m.id)(m);
          pending.delete(m.id);
        }
      } catch { /* ignore */ }
    });
    const rpc = async (method, params = {}) => {
      const id = ++seq;
      const p = new Promise((resolve, reject) => {
        pending.set(id, resolve);
        setTimeout(() => reject(new Error('cdp timeout')), 30000);
      });
      ws.send(JSON.stringify({ id, method, params }));
      return p;
    };
    const ev = async (expr) => {
      const m = await rpc('Runtime.evaluate', { expression: expr, returnByValue: true });
      return m?.result?.result?.value;
    };
    await rpc('Page.navigate', { url: pathToFileURL(file).href });
    const t0 = Date.now();
    let shellMs = -1;
    for (;;) {
      const n = await ev(`document.querySelectorAll('aside ul li').length`);
      if (n >= 25) {
        shellMs = await ev(`window.__T0 ? Date.now() - window.__T0 : -1`);
        break;
      }
      if (Date.now() - t0 > 180000) throw new Error(`${label} 骨架 180s 未出现`);
      await new Promise((r) => setTimeout(r, 500));
    }
    const heapAtShell = await ev(`(performance.memory||{}).usedJSHeapSize || -1`);
    await new Promise((r) => setTimeout(r, 10000));
    const heapSettled = await ev(`(performance.memory||{}).usedJSHeapSize || -1`);
    try {
      ws.close();
    } catch { /* ignore */ }
    return { label, shellMs, heapAtShell, heapSettled };
  } finally {
    try {
      child.kill();
    } catch { /* ignore */ }
    await new Promise((r) => setTimeout(r, 1000));
    const { rmSync } = await import('node:fs');
    rmSync(profile, { recursive: true, force: true });
  }
}

const mb = (n) => (n < 0 ? 'n/a' : `${(n / 1048576).toFixed(0)}MB`);
const a = await measure(V1HTML, 19231, 'v1');
console.log(`v1: 骨架 ${a.shellMs}ms，堆(骨架时) ${mb(a.heapAtShell)}，堆(静置10s) ${mb(a.heapSettled)}`);
const b = await measure(V2HTML, 19232, 'v2');
console.log(`v2: 骨架 ${b.shellMs}ms，堆(骨架时) ${mb(b.heapAtShell)}，堆(静置10s) ${mb(b.heapSettled)}`);
console.log(`骨架提速: ${(a.shellMs / Math.max(b.shellMs, 1)).toFixed(1)}x`);
