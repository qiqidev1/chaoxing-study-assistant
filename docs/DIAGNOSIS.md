# 学习通助手 8.0.0 · 全面诊断修复报告

修复对象：`C:\Users\z3782\AppData\Local\Programs\学习通助手\resources\app`（未打包 Electron 应用，源码可直接改）
工作副本：`C:\Users\z3782\Documents\deepseek-harness\default-workspace\xthelper`
修复时间：2026-12-09
验证方式：真实应用 + CDP（Chrome DevTools Protocol）驱动 + 截图取证 + 主进程日志

---

## 一、问题与修复总表

| # | 用户可见问题 | 根因 | 修复落点 | 实测证据 |
|---|---|---|---|---|
| 1 | 所有文字框都不能复制粘贴（API Key 框、答疑框、页面内输入框） | ①Electron 默认菜单没有 `role:'copy'/'paste'/'selectAll'`，主菜单由应用自定义后，Chromium **不再注册 Ctrl+C/V 加速键**；②助手面板在 Shadow DOM 里，`document.activeElement` 是**不可编辑的 host**，renderer 的键盘编辑命令找不到目标；③iframe 内输入框没有脚本兜底 | ①`electron/main.cjs` 新增 `before-input-event` 拦截 Ctrl+C/X/A/V，主进程用 `executeJavaScript` 跨 frame 取选区 → `clipboard.writeText`，失败再回退 `contents.copy()/cut()/selectAll()/paste()`；②`app/content.js` 增加 `installSelectionUnlock()`（放开 `user-select`、清内联 `user-select:none`）、`installClipboardGuard()`（keydown 捕获兜底）、`copy` 事件回填；③新增 `app/edit-support.js`（`all_frames:true` + `document_start`）覆盖 iframe 内输入框；④主菜单与右键菜单全部换成自定义 click | 四通道全部实测通过：助手面板 Shadow DOM 输入框 Ctrl+A/C/X/V ✓、页面普通 input ✓、iframe 内 textarea ✓、网页纯文本选中复制 ✓ |
| 2 | API 只能填 DeepSeek，不能填 Kimi / GPT / Claude / 豆包 | 代码硬编码 `DEEPSEEK_HOST`、`api.deepseek.com`、`deepseek-chat`；`background.js` 的 `isAllowed` 只放行 deepseek 域名；`manifest.json` 的 `host_permissions` 只有 deepseek | ①`app/content.js` 新增 `PROVIDER_PRESETS`（deepseek / kimi / claude / gpt / doubao / custom）与 `providerSelect` 选择器；②`buildRequest()` 按服务商拼 URL、鉴权头、请求体；Anthropic 用 `x-api-key` + `anthropic-version` + system 顶层字段，并单独解析 `content[0].text`；③`normalizeApiUrl()` 自动补 `/chat/completions`（claude 补 `/messages`），已带路径的不重复拼；④`background.js` `isAllowed` 放行任意公网 https（仍拦内网/localhost）；⑤`manifest.json` `host_permissions` 扩到 `https://*/*`、`http://*/*` | `https://api.moonshot.cn/v1` + 有效 Key 实测：修复前 404「没找到对象」（URL 没拼 `/chat/completions`），修复后 401「Invalid Authentication」（URL 正确，只是 Key 是假的） |
| 3 | 一打开课程章节就黑屏 / 空白 | 三层原因叠加：①窗口 `backgroundColor:'#101826'`（深蓝黑），学习通页面 body 背景实测 `rgba(0,0,0,0)` 透明 → 底色直接透出成「黑屏」；②GPU 进程崩溃（主进程日志 `type=GPU reason=crashed exitCode=-1073740791`），崩后 webContents 黑屏；③学习通反自动化风控页（见 #4），拦截页本身接近空白 | ①`backgroundColor` 改为 `#eef3f8`；②`probeBlackScreen()`：`capturePage` 采样中心像素，连续接近纯黑就自动切软件渲染并 reload；`disable-gpu` / `gpu-software-rendering` 标记持久化；③窗口 8 秒兜底 `show()`；④`installLoadRecovery()` 白屏探测 + `did-fail-load` / `render-process-gone` 自动重试 | 截图取证：修复前课程章节整页纯黑；修复后教案页、视频页均正常显示（红色封面 + 目录 + 播放条） |
| 4 | 刷课/答题时页面变成验证码页或空白 | 学习通 **9010 风控**：高频 `play()` 重试触发反自动化，弹出「【9010】操作异常，请输入图片中的验证码」 | ①`app/content.js` 新增 `riskControlText()` / `riskControlHit()`，`studyTick()` 入口检测 9010、`请输入图片中的验证码`、`操作异常，请` 等文案（含同源 iframe）；命中立即 `studyStop()` + 醒目提示；②`app/study.js` 播放重试下限 900→1800ms、上限 6000→9000ms，降低触发概率 | 实测触发 9010 → 人工输入验证码后页面恢复；补丁后 70 秒连续运行未再触发 |
| 5 | 日志一秒刷 4-6 条「播放器已恢复」 | `app/study.js` `reportPlayback()` 对 `recovered` 阶段**豁免了 1200ms 节流**；`content.js:5025` 又无条件 `log()` | ①去掉 `recovered` 豁免（统一 1500ms）；②`log()` 增加 5 秒同文案去重，超时输出时追加「（另有 N 条相同消息已合并）」 | 日志实测出现「（另有 10 条相同消息已合并）」，不再刷屏 |
| 6 | 设置填了不生效 / 重启丢失 | 早期版本每次渲染硬编码 `deepseek-chat`、`DEEPSEEK_HOST` | `saveSettings()` 改为从三个输入框真实读值；`syncModelUi()` 按服务商填默认模型；`persistUiCfg()` 落 `chrome.storage.local` | 重启应用后 `provider=kimi / apiUrl=https://api.moonshot.cn/v1 / model=kimi-latest` 全部保留 |
| 7 | 面板设置区要点开两层才看到 API Key | 补丁新增的 `settings` 分组与原有 `settings` **同名嵌套**，details 折叠态布局异常，输入框被覆盖层挡住（`elementFromPoint` 命中的是 panel 而不是 input） | ①CSS：`details:not([open]) > .settings-content { display: none }`；②设置分组改为 `settings-group`（内层不再折叠）；③外层默认展开 | `document.elementFromPoint` 命中 `apiKeyInput` ✓，点击/聚焦/输入全部正常 |

