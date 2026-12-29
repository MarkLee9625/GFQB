/**
 * 离线阅读器客户端脚本 - 通用助手函数片段
 *
 * 约束（与 graphEngine/Renderer 注入模板同理）：
 * 返回的 ES5 代码字符串内严禁出现反引号与 ${}（会提前闭合外层模板字面量）。
 * 本模块仅做字符串拼装，运行时语义与拆分前完全一致。
 */

export function getClientHelpersCode(): string {
    return `
    function forEach(list, callback) {
        if (!list) return;
        for (var i = 0; i < list.length; i++) {
            callback(list[i], i);
        }
    }

    function escapeForJS(str) {
        if (str == null) return '';
        var div = document.createElement('div');
        div.textContent = str;
        return div.innerHTML;
    }

    function findParent(el, cls) {
        while (el && el !== document) {
            if (el.classList && el.classList.contains(cls)) return el;
            el = el.parentNode;
        }
        return null;
    }

    function v2IsArray(v) {
        return Object.prototype.toString.call(v) === '[object Array]';
    }

    function v2ReadStore() {
        if (window.__SWS_FORMAT__ !== 'v2') return null;
        var metaB64 = window.__SWS_V2_META_B64__;
        var bodiesB64 = window.__SWS_V2_BODIES_B64__;
        var media = window.__SWS_V2_MEDIA__;
        var mediaIds = window.__SWS_V2_MEDIA_IDS__;
        if (typeof metaB64 !== 'string' || !v2IsArray(bodiesB64)) return null;
        var hasIds = v2IsArray(mediaIds);
        var hasMedia = v2IsArray(media);
        // 注意：新版尾段媒体块在文档末尾，boot 首次调用时可能还没解析到 —— 不能因此
        // 判成 v1（否则整包走错路径、骨架不渲染）。只凭 v2 标记 + meta/bodies 就算 v2，
        // 媒体就绪与否用 ready 标志，由 boot 等尾段后再置真。
        var m = window.__SWS_V2_METHOD__ || window.__SWS_COMPRESSION_METHOD__;
        var method = (m === 'gzip' || m === 'deflate') ? m : 'none';
        return {
            metaB64: metaB64,
            bodiesB64: bodiesB64,
            media: hasMedia ? media : [],
            mediaIds: hasIds ? mediaIds : null,
            method: method,
            ready: hasIds || (hasMedia && media.length > 0)
        };
    }

    // 新版尾段媒体表：每项一个非执行数据块，按需取 textContent；旧包走 media 数组原路
    function v2MediaItem(store, i) {
        if (!store) return undefined;
        if (store.mediaIds && store.mediaIds[i]) {
            var el = document.getElementById(store.mediaIds[i]);
            return el ? el.textContent : undefined;
        }
        return store.media ? store.media[i] : undefined;
    }

    // 尾段数据块在文档末尾：等它解析到（或超时），骨架不必等
    function v2WaitMedia(maxMs) {
        return new Promise(function(resolve) {
            var t0 = Date.now();
            var timer = null;
            function ready() {
                return !!(window.__SWS_V2_MEDIA_IDS__ || (window.__SWS_V2_MEDIA__ && window.__SWS_V2_MEDIA__.length > 0));
            }
            function check() {
                if (ready()) {
                    if (timer) clearInterval(timer);
                    resolve(true);
                    return;
                }
                if (Date.now() - t0 > maxMs) {
                    if (timer) clearInterval(timer);
                    resolve(false);
                }
            }
            if (ready()) { resolve(true); return; }
            timer = setInterval(check, 50);
            document.addEventListener('DOMContentLoaded', check);
        });
    }

    function v2RestoreArticle(bodyJson, media, mediaIds) {
        var restored = bodyJson.replace(/__SWS_M2_(\\d+)__/g, function(m, idx) {
            var n = Number(idx);
            var item;
            if (mediaIds && mediaIds[n]) {
                var el = document.getElementById(mediaIds[n]);
                item = el ? el.textContent : undefined;
            } else {
                item = media[n];
            }
            if (item === undefined) throw new Error('[v2] 媒体下标越界: ' + idx);
            var comma = item.indexOf(',');
            if (comma <= 0) throw new Error('[v2] 媒体条目损坏: ' + idx);
            return 'data:' + item.slice(0, comma) + ';base64,' + item.slice(comma + 1);
        });
        return JSON.parse(restored);
    }
`;
}
