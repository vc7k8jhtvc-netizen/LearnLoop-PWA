# LearnLoop-PWA 开发日志

记录项目基线、关键架构决策、每次迭代变更与后续待办，方便跨会话继续开发。日期与时间统一使用北京时间（UTC+8）。

---

## 当前基线（截至 2026-12-08）

| 项目 | 当前状态 |
| --- | --- |
| 应用版本 | `v1.16.1`（[package.json](../package.json)） |
| 仓库与部署 | `vc7k8jhtvc-netizen/LearnLoop-PWA`（Public），GitHub Pages 线上地址：`https://vc7k8jhtvc-netizen.github.io/LearnLoop-PWA/` |
| 分支结构 | `main`（前端源码 + 静态题库 + 自动部署）；`sync`（已重建干净孤儿分支 `0e9fc83`，仅存客户端加密后的 `progress.json`，写同步不触发 Pages 重建） |
| 技术栈 | TypeScript + Vite 6 + Preact 10 + 原生 CSS + IndexedDB + Web Crypto API + Service Worker + ESLint 10 + Vitest 4 + Playwright + axe-core |
| 本地进度持久化 | [useProgressPersistence.ts](../src/hooks/useProgressPersistence.ts) 统一处理本地写入、跨标签页采纳和退出镜像，由 [storage.ts](../src/lib/storage.ts) 合并 IndexedDB 和退出镜像 |
| 题库基线 | 一级注册消防工程师 **2021–2026 真题**（共 1,447 题，全部 0 题隔离、80 张全量 WebP 配图共 `1.91 MB`）与 **2026 教材精讲班全三科离线讲义包**（269 讲、890 张结构化表格、732 道随堂例题）：<br>• `fire_technical`：600 题（**600 可出题，0 题隔离**；含 3 张题干图与 27 张解析配图（`.webp`）存放在 `public/data/images/fire_technical/`；`sha: 98c6f49a0018`），135 个讲义考点（119 讲 2026 教材精讲班 + 16 个真题补充考点，含 5 个纯讲义考点；配套 `fire_technical_lectures.json` `lectureSha: a3080a8f4f69`，含 390 张表格与 295 道例题）<br>• `fire_comprehensive`：600 题（**600 可出题，0 题隔离**；含 38 张解析配图（`.webp`）覆盖 35 题存放在 `public/data/images/fire_comprehensive/`；`sha: 14cc096b10f2`），97 个讲义考点（88 讲 2026 教材精讲班 + 9 个真题补充考点，含 4 个纯讲义考点；配套 `fire_comprehensive_lectures.json` `lectureSha: 95e3f41c53e4`，含 221 张表格与 341 道例题）<br>• `fire_case`：247 题（**247 可出题，0 题隔离**；36 个案例背景、139 不定项 + 108 主观简答，每年满分 120 分，12 张核验案例附图（`.webp`）存放在 `public/data/images/fire_case/`；15 条已对照现行规范复核的 `verification_pending` 提示；`sha: c3b82d89e63f`），62 个讲义考点（62 讲 2026 教材精讲班，含 12 个纯讲义考点；配套 `fire_case_lectures.json` `lectureSha: d016515aeb8d`，含 279 张表格与 96 道例题、63 处原题双向关联） |
| 核心源码与配置 | `src/`：组件、Hooks、`features/` 功能模块、业务逻辑与样式；`public/`：静态题库、离线讲义/题图、主题初始化与 Service Worker；`scripts/`：题库、讲义、原子写入与版本脚本；`.github/workflows/`：自动版本与 Pages 发布 |
| 自动化测试 | Vitest：`src/__tests__/` 下 41 个测试文件、362 项用例（覆盖 `src/lib/`、`src/hooks/` 与 `src/features/`，门禁 80/65/80/85）；Playwright + axe-core：`e2e/` 5 个领域 spec 共 27 条端到端回归，由 GitHub Actions 双端并行矩阵覆盖 Chromium 与 WebKit（54 项） |
| 协作规则 | [AGENTS.md](../AGENTS.md)：自动维护轻量开发日志与滚动归档；本地提交前运行 `npm test` 后执行 `npm run build`；全量 Chromium、WebKit 与 axe-core 门禁交由 GitHub Actions CI |

---

## 关键架构决策（后续改动请保持一致）

