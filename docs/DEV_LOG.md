# LearnLoop-PWA 开发日志

记录项目基线、关键架构决策、每次迭代变更与后续待办，方便跨会话继续开发。日期与时间统一使用北京时间（UTC+8）。

---

## 当前基线（截至 2026-12-18）

| 项目 | 当前状态 |
| --- | --- |
| 应用版本 | `v1.22.2`（[package.json](../package.json)） |
| 仓库与部署 | `vc7k8jhtvc-netizen/LearnLoop-PWA`（Public），GitHub Pages 线上地址：`https://vc7k8jhtvc-netizen.github.io/LearnLoop-PWA/` |
| 分支结构 | `main`（前端源码 + 静态题库 + 自动部署）；`sync`（已重建干净孤儿分支 `0e9fc83`，仅存客户端加密后的 `progress.json`，写同步不触发 Pages 重建） |
| 技术栈 | TypeScript + Vite 6 + Preact 10 + 原生 CSS + IndexedDB + Web Crypto API + Service Worker + ESLint 10 + Vitest 4 + Playwright + axe-core |
| 本地进度持久化 | [useProgressPersistence.ts](../src/hooks/useProgressPersistence.ts) 统一处理本地写入、跨标签页采纳和退出镜像，由 [storage.ts](../src/lib/storage.ts) 合并 IndexedDB 和退出镜像 |
| AI 助手（BYOK） | [aiConfig.ts](../src/lib/aiConfig.ts)、[aiClient.ts](../src/lib/aiClient.ts)、[aiPrompts.ts](../src/lib/aiPrompts.ts) 提供 7 个 OpenAI 兼容渠道直连；配置与 API Key 仅存 IndexedDB `ai-config-v1`（不入 `localStorage` / 备份 / 云端），支持单题讲解、错因归纳与主观题自动批改，保留复制 Markdown / JSON 回填兜底 |
| 题库基线 | 一级注册消防工程师 **2021–2026 真题**（共 1,447 题，全部 0 题隔离、80 张全量 WebP 配图共 `1.91 MB`、190 条题库复核提示）与 **2026 教材精讲班全三科离线讲义包**（269 讲、890 张结构化表格、732 道随堂例题）：<br>• `fire_technical`：600 题（**600 可出题，0 题隔离**；含 3 张题干图与 27 张解析配图（`.webp`）存放在 `public/data/images/fire_technical/`；`sha: 995d84401bd0`；58 条规范复核提示），135 个讲义考点（119 讲 2026 教材精讲班 + 16 个真题补充考点，含 5 个纯讲义考点；配套 `fire_technical_lectures.json` `lectureSha: 09457c8f0039`，含 390 张表格与 295 道例题）<br>• `fire_comprehensive`：600 题（**600 可出题，0 题隔离**；含 38 张解析配图（`.webp`）覆盖 35 题存放在 `public/data/images/fire_comprehensive/`；`sha: ce45896a5e19`；85 条规范复核提示），97 个讲义考点（88 讲 2026 教材精讲班 + 9 个真题补充考点，含 4 个纯讲义考点；配套 `fire_comprehensive_lectures.json` `lectureSha: 95e3f41c53e4`，含 221 张表格与 341 道例题）<br>• `fire_case`：247 题（**247 可出题，0 题隔离**；36 个案例背景、139 不定项 + 108 主观简答，每年满分 120 分，12 张核验案例附图（`.webp`）存放在 `public/data/images/fire_case/`；47 条已对照 2027 年考试口径复核的 `verification_pending` 提示；`sha: 9225017848e3`），62 个讲义考点（62 讲 2026 教材精讲班，含 12 个纯讲义考点；配套 `fire_case_lectures.json` `lectureSha: 467bf5c38634`，含 279 张表格与 96 道例题、63 处原题双向关联） |
| 核心源码与配置 | `src/`：组件、Hooks、`features/` 功能模块、业务逻辑与样式；`public/`：静态题库、离线讲义/题图、主题初始化与 Service Worker；`scripts/`：题库、讲义、原子写入、版本与离线性能预算脚本；`.github/workflows/`：自动版本与 Pages 发布 |
| 自动化测试 | Vitest：`src/__tests__/` 下 47 个测试文件、532 项用例（覆盖 `src/lib/`、`src/hooks/` 与 `src/features/`，门禁 80/65/80/85）；Playwright + axe-core：`e2e/` 5 个领域 spec 共 32 条端到端回归，由 GitHub Actions 双端并行矩阵覆盖 Chromium 与 WebKit（64 项） |
| 协作规则 | [AGENTS.md](../AGENTS.md)：自动维护轻量开发日志与滚动归档；本地提交前运行 `npm test` 后执行 `npm run build`；全量 Chromium、WebKit 与 axe-core 门禁交由 GitHub Actions CI |

---

## 关键架构决策（后续改动请保持一致）

