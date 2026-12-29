// skeleton-v2 门：降级骨架 v2 产物 headless 打开断言（dev 导出默认 v2）。
// 断言：①目录秒出 ②后台索引完成且零失败 ③翻篇正文渲染 ④视频媒体回填
//       ⑤全文检索有效（正文参与）⑥v1 骨架在新客户端照常打开（兼容）。
// 用法: npm run verify:skeleton-v2（耗时数分钟：注数+两次 headless 打开）
import { spawn, spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../../..');
const TMP = path.join(HERE, '.tmp');
const PROJECT = 'C:/Users/MA/OneDrive - stu.just.edu.cn/工法情报收集/2026第3期/SWS_Project_2026-10-20.html';
const PORT = 19323;

const BROWSERS = [
  process.env.CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
].filter(Boolean);

function resolveBrowser() {
  for (const p of BROWSERS) {
    try {
      if (p && fs.existsSync(p)) return p;
    } catch { /* ignore */ }
  }
  throw new Error('未找到 Chrome');
}

let portSeq = 0;
async function cdpOpen(file, onReady) {
  const browser = resolveBrowser();
  const port = PORT + portSeq++;
  const profile = path.join(TMP, `profile-${Date.now()}-${port}`);
  const child = spawn(
    browser,
    [
      '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
      '--log-level=3', `--remote-debugging-port=${port}`, '--remote-allow-origins=*',
      `--user-data-dir=${profile}`, 'about:blank',
    ],
    { stdio: 'ignore' }
  );
  const kill = () => {
    try {
      child.kill();
    } catch { /* ignore */ }
  };
  try {
    let wsUrl = '';
    for (let i = 0; i < 60; i++) {
      try {
        const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
        const page = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
        if (page) {
          wsUrl = page.webSocketDebuggerUrl;
          break;
        }
      } catch { /* retry */ }
      await new Promise((r) => setTimeout(r, 500));
    }
    if (!wsUrl) throw new Error('CDP 连接失败');
    const ws = new WebSocket(wsUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', () => resolve(), { once: true });
      ws.addEventListener('error', (e) => reject(e), { once: true });
    });
    let seq = 0;
    const pending = new Map();
    const pageErrors = [];
    ws.addEventListener('message', (ev) => {
      try {
        const m = JSON.parse(String(ev.data));
        if (m.id && pending.has(m.id)) {
          pending.get(m.id)(m);
          pending.delete(m.id);
        } else if (m.method === 'Runtime.exceptionThrown') {
          pageErrors.push('exception: ' + JSON.stringify(m.params?.exceptionDetails).slice(0, 300));
        } else if (m.method === 'Runtime.consoleAPICalled' && m.params?.type === 'error') {
          pageErrors.push(
            'console.error: ' + (m.params?.args || []).map((a) => String(a?.value ?? a?.description ?? '')).join(' ').slice(0, 300)
          );
        }
      } catch { /* ignore */ }
    });
    const rpc = async (method, params = {}) => {
      const id = ++seq;
      const p = new Promise((resolve, reject) => {
        pending.set(id, resolve);
        setTimeout(() => {
          if (pending.has(id)) {
            pending.delete(id);
            reject(new Error('cdp timeout'));
          }
        }, 30000);
      });
      ws.send(JSON.stringify({ id, method, params }));
      return p;
    };
    const ev = async (expression) => {
      const m = await rpc('Runtime.evaluate', { expression, returnByValue: true });
      if (m?.result?.exceptionDetails) throw new Error('evaluate 异常: ' + JSON.stringify(m.result.exceptionDetails).slice(0, 300));
      return m?.result?.result?.value;
    };
    await rpc('Runtime.enable', {});
    await rpc('Page.navigate', { url: pathToFileURL(file).href });
    const out = await onReady(ev, pageErrors);
    try {
      ws.close();
    } catch { /* ignore */ }
    return out;
  } finally {
    kill();
    await new Promise((r) => setTimeout(r, 1000));
    fs.rmSync(profile, { recursive: true, force: true });
  }
}

async function pollUntil(ev, expr, ok, timeoutMs, label) {
  const t0 = Date.now();
  for (;;) {
    const v = await ev(expr);
    if (ok(v)) return v;
    if (Date.now() - t0 > timeoutMs) throw new Error(`超时: ${label}`);
    await new Promise((r) => setTimeout(r, 1000));
  }
}

const failures = [];
const note = (ok, msg) => {
  console.log(`${ok ? '  ✅' : '  ❌'} ${msg}`);
  if (!ok) failures.push(msg);
};

// ————— step 0: 注数（骨架 v2 全量 27 篇 + v1 子集） —————
console.log('—— [0/3] 注数（骨架 v2 全量 27 篇 + v1 子集）');
fs.mkdirSync(TMP, { recursive: true });
{
  const { build } = await import('esbuild');
  await build({
    entryPoints: [path.join(HERE, 'mkdata.entry.ts')],
    bundle: true,
    format: 'esm',
    platform: 'node',
    outfile: path.join(TMP, 'mkdata.mjs'),
    logLevel: 'warning',
  });
}
const V2HTML = path.join(TMP, 'skeleton.v2.html');
const V1HTML = path.join(TMP, 'skeleton.v1.html');
for (const [fmt, proj, out, sub] of [['v2', PROJECT, V2HTML, ''], ['v1', PROJECT, V1HTML, '5']]) {
  const r = spawnSync(process.execPath, [path.join(TMP, 'mkdata.mjs'), fmt, proj, out, sub].filter(Boolean), {
    cwd: ROOT, encoding: 'utf-8', timeout: 590000, maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, NODE_OPTIONS: '--max-old-space-size=6144' },
  });
  console.log('  ' + (r.stdout || '').trim().split('\n').join('\n  '));
  if (r.status !== 0) {
    console.error((r.stderr || '').slice(-3000));
    throw new Error(`注数失败: ${fmt}`);
  }
}
// 无模板分支产物必须含 v2 标记
{
  const v2text = fs.readFileSync(V2HTML, 'utf-8');
  note(v2text.includes('__SWS_FORMAT__="v2"') || v2text.includes("__SWS_FORMAT__='v2'"), '骨架 v2 产物含 __SWS_FORMAT__ v2 标记');
  note(v2text.includes('__SWS_V2_META_B64__') && v2text.includes('__SWS_V2_BODIES_B64__') && v2text.includes('__SWS_V2_MEDIA__'), '骨架 v2 产物含 META/BODIES/MEDIA 三段');
}