1. **纯静态离线优先与无后端 AI 复盘**：不引入独立后端服务或数据库，所有刷题、草稿、主观自评与笔记均在本地浏览器完成；AI 复盘统一采用「一键复制结构化 Markdown」解耦，并支持案例主观题判分 JSON 离线回填（[aiGradeImport.ts](../src/lib/aiGradeImport.ts)）。
2. **数据预扁平化、LF 归一化、按科优先加载与独立讲义包懒加载**：题库（`public/data/*.json`）与配套 2026 讲义包（`*_lectures.json`）均由 `manifest.json` 索引并以 [.gitattributes](../.gitattributes) 强制 LF 行尾；[sync-manifest.mjs](../scripts/sync-manifest.mjs) 与 [packLoader.ts](../src/lib/packLoader.ts) 联合执行 CRLF→LF 12 位 SHA-256 核验、跨科唯一性、图片相对路径安全检查、结构化表格几何与 `linkedQuestionId`↔`lectureRef` 双向关联校验。首屏仅加载 `manifest.json` 与当前科目题库，其余科目于 SW 就绪后空闲后台预取，讲义包与图片缓存按需懒加载。
3. **客户端端到端加密、凭证隔离与严格 CSP**：云同步通过 [crypto.ts](../src/lib/crypto.ts) 使用 **PBKDF2-HMAC-SHA256（600,000 次迭代）+ AES-256-GCM**（`v2` 自动启用 Gzip+AAD 绑定，缺失原生流解压的老版本 Safari 由 [gunzip.ts](../src/lib/gunzip.ts) 兜底），全入口统一口令 trim + ≥8 位校验并默认拒绝远端明文合并；GitHub PAT 与同步口令仅存 IndexedDB 专属键 `sync-creds-v1`，严禁入 `localStorage` 与备份；重载的同步传输/调度/加密代码集中至 `src/features/cloudSync/`，仅在有效凭证或待清除操作时动态加载；[index.html](../index.html) 启用严格 CSP（外置 [theme-init.js](../public/theme-init.js)，限定 `connect-src 'self' https://api.github.com`）与 `no-referrer`。自动同步由 [useCloudSync.ts](../src/hooks/useCloudSync.ts) + [githubSync.ts](../src/lib/githubSync.ts) 协同 ETag/SHA 缓存、指数退避、24MB/16MB 载荷上限、[historyArchive.ts](../src/lib/historyArchive.ts) 归档及双端持久化 `PendingCloudClear` 驱动。
4. **本地耐久存储、跨标签页同步与两步安全恢复**：[storage.ts](../src/lib/storage.ts) 读取时合并 IndexedDB 与同重置代次 `localStorage` 退出镜像（`LocalSettings` 白名单落盘至 `learnloop:prefs-v1`）；[useProgressPersistence.ts](../src/hooks/useProgressPersistence.ts) 处理跨标签页采纳与退出刷盘；刷题笔记 350ms 防抖、错因补充 600ms 防抖并在切题/交卷/切后台时显式刷盘；顶层 [ErrorBoundary.tsx](../src/components/ErrorBoundary.tsx) 强制先导出快照（失败即中止）并二次确认后方可清空恢复。
5. **Apple Liquid Glass 外观、按路由懒加载 CSS 与全站无障碍断点**：采用「浮层/导航液态玻璃（指针高光经 `requestAnimationFrame` + 250ms `DOMRect` 缓存节流）+ 高遮罩实体阅读表面」双层结构与三态主题切换，全站达 WCAG 2.2 AA。主导航与刷题工作台采用 `960px` 主断点（`<768px` 底部 `TabBar`、`1200px` 案例三栏、`44px` 粗指针热区），[practice.css](../src/styles/practice.css)、[lecture.css](../src/styles/lecture.css) 与 [settings.css](../src/styles/settings.css) 拆分为独立按视图懒加载模块且各自自包含响应式及回退规则、零 `@layer` 兼容 Safari 15.4+，[responsive.css](../src/styles/responsive.css) 置于首屏入口末尾，确认弹窗统一使用 `ActionDialog`。
6. **确定性可交换 CRDT 合并（`schemaVersion: 1 | 2`）与深度校验**：[merge.ts](../src/lib/merge.ts) 对客观/主观题草稿及结算流水（含 `SubjectiveGradeBundle`、`noteUpdatedAt`、`textAnswerUpdatedAt`、`restoredRunIds`、`starredQuestions`、`starredTables`、`reviewNote`、`mistakeAnnotation` 与 `settledRuns` 墓碑）执行确定性可交换 LWW 合并与键序无关指纹计算；[progressSanitize.ts](../src/lib/progressSanitize.ts) 校验分值/要点/题型一致并拦截原型污染键；显式备份导入走独立恢复路径以防历史墓碑吞没记录。
7. **三桶版本化 Service Worker 与平滑升级**：[vite.config.ts](../vite.config.ts) 注入 `__BUILD_STAMP__` / `__DATA_STAMP__` / `__MEDIA_STAMP__`，[sw.js](../public/sw.js) 将 App Shell（版本化原子 Cache-First）、数据包+讲义包（`Promise.allSettled` 预缓存 + 单任务去重）与 80 张题图/案例附图（后台空闲并发预缓存 + MIME 校验 + 200 条 FIFO 上限）彻底分桶；[swRegister.ts](../src/lib/swRegister.ts) 跟踪多标签激活并向设置页暴露非打扰升级与真实离线媒体计数。
8. **判分规则、单调计时、知识点自适应与全科备考闭环**：[scoring.ts](../src/lib/scoring.ts) 覆盖单选、多选、案例不定项（少选 0.5 封顶 1.5）与主观简答三态要点自评；[usePracticeTimer.ts](../src/hooks/usePracticeTimer.ts) 基于单调时钟在切后台自动暂停；[adaptive.ts](../src/lib/adaptive.ts) 按主考点执行 1/3/7/14/30 天跨天变式验证（隔离题与待评分题不计入），[stats.ts](../src/lib/stats.ts) 与 [historyDiagnostics.ts](../src/lib/historyDiagnostics.ts) 保留单题巩固周期、走势图、分篇掌握度与 7 类错因画像；[tableDrill.ts](../src/lib/tableDrill.ts) 聚合讲义规范表支持数字挖空抽背与收藏。
9. **纯 Hash 路由、首页 Tab 顺序与模块边界**：采用纯 Hash 路由（`#/home`、`#/history`、`#/settings`、`#/practice/<runId>`）保护 `./data/*` 相对路径与子路径部署；首页学习方式固定为「按讲义出题」「历年真题」「错题笔记」「全库检索」（默认「按讲义出题」），自适应与跨年仿真模考位于学习进度卡；交卷前统一进入可逐题修改核对摘要；搜索、讲义与练习视图下沉至 `search/`、`lecture/` 与 `PracticeContext.tsx` 子模块。
10. **自动语义版本发布与双端并行 CI 门禁**：[bump-version.mjs](../scripts/bump-version.mjs) 与 [auto-version.yml](../.github/workflows/auto-version.yml) 依据 Conventional Commits 自动同步 `package.json`、`package-lock.json` 与本日志基线版本号（不创建 Git 标签）；[deploy.yml](../.github/workflows/deploy.yml) 经 `workflow_run` 检出同一次 release SHA 执行分级 `npm audit`、类型/Lint/格式/题库/版本检查、Vitest 覆盖率（80/65/80/85）、Vite 构建、Chromium + WebKit 并行 Playwright + axe-core WCAG 2.2 AA 回归并部署 GitHub Pages，全部 Actions 固定至 40 位 SHA。

