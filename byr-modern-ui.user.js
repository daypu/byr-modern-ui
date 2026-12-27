// ==UserScript==
// @name         北邮人论坛 · Modern UI（整站现代化版）
// @namespace    https://bbs.byr.cn/
// @version      6.8.0
// @description  优化北邮人论坛的版面和帖子阅读，支持多关键词搜索、单条引用展开、只看楼主、移动端翻页、深色模式和匿名回复同步。
// @author       daypu
// @homepageURL  https://github.com/daypu/byr-modern-ui
// @supportURL   https://github.com/daypu/byr-modern-ui/issues
// @match        https://bbs.byr.cn/*
// @match        http://bbs.byr.cn/*
// @run-at       document-start
// @grant        GM_addStyle
// @grant        GM_registerMenuCommand
// @grant        GM_getValue
// @grant        GM_setValue
// @license      MIT
// ==/UserScript==

(() => {
  'use strict';

  const APP_ID = 'byr-comment-view-v4';
  const ROOT_CLASS = 'bcv4-active';
  const ORIGINAL_CLASS = 'bcv4-original-post';
  const PRELOAD_CLASS = 'bcv4-preloading';

  const PREF = {
    enabled: 'bcv4-enabled',
    theme: 'bcv4-theme',
    quotes: 'bcv4-collapse-quotes',
    width: 'bcv4-reading-width',
    featured: 'bcv4-featured-open',
  };

  // 正文宽度档位。窄到 720px 时正文必须重排换行，而不是变成一条左右滑动的
  // 长行——所以宽度只作用于容器，正文的 pre-wrap / overflow-wrap 不动。
  const WIDTH_MODES = ['narrow', 'normal', 'wide', 'full'];
  const WIDTH_LABELS = {
    narrow: '窄版',
    normal: '标准',
    wide: '宽版',
    full: '满宽',
  };

  // 只有真正很长的引用才进入折叠预览。此前 100 个字符就开始模糊，
  // 中文讨论里一两段正常引用也会被截掉。
  const LONG_QUOTE_THRESHOLD = 360;

  function normalizeWidth(value) {
    return WIDTH_MODES.includes(value) ? value : 'normal';
  }

  const state = {
    enabled: getPref(PREF.enabled, true),
    temporaryOriginal: false,
    theme: getPref(PREF.theme, 'auto'),
    collapseQuotes: getPref(PREF.quotes, true),
    width: normalizeWidth(getPref(PREF.width, 'normal')),
    featuredOpen: getPref(PREF.featured, true) !== false,
    onlyOwner: false,
    ownerKey: '',
    currentUrl: location.href,
    rebuildTimer: 0,
    observer: null,
    firstPage: null,
    quoteObserver: null,
    preloadTimer: 0,
    booted: false,
    replyBinding: null,
    lastOffFlag: '',
  };

  const darkMedia = window.matchMedia?.('(prefers-color-scheme: dark)');

  const AVATAR_FALLBACK_SVG = `
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path fill="currentColor" d="M12 12a4.25 4.25 0 1 0 0-8.5 4.25 4.25 0 0 0 0 8.5Zm0 2c-4.36 0-7.5 2.23-7.5 5.25 0 .69.56 1.25 1.25 1.25h12.5c.69 0 1.25-.56 1.25-1.25C19.5 16.23 16.36 14 12 14Z"/>
      </svg>
    `;

  function getPref(key, fallback) {
    try {
      if (typeof GM_getValue === 'function') return GM_getValue(key, fallback);
    } catch {
      // 回退到 localStorage。
    }

    try {
      const value = localStorage.getItem(key);
      return value === null ? fallback : JSON.parse(value);
    } catch {
      return fallback;
    }
  }

  function setPref(key, value) {
    try {
      if (typeof GM_setValue === 'function') {
        GM_setValue(key, value);
        return;
      }
    } catch {
      // 回退到 localStorage。
    }

    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      // 设置仍会在当前页面生效。
    }
  }

  function isArticleRoute() {
    if (/^\/n(?:\/|$)/i.test(location.pathname)) return false;
    const route = /^#!?\/?(?:article|board)\//i.test(location.hash) ? location.hash : location.pathname;
    const looksLikeArticle = /(?:^|\/)article\//i.test(route) || /#!?article\//i.test(route);
    if (!looksLikeArticle) return false;

    // ajax_voteup/<id>.json 这类接口地址同样落在 /article/ 下，但返回的是
    // JSON 而不是页面。脚本一旦在上面加根类，body 背景就会被改写成主题色，
    // 深色下等于黑底黑字，看着就是白屏卡死；预加载遮罩也会跟着挂上去。
    if (/(?:^|\/)ajax_|\.(?:json|xml|txt)(?:[?#]|$)/i.test(route)) return false;

    // 回复/发帖/编辑/删除是 getActions() 克隆出的子路由，不是真实的帖子
    // 详情页，绝不能触发预加载遮罩或现代帖子渲染器。经典 BBS 路由把动作段
    // 放在 board/id 之后（.../article/board/id/reply）或之前
    // （.../article/reply/board/id），两种形态都要排除。
    const composeSubroutePattern =
      /(?:^|\/|#!?)article\/(?:(?:reply|post|edit|delete)\/[^/?#]+\/[^/?#]+|[^/?#]+\/[^/?#]+\/(?:reply|post|edit|delete))(?:[/?#]|$)/i;
    return !composeSubroutePattern.test(route);
  }

  function shouldRender() {
    return state.enabled && !state.temporaryOriginal && isArticleRoute();
  }

  function resolvedTheme() {
    // 整站外壳（另一个 IIFE）也会写同一个 PREF.theme，并直接改写
    // documentElement 上的主题属性。若这里继续信任启动时缓存的
    // state.theme，任何一次 applyRootState() 都会把对方刚设好的主题改回去
    // ——表现为“切了深色，点一下折叠引用又弹回浅色”。
    // 以持久化的 pref 为唯一权威，每次重新读取。
    const saved = getPref(PREF.theme, state.theme);
    if (saved === 'auto' || saved === 'light' || saved === 'dark') {
      state.theme = saved;
    }

    if (state.theme === 'auto') return darkMedia?.matches ? 'dark' : 'light';
    return state.theme;
  }

  function applyRootState() {
    const root = document.documentElement;
    if (!root) return;
    root.classList.toggle(ROOT_CLASS, shouldRender());
    const theme = resolvedTheme();
    const themeChanged = root.dataset.bcv4Theme !== theme;
    root.dataset.bcv4Theme = theme;
    // 整站外壳和帖子工具栏同时切换主题。
    root.dataset.bmuiTheme = theme;
    root.dataset.bcv4Quotes = state.collapseQuotes ? 'collapsed' : 'expanded';
    root.dataset.bcv4Width = state.width;
    syncToolbar();
    if (themeChanged) document.dispatchEvent(new CustomEvent('bcv4:themechange'));
    // 把“用户要求看原版”这一意图公开到 DOM 上。整站外壳是另一个独立的
    // IIFE，读不到这里的内存状态；没有这个标记，「临时原版」和「持久停用」
    // 就只能摘掉帖子视图，外壳样式、悬浮翻页器和回到顶部按钮会照旧存在。
    if (!state.enabled || state.temporaryOriginal) root.dataset.bcv4Off = '1';
    else delete root.dataset.bcv4Off;

    // 显示模式变化时通知整站外壳。
    const offFlag = root.dataset.bcv4Off || '';
    if (offFlag !== state.lastOffFlag) {
      state.lastOffFlag = offFlag;
      document.dispatchEvent(new CustomEvent('bcv4:statechange'));
    }
    if (!shouldRender()) root.classList.remove(PRELOAD_CLASS);
  }

  function setPreloading(active) {
    const root = document.documentElement;
    if (!root) return;

    const next = Boolean(active && shouldRender());
    root.classList.toggle(PRELOAD_CLASS, next);
    clearTimeout(state.preloadTimer);

    // 解析失败或网络极慢时必须自动恢复原页面，避免永久白屏。
    if (next) {
      state.preloadTimer = window.setTimeout(() => {
        root.classList.remove(PRELOAD_CLASS);
      }, 8000);
    }
  }

  const css = String.raw`
html.${ROOT_CLASS} {
  --bcv-bg: #f6f7f9;
  --bcv-surface: #ffffff;
  --bcv-soft: #f7f9fc;
  --bcv-soft-2: #eef2f7;
  --bcv-text: #1d2430;
  --bcv-text-2: #556071;
  --bcv-muted: #647084;
  --bcv-line: #e4e8ee;
  --bcv-line-strong: #d7dde6;
  --bcv-primary: #245eb7;
  --bcv-on-primary: #ffffff;
  --bcv-primary-soft: #edf4ff;
  --bcv-owner: #8a5c14;
  --bcv-owner-soft: #fff4d9;
  --bcv-shadow: 0 6px 22px rgba(20, 31, 48, .055);
  /* 正文列宽的唯一来源：容器和内部各块都读它。此前外层固定 1000px、内部
     用这个变量，是两个互相打架的宽度来源，调窄内部外层也不跟着收。
     标准档 880px：BBS 帖子里常有等宽排版的表格、代码和 ASCII 图，760px
     会让它们频繁触发横向滚动。 */
  --bcv-reading-width: 880px;
  color-scheme: light;
}

/*
 * 宽度档位。只改容器尺寸，不碰正文的 white-space / overflow-wrap——因此
 * 调窄的结果是文字重新折行，而不是把正文压成一条要左右拖的长行。
 * 选择器带上属性以抬高优先级，末尾的窄屏媒体查询才好整体接管。
 */
html.${ROOT_CLASS}[data-bcv4-width="narrow"] {
  --bcv-reading-width: 720px;
}

html.${ROOT_CLASS}[data-bcv4-width="wide"] {
  --bcv-reading-width: 1040px;
}

html.${ROOT_CLASS}[data-bcv4-width="full"] {
  --bcv-reading-width: 100%;
}

html.${ROOT_CLASS}[data-bcv4-theme="dark"] {
  --bcv-bg: #11151b;
  --bcv-surface: #181d25;
  --bcv-soft: #1e242e;
  --bcv-soft-2: #242b36;
  --bcv-text: #edf1f7;
  --bcv-text-2: #b5bfcc;
  --bcv-muted: #9ba9bb;
  --bcv-line: #2a323d;
  --bcv-line-strong: #36404d;
  --bcv-primary: #8bb3ff;
  /* 深色下主色变浅，前景必须转深色，否则白字压浅蓝只有约 1.9:1 对比度。 */
  --bcv-on-primary: #10203a;
  --bcv-primary-soft: #213455;
  --bcv-owner: #efc66f;
  --bcv-owner-soft: #3a301e;
  --bcv-shadow: 0 8px 26px rgba(0, 0, 0, .22);
  color-scheme: dark;
}

/*
 * 首屏防闪烁：脚本在 document-start 阶段先隐藏旧帖子 DOM，
 * 新视图挂载完成后再原子切换。这里只影响帖子详情页。
 */
html.${PRELOAD_CLASS} body table.article,
html.${PRELOAD_CLASS} body .a-wrap,
html.${PRELOAD_CLASS} body .a-content-wrap {
  visibility: hidden !important;
  opacity: 0 !important;
}

html.${PRELOAD_CLASS} body::before {
  content: "正在整理讨论…";
  position: fixed;
  z-index: 2147483000;
  top: 14px;
  right: 14px;
  display: flex;
  align-items: center;
  width: fit-content;
  max-width: calc(100vw - 28px);
  min-height: 0;
  padding: 8px 12px;
  border: 1px solid var(--bcv-line);
  border-radius: 999px;
  background:
    linear-gradient(90deg, transparent, color-mix(in srgb, var(--bcv-primary-soft) 55%, transparent), transparent) -220px 0 / 220px 100% no-repeat,
    linear-gradient(var(--bcv-surface), var(--bcv-surface));
  box-shadow: var(--bcv-shadow);
  color: var(--bcv-muted);
  font: 600 12px/1.4 ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", sans-serif;
  pointer-events: none;
  animation: bcv4-preload-shimmer 1.15s ease-in-out infinite;
}

@keyframes bcv4-preload-shimmer {
  to {
    background-position: calc(100% + 220px) 0, 0 0;
  }
}

html.${ROOT_CLASS} body {
  background: var(--bcv-bg) !important;
}

/*
 * 深色兜底：原生页面的容器（#main / .b-content / 各层包裹）默认是白底，
 * 凡是没被我们完整接管的区域——评论区缝隙、底部边缘、精彩回复区附近——
 * 都会漏出那块白。这里把最外层几张皮也统一成主题底色，漏出来也不再晃眼。
 * 只写背景色，不动前景，避免误伤原生控件的可读性。
 */
html.${ROOT_CLASS} body #main,
html.${ROOT_CLASS} body #body,
html.${ROOT_CLASS} body .main,
html.${ROOT_CLASS} body .b-content,
html.${ROOT_CLASS} body .b-body,
html.${ROOT_CLASS} body .b-wrapper {
  background-color: var(--bcv-bg) !important;
}

html.${ROOT_CLASS} .${ORIGINAL_CLASS} {
  display: none !important;
}

#${APP_ID} {
  width: min(calc(100% - 20px), var(--bcv-reading-width));
  margin: 8px auto 28px;
  color: var(--bcv-text);
  font-family: ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI",
    "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", Arial, sans-serif;
  font-size: 14px;
  line-height: 1.58;
  text-align: left;
  -webkit-font-smoothing: antialiased;
  text-rendering: optimizeLegibility;
}

#${APP_ID},
#${APP_ID} *,
#${APP_ID} *::before,
#${APP_ID} *::after {
  box-sizing: border-box;
}

#${APP_ID} a {
  color: var(--bcv-primary) !important;
  text-decoration: none !important;
}

#${APP_ID} a:hover {
  text-decoration: none !important;
}

#${APP_ID} .bcv-toolbar,
#${APP_ID} .bcv-thread,
#${APP_ID} .bcv-section-head,
#${APP_ID} .bcv-comments,
#${APP_ID} .bcv-bottom {
  width: min(100%, var(--bcv-reading-width));
  margin-left: auto;
  margin-right: auto;
}

/* 顶部控制条：减少高度与视觉干扰。 */
#${APP_ID} .bcv-toolbar {
  position: sticky;
  top: 5px;
  z-index: 100;
  display: flex;
  align-items: center;
  gap: 4px;
  min-height: 35px;
  margin-bottom: 8px;
  padding: 4px 5px 4px 9px;
  border: 1px solid color-mix(in srgb, var(--bcv-line) 90%, transparent);
  border-radius: 10px;
  background: color-mix(in srgb, var(--bcv-surface) 90%, transparent);
  box-shadow: 0 2px 10px rgba(20, 31, 48, .045);
  backdrop-filter: blur(14px) saturate(135%);
}

#${APP_ID} .bcv-toolbar-title {
  min-width: 0;
  margin-right: auto;
  color: var(--bcv-text-2);
  font-size: 12.5px;
  font-weight: 720;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

#${APP_ID} .bcv-toolbar-count {
  margin-left: 4px;
  color: var(--bcv-muted);
  font-size: 11px;
  font-weight: 500;
}

#${APP_ID} .bcv-button {
  appearance: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 26px;
  padding: 3px 7px;
  border: 1px solid transparent;
  border-radius: 7px;
  background: transparent;
  color: var(--bcv-text-2);
  font: inherit;
  font-size: 11.5px;
  font-weight: 650;
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color .14s ease, color .14s ease, border-color .14s ease;
}

#${APP_ID} .bcv-button:hover,
#${APP_ID} .bcv-button[aria-pressed="true"] {
  border-color: color-mix(in srgb, var(--bcv-primary) 18%, transparent);
  background: var(--bcv-primary-soft);
  color: var(--bcv-primary);
}

#${APP_ID} a.bcv-home {
  color: var(--bcv-text-2) !important;
  text-decoration: none !important;
}

/* 主帖：独立但克制，避免大卡片感。 */
#${APP_ID} .bcv-thread {
  position: relative;
  min-width: 0;
  max-width: 100%;
  padding: 18px 20px 16px;
  /* 不再裁切正文。超宽内容由正文自身换行或在内部滚动。 */
  overflow: visible;
  border: 1px solid var(--bcv-line);
  border-radius: 12px;
  background: var(--bcv-surface);
  box-shadow: var(--bcv-shadow);
}

#${APP_ID} .bcv-thread-title {
  margin: 0 0 11px;
  color: var(--bcv-text);
  font-size: clamp(20px, 2.5vw, 25px);
  font-weight: 760;
  line-height: 1.32;
  letter-spacing: -.014em;
  overflow-wrap: anywhere;
}

#${APP_ID} .bcv-author-row,
#${APP_ID} .bcv-comment-head {
  display: flex;
  align-items: center;
  min-width: 0;
}

/* 头像保持原图比例，不再强制裁剪成圆形。 */
#${APP_ID} .bcv-avatar {
  position: relative;
  flex: 0 0 auto;
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  margin: 0;
  border: 1px solid var(--bcv-line);
  border-radius: 7px;
  background: var(--bcv-soft);
  color: var(--bcv-muted);
  font-size: 11px;
  font-weight: 720;
  line-height: 1;
  overflow: hidden;
  user-select: none;
}

#${APP_ID} .bcv-author-row > .bcv-avatar {
  width: 32px;
  height: 32px;
  margin-right: 9px;
  border-radius: 8px;
}

#${APP_ID} .bcv-comment > .bcv-avatar {
  margin-top: 1px;
}

#${APP_ID} .bcv-avatar img,
#${APP_ID} .bcv-avatar .bcv-avatar-image {
  display: block;
  width: 100% !important;
  height: 100% !important;
  max-width: none !important;
  max-height: none !important;
  margin: 0 !important;
  padding: 0 !important;
  border: 0 !important;
  border-radius: inherit !important;
  background-position: center !important;
  background-repeat: no-repeat !important;
  background-size: contain !important;
  object-fit: contain !important;
}

#${APP_ID} .bcv-avatar-fallback svg {
  width: 16px;
  height: 16px;
  opacity: .64;
}

#${APP_ID} .bcv-author-main {
  min-width: 0;
}

#${APP_ID} .bcv-author-line {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px;
  min-width: 0;
}

#${APP_ID} .bcv-author-name {
  color: var(--bcv-text) !important;
  font-size: 13px;
  font-weight: 710;
  line-height: 1.35;
  overflow-wrap: anywhere;
}

#${APP_ID} .bcv-anon-id {
  color: var(--bcv-muted);
  font-family: ui-monospace, "SFMono-Regular", Consolas, monospace;
  font-size: 10.5px;
  line-height: 1.35;
}

#${APP_ID} .bcv-owner-badge {
  display: inline-flex;
  align-items: center;
  min-height: 17px;
  padding: 0 5px;
  border-radius: 999px;
  background: var(--bcv-owner-soft);
  color: var(--bcv-owner);
  font-size: 9.5px;
  font-weight: 750;
  line-height: 1;
}

#${APP_ID} .bcv-meta {
  margin-top: 1px;
  color: var(--bcv-muted);
  font-size: 10.8px;
  line-height: 1.32;
}

/* 正文统一为阅读文本，不把 BBS 的 pre 当代码块。 */
#${APP_ID} .bcv-content {
  min-width: 0;
  width: 100%;
  max-width: 100%;
  margin-top: 11px;
  color: var(--bcv-text);
  font-size: 14.5px;
  line-height: 1.66;
  /* 容器本身不开横向滚动：overflow 会建立新的块格式化上下文，阻止子元素
     的 margin 穿透，评论区卡片间的缝隙与底部边缘因此露出底下的原生白底，
     深色主题下就是一条晃眼的白缝。真正的超宽内容（表格 / pre）各自保留
     内部滚动，见下。 */
  overflow-wrap: anywhere;
  word-break: break-word;
}

/*
 * 防溢出边界：旧帖可能包含固定宽度表格、超长链接、内联 width、
 * 大图、iframe 或连续英文字符。所有内容都必须留在主帖卡片内部。
 */
#${APP_ID} .bcv-content :where(
  div, p, section, article, aside, header, footer, figure, figcaption,
  ul, ol, li, dl, dt, dd, blockquote, pre, table, tbody, thead, tfoot,
  tr, td, th, iframe, object, embed, svg, canvas
) {
  min-width: 0 !important;
  max-width: 100% !important;
}

#${APP_ID} .bcv-content :where([width], [style*="width"], [style*="min-width"]) {
  max-width: 100% !important;
}

#${APP_ID} .bcv-content :where([style*="position"], [style*="left"], [style*="right"], [style*="transform"]) {
  position: static !important;
  left: auto !important;
  right: auto !important;
  transform: none !important;
}

#${APP_ID} .bcv-content :where([style*="margin-left"], [style*="margin-right"]) {
  margin-left: 0 !important;
  margin-right: 0 !important;
}

#${APP_ID} .bcv-content :where(a, span, code, kbd, samp, td, th) {
  overflow-wrap: anywhere !important;
  word-break: break-word !important;
}

#${APP_ID} .bcv-content table {
  display: block !important;
  width: 100% !important;
  max-width: 100% !important;
  overflow-x: auto !important;
  overflow-y: hidden !important;
  border-collapse: collapse;
  overscroll-behavior-inline: contain;
  -webkit-overflow-scrolling: touch;
}

#${APP_ID} .bcv-content :where(img, video, iframe, object, embed, svg, canvas) {
  max-width: 100% !important;
  height: auto !important;
}

#${APP_ID} .bcv-content :where(iframe, object, embed) {
  width: 100% !important;
}

#${APP_ID} .bcv-content pre {
  max-width: 100% !important;
  white-space: pre-wrap !important;
  overflow-wrap: anywhere !important;
  word-break: break-word !important;
}

#${APP_ID} .bcv-content:is(pre) {
  white-space: pre-wrap !important;
  overflow-wrap: anywhere !important;
  word-break: break-word !important;
}

#${APP_ID} .bcv-thread > .bcv-content {
  margin-top: 13px;
  font-size: 15px;
  line-height: 1.72;
}

#${APP_ID} .bcv-content > :first-child {
  margin-top: 0 !important;
}

#${APP_ID} .bcv-content > :last-child {
  margin-bottom: 0 !important;
}

#${APP_ID} .bcv-content p {
  margin: .32em 0;
}

#${APP_ID} .bcv-content > pre {
  margin: 0 !important;
  padding: 0 !important;
  border: 0 !important;
  border-radius: 0 !important;
  background: transparent !important;
  color: inherit !important;
  font: inherit !important;
  line-height: inherit !important;
  white-space: pre-wrap !important;
  overflow: visible !important;
}

#${APP_ID} .bcv-content pre:not(:only-child) {
  max-width: 100%;
  overflow: auto;
  margin: 7px 0 !important;
  padding: 9px 11px !important;
  border: 1px solid var(--bcv-line) !important;
  border-radius: 8px !important;
  background: var(--bcv-soft) !important;
  font-family: ui-monospace, "SFMono-Regular", Consolas, monospace !important;
  font-size: 12px !important;
  line-height: 1.52 !important;
}

#${APP_ID} .bcv-content img,
#${APP_ID} .bcv-content video {
  max-width: 100% !important;
  height: auto !important;
  border-radius: 8px !important;
}

#${APP_ID} .bcv-content blockquote,
#${APP_ID} .bcv-detected-quote {
  margin: 7px 0 !important;
  padding: 7px 9px !important;
  border: 0 !important;
  border-left: 2px solid color-mix(in srgb, var(--bcv-primary) 56%, var(--bcv-line)) !important;
  border-radius: 0 7px 7px 0 !important;
  background: var(--bcv-soft) !important;
  color: var(--bcv-text-2) !important;
  font-size: 13px !important;
  line-height: 1.55 !important;
}

html.${ROOT_CLASS}[data-bcv4-quotes="collapsed"]
#${APP_ID} .bcv-long-quote {
  /* 预览保留约 12-16 行，只有极长引用才会看到渐隐提示。 */
  max-height: 240px;
  overflow: hidden;
  -webkit-mask-image: linear-gradient(#000 82%, transparent);
  mask-image: linear-gradient(#000 82%, transparent);
}

/* 使用实际排版高度判断是否截断。宽屏上即使超过字数阈值，也可能完整显示。 */
#${APP_ID} .bcv-content .bcv-long-quote { display: block; }
#${APP_ID} .bcv-long-quote[data-expanded="true"],
#${APP_ID} .bcv-long-quote:not([data-overflow]) {
  -webkit-mask-image: none !important;
  mask-image: none !important;
}
#${APP_ID} .bcv-long-quote[data-expanded="true"] { max-height: none !important; }
#${APP_ID} .bcv-quote-toggle {
  display: none;
  margin: 3px 0 7px;
  padding: 5px 9px;
  border: 0;
  border-radius: 6px;
  color: var(--bcv-primary);
  background: var(--bcv-primary-soft);
  font: inherit;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}
html.${ROOT_CLASS}[data-bcv4-quotes="collapsed"]
#${APP_ID} .bcv-long-quote[data-overflow] + .bcv-quote-toggle { display: block; }
html.${ROOT_CLASS}[data-bcv4-quotes="collapsed"]
#${APP_ID} .bcv-long-quote:focus-within {
  max-height: none;
  mask-image: none;
}

/*
 * 文本级引用是包在 <span> 里的，必须转成块级。上面那套引用样式
 * （padding / border-left / background / margin）是按块级元素写的：内联元素
 * 跨行时背景会按行拆成互不相连的几段、border-left 只画在首行、上下 padding
 * 完全不参与布局——整块看着就是散架的。
 * 只挑 span 是为了不动到 font / pre 那两种，正常楼层的观感保持原样。
 */
#${APP_ID} span.bcv-detected-quote {
  display: block;
}

/* 「在 xxx 的大作中提到:」只是出处，压小压淡，让位给被引用的内容本身。
   用 em 而非固定 px，主帖与评论区引用字号不同也能同比缩放。 */
#${APP_ID} .bcv-quote-attribution {
  display: block;
  margin-bottom: 1px;
  color: var(--bcv-muted);
  font-size: .84em;
  font-weight: 500;
  line-height: 1.38;
  opacity: .9;
}

/*
 * 抬头本身已经是独立的块级行，原文里紧跟其后的那个 <br> 会再撑出一个空行，
 * 引用内容被推得老远。引用块前面的 <br> 同理——块级元素本就另起一行。
 */
#${APP_ID} .bcv-quote-attribution + br {
  display: none;
}

#${APP_ID} .bcv-content br:has(+ span.bcv-detected-quote) {
  display: none;
}

/* 分区标题。 */
#${APP_ID} .bcv-section-head {
  display: flex;
  align-items: baseline;
  gap: 6px;
  margin-top: 15px;
  margin-bottom: 6px;
  padding: 0 2px;
}

#${APP_ID} .bcv-section-head h2 {
  margin: 0;
  color: var(--bcv-text);
  font-size: 15px;
  font-weight: 745;
  letter-spacing: -.006em;
}

#${APP_ID} .bcv-section-head span {
  color: var(--bcv-muted);
  font-size: 11px;
}

/* 评论不是一张张大卡片，而是一组紧凑内容流。 */
#${APP_ID} .bcv-comments {
  overflow: hidden;
  border: 1px solid var(--bcv-line);
  border-radius: 10px;
  background: var(--bcv-surface);
}

#${APP_ID} .bcv-comment {
  display: grid;
  grid-template-columns: 28px minmax(0, 1fr);
  column-gap: 9px;
  padding: 9px 11px 8px;
  background: var(--bcv-surface);
  transition: background-color .12s ease;
}

#${APP_ID} .bcv-comment + .bcv-comment {
  border-top: 1px solid var(--bcv-line);
}

#${APP_ID} .bcv-comment:hover {
  background: color-mix(in srgb, var(--bcv-soft) 66%, var(--bcv-surface));
}

#${APP_ID} .bcv-comment[hidden],
#${APP_ID} .bcv-featured-box[hidden] {
  display: none !important;
}

#${APP_ID} .bcv-comment-main {
  min-width: 0;
}

#${APP_ID} .bcv-comment-head {
  min-height: 22px;
  gap: 4px;
}

#${APP_ID} .bcv-comment-head .bcv-author-main {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px;
}

#${APP_ID} .bcv-comment-time,
#${APP_ID} .bcv-floor {
  color: var(--bcv-muted);
  font-size: 10.5px;
  line-height: 1.3;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

#${APP_ID} .bcv-floor {
  margin-left: auto;
}

#${APP_ID} .bcv-comment .bcv-content {
  margin-top: 3px;
  font-size: 14px;
  line-height: 1.56;
}

/* 操作栏保持克制的配色与字号，但不再依赖悬停显形。 */
#${APP_ID} .bcv-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 2px;
  margin-top: 4px;
}

#${APP_ID} .bcv-action {
  display: inline-flex;
  align-items: center;
  /* 赞 / 踩 渲染成 <button>，需要抹掉浏览器默认外观，与 <a> 型动作一致。 */
  appearance: none;
  border: 0;
  background: transparent;
  font-family: inherit;
  cursor: pointer;
  /* 「楼主好评 (+2)」这排按钮属于次要操作，不该和正文抢注意力。基准尺寸
     按鼠标来定：指针精度高，19px 高足够点准。触屏另见下面的 pointer:coarse
     —— 那里会放大回可点的尺寸，缩小只针对鼠标。 */
  min-height: 19px;
  padding: 0 6px;
  border-radius: 5px;
  color: var(--bcv-muted) !important;
  font-size: 10px;
  font-weight: 620;
  line-height: 1;
  /* 此前是 opacity: .72，只有 hover 才变清晰。触屏没有 hover，
     回复 / 赞 / 踩 会永远显示成半透明，看着像被禁用。 */
  transition: background-color .12s ease, color .12s ease;
}

#${APP_ID} .bcv-action:hover {
  background: var(--bcv-primary-soft);
  color: var(--bcv-primary) !important;
}

/*
 * 触屏（以及手写笔等低精度指针）下手指落点误差远大于鼠标，19px 高、2px
 * 间距的按钮会挨得太近而误触——赞和踩就紧挨着，点错的代价是投反了票。
 * 这里恢复到可用的最小点击尺寸；缩小只作用于 pointer: fine 的场景。
 */
@media (pointer: coarse) {
  #${APP_ID} .bcv-actions {
    gap: 5px;
  }

  #${APP_ID} .bcv-action {
    min-height: 34px;
    padding: 3px 10px;
    border-radius: 6px;
    font-size: 12px;
  }
}

/* 精彩回复：与普通评论同构，仅用左侧色条区分，避免看成两套控件。
   色条用主色而非 --bcv-owner：琥珀色是「楼主」徽标的专用色，两者同屏时
   容易被误读成「精彩回复都来自楼主」。 */
#${APP_ID} .bcv-featured {
  border-color: color-mix(in srgb, var(--bcv-primary) 34%, var(--bcv-line));
}

/* 可折叠容器。宽度跟着正文列走，与「全部评论」对齐。 */
#${APP_ID} .bcv-featured-box {
  width: min(100%, var(--bcv-reading-width));
  margin: 15px auto 0;
}

#${APP_ID} .bcv-section-toggle {
  margin-top: 0;
  border-radius: 7px;
  cursor: pointer;
  user-select: none;
  /* 去掉浏览器默认的三角标记，右侧自绘「收起 / 展开」代替。 */
  list-style: none;
}

#${APP_ID} .bcv-section-toggle::-webkit-details-marker {
  display: none;
}

#${APP_ID} .bcv-section-toggle:hover {
  background: color-mix(in srgb, var(--bcv-soft) 70%, transparent);
}

/* 用文字而非箭头：论坛原生的精彩回复区就是「收起▲」，保持同一套说法。 */
#${APP_ID} .bcv-section-toggle::after {
  margin-left: auto;
  color: var(--bcv-muted);
  font-size: 11px;
  font-weight: 620;
  content: "收起";
}

#${APP_ID} .bcv-featured-box:not([open]) .bcv-section-toggle::after {
  content: "展开";
}

#${APP_ID} .bcv-featured-comment {
  border-left: 3px solid color-mix(in srgb, var(--bcv-primary) 52%, transparent);
}

#${APP_ID} .bcv-featured-comment a.bcv-floor:hover {
  color: var(--bcv-primary);
  text-decoration: underline;
}

#${APP_ID} .bcv-empty {
  padding: 22px 14px;
  color: var(--bcv-muted);
  font-size: 12px;
  text-align: center;
}

#${APP_ID} .bcv-bottom {
  display: flex;
  justify-content: stretch;
  margin-top: 10px;
}

#${APP_ID} .bcv-reply-panel {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 9px;
  width: 100%;
  min-height: 52px;
  padding: 9px 11px;
  border: 1px solid var(--bcv-line);
  border-radius: 11px;
  background: var(--bcv-surface);
}

#${APP_ID} .bcv-reply-copy {
  min-width: 150px;
  margin-right: auto;
}

#${APP_ID} .bcv-reply-title {
  color: var(--bcv-text);
  font-size: 13px;
  font-weight: 730;
  line-height: 1.35;
}

#${APP_ID} .bcv-reply-hint {
  margin-top: 1px;
  color: var(--bcv-muted);
  font-size: 10.5px;
  line-height: 1.35;
}

#${APP_ID} .bcv-anonymous-toggle {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 31px;
  padding: 4px 8px;
  border: 1px solid var(--bcv-line);
  border-radius: 8px;
  background: var(--bcv-soft);
  color: var(--bcv-text-2);
  font-size: 11.5px;
  font-weight: 650;
  cursor: pointer;
  user-select: none;
}

#${APP_ID} .bcv-anonymous-toggle:hover {
  border-color: color-mix(in srgb, var(--bcv-primary) 35%, var(--bcv-line));
  background: var(--bcv-primary-soft);
  color: var(--bcv-primary);
}

#${APP_ID} .bcv-anonymous-toggle input {
  width: 15px !important;
  height: 15px !important;
  min-height: 0 !important;
  margin: 0 !important;
  accent-color: var(--bcv-primary);
  cursor: pointer;
}

#${APP_ID} .bcv-anonymous-toggle[data-disabled="true"] {
  opacity: .52;
  cursor: not-allowed;
}

#${APP_ID} .bcv-primary {
  min-height: 31px;
  padding: 5px 13px;
  border-color: var(--bcv-primary);
  background: var(--bcv-primary);
  color: var(--bcv-on-primary);
}

#${APP_ID} .bcv-primary:hover {
  background: color-mix(in srgb, var(--bcv-primary) 88%, #000);
  color: var(--bcv-on-primary);
}

@media (max-width: 680px) {
  /* 必须带上属性选择器：上面的档位规则是 (0,2,1)，这里若只写
     html.${ROOT_CLASS} 就是 (0,1,1)，会被档位盖过——手机上不该受桌面
     宽度偏好影响，一律占满。 */
  html.${ROOT_CLASS}[data-bcv4-width] {
    --bcv-reading-width: 100%;
  }

  #${APP_ID} {
    width: min(calc(100% - 10px), var(--bcv-reading-width));
    margin-top: 4px;
  }

  #${APP_ID} .bcv-toolbar {
    top: 3px;
    min-height: 34px;
    overflow-x: auto;
    scrollbar-width: none;
  }

  #${APP_ID} .bcv-toolbar::-webkit-scrollbar {
    display: none;
  }

  #${APP_ID} .bcv-toolbar-title {
    display: none;
  }

  #${APP_ID} .bcv-toolbar .bcv-button {
    min-height: 36px;
    font-size: 13px;
    flex: 1 0 auto;
  }
  /* 手机正文已按视口自动铺满，不提供点了也不生效的宽度开关。 */
  #${APP_ID} .bcv-toolbar .bcv-width { display: none; }

  #${APP_ID} .bcv-thread {
    padding: 15px 13px 14px;
    border-radius: 10px;
  }

  #${APP_ID} .bcv-thread-title {
    font-size: 20px;
  }

  #${APP_ID} .bcv-comments {
    border-radius: 9px;
  }

  #${APP_ID} .bcv-comment {
    grid-template-columns: 25px minmax(0, 1fr);
    column-gap: 7px;
    padding: 11px 10px 9px;
  }

  #${APP_ID} .bcv-comment > .bcv-avatar {
    width: 25px;
    height: 25px;
    border-radius: 6px;
  }

  /* 此前窄屏直接 display:none 把时间戳整个抹掉，等于凭空丢一条信息。
     改为允许头部换行，时间和楼层挤不下时另起一行而不是消失。 */
  #${APP_ID} .bcv-comment-head {
    flex-wrap: wrap;
    row-gap: 2px;
  }

  #${APP_ID} .bcv-comment .bcv-content {
    font-size: 15px;
    line-height: 1.65;
  }

  #${APP_ID} .bcv-thread > .bcv-content { font-size: 16px; }
  #${APP_ID} .bcv-comment-time, #${APP_ID} .bcv-floor, #${APP_ID} .bcv-meta { font-size: 12px; }

  #${APP_ID} .bcv-reply-panel {
    align-items: stretch;
    gap: 7px;
  }

  #${APP_ID} .bcv-reply-copy {
    flex: 1 0 100%;
  }

  #${APP_ID} .bcv-anonymous-toggle,
  #${APP_ID} .bcv-reply-panel .bcv-primary {
    flex: 1 1 auto;
    justify-content: center;
  }
}

@media (max-width: 369px) {
  #${APP_ID} .bcv-toolbar { padding: 4px; gap: 1px; }
  #${APP_ID} .bcv-toolbar .bcv-button { padding-inline: 3px; font-size: 12px; }
}

@media (prefers-reduced-motion: reduce) {
  html.${PRELOAD_CLASS} body::before { animation: none; }
  #${APP_ID} .bcv-action, #${APP_ID} .bcv-button, #${APP_ID} .bcv-comment { transition: none; }
}
`;

  function injectStyle(value) {
    if (typeof GM_addStyle === 'function') {
      GM_addStyle(value);
      return;
    }

    const style = document.createElement('style');
    style.textContent = value;
    (document.head || document.documentElement).appendChild(style);
  }

  function nodeText(node) {
    return (node?.textContent || '').replace(/\s+/g, ' ').trim();
  }

  function innerText(node) {
    return (node?.innerText || node?.textContent || '').replace(/\r/g, '');
  }

  function unique(nodes) {
    return [...new Set(nodes.filter(Boolean))];
  }

  function collectPostNodes(root = document) {
    const tables = [...root.querySelectorAll('table.article')]
      .filter((node) => !node.closest(`#${APP_ID}`));
    if (tables.length) return tables;

    const wraps = [...root.querySelectorAll('.a-wrap')]
      .filter((node) => !node.closest(`#${APP_ID}`))
      .filter((node) => !node.parentElement?.closest('.a-wrap'));
    if (wraps.length) return wraps;

    const contents = [...root.querySelectorAll('.a-content-wrap')]
      .filter((node) => !node.closest(`#${APP_ID}`));

    return unique(contents.map((node) => (
      node.closest('table') || node.closest('.article') || node.parentElement
    )));
  }

  function visibleSourceText(root) {
    if (!root) return '';

    const blockTags = new Set([
      'ADDRESS', 'ARTICLE', 'ASIDE', 'BLOCKQUOTE', 'DIV', 'DL', 'DT', 'DD',
      'FIGCAPTION', 'FIGURE', 'FOOTER', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6',
      'HEADER', 'HR', 'LI', 'MAIN', 'NAV', 'OL', 'P', 'PRE', 'SECTION',
      'TABLE', 'TBODY', 'THEAD', 'TFOOT', 'TR', 'UL',
    ]);

    let result = '';
    const addBreak = () => {
      if (result && !result.endsWith('\n')) result += '\n';
    };

    const walk = (node, isRoot = false) => {
      if (node.nodeType === Node.TEXT_NODE) {
        result += node.nodeValue || '';
        return;
      }

      if (node.nodeType !== Node.ELEMENT_NODE) return;
      if (!isRoot && shouldDropOriginalNode(node)) return;

      if (node.tagName === 'BR') {
        addBreak();
        return;
      }

      const isBlock = blockTags.has(node.tagName);
      if (isBlock) addBreak();
      [...node.childNodes].forEach((child) => walk(child, false));
      if (isBlock) addBreak();
    };

    walk(root, true);
    return result.replace(/\r/g, '');
  }

  function getContentSource(post) {
    const selectors = [
      '.a-content-wrap',
      '.a-content',
      '.article-content',
      'td.a-content',
      'pre',
      'td p',
    ];

    const candidates = unique(
      selectors.flatMap((selector) => [...post.querySelectorAll(selector)])
    ).filter((node) => !node.closest(`#${APP_ID}`));

    if (!candidates.length) return null;

    let best = null;
    let bestScore = -Infinity;

    for (const candidate of candidates) {
      const raw = visibleSourceText(candidate);
      if (!raw.trim()) continue;

      let score = 0;
      const length = raw.length;
      const nestedContentCount = candidate.querySelectorAll(
        '.a-content-wrap, .a-content, .article-content, td.a-content'
      ).length;

      if (/发信人\s*[：:]/i.test(raw)) score += 110;
      if (/标\s*题\s*[：:]/i.test(raw)) score += 45;
      if (/发信站\s*[：:]/i.test(raw)) score += 75;
      if (/※\s*来源\s*[：:]/i.test(raw)) score += 24;
      if (candidate.matches('.a-content-wrap')) score += 36;
      if (candidate.matches('pre')) score += 18;

      // 含有精彩回复聚合区的上层容器通常不是实际单楼正文。
      if (/精彩回复/.test(raw) && /第\s*\d+\s*楼/.test(raw)) score -= 150;
      if (nestedContentCount > 1) score -= nestedContentCount * 28;
      if (length > 12000) score -= 80;
      if (length < 8) score -= 100;

      // 在得分相近时优先更深、更聚焦的节点。
      let nodeDepth = 0;
      let current = candidate;
      while (current && current !== post) {
        nodeDepth += 1;
        current = current.parentElement;
      }
      score += Math.min(nodeDepth, 12) * 2;

      if (score > bestScore) {
        best = candidate;
        bestScore = score;
      }
    }

    return best || candidates[0];
  }

  function findHeaderField(source, labelPattern, rightBoundaryPatterns = []) {
    const label = labelPattern.exec(source);
    if (!label) return '';

    const startIndex = label.index + label[0].length;
    const rest = source.slice(startIndex);
    let endIndex = rest.length;

    for (const pattern of rightBoundaryPatterns) {
      const match = pattern.exec(rest);
      if (match && match.index < endIndex) endIndex = match.index;
    }

    return rest.slice(0, endIndex).trim();
  }

  function parseBbsHeader(raw) {
    const source = String(raw || '').replace(/\r/g, '');

    const senderId = findHeaderField(
      source,
      /发信人\s*[：:]\s*/i,
      [
        /\n\s*信区\s*[：:]/i,
        /信区\s*[：:]/i,
        /\n\s*标\s*题\s*[：:]/i,
        /标\s*题\s*[：:]/i,
        /\n\s*发信站\s*[：:]/i,
        /发信站\s*[：:]/i,
      ],
    ).match(/^([^\s(，,]+)/)?.[1] || '';

    const board = findHeaderField(
      source,
      /信区\s*[：:]\s*/i,
      [
        /\n\s*标\s*题\s*[：:]/i,
        /标\s*题\s*[：:]/i,
        /\n\s*发信站\s*[：:]/i,
        /发信站\s*[：:]/i,
      ],
    ).match(/^([^\s，,]+)/)?.[1] || '';

    // 标题只允许位于明确的“标 题:”和后续“发信站:”之间。
    // 只出现标题标签、但没有发信站右边界时直接放弃该候选。
    const titleLabel = /标\s*题\s*[：:]\s*/i.exec(source);
    let titleRaw = '';

    if (titleLabel) {
      const afterTitle = source.slice(
        titleLabel.index + titleLabel[0].length,
      );
      const stationBoundary = /(?:\n\s*)?发信站\s*[：:]/i.exec(afterTitle);

      if (stationBoundary) {
        titleRaw = afterTitle.slice(0, stationBoundary.index).trim();
      }
    }

    const station = findHeaderField(
      source,
      /发信站\s*[：:]\s*/i,
      [
        /\n\s*\n/,
        /\n\s*--\s*(?:\n|$)/,
      ],
    ).split('\n')[0].trim();

    const timeMatch = station.match(/\(([^)]+)\)/);

    return {
      senderId: senderId.trim(),
      board: board.trim(),
      title: normalizeHeaderTitle(titleRaw),
      station,
      time: timeMatch?.[1]?.trim() || '',
    };
  }

  function normalizeHeaderTitle(value) {
    return String(value || '')
      .replace(/\u00a0/g, ' ')
      .replace(/\s+/g, ' ')
      .replace(/^Re\s*:\s*/i, '')
      // 仅剥离“真正泄漏进来的表头字段”：必须带冒号，且位于串首或空白/逗号之后。
      // 冒号一旦可选、边界一旦缺失，正文里的“信区/发信站/作者”等常用词
      // 会把标题从该词处整段吞掉（如“新人请问信区怎么切换”→“新人请问”）。
      .replace(
        /(?:^|[\s，,])(?:发信站|发信人|信区|作者)\s*[：:][\s\S]*$/i,
        '',
      )
      .trim();
  }

  function compactBbsTime(value) {
    if (!value) return '';

    const match = value.match(
      /(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)\s+(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+(\d{1,2})\s+(\d{2}:\d{2})(?::\d{2})?\s+(\d{4})/i,
    );

    if (!match) return value;

    const months = {
      Jan: '01', Feb: '02', Mar: '03', Apr: '04',
      May: '05', Jun: '06', Jul: '07', Aug: '08',
      Sep: '09', Oct: '10', Nov: '11', Dec: '12',
    };

    const month = months[
      match[1][0].toUpperCase() + match[1].slice(1, 3).toLowerCase()
    ] || match[1];

    const day = match[2].padStart(2, '0');
    const year = match[4];
    const currentYear = String(new Date().getFullYear());

    return year === currentYear
      ? `${month}-${day} ${match[3]}`
      : `${year}-${month}-${day} ${match[3]}`;
  }

  function getVisibleAuthor(post) {
    const candidate = post.querySelector(
      '.u-name a, .u-name, .a-user-name, a[href*="/user/query/"], a[href*="user/query"]'
    );
    return nodeText(candidate);
  }

  function getAuthorLink(post) {
    return post.querySelector(
      '.u-name a, .a-user-name a, a[href*="/user/query/"], a[href*="user/query"]'
    )?.href || '';
  }

  function isAnonymousName(name) {
    return !name || /匿名|anonymous/i.test(name);
  }

  function shortAnonymousId(senderId) {
    if (!senderId) return '';
    const hash = senderId.match(/#([^#\s]+)$/);
    return hash ? `#${hash[1]}` : senderId;
  }

  function getAuthorInfo(post, header) {
    const visible = getVisibleAuthor(post);
    const authorLink = getAuthorLink(post);
    const anonymous = isAnonymousName(visible);
    const displayName = anonymous ? '匿名用户' : (visible || header.senderId || '未知用户');
    const alias = anonymous ? shortAnonymousId(header.senderId) : '';
    const key = anonymous && (!header.senderId || /^(匿名(?:用户)?|anonymous|iwhisper)$/i.test(header.senderId))
      ? '' : header.senderId || authorLink || visible;

    return {
      displayName,
      alias,
      key,
      link: authorLink,
      anonymous,
    };
  }

  function getAvatar(post, author) {
    const avatar = document.createElement('div');
    avatar.className = 'bcv-avatar';
    avatar.setAttribute('aria-hidden', 'true');

    const imageCandidate = findAvatarImage(post);

    if (imageCandidate) {
      const image = document.createElement('img');
      const source = (
        imageCandidate.currentSrc ||
        imageCandidate.getAttribute('data-src') ||
        imageCandidate.getAttribute('data-original') ||
        imageCandidate.src
      );

      image.src = source;

      if (imageCandidate.srcset) {
        image.srcset = imageCandidate.srcset;
      }

      if (imageCandidate.sizes) {
        image.sizes = imageCandidate.sizes;
      }

      image.alt = '';
      image.loading = 'lazy';
      image.decoding = 'async';
      avatar.appendChild(image);

      return avatar;
    }

    const background = findAvatarBackground(post);

    if (background) {
      const image = document.createElement('span');
      image.className = 'bcv-avatar-image';
      image.style.backgroundImage = background;
      avatar.appendChild(image);

      return avatar;
    }

    avatar.classList.add('bcv-avatar-fallback');
    avatar.innerHTML = AVATAR_FALLBACK_SVG;

    if (author.anonymous) {
      avatar.title = '匿名用户';
    }

    return avatar;
  }

  /** 直接用一个已知的图片地址造头像，供精彩回复这类结构简单的来源使用。 */
  function makeAvatarFromSrc(src) {
    const avatar = document.createElement('div');
    avatar.className = 'bcv-avatar';
    avatar.setAttribute('aria-hidden', 'true');

    if (src && isSafeUrl(src, true)) {
      const image = document.createElement('img');
      image.src = src;
      image.alt = '';
      image.loading = 'lazy';
      image.decoding = 'async';
      avatar.appendChild(image);
      return avatar;
    }

    avatar.classList.add('bcv-avatar-fallback');
    avatar.innerHTML = AVATAR_FALLBACK_SVG;
    return avatar;
  }

  function findAvatarImage(post) {
    const preferredSelectors = [
      '.a-left .u-img img',
      '.a-left .userface img',
      '.a-left .avatar img',
      '.a-left [class*="avatar"] img',
      '.a-left [class*="face"] img',
      '.a-user .u-img img',
      '.a-user .userface img',
      '.a-user .avatar img',
      '.u-info .avatar img',
      '.u-info .userface img',
      'img.userface',
      'img.avatar',
      'img[class*="avatar"]',
      'img[class*="userface"]',
      'img[src*="/face/"]',
      'img[src*="userface"]',
      'img[src*="avatar"]',
      '.a-left img',
      '.a-user img',
      '.u-info img',
      'td.a-left img',
    ];

    const candidates = unique(
      preferredSelectors.flatMap((selector) => [
        ...post.querySelectorAll(selector),
      ]),
    );

    let best = null;
    let bestScore = -Infinity;

    for (const image of candidates) {
      const score = scoreAvatarImage(image, post);

      if (score > bestScore) {
        best = image;
        bestScore = score;
      }
    }

    return bestScore >= 30 ? best : null;
  }

  function scoreAvatarImage(image, post) {
    const source = (
      image.currentSrc ||
      image.getAttribute('data-src') ||
      image.getAttribute('data-original') ||
      image.src ||
      image.getAttribute('src') ||
      ''
    ).toLowerCase();

    const descriptor = [
      image.className,
      image.id,
      image.alt,
      image.title,
      image.parentElement?.className,
      image.parentElement?.id,
    ].join(' ').toLowerCase();

    const width = Number(
      image.naturalWidth ||
      image.getAttribute('width') ||
      image.clientWidth ||
      0
    );

    const height = Number(
      image.naturalHeight ||
      image.getAttribute('height') ||
      image.clientHeight ||
      0
    );

    let score = 0;

    if (/avatar|userface|portrait|head(?:pic|shot)?|头像/.test(descriptor)) score += 85;
    if (/avatar|userface|portrait|face\/|head(?:pic|shot)?/.test(source)) score += 60;
    if (image.closest('.a-left, .a-user, .u-info, [class*="user-info"]')) score += 24;
    if (width >= 30 && height >= 30) score += 18;
    if (width >= 48 && height >= 48) score += 8;
    if (Math.abs(width - height) <= Math.max(width, height) * .35) score += 8;

    if (/icon|emoji|emot|smile|face\/em|grade|level|medal|star|gender|male|female|online|offline|logo|badge|rank|arrow|reply|quote/.test(`${source} ${descriptor}`)) {
      score -= 120;
    }

    if ((width > 0 && width <= 22) || (height > 0 && height <= 22)) score -= 70;
    if (!source || source.startsWith('data:image/gif;base64,r0lgodlhaqab')) score -= 100;
    if (image.closest('.a-content-wrap, .a-content, .article-content')) score -= 100;
    if (!post.contains(image)) score -= 100;

    return score;
  }

  function findAvatarBackground(post) {
    const candidates = post.querySelectorAll(
      [
        '.a-left .u-img',
        '.a-left .userface',
        '.a-left .avatar',
        '.a-left [class*="avatar"]',
        '.a-left [class*="userface"]',
        '.a-user .u-img',
        '.a-user .userface',
        '.a-user .avatar',
        '.u-info .avatar',
        '.u-info .userface',
      ].join(','),
    );

    for (const node of candidates) {
      const inline = node.style?.backgroundImage;
      const computed = getComputedStyle(node).backgroundImage;
      const value = inline && inline !== 'none' ? inline : computed;

      if (
        value &&
        value !== 'none' &&
        /url\(/i.test(value) &&
        !/icon|emoji|grade|level|medal|star|logo|badge/i.test(value)
      ) {
        return value;
      }
    }

    return '';
  }

  function cloneContent(source) {
    const clone = cloneVisibleContent(source);

    // 精彩回复区块由 collectFeaturedReplies() 单独解析成卡片，正文里必须
    // 先整块摘掉。顺序有两个硬约束：
    //   1. 必须早于下面的剥离 id，否则 #nice_view 选择器会失效；
    //   2. 必须早于按类名批量删除，否则「收起/展开」控件（位于 .a-func 内）
    //      会先被删掉，removeFeaturedReplyBlock 的文本判定随之失效，
    //      整块就会残留下来——只剩名字和正文，赞踩和控件全没了。
    clone.querySelectorAll?.('#nice_view, .a-nice-comment, .a-nice-comment-divline')
      ?.forEach((node) => node.remove());
    removeFeaturedReplyBlock(clone);

    clone.removeAttribute?.('id');
    clone.querySelectorAll?.('[id]').forEach((node) => node.removeAttribute('id'));

    clone.querySelectorAll?.(
      'script, style, link[rel="stylesheet"], template, noscript, form, input, textarea, select, button'
    ).forEach((node) => node.remove());

    // 删除被正文容器一并包进来的旧版操作区、投票区和推荐回复区。
    clone.querySelectorAll?.([
      '.a-reply', '.a-func', '.a-action', '.a-control', '.a-operate',
      '.a-share', '.a-vote', '.a-score', '.a-best', '.a-recommend',
      '.recommend', '.hot-reply', '.best-reply', '[class*="recommend-reply"]',
      '[class*="featured"]', '[class*="best-repl"]', '[class*="hot-repl"]',
    ].join(','))?.forEach((node) => node.remove());

    stripUnsafeMarkup(clone);
    stripLeadingBbsHeader(clone);
    stripTrailingSource(clone);
    sanitizeLegacyLayout(clone);
    trimEmptyEdges(clone);

    clone.className = 'bcv-content';
    enhanceQuotes(clone);
    return clone;
  }

  /**
   * 只复制原页面中实际参与布局的正文节点。
   * 论坛同时保留桌面版、移动版、摘要及精彩回复副本；这些节点原本
   * 依赖祖先选择器 display:none，脱离原结构后会错误显示。
   */
  function cloneVisibleContent(source) {
    if (!source) return document.createElement('div');

    const clone = source.cloneNode(true);
    const originals = [source, ...source.querySelectorAll('*')];
    const copies = [clone, ...clone.querySelectorAll('*')];
    const removals = [];

    for (let index = 1; index < originals.length; index += 1) {
      const original = originals[index];
      const copy = copies[index];
      if (!copy) continue;

      if (shouldDropOriginalNode(original)) {
        removals.push(copy);
      }
    }

    // 从深层开始删除，避免父节点删除后再操作其子节点。
    removals.reverse().forEach((node) => node.remove());
    return clone;
  }

  function shouldDropOriginalNode(node) {
    if (!(node instanceof Element)) return false;
    if (node.hidden) return true;
    if (node.getAttribute('aria-hidden') === 'true') return true;
    if (node.matches('script, style, template, noscript, input[type="hidden"]')) return true;

    const inlineDisplay = node.style?.display;
    if (inlineDisplay === 'none') return true;

    try {
      const style = getComputedStyle(node);
      // visibility 被首屏预隐藏规则继承，因此这里只判断 display/content-visibility。
      if (style.display === 'none' || style.contentVisibility === 'hidden') return true;
    } catch {
      // DOM 尚未完成挂载时保留节点，交给后续文本边界清洗。
    }

    return false;
  }

  /**
   * 判断节点是否位于原页面中某个被隐藏的副本内。
   * 论坛会同时输出桌面版与移动版操作栏，其中一份靠祖先的 display:none 隐藏。
   *
   * 不能用 getClientRects()/offsetParent 判断：重建视图时帖子节点自身还带着
   * bcv4-original-post（display:none），那会把所有操作栏一并误判为隐藏。
   * 逐个祖先检查 computed display 则不受影响——display:none 的父节点不会把
   * 子节点的 computed display 也变成 none。
   */
  function isHiddenWithin(node, boundary) {
    let current = node;

    while (current && current !== boundary) {
      if (shouldDropOriginalNode(current)) return true;
      current = current.parentElement;
    }

    return false;
  }

  /**
   * 判断抓取来的 URL 是否可以安全地写回新 UI。
   * 相对地址一律放行；带协议的只放行 http/https/mailto/tel。
   * javascript: 与 vbscript: 一旦被复制到 <a href> 或赋给 location.href
   * 就会直接执行。
   */
  function isSafeUrl(value, allowDataImage = false) {
    const raw = String(value ?? '')
      .replace(/[\u0000-\u0020\u007f]/g, '')
      .trim();

    if (!raw) return false;
    if (!/^[a-z][a-z0-9+.-]*:/i.test(raw)) return true;
    if (/^(?:https?|mailto|tel):/i.test(raw)) return true;

    return allowDataImage && /^data:image\/(?:png|jpe?g|gif|webp|bmp);/i.test(raw);
  }

  /**
   * 论坛正文是被 cloneNode(true) 整段搬进新 UI 的。cloneNode 不会复制
   * addEventListener 注册的监听器，但会原样保留 onclick / onerror 这类
   * 内联属性；只删掉 <script> 元素并不足以阻止 <img src=x onerror=...>
   * 在插入文档时触发。
   */
  function stripUnsafeMarkup(root) {
    if (!root) return;

    [root, ...root.querySelectorAll('*')].forEach((node) => {
      if (!node?.attributes) return;

      [...node.attributes].forEach((attribute) => {
        const name = attribute.name.toLowerCase();

        if (name.startsWith('on') || name === 'srcdoc') {
          node.removeAttribute(attribute.name);
          return;
        }

        if (!['href', 'src', 'xlink:href', 'action', 'formaction'].includes(name)) return;

        const allowDataImage = name === 'src' || name === 'xlink:href';
        if (!isSafeUrl(attribute.value, allowDataImage)) {
          node.removeAttribute(attribute.name);
        }
      });
    });
  }

  function sanitizeLegacyLayout(root) {
    root.querySelectorAll('*').forEach((node) => {
      if (!(node instanceof HTMLElement || node instanceof SVGElement)) return;

      node.removeAttribute('width');
      node.removeAttribute('height');
      node.removeAttribute('align');

      const style = node.style;
      if (!style) return;

      const unsafe = [
        'width', 'min-width', 'max-width',
        'height', 'min-height',
        'position', 'left', 'right', 'top', 'bottom',
        'transform', 'translate',
        'float', 'clear',
        'margin-left', 'margin-right',
      ];

      unsafe.forEach((property) => style.removeProperty(property));

      if (!style.cssText.trim()) {
        node.removeAttribute('style');
      }
    });
  }

  function removeFeaturedReplyBlock(root) {
    const candidates = [...root.querySelectorAll('section, div, table, ul')]
      .sort((a, b) => depth(b) - depth(a));

    for (const node of candidates) {
      const value = nodeText(node);
      if (
        value.length < 2500 &&
        /^精彩回复/.test(value) &&
        /(收起|展开)/.test(value) &&
        /第\s*\d+\s*楼/.test(value)
      ) {
        node.remove();
      }
    }
  }

  function depth(node) {
    let count = 0;
    let current = node;
    while (current?.parentElement) {
      count += 1;
      current = current.parentElement;
    }
    return count;
  }

  function buildTextMap(root) {
    const blockTags = new Set([
      'ADDRESS', 'ARTICLE', 'ASIDE', 'BLOCKQUOTE', 'DIV', 'DL', 'FIELDSET',
      'FIGCAPTION', 'FIGURE', 'FOOTER', 'FORM', 'H1', 'H2', 'H3', 'H4',
      'H5', 'H6', 'HEADER', 'HR', 'LI', 'MAIN', 'NAV', 'OL', 'P', 'PRE',
      'SECTION', 'TABLE', 'TR', 'UL',
    ]);

    let value = '';
    const points = [];

    const addNewline = () => {
      if (!value.endsWith('\n')) {
        value += '\n';
        points.push(null);
      }
    };

    const walk = (node) => {
      if (node.nodeType === Node.TEXT_NODE) {
        const textValue = node.nodeValue || '';
        for (let index = 0; index < textValue.length; index += 1) {
          value += textValue[index];
          points.push({ node, offset: index });
        }
        return;
      }

      if (node.nodeType !== Node.ELEMENT_NODE) return;
      const tag = node.tagName;

      if (tag === 'BR') {
        addNewline();
        return;
      }

      const isBlock = blockTags.has(tag);
      if (isBlock && value && !value.endsWith('\n')) addNewline();
      [...node.childNodes].forEach(walk);
      if (isBlock && !value.endsWith('\n')) addNewline();
    };

    [...root.childNodes].forEach(walk);
    return { value, points };
  }

  function deleteMappedRange(root, map, start, end) {
    let startPoint = null;
    let endPoint = null;

    for (let index = Math.max(0, start); index < map.points.length; index += 1) {
      if (map.points[index]) {
        startPoint = map.points[index];
        break;
      }
    }

    for (let index = Math.min(end - 1, map.points.length - 1); index >= 0; index -= 1) {
      if (map.points[index]) {
        endPoint = map.points[index];
        break;
      }
    }

    if (!endPoint) return false;

    const range = document.createRange();
    if (startPoint) range.setStart(startPoint.node, startPoint.offset);
    else range.setStart(root, 0);
    range.setEnd(endPoint.node, endPoint.offset + 1);
    range.deleteContents();
    return true;
  }

  /**
   * 把文本映射中的一段包进新元素，deleteMappedRange 的“保留”版本。
   *
   * 精彩回复里的引用没有 font/pre 这类可以直接挂类名的包裹元素，只能按
   * 文本定位后自行包一层。
   */
  function wrapMappedRange(root, map, start, end, className) {
    let startPoint = null;
    let endPoint = null;

    for (let index = Math.max(0, start); index < map.points.length; index += 1) {
      if (map.points[index]) {
        startPoint = map.points[index];
        break;
      }
    }

    for (let index = Math.min(end - 1, map.points.length - 1); index >= 0; index -= 1) {
      if (map.points[index]) {
        endPoint = map.points[index];
        break;
      }
    }

    if (!startPoint || !endPoint) return null;

    const wrapper = document.createElement('span');
    wrapper.className = className;

    try {
      const range = document.createRange();
      range.setStart(startPoint.node, startPoint.offset);
      range.setEnd(endPoint.node, endPoint.offset + 1);
      wrapper.appendChild(range.extractContents());
      range.insertNode(wrapper);
    } catch {
      // 区间跨越了无法安全重组的边界，宁可不加高亮也不要破坏正文。
      return null;
    }

    return wrapper;
  }

  function stripLeadingBbsHeader(root) {
    const map = buildTextMap(root);
    const text = map.value;
    const headerStart = text.search(/发信人\s*[：:]/i);
    if (headerStart < 0) return;

    const tail = text.slice(headerStart);
    const titleMatch = tail.match(/标\s*题\s*[：:]/i);
    const stationMatch = tail.match(/发信站\s*[：:]/i);

    if (!titleMatch || !stationMatch) return;
    if (titleMatch.index > 320 || stationMatch.index > 620) return;
    if (stationMatch.index <= titleMatch.index) return;

    let headerEnd = -1;
    const stationTail = tail.slice(stationMatch.index);

    // 标准站内头通常以“), 站内”结束，即使原 DOM 没有换行也能识别。
    const stationLine = stationTail.match(
      /^发信站\s*[：:][\s\S]{0,320}?(?:站内|\)\s*)(?:\s*\n+|\s{2,}|$)/i
    );

    if (stationLine) {
      headerEnd = headerStart + stationMatch.index + stationLine[0].length;
    } else {
      const newline = text.indexOf('\n', headerStart + stationMatch.index);
      if (newline >= 0) headerEnd = newline + 1;
    }

    if (headerEnd < 0) return;

    const prefix = text.slice(0, headerStart);
    const prefixLooksDuplicated = (
      headerStart <= 520 ||
      /精彩回复|※\s*来源|第\s*\d+\s*楼\s*赞|收起\s*[▲△]/.test(prefix)
    );

    if (!prefixLooksDuplicated) return;
    deleteMappedRange(root, map, 0, headerEnd);
  }

  function stripTrailingSource(root) {
    const map = buildTextMap(root);
    // 必须从“--”本身开始删除；若从前一个换行开始，文本映射会跨过
    // 不产生字符的图片/视频节点，误删紧邻来源尾注的媒体内容。
    let match = map.value.match(/--\s*\n\s*※\s*来源[：:][\s\S]{0,500}$/i);
    if (!match) {
      // 无分隔符时只匹配独立一行的本站尾注，保留正文中提到的来源。
      match = map.value.match(/※[ \t]*来源[：:][ \t]*北邮人论坛(?:[ \t]*\[[^\]\n]{1,200}\])?\s*$/);
      if (!match || map.value[match.index - 1] !== '\n') return;
    }
    deleteMappedRange(root, map, match.index, map.value.length);
  }

  function trimEmptyEdges(root) {
    const removable = (node) => {
      if (node.nodeType === Node.TEXT_NODE) return !(node.nodeValue || '').trim();
      if (node.nodeType !== Node.ELEMENT_NODE) return false;
      if (node.tagName === 'BR') return true;
      // querySelector 只看后代，图片直接位于正文首尾时要保留节点自身。
      const media = 'img, video, iframe, audio, object';
      return !nodeText(node) && !node.matches(media) && !node.querySelector(media);
    };

    while (root.firstChild && removable(root.firstChild)) root.firstChild.remove();
    while (root.lastChild && removable(root.lastChild)) root.lastChild.remove();
  }

  // 引用抬头：【 在 IWhisper#710 的大作中提到: 】
  const QUOTE_ATTRIBUTION_PATTERN =
    /【\s*在\s*[^【】\n]{1,120}?的大作中提到\s*[:：]?\s*】/;

  /**
   * 在纯文本里框出一段 BBS 引用：抬头行，加上紧随其后所有以 ":" 开头的行。
   *
   * 抽成不碰 DOM 的纯函数是有意为之——范围算错会连正文一起吞掉，而这是
   * 这次改动里唯一能被真正测试的部分。返回 [start, end) 的字符下标。
   */
  function findQuoteRegion(source, fromIndex = 0) {
    const text = String(source ?? '');
    const match = QUOTE_ATTRIBUTION_PATTERN.exec(text.slice(fromIndex));
    if (!match) return null;

    const start = fromIndex + match.index;
    let end = start + match[0].length;

    while (end < text.length) {
      const lineStart = text[end] === '\n' ? end + 1 : end;
      if (lineStart >= text.length) break;

      const newline = text.indexOf('\n', lineStart);
      const lineEnd = newline === -1 ? text.length : newline;

      // 引用正文每行以 ":" 或 "：" 起头；一旦不是就说明回到了本人发言。
      if (!/^\s*[:：]/.test(text.slice(lineStart, lineEnd))) break;
      end = lineEnd;
    }

    return { start, end };
  }

  function enhanceQuotes(content) {
    content.querySelectorAll('blockquote').forEach((quote) => {
      if (nodeText(quote).length > LONG_QUOTE_THRESHOLD) quote.classList.add('bcv-long-quote');
    });

    content.querySelectorAll('font, pre').forEach((node) => {
      const value = nodeText(node);
      if (/在\s*.+\s*的大作中提到|原文由|引用/i.test(value)) {
        node.classList.add('bcv-detected-quote');
        if (value.length > LONG_QUOTE_THRESHOLD) node.classList.add('bcv-long-quote');
      }
    });

    wrapPlainTextQuote(content);
    dimQuoteAttribution(content);

    // 嵌套引用只在最外层放一个按钮，展开单条不会改写全局偏好。
    content.querySelectorAll('.bcv-long-quote').forEach((quote) => {
      if (quote.parentElement.closest('.bcv-long-quote')) {
        quote.classList.remove('bcv-long-quote');
        return;
      }
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'bcv-quote-toggle';
      button.textContent = '展开这条引用';
      button.setAttribute('aria-expanded', 'false');
      button.addEventListener('click', () => setQuoteExpanded(quote, quote.dataset.expanded !== 'true'));
      quote.after(button);
    });
  }

  function setQuoteExpanded(quote, expanded) {
    quote.dataset.expanded = String(expanded);
    const button = quote.nextElementSibling;
    button.setAttribute('aria-expanded', String(expanded));
    button.textContent = expanded ? '收起这条引用' : '展开这条引用';
  }

  function observeQuotes(root) {
    const quotes = root.querySelectorAll('.bcv-long-quote');
    if (!quotes.length) return;
    if (typeof ResizeObserver !== 'function') {
      quotes.forEach((quote) => quote.toggleAttribute('data-overflow', true));
      return;
    }
    state.quoteObserver ??= new ResizeObserver((entries) => {
      for (const { target } of entries) {
        if (!target.clientHeight || target.dataset.expanded === 'true') continue;
        target.toggleAttribute('data-overflow', target.scrollHeight > target.clientHeight);
      }
    });
    quotes.forEach((quote) => state.quoteObserver.observe(quote));
  }

  function toggleQuotes() {
    state.collapseQuotes = !state.collapseQuotes;
    setPref(PREF.quotes, state.collapseQuotes);
    document.querySelectorAll(`#${APP_ID} .bcv-long-quote[data-expanded="true"]`).forEach((quote) => {
      setQuoteExpanded(quote, false);
    });
    applyRootState();
  }

  /**
   * 精彩回复的引用是裸文本加 <br>，没有 font/pre 可挂类名，上面那轮
   * 元素级检测一个都命中不了——所以那里的引用一直没有高亮。这里按文本
   * 定位后补一层包裹。
   */
  function wrapPlainTextQuote(content) {
    // 已经有元素级引用的（正常楼层）不再插手，避免重复包裹。
    if (content.querySelector('.bcv-detected-quote, blockquote')) return;

    const map = buildTextMap(content);
    const region = findQuoteRegion(map.value);
    if (!region) return;

    const wrapper = wrapMappedRange(
      content, map, region.start, region.end, 'bcv-detected-quote',
    );

    if (wrapper && nodeText(wrapper).length > LONG_QUOTE_THRESHOLD) {
      wrapper.classList.add('bcv-long-quote');
    }
  }

  /**
   * 抬头行只是出处说明，不该和被引用的内容一样重。单独包一层压小压淡。
   * 两种引用（元素级与文本级）都要处理，所以放在最后统一扫一遍。
   */
  function dimQuoteAttribution(content) {
    content.querySelectorAll('.bcv-detected-quote, blockquote').forEach((quote) => {
      if (quote.querySelector('.bcv-quote-attribution')) return;

      const map = buildTextMap(quote);
      const match = QUOTE_ATTRIBUTION_PATTERN.exec(map.value);
      if (!match) return;

      wrapMappedRange(
        quote, map, match.index, match.index + match[0].length,
        'bcv-quote-attribution',
      );
    });
  }

  function getExplicitFloor(post) {
    const candidates = unique([
      post.querySelector('.a-pos'),
      post.querySelector('.a-floor'),
      post.querySelector('.floor'),
      post.querySelector('[class*="floor"]'),
      post.querySelector('a[name^="a"]'),
    ]);

    for (const node of candidates) {
      const value = `${nodeText(node)} ${node?.getAttribute?.('name') || ''}`;
      const match = value.match(/第?\s*(\d+)\s*楼/i);
      if (match) return Number(match[1]);

      const anchor = value.match(/(?:^|\D)a(?:rticle)?(\d+)(?:\D|$)/i);
      if (anchor) return Number(anchor[1]);
    }

    return 0;
  }

  function getPageNumber() {
    const query = /^#!?\/?article\//i.test(location.hash)
      ? location.hash.split('?')[1] : location.search;
    const value = new URLSearchParams(query).get('p');
    return /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : 1;
  }

  function firstArticlePageUrl(urlLike) {
    const url = new URL(urlLike);

    // 哈希路由（#!article/board/id）的片段永远不会随 HTTP 请求发出，
    // 所以必须先把它换成可直接抓取的 /article/board/id 路径 URL，
    // 否则 recoverFirstPagePost() 拿到的响应会退回站点首页。
    const hashRoute = url.hash.match(/^#!?\/?article\/([^/?#]+)\/([^/?#]+)/i);
    if (hashRoute) {
      const [, board, id] = hashRoute;
      const hashQuery = url.hash.includes('?') ? url.hash.slice(url.hash.indexOf('?') + 1) : '';
      const params = new URLSearchParams(hashQuery);
      params.delete('p');

      const rebuilt = new URL(`/article/${board}/${id}`, url.origin);
      rebuilt.search = params.toString();
      return rebuilt.href;
    }

    url.searchParams.delete('p');
    url.hash = '';
    return url.href;
  }

  function parseTotalCommentCount(value) {
    // 位数封顶并禁止后面再跟数字：Number.isInteger 挡不住 1e20 这类超出
    // 安全整数范围的值（"99999999999999999999" 会原样通过），工具栏上会
    // 出现荒唐的回复数。论坛单帖不可能超过七位数。
    const match = String(value || '').match(/(?:贴数|文章数)\s*[：:]\s*(\d{1,7})(?!\d)/);
    if (!match) return null;

    const totalPosts = Number(match[1]);
    if (!Number.isSafeInteger(totalPosts)) return null;

    return Math.max(0, totalPosts - 1);
  }

  /**
   * 只在页面 chrome 里寻找“贴数/文章数”标签。
   * 此前是拿整个 body 的文本去匹配，而 String.match 返回文档顺序中的
   * 第一处——任何一条正文里写着“贴数: 3”的评论都能篡改全帖回复总数。
   */
  function findTotalCommentCount(postNodes = []) {
    if (!document.body) return null;

    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);

    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!/贴数|文章数/.test(node.nodeValue || '')) continue;

      const host = node.parentElement;
      if (!host || host.closest(`#${APP_ID}`)) continue;
      if (postNodes.some((post) => post.contains(host))) continue;

      const value = parseTotalCommentCount(nodeText(host));
      if (value !== null) return value;
    }

    return null;
  }

  function boardHomeUrl(urlLike) {
    let url;
    try {
      url = new URL(urlLike);
    } catch {
      return '';
    }

    const hashMatch = url.hash.match(/^#!?\/?article\/([^/?#]+)\//i);
    if (hashMatch) return `${url.origin}/#!board/${hashMatch[1]}`;

    const pathMatch = url.pathname.match(/(?:^|\/)article\/([^/?#]+)\//i);
    return pathMatch ? `${url.origin}/board/${pathMatch[1]}` : '';
  }

  function isArticleChromeText(value) {
    const compact = String(value || '').replace(/\s+/g, ' ').trim();
    if (!compact || compact.length > 160) return false;

    if (/分享到\s*[：:]/.test(compact)) return true;
    if (/(?:贴数|文章数)\s*[：:]\s*\d+/.test(compact) && /分页\s*[：:]/.test(compact)) return true;
    if (/^分页\s*[：:]/.test(compact)) return true;
    return /^跳(?:转)?$/.test(compact);
  }

  function getFloor(post, index) {
    const explicit = getExplicitFloor(post);
    if (explicit) return explicit === 1 ? '楼主' : `${explicit} 楼`;

    const estimated = (getPageNumber() - 1) * 10 + index + 1;
    return estimated === 1 ? '楼主' : `${estimated} 楼`;
  }

  function getActions(post) {
    const links = unique([
      ...post.querySelectorAll('.a-reply a, li.a-reply a'),
      ...post.querySelectorAll('.a-func a, .a-action a, .a-control a, .a-operate a'),
      ...post.querySelectorAll('a[href*="/reply"], a[href*="/post"]'),
    ]);

    const seen = new Set();
    const result = [];

    for (const source of links) {
      // 跳过隐藏副本里的锚点，否则桌面版与移动版操作栏会各贡献一份，
      // 同一条帖子下面出现两个「回复」、两个「赞」。
      if (isHiddenWithin(source, post)) continue;

      const label = normalizeActionLabel(nodeText(source), source.href);
      // 按最终显示的标签去重，而不是 href + 标签：同一个动作在不同副本里
      // href 往往带着不同的查询串，拿 href 当键等于没去重。
      if (!source.href || !label || seen.has(label)) continue;
      if (!isSafeUrl(source.href)) continue;
      // 首页回捞的是离线文档，没有站内 AJAX 监听器，不能代点投票按钮。
      if (source.ownerDocument !== document && isAjaxActionHref(source.href)) continue;
      seen.add(label);

      result.push(makeActionLink(
        source,
        label,
        (node) => normalizeActionLabel(nodeText(node), node.href),
      ));

      if (result.length >= 4) break;
    }

    return result;
  }

  /** 赞 / 踩 指向的是 ajax_voteup/<id>.json 这类接口，不是可访问的页面。 */
  function isAjaxActionHref(href) {
    return /(?:^|\/)ajax_|\.json(?:[?#]|$)/i.test(String(href || ''));
  }

  /**
   * 用原始锚点造一个新按钮，并把普通左键点击转发回去。
   *
   * 赞 / 踩 的逻辑绑在论坛自己的锚点上，href 直接指向 .json 接口。这类动作
   * 一律渲染成 <button>：只要 href 存在，中键、Cmd+点击、右键「在新标签页
   * 打开」乃至「复制链接」都会把用户带到一段裸 JSON——而落到那个地址上，
   * 脚本还会把它当帖子页处理，深色主题下就是黑底黑字的一片空白。
   *
   * preventDefault() 必须在 isConnected 判断之前：原始锚点会被论坛的 AJAX
   * 重渲染换掉，此前一旦失联就直接 return，浏览器便老实跳去了 .json。
   */
  function makeActionLink(source, label, relabel) {
    const ajax = isAjaxActionHref(source.href);
    const link = document.createElement(ajax ? 'button' : 'a');
    link.className = 'bcv-action';
    link.textContent = label;

    if (ajax) {
      link.type = 'button';
    } else {
      link.href = source.href;
      link.target = source.target || '_self';
      link.rel = source.rel || '';
    }

    link.addEventListener('click', (event) => {
      const plainLeftClick = event.button === 0 &&
        !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
      // 带修饰键的点击留给浏览器原生处理（<button> 本就不会导航）。
      if (!plainLeftClick) return;

      if (!ajax && (source.ownerDocument !== document || !source.isConnected)) return;
      event.preventDefault();
      if (!source.isConnected) return;
      source.click();

      // 投票会就地改写原始节点里的计数，回抄一次让新界面跟上。
      window.setTimeout(() => {
        if (!source.isConnected) return;
        const next = relabel ? relabel(source) : nodeText(source);
        if (next && next !== link.textContent) link.textContent = next;
      }, 600);
    });

    return link;
  }

  /**
   * 解析论坛的「精彩回复」区块（#nice_view）。
   *
   * 它的结构和普通楼层完全不同——是一份紧凑摘要，没有 .a-content-wrap、
   * 也没有发信站头，因此 parsePost() 解析不了，必须单独处理。
   * 注意该区块里**不存在日期字段**，时间只能靠楼层号回查本页评论得到。
   */
  function collectFeaturedReplies() {
    const box = document.getElementById('nice_view');
    if (!box || box.closest(`#${APP_ID}`)) return [];

    return [...box.querySelectorAll('.a-nice-comment-item')]
      .map(parseFeaturedReply)
      .filter(Boolean);
  }

  function parseFeaturedReply(item) {
    const source = item.querySelector('.a-nice-comment-content');
    if (!source) return null;

    const nameLink = item.querySelector('.a-nice-comment-id a');
    const floorLink = item.querySelector('.a-nice-comment-floor');
    const floorText = nodeText(floorLink);

    return {
      displayName: nodeText(nameLink)
        || nodeText(item.querySelector('.a-nice-comment-id'))
        || '匿名用户',
      profile: nameLink?.href || '',
      avatarSrc: item.querySelector('.a-nice-comment-face img')?.src || '',
      content: cloneContent(source),
      floorText,
      floorNumber: Number(floorText.match(/(\d+)/)?.[1] || 0),
      jumpHref: floorLink?.href || '',
      // 只取这三个已知动作。区块里还混着一个 color:white 的隐藏彩蛋链接，
      // 按类名精确取值天然把它排除在外。
      likeSource: item.querySelector('.a-func-like'),
      caiSource: item.querySelector('.a-func-cai'),
      replySource: item.querySelector('a.a-post'),
    };
  }

  /** 把精彩回复渲染成与下方评论一致的卡片。timeByFloor 用于补上缺失的日期。 */
  function makeFeaturedCard(reply, timeByFloor) {
    const card = document.createElement('article');
    card.className = 'bcv-comment bcv-featured-comment';

    card.appendChild(makeAvatarFromSrc(reply.avatarSrc));

    const main = document.createElement('div');
    main.className = 'bcv-comment-main';

    const head = document.createElement('div');
    head.className = 'bcv-comment-head';

    const authorMain = document.createElement('div');
    authorMain.className = 'bcv-author-main';
    const line = document.createElement('div');
    line.className = 'bcv-author-line';

    let name;
    if (reply.profile && isSafeUrl(reply.profile)) {
      name = document.createElement('a');
      name.href = reply.profile;
    } else {
      name = document.createElement('span');
    }
    name.className = 'bcv-author-name';
    name.textContent = reply.displayName;
    line.appendChild(name);
    authorMain.appendChild(line);
    head.appendChild(authorMain);

    // 精彩回复自身没有时间，用楼层号回查本页评论；查不到就不显示，
    // 而不是编一个出来。
    const time = timeByFloor.get(reply.floorNumber);
    if (time) {
      const timeNode = document.createElement('span');
      timeNode.className = 'bcv-comment-time';
      timeNode.textContent = `· ${time}`;
      head.appendChild(timeNode);
    }

    if (reply.floorText) {
      let floor;
      if (reply.jumpHref && isSafeUrl(reply.jumpHref)) {
        floor = document.createElement('a');
        floor.href = reply.jumpHref;
        floor.title = '跳转到该楼层';
      } else {
        floor = document.createElement('span');
      }
      floor.className = 'bcv-floor';
      floor.textContent = reply.floorText;
      head.appendChild(floor);
    }

    main.append(head, reply.content);

    const actions = [
      [reply.replySource, '↩ 回复'],
      [reply.likeSource, ''],
      [reply.caiSource, ''],
    ]
      .filter(([node]) => node && isSafeUrl(node.href))
      .map(([node, label]) => makeActionLink(node, label || nodeText(node)));

    if (actions.length) {
      const row = document.createElement('div');
      row.className = 'bcv-actions';
      row.append(...actions);
      main.appendChild(row);
    }

    card.appendChild(main);
    return card;
  }

  function normalizeActionLabel(label, href) {
    const source = `${label} ${href}`;
    if (/reply|回复|回帖/i.test(source)) return '↩ 回复';
    if (/edit|编辑/i.test(source)) return '编辑';
    if (/delete|删除/i.test(source)) return '删除';
    if (/mail|私信|站内信/i.test(source)) return '私信';
    if (/赞|like|support/i.test(source)) return label || '赞';
    if (/踩|oppose/i.test(source)) return label || '踩';
    if (/转载|转寄|搜索|推荐|只看此ID|模版/i.test(label)) return '';
    return label && label.length <= 12 ? label : '';
  }

  function cleanThreadTitle(value) {
    return String(value || '')
      .replace(/\u00a0/g, ' ')
      .replace(/^\s*Re\s*:\s*/i, '')
      .replace(/^文章主题\s*[：:]?\s*/i, '')
      .replace(/\s*[-–—|]\s*北邮人论坛.*$/i, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function isDateLikeTitle(value) {
    const title = cleanThreadTitle(value);
    if (!title) return false;

    return [
      /^(?:19|20)\d{2}[-/.](?:0?[1-9]|1[0-2])[-/.](?:0?[1-9]|[12]\d|3[01])$/,
      /^(?:19|20)\d{2}年(?:0?[1-9]|1[0-2])月(?:0?[1-9]|[12]\d|3[01])日$/,
      /^(?:0?[1-9]|1[0-2])[-/.](?:0?[1-9]|[12]\d|3[01])(?:\s+\d{1,2}:\d{2}(?::\d{2})?)?$/,
      /^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)\s+[A-Z][a-z]{2}\s+\d{1,2}.*\d{4}$/i,
      /^\d{1,2}:\d{2}(?::\d{2})?$/,
    ].some((pattern) => pattern.test(title));
  }

  function isMetadataLikeTitle(value) {
    const title = cleanThreadTitle(value);
    if (!title) return true;

    const timeTokens = title.match(
      /(?:^|\s)\d{1,2}:\d{2}(?::\d{2})?(?=\s|$)/g,
    ) || [];

    // 冒号必须存在：真正的元数据行形如“作者: alice”“楼主：”，而
    // “楼主是个好人”“作者的心路历程”只是以这些词开头的普通标题。
    if (/^(?:作者|发信人|发信站|信区|楼主|回复时间)\s*[：:]/i.test(title)) {
      return true;
    }

    if (
      /(?:^|\s)作者\s*[：:]?\s*[A-Za-z0-9_.@#-]+/i.test(title) ||
      (/IWhisper#\d+/i.test(title) && timeTokens.length > 0)
    ) {
      return true;
    }

    // 多个时间点本身不足以判定为元数据：“9:30 和 18:00 的地铁哪个人少”
    // 是正常的拼车/球局标题。只有剥掉时间后几乎不剩实义内容时，才认为
    // 这一串是版面表格里漏出来的时间列。
    const withoutTimes = title
      .replace(/(?:^|\s)\d{1,2}:\d{2}(?::\d{2})?(?=\s|$)/g, ' ')
      .replace(/[\d\s:：#_.@/\\-]/g, '');

    if (
      /^\d{1,2}:\d{2}(?::\d{2})?(?:\s+作者\b[\s\S]*)?$/i.test(title) ||
      (timeTokens.length >= 2 && withoutTimes.length < 2)
    ) {
      return true;
    }

    if (
      /(?:发信人|发信站|信区)\s*[：:]/i.test(title) ||
      /第\s*\d+\s*楼|赞\s*\(\d+\)|踩\s*\(\d+\)/i.test(title)
    ) {
      return true;
    }

    return false;
  }

  function isValidThreadTitle(value) {
    const title = cleanThreadTitle(value);

    if (!title || title.length < 2 || title.length > 180) return false;
    if (isDateLikeTitle(title) || isMetadataLikeTitle(title)) return false;
    if (/^\d+$/.test(title)) return false;
    if (/^[\d\s:：#_.@/\\-]+$/.test(title)) return false;
    if (/^(?:阅读文章|帖子详情|文章列表|全部评论|精彩回复|分页|上一页|下一页)$/i.test(title)) return false;
    if (/^(?:贴数|文章数)\s*[：:]?\s*\d+/i.test(title)) return false;
    if (/^北邮人论坛(?:\s*[>›»]+.*)?$/i.test(title)) return false;

    return true;
  }

  function cutArticleThemeText(value) {
    const source = String(value || '')
      .replace(/\u00a0/g, ' ')
      .replace(/\r/g, '');

    const label = source.match(/文章主题\s*[：:]\s*/i);
    if (!label) return '';

    const after = source.slice((label.index || 0) + label[0].length);
    const boundary = after.search(
      /(?:\n|\s{2,})(?=(?:评论区视图|贴数\s*[：:]|文章数\s*[：:]|分页\s*[：:]|新话题|模版发文|快捷回复|分享到|发信人\s*[：:]|发信站\s*[：:]|作者\s+[A-Za-z0-9_.@#-]+|\d{1,2}:\d{2}(?::\d{2})?\s+作者)\b)/i,
    );

    const candidate = boundary >= 0
      ? after.slice(0, boundary)
      : after.replace(
        /\s*(?:评论区视图|贴数\s*[：:]|文章数\s*[：:]|分页\s*[：:]|新话题|模版发文|快捷回复|分享到)[\s\S]*$/i,
        '',
      );

    return cleanThreadTitle(candidate);
  }

  function extractLabelledPageTitle(root = document) {
    const scope = root instanceof Element || root instanceof Document
      ? root
      : document;

    const walker = document.createTreeWalker(
      scope,
      NodeFilter.SHOW_TEXT,
    );

    let node;
    let inspected = 0;

    while ((node = walker.nextNode()) && inspected < 3500) {
      inspected += 1;

      if (!/文章主题\s*[：:]/.test(node.nodeValue || '')) continue;

      const containers = unique([
        node.parentElement,
        node.parentElement?.parentElement,
        node.parentElement?.closest?.('td, th, tr, div, p, header'),
      ]);

      for (const container of containers) {
        if (!container) continue;

        const direct = cutArticleThemeText(
          visibleSourceText(container),
        );

        if (isValidThreadTitle(direct)) return direct;

        let sibling = node.parentElement?.nextElementSibling;
        let hops = 0;

        while (sibling && hops < 4) {
          const candidate = cleanThreadTitle(nodeText(sibling));

          if (isValidThreadTitle(candidate)) return candidate;
          if (/评论区视图|贴数|分页|作者|发信站/i.test(candidate)) break;

          sibling = sibling.nextElementSibling;
          hops += 1;
        }
      }
    }

    return '';
  }

  function titleFromDocumentElement() {
    const meta = document.querySelector('meta[property="og:title"]');
    const metaTitle = cleanThreadTitle(meta?.content || '');

    if (isValidThreadTitle(metaTitle)) return metaTitle;

    const pageTitle = cleanThreadTitle(document.title)
      .replace(
        /\s*[-–—|_]\s*(?:北邮人论坛|BYR(?:\s*BBS)?)[\s\S]*$/i,
        '',
      )
      .trim();

    return isValidThreadTitle(pageTitle) ? pageTitle : '';
  }

  function findDocumentTitle(post, headerTitle = '') {
    const candidates = [
      headerTitle,
      post ? parseBbsHeader(visibleSourceText(post)).title : '',
      post ? extractLabelledPageTitle(post) : '',
      extractLabelledPageTitle(document),
      titleFromDocumentElement(),
    ];

    for (const candidate of candidates) {
      const title = cleanThreadTitle(candidate);
      if (isValidThreadTitle(title)) return title;
    }

    return '未命名主题';
  }

  function parsePost(post, index) {
    const source = getContentSource(post);
    if (!source) return null;

    const raw = visibleSourceText(source);
    const header = parseBbsHeader(raw);
    const author = getAuthorInfo(post, header);
    const content = cloneContent(source);
    const compactText = nodeText(content);

    if (!compactText && !content.querySelector('img, video, iframe, audio, object')) return null;

    return {
      source: post,
      index,
      header,
      author,
      avatar: getAvatar(post, author),
      content,
      time: compactBbsTime(header.time),
      rawTime: header.time,
      floor: getFloor(post, index),
      actions: getActions(post),
      // 楼层号（来自 .a-pos/.a-floor 或 a[name] 锚点）在同一帖内唯一，是最
      // 可靠的身份标识。仅凭“作者+时间+正文前 240 字”会让同一人在同一分钟
      // 内发的两条“+1”“同问”撞成一条，后一条被 dedupePosts 静默丢弃。
      fingerprint: `${getExplicitFloor(post) || ''}|${author.key}|${header.time}|${compactText.slice(0, 240)}`,
    };
  }

  function dedupePosts(posts) {
    const seen = new Set();
    return posts.filter((post) => {
      if (!post || seen.has(post.fingerprint)) return false;
      seen.add(post.fingerprint);
      return true;
    });
  }

  function resolveThreadPosts(posts, pageNumber, recoveredOriginal) {
    if (pageNumber <= 1) {
      return { threadPost: posts[0] ?? null, comments: posts.slice(1) };
    }

    if (!recoveredOriginal) {
      return { threadPost: null, comments: posts };
    }

    return {
      threadPost: recoveredOriginal,
      comments: posts.filter((post) => post.fingerprint !== recoveredOriginal.fingerprint),
    };
  }

  function makeAuthorBlock(postData, owner) {
    const main = document.createElement('div');
    main.className = 'bcv-author-main';

    const line = document.createElement('div');
    line.className = 'bcv-author-line';

    let name;
    if (postData.author.link && isSafeUrl(postData.author.link)) {
      name = document.createElement('a');
      name.href = postData.author.link;
    } else {
      name = document.createElement('span');
    }
    name.className = 'bcv-author-name';
    name.textContent = postData.author.displayName;
    line.appendChild(name);

    if (postData.author.alias) {
      const alias = document.createElement('span');
      alias.className = 'bcv-anon-id';
      alias.textContent = postData.author.alias;
      line.appendChild(alias);
    }

    if (owner) {
      const badge = document.createElement('span');
      badge.className = 'bcv-owner-badge';
      badge.textContent = '楼主';
      line.appendChild(badge);
    }

    main.appendChild(line);
    return main;
  }

  function makeThread(postData, titleValue) {
    const card = document.createElement('article');
    card.className = 'bcv-thread';

    const title = document.createElement('h1');
    title.className = 'bcv-thread-title';
    title.textContent = titleValue;

    const row = document.createElement('div');
    row.className = 'bcv-author-row';
    row.appendChild(postData.avatar);

    const author = makeAuthorBlock(postData, true);
    const meta = document.createElement('div');
    meta.className = 'bcv-meta';
    meta.textContent = [postData.time, postData.header.board].filter(Boolean).join(' · ') || '主题发起人';
    if (postData.rawTime) meta.title = postData.rawTime;
    author.appendChild(meta);
    row.appendChild(author);

    card.append(title, row, postData.content);

    if (postData.actions.length) {
      const actions = document.createElement('div');
      actions.className = 'bcv-actions';
      actions.append(...postData.actions);
      card.appendChild(actions);
    }

    return card;
  }

  function makePendingThread(titleValue) {
    const card = document.createElement('article');
    card.className = 'bcv-thread bcv-thread-unavailable';

    const title = document.createElement('h1');
    title.className = 'bcv-thread-title';
    title.textContent = titleValue;
    card.appendChild(title);

    const notice = document.createElement('p');
    notice.className = 'bcv-thread-unavailable-notice';
    notice.setAttribute('role', 'status');
    notice.textContent = '正在加载楼主正文…';
    card.appendChild(notice);

    return card;
  }

  function makeComment(postData) {
    const card = document.createElement('article');
    card.className = 'bcv-comment';
    card.dataset.authorKey = postData.author.key;

    card.appendChild(postData.avatar);

    const main = document.createElement('div');
    main.className = 'bcv-comment-main';

    const head = document.createElement('div');
    head.className = 'bcv-comment-head';

    const owner = Boolean(state.ownerKey) && postData.author.key === state.ownerKey;
    head.appendChild(makeAuthorBlock(postData, owner));

    if (postData.time) {
      const time = document.createElement('span');
      time.className = 'bcv-comment-time';
      time.textContent = `· ${postData.time}`;
      if (postData.rawTime) time.title = postData.rawTime;
      head.appendChild(time);
    }

    const floor = document.createElement('span');
    floor.className = 'bcv-floor';
    floor.textContent = postData.floor;
    head.appendChild(floor);

    main.append(head, postData.content);

    if (postData.actions.length) {
      const actions = document.createElement('div');
      actions.className = 'bcv-actions';
      actions.append(...postData.actions);
      main.appendChild(actions);
    }

    card.appendChild(main);
    return card;
  }

  function makeToolbar(commentCount) {
    const toolbar = document.createElement('div');
    toolbar.className = 'bcv-toolbar';

    const homeUrl = boardHomeUrl(location.href);
    if (homeUrl) {
      const home = document.createElement('a');
      home.className = 'bcv-button bcv-home';
      home.href = homeUrl;
      home.textContent = '版面首页';
      home.setAttribute('aria-label', '返回版面首页');
      home.addEventListener('click', (event) => {
        const plainLeftClick = event.button === 0 &&
          !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
        if (!plainLeftClick) return;

        // 站内 SPA 会代理拦截锚点点击，异常时会吞掉跳转，
        // 因此普通左键点击改为显式导航，保证首页按钮始终可用。
        event.preventDefault();
        event.stopPropagation();
        location.href = homeUrl;
      });
      toolbar.appendChild(home);
    }

    const title = document.createElement('div');
    title.className = 'bcv-toolbar-title';
    title.textContent = '评论区';

    const count = document.createElement('span');
    count.className = 'bcv-toolbar-count';
    count.textContent = `${commentCount} 条回复`;
    title.appendChild(count);

    const ownerButton = makeButton('只看楼主', false, () => {
      state.onlyOwner = !state.onlyOwner;
      filterComments();
    });
    ownerButton.classList.add('bcv-owner-filter');

    const quoteButton = makeButton('', state.collapseQuotes, toggleQuotes);
    quoteButton.classList.add('bcv-quotes');
    const themeButton = makeButton('', false, () => {
      state.theme = resolvedTheme() === 'dark' ? 'light' : 'dark';
      setPref(PREF.theme, state.theme);
      applyRootState();
    });
    themeButton.classList.add('bcv-theme');
    const widthButton = makeButton('', false, cycleWidth);
    widthButton.classList.add('bcv-width');

    const originalButton = makeButton('临时原版', false, showTemporaryOriginal);
    toolbar.append(title, ownerButton, quoteButton, widthButton, themeButton, originalButton);
    syncToolbar(toolbar);
    return toolbar;
  }

  function syncToolbar(toolbar = document.querySelector(`#${APP_ID} .bcv-toolbar`)) {
    if (!toolbar) return;
    const quote = toolbar.querySelector('.bcv-quotes');
    quote.textContent = state.collapseQuotes ? '展开引用' : '折叠引用';
    quote.setAttribute('aria-pressed', String(state.collapseQuotes));
    const width = toolbar.querySelector('.bcv-width');
    width.textContent = WIDTH_LABELS[state.width];
    width.title = `正文宽度：${WIDTH_LABELS[state.width]}（点击切换）`;
    toolbar.querySelector('.bcv-theme').textContent = document.documentElement.dataset.bcv4Theme === 'dark' ? '浅色' : '深色';
  }

  function cycleWidth() {
    const next = (WIDTH_MODES.indexOf(state.width) + 1) % WIDTH_MODES.length;
    state.width = WIDTH_MODES[next];
    setPref(PREF.width, state.width);
    applyRootState();
  }

  function makeButton(label, pressed, handler) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'bcv-button';
    button.textContent = label;
    button.setAttribute('aria-pressed', String(Boolean(pressed)));
    button.addEventListener('click', handler);
    return button;
  }

  function findReplyTarget() {
    const selectors = [
      'form[action*="post"] textarea',
      'form[action*="reply"] textarea',
      'textarea[name="content"]',
      'textarea[name="body"]',
      'textarea',
    ];

    for (const selector of selectors) {
      const target = document.querySelector(selector);
      if (target && !target.closest(`#${APP_ID}`)) return target;
    }

    return null;
  }

  function labelTextForControl(control) {
    const pieces = [];
    const form = control.form || control.closest('form');

    if (control.id) {
      const escapedId = window.CSS?.escape
        ? window.CSS.escape(control.id)
        : control.id.replace(/["\\]/g, '\\$&');

      const explicit = (form || document).querySelector(
        `label[for="${escapedId}"]`,
      );
      if (explicit) pieces.push(nodeText(explicit));
    }

    const wrapped = control.closest('label');
    if (wrapped) pieces.push(nodeText(wrapped));

    // 两个复选框并排时，父容器的“匿名”不能算到另一个选项头上。
    if (control.parentElement?.querySelectorAll('input[type="checkbox"], input[type="radio"]').length === 1) {
      pieces.push(nodeText(control.parentElement));
    }

    pieces.push(
      control.name || '',
      control.id || '',
      control.className || '',
      control.value || '',
      control.title || '',
      control.getAttribute('aria-label') || '',
    );

    return pieces.join(' ');
  }

  function findNativeAnonymousControl(target) {
    const form = target?.form || target?.closest('form');
    const scopes = unique([
      form,
      target?.closest('.b-content, #main, #body, .main'),
      document,
    ]);

    let best = null;
    let bestScore = 0;

    for (const scope of scopes) {
      if (!scope?.querySelectorAll) continue;

      const controls = [
        ...scope.querySelectorAll(
          'input[type="checkbox"], input[type="radio"]',
        ),
      ];

      for (const control of controls) {
        if (control.closest(`#${APP_ID}`)) continue;
        if (form && control.form && control.form !== form) continue;

        const descriptor = labelTextForControl(control);
        let score = 0;

        if (/匿名(?:发帖|回复)?|匿名选项/i.test(descriptor)) score += 160;
        if (/\b(?:anonymous|anonymity|anon|is_anonymous|isanonymous|hide_?id)\b/i.test(descriptor)) score += 120;
        if (/IWhisper|Whisper/i.test(descriptor)) score += 28;
        if (control.type === 'checkbox') score += 12;
        if (form && control.form === form) score += 30;
        if (control.disabled) score -= 10;

        if (score > bestScore) {
          best = control;
          bestScore = score;
        }
      }

      if (bestScore >= 160) break;
    }

    return bestScore >= 90 ? best : null;
  }

  function setNativeChecked(control, checked) {
    if (!control || control.disabled) return;

    const desired = Boolean(checked);

    if (control.checked !== desired && typeof control.click === 'function') {
      control.click();
    }

    if (control.checked !== desired) {
      control.checked = desired;
      control.dispatchEvent(new Event('input', { bubbles: true }));
      control.dispatchEvent(new Event('change', { bubbles: true }));
    }
  }

  function focusNativeReply(target) {
    if (!target?.isConnected) return;

    if (target.closest(`.${ORIGINAL_CLASS}`)) {
      showTemporaryOriginal();
    }

    requestAnimationFrame(() => {
      target.scrollIntoView({
        behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
        block: 'center',
      });

      setTimeout(() => target.focus(), 260);
    });
  }

  function makeBottomBar() {
    state.replyBinding?.abort?.();
    state.replyBinding = null;

    const target = findReplyTarget();
    if (!target) return null;

    const binding = new AbortController();
    state.replyBinding = binding;

    const nativeAnonymous = findNativeAnonymousControl(target);

    const bar = document.createElement('div');
    bar.className = 'bcv-bottom';

    const panel = document.createElement('section');
    panel.className = 'bcv-reply-panel';
    panel.setAttribute('aria-label', '参与讨论');

    const copy = document.createElement('div');
    copy.className = 'bcv-reply-copy';

    const title = document.createElement('div');
    title.className = 'bcv-reply-title';
    title.textContent = '参与讨论';

    const hint = document.createElement('div');
    hint.className = 'bcv-reply-hint';
    hint.textContent = nativeAnonymous
      ? '匿名状态与论坛原生回复表单实时同步'
      : '使用论坛原生编辑器提交，附件和验证码仍可正常使用';

    copy.append(title, hint);
    panel.appendChild(copy);

    if (nativeAnonymous) {
      const toggle = document.createElement('label');
      toggle.className = 'bcv-anonymous-toggle';
      toggle.dataset.disabled = String(Boolean(nativeAnonymous.disabled));

      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.checked = nativeAnonymous.checked;
      checkbox.disabled = nativeAnonymous.disabled;
      checkbox.setAttribute('aria-label', '匿名回复');

      const label = document.createElement('span');
      label.textContent = '匿名回复';

      toggle.append(checkbox, label);
      panel.appendChild(toggle);

      checkbox.addEventListener('change', () => {
        setNativeChecked(nativeAnonymous, checkbox.checked);
        checkbox.checked = nativeAnonymous.checked;
      }, { signal: binding.signal });

      nativeAnonymous.addEventListener('change', () => {
        checkbox.checked = nativeAnonymous.checked;
        checkbox.disabled = nativeAnonymous.disabled;
        toggle.dataset.disabled = String(Boolean(nativeAnonymous.disabled));
      }, { signal: binding.signal });

      const syncTimer = window.setInterval(() => {
        if (!checkbox.isConnected || !nativeAnonymous.isConnected) {
          clearInterval(syncTimer);
          return;
        }

        if (checkbox.checked !== nativeAnonymous.checked) {
          checkbox.checked = nativeAnonymous.checked;
        }

        if (checkbox.disabled !== nativeAnonymous.disabled) {
          checkbox.disabled = nativeAnonymous.disabled;
          toggle.dataset.disabled = String(nativeAnonymous.disabled);
        }
      }, 600);

      binding.signal.addEventListener('abort', () => {
        clearInterval(syncTimer);
      }, { once: true });
    }

    const button = makeButton('写评论', false, () => {
      focusNativeReply(target);
    });

    button.classList.add('bcv-primary');
    panel.appendChild(button);
    bar.appendChild(panel);

    return bar;
  }

  function filterComments() {
    const app = document.getElementById(APP_ID);
    if (!app) return;

    const active = state.onlyOwner && Boolean(state.ownerKey);
    const button = app.querySelector('.bcv-owner-filter');
    button.disabled = !state.ownerKey;
    button.title = state.ownerKey ? '' : '无法确定楼主身份，暂不可用';
    button.textContent = active ? '查看全部' : '只看楼主';
    button.setAttribute('aria-pressed', String(active));

    // 精彩回复是普通楼层的摘要，没有可靠的匿名作者标识，筛选时整个收起。
    const featured = app.querySelector('.bcv-featured-box');
    if (featured) featured.hidden = active;
    const list = app.querySelector(':scope > .bcv-comments');
    const comments = list.querySelectorAll('.bcv-comment');
    let visible = 0;
    comments.forEach((comment) => {
      comment.hidden = active && comment.dataset.authorKey !== state.ownerKey;
      if (!comment.hidden) visible += 1;
    });
    const head = app.querySelector(':scope > .bcv-section-head');
    head.querySelector('h2').textContent = active ? '楼主回复' : '全部评论';
    head.querySelector('span').textContent = active ? `本页 ${visible} 条` : `${head.dataset.total} 条`;
    const empty = list.querySelector('.bcv-empty');
    empty.hidden = visible > 0;
    empty.textContent = active ? '本页没有楼主回复。' : '暂时还没有回复。';
  }

  function collectArticleChromeNodes(root = document) {
    const candidates = [...root.querySelectorAll('div, p, form, span, table, ul, ol')]
      .filter((node) => !node.closest(`#${APP_ID}`))
      .filter((node) => !node.closest('table.article, .a-wrap, .a-content-wrap'))
      .filter((node) => !node.querySelector('table.article, .a-wrap, .a-content-wrap, textarea'))
      .filter((node) => isArticleChromeText(nodeText(node)));

    return candidates.filter((node) => !candidates.some((other) => other !== node && other.contains(node)));
  }

  function hideOriginal(posts) {
    posts.forEach((post) => post.classList.add(ORIGINAL_CLASS));
  }

  function showOriginal() {
    document.querySelectorAll(`.${ORIGINAL_CLASS}`).forEach((node) => {
      node.classList.remove(ORIGINAL_CLASS);
    });
  }

  function removeView(keepFirstPage = false) {
    if (!keepFirstPage) {
      state.firstPage?.controller.abort();
      state.firstPage = null;
    }
    state.quoteObserver?.disconnect();
    state.replyBinding?.abort?.();
    state.replyBinding = null;
    document.getElementById(APP_ID)?.remove();
    showOriginal();
  }

  // 仅在连续阅读同一帖时共用一次首页请求。离开帖子、切原版时立即中止。
  function loadFirstPage(url) {
    if (state.firstPage?.url === url) return state.firstPage.promise;
    state.firstPage?.controller.abort();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    const promise = recoverFirstPagePost(url, controller.signal).finally(() => clearTimeout(timer));
    state.firstPage = { url, controller, promise };
    return promise;
  }

  async function recoverFirstPagePost(firstPageUrl, signal) {
    try {
      const response = await window.fetch(firstPageUrl, { credentials: 'same-origin', signal });
      if (!response.ok) return null;

      const html = await response.text();
      const doc = new DOMParser().parseFromString(html, 'text/html');
      const base = doc.querySelector('base') || doc.createElement('base');
      base.href = firstPageUrl;
      doc.head?.prepend(base);

      for (const [index, node] of collectPostNodes(doc).entries()) {
        const parsed = parsePost(node, index);
        if (parsed) {
          parsed.floor = '楼主';
          return parsed;
        }
      }

      return null;
    } catch {
      return null;
    }
  }

  async function mountView() {
    applyRootState();
    if (!shouldRender()) {
      setPreloading(false);
      removeView();
      return;
    }

    const nodes = collectPostNodes();
    if (!nodes.length) {
      if (document.getElementById(APP_ID)) removeView();
      if (document.readyState === 'complete') setPreloading(false);
      return;
    }

    const requestedUrl = location.href;
    try {
      const parsed = dedupePosts(nodes.map(parsePost).filter(Boolean));
      if (!parsed.length) {
        removeView();
        setPreloading(false);
        return;
      }

      // 先挂载本页回复，首页请求再慢也不阻塞阅读。
      const pageNumber = getPageNumber();
      const { threadPost, comments } = resolveThreadPosts(parsed, pageNumber, null);
      removeView(pageNumber > 1);
      state.ownerKey = threadPost?.author?.key || '';
      const threadTitle = findDocumentTitle(threadPost?.source ?? null, threadPost?.header?.title ?? '');

      // 用原生文档里的贴数/文章数标签算出全帖真实回复总数；标签缺失或
      // 无法解析时才退回本页 comments.length（分页场景下会偏小）。
      const totalCommentCount = findTotalCommentCount(nodes);
      const displayCommentCount = totalCommentCount === null ? comments.length : totalCommentCount;

      const app = document.createElement('main');
      app.id = APP_ID;
      app.setAttribute('aria-label', '现代评论区视图');
      app.appendChild(makeToolbar(displayCommentCount));
      app.appendChild(threadPost ? makeThread(threadPost, threadTitle) : makePendingThread(threadTitle));

      // 精彩回复区块自身不带日期，但它引用的楼层就在本页评论里，
      // 用楼层号建一张时间表把日期补回去。
      const featured = collectFeaturedReplies();
      if (featured.length) {
        const timeByFloor = new Map();
        for (const post of parsed) {
          const number = post.floor === '楼主'
            ? 1
            : Number(String(post.floor).match(/(\d+)/)?.[1] || 0);
          if (number && post.time) timeByFloor.set(number, post.time);
        }

        // 折叠状态持久化：这块常年占着主帖和评论之间的位置，不想看的人
        // 每次进帖都得滚过它。<details> 自带键盘可达与语义，不必自造。
        const featuredBox = document.createElement('details');
        featuredBox.className = 'bcv-featured-box';
        featuredBox.open = state.featuredOpen;

        const featuredHead = document.createElement('summary');
        featuredHead.className = 'bcv-section-head bcv-section-toggle';
        const featuredTitle = document.createElement('h2');
        featuredTitle.textContent = '精彩回复';
        const featuredCount = document.createElement('span');
        featuredCount.textContent = `${featured.length} 条`;
        featuredHead.append(featuredTitle, featuredCount);
        featuredBox.appendChild(featuredHead);

        const featuredSection = document.createElement('section');
        featuredSection.className = 'bcv-comments bcv-featured';
        featuredSection.setAttribute('aria-label', '精彩回复');
        featured.forEach((reply) => {
          featuredSection.appendChild(makeFeaturedCard(reply, timeByFloor));
        });
        featuredBox.appendChild(featuredSection);

        featuredBox.addEventListener('toggle', () => {
          if (!featuredBox.isConnected) return;
          state.featuredOpen = featuredBox.open;
          setPref(PREF.featured, featuredBox.open);
        });

        app.appendChild(featuredBox);
      }

      const sectionHead = document.createElement('div');
      sectionHead.className = 'bcv-section-head';
      sectionHead.dataset.total = String(displayCommentCount);
      sectionHead.setAttribute('aria-live', 'polite');
      const heading = document.createElement('h2');
      heading.textContent = '全部评论';
      const count = document.createElement('span');
      count.textContent = `${displayCommentCount} 条`;
      sectionHead.append(heading, count);
      app.appendChild(sectionHead);

      const commentsSection = document.createElement('section');
      commentsSection.className = 'bcv-comments';
      commentsSection.setAttribute('aria-label', '评论列表');

      const cards = comments.map(makeComment);
      const empty = document.createElement('div');
      empty.className = 'bcv-empty';
      commentsSection.append(...cards, empty);
      app.appendChild(commentsSection);
      const bottom = makeBottomBar();
      if (bottom) app.appendChild(bottom);

      nodes[0].before(app);
      hideOriginal(nodes);
      hideOriginal(collectArticleChromeNodes());
      filterComments();
      observeQuotes(app);
      setPreloading(false);
      if (pageNumber <= 1) return;

      const original = await loadFirstPage(firstArticlePageUrl(requestedUrl));
      if (!app.isConnected || location.href !== requestedUrl || !shouldRender()) return;
      if (!original) {
        app.querySelector('.bcv-thread-unavailable-notice').textContent = '楼主正文暂不可用，仅展示本页回复。';
        state.firstPage = null;
        return;
      }

      // 保留已显示的回复节点与阅读状态，只补正文、楼主标记和可能的重复楼层。
      state.ownerKey = original.author.key;
      const thread = makeThread(original, original.header.title || threadTitle);
      app.querySelector('.bcv-thread').replaceWith(thread);
      observeQuotes(thread);
      const replies = new Set(resolveThreadPosts(parsed, pageNumber, original).comments);
      comments.forEach((post, index) => {
        if (!replies.has(post)) {
          cards[index].remove();
        } else if (state.ownerKey && post.author.key === state.ownerKey) {
          cards[index].querySelector('.bcv-author-main').replaceWith(makeAuthorBlock(post, true));
        }
      });
      if (totalCommentCount === null) {
        const total = commentsSection.querySelectorAll('.bcv-comment').length;
        sectionHead.dataset.total = String(total);
        app.querySelector('.bcv-toolbar-count').textContent = `${total} 条回复`;
      }
      filterComments();
    } catch (error) {
      if (location.href !== requestedUrl) return;
      removeView();
      setPreloading(false);
      console.warn('[BYR Modern UI] 帖子渲染失败，已恢复原版', error);
    }
  }

  function showTemporaryOriginal() {
    state.temporaryOriginal = true;
    setPreloading(false);
    applyRootState();
    removeView();
  }

  function restoreCommentView() {
    state.temporaryOriginal = false;
    state.onlyOwner = false;
    applyRootState();
    setPreloading(true);
    scheduleRebuild(0);
  }

  function setPersistentEnabled(value) {
    state.enabled = value;
    state.temporaryOriginal = false;
    setPref(PREF.enabled, value);
    applyRootState();

    if (value) {
      setPreloading(true);
      scheduleRebuild(0);
    } else {
      setPreloading(false);
      removeView();
    }
  }

  function scheduleRebuild(delay = 120) {
    clearTimeout(state.rebuildTimer);
    state.rebuildTimer = window.setTimeout(mountView, delay);
  }

  function observePage() {
    const sources = 'table.article, .a-wrap, .a-content-wrap, #nice_view, .a-nice-comment-item, textarea, input[type="checkbox"], input[type="radio"]';
    state.observer?.disconnect();
    state.observer = new MutationObserver((mutations) => {
      if (!shouldRender()) return;
      const missing = !document.getElementById(APP_ID);
      const relevant = mutations.some(({ target, addedNodes, removedNodes }) => {
        const parent = target instanceof Element ? target : target.parentElement;
        if (parent?.closest(`#${APP_ID}, .bmui-floating-pager, .bmui-pager`)) return false;
        if (parent?.closest('.a-content-wrap, .a-content, .article-content, .a-nice-comment-content')) return true;
        return [...addedNodes, ...removedNodes].some((node) => {
          if (!(node instanceof Element)) return false;
          if (node.id === APP_ID) return missing;
          return node.matches(sources) || Boolean(node.querySelector(sources));
        });
      });
      if (relevant) scheduleRebuild();
    });
    state.observer.observe(document.documentElement, {
      childList: true,
      characterData: true,
      subtree: true,
    });
  }

  function handleRouteChange() {
    if (state.currentUrl === location.href) return;
    const sameThread = isArticleRoute() &&
      firstArticlePageUrl(state.currentUrl) === firstArticlePageUrl(location.href);
    state.currentUrl = location.href;
    document.dispatchEvent(new CustomEvent('bcv4:routechange'));
    state.temporaryOriginal = false;
    if (!sameThread) state.onlyOwner = false;
    removeView(sameThread && getPageNumber() > 1);
    applyRootState();
    setPreloading(true);
    scheduleRebuild(40);
  }

  function cycleTheme() {
    const order = ['auto', 'light', 'dark'];
    resolvedTheme();
    const current = order.indexOf(state.theme);
    state.theme = order[(current + 1) % order.length];
    setPref(PREF.theme, state.theme);
    applyRootState();
  }

  if (typeof GM_registerMenuCommand === 'function') {
    GM_registerMenuCommand('恢复评论区视图', restoreCommentView);
    GM_registerMenuCommand('始终启用评论区视图', () => setPersistentEnabled(true));
    GM_registerMenuCommand('持久停用评论区视图', () => setPersistentEnabled(false));
    GM_registerMenuCommand('切换主题：自动 / 浅色 / 深色', cycleTheme);
    GM_registerMenuCommand('切换正文宽度：窄 / 标准 / 宽 / 满宽', cycleWidth);
    GM_registerMenuCommand('切换引用折叠', toggleQuotes);
  }

  document.addEventListener('bmui:themechange', applyRootState);
  darkMedia?.addEventListener?.('change', () => {
    if (state.theme === 'auto') applyRootState();
  });

  document.addEventListener('keydown', (event) => {
    if (event.isComposing || event.defaultPrevented || !state.enabled || !isArticleRoute()) return;
    if (!event.altKey || !event.shiftKey || event.key.toLowerCase() !== 'c') return;
    event.preventDefault();

    if (state.temporaryOriginal || !document.getElementById(APP_ID)) restoreCommentView();
    else showTemporaryOriginal();
  });

  window.addEventListener('hashchange', handleRouteChange);
  window.addEventListener('popstate', handleRouteChange);

  const originalPushState = history.pushState;
  history.pushState = function (...args) {
    const result = originalPushState.apply(this, args);
    queueMicrotask(handleRouteChange);
    return result;
  };

  const originalReplaceState = history.replaceState;
  history.replaceState = function (...args) {
    const result = originalReplaceState.apply(this, args);
    queueMicrotask(handleRouteChange);
    return result;
  };

  function boot() {
    if (state.booted || !document.documentElement) return;
    state.booted = true;
    injectStyle(css);
    applyRootState();
    setPreloading(true);
    observePage();
    if (shouldRender()) scheduleRebuild(0);
  }

  // document-start 时 <html> 也可能尚未创建。
  if (document.documentElement) {
    boot();
  } else {
    const ready = new MutationObserver(() => {
      if (!document.documentElement) return;
      ready.disconnect();
      boot();
    });
    ready.observe(document, { childList: true });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
      if (shouldRender()) scheduleRebuild(0);
    }, { once: true });
    window.addEventListener('load', () => {
      if (!document.getElementById(APP_ID)) setPreloading(false);
    }, { once: true });
  }
})();

/* ========================================================================
 * BYR Product UI v6 — board cards, modern pagination, global interaction
 * ====================================================================== */
(() => {
  'use strict';

  const SHELL_CLASS = 'bmui-shell';
  const BOARD_APP_ID = 'bmui-board-app';
  const ARTICLE_APP_ID = 'byr-comment-view-v4';
  const PREF_THEME = 'bcv4-theme';
  const PREF_BOARD_MODE = 'bmui-board-mode';
  const PREF_BOARD_DENSITY = 'bmui-board-density';
  const PREF_BOARD_PINNED = 'bmui-board-pinned-open';

  const uiState = {
    url: location.href,
    boardSignature: '',
    boardOriginal: false,
    mutationTimer: 0,
    activePager: null,
    pagerObserver: null,
    backToTopAbort: null,
  };

  const getValue = (key, fallback) => {
    try {
      if (typeof GM_getValue === 'function') return GM_getValue(key, fallback);
    } catch { /* fall through */ }
    try {
      const raw = localStorage.getItem(key);
      return raw === null ? fallback : JSON.parse(raw);
    } catch {
      return fallback;
    }
  };

  const setValue = (key, value) => {
    try {
      if (typeof GM_setValue === 'function') {
        GM_setValue(key, value);
        return;
      }
    } catch { /* fall through */ }
    try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* no-op */ }
  };

  // SPA 切页后地址栏可能仍保留上一页的 pathname 和 ?p=，只读当前路由。
  const hasHashRoute = (url) => /^#!?\/?(?:article|board)\//i.test(url.hash);
  const routeText = (url = location) => hasHashRoute(url) ? url.hash.split('?')[0] : url.pathname;
  const isNewFrontend = () => /^\/n(?:\/|$)/i.test(location.pathname);
  const isBoardRoute = () => /^(?:#!?)?\/?board(?:\/|$)/i.test(routeText());
  const isArticleRouteV6 = () => Boolean(routeKey(location.href, 'article'));

  const css = String.raw`
html.${SHELL_CLASS} {
  --bmui-bg: #f4f6f9;
  --bmui-surface: #ffffff;
  --bmui-surface-2: #f8fafc;
  --bmui-text: #172033;
  --bmui-text-2: #536076;
  --bmui-muted: #626f84;
  --bmui-line: #e3e8f0;
  --bmui-line-strong: #d5dce7;
  --bmui-primary: #245fc7;
  --bmui-on-primary: #ffffff;
  --bmui-primary-strong: #164cae;
  --bmui-primary-soft: #edf4ff;
  --bmui-success: #16845b;
  --bmui-warning: #a56a10;
  --bmui-danger: #c44242;
  --bmui-shadow-sm: 0 2px 10px rgba(23, 32, 51, .055);
  --bmui-shadow-md: 0 10px 34px rgba(23, 32, 51, .08);
  --bmui-radius: 14px;
  --bmui-radius-sm: 9px;
  color-scheme: light;
}

html.${SHELL_CLASS}[data-bmui-theme="dark"],
html.${SHELL_CLASS}[data-bcv4-theme="dark"] {
  --bmui-bg: #0f1319;
  --bmui-surface: #181d25;
  --bmui-surface-2: #1e242d;
  --bmui-text: #edf2f8;
  --bmui-text-2: #b7c0cd;
  --bmui-muted: #9ba9bb;
  --bmui-line: #2a323d;
  --bmui-line-strong: #394352;
  --bmui-primary: #8bb4ff;
  /* 同上：深色下当前页码是白字压浅蓝，几乎读不出自己在第几页。 */
  --bmui-on-primary: #101d33;
  --bmui-primary-strong: #a8c8ff;
  --bmui-primary-soft: #203453;
  --bmui-success: #6fd6ae;
  --bmui-warning: #efc46e;
  --bmui-danger: #ff9292;
  --bmui-shadow-sm: 0 3px 12px rgba(0, 0, 0, .18);
  --bmui-shadow-md: 0 12px 38px rgba(0, 0, 0, .28);
  color-scheme: dark;
}

html.${SHELL_CLASS} body {
  background: var(--bmui-bg) !important;
  color: var(--bmui-text);
  font-family: ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", Arial, sans-serif !important;
  -webkit-font-smoothing: antialiased;
  text-rendering: optimizeLegibility;
}

html.${SHELL_CLASS} a:focus-visible,
html.${SHELL_CLASS} summary:focus-visible,
html.${SHELL_CLASS} button:focus-visible,
html.${SHELL_CLASS} input:focus-visible,
html.${SHELL_CLASS} textarea:focus-visible,
html.${SHELL_CLASS} select:focus-visible {
  outline: 3px solid color-mix(in srgb, var(--bmui-primary) 28%, transparent) !important;
  outline-offset: 2px !important;
}

html.${SHELL_CLASS} #main,
html.${SHELL_CLASS} #body,
html.${SHELL_CLASS} .main,
html.${SHELL_CLASS} .b-content {
  color: var(--bmui-text);
}

/*
 * 深色下接管原生版面表格：外壳只改了 body 背景与上述四层的文字色，
 * 原生表格里大量 <td> 与 <a> 仍是站点自己的深色文字，落到 #0f1319
 * 的深底上就是黑底黑字——正是截图里那版「看不清的版面列表」。
 * 只在深色块内生效，浅色保持原样，避免误伤原生页面的正常配色。
 * 链接用主色；等级 / 未读角标等保留各自的强调色。
 */
html.${SHELL_CLASS}[data-bmui-theme="dark"] #main td,
html.${SHELL_CLASS}[data-bmui-theme="dark"] #main th,
html.${SHELL_CLASS}[data-bmui-theme="dark"] #body td,
html.${SHELL_CLASS}[data-bmui-theme="dark"] .b-content td {
  color: var(--bmui-text-2) !important;
  border-color: var(--bmui-line) !important;
}

html.${SHELL_CLASS}[data-bmui-theme="dark"] :is(#main, #body, .b-content) a:not(:where(#${BOARD_APP_ID} *, #${ARTICLE_APP_ID} *)) {
  color: var(--bmui-primary) !important;
}

/*
 * 原生外壳仍有几块硬编码白底：#main / .b-content 是内容面板，#xlist
 * 是左侧版面导航，#top_head 和 #u_login 也有自己的白色表面。只改 body
 * 背景是不够的，白色会从这些容器里整块漏出来。
 */
html.${SHELL_CLASS}[data-bmui-theme="dark"] #top_head,
html.${SHELL_CLASS}[data-bcv4-theme="dark"] #top_head,
html.${SHELL_CLASS}[data-bmui-theme="dark"] #main,
html.${SHELL_CLASS}[data-bcv4-theme="dark"] #main,
html.${SHELL_CLASS}[data-bmui-theme="dark"] .main,
html.${SHELL_CLASS}[data-bcv4-theme="dark"] .main,
html.${SHELL_CLASS}[data-bmui-theme="dark"] .b-content,
html.${SHELL_CLASS}[data-bcv4-theme="dark"] .b-content,
html.${SHELL_CLASS}[data-bmui-theme="dark"] #notice,
html.${SHELL_CLASS}[data-bcv4-theme="dark"] #notice {
  background-color: var(--bmui-surface) !important;
  color: var(--bmui-text) !important;
  border-color: var(--bmui-line) !important;
}

html.${SHELL_CLASS}[data-bmui-theme="dark"] #body,
html.${SHELL_CLASS}[data-bcv4-theme="dark"] #body {
  background-color: var(--bmui-bg) !important;
}

/* 左侧实际是 #menu > #xlist，不在 #main 里；上一轮规则因此没有命中它。 */
html.${SHELL_CLASS}[data-bmui-theme="dark"] #menu,
html.${SHELL_CLASS}[data-bcv4-theme="dark"] #menu,
html.${SHELL_CLASS}[data-bmui-theme="dark"] #xlist,
html.${SHELL_CLASS}[data-bcv4-theme="dark"] #xlist,
html.${SHELL_CLASS}[data-bmui-theme="dark"] #u_login,
html.${SHELL_CLASS}[data-bcv4-theme="dark"] #u_login,
html.${SHELL_CLASS}[data-bmui-theme="dark"] #left_adv,
html.${SHELL_CLASS}[data-bcv4-theme="dark"] #left_adv {
  background-color: var(--bmui-surface) !important;
  color: var(--bmui-text-2) !important;
  border-color: var(--bmui-line) !important;
}

html.${SHELL_CLASS}[data-bmui-theme="dark"] #menu #xlist a,
html.${SHELL_CLASS}[data-bcv4-theme="dark"] #menu #xlist a,
html.${SHELL_CLASS}[data-bmui-theme="dark"] #u_login a,
html.${SHELL_CLASS}[data-bcv4-theme="dark"] #u_login a {
  color: var(--bmui-text-2) !important;
}

html.${SHELL_CLASS}[data-bmui-theme="dark"] #menu #xlist .x-folder,
html.${SHELL_CLASS}[data-bcv4-theme="dark"] #menu #xlist .x-folder,
html.${SHELL_CLASS}[data-bmui-theme="dark"] #menu #xlist .x-leaf,
html.${SHELL_CLASS}[data-bcv4-theme="dark"] #menu #xlist .x-leaf {
  border-color: var(--bmui-line) !important;
}

html.${SHELL_CLASS}[data-bmui-theme="dark"] #menu #xlist .x-folder:hover,
html.${SHELL_CLASS}[data-bcv4-theme="dark"] #menu #xlist .x-folder:hover,
html.${SHELL_CLASS}[data-bmui-theme="dark"] #menu #xlist .x-leaf:hover,
html.${SHELL_CLASS}[data-bcv4-theme="dark"] #menu #xlist .x-leaf:hover {
  background-color: var(--bmui-primary-strong) !important;
}

html.${SHELL_CLASS}[data-bmui-theme="dark"] #menu #xlist .x-folder:hover a,
html.${SHELL_CLASS}[data-bcv4-theme="dark"] #menu #xlist .x-folder:hover a,
html.${SHELL_CLASS}[data-bmui-theme="dark"] #menu #xlist .x-leaf:hover a,
html.${SHELL_CLASS}[data-bcv4-theme="dark"] #menu #xlist .x-leaf:hover a {
  color: var(--bmui-on-primary) !important;
}

html.${SHELL_CLASS}[data-bmui-theme="dark"] #menu #xlist .x-child span.active > a,
html.${SHELL_CLASS}[data-bcv4-theme="dark"] #menu #xlist .x-child span.active > a {
  color: var(--bmui-primary-strong) !important;
}

/* 原生版面列表的白底和浅色表头也需要单独接管。 */
html.${SHELL_CLASS}[data-bmui-theme="dark"] #main .board-list,
html.${SHELL_CLASS}[data-bcv4-theme="dark"] #main .board-list,
html.${SHELL_CLASS}[data-bmui-theme="dark"] #main .m-table,
html.${SHELL_CLASS}[data-bcv4-theme="dark"] #main .m-table,
html.${SHELL_CLASS}[data-bmui-theme="dark"] .b-content .board-list,
html.${SHELL_CLASS}[data-bcv4-theme="dark"] .b-content .board-list,
html.${SHELL_CLASS}[data-bmui-theme="dark"] .b-content .m-table,
html.${SHELL_CLASS}[data-bcv4-theme="dark"] .b-content .m-table {
  background-color: var(--bmui-surface) !important;
  color: var(--bmui-text-2) !important;
}

html.${SHELL_CLASS}[data-bmui-theme="dark"] #main .board-list th,
html.${SHELL_CLASS}[data-bcv4-theme="dark"] #main .board-list th,
html.${SHELL_CLASS}[data-bmui-theme="dark"] #main .m-table th,
html.${SHELL_CLASS}[data-bcv4-theme="dark"] #main .m-table th,
html.${SHELL_CLASS}[data-bmui-theme="dark"] .b-content .board-list th,
html.${SHELL_CLASS}[data-bcv4-theme="dark"] .b-content .board-list th,
html.${SHELL_CLASS}[data-bmui-theme="dark"] .b-content .m-table th,
html.${SHELL_CLASS}[data-bcv4-theme="dark"] .b-content .m-table th {
  background-color: var(--bmui-surface-2) !important;
  color: var(--bmui-text-2) !important;
  border-color: var(--bmui-line) !important;
}

html.${SHELL_CLASS}[data-bmui-theme="dark"] #main .board-list td,
html.${SHELL_CLASS}[data-bcv4-theme="dark"] #main .board-list td,
html.${SHELL_CLASS}[data-bmui-theme="dark"] #main .m-table td,
html.${SHELL_CLASS}[data-bcv4-theme="dark"] #main .m-table td,
html.${SHELL_CLASS}[data-bmui-theme="dark"] .b-content .board-list td,
html.${SHELL_CLASS}[data-bcv4-theme="dark"] .b-content .board-list td,
html.${SHELL_CLASS}[data-bmui-theme="dark"] .b-content .m-table td,
html.${SHELL_CLASS}[data-bcv4-theme="dark"] .b-content .m-table td {
  background-color: var(--bmui-surface) !important;
  color: var(--bmui-text-2) !important;
  border-color: var(--bmui-line) !important;
}

html.${SHELL_CLASS}[data-bmui-theme="dark"] #main .board-list tr:hover td,
html.${SHELL_CLASS}[data-bcv4-theme="dark"] #main .board-list tr:hover td,
html.${SHELL_CLASS}[data-bmui-theme="dark"] #main .m-table tr:hover td,
html.${SHELL_CLASS}[data-bcv4-theme="dark"] #main .m-table tr:hover td,
html.${SHELL_CLASS}[data-bmui-theme="dark"] .b-content .board-list tr:hover td,
html.${SHELL_CLASS}[data-bcv4-theme="dark"] .b-content .board-list tr:hover td,
html.${SHELL_CLASS}[data-bmui-theme="dark"] .b-content .m-table tr:hover td,
html.${SHELL_CLASS}[data-bcv4-theme="dark"] .b-content .m-table tr:hover td {
  background-color: var(--bmui-primary-soft) !important;
}

/* “原始列表”以及文章页的原生楼层也不能把白色 body 单元格带回来。 */
html.${SHELL_CLASS}[data-bmui-theme="dark"] #main .article td,
html.${SHELL_CLASS}[data-bcv4-theme="dark"] #main .article td,
html.${SHELL_CLASS}[data-bmui-theme="dark"] #main .a-wrap .a-body td,
html.${SHELL_CLASS}[data-bcv4-theme="dark"] #main .a-wrap .a-body td,
html.${SHELL_CLASS}[data-bmui-theme="dark"] .b-content .article td,
html.${SHELL_CLASS}[data-bcv4-theme="dark"] .b-content .article td,
html.${SHELL_CLASS}[data-bmui-theme="dark"] .b-content .a-wrap .a-body td,
html.${SHELL_CLASS}[data-bcv4-theme="dark"] .b-content .a-wrap .a-body td {
  background-color: var(--bmui-surface) !important;
  color: var(--bmui-text-2) !important;
  border-color: var(--bmui-line) !important;
}

html.${SHELL_CLASS}[data-bmui-theme="dark"] #main .article .a-content,
html.${SHELL_CLASS}[data-bcv4-theme="dark"] #main .article .a-content,
html.${SHELL_CLASS}[data-bmui-theme="dark"] .b-content .article .a-content,
html.${SHELL_CLASS}[data-bcv4-theme="dark"] .b-content .article .a-content {
  color: var(--bmui-text) !important;
}

html.${SHELL_CLASS}[data-bmui-theme="dark"] #main .article a,
html.${SHELL_CLASS}[data-bcv4-theme="dark"] #main .article a,
html.${SHELL_CLASS}[data-bmui-theme="dark"] .b-content .article a,
html.${SHELL_CLASS}[data-bcv4-theme="dark"] .b-content .article a {
  color: var(--bmui-primary) !important;
}

/* 自己插入的评论区不依赖原生表格的颜色，避免外层白底在区块边缘露出。 */
html.${SHELL_CLASS}[data-bmui-theme="dark"] #${ARTICLE_APP_ID},
html.${SHELL_CLASS}[data-bcv4-theme="dark"] #${ARTICLE_APP_ID} {
  background-color: var(--bmui-bg) !important;
  color: var(--bmui-text) !important;
}

html.${SHELL_CLASS}[data-bmui-theme="dark"] #${ARTICLE_APP_ID} .bcv-thread,
html.${SHELL_CLASS}[data-bcv4-theme="dark"] #${ARTICLE_APP_ID} .bcv-thread,
html.${SHELL_CLASS}[data-bmui-theme="dark"] #${ARTICLE_APP_ID} .bcv-comments,
html.${SHELL_CLASS}[data-bcv4-theme="dark"] #${ARTICLE_APP_ID} .bcv-comments,
html.${SHELL_CLASS}[data-bmui-theme="dark"] #${ARTICLE_APP_ID} .bcv-comment,
html.${SHELL_CLASS}[data-bcv4-theme="dark"] #${ARTICLE_APP_ID} .bcv-comment,
html.${SHELL_CLASS}[data-bmui-theme="dark"] #${ARTICLE_APP_ID} .bcv-reply-panel,
html.${SHELL_CLASS}[data-bcv4-theme="dark"] #${ARTICLE_APP_ID} .bcv-reply-panel {
  background-color: var(--bmui-surface) !important;
  color: var(--bmui-text) !important;
  border-color: var(--bmui-line) !important;
}

html.${SHELL_CLASS}[data-bmui-theme="dark"] #${ARTICLE_APP_ID} .bcv-comment + .bcv-comment,
html.${SHELL_CLASS}[data-bcv4-theme="dark"] #${ARTICLE_APP_ID} .bcv-comment + .bcv-comment {
  border-top-color: var(--bmui-line) !important;
}

html.${SHELL_CLASS}[data-bmui-theme="dark"] #${ARTICLE_APP_ID} .bcv-content,
html.${SHELL_CLASS}[data-bcv4-theme="dark"] #${ARTICLE_APP_ID} .bcv-content {
  background-color: transparent !important;
  color: var(--bmui-text) !important;
}

html.${SHELL_CLASS} #main input[type="text"],
html.${SHELL_CLASS} #main input[type="search"]:not(.bmui-board-search input),
html.${SHELL_CLASS} #main input[type="password"],
html.${SHELL_CLASS} #main textarea,
html.${SHELL_CLASS} #main select,
html.${SHELL_CLASS} .b-content input[type="text"],
html.${SHELL_CLASS} .b-content input[type="search"]:not(.bmui-board-search input),
html.${SHELL_CLASS} .b-content textarea,
html.${SHELL_CLASS} .b-content select {
  min-height: 36px;
  padding: 7px 10px !important;
  border: 1px solid var(--bmui-line-strong) !important;
  border-radius: 9px !important;
  background: var(--bmui-surface) !important;
  color: var(--bmui-text) !important;
  font: inherit !important;
  font-size: 14px !important;
  box-shadow: none !important;
}

/*
 * 这条是给论坛原生表单按钮用的。必须排除本脚本自己的按钮：帖子视图把
 * 赞 / 踩 渲染成 <button> 之后会落进 #main / .b-content 里被这里捕获，
 * 而下面几个 !important 会直接盖掉 .bcv-action 的字号与内边距——表现为
 * 赞 / 踩 变成一对带边框的大按钮，和旁边的「回复」完全不是一套东西。
 * 用类名前缀在选择器层面排除，比再叠一层 !important 去对冲干净得多。
 */
html.${SHELL_CLASS} #main input[type="submit"],
html.${SHELL_CLASS} #main input[type="button"],
html.${SHELL_CLASS} #main button:not([class*="bcv-"]):not([class*="bmui-"]),
html.${SHELL_CLASS} .b-content input[type="submit"],
html.${SHELL_CLASS} .b-content button:not([class*="bcv-"]):not([class*="bmui-"]) {
  min-height: 34px;
  padding: 6px 12px !important;
  border: 1px solid var(--bmui-line-strong) !important;
  border-radius: 9px !important;
  background: var(--bmui-surface) !important;
  color: var(--bmui-text-2) !important;
  font: inherit !important;
  font-size: 13px !important;
  font-weight: 650 !important;
  cursor: pointer;
}

/* Board product view */
#${BOARD_APP_ID} {
  width: min(calc(100% - 22px), 1120px);
  margin: 10px auto 30px;
  color: var(--bmui-text);
  font-family: inherit;
  text-align: left;
}

#${BOARD_APP_ID}, #${BOARD_APP_ID} *, #${BOARD_APP_ID} *::before, #${BOARD_APP_ID} *::after {
  box-sizing: border-box;
}

#${BOARD_APP_ID} a { text-decoration: none !important; }
#${BOARD_APP_ID} [hidden] { display: none !important; }

.bmui-board-header {
  position: sticky;
  top: 6px;
  z-index: 140;
  display: grid;
  grid-template-columns: minmax(160px, 1fr) minmax(220px, 360px) auto;
  align-items: center;
  gap: 10px;
  margin-bottom: 12px;
  padding: 10px 12px;
  border: 1px solid color-mix(in srgb, var(--bmui-line) 88%, transparent);
  border-radius: 13px;
  background: color-mix(in srgb, var(--bmui-surface) 91%, transparent);
  box-shadow: var(--bmui-shadow-sm);
  backdrop-filter: blur(16px) saturate(140%);
}

.bmui-board-heading { min-width: 0; }
.bmui-board-heading h1 {
  margin: 0;
  color: var(--bmui-text);
  font-size: 20px;
  font-weight: 780;
  line-height: 1.25;
  letter-spacing: -.015em;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.bmui-board-heading p {
  margin: 2px 0 0;
  line-height: 1.4;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  color: var(--bmui-muted);
  font-size: 12px;
}

.bmui-board-search {
  position: relative;
  min-width: 0;
}
.bmui-board-search::before,
.bmui-board-search::after {
  content: "";
  position: absolute;
  left: 12px;
  top: calc(50% - 8px);
  width: 13px;
  height: 13px;
  border: 1.7px solid currentColor;
  border-radius: 50%;
  color: var(--bmui-muted);
  pointer-events: none;
}
.bmui-board-search::after {
  top: calc(50% + 4px);
  left: 22px;
  width: 6px;
  height: 2px;
  border: 0;
  border-radius: 2px;
  background: currentColor;
  transform: rotate(45deg);
}
.bmui-board-search input {
  width: 100%;
  height: 38px;
  padding: 7px 10px 7px 35px !important;
  border: 1px solid var(--bmui-line) !important;
  border-radius: 10px !important;
  background: var(--bmui-surface-2) !important;
  color: var(--bmui-text) !important;
  font: inherit !important;
  font-size: 14px !important;
}
.bmui-board-search input::placeholder { color: var(--bmui-muted); }
.bmui-board-search input:focus + kbd,
.bmui-board-search input:not(:placeholder-shown) + kbd { display: none; }
.bmui-board-search kbd {
  pointer-events: none;
  position: absolute;
  right: 9px;
  top: 50%;
  transform: translateY(-50%);
  padding: 1px 5px;
  border: 1px solid var(--bmui-line);
  border-radius: 5px;
  color: var(--bmui-muted);
  background: var(--bmui-surface);
  font: 11px/1.5 ui-monospace, SFMono-Regular, Consolas, monospace;
}

.bmui-board-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 5px;
  white-space: nowrap;
}

.bmui-ui-button,
.bmui-action-link {
  appearance: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 34px;
  padding: 6px 10px;
  border: 1px solid var(--bmui-line-strong);
  border-radius: 9px;
  background: var(--bmui-surface);
  color: var(--bmui-text-2) !important;
  font: inherit;
  font-size: 12px;
  font-weight: 690;
  line-height: 1;
  cursor: pointer;
}
.bmui-ui-button:hover,
.bmui-ui-button[aria-pressed="true"],
.bmui-action-link:hover {
  border-color: color-mix(in srgb, var(--bmui-primary) 50%, var(--bmui-line));
  background: var(--bmui-primary-soft);
  color: var(--bmui-primary) !important;
}
.bmui-action-link.bmui-primary-action {
  border-color: var(--bmui-primary);
  background: var(--bmui-primary);
  color: var(--bmui-on-primary) !important;
}

.bmui-topic-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}

#${BOARD_APP_ID}[data-view="list"] .bmui-topic-grid {
  grid-template-columns: 1fr;
  gap: 7px;
}

.bmui-topic-card {
  position: relative;
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 108px;
  padding: 14px 15px 12px;
  border: 1px solid var(--bmui-line);
  border-radius: 13px;
  background: var(--bmui-surface);
  box-shadow: 0 1px 0 rgba(23, 32, 51, .025);
  cursor: pointer;
  transition: transform .16s ease, border-color .16s ease, box-shadow .16s ease, background .16s ease;
}
.bmui-topic-card:hover {
  transform: translateY(-1px);
  border-color: color-mix(in srgb, var(--bmui-primary) 36%, var(--bmui-line));
  box-shadow: var(--bmui-shadow-sm);
  background: color-mix(in srgb, var(--bmui-surface) 97%, var(--bmui-primary-soft));
}
.bmui-topic-card:focus-within {
  outline: 3px solid color-mix(in srgb, var(--bmui-primary) 25%, transparent);
  outline-offset: 2px;
}
.bmui-topic-card[data-hidden="true"] { display: none !important; }
.bmui-topic-card[data-unread="true"]::before {
  content: "";
  position: absolute;
  left: -4px;
  top: 19px;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--bmui-primary);
  box-shadow: 0 0 0 3px var(--bmui-bg);
}

.bmui-topic-badges {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  min-height: 18px;
  margin-bottom: 4px;
}
.bmui-badge {
  display: inline-flex;
  align-items: center;
  min-height: 18px;
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--bmui-surface-2);
  color: var(--bmui-text-2);
  font-size: 10px;
  font-weight: 760;
  line-height: 1;
}
.bmui-badge[data-kind="notice"] { background: #fff1df; color: #9a5b0c; }
.bmui-badge[data-kind="top"] { background: #ffecec; color: #b23d3d; }
.bmui-badge[data-kind="digest"] { background: #eaf8f1; color: #167553; }
html.${SHELL_CLASS}[data-bmui-theme="dark"] .bmui-badge[data-kind="notice"],
html.${SHELL_CLASS}[data-bcv4-theme="dark"] .bmui-badge[data-kind="notice"] { background: #3b2d1d; color: #f0c277; }
html.${SHELL_CLASS}[data-bmui-theme="dark"] .bmui-badge[data-kind="top"],
html.${SHELL_CLASS}[data-bcv4-theme="dark"] .bmui-badge[data-kind="top"] { background: #3a2225; color: #ff9c9c; }
html.${SHELL_CLASS}[data-bmui-theme="dark"] .bmui-badge[data-kind="digest"],
html.${SHELL_CLASS}[data-bcv4-theme="dark"] .bmui-badge[data-kind="digest"] { background: #18372c; color: #75d3ac; }

.bmui-topic-title {
  display: -webkit-box;
  min-width: 0;
  margin: 0;
  overflow: hidden;
  color: var(--bmui-text) !important;
  font-size: 16.5px;
  font-weight: 710;
  line-height: 1.43;
  letter-spacing: -.006em;
  overflow-wrap: anywhere;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
}
.bmui-topic-title:hover { color: var(--bmui-primary) !important; }

.bmui-topic-meta {
  display: grid;
  grid-template-columns: minmax(28%, 1fr) minmax(0, max-content);
  align-items: end;
  gap: 10px;
  margin-top: auto;
  padding-top: 11px;
  color: var(--bmui-muted);
  font-size: 12px;
  line-height: 1.35;
}
.bmui-topic-author,
.bmui-topic-latest {
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.bmui-topic-author strong { color: var(--bmui-text-2); font-weight: 650; }
.bmui-topic-stats {
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 7px;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
.bmui-topic-replies {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  gap: 3px;
  color: var(--bmui-text-2);
  font-weight: 670;
}

#${BOARD_APP_ID}[data-density="compact"] .bmui-topic-grid { gap: 7px; }
#${BOARD_APP_ID}[data-density="compact"] .bmui-topic-card {
  min-height: 82px;
  padding: 10px 12px 9px;
  border-radius: 10px;
}
#${BOARD_APP_ID}[data-density="compact"] .bmui-topic-badges { margin-bottom: 2px; min-height: 15px; }
#${BOARD_APP_ID}[data-density="compact"] .bmui-badge { min-height: 16px; font-size: 9.5px; }
#${BOARD_APP_ID}[data-density="compact"] .bmui-topic-title { font-size: 15.5px; -webkit-line-clamp: 1; }
#${BOARD_APP_ID}[data-density="compact"] .bmui-topic-meta { padding-top: 7px; font-size: 11.5px; }

#${BOARD_APP_ID}[data-view="list"] .bmui-topic-card {
  min-height: 0;
  padding: 12px 14px;
}
#${BOARD_APP_ID}[data-view="list"] .bmui-topic-badges { min-height: 0; margin-bottom: 3px; }
#${BOARD_APP_ID}[data-view="list"] .bmui-topic-title { -webkit-line-clamp: 1; }

.bmui-board-empty {
  grid-column: 1 / -1;
  padding: 48px 20px;
  border: 1px dashed var(--bmui-line-strong);
  border-radius: 13px;
  color: var(--bmui-muted);
  background: var(--bmui-surface);
  text-align: center;
}

/* 置顶与公告折叠区：默认收起，避免每次进版面都要先滚过一屏常驻帖。 */
.bmui-pinned {
  margin-bottom: 10px;
  border: 1px solid var(--bmui-line);
  border-radius: 13px;
  background: var(--bmui-surface);
}

.bmui-pinned-summary {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 42px;
  padding: 9px 14px;
  border-radius: 12px;
  color: var(--bmui-text-2);
  font-size: 13px;
  font-weight: 700;
  cursor: pointer;
  user-select: none;
  /* 去掉浏览器默认的三角标记，换成下面自绘的箭头。 */
  list-style: none;
}
.bmui-pinned-summary::-webkit-details-marker { display: none; }
.bmui-pinned-summary:hover { background: var(--bmui-surface-2); }

.bmui-pinned-summary::before {
  content: "▸";
  color: var(--bmui-muted);
  font-size: 12px;
  transition: transform .15s ease;
}
.bmui-pinned[open] > .bmui-pinned-summary::before { transform: rotate(90deg); }

.bmui-pinned-count {
  margin-left: auto;
  color: var(--bmui-muted);
  font-size: 12px;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
}

.bmui-pinned-grid { padding: 0 10px 10px; }

html.${SHELL_CLASS}:not(.bmui-board-original) .bmui-original-board-control,
.bmui-original-topic-table { display: none !important; }
html.bmui-board-original .bmui-original-topic-table { display: revert !important; }
html.bmui-board-original #${BOARD_APP_ID} :is(.bmui-board-body, .bmui-board-search, .bmui-board-heading p) { display: none !important; }
html.bmui-board-original .bmui-board-header { grid-template-columns: minmax(0, 1fr) auto; }
html.bmui-board-original .bmui-board-actions { grid-column: 2; grid-row: 1; }

/* Unified pagination */
.bmui-pager {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  width: min(100%, 760px);
  margin: 12px auto;
  padding: 6px;
  border: 1px solid var(--bmui-line);
  border-radius: 12px;
  background: var(--bmui-surface);
  box-shadow: var(--bmui-shadow-sm);
}
#${BOARD_APP_ID} .bmui-pager { width: 100%; }
.bmui-page-button,
.bmui-page-number {
  appearance: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 38px;
  height: 38px;
  padding: 0 10px;
  border: 1px solid transparent;
  border-radius: 9px;
  background: transparent;
  color: var(--bmui-text-2) !important;
  font: inherit;
  font-size: 13px;
  font-weight: 690;
  line-height: 1;
  text-decoration: none !important;
  cursor: pointer;
}
.bmui-page-button:hover,
.bmui-page-number:hover {
  border-color: var(--bmui-line);
  background: var(--bmui-primary-soft);
  color: var(--bmui-primary) !important;
}
.bmui-page-number[aria-current="page"] {
  border-color: var(--bmui-primary);
  background: var(--bmui-primary);
  color: var(--bmui-on-primary) !important;
  box-shadow: 0 3px 10px color-mix(in srgb, var(--bmui-primary) 22%, transparent);
}
.bmui-page-button[aria-disabled="true"] {
  opacity: .36;
  pointer-events: none;
}
.bmui-page-options { display: contents; }
.bmui-page-switch { display: none; }
.bmui-page-info {
  min-width: 62px;
  color: var(--bmui-muted);
  font-size: 12px;
  text-align: center;
  font-variant-numeric: tabular-nums;
}
.bmui-page-ellipsis { color: var(--bmui-muted); padding: 0 2px; }

.bmui-floating-pager {
  position: fixed;
  left: 50%;
  bottom: max(14px, env(safe-area-inset-bottom));
  z-index: 9998;
  display: flex;
  align-items: center;
  gap: 5px;
  padding: 6px;
  border: 1px solid color-mix(in srgb, var(--bmui-line) 88%, transparent);
  border-radius: 14px;
  background: color-mix(in srgb, var(--bmui-surface) 91%, transparent);
  box-shadow: 0 10px 34px rgba(17, 27, 45, .17);
  backdrop-filter: blur(17px) saturate(145%);
  transform: translateX(-50%);
}
.bmui-floating-pager[hidden],
body:has(textarea:focus, [contenteditable="true"]:focus) .bmui-floating-pager { display: none; }
.bmui-floating-pager .bmui-page-button { min-width: 46px; height: 42px; }
.bmui-floating-pager .bmui-page-info { padding: 0 5px; font-weight: 680; }

/* Article page integration */
#${ARTICLE_APP_ID} .bmui-article-top-pager { margin-top: -1px; margin-bottom: 9px; }
#${ARTICLE_APP_ID} .bmui-article-bottom-pager { margin-top: 13px; }
html.${SHELL_CLASS} #${ARTICLE_APP_ID} { padding-bottom: 66px; }

/* Small utility: back to top */
#bmui-back-to-top {
  position: fixed;
  right: max(14px, env(safe-area-inset-right));
  bottom: max(18px, env(safe-area-inset-bottom));
  z-index: 9997;
  display: grid;
  place-items: center;
  width: 42px;
  height: 42px;
  border: 1px solid var(--bmui-line);
  border-radius: 12px;
  background: color-mix(in srgb, var(--bmui-surface) 92%, transparent);
  color: var(--bmui-text-2);
  box-shadow: var(--bmui-shadow-sm);
  backdrop-filter: blur(12px);
  cursor: pointer;
  opacity: 0;
  transform: translateY(8px);
  pointer-events: none;
  transition: opacity .16s ease, transform .16s ease, background .16s ease;
}
#bmui-back-to-top[data-visible="true"] {
  opacity: 1;
  transform: translateY(0);
  pointer-events: auto;
}
#bmui-back-to-top:hover { background: var(--bmui-primary-soft); color: var(--bmui-primary); }

@media (max-width: 900px) {
  .bmui-board-header {
    grid-template-columns: minmax(0, 1fr) auto;
  }
  .bmui-board-search { grid-column: 1 / -1; grid-row: 2; }
}

@media (max-width: 720px) {
  #${BOARD_APP_ID} { width: min(calc(100% - 10px), 1120px); margin-top: 5px; }
  .bmui-board-header {
    top: 3px;
    padding: 9px 10px;
    border-radius: 11px;
    grid-template-columns: minmax(0, 2fr) minmax(0, 3fr);
    gap: 8px;
  }
  .bmui-board-heading h1 { font-size: 18px; }
  .bmui-board-search { grid-column: 2; grid-row: 1; }
  .bmui-board-search input { font-size: 16px !important; height: 40px; }
  .bmui-board-search kbd { display: none; }
  .bmui-board-actions {
    grid-column: 1 / -1;
    grid-row: 2;
    min-width: 0;
    overflow-x: auto;
    justify-content: flex-start;
    scrollbar-width: none;
  }
  .bmui-board-actions > * { flex: 1 0 auto; min-height: 38px; padding: 6px 7px; font-size: 13px; }
  .bmui-board-actions::-webkit-scrollbar { display: none; }
  .bmui-topic-grid { grid-template-columns: 1fr; gap: 8px; }
  .bmui-topic-card { min-height: 96px; padding: 12px 13px 10px; border-radius: 11px; }
  .bmui-topic-title { font-size: 16px; }
  .bmui-topic-meta { padding-top: 9px; }
  .bmui-pager { box-sizing: border-box; width: 100%; flex-wrap: wrap; }
  .bmui-pager .bmui-page-switch {
    display: inline-flex;
    background: var(--bmui-primary);
    color: var(--bmui-on-primary) !important;
    font-variant-numeric: tabular-nums;
  }
  .bmui-page-switch::after { content: "▾"; margin-left: 6px; }
  .bmui-page-switch[aria-expanded="true"]::after { content: "▴"; }
  .bmui-page-options { display: none; }
  .bmui-page-switch[aria-expanded="true"] + .bmui-page-options {
    display: flex;
    flex: 1 0 100%;
    flex-wrap: wrap;
    order: 1;
    align-items: center;
    justify-content: center;
    gap: 3px;
  }
  .bmui-page-button, .bmui-page-number { flex: 0 0 auto; min-width: 40px; height: 40px; padding: 0 7px; }
  .bmui-floating-pager { bottom: max(8px, env(safe-area-inset-bottom)); }
  .bmui-floating-pager .bmui-page-button { min-width: 50px; height: 44px; padding: 0; }
  #bmui-back-to-top { right: 8px; bottom: 64px; }
}

@media (prefers-reduced-motion: reduce) {
  .bmui-topic-card, #bmui-back-to-top { transition: none !important; }
  .bmui-topic-card:hover { transform: none; }
  .bmui-pinned-summary::before { transition: none !important; }
}
`;

  function injectCss(value) {
    if (typeof GM_addStyle === 'function') {
      GM_addStyle(value);
      return;
    }
    const style = document.createElement('style');
    style.textContent = value;
    (document.head || document.documentElement)?.appendChild(style);
  }

  if (document.documentElement) injectCss(css);
  else document.addEventListener('DOMContentLoaded', () => injectCss(css), { once: true });

  // bbs.byr.cn 是不带 viewport 的旧站，手机浏览器会按 ~980px 布局视口渲染，
  // 于是本脚本所有 max-width 断点（680 / 720 / 900px）永远不触发，移动端
  // 只能拿到缩放后的桌面布局。viewport-fit=cover 同时让已有的
  // env(safe-area-inset-*) 表达式在刘海屏上真正生效。
  function ensureViewport() {
    if (isNewFrontend()) return;
    if (document.querySelector('meta[name="viewport"]')) return;

    const meta = document.createElement('meta');
    meta.name = 'viewport';
    meta.content = 'width=device-width, initial-scale=1, viewport-fit=cover';
    meta.dataset.bmuiViewport = '1';
    (document.head || document.documentElement)?.appendChild(meta);
  }

  if (!shellDisabled()) ensureViewport();

  /**
   * 用户是否要求看原版界面。
   * 「临时原版」按钮与 Alt+Shift+C 只改帖子视图那个 IIFE 的内存状态，会在
   * documentElement 上留下 data-bcv4-off；「持久停用」写的是 bcv4-enabled。
   * 两者都必须让整站外壳一起退场，否则用户点了“原版”却还是拿到被改写的
   * 背景、字体和原生表单控件。
   */
  function shellDisabled() {
    if (document.documentElement?.dataset.bcv4Off === '1') return true;
    return getValue('bcv4-enabled', true) === false;
  }

  /** 移除整站外壳注入的所有节点与根类，把页面还给论坛。 */
  function teardownShell() {
    const root = document.documentElement;
    root?.classList.remove(SHELL_CLASS, 'bmui-board-original');
    document.querySelector('meta[data-bmui-viewport]')?.remove();

    uiState.backToTopAbort?.abort();
    uiState.backToTopAbort = null;

    clearBoard();
    document.getElementById('bmui-back-to-top')?.remove();
    clearFloatingPager();
    document.querySelectorAll('.bmui-article-top-pager, .bmui-article-bottom-pager')
      .forEach((node) => node.remove());
  }

  function syncShell() {
    const root = document.documentElement;
    if (!root || isNewFrontend() || shellDisabled()) {
      teardownShell();
      return;
    }
    root.classList.add(SHELL_CLASS);
    ensureViewport();
    const savedTheme = getValue(PREF_THEME, 'auto');
    const dark = savedTheme === 'dark' || (savedTheme === 'auto' && matchMedia?.('(prefers-color-scheme: dark)').matches);
    root.dataset.bmuiTheme = dark ? 'dark' : 'light';
    root.classList.toggle('bmui-board-original', uiState.boardOriginal);
  }

  function text(node) {
    return (node?.textContent || '').replace(/\s+/g, ' ').trim();
  }

  function unique(nodes) {
    return [...new Set(nodes.filter(Boolean))];
  }

  function articleHref(anchor) {
    const value = anchor?.getAttribute('href') || '';
    return /(?:^|\/|#!?)article\/[^/?#]+\/\d+/i.test(value) ? value : '';
  }

  function topicAnchorIn(node) {
    // Matches text that is ENTIRELY a date/time stamp (HH:MM[:SS], 今天/昨天
    // + time, YYYY-MM-DD or MM-DD with -/./ separators, optional trailing
    // time) so a metadata link never outranks a real title on text length.
    const metadataOnly = /^(?:(?:今天|昨天)\s*\d{1,2}:\d{2}(?::\d{2})?|(?:\d{4}[-./]\d{1,2}[-./]\d{1,2}|\d{1,2}[-./]\d{1,2})(?:\s+\d{1,2}:\d{2}(?::\d{2})?)?|\d{1,2}:\d{2}(?::\d{2})?)$/;
    const anchors = [...node.querySelectorAll('a[href]')]
      .filter((a) => articleHref(a))
      .filter((a) => !/^(回复|回帖|查看|原文|更多)$/i.test(text(a)))
      .filter((a) => !metadataOnly.test(text(a)));
    return anchors.sort((a, b) => text(b).length - text(a).length)[0] || null;
  }

  function collectBoardGroups() {
    const anchors = [...document.querySelectorAll('a[href]')]
      .filter((a) => !a.closest(`#${BOARD_APP_ID}, #${ARTICLE_APP_ID}`))
      .filter((a) => articleHref(a));

    const rowCandidates = unique(anchors.map((anchor) =>
      anchor.closest('tr') ||
      anchor.closest('li') ||
      anchor.closest('.topic-item, .board-item, .b-item, .list-item')
    ));

    const validRows = rowCandidates.filter((row) => text(topicAnchorIn(row)).length >= 2);

    const tableCounts = new Map();
    const rowTables = validRows.map((row) => {
      const table = row.closest('table');
      if (table) tableCounts.set(table, (tableCounts.get(table) || 0) + 1);
      return table;
    });
    const tables = [...tableCounts.keys()].filter((table) => tableCounts.get(table) >= 2);
    if (tables.length) {
      const rows = validRows.filter((_, i) => tableCounts.get(rowTables[i]) >= 2);
      return { rows, containers: tables };
    }

    const parentGroups = new Map();
    validRows.forEach((row) => {
      const parent = row.parentElement;
      if (!parent) return;
      const list = parentGroups.get(parent) || [];
      list.push(row);
      parentGroups.set(parent, list);
    });
    const selected = [...parentGroups.entries()].filter(([, rows]) => rows.length >= 2);
    return {
      rows: unique(selected.flatMap(([, rows]) => rows)),
      containers: selected.map(([parent]) => parent),
    };
  }

  function routeBoardName() {
    const value = routeText();
    const match = value.match(/(?:#!?)?board\/([^/?#]+)/i);
    if (!match) return '版面主题';
    try { return decodeURIComponent(match[1]); } catch { return match[1]; }
  }

  function findBoardTitle() {
    const candidates = [
      '.b-head h1', '.board-title', '.b-title', '#main h1', '#main h2',
      '.b-nav', '.location', '.breadcrumb', '.breadcrumbs'
    ];
    for (const selector of candidates) {
      for (const node of document.querySelectorAll(selector)) {
        if (node.closest(`#${BOARD_APP_ID}`)) continue;
        let value = text(node).replace(/^北邮人论坛\s*[>›»]+\s*/i, '').trim();
        // '>>'.split('>>') 得到 ['', '']，filter(Boolean) 之后是空数组，
        // pop() 返回 undefined，再 .trim() 会抛 TypeError。renderBoard 是
        // 同步调用且外层没有 try/catch，整个版面列表会因此渲染不出来。
        if (value.includes('>>')) {
          value = (value.split('>>').filter(Boolean).pop() || '').trim();
        }
        if (value && value.length <= 90 && !/分页|贴数|文章数/i.test(value)) return value;
      }
    }
    return routeBoardName();
  }

  /**
   * 标记只认两个高置信信号：标题开头的方括号前缀（[公告] /【置顶】），
   * 以及行自身的类名。
   *
   * 此前是拿「标题 + 整行文本」匹配、且方括号可选，于是「关于公告栏的疑问」
   * 会被判成公告、作者名里带「精华」的帖子会平白多个徽标。徽标标错只是显示
   * 问题，但下面的折叠功能要按这个判断收起帖子，误判就变成正常帖子凭空消失，
   * 因此必须收紧。
   */
  function extractBadges(rawTitle, row) {
    const prefix = String(rawTitle || '')
      .match(/^\s*(?:[\[【]\s*(?:公告|置顶|精华|版规)\s*[\]】]\s*)+/)?.[0] || '';
    const rowClass = `${row?.className || ''} ${row?.parentElement?.className || ''}`;

    const marked = (word, classPattern) =>
      prefix.includes(word) || classPattern.test(rowClass);

    const result = [];
    if (prefix.includes('版规') || marked('公告', /notice|announce/i)) {
      result.push({ label: '公告', kind: 'notice' });
    }
    if (marked('置顶', /(?:^|[\s_-])(?:top|sticky)(?:[\s_-]|$)/i)) {
      result.push({ label: '置顶', kind: 'top' });
    }
    if (marked('精华', /digest|elite/i)) {
      result.push({ label: '精华', kind: 'digest' });
    }
    return result;
  }

  /** 公告与置顶归为「需要折叠」的一类；精华仍留在正常列表里。 */
  function isPinnedTopic(topic) {
    return topic.badges.some((badge) => badge.kind === 'notice' || badge.kind === 'top');
  }

  function parseDate(value) {
    const patterns = [
      /\b(20\d{2}[-/.]\d{1,2}[-/.]\d{1,2}(?:\s+\d{1,2}:\d{2})?)\b/,
      /\b(\d{1,2}[-/.]\d{1,2}(?:\s+\d{1,2}:\d{2})?)\b/,
      /((?:今天|昨天)\s*\d{1,2}:\d{2}|\b\d{1,2}:\d{2})\b/
    ];
    for (const pattern of patterns) {
      const match = value.match(pattern);
      if (match) return match[1];
    }
    return '';
  }

  function userLinksIn(row) {
    return [...row.querySelectorAll('a[href]')]
      .filter((a) => !articleHref(a))
      .filter((a) => /user|query|mail/i.test(a.getAttribute('href') || '') || /作者|用户|最后回复/i.test(a.className || ''))
      .filter((a) => text(a));
  }

  function parseReplyCount(row, titleAnchor) {
    const direct = row.querySelector('.reply, .replies, .reply-count, .b-reply, [class*="reply-count"], [class*="replynum"]');
    const directMatch = text(direct).match(/\d+/);
    if (directMatch) return Number(directMatch[0]);

    const cells = [...row.querySelectorAll('td')];
    const titleCell = titleAnchor.closest('td');
    const titleIndex = cells.indexOf(titleCell);

    // 只看标题列之后的单元格，跳过行首可能存在的序号列；经典版面表格的
    // 列序是 标题｜作者｜回复｜浏览｜日期，因此回复数是其后的第一个纯数字
    // 单元格，取最后一个会拿到浏览数。
    const numbers = (titleIndex >= 0 ? cells.slice(titleIndex + 1) : cells)
      .map((cell) => text(cell))
      .filter((value) => /^\d{1,6}$/.test(value))
      .map(Number);

    return numbers.length ? numbers[0] : null;
  }

  /**
   * 与 IIFE A 中的同名函数保持一致（两个 IIFE 作用域独立）。
   * 主题卡片的 href 会被写进 <a> 并在整卡点击时赋给 location.href，
   * javascript: 一旦混进来就会直接执行。
   */
  function isSafeUrl(value) {
    const raw = String(value ?? '')
      .replace(/[\u0000-\u0020\u007f]/g, '')
      .trim();

    if (!raw) return false;
    if (!/^[a-z][a-z0-9+.-]*:/i.test(raw)) return true;
    return /^(?:https?|mailto|tel):/i.test(raw);
  }

  function parseTopic(row, index) {
    const titleAnchor = topicAnchorIn(row);
    if (!titleAnchor) return null;
    if (!isSafeUrl(titleAnchor.href)) return null;
    const rawTitle = text(titleAnchor);
    if (!rawTitle) return null;

    // 与 extractBadges 保持同一套规则：只剥离真正的方括号前缀。
    // 方括号一旦可选，「公告板报名帖」会被砍成「板报名帖」。
    const cleanTitle = rawTitle
      .replace(/^\s*(?:[\[【]\s*(?:公告|置顶|精华|版规)\s*[\]】]\s*)+/g, '')
      .trim() || rawTitle;
    // textContent 会把紧挨的数字单元格拼成一串，导致日期边界丢失。
    const rowValue = row.cells ? [...row.cells].map(text).join(' ') : text(row);
    const users = userLinksIn(row);
    const author = text(users[0]) || text(row.querySelector('.author, .b-author, [class*="author"]')) || '匿名用户';
    const latestAuthor = text(users.at(-1)) || '';
    const replyCount = parseReplyCount(row, titleAnchor);
    const date = parseDate(rowValue);
    const unread = /unread|new|未读/i.test(`${row.className} ${titleAnchor.className}`) || getComputedStyle(titleAnchor).fontWeight >= 600;

    return {
      index,
      href: titleAnchor.href,
      title: cleanTitle,
      fullTitle: rawTitle,
      author,
      latestAuthor: latestAuthor !== author ? latestAuthor : '',
      replyCount,
      date,
      badges: extractBadges(rawTitle, row),
      unread,
      source: row,
    };
  }

  function makeBadge(item) {
    const badge = document.createElement('span');
    badge.className = 'bmui-badge';
    badge.dataset.kind = item.kind;
    badge.textContent = item.label;
    return badge;
  }

  function makeTopicCard(topic) {
    const card = document.createElement('article');
    card.className = 'bmui-topic-card';
    card.dataset.unread = String(topic.unread);
    card.dataset.search = `${topic.fullTitle} ${topic.author} ${topic.latestAuthor} ${topic.badges.map((badge) => badge.label).join(' ')}`.toLowerCase();

    const badges = document.createElement('div');
    badges.className = 'bmui-topic-badges';
    topic.badges.forEach((badge) => badges.appendChild(makeBadge(badge)));

    const title = document.createElement('a');
    title.className = 'bmui-topic-title';
    title.href = topic.href;
    title.textContent = topic.title;
    title.title = topic.fullTitle;

    const meta = document.createElement('div');
    meta.className = 'bmui-topic-meta';

    const author = document.createElement('div');
    author.className = 'bmui-topic-author';
    author.innerHTML = `作者 <strong></strong>`;
    author.querySelector('strong').textContent = topic.author;

    const stats = document.createElement('div');
    stats.className = 'bmui-topic-stats';
    if (topic.date) {
      const latest = document.createElement('span');
      latest.className = 'bmui-topic-latest';
      latest.textContent = topic.latestAuthor ? `${topic.latestAuthor} · ${topic.date}` : topic.date;
      latest.title = topic.latestAuthor ? `最后回复：${topic.latestAuthor}` : '更新时间';
      stats.appendChild(latest);
    }
    if (topic.replyCount !== null) {
      const replies = document.createElement('span');
      replies.className = 'bmui-topic-replies';
      replies.textContent = `${topic.replyCount} 回复`;
      replies.title = `${topic.replyCount} 条回复`;
      stats.appendChild(replies);
    }

    meta.append(author, stats);
    if (topic.badges.length) card.appendChild(badges);
    card.append(title, meta);

    // 卡片本身不再是焦点目标：内部的标题链接才是唯一 tab 停靠点，也是
    // 屏幕阅读器读到的可访问名称。此前卡片是带 tabIndex 的 <article>，
    // 既没有 role，又和内部链接构成两个停靠点（20 条主题要按 40 多次
    // Tab），还拦截了空格键，导致焦点落在卡片上时无法翻页滚动。
    card.addEventListener('click', (event) => {
      // 让位给内部链接/按钮，以及“新标签页打开”这类修饰键手势。
      if (event.target.closest('a, button')) return;
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      location.href = topic.href;
    });
    return card;
  }

  function findBoardActions() {
    const patterns = /^(?:[+＋]\s*)?(?:新话题|发表主题|发表文章|发文|发帖|新主题)$/;
    return unique([...document.querySelectorAll('a[href]')]
      .filter((a) => !a.closest(`#${BOARD_APP_ID}, #${ARTICLE_APP_ID}`))
      .filter((a) => !articleHref(a) && patterns.test(text(a))))
      .slice(0, 1);
  }

  function makeUiButton(label, pressed, handler) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'bmui-ui-button';
    button.textContent = label;
    button.setAttribute('aria-pressed', String(Boolean(pressed)));
    button.addEventListener('click', handler);
    return button;
  }

  function toggleTheme() {
    const dark = document.documentElement.dataset.bmuiTheme === 'dark';
    setValue(PREF_THEME, dark ? 'light' : 'dark');
    document.dispatchEvent(new CustomEvent('bmui:themechange'));
  }

  function boardSignature(topics, pager) {
    // 首尾链接相同也可能有新回复、已读状态改变、置顶或中间行被替换。
    return JSON.stringify([location.href, pagerSignature(pager), topics.map((topic) => [
      topic.href, topic.fullTitle, topic.author, topic.latestAuthor, topic.replyCount,
      topic.date, topic.unread, topic.badges,
    ])]);
  }

  function matchesTopic(searchText, terms) {
    return terms.every((word) => searchText.includes(word));
  }

  function clearBoard() {
    document.getElementById(BOARD_APP_ID)?.remove();
    document.querySelectorAll('.bmui-original-topic-table, .bmui-original-board-control')
      .forEach((node) => node.classList.remove('bmui-original-topic-table', 'bmui-original-board-control'));
    uiState.boardSignature = '';
  }

  function createBoard() {
    const app = document.createElement('main');
    app.id = BOARD_APP_ID;
    app.setAttribute('aria-label', '现代版面主题列表');

    const header = document.createElement('header');
    header.className = 'bmui-board-header';

    const heading = document.createElement('div');
    heading.className = 'bmui-board-heading';
    const h1 = document.createElement('h1');
    const subtitle = document.createElement('p');
    subtitle.setAttribute('role', 'status');
    heading.append(h1, subtitle);

    const search = document.createElement('label');
    search.className = 'bmui-board-search';
    const input = document.createElement('input');
    input.type = 'search';
    input.placeholder = '搜索标题或作者';
    input.setAttribute('aria-label', '搜索本页标题、作者或标签，多个关键词用空格分隔');
    input.setAttribute('aria-keyshortcuts', '/');
    input.title = '多个关键词用空格分隔，按 Esc 清空';
    input.autocomplete = 'off';
    const key = document.createElement('kbd');
    key.textContent = '/';
    key.setAttribute('aria-hidden', 'true');
    search.append(input, key);

    const actions = document.createElement('div');
    actions.className = 'bmui-board-actions';

    findBoardActions().forEach((source) => {
      if (!isSafeUrl(source.href)) return;
      const link = document.createElement('a');
      link.className = 'bmui-action-link bmui-primary-action';
      link.href = source.href;
      link.textContent = text(source) || '发布主题';
      actions.appendChild(link);
      source.classList.add('bmui-original-board-control');
    });

    const viewButton = makeUiButton('列表', false, () => {
      const next = app.dataset.view === 'cards' ? 'list' : 'cards';
      app.dataset.view = next;
      setValue(PREF_BOARD_MODE, next);
      viewButton.textContent = next === 'cards' ? '列表' : '卡片';
    });

    const densityButton = makeUiButton('紧凑', false, () => {
      const next = app.dataset.density === 'compact' ? 'comfortable' : 'compact';
      app.dataset.density = next;
      setValue(PREF_BOARD_DENSITY, next);
      densityButton.textContent = next === 'compact' ? '舒适' : '紧凑';
    });

    viewButton.classList.add('bmui-view-button');
    densityButton.classList.add('bmui-density-button');
    const themeButton = makeUiButton('主题', false, toggleTheme);
    themeButton.classList.add('bmui-theme-button');
    const originalButton = makeUiButton('原始列表', uiState.boardOriginal, () => {
      uiState.boardOriginal = !uiState.boardOriginal;
      syncShell();
      syncBoardControls(app);
    });
    originalButton.classList.add('bmui-original-button');

    actions.append(viewButton, densityButton, themeButton, originalButton);
    header.append(heading, search, actions);
    app.appendChild(header);
    const body = document.createElement('div');
    body.className = 'bmui-board-body';
    app.appendChild(body);
    return app;
  }

  function syncBoardControls(app) {
    app.dataset.view = getValue(PREF_BOARD_MODE, 'cards') === 'list' ? 'list' : 'cards';
    app.dataset.density = getValue(PREF_BOARD_DENSITY, 'comfortable') === 'compact' ? 'compact' : 'comfortable';
    const view = app.querySelector('.bmui-view-button');
    const density = app.querySelector('.bmui-density-button');
    view.textContent = app.dataset.view === 'cards' ? '列表' : '卡片';
    density.textContent = app.dataset.density === 'compact' ? '舒适' : '紧凑';
    view.hidden = density.hidden = uiState.boardOriginal;
    const original = app.querySelector('.bmui-original-button');
    original.setAttribute('aria-pressed', String(uiState.boardOriginal));
    original.textContent = uiState.boardOriginal ? '现代列表' : '原始列表';
    app.querySelector('.bmui-theme-button').textContent = document.documentElement.dataset.bmuiTheme === 'dark' ? '浅色' : '深色';
  }

  function renderBoard(force = false) {
    if (!isBoardRoute() || isNewFrontend() || shellDisabled()) {
      if (uiState.boardSignature) clearBoard();
      return;
    }

    const group = collectBoardGroups();
    const topics = group.rows.map(parseTopic).filter(Boolean);
    if (topics.length < 2 || !group.containers.length) {
      clearBoard();
      return;
    }

    const pagerData = getPagerData('board');
    const signature = boardSignature(topics, pagerData);
    const existing = document.getElementById(BOARD_APP_ID);
    const first = group.containers[0];
    // 站点会用一张内容相同的新表替换旧表，也要重新隐藏并对齐插入点。
    group.containers.forEach((node) => node.classList.add('bmui-original-topic-table'));
    if (!force && signature === uiState.boardSignature && existing?.nextElementSibling === first) return;

    // 只更新列表，保留搜索框本身，避免刷新打断中文输入和光标选区。
    const app = existing || createBoard();
    syncBoardControls(app);
    const boardTitle = findBoardTitle();
    app.querySelector('h1').textContent = boardTitle;
    // 仅隐藏已完整替代的独立标题和纯分页，保留面包屑、跳转表单及其他操作。
    document.querySelectorAll('.board-title, .b-head h1, .page, .pagination, .native-pager').forEach((node) => {
      if (node.closest(`#${BOARD_APP_ID}`) || node.querySelector('button, input, select, form')) return;
      const title = node.matches('.board-title, .b-head h1') && !node.querySelector('a') && text(node) === boardTitle;
      const links = [...node.querySelectorAll('a[href]')];
      const pager = pagerData && /^分页[：:]/.test(text(node)) && links.length &&
        links.every((a) => routeKey(a.href, 'board') === routeKey(location.href, 'board'));
      node.classList.toggle('bmui-original-board-control', Boolean(title || pager));
    });
    const subtitle = app.querySelector('.bmui-board-heading p');
    const input = app.querySelector('.bmui-board-search input');
    const body = app.querySelector('.bmui-board-body');
    body.replaceChildren();
    const topPager = makePager(pagerData, 'bmui-board-top-pager');
    if (topPager) body.appendChild(topPager);

    // 公告与置顶常年挂在版面顶部，每次进来都要先滚过它们才看到新帖，
    // 因此单独折叠。但只在确实分得出两组时才折叠：如果判定把所有主题都
    // 算成置顶，那一定是识别出了问题，此时宁可全部平铺，也不能把整页藏起来。
    const pinnedTopics = topics.filter(isPinnedTopic);
    const normalTopics = topics.filter((topic) => !isPinnedTopic(topic));
    const foldPinned = pinnedTopics.length > 0 && normalTopics.length > 0;

    let pinnedBox = null;
    if (foldPinned) {
      pinnedBox = document.createElement('details');
      pinnedBox.className = 'bmui-pinned';
      pinnedBox.open = getValue(PREF_BOARD_PINNED, false) === true;

      const summary = document.createElement('summary');
      summary.className = 'bmui-pinned-summary';

      const summaryLabel = document.createElement('span');
      summaryLabel.className = 'bmui-pinned-label';
      summaryLabel.textContent = '置顶与公告';

      const summaryCount = document.createElement('span');
      summaryCount.className = 'bmui-pinned-count';
      summaryCount.textContent = `${pinnedTopics.length} 条`;

      summary.append(summaryLabel, summaryCount);
      pinnedBox.appendChild(summary);

      const pinnedGrid = document.createElement('section');
      pinnedGrid.className = 'bmui-topic-grid bmui-pinned-grid';
      pinnedTopics.forEach((topic) => pinnedGrid.appendChild(makeTopicCard(topic)));
      pinnedBox.appendChild(pinnedGrid);

      pinnedBox.addEventListener('toggle', () => {
        // 搜索期间的展开是临时的（见下方 input 处理），不能写进偏好，
        // 否则清空搜索后折叠状态就被搜索行为改掉了。
        if (!pinnedBox.isConnected || input.value.trim()) return;
        setValue(PREF_BOARD_PINNED, pinnedBox.open);
      });

      body.appendChild(pinnedBox);
    }

    const grid = document.createElement('section');
    grid.className = 'bmui-topic-grid';
    grid.setAttribute('aria-label', '主题卡片');
    (foldPinned ? normalTopics : topics).forEach((topic) => grid.appendChild(makeTopicCard(topic)));

    const empty = document.createElement('div');
    empty.className = 'bmui-board-empty';
    empty.textContent = '没有找到匹配的主题';
    empty.hidden = true;
    grid.appendChild(empty);
    body.appendChild(grid);

    const bottomPager = makePager(pagerData, 'bmui-board-bottom-pager');
    if (bottomPager) body.appendChild(bottomPager);

    const cards = body.querySelectorAll('.bmui-topic-card');
    const pinnedCount = pinnedBox?.querySelector('.bmui-pinned-count');
    input.oninput = () => {
      const query = input.value.trim().toLowerCase();
      const terms = query ? query.split(/\s+/) : [];
      let visible = 0;
      let pinnedHits = 0;

      cards.forEach((card) => {
        const hidden = !matchesTopic(card.dataset.search, terms);
        card.dataset.hidden = String(hidden);
        if (hidden) return;
        visible += 1;
        if (card.closest('.bmui-pinned')) pinnedHits += 1;
      });

      if (pinnedBox) {
        pinnedBox.hidden = pinnedHits === 0;
        pinnedCount.textContent = `${pinnedHits} 条`;
        pinnedBox.open = query ? pinnedHits > 0 : getValue(PREF_BOARD_PINNED, false) === true;
      }

      empty.hidden = visible !== 0;
      subtitle.textContent = query ? `${visible} / ${topics.length} 个主题` : `${topics.length} 个主题`;
    };
    input.oninput();

    if (app.nextElementSibling !== first) first.before(app);
    uiState.boardSignature = signature;
  }

  function routeKey(urlLike, kind) {
    try {
      const url = new URL(urlLike, location.href);
      if (url.origin !== location.origin) return '';
      const pattern = kind === 'article'
        ? /^(?:#!?)?\/?article\/([^/?#]+)\/(\d+)\/?$/i
        : /^(?:#!?)?\/?board\/([^/?#]+)\/?$/i;
      const match = routeText(url).match(pattern);
      return match ? match.slice(1).join('/') : '';
    } catch {
      return '';
    }
  }

  function pageFromUrl(href) {
    try {
      const url = new URL(href, location.href);
      const params = hasHashRoute(url) ? new URLSearchParams(url.hash.split('?')[1]) : url.searchParams;
      const page = params.get('p');
      if (page === null) return 1;
      return /^[1-9]\d*$/.test(page) && Number.isSafeInteger(Number(page)) ? Number(page) : 0;
    } catch {
      return 0;
    }
  }

  function makePageUrl(page) {
    const url = new URL(location.href);
    if (hasHashRoute(url)) {
      const [path, query = ''] = url.hash.split('?');
      const params = new URLSearchParams(query);
      if (page <= 1) params.delete('p'); else params.set('p', String(page));
      const nextQuery = params.toString();
      url.hash = `${path}${nextQuery ? `?${nextQuery}` : ''}`;
    } else {
      url.hash = '';
      if (page <= 1) url.searchParams.delete('p'); else url.searchParams.set('p', String(page));
    }
    return url.href;
  }

  function resolvePagerLast(pageNumbers, current) {
    const known = pageNumbers.filter((value) => Number.isInteger(value) && value >= 1);
    return known.length ? Math.max(...known) : Math.max(1, current);
  }

  function getPagerData(kind) {
    const current = pageFromUrl(location.href) || 1;
    const currentKey = routeKey(location.href, kind);
    if (!currentKey) return null;

    const pages = new Map([[current, location.href]]);
    let explicitPrev = '';
    let explicitNext = '';

    // 正文里的楼层链接、引用和操作栏都不是分页。只读取论坛原生导航。
    document.querySelectorAll('a[href]').forEach((anchor) => {
      if (anchor.closest(`#${ARTICLE_APP_ID}, #${BOARD_APP_ID}, .bmui-floating-pager, .a-content-wrap, .a-func, #nice_view`)) return;
      const href = anchor.href;
      if (!href || !href.toLowerCase().includes(kind + '/') || routeKey(href, kind) !== currentKey) return;
      const label = text(anchor);
      const page = pageFromUrl(href);
      if (!page || page === current) return;
      if (page === 1 && !/^(?:1|首页|第一页|上(?:一)?页|<+|‹|←)$/.test(label) && !/[?&]p=1(?:&|#|$)/.test(href)) return;
      pages.set(page, href);
      if (page === current - 1 && /上一页|上页|^<+$|^‹$|^←$/i.test(label)) explicitPrev = href;
      if (page === current + 1 && /下一页|下页|^>+$|^›$|^→$/i.test(label)) explicitNext = href;
    });

    // 原生分页条的相邻页码链接 textContent 会直接拼接（<a>1</a><a>2</a>
    // 变成 "12"），因此绝不能从整页文本里扫数字，只信任真实锚点页号。
    const last = resolvePagerLast([...pages.keys()], current);

    if (last <= 1 && !explicitPrev && !explicitNext && pages.size <= 1) return null;

    return {
      current,
      last,
      pages,
      prev: explicitPrev || (current > 1 ? pages.get(current - 1) || makePageUrl(current - 1) : ''),
      next: explicitNext || (current < last ? pages.get(current + 1) || makePageUrl(current + 1) : ''),
      kind,
    };
  }

  function pagerPages(current, last) {
    if (last <= 7) return Array.from({ length: last }, (_, i) => i + 1);
    const set = new Set([1, last, current - 2, current - 1, current, current + 1, current + 2]);
    const values = [...set].filter((n) => n >= 1 && n <= last).sort((a, b) => a - b);
    const result = [];
    values.forEach((value, index) => {
      if (index && value - values[index - 1] > 1) result.push('…');
      result.push(value);
    });
    return result;
  }

  function makePageLink(label, href, className, disabled = false) {
    const safeHref = href && isSafeUrl(href) ? href : '';
    const node = document.createElement(safeHref ? 'a' : 'span');
    node.className = className;
    node.textContent = label;
    if (safeHref) node.href = safeHref;
    if (disabled) node.setAttribute('aria-disabled', 'true');
    if (label === '←' || label === '→') node.setAttribute('aria-label', label === '←' ? '上一页' : '下一页');
    return node;
  }

  function makePager(data, extraClass = '') {
    if (!data) return null;
    const nav = document.createElement('nav');
    nav.className = `bmui-pager ${extraClass}`.trim();
    nav.setAttribute('aria-label', '分页导航');

    nav.appendChild(makePageLink('← 上一页', data.prev, 'bmui-page-button', !data.prev));
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'bmui-page-button bmui-page-switch';
    toggle.textContent = `${data.current} / ${data.last}`;
    toggle.setAttribute('aria-label', `选择页码，第 ${data.current} 页，共 ${data.last} 页`);
    toggle.setAttribute('aria-expanded', 'false');
    toggle.addEventListener('click', () => {
      toggle.setAttribute('aria-expanded', String(toggle.getAttribute('aria-expanded') !== 'true'));
    });
    const options = document.createElement('span');
    options.className = 'bmui-page-options';
    nav.append(toggle, options);
    pagerPages(data.current, data.last).forEach((page) => {
      if (page === '…') {
        const dots = document.createElement('span');
        dots.className = 'bmui-page-ellipsis';
        dots.textContent = '…';
        options.appendChild(dots);
        return;
      }
      const link = makePageLink(String(page), page === data.current ? '' : (data.pages.get(page) || makePageUrl(page)), 'bmui-page-number');
      if (page === data.current) link.setAttribute('aria-current', 'page');
      options.appendChild(link);
    });
    nav.appendChild(makePageLink('下一页 →', data.next, 'bmui-page-button', !data.next));
    return nav;
  }

  function pagerSignature(data) {
    return data ? JSON.stringify([data.kind, data.current, data.last, data.prev, data.next, [...data.pages]]) : '';
  }

  function clearFloatingPager() {
    uiState.pagerObserver?.disconnect();
    uiState.pagerObserver = null;
    uiState.activePager = null;
    document.querySelector('.bmui-floating-pager')?.remove();
  }

  function makeFloatingPager(data, controls) {
    clearFloatingPager();
    const signature = pagerSignature(data);
    const dock = document.createElement('nav');
    dock.className = 'bmui-floating-pager';
    dock.dataset.signature = signature;
    dock.setAttribute('aria-label', '快捷翻页');
    dock.appendChild(makePageLink('←', data.prev, 'bmui-page-button', !data.prev));
    const info = document.createElement('span');
    info.className = 'bmui-page-info';
    info.textContent = `${data.current} / ${data.last}`;
    dock.appendChild(info);
    dock.appendChild(makePageLink('→', data.next, 'bmui-page-button', !data.next));
    // 页首或页尾已经有翻页入口时让出阅读空间，避免遮住回复和编辑器。
    if (typeof IntersectionObserver === 'function') {
      const visible = new Set();
      dock.hidden = true;
      uiState.pagerObserver = new IntersectionObserver((entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) visible.add(entry.target);
          else visible.delete(entry.target);
        }
        dock.hidden = visible.size > 0;
      });
      controls.forEach((control) => uiState.pagerObserver.observe(control));
    }
    document.body.appendChild(dock);
    uiState.activePager = data;
  }

  function enhanceArticlePager() {
    const app = document.getElementById(ARTICLE_APP_ID);
    const data = app && isArticleRouteV6() && !isNewFrontend() ? getPagerData('article') : null;
    if (!data) {
      app?.querySelectorAll('.bmui-article-top-pager, .bmui-article-bottom-pager').forEach((node) => node.remove());
      if (uiState.activePager) clearFloatingPager();
      return;
    }

    const signature = pagerSignature(data);
    const existingTop = app.querySelector('.bmui-article-top-pager');
    const existingBottom = app.querySelector('.bmui-article-bottom-pager');

    if (existingTop?.dataset.signature === signature && existingBottom?.dataset.signature === signature) {
      if (!document.querySelector('.bmui-floating-pager')) makeFloatingPager(data, [existingTop, existingBottom]);
      return;
    }

    existingTop?.remove();
    existingBottom?.remove();
    const toolbar = app.querySelector('.bcv-toolbar');
    const comments = app.querySelector(':scope > .bcv-comments');
    const bottom = app.querySelector('.bcv-bottom');
    const topPager = makePager(data, 'bmui-article-top-pager');
    const bottomPager = makePager(data, 'bmui-article-bottom-pager');
    if (topPager) {
      topPager.dataset.signature = signature;
      toolbar?.insertAdjacentElement('afterend', topPager);
    }
    if (bottomPager) {
      bottomPager.dataset.signature = signature;
      if (bottom) bottom.insertAdjacentElement('beforebegin', bottomPager);
      else comments?.insertAdjacentElement('afterend', bottomPager);
    }
    makeFloatingPager(data, [topPager, bottomPager]);
  }

  function ensureBackToTop() {
    if (!document.body || document.getElementById('bmui-back-to-top') || isNewFrontend()) return;

    // 按钮挂在 document.body 上，站点的 SPA 换页会把它一并清掉。此前每次
    // 重建都会再往 window 上挂一个 scroll 监听且从不解绑，旧闭包还会把已
    // 脱离文档的按钮一直留在内存里，长会话中无上界累积。
    uiState.backToTopAbort?.abort();
    const controller = new AbortController();
    uiState.backToTopAbort = controller;

    const button = document.createElement('button');
    button.id = 'bmui-back-to-top';
    button.type = 'button';
    button.textContent = '↑';
    button.title = '返回顶部';
    button.setAttribute('aria-label', '返回顶部');
    button.addEventListener('click', () => scrollTo({
      top: 0, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
    }), { signal: controller.signal });
    document.body.appendChild(button);
    const update = () => {
      const visible = scrollY > 640;
      if (button.dataset.visible === String(visible)) return;
      button.dataset.visible = String(visible);
      button.tabIndex = visible ? 0 : -1;
    };
    addEventListener('scroll', update, { passive: true, signal: controller.signal });
    update();
  }

  function runAll(force = false) {
    syncShell();
    if (isNewFrontend() || shellDisabled()) return;
    renderBoard(force);
    enhanceArticlePager();
    ensureBackToTop();
  }

  function scheduleRun(force = false) {
    clearTimeout(uiState.mutationTimer);
    uiState.mutationTimer = setTimeout(() => runAll(force), 140);
  }

  function handleRoute() {
    if (uiState.url === location.href) return;
    uiState.url = location.href;
    clearFloatingPager();
    uiState.boardOriginal = false;
    clearBoard();
    scheduleRun(true);
  }

  document.addEventListener('keydown', (event) => {
    const target = event.target;
    if (event.defaultPrevented || isNewFrontend() || shellDisabled()) return;
    // isComposing：中文用户在拼音候选窗里敲的每一个键都会派发 keydown，
    // 拦截它们会直接打断输入法。<select> 的首字母跳转同理不能抢。
    if (event.isComposing || event.keyCode === 229) return;

    const typing = target instanceof HTMLInputElement
      || target instanceof HTMLTextAreaElement
      || target instanceof HTMLSelectElement
      || target?.isContentEditable;

    const plainKey = !event.ctrlKey && !event.metaKey && !event.altKey;

    if (!typing && plainKey && event.key === '/' && isBoardRoute() && !uiState.boardOriginal) {
      const input = document.querySelector(`#${BOARD_APP_ID} .bmui-board-search input`);
      if (input) {
        event.preventDefault();
        input.focus();
      }
      return;
    }

    // 其他编辑框或输入法使用 Esc 时不清空版面搜索。
    if (event.key === 'Escape' && plainKey) {
      const input = document.querySelector(`#${BOARD_APP_ID} .bmui-board-search input`);
      if (input && (document.activeElement === input || (!typing && input.value && !uiState.boardOriginal))) {
        event.preventDefault();
        input.value = '';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.blur();
      }
      return;
    }

    if (!typing && event.shiftKey && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
      // 保留实际选区，普通点击留下的折叠选区不拦截翻页。
      if (event.ctrlKey || event.metaKey || event.altKey) return;

      const selection = window.getSelection?.();
      if (selection && !selection.isCollapsed) return;
      if (!isBoardRoute() && !isArticleRouteV6()) return;

      const data = uiState.activePager || getPagerData(isArticleRouteV6() ? 'article' : 'board');
      const href = event.key === 'ArrowLeft' ? data?.prev : data?.next;
      if (href && isSafeUrl(href)) {
        event.preventDefault();
        location.href = href;
      }
    }
  });

  addEventListener('hashchange', handleRoute);
  addEventListener('popstate', handleRoute);
  document.addEventListener('bcv4:routechange', handleRoute);

  // 切换原版时，立即同步整站界面。
  document.addEventListener('bcv4:statechange', () => {
    syncShell();
    if (!shellDisabled() && !isNewFrontend()) scheduleRun(true);
  });

  document.addEventListener('bcv4:themechange', () => {
    const theme = document.querySelector(`#${BOARD_APP_ID} .bmui-theme-button`);
    if (theme) theme.textContent = document.documentElement.dataset.bmuiTheme === 'dark' ? '浅色' : '深色';
  });

  if (typeof GM_registerMenuCommand === 'function') {
    GM_registerMenuCommand('整站界面：切换浅色 / 深色', toggleTheme);
    GM_registerMenuCommand('版面列表：卡片 / 列表', () => {
      const current = getValue(PREF_BOARD_MODE, 'cards');
      setValue(PREF_BOARD_MODE, current === 'cards' ? 'list' : 'cards');
      renderBoard(true);
    });
    GM_registerMenuCommand('版面列表：舒适 / 紧凑', () => {
      const current = getValue(PREF_BOARD_DENSITY, 'comfortable');
      setValue(PREF_BOARD_DENSITY, current === 'compact' ? 'comfortable' : 'compact');
      renderBoard(true);
    });
  }

  function bootProductUi() {
    runAll(true);
    const ownUi = `#${BOARD_APP_ID}, #${ARTICLE_APP_ID}, #bmui-back-to-top, .bmui-pager, .bmui-floating-pager`;
    const observer = new MutationObserver((mutations) => {
      if (uiState.url !== location.href) handleRoute();
      if (isNewFrontend() || shellDisabled()) return;
      const meaningful = mutations.some(({ target, type, addedNodes, removedNodes }) => {
        const parent = target instanceof Element ? target : target.parentElement;
        if (parent?.closest(ownUi)) return false;
        if (type === 'characterData') return Boolean(parent?.closest('.bmui-original-topic-table, a[href]'));
        if (type === 'attributes') return parent?.matches('a[href], .bmui-original-topic-table :is(tr, li)');
        if ([...removedNodes].some((node) => node.id === BOARD_APP_ID && !document.getElementById(BOARD_APP_ID))) return true;
        return [...addedNodes, ...removedNodes].some((node) => {
          if (node.id === ARTICLE_APP_ID) return true;
          if (node instanceof Element) return !node.matches(ownUi);
          return Boolean(parent?.closest('.bmui-original-topic-table, a[href]'));
        });
      });
      if (meaningful) scheduleRun();
    });
    observer.observe(document.documentElement, {
      childList: true, characterData: true, subtree: true, attributeFilter: ['href', 'class'],
    });
    // 前进/后退缓存恢复时可能没有 DOM 变动。
    window.addEventListener('pageshow', (event) => {
      if (event.persisted) scheduleRun();
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootProductUi, { once: true });
  } else {
    bootProductUi();
  }
})();
