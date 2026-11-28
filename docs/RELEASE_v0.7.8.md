# Vein Launcher 0.7.8

发布日期：2026-11-28

## 本版本说明

0.7.8 是一个整合版本，合并了远端队友的插件系统改动与本地后续修复。

## 插件系统

- 内置官方示例插件：`skin-library`、`command-book`、`mlc-panel`
- 支持 `official/` 嵌套目录示例安装
- 新增插件能力：`skin.apply`、`accounts.list`、`system.clipboard`
- 悬浮球轮盘（简洁模式）与插件 UI 回放

## AI 助手

- 全局热键 `Ctrl+Alt+V` / `Ctrl+Shift+V` 唤起 AI 对话
- AI 工具：发物品、改快捷指令、一键启动游戏
- 完全模式自动执行，工具调用只显示图标与名称
- 会话本地保存、历史对话切换
- Vein Launcher 专用操作代理提示词

## 启动器

- 修复 `Ctrl+Alt+Q` 因热键重复注册 1409 失效的问题
- 修复 AI 工具 JSON 多种写法解析
- AI 聊天任务生命周期与错误兜底
- DPI 感知，修复 150% 缩放闪动
- 页面统一排版、提示条、性能优化护栏

## 网站

- vl.zhanjhn.cn / account.zhanjhn.cn 全站视觉重做（unslop）
- 暖石中性色 + 铜色强调，去掉渐变与发光
- 首屏产品窗口展示，图片比例锁定

## 版本

- 内部版本号：`0.7.8`
- 上游 GitHub 队友提交 `5378231` 的内容已包含在本版本中（本地 `1727fd8` 及后续提交）
