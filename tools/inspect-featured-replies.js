/*
 * 精彩回复区块结构诊断脚本
 * ==========================================
 *
 * 为什么需要它：本项目没有 jsdom，DOM 逻辑在本地跑不了，精彩回复里的引用
 * 高亮到底为什么不生效只能靠猜。与其继续猜，不如把真实结构取回来。
 *
 * 用法
 * ----
 * 1. 打开任意一个「有精彩回复」的帖子页（bbs.byr.cn/article/...）
 * 2. F12 → Console
 * 3. 把本文件全部内容粘贴进去回车
 *    （Chrome 首次粘贴会拦截，按提示先输入 allow pasting 再粘贴）
 * 4. 结果会自动复制到剪贴板；直接粘给我即可。复制失败就手动复制打印出来
 *    的那段 JSON。
 *
 * 说明
 * ----
 * - 只读：不修改页面任何内容，不发送任何请求。
 * - 输出里会包含帖子作者 ID 和引用正文（公开论坛内容）。介意的话可以先
 *   人工删掉再发我，但请保留 HTML 标签结构，那才是我要看的东西。
 * - 下面的 QUOTE_ATTRIBUTION_PATTERN / textMapOf / findQuoteRegion 是
 *   byr-modern-ui.user.js 里同名逻辑的镜像，用来验证它们在真实 DOM 上的
 *   行为。改动主脚本时这里要同步，否则诊断结论会失真。
 */

