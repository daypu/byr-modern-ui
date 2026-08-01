# 北邮人论坛 · Modern UI

将 [北邮人论坛](https://bbs.byr.cn)（bbs.byr.cn）的经典界面升级为现代产品风格的用户脚本（Userscript）。

## 功能

- **帖子详情页**：重构为现代评论区视图，楼主正文置顶，楼层评论以卡片呈现
- **版面列表**：卡片化展示，支持搜索（按 `/` 聚焦）、卡片 / 列表视图切换、舒适 / 紧凑密度
- **分页增强**：顶部、底部及悬浮翻页器，`Shift + ← / →` 快捷翻页
- **工具栏**：版面首页、只看楼主、折叠引用、深色模式、临时原版
- **匿名回复**：开关与论坛原生回复表单实时同步
- **跨页稳定**：翻页时楼主正文保持可见，评论数显示全帖总量

## 安装

1. 安装用户脚本管理器：[Tampermonkey](https://www.tampermonkey.net/) 或 [Violentmonkey](https://violentmonkey.github.io/)
2. 从 [Greasy Fork](https://greasyfork.org/) 安装，或直接安装 [`byr-modern-ui.user.js`](https://raw.githubusercontent.com/daypu/byr-modern-ui/main/byr-modern-ui.user.js)
3. 打开 https://bbs.byr.cn 即自动生效；点击工具栏「临时原版」可随时切回原始界面

## 开发

脚本为单文件 [`byr-modern-ui.user.js`](byr-modern-ui.user.js)，测试基于 Node 内置测试运行器，直接从源码提取函数验证，无需依赖：

```bash
node --test "tests/*.test.js"
```

## 反馈

问题与建议请提交到 [Issues](https://github.com/daypu/byr-modern-ui/issues)。

## 许可

[MIT](LICENSE)
