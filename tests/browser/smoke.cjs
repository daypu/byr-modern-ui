'use strict';

// 在独立浏览器上下文中加载完整脚本。拦截全部请求，不使用论坛账户或真实网络。
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright-core');

let browser;
before(async () => { browser = await chromium.launch(); });
after(async () => { await browser?.close(); });

const origin = 'https://bbs.byr.cn';
const thread = '/#!article/Campus/102';
const board = '/#!board/Campus';
const html = (body) => `<!doctype html><html><head><meta charset="utf-8">
  <style>body{margin:0}#main{font-size:14px}</style></head>
  <body><div id="main" class="b-content">${body}</div></body></html>`;
const pager = (route) => `<div class="pagination">分页：<a href="${route}">1</a>
  <a href="${route}?p=2">2</a><a href="${route}?p=3">3</a></div>`;
const topic = (id, title) => `<tr><td><a href="/article/Campus/${id}">${title}</a></td>
  <td><a href="/user/query/Snow">Snow</a></td><td class="reply">5</td></tr>`;
const topics = `<h1 class="board-title">校园生活</h1><a href="/article/Campus/post">发表主题</a>
  <table class="board-list"><tbody>${topic(101, '[公告] 请先阅读发帖须知')}
  ${topic(102, '校园春季随拍')}${topic(103, '图书馆几点闭馆')}</tbody></table>${pager(board)}`;
const post = (floor, author, body) => `<table class="article"><tr>
  <td class="u-name"><a href="/user/query/${author}">${author}</a></td>
  <td class="a-pos">第 ${floor} 楼</td><td><div class="a-content-wrap">发信人: ${author}, 信区: Campus<br>
  标 题: 春季随拍<br>发信站: 北邮人论坛 (Fri Mar 6 15:05:22 2026)<br><br>${body}</div>
  <div class="a-func"><a href="/article/Campus/102/reply">回复</a></div></td></tr></table>`;
const featured = '<div id="nice_view"><div class="a-nice-comment-item"><div class="a-nice-comment-content">好看</div></div></div>';
const longQuote = `<blockquote>${'一段比较长的引用内容<br>'.repeat(45)}</blockquote>`;

async function open(t, route, body, { width = 390, fetch } = {}) {
  const page = await browser.newPage({ viewport: { width, height: 850 }, colorScheme: 'dark' });
  const errors = [];
  page.setDefaultTimeout(4000);
  page.on('pageerror', (error) => errors.push(error.message));
  t.after(async () => {
    await page.close();
    assert.deepEqual(errors, []);
  });
  await page.route('**/*', (request) => {
    if (request.request().resourceType() === 'document') {
      return request.fulfill({ contentType: 'text/html; charset=utf-8', body: html(body) });
    }
    if (request.request().resourceType() === 'fetch' && fetch) return fetch(request);
    return request.abort();
  });
  await page.addInitScript({ path: path.join(__dirname, '../../byr-modern-ui.user.js') });
  await page.goto(origin + route);
  await page.locator('main').waitFor();
  return page;
}

test('手机布局、搜索、置顶和动态列表更新', async (t) => {
  const page = await open(t, board, topics);
  const input = page.locator('.bmui-board-search input');
  const action = page.locator('.bmui-primary-action');
  assert.equal(await action.innerText(), '发表主题');
  assert.equal(await action.evaluate((a) => getComputedStyle(a).color !== getComputedStyle(a).backgroundColor), true);
  for (const width of [320, 390, 768, 1280]) {
    await page.setViewportSize({ width, height: 850 });
    assert.ok(await page.locator('main h1').evaluate((title) => title.clientWidth > 60));
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  }
  await page.keyboard.press('/');
  await page.keyboard.type('snow ');
  await page.keyboard.insertText('公告');
  const pinned = page.locator('.bmui-pinned');
  assert.equal(await pinned.evaluate((n) => n.open), true);
  assert.equal(await page.locator('.bmui-topic-card:visible').count(), 1);
  await page.keyboard.press('Escape');
  assert.equal(await pinned.evaluate((n) => n.open), false);
  await input.fill('春季  SNOW');
  await page.evaluate(() => {
    document.querySelectorAll('td.reply')[1].firstChild.data = '89';
  });
  await page.getByText('89 回复', { exact: true }).waitFor();
  await page.evaluate((row) => document.querySelector('tbody').insertAdjacentHTML('beforeend', row), topic(104, '新主题'));
  await page.getByText('1 / 4 个主题').waitFor();
  assert.equal(await input.inputValue(), '春季  SNOW');
  assert.ok(await input.evaluate((n) => n === document.activeElement));
  await page.locator('.bmui-original-button').click();
  assert.ok(await page.locator('table.board-list').isVisible());
  assert.ok(await input.isHidden());
  await page.locator('.bmui-original-button').click();
  assert.equal(await page.locator('.bmui-topic-card:visible').count(), 1);
});

