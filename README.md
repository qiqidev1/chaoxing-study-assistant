# 学习通助手 · 桌面版

Windows 桌面端学习通（超星）学习助手：**自动答题、自动刷课、全站未完成任务识别、多模型 AI 答疑**，以 Electron 外壳 + Chrome 扩展（Manifest V3）的方式运行，账号与 Cookie 全部留在本机。

- 当前版本：**8.0.0**
- 平台：Windows 10/11 x64
- 代码签名：无（自编译自用）

---

## 功能

### 一、自动答题（作业 / 考试 / 任务点题）

- 识别题型：单选、多选、判断、填空、简答、材料/组合题
- 三种作答来源，按优先级自动降级：
  1. **面板里配置的模型**（DeepSeek / Kimi / OpenAI / Claude / 豆包 / 自定义中转）
  2. **本机桥接**（`127.0.0.1:8899`，无需 Key，走本机已登录的 DeepSeek）
  3. 题干内联知识库兜底
- 答题策略可调：目标正确率（满分 100 / 优秀 95 / 良好 85 …）、分数浮动（±0 / ±3 / ±5 / ±10）、低于置信度跳过
- 交卷前的自动检查：未作答数量、覆盖率、置信度阈值，**默认不自动提交**，最终提交由你确认
- 支持「只答本页」「重新识别本页」「试跑第 1 题」「暂停 / 停止」

### 二、自动刷课（章节 / 视频 / 文档 / 章节测验）

- 自动播放视频与音频（静音、可调倍速 1× – 4×、音量）
- 智能跳转：已完成的章节自动跳过，未完成按顺序推进
- 视频内弹题：AI 优先正确作答
- 文档 / PPT 任务点自动完成
- 链接类任务自动访问
- 人脸识别 / 监考页自动暂停并提示回到学习通完成验证
- 章节测验由本模块接管（任务点题不再走自动答题模块，避免两边抢输入框）

### 三、全站未完成任务识别

- 读取账号下**全部课程**（`backclazzdata` 一次性拿课程清单）
- 用离屏窗口逐门课进入课程页 → 作业 tab / 考试 tab → 解析列表
- 结果按截止时间排序，标出剩余时长；**点击条目直接跳到该作业**（优先精确链接，取不到时退化为打开课程页并自动切到「作业」tab）
- 「每次点击都会从头重新完整识别」，不复用旧结果

### 四、AI 答疑

- 输入问题，或留空直接「分析当前整页」
- 自动带上页面标题、URL、页面正文（截断 2600 字）作为上下文
- 六个服务商 + 自定义 Base URL / 模型名，接口地址自动补全（`/v1` → `/v1/chat/completions`，Anthropic → `/v1/messages`）

### 五、面板与交互

- Shadow DOM 隔离，不污染学习通页面样式
- 三个页签：未完成任务 / 自动答题 / 自动刷课
- 常驻悬浮入口，`Alt + Shift + H` 或 `Alt + S` 唤起
- **面板内所有输入框（含密码框、自定义编辑框）支持 `Ctrl+A / C / V / X`**，跨 Shadow DOM 与跨域 iframe 均可用
- 运行日志可复制（`复制日志`），便于反馈问题

---

## 安装

### 方式 A：使用已构建的安装包