(() => {
  'use strict';

  const APP_ID = 'byr-comment-view-v4';
  const MAX_HTML = 2600;
  const MAX_ITEMS = 2;

  // —— 主脚本逻辑的镜像 ——
  const QUOTE_ATTRIBUTION_PATTERN =
    /【\s*在\s*[^【】\n]{1,120}?的大作中提到\s*[:：]?\s*】/;

  const BLOCK_TAGS = new Set([
    'ADDRESS', 'ARTICLE', 'ASIDE', 'BLOCKQUOTE', 'DIV', 'DL', 'FIELDSET',
    'FIGCAPTION', 'FIGURE', 'FOOTER', 'FORM', 'H1', 'H2', 'H3', 'H4',
    'H5', 'H6', 'HEADER', 'HR', 'LI', 'MAIN', 'NAV', 'OL', 'P', 'PRE',
    'SECTION', 'TABLE', 'TR', 'UL',
  ]);

  function textMapOf(root) {
    let value = '';
    const addNewline = () => { if (!value.endsWith('\n')) value += '\n'; };

    const walk = (node) => {
      if (node.nodeType === Node.TEXT_NODE) {
        value += node.nodeValue || '';
        return;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return;
      if (node.tagName === 'BR') { addNewline(); return; }

      const isBlock = BLOCK_TAGS.has(node.tagName);
      if (isBlock && value && !value.endsWith('\n')) addNewline();
      [...node.childNodes].forEach(walk);
      if (isBlock && !value.endsWith('\n')) addNewline();
    };

    [...root.childNodes].forEach(walk);
    return value;
  }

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
      if (!/^\s*[:：]/.test(text.slice(lineStart, lineEnd))) break;
      end = lineEnd;
    }

    return { start, end };
  }

  // —— 采集 ——
  const clip = (value, limit = MAX_HTML) => {
    const raw = String(value ?? '');
    return raw.length > limit
      ? `${raw.slice(0, limit)}\n…[已截断，原长 ${raw.length}]`
      : raw;
  };

  /** 只记录标签骨架，便于一眼看出是 "文本+br" 还是有真正的包裹元素。 */
  function shape(node, depth = 0) {
    // 必须返回数组：调用方会对结果 .join(' ')，深度超限时若返回字符串，
    // 嵌套一深就直接抛 TypeError，整个诊断跑不完。
    if (depth > 3) return ['…'];
    return [...node.childNodes].map((child) => {
      if (child.nodeType === Node.TEXT_NODE) {
        const value = (child.nodeValue || '').trim();
        return value ? `#text(${value.length})` : '#ws';
      }
      if (child.nodeType !== Node.ELEMENT_NODE) return `#${child.nodeType}`;
      const tag = child.tagName.toLowerCase();
      const cls = child.className ? `.${String(child.className).trim().split(/\s+/).join('.')}` : '';
      const kids = child.childNodes.length ? `[${shape(child, depth + 1).join(' ')}]` : '';
      return `${tag}${cls}${kids}`;
    });
  }

  const box = document.getElementById('nice_view');
  const app = document.getElementById(APP_ID);

  const report = {
    生成时间: new Date().toISOString(),
    地址: location.href,
    脚本版本: document.querySelector('html').dataset.bcv4Theme !== undefined
      ? '已激活'
      : '未检测到脚本根属性（可能被停用或未匹配）',
    现代视图已挂载: Boolean(app),
    nice_view存在: Boolean(box),
  };

  if (!box) {
    report.结论 = '本页没有 #nice_view，请换一个「确实显示了精彩回复」的帖子重跑。';
  } else {
    const items = [...box.querySelectorAll('.a-nice-comment-item')];
    report.精彩回复条数 = items.length;
    report.nice_view骨架 = shape(box).slice(0, 40);

    report.样本 = items.slice(0, MAX_ITEMS).map((item, index) => {
      const content = item.querySelector('.a-nice-comment-content');
      const sample = { 序号: index };

      if (!content) {
        sample.错误 = '该条目里找不到 .a-nice-comment-content —— 类名可能已变。';
        sample.条目HTML = clip(item.outerHTML);
        return sample;
      }

      const text = textMapOf(content);
      const region = findQuoteRegion(text);

      Object.assign(sample, {
        正文HTML: clip(content.outerHTML),
        正文骨架: shape(content),
        含BR标签: content.querySelectorAll('br').length,
        含font标签: content.querySelectorAll('font').length,
        含pre标签: content.querySelectorAll('pre').length,
        含blockquote: content.querySelectorAll('blockquote').length,
        重建文本: clip(text, 900),
        重建文本换行数: (text.match(/\n/g) || []).length,
        抬头正则命中: QUOTE_ATTRIBUTION_PATTERN.test(text),
        引用区间: region,
        引用区间覆盖内容: region ? clip(text.slice(region.start, region.end), 500) : null,
        区间之后剩余: region ? clip(text.slice(region.end), 300) : null,
      });

      return sample;
    });

    // 主脚本渲染后的实际结果，用来判断是「没识别」还是「识别了但没上样式」。
    if (app) {
      const cards = [...app.querySelectorAll('.bcv-featured-comment')];
      report.渲染结果 = {
        精彩回复卡片数: cards.length,
        带引用高亮的卡片数: cards.filter((c) => c.querySelector('.bcv-detected-quote')).length,
        带抬头淡化的卡片数: cards.filter((c) => c.querySelector('.bcv-quote-attribution')).length,
        首张卡片正文HTML: cards[0]
          ? clip(cards[0].querySelector('.bcv-content')?.outerHTML, 1800)
          : null,
      };

      const normal = [...app.querySelectorAll('.bcv-comment:not(.bcv-featured-comment)')];
      report.对照_普通评论 = {
        评论数: normal.length,
        带引用高亮的: normal.filter((c) => c.querySelector('.bcv-detected-quote')).length,
        带抬头淡化的: normal.filter((c) => c.querySelector('.bcv-quote-attribution')).length,
      };
    }
  }

  const output = JSON.stringify(report, null, 2);
  console.log(output);

  try {
    if (typeof copy === 'function') {
      copy(output);
      console.log('%c已复制到剪贴板，直接粘贴给我即可。', 'color:#2a8; font-weight:bold');
    }
  } catch {
    console.log('%c自动复制失败，请手动复制上面的 JSON。', 'color:#c60; font-weight:bold');
  }

  return report;
})();
