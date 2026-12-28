# LearnLoop-PWA

离线优先的注册消防工程师与注册安全工程师刷题与复盘 PWA，纯静态托管于 GitHub Pages，支持客户端 AES-256-GCM 加密的 GitHub 多端同步。

## 核心功能

- **离线题库与 2026 讲义**：内置一级注册消防工程师 2021–2026 三科真题与中级注册安全工程师 2020–2026《其他安全》8 套真题，共 **1,751 题、135 张配图**——《消防安全技术实务》（600 题，600 可出题 / 0 题隔离，135 讲义考点）、《消防安全技术综合能力》（600 题，600 可出题 / 0 题隔离，97 讲义考点）、《消防安全案例分析》（247 题，247 可出题 / 0 题隔离，62 讲义考点）、《安全生产专业实务（其他安全）》（304 题，304 可出题 / 0 题隔离，100 讲义考点）；消防三科与注安其他安全配套 2026 教材精讲班共 348 讲离线讲义（含 911 张结构化表格、823 道随堂例题与表格数字挖空抽背）。Service Worker 支持离线缓存与设置页「一键准备全量离线」。
- **刷题、模考与复盘闭环**：提供跟随讲义、历年真题、错题笔记、全库四科联查、跨年仿真模考（消防案例 120 分 / 注安其他安全 100 分）、知识点自适应复习、7 类错因标注、诊断看板与 Markdown 复习/笔记手册导出；覆盖单选、多选、案例不定项与主观简答要点自评。
- **可选 AI 助手（BYOK）**：支持 8 家 OpenAI 兼容渠道（含 OpenCode Go / Console）及本机 `opencode.json` / `opencode.jsonc` 配置导入，提供单题讲解、错因归纳、多轮追问与主观题自动批改回填；联网搜索为独立开关，模型按需请求 DeepSeek Search API，因此可配合任意 Chat Completions 模型使用。API Key 与搜索 Key 仅存本机，OpenCode 可通过项目提供的可选同源 Worker 中转，无网络时仍可手动粘贴 JSON 完成回填。
- **端到端加密同步**：客户端使用 PBKDF2 + AES-256-GCM 加密后同步至 GitHub `sync` 分支或自定义私有仓库，同时支持本地 JSON 备份导入导出。详见 [安全模型与已知边界](docs/SECURITY.md)。
- **多端体验**：支持日间、夜间与跟随系统三态主题及三档阅读字号，适配 iPhone 竖屏与桌面端，支持键盘快捷操作。

## 浏览器支持

构建目标为 `ES2022`，最低支持 **Chrome / Edge 94+**、**Safari / iOS 15.4+**。离线缓存与加密同步需在 HTTPS 或 `localhost` 环境下使用。

## OpenCode Go / Console 的浏览器限制

OpenCode 官方推理接口目前不返回浏览器跨域所需的 CORS 预检响应（`OPTIONS` 返回 `404`），所以 GitHub Pages 上的纯静态页面即使填入有效 API Key 也无法直连。项目提供可选的同源中转 Worker，固定转发 OpenCode Go / Console 的 Chat Completions 请求，不记录、不存储 Key。

部署与接入方式见 [worker/README.md](./worker/README.md)。核心步骤：

1. 在 `worker/` 目录执行 `npx wrangler login` 与 `npx wrangler deploy`。
2. 直接打开 Worker 地址使用（自动启用同源中转），或在 GitHub Actions 仓库变量中设置 `VITE_OPENCODE_RELAY_ORIGIN` 为 Worker 的 HTTPS 源后重新部署 Pages。构建只会把该精确源加入 `connect-src`，不会放开通配符。

联网搜索已从模型渠道中拆分出来：开启设置页或会话内的「联网搜索」开关后，模型自行判断是否需要核实现行规范或最新信息；需要时客户端先调用独立的 DeepSeek Search API，再把公开网页摘要交回同一模型完成回答。它不依赖模型的原生工具调用能力，因此可与 OpenCode Go、OpenAI、通义等任意兼容模型组合；非 DeepSeek 模型需在设置页填写独立的 DeepSeek 搜索 API Key。
## 本地开发

要求 Node.js `>= 22.13.0 <23`。

```bash
npm ci
npm run dev
```

提交前常规本地校验（`build` 会依次执行 `data:check`、`tsc --noEmit`、`vite build` 与 `perf:check`）：

```powershell
npm test
if ($LASTEXITCODE -eq 0) { npm run build }
```

按需可运行：

```bash
npm run lint
npm run format:check
npm run test:coverage
npm run data:sync
npm run data:check
npm run version:check
npm run scripts:check
```

修改 `public/data/*.json` 后请运行 `npm run data:sync` 并核对 `manifest.json`。全量 Chromium / WebKit + axe-core E2E 回归由 GitHub Actions CI 自动执行。

## 文档

- [开发日志](docs/DEV_LOG.md)：当前基线、关键架构决策与近期迭代。
- [安全模型与已知边界](docs/SECURITY.md)：凭证隔离、加密同步、CSP 与残余风险。