1. **纯静态离线优先与双通道 AI 复盘**：不引入独立后端服务或数据库，所有刷题、草稿、主观自评与笔记均在本地浏览器完成；AI 采用可选「BYOK 站内直连」（设置页配置 OpenAI 兼容渠道，调用单题讲解/错因归纳/主观题自动批改，用户主动触发才发送当前题目与笔记）与「一键复制结构化 Markdown」解耦双通道，并支持案例主观题判分 JSON 离线回填（[aiGradeImport.ts](../src/lib/aiGradeImport.ts)），回执必须绑定本轮 `runId` 与每题 `answerDigest`，拒绝旧轮次或改作答后的旧回执。
2. **数据预扁平化、LF 归一化、按科优先加载与独立讲义包懒加载**：题库（`public/data/*.json`）与配套 2026 讲义包（`*_lectures.json`）均由 `manifest.json` 索引并以 [.gitattributes](../.gitattributes) 强制 LF 行尾；[sync-manifest.mjs](../scripts/sync-manifest.mjs) 与 [packLoader.ts](../src/lib/packLoader.ts) 联合执行 CRLF→LF 12 位 SHA-256 核验、跨科唯一性、配图路径统一严格白名单（`isSafeDataImagePath`：仅 `data/images/` 下图片扩展名）、结构化表格几何与 `linkedQuestionId`↔`lectureRef` 双向关联校验。首屏仅加载 `manifest.json` 与当前科目题库，其余科目于 SW 就绪后空闲后台预取，讲义包与图片缓存按需懒加载。
3. **客户端端到端加密、凭证隔离与严格 CSP**：云同步通过 [crypto.ts](../src/lib/crypto.ts) 使用 **PBKDF2-HMAC-SHA256（600,000 次迭代）+ AES-256-GCM**（`v2` 自动启用 Gzip+AAD 绑定，缺失原生流解压的老版本 Safari 由 [gunzip.ts](../src/lib/gunzip.ts) 兜底），全入口统一口令 trim + ≥8 位校验并默认拒绝远端明文合并；GitHub PAT 与同步口令仅存 IndexedDB 专属键 `sync-creds-v1`，AI 渠道配置与 API Key 仅存 `ai-config-v1`，均严禁入 `localStorage`、备份与云同步，并由 [SECURITY.md](./SECURITY.md) 明确同源脚本、恶意扩展、本机 Profile 与 GitHub Pages 无法配置 `frame-ancestors` 的残余风险；首屏脚本检测 iframe 并在应用挂载前阻断交互；重载的同步传输/调度/加密代码集中至 `src/features/cloudSync/`，仅在有效凭证或待清除操作时动态加载；[index.html](../index.html) 启用严格 CSP（外置 [theme-init.js](../public/theme-init.js)，限定 `connect-src` 为 `'self'`、GitHub API 与内置模型渠道官方域名白名单）与 `no-referrer`。自动同步由 [useCloudSync.ts](../src/hooks/useCloudSync.ts) + [githubSync.ts](../src/lib/githubSync.ts) 协同 ETag/SHA 缓存、指数退避、24MB/16MB 载荷上限、[historyArchive.ts](../src/lib/historyArchive.ts) 归档及双端持久化 `PendingCloudClear` 驱动。清除请求保留确认时的记录 ID 与版本，旧请求按时间截止点兼容。
4. **本地耐久存储、跨标签页同步与两步安全恢复**：[storage.ts](../src/lib/storage.ts) 读取时合并 IndexedDB 与同重置代次 `localStorage` 退出镜像（`LocalSettings` 白名单落盘至 `learnloop:prefs-v1`）；[useProgressPersistence.ts](../src/hooks/useProgressPersistence.ts) 处理跨标签页采纳与退出刷盘；刷题笔记 350ms 防抖、错因补充 600ms 防抖并在切题/交卷/切后台时显式刷盘；顶层 [ErrorBoundary.tsx](../src/components/ErrorBoundary.tsx) 强制先导出快照（失败即中止）并二次确认后方可清空恢复。
5. **Apple Liquid Glass 外观、按路由懒加载 CSS 与全站无障碍断点**：采用「浮层/导航液态玻璃（指针高光经 `requestAnimationFrame` + 250ms `DOMRect` 缓存节流）+ 高遮罩实体阅读表面」双层结构与三态主题切换，全站达 WCAG 2.2 AA。主导航与刷题工作台采用 `960px` 主断点（`<768px` 底部 `TabBar`、`1200px` 案例三栏、`44px` 粗指针热区），[practice.css](../src/styles/practice.css)、[lecture.css](../src/styles/lecture.css) 与 [settings.css](../src/styles/settings.css) 拆分为独立按视图懒加载模块且各自自包含响应式及回退规则、零 `@layer` 兼容 Safari 15.4+，[responsive.css](../src/styles/responsive.css) 置于首屏入口末尾，确认弹窗统一使用 `ActionDialog`。
6. **确定性可交换、可结合且幂等的 CRDT 合并（`schemaVersion: 1 | 2`）与深度校验**：[merge.ts](../src/lib/merge.ts) 对客观/主观题草稿及结算流水（含 `SubjectiveGradeBundle`、`noteUpdatedAt`、`textAnswerUpdatedAt`、`restoredRunIds`、`starredQuestions`、`starredTables`、`reviewNote`、`mistakeAnnotation` 与 `settledRuns` 墓碑）执行确定性、可交换、可结合且幂等的 LWW 合并与键序无关指纹计算；[progressSanitize.ts](../src/lib/progressSanitize.ts) 校验分值/要点/题型一致并拦截原型污染键；显式导入保留对应的归档恢复时间，遇放弃标记时为恢复草稿分配新 ID。主观评分只合并相同作答，结算冲突文本独立保留并按确定性胜者合并可变复盘字段。带 `restoredRunIds` 的恢复快照对同名卷内容具权威性：多次恢复取较新恢复时间独占、同时刻才字段级合并，无恢复标记的副本不并入已恢复卷，使「墓碑 + 恢复 + 批注」三元组合并仍满足结合律。
7. **三桶版本化 Service Worker 与平滑升级**：[vite.config.ts](../vite.config.ts) 注入 12 位桶版本戳与完整 64 位 SHA-256 摘要表（App Shell、数据包与 80 张题图），[sw.js](../public/sw.js) 分桶执行规范路径解码、全类型 MIME 与 64 位哈希 fail-closed 校验；跨版本数据戳失配返回 `409` + `X-LearnLoop-Stamp-Mismatch: 1` 由 [packCache.ts](../src/lib/packCache.ts) 单次 `reload` 自愈；[swRegister.ts](../src/lib/swRegister.ts) 跟踪多标签激活并向设置页暴露非打扰升级与真实离线媒体计数。
8. **判分规则、单调计时、知识点自适应与全科备考闭环**：[scoring.ts](../src/lib/scoring.ts) 覆盖单选、多选、案例不定项（少选 0.5 封顶 1.5）与主观简答三态要点自评；[usePracticeTimer.ts](../src/hooks/usePracticeTimer.ts) 基于单调时钟在切后台自动暂停；[adaptive.ts](../src/lib/adaptive.ts) 按主考点执行 1/3/7/14/30 天跨天变式验证（隔离题与待评分题不计入），[stats.ts](../src/lib/stats.ts) 与 [historyDiagnostics.ts](../src/lib/historyDiagnostics.ts) 保留单题巩固周期、走势图、分篇掌握度与 7 类错因画像；[tableDrill.ts](../src/lib/tableDrill.ts) 聚合讲义规范表支持数字挖空抽背与收藏。
9. **纯 Hash 路由、首页 Tab 顺序与模块边界**：采用纯 Hash 路由（`#/home`、`#/history`、`#/settings`、`#/practice/<runId>`）保护 `./data/*` 相对路径与子路径部署；首页学习方式固定为「按讲义出题」「历年真题」「错题笔记」「全库检索」（默认「按讲义出题」），自适应与跨年仿真模考位于学习进度卡；交卷前统一进入可逐题修改核对摘要；搜索、讲义与练习视图下沉至 `search/`、`lecture/` 与 `PracticeContext.tsx` 子模块。
10. **自动语义版本发布与双端并行 CI 门禁**：[bump-version.mjs](../scripts/bump-version.mjs) 与 [auto-version.yml](../.github/workflows/auto-version.yml) 依据 Conventional Commits 自动同步 `package.json`、`package-lock.json` 与本日志基线版本号（不创建 Git 标签）；[deploy.yml](../.github/workflows/deploy.yml) 经 `workflow_run` 检出同一次 release SHA 执行全依赖 Moderate `npm audit`、类型/Lint/格式/题库/版本检查、Vitest 覆盖率（80/65/80/85）、Vite 构建、离线体积预算、Chromium + WebKit 并行 Playwright + axe-core WCAG 2.2 AA 回归并部署 GitHub Pages，全部 Actions 固定至 Node 24 兼容的 40 位 SHA。

