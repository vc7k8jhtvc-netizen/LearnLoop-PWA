# LearnLoop-PWA 开发日志

记录项目基线、关键架构决策、每次迭代变更与后续待办，方便跨会话继续开发。日期与时间统一使用北京时间（UTC+8）。

---

## 当前基线（截至 2026-12-14）

| 项目 | 当前状态 |
| --- | --- |
| 应用版本 | `v1.21.1`（[package.json](../package.json)） |
| 仓库与部署 | `vc7k8jhtvc-netizen/LearnLoop-PWA`（Public），GitHub Pages 线上地址：`https://vc7k8jhtvc-netizen.github.io/LearnLoop-PWA/` |
| 分支结构 | `main`（前端源码 + 静态题库 + 自动部署）；`sync`（已重建干净孤儿分支 `0e9fc83`，仅存客户端加密后的 `progress.json`，写同步不触发 Pages 重建） |
| 技术栈 | TypeScript + Vite 6 + Preact 10 + 原生 CSS + IndexedDB + Web Crypto API + Service Worker + ESLint 10 + Vitest 4 + Playwright + axe-core |
| 本地进度持久化 | [useProgressPersistence.ts](../src/hooks/useProgressPersistence.ts) 统一处理本地写入、跨标签页采纳和退出镜像，由 [storage.ts](../src/lib/storage.ts) 合并 IndexedDB 和退出镜像 |
| 题库基线 | 一级注册消防工程师 **2021–2026 真题**（共 1,447 题，全部 0 题隔离、80 张全量 WebP 配图共 `1.91 MB`、190 条题库复核提示）与 **2026 教材精讲班全三科离线讲义包**（269 讲、890 张结构化表格、732 道随堂例题）：<br>• `fire_technical`：600 题（**600 可出题，0 题隔离**；含 3 张题干图与 27 张解析配图（`.webp`）存放在 `public/data/images/fire_technical/`；`sha: 995d84401bd0`；58 条规范复核提示），135 个讲义考点（119 讲 2026 教材精讲班 + 16 个真题补充考点，含 5 个纯讲义考点；配套 `fire_technical_lectures.json` `lectureSha: 09457c8f0039`，含 390 张表格与 295 道例题）<br>• `fire_comprehensive`：600 题（**600 可出题，0 题隔离**；含 38 张解析配图（`.webp`）覆盖 35 题存放在 `public/data/images/fire_comprehensive/`；`sha: ce45896a5e19`；85 条规范复核提示），97 个讲义考点（88 讲 2026 教材精讲班 + 9 个真题补充考点，含 4 个纯讲义考点；配套 `fire_comprehensive_lectures.json` `lectureSha: 95e3f41c53e4`，含 221 张表格与 341 道例题）<br>• `fire_case`：247 题（**247 可出题，0 题隔离**；36 个案例背景、139 不定项 + 108 主观简答，每年满分 120 分，12 张核验案例附图（`.webp`）存放在 `public/data/images/fire_case/`；47 条已对照 2027 年考试口径复核的 `verification_pending` 提示；`sha: 9225017848e3`），62 个讲义考点（62 讲 2026 教材精讲班，含 12 个纯讲义考点；配套 `fire_case_lectures.json` `lectureSha: 467bf5c38634`，含 279 张表格与 96 道例题、63 处原题双向关联） |
| 核心源码与配置 | `src/`：组件、Hooks、`features/` 功能模块、业务逻辑与样式；`public/`：静态题库、离线讲义/题图、主题初始化与 Service Worker；`scripts/`：题库、讲义、原子写入、版本与离线性能预算脚本；`.github/workflows/`：自动版本与 Pages 发布 |
| 自动化测试 | Vitest：`src/__tests__/` 下 43 个测试文件、488 项用例（覆盖 `src/lib/`、`src/hooks/` 与 `src/features/`，门禁 80/65/80/85）；Playwright + axe-core：`e2e/` 5 个领域 spec 共 31 条端到端回归，由 GitHub Actions 双端并行矩阵覆盖 Chromium 与 WebKit（62 项） |
| 协作规则 | [AGENTS.md](../AGENTS.md)：自动维护轻量开发日志与滚动归档；本地提交前运行 `npm test` 后执行 `npm run build`；全量 Chromium、WebKit 与 axe-core 门禁交由 GitHub Actions CI |

