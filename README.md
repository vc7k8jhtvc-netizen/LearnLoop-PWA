# LearnLoop-PWA

离线优先的注册消防工程师与注册安全工程师刷题与复盘 PWA，纯静态托管于 GitHub Pages，支持客户端 AES-256-GCM 加密的 GitHub 多端同步。

## 核心功能

- **离线题库与 2026 讲义**：内置一级注册消防工程师 2021–2026 三科真题与中级注册安全工程师 2020–2026《其他安全》8 套真题，共 **1,751 题、135 张配图**——《消防安全技术实务》（600 题，600 可出题 / 0 题隔离，135 个知识点/考点（含补充考点），2026 精讲讲次 119 讲）、《消防安全技术综合能力》（600 题，600 可出题 / 0 题隔离，97 个知识点/考点（含补充考点），2026 精讲讲次 88 讲）、《消防安全案例分析》（247 题，247 可出题 / 0 题隔离，62 个知识点/考点，2026 精讲讲次 62 讲）、《安全生产专业实务（其他安全）》（304 题，304 可出题 / 0 题隔离，100 个知识点/考点（含补充考点），2026 精讲讲次 79 讲）；消防三科与注安其他安全配套 2026 教材精讲班共 348 讲离线讲义（含 872 张结构化表格、846 道随堂例题、1,775 处离线讲义配图与表格数字挖空抽背）。Service Worker 支持离线缓存与设置页「一键准备全量离线」。
- **刷题、模考与复盘闭环**：提供跟随讲义、历年真题、错题笔记、全库四科联查、跨年仿真模考（消防案例 120 分 / 注安其他安全 100 分）、知识点自适应复习、7 类错因标注、诊断看板与 Markdown 复习/笔记手册导出；覆盖单选、多选、案例不定项与主观简答要点自评。
- **可选 AI 助手（BYOK）**：内置 DeepSeek 模型（默认 `deepseek-flash`，默认思考深度 `高`），提供单题讲解、错因归纳、多轮追问与主观题自动批改回填；联网搜索由 DeepSeek 原生 `deepseek_web_search` 按需执行，复用模型 API Key。API Key 仅存本机，无网络时可「复制本轮判分 Prompt」交给外部 AI 批改后粘贴 JSON 完成回填。
- **端到端加密同步**：客户端使用 PBKDF2 + AES-256-GCM 加密后同步至 GitHub `sync` 分支或自定义私有仓库，同时支持本地 JSON 备份导入导出。详见 [安全模型与已知边界](docs/SECURITY.md)。
- **多端体验**：支持日间、夜间与跟随系统三态主题及三档阅读字号，适配 iPhone 竖屏与桌面端，支持键盘快捷操作。

## 浏览器支持

构建目标为 `ES2022`，最低支持 **Chrome / Edge 94+**、**Safari / iOS 15.4+**。离线缓存与加密同步需在 HTTPS 或 `localhost` 环境下使用。

## 本地开发

要求 Node.js `>= 22.13.0 <23`。

```bash
npm ci
npm run dev
```

提交前常规本地校验（`build` 会依次执行 `data:check`、`tsc --noEmit`、`vite build` 与 `perf:check`）：

```bash
npm test && npm run build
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

修改 `public/data/*.json` 后请运行 `npm run data:sync` 并核对 `manifest.json`。GitHub Actions CI 自动执行全量 Chromium、关键路径 WebKit 与 axe-core E2E 回归后部署 Pages。

每周一北京时间 10:00 的 `Legal Update Watch` 工作流（`.github/workflows/legal-watch.yml`）会以国家标准 / 行业标准信息平台与应急管理部法规、部令、标准公告页面为数据源，比对 `scripts/legal-watch-baseline.json` 基线并自动创建 / 更新带 `legal-watch` 标签的 Issue；也可手动触发工作流或在本地运行 `npm run legal:watch -- --dry-run` 预览报告。

## 文档

- [开发日志](docs/DEV_LOG.md)：当前基线、关键架构决策与近期迭代。
- [安全模型与已知边界](docs/SECURITY.md)：凭证隔离、加密同步、CSP 与残余风险。