---

## 迭代记录

### 2026-12-08 10:09（UTC+8） · 移动端首页提效与知识目录分章折叠

- **首屏提效**：首页移动端隐藏 Hero 重复环图，将「学习数据」折叠为 44px 摘要条，并把筛选/排序收进「筛选」渐进面板；390×844 下首条知识记录由 y≈1101 提前至 y≈703，知识页高度由约 28,136px 收敛至约 2,542px。
- **长目录与吸附**：知识考点默认按章节手风琴浏览、首章展开，搜索或状态筛选时自动平铺结果并按每批 20 讲续载；学习范围 Tab 吸顶，长内容卡片改用稳定不透明表面，避免滚动中丢失范围与上下文。
- **响应式与可读性**：修正 1024px 科目标题末字换行、320px 科目元数据截断与移动排序控件 44px 触控高度；题干启用严格中文断行；新增开发态启动前注销残留 Service Worker、清理 `learnloop-pwa-*` Cache 的守卫，修复本地预览题库请求 HTTP 503，并补充对应单测。
- **验证**：`npm test`（41 文件 / 362 用例）与 `npm run build` 通过；Playwright + axe-core 抽查首页（含折叠/展开态）与移动练习页均零违规、320–1440px 无页面级横向溢出；首轮 CI 回归暴露的折叠面板入口、折叠章节讲义定位与云同步恢复竞态已修复，相关 Chromium/WebKit 定向用例通过。

### 2026-12-07 11:30（UTC+8） · 分阶段模块化拆分与首屏边界收口

- **阶段 1（首屏减负与路由/Tab 边界解耦）**：抽离无副作用 [payloadMetrics.ts](../src/lib/payloadMetrics.ts) 与 [historyArchiveOps.ts](../src/lib/historyArchiveOps.ts) 切断 `historyArchive → crypto` 首屏依赖，移除 [stats.ts](../src/lib/stats.ts) 对 `historyDiagnostics` 的历史兼容重导出并拆出按需加载的 [mockExamBuilder.ts](../src/lib/mockExamBuilder.ts)；[packLoader.ts](../src/lib/packLoader.ts) 拆出 [packCache.ts](../src/lib/packCache.ts) 与懒加载 [lecturePackLoader.ts](../src/lib/lecturePackLoader.ts)；[HomeView.tsx](../src/components/HomeView.tsx) 下沉 [useHomeDashboard.ts](../src/components/home/useHomeDashboard.ts) 与动态导入 [homeReviewExport.ts](../src/components/home/homeReviewExport.ts)；拆分独立自包含 [history.css](../src/styles/history.css)、[home-annual.css](../src/styles/home-annual.css)、[home-bank.css](../src/styles/home-bank.css) 与 [home-search.css](../src/styles/home-search.css)，首屏 `index-*.js` 由 `248.33 kB` 降至 `228.92 kB`（gzip `79.23 → 72.63 kB`），`index-*.css` 由 `78.02 kB` 降至 `68.13 kB`（gzip `14.89 → 13.49 kB`）。
- **阶段 2（核心业务库与进度 Hook 瘦身）**：保持原导出契约不变，按职责将 [progressSanitize.ts](../src/lib/progressSanitize.ts)、[merge.ts](../src/lib/merge.ts)、[githubSync.ts](../src/lib/githubSync.ts)、[search.ts](../src/lib/search.ts) 与 [historyDiagnostics.ts](../src/lib/historyDiagnostics.ts) 分别下沉至 `lib/{sanitize,merge,githubSync,search,historyDiagnostics}/` 子模块（[LectureDrawer.tsx](../src/components/LectureDrawer.tsx) 收窄仅依赖讲义检索），[storage.ts](../src/lib/storage.ts) 拆出 [storageWriteQueue.ts](../src/lib/storageWriteQueue.ts)，[usePracticeRunActions.ts](../src/hooks/progress/usePracticeRunActions.ts) 拆出 [activeRunMutations.ts](../src/hooks/progress/activeRunMutations.ts) 与 [useStarActions.ts](../src/hooks/progress/useStarActions.ts)；`format:check`、`lint`、`typecheck`、`build` 与 `test:coverage`（38 文件 / 356 用例，`84.81% / 74.42% / 88.74% / 88.51%`）全部通过。
- **阶段 3（大型视图/卡片、样式、脚本与测试拆分）**：[App.tsx](../src/App.tsx)（1,036→713 行）下沉 `components/app/` 4 组挂载/同步/SW/浮层模块；[PracticeView.tsx](../src/components/PracticeView.tsx) 拆出自动跳题、浮层热区与动态加载的 AI 复盘/批改模块（包体 `90.85 → 79.35 kB` / gzip `26.09 kB`）；设置/首页/诊断面板各拆出子卡片；[base.css](../src/styles/base.css) 与 [practice.css](../src/styles/practice.css) 拆出 [shared-content.css](../src/styles/shared-content.css) 与 [practice-case.css](../src/styles/practice-case.css)；[sync-manifest.mjs](../scripts/sync-manifest.mjs) 下沉至 `scripts/lib/packValidator.mjs`；[uiComponents.test.ts](../src/__tests__/uiComponents.test.ts)、[progressHooks.test.ts](../src/__tests__/progressHooks.test.ts) 与 [appHooks.test.ts](../src/__tests__/appHooks.test.ts) 取代原 1,474 行混合测试，并将 `useSubjectPacks` 异步重试等待加固为 `vi.waitFor` 消除并发 CI 微任务竞态。全量 `format:check`、`lint`、`typecheck`、`data:check`、`version:check`、`test:coverage`（40 文件 / 356 用例，`84.81% / 74.42% / 88.74% / 88.51%`）与 `build` 全绿。