---

## 关键架构决策（后续改动请保持一致）

1. **纯静态离线优先与无后端 AI 复盘**：不引入独立后端服务或数据库，所有刷题、草稿、主观自评与笔记均在本地浏览器完成；AI 复盘统一采用「一键复制结构化 Markdown」解耦，并支持案例主观题判分 JSON 离线回填（[aiGradeImport.ts](../src/lib/aiGradeImport.ts)）。
2. **数据预扁平化、LF 归一化、按科优先加载与独立讲义包懒加载**：题库（`public/data/*.json`）与配套 2026 讲义包（`*_lectures.json`）均由 `manifest.json` 索引并以 [.gitattributes](../.gitattributes) 强制 LF 行尾；[sync-manifest.mjs](../scripts/sync-manifest.mjs) 与 [packLoader.ts](../src/lib/packLoader.ts) 联合执行 CRLF→LF 12 位 SHA-256 核验、跨科唯一性、配图路径统一严格白名单（`isSafeDataImagePath`：仅 `data/images/` 下图片扩展名）、结构化表格几何与 `linkedQuestionId`↔`lectureRef` 双向关联校验。首屏仅加载 `manifest.json` 与当前科目题库，其余科目于 SW 就绪后空闲后台预取，讲义包与图片缓存按需懒加载。
3. **客户端端到端加密、凭证隔离与严格 CSP**：云同步通过 [crypto.ts](../src/lib/crypto.ts) 使用 **PBKDF2-HMAC-SHA256（600,000 次迭代）+ AES-256-GCM**（`v2` 自动启用 Gzip+AAD 绑定，缺失原生流解压的老版本 Safari 由 [gunzip.ts](../src/lib/gunzip.ts) 兜底），全入口统一口令 trim + ≥8 位校验并默认拒绝远端明文合并；GitHub PAT 与同步口令仅存 IndexedDB 专属键 `sync-creds-v1`，严禁入 `localStorage` 与备份，并由 [SECURITY.md](./SECURITY.md) 明确同源脚本、恶意扩展、本机 Profile 与 GitHub Pages 无法配置 `frame-ancestors` 的残余风险；首屏脚本检测 iframe 并在应用挂载前阻断交互；重载的同步传输/调度/加密代码集中至 `src/features/cloudSync/`，仅在有效凭证或待清除操作时动态加载；[index.html](../index.html) 启用严格 CSP（外置 [theme-init.js](../public/theme-init.js)，限定 `connect-src 'self' https://api.github.com`）与 `no-referrer`。自动同步由 [useCloudSync.ts](../src/hooks/useCloudSync.ts) + [githubSync.ts](../src/lib/githubSync.ts) 协同 ETag/SHA 缓存、指数退避、24MB/16MB 载荷上限、[historyArchive.ts](../src/lib/historyArchive.ts) 归档及双端持久化 `PendingCloudClear` 驱动。
4. **本地耐久存储、跨标签页同步与两步安全恢复**：[storage.ts](../src/lib/storage.ts) 读取时合并 IndexedDB 与同重置代次 `localStorage` 退出镜像（`LocalSettings` 白名单落盘至 `learnloop:prefs-v1`）；[useProgressPersistence.ts](../src/hooks/useProgressPersistence.ts) 处理跨标签页采纳与退出刷盘；刷题笔记 350ms 防抖、错因补充 600ms 防抖并在切题/交卷/切后台时显式刷盘；顶层 [ErrorBoundary.tsx](../src/components/ErrorBoundary.tsx) 强制先导出快照（失败即中止）并二次确认后方可清空恢复。
5. **Apple Liquid Glass 外观、按路由懒加载 CSS 与全站无障碍断点**：采用「浮层/导航液态玻璃（指针高光经 `requestAnimationFrame` + 250ms `DOMRect` 缓存节流）+ 高遮罩实体阅读表面」双层结构与三态主题切换，全站达 WCAG 2.2 AA。主导航与刷题工作台采用 `960px` 主断点（`<768px` 底部 `TabBar`、`1200px` 案例三栏、`44px` 粗指针热区），[practice.css](../src/styles/practice.css)、[lecture.css](../src/styles/lecture.css) 与 [settings.css](../src/styles/settings.css) 拆分为独立按视图懒加载模块且各自自包含响应式及回退规则、零 `@layer` 兼容 Safari 15.4+，[responsive.css](../src/styles/responsive.css) 置于首屏入口末尾，确认弹窗统一使用 `ActionDialog`。
6. **确定性可交换 CRDT 合并（`schemaVersion: 1 | 2`）与深度校验**：[merge.ts](../src/lib/merge.ts) 对客观/主观题草稿及结算流水（含 `SubjectiveGradeBundle`、`noteUpdatedAt`、`textAnswerUpdatedAt`、`restoredRunIds`、`starredQuestions`、`starredTables`、`reviewNote`、`mistakeAnnotation` 与 `settledRuns` 墓碑）执行确定性可交换 LWW 合并与键序无关指纹计算；[progressSanitize.ts](../src/lib/progressSanitize.ts) 校验分值/要点/题型一致并拦截原型污染键；显式备份导入走独立恢复路径以防历史墓碑吞没记录。
7. **三桶版本化 Service Worker 与平滑升级**：[vite.config.ts](../vite.config.ts) 注入 12 位桶版本戳与完整 64 位 SHA-256 摘要表（App Shell、数据包与 80 张题图），[sw.js](../public/sw.js) 分桶执行规范路径解码、全类型 MIME 与 64 位哈希 fail-closed 校验；跨版本数据戳失配返回 `409` + `X-LearnLoop-Stamp-Mismatch: 1` 由 [packCache.ts](../src/lib/packCache.ts) 单次 `reload` 自愈；[swRegister.ts](../src/lib/swRegister.ts) 跟踪多标签激活并向设置页暴露非打扰升级与真实离线媒体计数。
8. **判分规则、单调计时、知识点自适应与全科备考闭环**：[scoring.ts](../src/lib/scoring.ts) 覆盖单选、多选、案例不定项（少选 0.5 封顶 1.5）与主观简答三态要点自评；[usePracticeTimer.ts](../src/hooks/usePracticeTimer.ts) 基于单调时钟在切后台自动暂停；[adaptive.ts](../src/lib/adaptive.ts) 按主考点执行 1/3/7/14/30 天跨天变式验证（隔离题与待评分题不计入），[stats.ts](../src/lib/stats.ts) 与 [historyDiagnostics.ts](../src/lib/historyDiagnostics.ts) 保留单题巩固周期、走势图、分篇掌握度与 7 类错因画像；[tableDrill.ts](../src/lib/tableDrill.ts) 聚合讲义规范表支持数字挖空抽背与收藏。
9. **纯 Hash 路由、首页 Tab 顺序与模块边界**：采用纯 Hash 路由（`#/home`、`#/history`、`#/settings`、`#/practice/<runId>`）保护 `./data/*` 相对路径与子路径部署；首页学习方式固定为「按讲义出题」「历年真题」「错题笔记」「全库检索」（默认「按讲义出题」），自适应与跨年仿真模考位于学习进度卡；交卷前统一进入可逐题修改核对摘要；搜索、讲义与练习视图下沉至 `search/`、`lecture/` 与 `PracticeContext.tsx` 子模块。
10. **自动语义版本发布与双端并行 CI 门禁**：[bump-version.mjs](../scripts/bump-version.mjs) 与 [auto-version.yml](../.github/workflows/auto-version.yml) 依据 Conventional Commits 自动同步 `package.json`、`package-lock.json` 与本日志基线版本号（不创建 Git 标签）；[deploy.yml](../.github/workflows/deploy.yml) 经 `workflow_run` 检出同一次 release SHA 执行全依赖 Moderate `npm audit`、类型/Lint/格式/题库/版本检查、Vitest 覆盖率（80/65/80/85）、Vite 构建、离线体积预算、Chromium + WebKit 并行 Playwright + axe-core WCAG 2.2 AA 回归并部署 GitHub Pages，全部 Actions 固定至 Node 24 兼容的 40 位 SHA。

