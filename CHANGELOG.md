# Changelog

本项目遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

## [8.0.0] - 2026-12-09

本次为诊断修复版，重点解决三类长期问题：打开章节黑屏、面板输入框无法复制粘贴、模型接口地址配置失败。同时补齐全站未完成任务识别链路。

### 修复

- **打开课程章节黑屏**：窗口底色由 `#101826` 改为 `#eef3f8`，追加 `--disable-gpu-compositing` 启动开关；监听 `child-process-gone`，GPU 进程崩溃时自动降级为软件渲染（`app.disableHardwareAcceleration()` + `enableSoftwareRendering()`），不再依赖手动重启。
- **面板输入框无法复制 / 粘贴 / 剪切 / 全选**：主进程新增 `before-input-event` 拦截，跨 Shadow DOM 与跨域 iframe 读取选区后直接写系统剪贴板；新增 `app/edit-support.js`（`world:MAIN`、`all_frames:true`）作为兜底通道。四类目标全部实测通过：Shadow DOM 内真实 `<input>`、Shadow DOM 内 `contenteditable`、跨域 iframe 内文本框、页面普通输入框。
- **模型接口 404**：新增 `normalizeApiUrl()`，按服务商 `kind` 自动补全路径——`/v1` 结尾补 `/chat/completions`，Anthropic 补 `/messages`，只给域名时补完整默认路径。六家服务商（DeepSeek / Kimi / OpenAI / Claude / 豆包 / 自定义）切换时自动回填默认接口地址与默认模型。
- **「配置的模型没能回答」后没有回退**：AI 答疑改为三段式——先走面板配置的模型，失败后改用本机桥接 `127.0.0.1:8899`，仍失败才报错，日志逐段可见。
- **未完成作业 / 考试列表**：`undone-scan` 的 `works` / `exams` 条目补 `courseUrl` 字段；`workTextToItems` 在拿不到精确链接时退化为课程页 URL，条目由不可点击的 `div` 变为可点击的 `<a>`；打开课程页后自动切换到「作业」tab。
- **任务点题与自动答题抢输入框**：`apTick` 在任务点测验工作区直接让路，`studyTick` 优先接管，避免同一题的答案被两个模块互相覆盖。
- **`cname is not defined`**：`electron/main.cjs` 考试条目读取日志里引用了不存在的变量，改为 `tag`，考试条目不再被静默丢弃。
- **每轮全站识别都可能重复扫描**：`refreshUndoneTasks` 的分批循环补 `if (offset <= before) break;` 防死循环。

### 变更

- 自动答题答案来源优先级调整为：面板模型 → 本机桥接 → 题干知识库兜底。
- 新增 `cx-answer` IPC 通道（`electron/main.cjs` + `electron/preload-course.cjs`），`callBridgeAnswers` 在扩展通道失效时通过 `dsh-study-cx` DOM 事件桥回退，不再依赖 MV3 service worker 常驻。
- 未完成列表每次点击「识别全部未完成作业 / 考试」都从头完整重扫，不复用缓存。

### 移除

- 移除对 `chrome.runtime.sendMessage` 的强制依赖：扫描、桥接答题、测验指令全部改为 DOM 事件桥 + `ipcRenderer.invoke`。

### 已知限制

- 跨站 iframe 内作业列表条目无法读取 `li[data]` 属性时（OOPIF 的 `executeJavaScript` 会挂起，CDP isolated world 亦取不到 DOM），条目导航退化为「打开课程页并自动切到作业 tab」，需手动再点一次具体作业。
- 附件上传类主观题只能识别、无法自动填入。
- 未提供代码签名，首次运行可能触发 SmartScreen 提示。