### 2026-12-07 10:50（UTC+8） · 按功能拆分首屏核心模块与云同步运行时

- **云同步功能拆包**：新增 [features/cloudSync](../src/features/cloudSync/) 承载 `CloudSyncController`、调度器与浏览器生命周期，并把凭证校验/同步视觉元数据拆为轻量 [syncCredentials.ts](../src/lib/syncCredentials.ts) 与 [syncVisual.ts](../src/lib/syncVisual.ts)；[useCloudSync.ts](../src/hooks/useCloudSync.ts) 仅保留状态桥接，在有效凭证或待清除操作出现后才动态加载重载运行时。
- **首页与复盘按需加载**：[HomeView.tsx](../src/components/HomeView.tsx) 将历年真题、错题笔记改为功能级懒加载，AI 复盘模板/剪贴板逻辑改为点击时动态导入，避免非首屏功能进入主入口。
- **体积与验证**：主入口 `index-*.js` 由 `302.97 kB`（gzip `96.24 kB`）降至 `248.33 kB`（gzip `79.23 kB`，**-18.0%**）；`npm run test:coverage`（38 文件 / 356 用例，`84.76% / 74.42% / 88.34% / 88.48%`）、`npm run build`、`lint`、`format:check`、`typecheck` 与 `data:check` 全部通过。

### 2026-12-07 10:25（UTC+8） · 远端异常记录防静默覆盖、时间戳单调钳位补全与覆盖率盲区补齐

- **远端异常记录 fail-closed 保护**：在 [progressSanitize.ts](../src/lib/progressSanitize.ts) 与 [crypto.ts](../src/lib/crypto.ts) 新增 `countDroppedSanitizeEntries` 与 `decryptProgressWithReport`；[githubSync.ts](../src/lib/githubSync.ts) 在解密后检测到任何被丢弃记录时抛出不可自动重试的 `RemoteDroppedRecordsError`（同步与口令轮换均即时中止，零 `PUT` 且不污染缓存），明文预览同步提示异常条数。
- **单调时间戳钳位补全**：为 [useProgressMaintenanceActions.ts](../src/hooks/progress/useProgressMaintenanceActions.ts) 的 `handleUpdatePromptTemplate` 及 [usePracticeRunActions.ts](../src/hooks/progress/usePracticeRunActions.ts) 的 `handleToggleFlag`、`handleUpdateRunTimer`、`handleStartRun`、`handleSubmitRun` 补齐 `Math.max(now, prev + 1)` 与顶层 `updatedAt` 单调递增保护，防止同步快时钟记录后顺序编辑被倒退覆盖。
- **核心模块覆盖率盲区补齐与验证**：新增 [useProgressPersistenceHook.test.ts](../src/__tests__/useProgressPersistenceHook.test.ts) 并扩充 [crypto.test.ts](../src/__tests__/crypto.test.ts)、[githubSync.test.ts](../src/__tests__/githubSync.test.ts)、[progressPersistence.test.ts](../src/__tests__/progressPersistence.test.ts)、[componentsAndHooks.test.ts](../src/__tests__/componentsAndHooks.test.ts) 与 [swRegister.test.ts](../src/__tests__/swRegister.test.ts)；`useProgressPersistence.ts`（`13.33% -> 98.88%`）、`useSubjectPacks.ts`（`56.21% -> 79.88%`）、`mediaCacheStatus.ts`（`59.25% -> 100%`）显著提升，全量 `test:coverage`（37 文件 / 354 用例，`85.11% / 74.54% / 89.07% / 88.88%`）、`format:check`、`lint`、`typecheck`、`data:check`、`version:check` 与 `build` 全部通过。

### 2026-12-07 09:39（UTC+8） · 首屏 CSS 懒加载拆分、80 张配图 WebP 压缩、规范表收藏云同步与模块/测试加固（P1–P2）

- **首屏 CSS 拆分与玻璃态指针节流（P1-1 / P1-2）**：将 [practice.css](../src/styles/practice.css)、[lecture.css](../src/styles/lecture.css) 与 [settings.css](../src/styles/settings.css) 拆分为随路由/抽屉按需加载的自包含样式表（零 `@layer` 兼容 Safari 15.4+），首屏 `index-*.css` 由 `160.81 kB`（gzip `27.67 kB`）降至 `78.02 kB`（gzip `14.89 kB`，**-51.5%**）；[AppShellChrome.tsx](../src/components/AppShellChrome.tsx) 指针高光改用 `requestAnimationFrame` + 250ms `DOMRect` 缓存节流，[base.css](../src/styles/base.css) 补齐标准 `mask` 属性。
- **全量图片 WebP 压缩与规范表收藏云同步（P1-3 / P1-4）**：将 80 张 `.jpg` 题图与案例附图统一转为 `.webp`（`3,909,512 -> 2,006,782` 字节，**-48.7%** / `1.91 MB`），同步 [extract-fire-case.py](../scripts/extract-fire-case.py)、三科题库 JSON 与 [manifest.json](../public/data/manifest.json)（`98c6f49a0018` / `14cc096b10f2` / `c3b82d89e63f`）；在 [merge.ts](../src/lib/merge.ts) 与 [progressSanitize.ts](../src/lib/progressSanitize.ts) 将 `starredTables` 纳入 CRDT LWW 合并与清云保护，并由 `LocalSettings.starredTableIds` 一次性迁移。
- **模块拆分、零容忍 Lint 与扩展覆盖率验证（P2-1 / P2-2）**：按职责拆分 [storage.ts](../src/lib/storage.ts)（1,374→816 行，导出至 `storageSettings`/`storageBroadcast`/`storageCloudClear`）与 [useProgressActions.ts](../src/hooks/useProgressActions.ts)（1,249→48 行，下沉至 `hooks/progress/`）；ESLint 启用 `no-explicit-any: error`、`reportUnusedDisableDirectives: true` 与 `--max-warnings 0`；覆盖率范围扩至 `src/lib/**/*.ts` 与 `src/hooks/**/*.ts` 并新增零依赖 `miniDom` 组件/Hook 行为测试（[componentsAndHooks.test.ts](../src/__tests__/componentsAndHooks.test.ts)），全量 `test:coverage`（36 文件 / 344 用例，`83.09% / 73.13% / 86.48% / 86.86%`）、`data:check`、`version:check`、`lint`、`typecheck` 与 `build` 通过。