test('长引用可单独展开，楼主筛选保留计数，分页独立于精彩回复', async (t) => {
  const page = await open(t, thread, post(1, 'A', '主帖' + featured)
    + post(2, 'B', '回复甲' + longQuote) + post(3, 'A', '回复乙' + longQuote) + pager(thread));
  const buttons = page.locator('.bcv-quote-toggle');
  await buttons.first().click();
  assert.deepEqual(await buttons.evaluateAll((nodes) => nodes.map((n) => n.getAttribute('aria-expanded'))), ['true', 'false']);
  await page.locator('.bcv-quotes').click();
  assert.ok(await buttons.first().isHidden());
  await page.locator('.bcv-quotes').click();
  await buttons.first().waitFor();
  assert.equal(await buttons.first().getAttribute('aria-expanded'), 'false');
  await page.locator('.bcv-owner-filter').click();
  assert.ok(await page.locator('.bcv-featured-box').isHidden());
  assert.equal(await page.locator('.bcv-comment:visible').count(), 1);
  assert.match(await page.locator('main > .bcv-section-head').innerText(), /本页 1 条/);
  const bottom = page.locator('main > .bmui-article-bottom-pager');
  await bottom.locator('.bmui-page-switch').click();
  assert.ok(await bottom.getByRole('link', { name: '3', exact: true }).isVisible());
  await page.locator('.pagination').evaluate((n) => n.remove());
  await bottom.waitFor({ state: 'detached' });
  assert.equal(await page.locator('.bmui-floating-pager').count(), 0);
  await page.getByText('临时原版', { exact: true }).click();
  assert.equal(await page.locator('.bmui-shell, .bcv4-active, main, #bmui-back-to-top').count(), 0);
  await page.keyboard.press('Alt+Shift+c');
  await page.locator('.bcv-thread').waitFor();
});

test('慢请求不阻塞回复，同帖翻页复用首页，切换版面清除旧分页', async (t) => {
  const calls = [];
  let finish;
  const pending = new Promise((resolve) => { finish = resolve; });
  const page = await open(t, thread + '?p=2', post(11, 'B', '本页第一条') + pager(thread), {
    width: 1200,
    fetch: async (route) => {
      calls.push(route.request().url());
      await pending;
      return route.fulfill({ contentType: 'text/html', body: html(post(1, 'A', '楼主正文')) });
    },
  });
  assert.match(await page.locator('.bcv-comment').innerText(), /本页第一条/);
  assert.ok(await page.locator('.bcv-owner-filter').isDisabled());
  finish();
  await page.locator('.bcv-thread').getByText('楼主正文').waitFor();
  await page.locator('.bcv-owner-filter').click();
  assert.equal(await page.locator('.bcv-empty').innerText(), '本页没有楼主回复。');
  await page.evaluate(({ url, body }) => {
    history.pushState({}, '', url);
    document.querySelector('#main').innerHTML = body;
  }, { url: thread + '?p=3', body: post(21, 'A', '楼主回帖') + pager(thread) });
  await page.locator('.bcv-comment .bcv-owner-badge').waitFor();
  await page.locator('.bmui-floating-pager .bmui-page-info', { hasText: '3 / 3' }).waitFor({ state: 'attached' });
  assert.deepEqual(calls, [origin + '/article/Campus/102']);
  await page.evaluate(({ url, body }) => {
    history.replaceState({}, '', url);
    document.querySelector('#main').innerHTML = body;
  }, { url: board, body: topics });
  await page.locator('#bmui-board-app').waitFor();
  assert.equal(await page.locator('.bcv-thread, .bmui-floating-pager').count(), 0);
});

test('首页加载失败保留本页，匿名开关只同步对应表单控件', async (t) => {
  const form = `<form action="/reply"><textarea name="content"></textarea>
    <input type="checkbox" name="notify">订阅 <input type="checkbox" name="anonymous">匿名回复</form>`;
  const page = await open(t, thread + '?p=2', post(11, 'A', '仍然可读') + form);
  await page.getByText('楼主正文暂不可用', { exact: false }).waitFor();
  assert.ok(await page.locator('.bcv-owner-filter').isDisabled());
  const anonymous = page.locator('input[name="anonymous"]');
  const mirror = page.locator('.bcv-anonymous-toggle input');
  await mirror.check();
  assert.ok(await anonymous.isChecked());
  assert.ok(!await page.locator('input[name="notify"]').isChecked());
  await anonymous.uncheck();
  assert.ok(!await mirror.isChecked());
});