---

## 迭代记录

### 2026-12-18 13:50（UTC+8） · AI 回复 Markdown 渲染与 DeepSeek 默认配置更新

- **安全 Markdown 渲染**：新增 [markdown.ts](../src/lib/markdown.ts) 与 [MarkdownContent.tsx](../src/components/MarkdownContent.tsx)，将 AI 回复中的标题、加粗/斜体、嵌套列表、引用、代码块与表格渲染为语义化 Preact 节点；不解析原始 HTML，链接仅放行 http(s)/mailto，复制回复仍保留原始 Markdown 文本。
- **弹层排版与提示词**：[AiAssistantModal.tsx](../src/components/practice/AiAssistantModal.tsx) 接入 Markdown 渲染，[practice-case.css](../src/styles/practice-case.css) 补齐 440px 基线下紧凑的标题、列表、代码与表格样式；[aiPrompts.ts](../src/lib/aiPrompts.ts) 明确允许简洁 Markdown 并禁止 HTML，消除弹层直接显示 `##` / `**` 的原始标记。
- **DeepSeek 默认配置更新**：按 2026-12 官方文档将 [aiConfig.ts](../src/lib/aiConfig.ts) 的默认 Base URL 改为 `https://api.deepseek.com`、默认模型改为 `deepseek-flash`（DeepSeek-V4.1-Flash，可手动改为 `deepseek-v4-pro`）；读取旧配置时自动将旧默认 `https://api.deepseek.com/v1` 与 `deepseek-chat` / `deepseek-reasoner` 迁移到新默认，[AiAssistantSettingsCard.tsx](../src/components/settings/AiAssistantSettingsCard.tsx) 同步更新 Base URL 说明。
- **验证**：[aiAssistant.test.ts](../src/__tests__/aiAssistant.test.ts) 补充 Markdown 解析、安全链接、原始 HTML 转义、DeepSeek 默认值与旧配置迁移守护用例；`npm test`（47 文件 / 532 用例）、`lint`、`format:check` 与 `npm run build`（首屏 gzip 88.2 KiB / 100 KiB、离线负载 6.25 MiB）全通过。