---

## 迭代记录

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

### 2026-12-11 17:02（UTC+8） · 440px 截图复核修正 7 处视觉与可访问性问题

- **首页与讲义**：[home.css](../src/styles/home.css) 让讲义篇标题相对视口吸顶并解除列表卡片裁切；440px 下隐藏重复页面标题、四个页签横排，使讲义列表进入首屏，[responsive.css](../src/styles/responsive.css) 同时将表单控件字号提升到 16px，阻止 iOS 聚焦自动放大。
- **答题与设置**：[shared-content.css](../src/styles/shared-content.css) 对齐笔记占位文字与横线格；[settings.css](../src/styles/settings.css) 移除主题选中项外光圈，[AppearancePreferencesCard.tsx](../src/components/settings/AppearancePreferencesCard.tsx) 将勾选项拆为标题与说明两行。
- **记录与深色首页**：[HistoryView.tsx](../src/components/HistoryView.tsx) 在完全无交卷记录时只保留单一空状态；[tokens.css](../src/styles/tokens.css) 提亮深色 Hero 梯度，与画布拉开层次。
- **验证**：新增 [uiReviewFixes.test.ts](../src/__tests__/uiReviewFixes.test.ts) 守护 7 处规则；`npm test`（43 文件 / 449 用例）与 `npm run build`（首屏 gzip 89.6 / 100 KiB）通过。