test('图文边缘及纯图片回复保持可见，最窄屏幕工具栏不裁切', async (t) => {
  const picture = '<img alt="校园照片" src="data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=">';
  const page = await open(t, thread,
    post(1, 'A', picture + '正文' + picture) + post(2, 'B', picture + '<br>※ 来源: 北邮人论坛'), { width: 320 });
  assert.equal(await page.locator('main .bcv-content img').count(), 3);
  assert.equal(await page.locator('.bcv-comment .bcv-content').innerText(), '');
  assert.ok(await page.locator('.bcv-toolbar').evaluate((node) => node.scrollWidth <= node.clientWidth));
});

test('切帖取消尚未返回的首页请求，不把旧主题插入新页面', async (t) => {
  const oldUrl = origin + '/article/Campus/102';
  let started;
  const pending = new Promise((resolve) => { started = resolve; });
  const page = await open(t, thread + '?p=2', post(11, 'B', '旧帖回复'), {
    fetch: (route) => { started(route); },
  });
  const route = await pending;
  const aborted = page.waitForEvent('requestfailed', (request) => request.url() === oldUrl);
  await page.evaluate((body) => {
    history.pushState({}, '', '/#!article/Campus/103');
    document.querySelector('#main').innerHTML = body;
  }, post(1, 'C', '另一篇主题'));
  await aborted;
  await route.abort();
  await page.locator('.bcv-thread').getByText('另一篇主题').waitFor();
  assert.equal(await page.locator('main').count(), 1);
});

test('顶部可见时隐藏悬浮条，滚动到长帖中段时显示', async (t) => {
  const page = await open(t, thread, post(1, 'A', '很长的正文<br>'.repeat(150)) + pager(thread));
  const dock = page.locator('.bmui-floating-pager');
  await dock.waitFor({ state: 'attached' });
  await dock.waitFor({ state: 'hidden' });
  await page.evaluate(() => scrollTo(0, 1000));
  await dock.waitFor();
  await page.evaluate(() => scrollTo(0, document.body.scrollHeight));
  await dock.waitFor({ state: 'hidden' });
});

test('不把正文、站外链接、回复操作当成翻页链接，快捷键尊重输入框和选区', async (t) => {
  const links = '<a href="https://example.org/article/Campus/102?p=99">99</a>'
    + '<a href="/article/Campus/102/reply?p=88">回复</a>';
  const page = await open(t, thread, post(1, 'A', '<a href="/article/Campus/102?p=77">相关楼层</a>')
    + links + pager(thread) + '<textarea name="content"></textarea>');
  const info = page.locator('.bmui-page-info');
  await info.waitFor({ state: 'attached' });
  assert.equal(await info.textContent(), '1 / 3');
  await page.locator('textarea').focus();
  await page.keyboard.press('Shift+ArrowRight');
  assert.equal(page.url(), origin + thread);
  await page.evaluate(() => {
    document.activeElement.blur();
    getSelection().selectAllChildren(document.querySelector('.bcv-thread-title'));
  });
  await page.keyboard.press('Shift+ArrowRight');
  assert.equal(page.url(), origin + thread);
  await page.evaluate(() => getSelection().removeAllRanges());
  await page.keyboard.press('Shift+ArrowRight');
  await page.waitForURL(origin + thread + '?p=2');
});

test('跟随系统主题、手动切换、列表密度和中文输入法', async (t) => {
  const page = await open(t, board, topics);
  const theme = page.locator('.bmui-theme-button');
  await page.emulateMedia({ colorScheme: 'light' });
  await page.getByRole('button', { name: '深色' }).waitFor();
  await theme.click();
  assert.equal(await theme.innerText(), '浅色');
  assert.equal(await page.locator('html').getAttribute('data-bmui-theme'), 'dark');
  await page.locator('.bmui-view-button').click();
  await page.locator('.bmui-density-button').click();
  const input = page.locator('.bmui-board-search input');
  await input.fill('输入中');
  await input.dispatchEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true });
  assert.equal(await input.inputValue(), '输入中');
  await page.reload();
  await theme.waitFor();
  assert.equal(await theme.innerText(), '浅色');
  assert.equal(await page.locator('main').getAttribute('data-view'), 'list');
  assert.equal(await page.locator('main').getAttribute('data-density'), 'compact');
});