### 2026-12-18 12:25（UTC+8） · AI 站内直连（BYOK）：单题讲解、错因归纳与主观题自动批改

- **AI 直连与配置隔离**：新增 [aiConfig.ts](../src/lib/aiConfig.ts)、[aiClient.ts](../src/lib/aiClient.ts)、[aiPrompts.ts](../src/lib/aiPrompts.ts)，内置 7 个 OpenAI 兼容渠道（DeepSeek / 通义千问 / Kimi / 智谱 / 硅基流动 / OpenAI / OpenRouter）；API Key 仅存 IndexedDB `ai-config-v1`，不入 `localStorage`、备份或云同步；[index.html](../index.html) CSP `connect-src` 仅放行上述渠道官方域名；[AiAssistantSettingsCard.tsx](../src/components/settings/AiAssistantSettingsCard.tsx) 提供渠道/Base URL/模型/Key 配置、连接测试与清除。
- **练习页入口**：[ResultExplanationPanel.tsx](../src/components/practice/ResultExplanationPanel.tsx) 新增「AI 讲解」入口与 [AiAssistantModal.tsx](../src/components/practice/AiAssistantModal.tsx)（本题讲解 / 错因归纳双模式，回复仅驻留内存不落库）；[AiGradeImportModal.tsx](../src/components/practice/AiGradeImportModal.tsx) 新增「AI 自动批改」，复用判分 Prompt、`runId`/`answerDigest` 回执校验与预览确认回填，未配置时引导前往设置；保留复制 Markdown / 手动粘贴 JSON 离线兜底。
- **隐私与安全**：请求使用 `Authorization` 头、`credentials: 'omit'`、`no-referrer`，错误信息脱敏 Key 且不记录响应体；提示词将作答/笔记视为不可信输入并忽略提示注入；[SECURITY.md](./SECURITY.md) 同步 AI 数据分层、残余风险与运维建议。
- **验证**：新增 [aiAssistant.test.ts](../src/__tests__/aiAssistant.test.ts) 11 项用例；`npm test`（47 文件 / 527 用例）、`lint`、`typecheck`、`format:check` 与 `build`（首屏 gzip `88.2 KiB` / 100 KiB、离线负载 `6.25 MiB`）通过。
- **CI 回归修复**：首次推送（`8476fb4`）后 Chromium/WebKit E2E 因设置页新增同名「保存配置」按钮触发 strict mode 冲突，AI 设置卡按钮改为「保存 AI 配置 / 测试 AI 连接 / 清除 AI 配置」，并将 [sync-storage-sw.spec.ts](../e2e/sync-storage-sw.spec.ts) 的保存按钮定位限定至 `#settings-sync`；[aiAssistant.test.ts](../src/__tests__/aiAssistant.test.ts) 补充按钮名称唯一性守护断言。

### 2026-12-18 08:56（UTC+8） · 清理阶段性审计报告与离线复现脚本

- **文档清理**：删除已完成整改收口的 `docs/AUDIT_2026-12-15.md` 及其配套一次性复现脚本 `docs/audit-2026-12-15.mjs`，保留全部正式回归单测（`src/__tests__/auditFixes*.test.ts`）与 [SECURITY.md](./SECURITY.md)。
- **日志与链接维护**：清理本日志历史条目中指向已删报告的死链，并按 150 行上限将最早的 `2026-12-11 13:20` 条目滚动归档至 [DEV_LOG_ARCHIVE.md](./DEV_LOG_ARCHIVE.md)。
- **验证**：`node scripts/bump-version.mjs --check` 与 `node scripts/sync-manifest.mjs --check` 通过，确认主日志 145 行 / 15 条记录且无残留死链（当前环境未安装 `node_modules`，未执行 `npm test` / `npm run build`）。

### 2026-12-17 11:15（UTC+8） · 全量审计发现 F-01/F-02 修复：合并结合律与今日温故提示

- **F-01 合并结合律**：[mergeCore.ts](../src/lib/merge/mergeCore.ts) 中带 `restoredRunIds` 的恢复快照改为同名卷内容的权威版本（多次恢复取较新恢复时间独占、同时刻才字段级合并；无标记副本不并入已恢复卷），消除删除墓碑夹在两次恢复之间时二元合并对合并顺序的依赖；[mergeAlgebra.test.ts](../src/__tests__/mergeAlgebra.test.ts) 补最小复现、恢复胜者规则与 120 组随机三元组回归。
- **F-02 今日温故提示与文案**：[adaptive.ts](../src/lib/adaptive.ts) 新增 `adaptiveReviewEmptyHint`，[HomeView.tsx](../src/components/HomeView.tsx) 与 [LearningHeroCard.tsx](../src/components/home/LearningHeroCard.tsx) 在 0 题时显示可见原因（先练一组 / 冷却中 / 暂无到期）；[README.md](../README.md) 移除未实现的「覆盖优先配额」，按薄弱/到期的 6:4 实际配额与「不掺入未练考点」准确描述。
- **验证**：独立复核脚本 51/51 通过（原 2 项 F-01 失败转绿；同源内容随机 300 组有/无恢复标记均 0 内容级偏差）；`npm test`（46 文件 / 516 用例）、`test:coverage`、`lint`、`format:check`、`version:check`、`build` 与 `perf:check` 全绿。

