/**
 * 离线阅读器客户端脚本 - 启动自举片段（v2 按篇懒解码 + v1 整包兼容 + 全局监听）
 *
 * 约束：返回的 ES5 代码字符串内严禁出现反引号与 ${}。
 * 由 clientScript 组装到 `window.app` 挂载之后，原样搬运，运行时语义不变。
 * v2 行为对齐 React 版（reader.tsx + embeddedData.ts）：meta 秒开目录 → 首篇优先 →
 * 后台顺序索引其余 → 检索可用；下标/id 错位抛响亮错；失败可见+重试。
 */

export function getClientBootCode(): string {
    return `
    function b64ToUtf8(b64) {
        var bin = atob(b64);
        var bytes = new Uint8Array(bin.length);
        for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        if (typeof TextDecoder !== 'undefined') return new TextDecoder().decode(bytes);
        return decodeURIComponent(escape(bin));
    }

    function decompressInWorker(method, updateProgress) {
        return new Promise(function(resolve, reject) {
            var workerCode = [
                'self.onmessage=async function(e){',
                'try{',
                'var aB=e.data.aB,cB=e.data.cB,m=e.data.m;',
                'function b2u(b){var bin=atob(b);var u=new Uint8Array(bin.length);for(var i=0;i<bin.length;i++)u[i]=bin.charCodeAt(i);return u;}',
                'async function dec(b,fmt){var bytes=b2u(b);var ds=new DecompressionStream(fmt);',
                'var rs=new ReadableStream({start:function(c){c.enqueue(bytes);c.close();}});',
                'var pipe=rs.pipeThrough(ds);var rd=pipe.getReader();var ch=[];var sz=0;',
                'while(true){var r=await rd.read();if(r.done)break;ch.push(r.value);sz+=r.value.length;}',
                'var res=new Uint8Array(sz);var o=0;for(var i=0;i<ch.length;i++){res.set(ch[i],o);o+=ch[i].length;}',
                'return new TextDecoder().decode(res);}',
                'self.postMessage({t:"p",v:10});',
                'var aj=await dec(aB,m);self.postMessage({t:"p",v:60});',
                'var cj=await dec(cB,m);self.postMessage({t:"p",v:90});',
                'self.postMessage({t:"d",a:JSON.parse(aj),c:JSON.parse(cj)});',
                '}catch(err){self.postMessage({t:"e",v:err.message||String(err)});}',
                '};'
            ].join('\\n');
            var blob = new Blob([workerCode], { type: 'application/javascript' });
            var workerUrl = URL.createObjectURL(blob);
            var worker = new Worker(workerUrl);
            worker.onmessage = function(e) {
                var msg = e.data;
                if (msg.t === 'p') { updateProgress(msg.v, '正在解压 ' + msg.v + '%'); }
                else if (msg.t === 'd') { worker.terminate(); URL.revokeObjectURL(workerUrl); resolve({ articles: msg.a, config: msg.c }); }
                else if (msg.t === 'e') { worker.terminate(); URL.revokeObjectURL(workerUrl); reject(new Error(msg.v)); }
            };
            worker.onerror = function(err) { worker.terminate(); URL.revokeObjectURL(workerUrl); reject(err); };
            worker.postMessage({ aB: window.__SWS_DATA_ARTICLES_B64__, cB: window.__SWS_DATA_CONFIG_B64__, m: method });
        });
    }

    async function decompressDirect(b64, method, cb) {
        var bin = atob(b64);
        var bytes = new Uint8Array(bin.length);
        for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        cb(30);
        var ds = new DecompressionStream(method);
        var rs = new ReadableStream({ start: function(c) { c.enqueue(bytes); c.close(); } });
        var pipe = rs.pipeThrough(ds);
        var reader = pipe.getReader();
        var chunks = []; var size = 0;
        var totalEst = bytes.length * 3;
        while (true) {
            var r = await reader.read();
            if (r.done) break;
            chunks.push(r.value);
            size += r.value.length;
            cb(Math.min(90, 30 + Math.round(size / totalEst * 60)));
        }
        var result = new Uint8Array(size); var off = 0;
        for (var i = 0; i < chunks.length; i++) { result.set(chunks[i], off); off += chunks[i].length; }
        cb(100);
        return new TextDecoder().decode(result);
    }

    function decompressSingleInWorker(b64, method) {
        return new Promise(function(resolve, reject) {
            var workerCode = [
                'self.onmessage=async function(e){',
                'try{',
                'var b64=e.data.b64,method=e.data.method;',
                'var bin=atob(b64);',
                'var bytes=new Uint8Array(bin.length);',
                'for(var i=0;i<bin.length;i++)bytes[i]=bin.charCodeAt(i);',
                'var ds=new DecompressionStream(method);',
                'var rs=new ReadableStream({start:function(c){c.enqueue(bytes);c.close();}});',
                'var rd=rs.pipeThrough(ds).getReader();',
                'var ch=[];var sz=0;',
                'while(true){var r=await rd.read();if(r.done)break;ch.push(r.value);sz+=r.value.length;}',
                'var out=new Uint8Array(sz);var off=0;',
                'for(var j=0;j<ch.length;j++){out.set(ch[j],off);off+=ch[j].length;}',
                'self.postMessage({ok:true,text:new TextDecoder().decode(out)});',
                '}catch(err){self.postMessage({ok:false,error:String((err&&err.message)||err)});}',
                '};'
            ].join('\\n');
            try {
                var blob = new Blob([workerCode], { type: 'application/javascript' });
                var workerUrl = URL.createObjectURL(blob);
                var worker = new Worker(workerUrl);
                var done = false;
                var timer = setTimeout(function() {
                    if (done) return;
                    done = true;
                    try { worker.terminate(); } catch(ee) {}
                    try { URL.revokeObjectURL(workerUrl); } catch(ee) {}
                    reject(new Error('解压超时'));
                }, 120000);
                worker.onmessage = function(e) {
                    if (done) return;
                    done = true;
                    clearTimeout(timer);
                    try { worker.terminate(); } catch(ee) {}
                    try { URL.revokeObjectURL(workerUrl); } catch(ee) {}
                    var msg = e.data;
                    if (msg && msg.ok === true) resolve(msg.text);
                    else reject(new Error((msg && msg.error) || '解压失败'));
                };
                worker.onerror = function(err) {
                    if (done) return;
                    done = true;
                    clearTimeout(timer);
                    try { worker.terminate(); } catch(ee) {}
                    try { URL.revokeObjectURL(workerUrl); } catch(ee) {}
                    reject(new Error((err && err.message) || 'Worker 解压失败'));
                };
                worker.postMessage({ b64: b64, method: method });
            } catch(e) {
                reject(e);
            }
        });
    }

    function v2GunzipText(b64, method) {
        if (typeof DecompressionStream === 'undefined') {
            return Promise.reject(new Error('当前浏览器不支持 DecompressionStream，无法解压阅读版数据'));
        }
        if (b64.length > 262144 && typeof Worker !== 'undefined') {
            return decompressSingleInWorker(b64, method).catch(function(err) {
                console.warn('[Reader] Worker 解压失败，回退主线程解压', err);
                return decompressDirect(b64, method, function(){});
            });
        }
        return decompressDirect(b64, method, function(){});
    }

    function createV2Loader(store, shells) {
        var cache = {};
        var inflight = {};
        var readyP = null;
        // 首篇可能在尾段媒体块解析前就被打开（骨架 init 同步 updateView(0)）：
        // 任何 loadBody 都先确保媒体段就绪，避免 token 回填越界。
        function ensureReady() {
            if (store.ready) return Promise.resolve();
            if (readyP) return readyP;
            readyP = v2WaitMedia(60000).then(function(ok) {
                if (!ok) throw new Error('媒体数据段未就绪（尾段缺失或被拦截）');
                var full = v2ReadStore();
                if (!full || !full.ready) throw new Error('媒体数据段不完整');
                store.media = full.media;
                store.mediaIds = full.mediaIds;
                store.ready = true;
            }, function(err) { readyP = null; throw err; });
            return readyP;
        }
        function loadBody(idx) {
            if (cache[idx]) return Promise.resolve(cache[idx]);
            if (inflight[idx]) return inflight[idx];
            var task = ensureReady().then(function() {
                var b64 = store.bodiesB64[idx];
                if (typeof b64 !== 'string' || b64 === '') return Promise.reject(new Error('v2 body 缺失: ' + idx));
                var textP = store.method === 'none' ? Promise.resolve(b64ToUtf8(b64)) : v2GunzipText(b64, store.method);
                return textP.then(function(text) {
                    var article = v2RestoreArticle(text, store.media, store.mediaIds);
                    var expectedId = shells[idx] && shells[idx].id;
                    if (expectedId === undefined || article.id !== expectedId) {
                        throw new Error('[v2] 下标错位: bodies[' + idx + '].id=' + article.id + ' ≠ shells[' + idx + '].id=' + expectedId);
                    }
                    cache[idx] = article;
                    store.bodiesB64[idx] = '';
                    return article;
                });
            });
            var wrapped = task.then(function(a) { delete inflight[idx]; return a; }, function(e) { delete inflight[idx]; throw e; });
            inflight[idx] = wrapped;
            return wrapped;
        }
        return {
            loadBody: loadBody,
            cachedCount: function() { var n = 0; for (var k in cache) n++; return n; },
            releaseMedia: function() { store.media.length = 0; }
        };
    }

    (async function initReader() {
        var progressEl = document.querySelector('.progress-text');
        function updateProgress(percent, message) {
            if (progressEl) progressEl.textContent = message || 'Loading ' + percent + '%...';
        }
        function mark(name) {
            try { if (window.performance && performance.mark) performance.mark(name); } catch(e) {}
        }
        var v2store = null;
        try { v2store = v2ReadStore(); } catch(e) { v2store = null; }
        if (v2store) {
            try {
                updateProgress(0, '正在加载目录...');
                var metaText = v2store.method === 'none' ? b64ToUtf8(v2store.metaB64) : await decompressDirect(v2store.metaB64, v2store.method, function(){});
                var shells = JSON.parse(metaText);
                mark('sws-meta-ready');
                if (!shells || Object.prototype.toString.call(shells) !== '[object Array]' || shells.length === 0) {
                    throw new Error('未找到文章数据，请重新导出阅读版');
                }
                var cfgText = v2store.method === 'none' ? b64ToUtf8(window.__SWS_DATA_CONFIG_B64__) : await decompressDirect(window.__SWS_DATA_CONFIG_B64__, v2store.method, function(){});
                var v2cfg = JSON.parse(cfgText);
                window.__SWS_V2_SHELLS__ = shells;
                var initData = [];
                for (var si = 0; si < shells.length; si++) {
                    var sh = shells[si];
                    var art = {};
                    for (var k in sh) art[k] = sh[k];
                    art.content = '';
                    initData.push(art);
                }
                window.__SWS_DATA_ARTICLES__ = initData;
                window.__SWS_DATA_CONFIG__ = v2cfg;
                var v2loader = createV2Loader(v2store, shells);
                window.__SWS_V2_LOADER__ = v2loader;
                updateProgress(100, '就绪');
                console.log('[Reader] v2 meta就绪，外壳数:', shells.length);
                window.app.init();
                mark('sws-shell-rendered');
                // R-perf：媒体表在文档末尾的非执行数据块，骨架与首篇正文不必等它。
                // 等尾段解析到后就地更新 store（loader 持有同一对象引用），再开始后台索引。
                if (!v2store.ready) {
                    updateProgress(0, '正在加载媒体索引...');
                    var tailOk = await v2WaitMedia(60000);
                    if (!tailOk) throw new Error('媒体数据段未就绪（尾段缺失或被拦截）');
                    var fullStore = v2ReadStore();
                    if (!fullStore || !fullStore.ready) throw new Error('媒体数据段不完整');
                    v2store.media = fullStore.media;
                    v2store.mediaIds = fullStore.mediaIds;
                    v2store.ready = true;
                    console.log('[Reader] v2 尾段就绪，媒体项数:', (v2store.mediaIds || v2store.media).length);
                }
                mark('sws-index-start');
                var failedIdx = [];
                for (var bi = 0; bi < shells.length; bi++) {
                    try {
                        var article = await v2loader.loadBody(bi);
                        if (window.app && window.app.onBodyReady) window.app.onBodyReady(bi, article);
                        else window.__SWS_DATA_ARTICLES__[bi] = article;
                    } catch(e) {
                        console.error('[Reader] 后台索引跳过', shells[bi] && shells[bi].title, e);
                        failedIdx.push(bi);
                        if (window.app && window.app.onBodyFail) window.app.onBodyFail(bi, e);
                    }
                }
                if (failedIdx.length === 0) v2loader.releaseMedia();
                if (window.app && window.app.onIndexDone) window.app.onIndexDone(failedIdx.length);
                mark('sws-index-done');
                return;
            } catch(e) {
                console.error('[Reader] v2 加载失败:', e);
                if (progressEl) progressEl.textContent = '加载失败：' + (e.message || e);
                window.__SWS_DATA_ARTICLES__ = [];
                window.__SWS_DATA_CONFIG__ = {};
                window.app.init();
                return;
            }
        }
        try {
            updateProgress(0, '正在加载数据...');
            var method = window.__SWS_COMPRESSION_METHOD__ || 'none';
            if (method === 'none') {
                window.__SWS_DATA_ARTICLES__ = JSON.parse(b64ToUtf8(window.__SWS_DATA_ARTICLES_B64__));
                window.__SWS_DATA_CONFIG__ = JSON.parse(b64ToUtf8(window.__SWS_DATA_CONFIG_B64__));
            } else if (typeof Worker !== 'undefined' && typeof DecompressionStream !== 'undefined') {
                var result = await decompressInWorker(method, updateProgress);
                window.__SWS_DATA_ARTICLES__ = result.articles;
                window.__SWS_DATA_CONFIG__ = result.config;
            } else {
                var ad = await decompressDirect(window.__SWS_DATA_ARTICLES_B64__, method, function(p) { updateProgress(p, '数据 ' + p + '%'); });
                window.__SWS_DATA_ARTICLES__ = JSON.parse(ad);
                var cd = await decompressDirect(window.__SWS_DATA_CONFIG_B64__, method, function(p) { updateProgress(p, '配置 ' + p + '%'); });
                window.__SWS_DATA_CONFIG__ = JSON.parse(cd);
            }
            updateProgress(100, '就绪');
        } catch(e) {
            console.error('[Reader] 解压失败，尝试降级:', e);
            try {
                if (typeof DecompressionStream !== 'undefined') {
                    var ad2 = await decompressDirect(window.__SWS_DATA_ARTICLES_B64__, window.__SWS_COMPRESSION_METHOD__, function(){});
                    window.__SWS_DATA_ARTICLES__ = JSON.parse(ad2);
                    var cd2 = await decompressDirect(window.__SWS_DATA_CONFIG_B64__, window.__SWS_COMPRESSION_METHOD__, function(){});
                    window.__SWS_DATA_CONFIG__ = JSON.parse(cd2);
                } else {
                    window.__SWS_DATA_ARTICLES__ = JSON.parse(b64ToUtf8(window.__SWS_DATA_ARTICLES_B64__));
                    window.__SWS_DATA_CONFIG__ = JSON.parse(b64ToUtf8(window.__SWS_DATA_CONFIG_B64__));
                }
            } catch(fe) {
                console.error('[Reader] 降级也失败:', fe);
                window.__SWS_DATA_ARTICLES__ = []; window.__SWS_DATA_CONFIG__ = {};
            }
        }
        console.log('[Reader] 数据就绪，文章数:', window.__SWS_DATA_ARTICLES__.length);
        window.app.init();
    })();

    document.addEventListener('fullscreenchange', function() {
        if (!document.fullscreenElement) {
            document.body.classList.remove('immersive-mode');
            var sb = document.getElementById('sidebar');
            if (sb) sb.classList.remove('hidden');
        }
    });

    window.addEventListener('message', function(event) {
        if (!event.data) return;
        if (event.data.type === 'GRAPH_SEARCH_KEYWORD') {
            var keyword = event.data.keyword;
            var found = window.find(keyword, false, false, true, false, false, false);
            if (!found) window.find(keyword, false, true, true, false, false, false);
        }
        if (event.data.type === 'GRAPH_REQUEST_DATA' && event.data.uid) {
            var uid = event.data.uid;
            var el = document.getElementById('data-' + uid);
            if (el) {
                var f = document.getElementById('iframe-' + uid);
                if (f && f.contentWindow) {
                    f.contentWindow.postMessage({ type: 'GRAPH_DATA_RESPONSE', uid: uid, dataB64: el.textContent }, '*');
                }
            }
        }
    });
`;
}