1. 从 [Releases](https://github.com/qiqidev1/chaoxing-study-assistant/releases/latest) 下载最新的 `学习通助手 Setup x.y.z.exe`
2. 运行安装，默认路径 `%LOCALAPPDATA%\Programs\学习通助手`
3. 启动后在内置窗口登录学习通（扫码或账号密码）

### 方式 B：从源码运行

```bash
# 需要 Node.js >= 20
npm i -D electron@39 electron-builder@25
npx electron .
```

或只调试扩展部分：在 Chrome / Edge 里「加载已解压的扩展程序」，指向本仓库的 `app/` 目录。

---

## 模型接口配置

打开面板 → 展开「API 接口与运行日志」→ 选择服务商 → 填 Key → **保存设置**。

| 服务商 | 默认接口 | 默认模型 | 申请地址 |
| --- | --- | --- | --- |
| DeepSeek 官方 | `https://api.deepseek.com/chat/completions` | `deepseek-chat` | platform.deepseek.com |
| Kimi（月之暗面） | `https://api.moonshot.cn/v1/chat/completions` | `kimi-latest` | platform.moonshot.cn |
| OpenAI / GPT | `https://api.openai.com/v1/chat/completions` | `gpt-4o-mini` | platform.openai.com |
| Claude | `https://api.anthropic.com/v1/messages` | `claude-sonnet-4-20250514` | console.anthropic.com |
| 豆包（火山方舟） | `https://ark.cn-beijing.volces.com/api/v3/chat/completions` | `doubao-seed-1-6-250615` | console.volcengine.com/ark |
| 自定义 / 中转站 | 自己填 | 自己填 | — |

- Key 只保存在本机 `chrome.storage.local`，不上传任何服务器
- 不填 Key 也能用：AI 答疑与自动答题会自动回退到**本机桥接** `127.0.0.1:8899`
- 接口地址填到 `/v1` 或域名都可以，会自动补全路径

---

## 快捷键

| 快捷键 | 作用 |
| --- | --- |
| `Alt + Shift + H` | 显示 / 隐藏面板 |
| `Alt + S` | 同上（备用） |
| `Ctrl + A / C / V / X` | 面板内任意输入框全选 / 复制 / 粘贴 / 剪切 |

---

## 常见问题

**Q：打开课程章节后页面是黑的？**
v8.0.0 已修复：窗口底色由深色改为浅色，关闭 GPU 合成层，并在 GPU 进程崩溃时自动降级为软件渲染（`app.disableHardwareAcceleration()` + `enableSoftwareRendering()`）。

**Q：面板里的输入框不能复制粘贴？**
v8.0.0 已修复：主进程用 `before-input-event` 拦截 `Ctrl+C/X/A/V`，跨 Shadow DOM 与跨域 iframe 取选区后直接写系统剪贴板；同时注入 `app/edit-support.js` 作为兜底。

**Q：AI 答疑说「尚未保存 API Key」？**
面板里没有可用的 Key 时会自动改用本机桥接，日志里应能看到「AI 答疑（本机桥接）」并返回答案。若桥接也失败，说明本机 `127.0.0.1:8899` 服务未启动。

**Q：未完成列表里的条目点不动？**
条目只有在拿到精确链接时才渲染为 `<a>`。跨站 iframe 内无法读取 `li[data]` 时会退化为「打开课程页并自动切到作业 tab」，此时需要你手动再点一次具体作业。

**Q：自动答题只填了 0/1 题？**
当前页若不是选择题（例如只有附件上传的主观题），识别到题目但无法填入；日志与 `本页已填 N/M 题` 会如实反映。换成含选择题的作业即可正常作答。

**Q：考试/监考页会被自动操作吗？**
不会。检测到考试 / 监考 / 在线测试页默认**阻止**全部自动操作，需要你在面板里手动开启「考试保护」开关。

---

## 项目结构

```
app/                 Chrome 扩展（MV3）
  manifest.json      扩展清单：permissions / host_permissions / content_scripts
  content.js         面板 UI + 扫描 + 自动答题主逻辑（Shadow DOM）
  study.js           自动刷课（视频 / 文档 / 章节测验）
  study-gate.js      MAIN world 桥，拦截学习通页面事件
  hub.js             页面适配层（DOM 变更适配）
  background.js      service worker：桥接请求、扫码、通知
  adapter.js         轻量 DOM 适配注入
  edit-support.js    剪贴板兜底（all_frames，主世界）
electron/            Electron 主进程与 preload
  main.cjs           窗口、菜单、IPC、离屏扫描、剪贴板、更新检查
  preload-course.cjs 把页面事件转发到 IPC（含 dsh-study-cx 桥）
  preload-updater.cjs 更新窗口 preload
renderer/            更新提示窗口
assets/              图标
updates/             页面适配规则
tools/               调试脚本（CDP / DOM dump / 完整性检查）
docs/DIAGNOSIS.md    完整诊断与修复记录
```

---

## 开发

调试用 CDP 端口启动：

```bash
# Windows
"学习通助手.exe" --remote-debugging-port=9333 --remote-allow-origins=*
```

然后：

```bash
node tools/cdp.mjs "https://i.chaoxing.com/base" "eval 1+1"
node tools/check_all.js "C:\path\to\resources\app"
```

**注意**：改完 `app/` 或 `electron/` 下的源码后，必须把文件同步到安装目录 `%LOCALAPPDATA%\Programs\学习通助手\resources\app\`，否则运行的是旧代码。

---

## 许可

[MIT](LICENSE) © 2026 qiqidev1