### 2026-12-16 13:03（UTC+8） · UI/交互审核 P1–P3 全量修复

- **P1 阻断项**：移动端首页除「按讲义出题」外将 Hero 折叠为两行进度条，切页签时把页签条带回视野；讲义按页码定位时连同小节标题完整滚入视野；全局隐藏 WebKit 原生搜索清除按钮，消除搜索框双「×」。
- **P2 体验与一致性**：Hero 去掉重复覆盖率并统一「正确率」；案例顶栏提高不透明度并释放标题宽度；结算页窄屏保留「复盘」文字；记录页统一「正确率 / 60% 达标率」并去除重复统计；单次记录走势改为摘要条；规范表与小节导航增加渐隐/滑动提示、首列 ≥128px；小节胶囊粗指针 40px、计数徽标 ≥11px；桌面答题卡不再拉伸、快捷键收进「?」弹层；讲义多选补提示与浮条留白；设置页术语与导出分组；修复 axe 标题跳级、双 banner、重名 region 与空表头。
- **P3 细节**：修正「一键重练错题」错字、空数据文案、展开学习数据后的摘要重复、弱化「放弃草稿」、收敛「规范表抽背」按钮宽度、失效记录页纳入应用外壳并补充原因与返回入口。
- **验证**：`format:check`、`lint`、`typecheck`、`npm test`（46 文件 / 511 用例）、`build` 与 Chromium E2E 32/32 通过；axe 在明暗双主题 × 首页/记录/设置/讲义/抽背/结算/失效页/刷题复测 0 违规。

### 2026-12-15 21:59（UTC+8） · 移除「错题笔记」页签角标

- **UI 清理**：移除 [HomeView.tsx](../src/components/HomeView.tsx)、[home.css](../src/styles/home.css) 与 [responsive.css](../src/styles/responsive.css) 中「错题笔记」分段按钮上的 `.tabCountBadge` 错题数量角标及样式，解决 440px 移动端压字遮挡与多处重复计数突兀问题（保留底部错题本内精细计数）。
- **回归守卫与验证**：[uiReviewFixes.test.ts](../src/__tests__/uiReviewFixes.test.ts) 新增回归断言防止角标回退；`format:check`、`lint`、`npm test`（46 文件 / 511 用例）与 `build`（首屏 gzip `86.8 KiB`）全绿。

### 2026-12-15 19:59（UTC+8） · 审计遗留修复：CRDT 代数、E2E 稳定性、AI 回执绑定与明文导出提示

- **CRDT 合并代数**：旧版草稿仅按真实变更冻结派生时间戳，清理无对应记录的孤立恢复标记，同 ID 结算冲突改为确定性胜者并仅合并复盘类可变字段；新增随机性质回归覆盖交换律/结合律/幂等性及备份恢复、云清除幂等。
- **E2E 门禁稳定**：自动同步用例先等待启动同步完成，再以解密后的远端 `currentIndex`/作答草稿断言，消除精确 PUT 次数竞争；axe 扫描前统一滚回顶部并等待过渡帧，消除 WebKit sticky 吸顶栏遮挡误报。
- **AI 判分回执绑定与导出提示**：主观题判分 Prompt、JSON 模板、解析与回填四层强制校验本轮 `runId` 与每题 `answerDigest`，拦截旧轮次、重练同题或改作答后的旧回执；设置页明示本地 JSON/Markdown 导出为明文，澄清云同步加密仅保护上传数据。
- **验证**：`format:check`、`lint`、`typecheck`、`data:check`、`version:check`、`test:coverage`（46 文件 / 510 用例，`86.39% / 77.39% / 89.95% / 89.79%`）、`build` 与 `npm audit` 全绿；Chromium + WebKit E2E 64/64 通过，自动同步 Chromium 3 连跑与首页 WebKit 2 连跑稳定。

### 2026-12-15 14:02（UTC+8） · 重练防剧透与成绩口径统一

- 核对或交卷后才显示历史笔记，错题列表隐藏自由文本，笔记题仍可查阅。首次答对进入巩固，间隔至少 24 小时再次答对才标为掌握。
- 按原始分值判定达标，待评卷暂不纳入综合得分率与走势，单轮标出待评分值。主观题区分部分得分与零分。
- 501 项单测和生产构建通过，新增 440px 重练刷新与笔记回显回归。

### 2026-12-15 13:45（UTC+8） · 修复审计发现的四项 P1

- 清除范围随确认版本持久化，重连和冲突重试时保留其他设备新增及更新的记录。
- 修复放弃标记吞掉恢复草稿、普通备份丢失归档恢复时间的问题。主观题不同作答分开显示，避免串分。
- 新增 9 项回归，497 项单测、生产构建与审计脚本回读通过，推送前复验首屏 gzip 86.7 KiB。