// ————— step 1: 骨架 v2 打开断言 —————
console.log('—— [1/3] 骨架 v2 打开断言');
await cdpOpen(V2HTML, async (ev, pageErrors) => {
  await pollUntil(ev, `document.querySelectorAll('#article-list li').length`, (n) => n >= 25, 60000, '侧边栏目录出现');
  const shellMs = await ev(`window.__T0 ? Date.now() - window.__T0 : -1`);
  note(shellMs >= 0 && shellMs < 15000, `目录秒出 ${shellMs}ms（<15s）`);
  const liCount = await ev(`document.querySelectorAll('#article-list li').length`);
  note(liCount === 27, `侧边栏 27 篇（得 ${liCount}）`);
  const badges = await ev(`[...document.querySelectorAll('#article-list li')].filter(li => li.textContent.includes('PDF')).length`);
  note(badges === 5, `PDF 角标 5 篇（得 ${badges}，外壳 hasPdf 生效）`);

  await pollUntil(ev, `window.app && window.app.indexing === false`, Boolean, 240000, '后台索引完成');
  const hasFailedText = await ev(`window.app ? window.app.getFailedCount() > 0 : false`);
  note(!hasFailedText, '索引零失败（无失败提示）');
  const v2hidden = await ev(`(document.getElementById('v2-status')||{}).style.display === 'none'`);
  note(v2hidden, '索引完成后状态位隐藏');

  await ev(`[...document.querySelectorAll('#article-list li')].find(li => li.textContent.includes('HD现代重工建成全球首批')).click()`);
  await pollUntil(ev, `!!document.querySelector('.sws-prose, .article-body')`, Boolean, 30000, '正文渲染');
  // 骨架视频走 Blob 懒加载：强制加载后断言回填有效（token 已还原为 data URI 才能转出 blob）
  await ev(`try{app.loadAllMedia();}catch(e){};1`);
  await pollUntil(ev, `!!document.querySelector('video')`, Boolean, 30000, '视频元素出现');
  const videoSrc = await ev(`(document.querySelector('video')||{}).src || ''`);
  note(videoSrc.startsWith('blob:') || videoSrc.startsWith('data:video'), `视频回填有效（${videoSrc.slice(0, 32)}…）`);
  const hasDataVideo = await ev(`(app.data||[]).some(a => (a.content||'').includes('data:video'))`);
  note(hasDataVideo, '正文 data:video 已回填（非 token 残留）');
  const noToken = await ev(`!(app.data||[]).some(a => (a.content||'').includes('__SWS_M2_'))`);
  note(noToken, '无媒体 token 残留');

  await ev(`(()=>{const i=document.getElementById('search-input');i.value='焊接';i.dispatchEvent(new Event('input',{bubbles:true}));return 1;})()`);
  await new Promise((r) => setTimeout(r, 900));
  const hitCount = await ev(`document.querySelectorAll('#article-list li').length`);
  note(hitCount > 0 && hitCount < 27, `检索“焊接”命中 ${hitCount} 篇（0< n <27）`);
  await ev(`(()=>{const i=document.getElementById('search-input');i.value='';i.dispatchEvent(new Event('input',{bubbles:true}));return 1;})()`);
  await new Promise((r) => setTimeout(r, 900));
  const titleOnly = await ev(
    `[...document.querySelectorAll('#article-list li')].filter(li => li.textContent.includes('焊接')).length`
  );
  note(hitCount > titleOnly, `正文参与检索（总命中 ${hitCount} > 标题命中 ${titleOnly}）`);

  note(pageErrors.length === 0, pageErrors.length === 0 ? '零页面错误' : `页面错误 ${pageErrors.length} 条：${pageErrors[0]}`);
});

// ————— step 2: v1 骨架兼容（新客户端读老数据） —————
console.log('—— [2/3] v1 骨架兼容');
await cdpOpen(V1HTML, async (ev, pageErrors) => {
  await pollUntil(ev, `document.querySelectorAll('#article-list li').length`, (n) => n >= 5, 90000, 'v1 列表出现');
  const n = await ev(`document.querySelectorAll('#article-list li').length`);
  note(n === 7, `v1 子集 7 篇渲染（得 ${n}）`);
  await pollUntil(ev, `((document.getElementById('render-target')||{}).textContent||'').length`, (len) => len > 50, 30000, 'v1 首篇渲染');
  note(true, 'v1 首篇渲染');
  note(pageErrors.length === 0, pageErrors.length === 0 ? 'v1 零页面错误' : `v1 页面错误：${pageErrors[0]}`);
});

console.log(failures.length === 0 ? '\n[verify:skeleton-v2] PASS' : `\n[verify:skeleton-v2] FAIL —— ${failures.length} 项`);
process.exit(failures.length === 0 ? 0 : 1);