### 2026-12-11 16:25（UTC+8） · 全量审计收口：配图严格白名单、净化代码测试补强与小版本依赖升级

- **配图路径统一严格白名单**：[dataContract.mjs](../src/lib/dataContract.mjs) 新增 `isSafeDataImagePath`，[packLoader.ts](../src/lib/packLoader.ts) 加载阶段与 [packValidator.mjs](../scripts/lib/packValidator.mjs) 构建校验统一调用，5 个配图组件复用并删除两份重复本地实现；现有 80 张配图全部通过。
- **净化代码测试补强**：新增 [sanitizeHardening.test.ts](../src/__tests__/sanitizeHardening.test.ts)（72 用例），覆盖畸形/超限轮次、原型污染键、墓碑轮次复活与清空后时钟偏差；`validateRuns` / `restoreBackup` / `postClearPromote` 语句/分支覆盖率提升至 `80.7/76.8`、`89.3/82.7`、`95.7/84.8`。
- **小版本依赖升级**：`@playwright/test` 1.66.0、`prettier` 3.10.2、`typescript-eslint` 8.75.0、`@types/node` 22.20.8，`npm audit` 0 漏洞。
- **验证**：`format:check`、`lint`、`typecheck`、`test:coverage`（42 文件 / 446 用例，`86.07% / 75.81% / 90.08% / 89.66%`）、`npm test` 与 `build`（含性能预算）全部通过。

### 2026-12-11 13:20（UTC+8） · ISSUE #28 UI 审查 P0–P2 收口

- **P0 可见缺陷**：修正首页「待修错题」统计行宽度与分隔线裁切，为移动答题卡当前题/焦点描边预留安全内边距；顶栏、底栏与刷题底栏改为高不透明度表面，并补齐降低透明度模式实色回退。
- **P1 体验与语义**：新用户默认跟随系统主题；Toast 在移动端移至底栏上方、桌面端移至顶栏下方；移动刷题顶栏收为单行并把已答进度并入计时胶囊；交卷核对弹层改实体表面，桌面答题卡扩容、笔记可折叠、筛选改双字标签，讲次列表增加吸顶「篇」标题，学习记录无数据时改用中性态并隐藏无效指针；案例抽屉滚动区补键盘聚焦，快速重开讲义时重置退场计时器。
- **P2 与守护**：字号收敛为 5 档 token，主题预览/对比度/打印颜色收回 token，移动断点统一到 440px 基线，!important 从 34 处降至 14 处，缩短移动搜索占位；补充 ISSUE #28 全量 CSS/组件守护。
- **验证**：npm test（41 文件 / 374 用例）、npm run build、npm run lint、npm run format:check 及 Chromium 定向 3/3 回归均通过。

### 2026-12-11 09:15（UTC+8） · P1 轻量交互动效落地（微反馈、切题方向感与浮层退场）