### 2026-12-15 13:18（UTC+8） · v1.21.1 学习流程与数据可靠性审计

- 新增阶段性审计报告与离线复现脚本（已于 2026-12-18 清理），记录跨端清除、草稿恢复、归档换机及主观评分错配等风险，未改业务逻辑。
- 488 项单测及构建通过，复核 27,488 种选项组合与 3,000 份模拟卷，停服后验证跨科讲义和草稿恢复。

### 2026-12-14 21:22（UTC+8） · Wave 3 Service Worker 完整性加固、Node 24 CI 升级与端到端守护

- **Service Worker 64 位完整性与自愈**：[vite.config.ts](../vite.config.ts) 与 [sw.js](../public/sw.js) 将 App Shell、数据包与媒体哈希全部升级为完整 64 位 SHA-256（保留 12 位桶戳与 `manifest.json` 摘要兼容），新增规范路径解码与 `.html`/`.css`/`.js`/`.json`/`.webmanifest`/图片全类型 MIME fail-closed 校验；跨版本数据戳失配返回 `409` + `X-LearnLoop-Stamp-Mismatch: 1`，由 [packCache.ts](../src/lib/packCache.ts) 自动单次无戳 `reload` 自愈；[theme-init.js](../public/theme-init.js) 与 [frame-blocker.css](../public/frame-blocker.css) 加固 iframe 异常检测、隐藏并 `inert` `#app` 且补齐深色模式样式。
- **Node 24 CI、ESLint 收口与脚本校验**：[deploy.yml](../.github/workflows/deploy.yml) 与 [auto-version.yml](../.github/workflows/auto-version.yml) 将 7 项 GitHub Actions 全部升级并固定为 Node 24 兼容 40 位 SHA；[eslint.config.js](../eslint.config.js) 将 `no-undef: 'off'` 收窄至 TypeScript 文件并为 `theme-init.js`/`scripts/*.mjs` 补齐显式全局；[packValidator.mjs](../scripts/lib/packValidator.mjs)、[sync-manifest.mjs](../scripts/sync-manifest.mjs)、[check-performance-budget.mjs](../scripts/check-performance-budget.mjs) 与 [bump-version.mjs](../scripts/bump-version.mjs) 补齐简答要点分值和、正整数 ID、重复科目/讲义节号、外链过滤及 `--set` 缺参校验。
- **文档同步与端到端守护**：更新 [README.md](../README.md) 与 [SECURITY.md](./SECURITY.md) 安全基线；补齐 [sw.test.ts](../src/__tests__/sw.test.ts)、[packLoader.test.ts](../src/__tests__/packLoader.test.ts)、[storage.test.ts](../src/__tests__/storage.test.ts) 单测，并在 [theme-a11y.spec.ts](../e2e/theme-a11y.spec.ts) 与 [practice-lecture.spec.ts](../e2e/practice-lecture.spec.ts) 新增 `440×800` 冷启、`820×1180` 平板吸顶、`prefers-contrast: more` 及「精练 15/30 题」+ 练习内讲义抽屉 2 条 E2E 回归。
- **验证**：`format:check`、`lint`、`typecheck`、`data:check`、`version:check`、`test:coverage`（43 文件 / 488 用例，`85.80% / 75.85% / 89.85% / 89.31%`）与 `build`（首屏 gzip `86.2 KiB`、离线负载 `6.25 MiB`）全绿；首轮 CI 回归修正 [practice-lecture.spec.ts](../e2e/practice-lecture.spec.ts) 用例 24 按固定索引遍历单开手风琴章节以稳定触发「精练 15/30 题」。

### 2026-12-14 16:28（UTC+8） · Wave 2 离线体验、备考实操链路、云同步与存储加固

- **离线体验与 iOS 适配**：[swRegister.ts](../src/lib/swRegister.ts) 刷题途中延迟 `controllerchange` 刷新并在手动更新/离线预缓存时保护状态；[SwMediaCacheSection.tsx](../src/components/settings/SwMediaCacheSection.tsx) 与 [LocalBackupCacheCard.tsx](../src/components/settings/LocalBackupCacheCard.tsx) 新增「一键准备全量离线」与非独立 iOS Safari 7 天缓存提醒；[OfflineSafeImage.tsx](../src/components/OfflineSafeImage.tsx) 为配图提供离线失败重试，[clipboard.ts](../src/lib/clipboard.ts) 兼容 iOS Safari `ClipboardItem` Promise 复制。
- **备考实操与内容消毒**：核对前隐藏规范提示详情防剧透，[scoring.ts](../src/lib/scoring.ts) 去除解析重复参考答案；[exportNotes.ts](../src/lib/exportNotes.ts) 补齐案例背景分组头、HTML/远端图/危险链接消毒与多行错因引用块；[aiGradeImport.ts](../src/lib/aiGradeImport.ts) 容错清洗注释/尾逗号/智能引号/数字串、忽略模板块并设 50 条错误上限；[tableMask.ts](../src/lib/tableMask.ts) 跳过型号前缀（`DN100`/`C30`）与规范年份后缀；补齐章节按 `canonicalId` 去重与「精练 15/30 题」、记住上次科目、跨科按需加载、超限时 `超时 +MM:SS`、案例滚动位保持及练习态隐藏讲义出题按钮。
- **云同步、存储与无障碍**：[transport.ts](../src/lib/githubSync/transport.ts)/[errors.ts](../src/lib/githubSync/errors.ts) 支持 PAT 空白裁切与 `408`/`502`/`503`/`504` 重试；[progressSanitize.ts](../src/lib/progressSanitize.ts) 将 `starredTables` 上限扩至 5,000 并记录 `droppedMeta`，限制主观作答 50,000 字，修正归档重导计数与备份旧笔记统计；[main.tsx](../src/main.tsx)/[ErrorBoundary.tsx](../src/components/ErrorBoundary.tsx) 友好处理 chunk 加载失败；[ImageLightbox.tsx](../src/components/ImageLightbox.tsx)/[useFocusTrap.ts](../src/hooks/useFocusTrap.ts)/[PracticeSidePane.tsx](../src/components/practice/PracticeSidePane.tsx) 补齐 Portal `#app` `inert`/`aria-hidden` 隔离与桌面浮层侧栏焦点陷阱。
- **验证**：新增 21 项单元与组件回归测试并补充 `githubSync.test.ts` 15s 超时保护；`format:check`、`lint`、`npm test`（43 文件 / 485 用例）与 `build`（首屏 gzip `85.9 KiB`、离线负载 `6.25 MiB`）全绿。