### 2026-12-06 23:08（UTC+8） · 光学液态玻璃（Enhanced Liquid Glass）全端升级

- **光学玻璃材质与指针高光**：在 [tokens.css](../src/styles/tokens.css)、[base.css](../src/styles/base.css)、[home.css](../src/styles/home.css) 与 [practice.css](../src/styles/practice.css) 引入增强光学校准通透度、曲面纵向镜面带、`135°` 光学倒角高光缘（`mask-composite: exclude`）及 [AppShellChrome.tsx](../src/components/AppShellChrome.tsx) / [PracticeHeaderBar.tsx](../src/components/practice/PracticeHeaderBar.tsx) 鼠标指针高光联动，阅读卡片继续保持高遮罩实体表面以满足 WCAG AA 对比度。
- **弹性液态滑动胶囊与无障碍回退**：为 [AppShellChrome.tsx](../src/components/AppShellChrome.tsx)（桌面横/竖栏、底部 TabBar 按压缩放）与 [HomeView.tsx](../src/components/HomeView.tsx)（科目与学习方式段控 `::after` 胶囊）统一装配 `--ease-spring` 弹簧滑动胶囊；[responsive.css](../src/styles/responsive.css) 完整适配悬停隔离、`prefers-reduced-transparency` / `prefers-contrast` / `prefers-reduced-motion` 及 `@supports not` 降级回退。
- **守护校验与构建**：[uiPolish.test.ts](../src/__tests__/uiPolish.test.ts) 新增第 13 项光学液态玻璃守护（零重复选择器与零未定义变量）；`format:check`、`lint`、`typecheck`、`version:check`、`test:coverage`（35 文件 / 326 用例，84.52%/75.19%/87.98%/88.26%）与 `build` 全部通过。

### 2026-12-06 20:14（UTC+8） · 首页学习工作台升级为同心双环 + 侧边可视化微仪表（方案 A）

- **双环英雄卡与微仪表升级**：[LearningHeroCard.tsx](../src/components/home/LearningHeroCard.tsx) 新增纯函数 `computeHeroTelemetry` 并在左侧渐变主卡搭载「外环题库覆盖 + 内环最近正确率 + 12 刻度表圈 + 图例胶囊」同心双活动环及草稿胶囊进度条；右侧液态玻璃面板升级为全库正误构成条、带 60% 及格标线的正确率进度条与错题占比/已清零状态条。
- **样式与验证**：[home.css](../src/styles/home.css) 与 [responsive.css](../src/styles/responsive.css) 同步适配移动窄屏与减少透明/动态偏好；[uiPolish.test.ts](../src/__tests__/uiPolish.test.ts) 新增 2 项守卫（12 用例），`format:check`、`lint`、`typecheck`、`version:check`、`test:coverage`（35 文件 / 325 用例，覆盖率 84.52%/75.19%/87.98%/88.26%）与 `build` 全部通过。

### 2026-12-06 19:50（UTC+8） · 学习记录顶部统计卡升级为可视化仪表盘

- **汇总指标与可视化仪表**：在 [historyDiagnostics.ts](../src/lib/historyDiagnostics.ts) 新增纯聚合函数 `buildHistorySummary`，并在 [HistorySummaryDashboard.tsx](../src/components/history/HistorySummaryDashboard.tsx) 替换原有纯数字卡：完成练习配备 8 轮节奏柱状条 + 60% 参考线、累计作答配备四色堆叠构成条、综合得分率与 60% 达标次数配备 220° 弧形刻度仪表盘（带 60% 及格标线与柔光弧轨），统一保持四卡同材质底色；[HistoryDiagnosticsPanel.tsx](../src/components/history/HistoryDiagnosticsPanel.tsx) 为得分率走势曲线补齐柔和品牌蓝面积渐变。
- **响应式与单测守护**：[settings.css](../src/styles/settings.css)（`>=1080px` 四列、`1080px` 以下 2×2）与 [responsive.css](../src/styles/responsive.css) 适配小屏间距与减少透明/动态回退；新增 [historySummary.test.ts](../src/__tests__/historySummary.test.ts)（4 用例）及 [uiPolish.test.ts](../src/__tests__/uiPolish.test.ts)（新增第 10 项守卫），`format:check`、`lint`、`typecheck`、`version:check`、`test:coverage`（35 文件 / 323 用例，覆盖率 84.52%/75.19%/87.98%/88.26%）与 `build` 全部通过。

### 2026-12-06 17:43（UTC+8） · 全站 UI 布局精修、桌面侧栏可发现性与 CSS 模块化治理（P1–P3）