- **刷题与挖空微反馈**：[practice.css](../src/styles/practice.css)、[shared-content.css](../src/styles/shared-content.css) 与 [table-drill.css](../src/styles/table-drill.css) 新增判对徽章轻弹（`optLetterPop`/`optMarkPop`）、判错克制微抖（`optWrongShake`）、表格挖空揭晓弹出（`clozeRevealPop`）及收藏/标疑图标弹簧回弹；[PracticeView.tsx](../src/components/PracticeView.tsx) 与 [QuestionReadingCard.tsx](../src/components/practice/QuestionReadingCard.tsx) 增加切题方向位移（`questionSlideNext`/`Prev`），解析区与章节手风琴补齐柔和展开。
- **浮层退场动画与无障碍兜底**：新增 [useExitTransition.ts](../src/hooks/useExitTransition.ts) 为 `ActionDialog`、`LectureDrawer`、`TableDrillDrawer` 及移动端答题卡抽屉补齐 `150ms` 退场动画，系统开启减少动态效果或非浏览器环境自动瞬关；保留 `dialogRise`/`sheetSlideUp`/`drawerSlideIn` 纯 `transform` 入场与零第三方依赖。
- **守护断言**：[uiPolish.test.ts](../src/__tests__/uiPolish.test.ts) 新增 P1 动效、CSS 变量与退场钩子守护用例。
- **CI 回归**：移除解析面板缩放，避免动画压缩 44px 触控目标；类型检查、ESLint、Prettier、373 项 Vitest、构建、性能预算、Chromium/WebKit E2E 与 axe 均通过，Pages 部署成功。

### 2026-12-10 16:42（UTC+8） · 学习记录汇总卡与仪表入场动效

- **汇总卡与仪表入场**：[history.css](../src/styles/history.css) 先以 48ms 间隔让四张汇总卡轻抬出现；[HistorySummaryDashboard.tsx](../src/components/history/HistorySummaryDashboard.tsx) 随后同步绘制两条得分弧线、端点与读数，达标状态和统计说明跟随当前进度更新。
- **无障碍与性能回归**：系统开启减少动态效果时保留完整静态数据；无新依赖、额外路由资源或 SVG 自动循环。
- **验证**：`npm test`（41 文件、372 项）、`npm run build`（题库检查、TypeScript、Vite 和性能预算）及 Prettier 格式检查通过。

### 2026-12-10 14:10（UTC+8） · 同步输入限流、媒体完整性与嵌入防护

- **同步响应限流**：GitHub API 响应改为带字节上限的流式读取，超限时取消响应流；补充超限中止回归测试。
- **离线媒体完整性**：构建逐文件注入媒体 SHA-256 摘要，Service Worker 预缓存与运行时读取均校验哈希和 MIME，异常响应不入缓存；补充损坏媒体与摘要生成测试。
- **嵌入阻断与同步覆盖率**：首屏识别 iframe、尝试顶层跳转并在受限时隐藏应用交互；扩充云同步 Hook 状态/生命周期测试，为 Hook 和控制器配置文件级覆盖率门槛。
- **验证**：npm test（41 文件 / 372 用例）、test:coverage（85.50% / 74.89% / 90.01% / 89.23%）、build、lint、format:check、version:check 通过，npm audit 0 漏洞。

### 2026-12-10 10:45（UTC+8） · 安全与离线性能门禁收口

- **开发工具链与依赖治理**：升级 [package.json](../package.json) 中 `@preact/preset-vite`、`vite-prerender-plugin@0.5.15` 与 Vite `6.4.6` 锁文件，并通过 `overrides.css-what=8.1.0` 关闭 Preact 预设传递的 5 个 Moderate 漏洞；`npm audit` 归零，并将 CI 全依赖门禁收紧至 Moderate；未新增运行时依赖。
- **安全模型落地**：[SECURITY.md](./SECURITY.md) 明确 PAT/同步口令仅存 IndexedDB 明文、浏览器 Profile/扩展/XSS、GitHub Pages 无法提供 `frame-ancestors` 响应头、明文备份和公开仓库元数据等残余风险；README 与同步安全说明同步链接。
- **构建与体积门禁**：[index.html](../index.html) 用 `vite-ignore` 保留首屏同步主题脚本并消除 Vite 警告；新增 [check-performance-budget.mjs](../scripts/check-performance-budget.mjs)，在 `npm run build` 与 CI 中校验首屏 gzip、题库、媒体、离线缓存和 dist 总预算。
- **验证**：`npm audit --audit-level=moderate` 0 漏洞；`npm test`（41 文件 / 368 用例）与 `npm run build`（`data:check`、TypeScript、Vite、`perf:check`）全绿。

### 2026-12-09 17:07（UTC+8） · 反义高亮重塑与全站 UI 视觉语义精修

