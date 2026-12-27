# 北邮人论坛 · Modern UI

**[通过 Greasy Fork 安装或更新][install]** · [Greasy Fork 脚本主页](https://greasyfork.org/zh-CN/scripts/587838) · [GitHub 直装](https://raw.githubusercontent.com/daypu/byr-modern-ui/main/byr-modern-ui.user.js)

[install]: https://update.greasyfork.org/scripts/587838/%E5%8C%97%E9%82%AE%E4%BA%BA%E8%AE%BA%E5%9D%9B%20%C2%B7%20Modern%20UI%EF%BC%88%E6%95%B4%E7%AB%99%E7%8E%B0%E4%BB%A3%E5%8C%96%E7%89%88%EF%BC%89.user.js

为[北邮人论坛](https://bbs.byr.cn)经典版提供版面搜索、帖子阅读和翻页工具。脚本使用论坛原有的回复表单，支持浅色、深色和跟随系统。

## 安装与更新

1. 安装 [Tampermonkey](https://www.tampermonkey.net/) 或 [Violentmonkey](https://violentmonkey.github.io/)。
2. 点击 [Greasy Fork 安装链接][install]，在脚本管理器中确认安装。只需启用一个版本。
3. 打开或刷新 [bbs.byr.cn](https://bbs.byr.cn)。新版前端 `/n/` 不启用经典版阅读界面。

通过 Greasy Fork 安装后，可在脚本管理器中开启自动更新。想立即更新时，点击[同一链接][install]并确认更新。

## 使用

| 场景 | 操作 |
| --- | --- |
| 搜索当前版面页 | 按 `/` 聚焦，按 `Esc` 清空。用空格组合标题、作者、最后回复人或标签，例如 `公告 新生`。命中的置顶帖会临时展开。 |
| 切换列表 | 选择卡片或列表、舒适或紧凑。切换到原始列表后，可点「现代列表」返回。 |
| 阅读帖子 | 在桌面端切换窄版、标准、宽版或满宽。手机自动适配屏幕。可折叠精彩回复，也可以单独展开一条长引用。 |
| 只看楼主 | 标题下方显示本页的楼主回复数，同帖连续翻页保留筛选。首页加载失败时仍可读本页回复。 |
| 翻页 | 按 `Shift + ←` 或 `Shift + →`。手机上点当前页码展开页码列表。滚动到帖子中段时显示悬浮翻页器。 |
| 回复 | 点「写评论」定位到论坛原生编辑器。原表单提供匿名选项时，底部开关会与它同步。 |
| 切回原版 | 帖子页点「临时原版」或按 `Alt + Shift + C`，再按一次可恢复。长期停用可用脚本管理器菜单。 |

搜索只筛选当前页。列表刷新会保留搜索词和光标位置。翻到帖子后续页时先显示本页回复，再加载楼主正文。同一帖连续翻页复用首页请求，离开帖子后释放。

## 开发与测试

试用本地修改时，在脚本管理器中新建脚本，用本地 [byr-modern-ui.user.js](byr-modern-ui.user.js) 的完整内容替换模板并保存。测试期间请停用其他版本。

脚本为单个文件，无需构建。使用 Node.js 22 运行无依赖测试。

```bash
node --check byr-modern-ui.user.js
node --test tests/*.test.js
```

可选的 [Chromium 测试](tests/browser/smoke.cjs) 会加载完整脚本，用模拟页面检查窄屏布局、中文输入、翻页、异步请求和匿名开关。所有请求均在本地拦截，无需论坛账号。在 macOS 或 Linux 上可将测试工具安装到临时目录。

```bash
deps="$(mktemp -d)"
npm install --prefix "$deps" playwright-core@1.66.1
"$deps/node_modules/.bin/playwright-core" install chromium --only-shell
NODE_PATH="$deps/node_modules" node --test tests/browser/smoke.cjs
```

## 反馈与许可

欢迎在 [Issues](https://github.com/daypu/byr-modern-ui/issues) 反馈问题或建议。项目采用 [MIT 许可](LICENSE)。