- **首页与记录页视觉统一**：[HomeView.tsx](../src/components/HomeView.tsx) 与 [home.css](../src/styles/home.css) 将三科切换器改造为动态 `--subject-cols` 单行三列短名展示，扁平化 `.paperCard`、补齐 `.bankHeaderCard` 垂直 `gap`、统一 `.kpToolbar`/`.kpList` 立体卡片材质并修正 `.kpMetaChip.adaptive.due` 琥珀色语义；[settings.css](../src/styles/settings.css) 与 [responsive.css](../src/styles/responsive.css) 同步移除学习记录页 `.summaryTile.accent` 的蓝色边框与渐变底色，保持第 3 张（蓝字）与第 4 张（绿字）仅数字着色、卡片统一白底及减少透明回退一致，并更新 [sync-storage-sw.spec.ts](../e2e/sync-storage-sw.spec.ts) 对应样式断言。
- **刷题工作台与微交互打磨**：[PracticeView.tsx](../src/components/PracticeView.tsx)、[PracticeHeaderBar.tsx](../src/components/practice/PracticeHeaderBar.tsx) 与 [PracticeSidePane.tsx](../src/components/practice/PracticeSidePane.tsx) 为桌面端常规练习默认展开「答题卡与笔记」并升级带文字与未读圆点的顶栏切换按钮，在 `960–1199px` 案例分析浮层补齐遮罩、`Esc` 关闭、关闭按钮与 `--shadow-float` 液态玻璃景深；[QuestionReadingCard.tsx](../src/components/practice/QuestionReadingCard.tsx) 改为双行题头减负；为弹窗与抽屉补充纯 `transform` 微动效（规避 WebKit `opacity` 对比度竞态）。
- **样式归位与守护验证**：将原分散在 [responsive.css](../src/styles/responsive.css) 与 [settings.css](../src/styles/settings.css) 的非响应式规则归位至所属样式模块并清理重复边框覆写，实现 CSS 自定义属性与顶层单选择器零未定义/零重复；新增 [uiPolish.test.ts](../src/__tests__/uiPolish.test.ts)（9 用例），`format:check`、`lint`、`typecheck`、`npm test`（34 文件 / 318 用例）、`npm run build` 与 `version:check` 全部通过。

### 2026-12-06 17:07（UTC+8） · Playwright E2E 并发加速与 `axe-core` 去重

- **并发化与冷启动隔离**：[playwright.config.ts](../playwright.config.ts) 开启 `fullyParallel: true`、CI `workers: 2` 与 `45_000` 默认超时，并将 [home-navigation.spec.ts](../e2e/home-navigation.spec.ts) 冷启动请求计数用例迁移至独立随机端口 HTTPS 服务消除跨 worker 竞争。
- **`axe-core` 唯一视觉状态去重**：保留全部 27 条 E2E 用例与每类页面、弹窗及明暗主题无障碍审计，移除重复全页扫描后单端总扫描由 40 次（代码 39 处）收敛至 27 次（双端 80→54 次；同步调整 [practice-lecture.spec.ts](../e2e/practice-lecture.spec.ts)、[case-analysis.spec.ts](../e2e/case-analysis.spec.ts) 与 [sync-storage-sw.spec.ts](../e2e/sync-storage-sw.spec.ts)）。
- **验证**：`format:check`、`lint`、`typecheck`、`npm test`（33 文件 / 309 用例）、`npm run build` 与 `version:check` 全部通过。

### 2026-12-06 16:40（UTC+8） · 《消防安全案例分析》题库与 62 讲讲义全量精修（P0–P3）

- **案例真题全量精修（`fire_case.json`，`sha: 442e702b34b6`）**：修订真题答案与解析冲突并对齐全部 3 处 `verbatim` 冲突（`Q910052`=`ABCE`、`Q910144`=`BD`、`Q910102`=`BCD`），补充 `GB 35181-2025`（`Q910050`）使规范复核 `verification_pending` 提示增至 15 条；扩充 `MANUAL_RUBRIC_OVERRIDES` 至 19 题并重写关键词语义提取（消除残缺切片与泛化词）；核验修正 4 张案例附图 alt 文本、36 个案例标题、背景/选项错漏及全库 OCR/单位/标点问题；全部规则沉淀至 [extract-fire-case.py](../scripts/extract-fire-case.py) 并新增 `--polish-existing` 幂等模式。
- **62 讲讲义精修与映射收口（`fire_case_lectures.json`，`lectureSha: d016515aeb8d`）**：重建 `KP917` 表 2-5-1 标准 15×7 表格，修复 4 张单列表误标表头、`KP930` 键值表、`KP946`/`KP947` 公式与 `KP956`（`Q910102`）例题答案，统一 62 讲标题前缀与单位；补齐 7 题主考点映射激活 `KP914`（纯讲义考点 13→12），全部固化进 [extract-fire-case-lectures.py](../scripts/extract-fire-case-lectures.py)；同步更新 [data.test.ts](../src/__tests__/data.test.ts)、[lectureIntegration.test.ts](../src/__tests__/lectureIntegration.test.ts) 并在 [caseAnalysis.test.ts](../src/__tests__/caseAnalysis.test.ts) 新增全维度精修与讲义表格回归守护。
- **WebKit A11y 竞态修复与校验**：针对 WebKit CI 中 `LectureDrawer` 讲义加载完成瞬间「下一讲」按钮 `opacity` 过渡未结束引发的 `axe-core` 对比度误报，在 [helpers.ts](../e2e/helpers.ts) 的 `expectNoAxeViolations` 前统一等待有限 CSS 动画/过渡完成，并在 [case-analysis.spec.ts](../e2e/case-analysis.spec.ts) 增补 `opacity: 1` 守卫；`data:check`、`version:check`、`format:check`、`lint`、`typecheck`、`npm test`（33 文件 / 309 用例）与 `npm run build` 全部通过。

### 2026-12-06 14:40（UTC+8） · 《消防安全案例分析》62 讲离线讲义包入库、ESLint v10 升级与日志收敛