- **视觉克制化**：[tokens.css](../src/styles/tokens.css) 补充明暗双态 `--seal-underline` 令牌，[shared-content.css](../src/styles/shared-content.css) 将 `.directionHighlight` 由荧光黄块（`--highlight-bg` + 左右 `padding/margin`）改为印泥红（`--seal`）加粗配细下划线，消除字距撑开与跨色系跳脱感。
- **匹配逻辑收紧**：[scoring.ts](../src/lib/scoring.ts) 的 `splitStemDirections` 收敛为仅在末尾设问分句匹配最后一次否定指向词，[QuestionStem.tsx](../src/components/QuestionStem.tsx) 与 [QuestionReadingCard.tsx](../src/components/practice/QuestionReadingCard.tsx) 在主观简答题上关闭反向选择高亮，消除全库背景叙述误伤与双处闪亮。
- **全站语义与观感打磨**：[practice.css](../src/styles/practice.css) 将选项排除态字母改为中性灰，消除与判错红串味；[tokens.css](../src/styles/tokens.css)、[shared-content.css](../src/styles/shared-content.css) 与 [practice-case.css](../src/styles/practice-case.css) 收口题图/案例附图 `--media-canvas` 并在深色模式轻柔降亮，主观题关键词命中改为正向浅绿且去撑开留白；[home.css](../src/styles/home.css) 与 [base.css](../src/styles/base.css) 将 Hero 降饱和为沉静墨蓝并收紧首屏标题占比；[settings.css](../src/styles/settings.css) 移动端吸顶导航改为不透明 `var(--surface)`，全站 `10–10.5px` 极小标签抬至 `11–11.5px`。
- **回归守卫与验证**：[scoring.test.ts](../src/__tests__/scoring.test.ts) 与 [uiPolish.test.ts](../src/__tests__/uiPolish.test.ts) 补齐分句匹配、背景防误伤与样式令牌守护断言；`npm run format:check`、`npm test`（41 文件 / 368 用例）与 `npm run build`（`data:check`、TypeScript 类型检查、Vite 构建）全绿。

### 2026-12-09 16:17（UTC+8） · 2027 消防规范审计提示回填与题库守卫

- **三科审计提示回填**：按 2027 年备考口径为 `fire_technical`、`fire_comprehensive`、`fire_case` 新增 154 条并修订 2 条 `verification_pending` 提示，覆盖规范废止/替代、条文编号调整、标准属性与认证目录变化、数值加严及少量答案/解析纠错；提示总数增至 190 条。
- **题库清单与回归守卫**：同步三科 12 位 `sha` 与 `manifest.json` 日期，题干总数/可出题数保持 600、600、247；更新案例提示计数与技术实务提示 ID 断言并统一 Prettier 换行，防止漏标、误标与格式门禁回退。
- **验证**：`npm run format:check`、`npm test`（41 文件 / 366 用例）与 `npm run build`（`data:check`、TypeScript 类型检查、Vite 构建）均通过；三科 `eligibleCount` 为 600/600/247，manifest SHA 校验全绿。

## 已知边界与后续待办

- **待用户手工清理或实机验证**：
  - [x] 已删除并重建干净的孤儿 `sync` 分支（`sync@0e9fc83`，不含旧明文提交）；如历史曾使用过旧 Fine-grained PAT，请在 GitHub 手动轮换生成新 PAT。
  - [x] iPhone 实机 Safari「添加到主屏幕」后的首次离线冷启动、新品牌图标展示、软键盘弹出与剪贴板复制手感确认。
  - [x] 填入 Fine-grained PAT 与 ≥8 位加密口令后，在 iPhone 与 Windows 间完成一次端到端 AES-256-GCM 双向合并同步验证。
- **后续可按需扩展（保持极简，用得到再做）**：
  - [x] 已补齐原卷 68 张题图与解析配图，并完成全部 7 道历史隔离题核查校订与解除隔离（两科 1,200 题全部 100% 进入可出题学习池，0 隔离）；后续若有题库勘误，更新对应 JSON 与 `manifest.json` 的 `sha` 即可，前端与 [data.test.ts](../src/__tests__/data.test.ts) 会自动核验。
  - [x] 已引入《消防安全案例分析》（`fire_case`，2021–2026 真题 247 题 + 12 张附图）及配套 2026 教材精讲班 62 讲离线讲义包；后续如需扩展注安等其他科目，按 `manifest.json` 科目包格式增量挂载即可。