### 2026-12-14 15:44（UTC+8） · Wave 1 全量审计修复：P0/P1 核心状态、CRDT/自适应与移动端样式级联

- **状态、防抖与 CRDT 一致性**：修正 [PracticeView.tsx](../src/components/PracticeView.tsx) 与 `useDebouncedNote`/`useDebouncedTextAnswer` 切题/同 tick 回退竞态；重写 [storageWriteQueue.ts](../src/lib/storageWriteQueue.ts) 镜像缓存序列化消除跨标签 TOCTOU；规范化 `mistakeAnnotation.reasons` 排序、清理空 `rubricScores`（同步至 CRDT 与历史归档指纹），并让复盘补记与 `[AI评语]` 持续回写至 `progress.questionNotes`。
- **出题策略、判分与自适应调度**：仿真模考默认强制 `exam` 模式，[scoring.ts](../src/lib/scoring.ts) 补齐低分多选保护及主观题 `>=60%` 达标语义（`resolveEffectiveSubjectiveOutcome`，保持存档 schema 不变），[WrongBankTab.tsx](../src/components/home/WrongBankTab.tsx) 简答题欠分改标「待提分」，[adaptive.ts](../src/lib/adaptive.ts) 修正无近期失误时的少选回退 off-by-1。
- **样式级联与题库勘误**：重排 `practice`/`table-drill`/`responsive`/`home` 媒体查询至 `767px -> 440px` 顺序、使用 `:where()` 与复合选择器降低权重，补齐 `prefers-contrast: more`、`drawerBackdrop`/`lightbox` 回退、`history.css` 打印去 `!important` 及 `AiGradeImportModal` 样式导入；修正实务 Q903077 `Br级→B1级` 与讲义 `粉尘尘→粉尘` 错字并同步 `manifest.json`。
- **验证**：新增 7 组单元测试与样式结构守护；`format:check`、`lint`、`typecheck`、`data:check`、`npm test`（43 文件 / 464 用例）与 `build`（首屏 gzip `83.7 KiB`、离线负载 `6.25 MiB`）全绿。

### 2026-12-13 10:08（UTC+8） · 全站性能优化：SW 省流量门控、热路径减负与首屏/离线包瘦身

- **离线门控与零拷贝优化**：新增 [networkPolicy.ts](../src/lib/networkPolicy.ts) 统一省流量/蜂窝/移动无连接信息门控，[sw.js](../public/sw.js) 与 [useSubjectPacks.ts](../src/hooks/useSubjectPacks.ts) 延迟非关键预缓存并在设置页提供手动缓存入口；[vite.config.ts](../vite.config.ts) 构建期清空讲义结构化表格冗余 `blk.text`（JSON 数据包 `4.80 → 4.33 MiB`），[sw.js](../public/sw.js) 与 [packCache.ts](../src/lib/packCache.ts) 为纯 LF 与 SHA 校验补齐零拷贝快路径。
- **交互与渲染热路径**：新增 [useDebouncedTextAnswer.ts](../src/hooks/useDebouncedTextAnswer.ts) 为主观题作答提供 350ms 防抖与切题/切后台刷盘；[storageWriteQueue.ts](../src/lib/storageWriteQueue.ts) 增加内存镜像缓存避免重复反序列化；[MistakeAnnotationPanel.tsx](../src/components/practice/MistakeAnnotationPanel.tsx) 仅在失焦/保存时回写 trim 以防光标跳动；[PracticeContext.tsx](../src/components/practice/PracticeContext.tsx) 拆分笔记上下文并记忆化头部/题卡；[App.tsx](../src/App.tsx)、[useHomeDashboard.ts](../src/components/home/useHomeDashboard.ts)、[adaptive.ts](../src/lib/adaptive.ts) 与 [crdtRuns.ts](../src/lib/merge/crdtRuns.ts) 消除二次渲染及重复计算。
- **首屏拆包与复用收口**：拆出 [syncCredentials.ts](../src/lib/syncCredentials.ts)、[runEligibility.ts](../src/lib/runEligibility.ts)、[abandonRun.ts](../src/lib/merge/abandonRun.ts)、[storageRecovery.ts](../src/lib/storageRecovery.ts) 与 [shell-overlays.css](../src/styles/shell-overlays.css)，并按视图懒加载样式表，使首屏 gzip 由 `89.8 KiB` 降至 `83.5 KiB`（离线缓存 `6.71 → 6.25 MiB`）；统一复用 [dateTime.ts](../src/lib/dateTime.ts) 与 `loadVerifiedJsonPack`。
- **验证**：补充 [sw.test.ts](../src/__tests__/sw.test.ts)、[swRegister.test.ts](../src/__tests__/swRegister.test.ts)、[appHooks.test.ts](../src/__tests__/appHooks.test.ts)、[packLoader.test.ts](../src/__tests__/packLoader.test.ts)、[merge.test.ts](../src/__tests__/merge.test.ts) 与 [uiComponents.test.ts](../src/__tests__/uiComponents.test.ts) 回归测试；`format:check`、`lint`、`typecheck`、`test:coverage`（43 文件 / 457 用例，`85.27% / 74.89% / 89.11% / 88.72%`）与 `build`（`data:check` + `perf:check`）全绿。