- **《消防安全案例分析》离线讲义包与真题映射**：新增 [extract-fire-case-lectures.py](../scripts/extract-fire-case-lectures.py)，由 2026 教材精讲班 PDF 抽取生成 `public/data/fire_case_lectures.json`（`lectureSha: 2a3ef8cc29ba`，62 讲 `901`–`962`、279 张结构化矩形表格、96 道可折叠答案随堂例题）；重映射 `public/data/fire_case.json`（`sha: 2ea9e53185ad`）全部 247 题的考点归属与 `lectureRef`（含 63 处原题 `verbatim` 双向关联与 13 个纯讲义考点），全三科现已全部支持讲义直达、讲义检索与规范表数字挖空抽背。
- **ESLint v10 升级与工程文档收敛**：将 `eslint` / `@eslint/js` 升级至 v10（关闭审计遗留项 `F-52`），修复 `sw.js`、`bump-version.mjs`、`write-files-atomically.mjs`、`useSubjectPacks.ts`、`crypto.ts`、`githubSync.ts`、`gunzip.ts`、`search.ts`、`storage.ts` 共 12 处 `no-useless-assignment` / `preserve-caught-error` 发现；同步更新 `README.md`、7 项单测/E2E 回归（[case-analysis.spec.ts](../e2e/case-analysis.spec.ts) 等），并将本日志架构决策由 16 条精简为 10 条（修正 `schemaVersion: 1 | 2` 口径）且移除 5 条历史自动升版样板条目。
- **验证**：`data:check`、`version:check`、`format:check`、`lint`（ESLint v10 0 误报）、`typecheck`、`npm audit`（0 漏洞）、`test:coverage`（33 文件 / 308 用例）与 `build` 全绿。

### 2026-12-06 12:15（UTC+8） · 全库多维只读审计修复（P1–P3 共 72 项，F-01–F-72）

- **安全、持久化与云同步**：CRDT `merge.ts` 增加 `restoredRunIds` 归档恢复防复活、`DraftItem.textAnswerUpdatedAt` 独立合并、同时间戳 `aiComment`/`rubricScores` 细粒度 tie-breaker 与安全键过滤；`progressSanitize.ts` 拒绝客观题携带主观 `gradingStatus` 并清理空 `reviewNote`；`storage.ts` 增加 IDB 修订号确认、重置代次过滤、大小写无关同步目标比对与 legacy v1 清理；`githubSync.ts` 在 `RemotePlaintextError` 携带 `sha`/`summary` 并防 TOCTOU、拒绝未知未来信封与空 200 响应；`useCloudSync.ts` 互斥保护 `rotatePassphrase` 与超限链式重调度；`crypto.ts`/`backupFile.ts` 强化解码前 `salt`/`iv` 与体积校验；`aiGradeImport.ts` 改为线性 O(n) 栈扫描；`exportNotes.ts` 转义 `<`/`>`，`QuestionStem`/`ExplanationText` 校验相对图片路径。
- **业务判分、PWA 与 UI/A11y**：`scoring.ts` 钳制 `manualScoreOverride`、要点半分向下取整至 0.5 并消除 `-0`；`stats.ts` 精确匹配 120 分 `case_3_3` 模考并排除 `pending` 待评分母；`sw.js` 加强 `hadExistingShellCache`/图片 MIME/循环 FIFO 裁剪与 `WeakMap` 缓冲；拆分 `historyArchiveFormat`/`historyDiagnostics`/`mediaCacheStatus` 使主包由 `293.92 kB` 降至 `290.58 kB`（gzip `92.78 kB`）；补齐 44px 粗指针热区、`1200px` 三栏案例断点、`--input-border`、双常驻 `aria-live`、`useFocusTrap` 懒回焦、`useHorizontalSwipe` 边缘防冲突、快捷键隔离与 `@media (hover: hover)` 收敛。
- **题库、CI 与文档回归**：修复 `extract-fire-case.py` 否定词守卫与单位边界（更新 33 条要点关键词），补充 12 题旧规 `verification_pending` 提示，修正 `Q903291`/`Q903394`/`Q903509`/`Q903555`（`XF/T 1463`）/`Q903578`（`1#`/`2#` OCR）/`Q903649` 错字与全库 `㎡`→`m²`、`°C`→`℃`、`m2`→`m²`、引号与混配括号（`fire_technical: 07d07772dc69`、`fire_comprehensive: 7e7b8a7bfcbc`、`fire_case: ca9d5e3ef9f2`）；加固 `deploy.yml`/`auto-version.yml`/`e2e-https-server.mjs`/`write-files-atomically.mjs`/`bump-version.mjs` 与 `.nvmrc`（`22.14.0`）；消除全部 `waitForTimeout` 并新增 `auditFixes3.test.ts`（14 用例）。`data:check`、`version:check`、`format:check`、`lint`、`typecheck`、`test:coverage`（33 文件 / 307 用例，84.42%/75.1%/87.95%/88.18%）、`build` 与 Playwright 双端全量 E2E（Chromium 26/26 + WebKit 26/26 = 52/52）全部通过。注：ESLint v10 升级（`F-52`）因共享 `node_modules` 锁定 `eslint@9.39.5`（0 漏洞）暂保留，待上游执行 `npm install -D eslint@^10 @eslint/js@^10`。

### 2026-12-06 08:25（UTC+8） · 《消防安全案例分析》14 条现行消防规范复核回写

- **规范口径修订与勘误**：回写 `scripts/extract-fire-case.py` 并重抽 `public/data/fire_case.json`（`sha: cd74ed673125`，同步 `manifest.json`）：按 `GB 55037-2022` 修订 `Q910195`（§7.1.10(3)(4) 直通室外地面楼层 `2.00h` 无开口隔墙及各层入口标识）与 `Q910244`（§4.2.2(3) 直接服务于生产、`2.00h` 隔墙、§6.4.3(8) 门不低于乙级并移除过期水印评分要点）；勘误 `Q910197` 第⑥条（依 `GB 50974-2014` §11.0.19 移除“未设置消火栓按钮”计分，重配 5 条要点合计 4.0 分）；修复 `Q910026` 参考答案断行错位与 `Q910175` D 项净高算式（`4.5m×10%`）；将 `MANUAL_RUBRIC_OVERRIDES` 扩至 12 题（总要点维持 421 条），全部 14 条 `MANUAL_NOTICES` 细化精确条文号并标注 `Q910176` 等复核结论（保持 0 题隔离）。
- **回归验证**：`src/__tests__/caseAnalysis.test.ts` 新增 14 条规范复核回写守卫用例；`data:check`、`format:check`、`lint`、`typecheck`、`npm test`（32 文件 / 293 用例）与 `build` 全绿。