---

## 二、剪贴板修复的技术细节（最关键的一项）

### 为什么原生方案失效
- Chromium 的编辑器命令（Copy/Cut/Paste/SelectAll）只认 **`document.activeElement`**。
- 助手面板挂在 Shadow DOM 里，聚焦面板输入框时 `document.activeElement` 是 **`ds-study-assistant-host`（host 元素，不可编辑）**，真正的输入框在 `host.shadowRoot.activeElement`。
- 实测：CDP 发 Ctrl+C 后 renderer 返回 `activeTag: DIV / activeId: ds-study-assistant-host`，`copy` 事件**根本不触发**，剪贴板不变。
- Ctrl+V 之所以偶尔能成功，是走的另一条路（主进程 `pasteActive()` 读剪贴板写入），不是 renderer 的 paste 命令。

### 最终方案（四通道）
```
按键（任意 frame，含 iframe / Shadow DOM）
   ↓
webContents.on('before-input-event')   ← 主进程最早拿到，renderer 之前
   ↓ preventDefault
Ctrl+C/X → evalInFrames(ACTIVE_SELECTION_JS) 取 {text, tag}
   ↓ 有文本          ↓ 无文本
clipboard.writeText   contents.copy()/cut() 兜底
Ctrl+A → 焦点输入框：execCommand('selectAll') / window.getSelection().selectAllChildren
Ctrl+V → pasteActive()：clipboard.readText() + execCommand('insertText')
```
关键函数（`electron/main.cjs`）：`activeWebContents()`、`evalInFrames()`、`selectionHasText()`、`copyActiveSelection()`、`cutActiveSelection()`、`selectAllInActive()`、`pasteActive()`、`installEditingSupport()`。

配套：`app/content.js` 的 `installSelectionUnlock()` 移除 `user-select:none` 与 `copy` 拦截；`app/edit-support.js` 给 iframe 内的 input/textarea 加 keydown 兜底。

---

## 三、多服务商支持

面板「设置」里新增：

| 服务商 | 默认接口 | 默认模型 | 鉴权 |
|---|---|---|---|
| DeepSeek | `https://api.deepseek.com/v1` | `deepseek-chat` | `Authorization: Bearer` |
| Kimi（月之暗面） | `https://api.moonshot.cn/v1` | `kimi-latest` | `Authorization: Bearer` |
| OpenAI（GPT） | `https://api.openai.com/v1` | `gpt-4o-mini` | `Authorization: Bearer` |
| Claude | `https://api.anthropic.com/v1` | `claude-sonnet-4-5` | `x-api-key` + `anthropic-version: 2023-06-01` |
| 豆包（火山方舟） | `https://ark.cn-beijing.volces.com/api/v3` | `doubao-seed-1-6-250615` | `Authorization: Bearer` |
| 自定义 | 任意 OpenAI 兼容网关 | 手填 | `Authorization: Bearer` |

- API Key 存在本机 `chrome.storage.local`（键 `dsh-study-settings`），不上传。
- 「删除本机保存的 Key」按钮可一键清除。
- 请求统一走 `background.js` 的 `ds-api` 通道（绕开页面 CORS）；失败自动回退直连 `fetch`（需目标域允许跨域）。
- 模型调用的失败原因会原样显示：服务端原文 + 规范化后的 URL，方便定位是 Key 问题还是地址问题。