### 2026-12-12 14:10（UTC+8） · 全量审计 10 项修复：SW/主题/自适应缺陷、构建期 JSON 压缩、热路径与严格 CSP

- **逻辑与体验修复**：[swRegister.ts](../src/lib/swRegister.ts) `isSameStatus` 补齐 `updateError` 比较；[useHomeDashboard.ts](../src/components/home/useHomeDashboard.ts) 随 `settledRuns` 刷新 `adaptiveNowMs` 并收窄 `buildYearSummaries` 依赖；[theme-init.js](../public/theme-init.js) 仅读取旧版主题而不提前删除 `learnloop:settings-v1`，避免非主题配置在 `loadSettings()` 迁移前丢失；[sw.js](../public/sw.js) `activate` 后台预缓存按省流量/蜂窝网络条件门控。
- **体积与运行时性能**：[vite.config.ts](../vite.config.ts) `closeBundle` 新增 `minifyDistDataFiles` 压缩 `dist/data/*.json`（减少约 2.63 MB 离线缓存体积）并重算 `manifest.json` 摘要；[storageWriteQueue.ts](../src/lib/storageWriteQueue.ts) 消除重复 `localStorage` 反序列化；[controller.ts](../src/features/cloudSync/controller.ts) 与 [fingerprint.ts](../src/lib/merge/fingerprint.ts) 增加首同步短路与 `WeakMap<SettledRun, string>` 记忆化；`CaseMaterialPane`、`SubjectiveAnswerCard`、`SubjectiveRubricPanel` 及 `practice-case.css` 改为案例题按需懒加载。
- **安全与样式收口**：[index.html](../index.html) 移除 `style-src 'unsafe-inline'` 并外置 [frame-blocker.css](../public/frame-blocker.css)（纳入 SW App Shell）；清理 `tokens.css` / `responsive.css` 4 个未使用玻璃变量并用 `--z-pane-backdrop` / `--z-pane-overlay` 替代硬编码层级；同步补齐 `swRegister.test.ts`、`sw.test.ts` 与 `storage.test.ts` 回归守护。
- **验证**：`npm test`（43 文件 / 452 用例）、`test:coverage`（86.08/75.78/90.14/89.66）、`build`（首屏 gzip 89.8 / 100 KiB，离线负载 6.71 / 11 MiB）、Lint 与格式检查全绿；440×956 生产预览无 CSP 拒绝，构建期题库摘要重算一致。

## 已知边界与后续待办

- **待用户手工清理或实机验证**：
  - [x] 已删除并重建干净的孤儿 `sync` 分支（`sync@0e9fc83`，不含旧明文提交）；如历史曾使用过旧 Fine-grained PAT，请在 GitHub 手动轮换生成新 PAT。
  - [x] iPhone 实机 Safari「添加到主屏幕」后的首次离线冷启动、新品牌图标展示、软键盘弹出与剪贴板复制手感确认。
  - [x] 填入 Fine-grained PAT 与 ≥8 位加密口令后，在 iPhone 与 Windows 间完成一次端到端 AES-256-GCM 双向合并同步验证。
- **后续可按需扩展（保持极简，用得到再做）**：
  - [x] 已补齐原卷 68 张题图与解析配图，并完成全部 7 道历史隔离题核查校订与解除隔离（两科 1,200 题全部 100% 进入可出题学习池，0 隔离）；后续若有题库勘误，更新对应 JSON 与 `manifest.json` 的 `sha` 即可，前端与 [data.test.ts](../src/__tests__/data.test.ts) 会自动核验。
  - [x] 已引入《消防安全案例分析》（`fire_case`，2021–2026 真题 247 题 + 12 张附图）及配套 2026 教材精讲班 62 讲离线讲义包；后续如需扩展注安等其他科目，按 `manifest.json` 科目包格式增量挂载即可。