### 2026-12-05 23:18（UTC+8） · 《消防安全案例分析》题库 P1/P2/P3 质量精修与回归守卫

- **脚本与题库修复**：更新 `scripts/extract-fire-case.py` 并重抽 `public/data/fire_case.json`（`sha: 57e5aa02852d`，同步 `manifest.json`）：补标 `Q910176`、`Q910244` 过期/新规 `notice`（12→14 条）；`MANUAL_RUBRIC_OVERRIDES` 原子重切 9 道主观题要点（407→421 条，消除单条要点与碎片切分）；修复 15 处 `#` 号 OCR 误识、选项重复前缀 `E、`、`Q910004` 题干重复短语、叠字/漏字及 `Q910139` 无配图「如图」引用；`assign_kp_ids` 改为题内文本优先并收紧 `KP 906/909/914` 正则（修正 47 题跨系统串标）；全库统一 `m²`/`m³`/`℃`/`×`、中英文引号与括号、2026 估分抬头、2025 `答：` 前缀与 35 题干尾标点。
- **回归验证**：`src/__tests__/caseAnalysis.test.ts` 新增内容与格式质量守卫用例；`data:check`、`format:check`、`lint`、`typecheck`、`npm test`（32 文件 / 292 用例）与 `build` 全绿。

### 2026-12-05 20:02（UTC+8） · 引入《消防安全案例分析》全套真题与主观题判分闭环

- **题库抽取与契约扩展**：新增 `scripts/extract-fire-case.py`，由 2021–2026 真题 PDF 抽取生成 `public/data/fire_case.json`（`sha: 62915cc469cd`，LF 行尾，36 案例 / 247 题：139 不定项 + 108 主观简答，每年严格 120 分，15 考点 0 孤立，12 张 `public/data/images/fire_case/*.jpg` 附图与 12 条 `verification_pending` 规范提示）；同步 `manifest.json`、`README.md`、`src/types.ts`、`dataContract.mjs`、`packLoader.ts` 与 `sync-manifest.mjs`。
- **判分、CRDT v2 同步与 AI JSON 回填**：`scoring.ts` 支持 `indefinite_choice`（1–5 正确项、少选 0.5 封顶 1.5、错选 0）与 `short_answer`（三态 `0/0.5/1` 要点清单、±0.5 手动改分、模考 `pending` 待评）；新增 `src/lib/aiGradeImport.ts`（Markdown/散文 JSON 提取、原型污染防御、重复/客观题拦截、1000 码点代理对安全截断）；`progressSanitize.ts` 与 `merge.ts` 单调升级 `schemaVersion: 1 | 2` 并实现 `SubjectiveGradeBundle` 可交换 LWW 合并（同时间戳 `self > ai_assisted > pending`）。
- **分栏工作台、搜索、模考与诊断**：新增 `CaseMaterialPane`（`>=960px` 独立滚动分栏且同 `caseId` 保滚动位置、`<960px` 折叠条 + 焦点陷阱抽屉）、`SubjectiveAnswerCard`（本地关键词高亮、文本框快捷键隔离、`Ctrl/Cmd+Enter` 核对、留空直评）、`SubjectiveRubricPanel` 与 `AiGradeImportModal`；适配分组题卡、组内保序乱序、Prompt 按 `caseId` 背景去重与 `case_grading` 模板、背景全文搜索与三科联查、`case_3_3` 模考（180 分钟）、`HistoryDiagnosticsPanel` 不定项/主观得分率与 `exportNotes`；补齐 Liquid Glass 样式与 `>=44px` 移动触控热区。
- **验证**：`data:check`、`format:check`、`lint`、`typecheck`、`test:coverage`（32 文件 / 291 用例，Stmts 84.30% / Branch 74.75% / Funcs 87.78% / Lines 88.12%）与 `build` 全绿；Playwright + axe-core WCAG 2.2 AA 全量回归中 `case-analysis.spec.ts` 双端 8/8 通过，WebKit 26/26 全通（`17. LectureDrawer` 复测通过），Chromium 25/26 通过（`sync-storage-sw` 云同步用例因沙箱无外网致 `navigator.onLine=false`，WebKit 同用例已过）。

历史记录见 [DEV_LOG_ARCHIVE.md](./DEV_LOG_ARCHIVE.md)。

---

## 已知边界与后续待办

- **待用户手工清理或实机验证**：
  - [x] 已删除并重建干净的孤儿 `sync` 分支（`sync@0e9fc83`，不含旧明文提交）；如历史曾使用过旧 Fine-grained PAT，请在 GitHub 手动轮换生成新 PAT。
  - [x] iPhone 实机 Safari「添加到主屏幕」后的首次离线冷启动、新品牌图标展示、软键盘弹出与剪贴板复制手感确认。
  - [x] 填入 Fine-grained PAT 与 ≥8 位加密口令后，在 iPhone 与 Windows 间完成一次端到端 AES-256-GCM 双向合并同步验证。
- **后续可按需扩展（保持极简，用得到再做）**：
  - [x] 已补齐原卷 68 张题图与解析配图，并完成全部 7 道历史隔离题核查校订与解除隔离（两科 1,200 题全部 100% 进入可出题学习池，0 隔离）；后续若有题库勘误，更新对应 JSON 与 `manifest.json` 的 `sha` 即可，前端与 [data.test.ts](../src/__tests__/data.test.ts) 会自动核验。
  - [x] 已引入《消防安全案例分析》（`fire_case`，2021–2026 真题 247 题 + 12 张附图）及配套 2026 教材精讲班 62 讲离线讲义包；后续如需扩展注安等其他科目，按 `manifest.json` 科目包格式增量挂载即可。