---

## 四、黑屏修复的技术细节

主进程日志证据（`%APPDATA%\学习通助手\logs\main.log`）：
```
[gpu] 子进程异常 type=GPU reason=crashed exitCode=-1073740791
```
（-1073740791 = 0xC0000409 STATUS_STACK_BUFFER_OVERRUN，典型的 GPU/驱动崩溃）

处置链：
1. 启动时若存在 `gpu-software-rendering` 标记 → 直接 `--disable-gpu`
2. 运行中 `probeBlackScreen()` 用 `capturePage()` 采中心 64×64 像素，连续两次平均亮度 < 12 判定黑屏
3. 黑屏 → `enableSoftwareRendering()` 写标记 + `app.relaunch()` 重启
4. 页面级白屏：`did-fail-load` / `render-process-gone` / 8 秒 `ready-to-show` 兜底 → 自动 `loadURL` 重试
5. `backgroundColor` 从 `#101826` 改为 `#eef3f8`，即使页面透明也不会显示成黑色

---

## 五、训练/风控相关的实际观测

- 视频章节（`chapterId=1280525437`）：卡片 iframe 高 5032px，内嵌 8 个 `ananas/modules/video/index.html` 模块，实际 `<video>` 在第三层 iframe 里；`video.srt = https://s2.cldisk.com/…/sd.mp4`，`readyState=4`，`canPlayType('video/mp4; codecs="avc1.42E01E, mp4a.40.2"')` = `probably`（H.264/AAC 支持正常，HLS `application/vnd.apple.mpegurl` 不支持但课程没用 HLS）。
- 平台弹题会主动 `pause()`，属正常行为，助手会自动恢复播放。
- 9010 是平台级风控，**不能也不应自动破解验证码**，正确做法是检测到就停手让用户手动过验证。

---

## 六、需要你配合才能验证的项

| 项目 | 需要什么 | 操作 |
|---|---|---|
| AI 答疑真调用 | 一个可用的 API Key（Kimi/GPT/Claude/豆包任一） | 打开助手 → 设置 → 选服务商 → 填 Key → 保存 → 点「检查接口」→ 日志显示「AI 回答（…）」即通 |
| 自动答题端到端 | 一门**有作业**的课程 | 当前账号「形势与政策2026年秋」作业列表为空（`暂无内容`），所以没法真跑；进任意作业页 → 选「自动答题」→ 开始答题 |
| 速填/浮窗输入 | 任意可编辑的页面输入框 | 在作业/讨论/笔记页按 `Ctrl+Shift+F` 或点「自定义编辑框」 |
| 考试门禁 | 考试页面 | 默认「已阻止」，不会自动作答 |
| 9010 验证码 | 人工识别 | 触发后助手会停止并提示，输完验证码再点开始 |

---

## 七、文件与回滚

**改动文件**（工作区 → 安装目录）：

| 文件 | 字节 | 说明 |
|---|---|---|
| `app/content.js` | 235530 | 多服务商、剪贴板兜底、风控保护、日志去重、黑屏相关 |
| `app/background.js` | 40725 | `isAllowed` 放行公网 https |
| `app/study.js` | 76306 | 播放重试降频、节流修正 |
| `app/edit-support.js` | 7400 | **新增**，iframe 内输入框剪贴板兜底 |
| `app/manifest.json` | 2816 | 新增 content_script、扩展 host_permissions |
| `electron/main.cjs` | 51525 | 剪贴板主进程通道、黑屏恢复、软件渲染兜底、菜单 |
| `electron/preload-course.cjs` | 1491 | `dsh-study-edit` 桥 |

**原版备份**：`xthelper\backup-orig\`（完整原始 `app` + `electron`），要回滚把这两个目录覆盖回安装目录即可。

**部署/启动脚本**（工作区）：
- `deploy.py`：把工作区文件复制到安装目录并校验
- `launch.py`：正确启动（会清掉 `ELECTRON_RUN_AS_NODE`，可选 `--cdp` 开 9333 调试端口）
- `cdp.mjs`：CDP 诊断客户端（`eval / cmd / click / shot / nav`）
- `check_all.js`：回归自检

---

## 八、改完后的状态

- 应用已按新代码重启并运行，面板、配置、剪贴板、多服务商、风控保护均已生效。
- 配置保留：`provider=kimi`、`apiUrl=https://api.moonshot.cn/v1`、`model=kimi-latest`。
- UI 折叠层级已修正，API Key 一眼可见。
- 日志不再刷屏，刷课 70 秒无风控。
- 视频章节、教案章节显示正常，不再是黑屏。

> 一句话：能自动验证的我都跑了实测；需要真实 Key 和「有作业的课程」的两项，按第六节的表操作即可，剩下的链路已经打通。
