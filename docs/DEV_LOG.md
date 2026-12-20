# LearnLoop-PWA 开发日志

记录项目基线、关键架构决策与每次迭代变更，方便跨会话继续开发。日期与时间统一使用北京时间（UTC+8）。

---

## 当前基线（截至 2026-12-21）

| 项目 | 当前状态 |
| --- | --- |
| 应用版本 | `v1.27.11`（[package.json](../package.json)） |
| 仓库与部署 | `vc7k8jhtvc-netizen/LearnLoop-PWA`（Public），GitHub Pages 线上地址：`https://vc7k8jhtvc-netizen.github.io/LearnLoop-PWA/` |
| 分支结构 | `main`（前端源码 + 静态题库 + 自动部署）；`sync`（已重建干净孤儿分支 `0e9fc83`，仅存客户端加密后的 `progress.json`，写同步不触发 Pages 重建） |
| 技术栈 | TypeScript + Vite 8 + Preact 10 + 原生 CSS + IndexedDB + Web Crypto API + Service Worker + ESLint 10 + Vitest 5 + Playwright + axe-core |
| 本地进度持久化 | [useProgressPersistence.ts](../src/hooks/useProgressPersistence.ts) 统一处理本地写入、跨标签页采纳和退出镜像，由 [storage.ts](../src/lib/storage.ts) 合并 IndexedDB 和退出镜像 |
| AI 助手（BYOK） | [aiConfig.ts](../src/lib/aiConfig.ts)、[aiClient.ts](../src/lib/aiClient.ts)、[aiPrompts.ts](../src/lib/aiPrompts.ts) 提供 7 个 OpenAI 兼容渠道直连（默认 DeepSeek，支持思考深度与模型温度配置）；配置与 API Key 仅存 IndexedDB `ai-config-v1`（不入 `localStorage` / 备份 / 云端），支持单题讲解、错因归纳、多轮追问聊天（关闭弹窗保留会话，重新生成时清空）与主观题自动批改，回复以安全 Markdown 排版展示，并支持主观题评分 JSON 回填；DeepSeek 讲解/错因归纳/追问声明服务端 `deepseek_web_search`，由模型自主决定是否联网检索，引用来源默认不展示（可在设置中开启），开启后仅列出经 http(s) 校验的链接，追问在有限近期窗口内回传 `server_tool_calls`，所有请求受统一截断、输入与请求体裁剪预算约束，其他渠道与自动批改不启用搜索 |
| 题库基线 | 一级注册消防工程师 **2021–2026 真题**（共 1,447 题，全部 0 题隔离、80 张全量 WebP 配图共 `1.91 MB`、190 条题库复核提示）与 **2026 教材精讲班全三科离线讲义包**（269 讲、890 张结构化表格、732 道随堂例题）：<br>• `fire_technical`：600 题（**600 可出题，0 题隔离**；含 3 张题干图与 27 张解析配图（`.webp`）存放在 `public/data/images/fire_technical/`；`sha: fa09288d11e2`；58 条规范复核提示），135 个讲义考点（119 讲 2026 教材精讲班 + 16 个真题补充考点，含 5 个纯讲义考点；配套 `fire_technical_lectures.json` `lectureSha: 09457c8f0039`，含 390 张表格与 295 道例题）<br>• `fire_comprehensive`：600 题（**600 可出题，0 题隔离**；含 38 张解析配图（`.webp`）覆盖 35 题存放在 `public/data/images/fire_comprehensive/`；`sha: 55af20f9e55b`；85 条规范复核提示），97 个讲义考点（88 讲 2026 教材精讲班 + 9 个真题补充考点，含 4 个纯讲义考点；配套 `fire_comprehensive_lectures.json` `lectureSha: 95e3f41c53e4`，含 221 张表格与 341 道例题）<br>• `fire_case`：247 题（**247 可出题，0 题隔离**；36 个案例背景、139 不定项 + 108 主观简答，每年满分 120 分，12 张核验案例附图（`.webp`）存放在 `public/data/images/fire_case/`；47 条已对照 2027 年考试口径复核的 `verification_pending` 提示；`sha: 376f15550337`），62 个讲义考点（62 讲 2026 教材精讲班，含 12 个纯讲义考点；配套 `fire_case_lectures.json` `lectureSha: 467bf5c38634`，含 279 张表格与 96 道例题、63 处原题双向关联） |
| 核心源码与配置 | `src/`：组件、Hooks、`features/` 功能模块、业务逻辑与样式；`public/`：静态题库、离线讲义/题图、主题初始化与 Service Worker；`scripts/`：题库、讲义、原子写入、版本与离线性能预算脚本；`.github/workflows/`：自动版本与 Pages 发布 |
| 自动化测试 | Vitest：`src/__tests__/` 下 57 个测试文件、625 项用例（覆盖 `src/lib/`、`src/hooks/`、`src/features/`、`src/components/app/` 与练习页拆出的关键状态 Hook，门禁 80/65/80/85 并叠加关键文件阈值）；Playwright + axe-core：`e2e/` 5 个领域 spec 共 32 条端到端回归，由 GitHub Actions 双端并行矩阵覆盖 Chromium 与 WebKit（64 项） |
| 协作规则 | [AGENTS.md](../AGENTS.md)：自动维护轻量开发日志与滚动归档；本地提交前运行 `npm test` 后执行 `npm run build`；全量 Chromium、WebKit 与 axe-core 门禁交由 GitHub Actions CI |

---

## 关键架构决策（后续改动请保持一致）

1. **纯静态离线优先与单通道 AI 直连**：不引入独立后端服务或数据库，所有刷题、草稿、主观自评与笔记均在本地浏览器完成；AI 仅采用可选「BYOK 站内直连」（设置页配置 OpenAI 兼容渠道，调用单题讲解/错因归纳/多轮追问/主观题自动批改，用户主动触发才发送当前题目、笔记与所需对话上下文），其中 DeepSeek 的讲解、错因归纳与多轮追问向服务端声明 `deepseek_web_search`（不强制检索，由模型自主决定是否搜索；引用来源默认不展示，可在设置中开启，开启后只展示经 http(s) 校验的链接，追问在有限近期窗口内回传 `server_tool_calls`），其他渠道与自动批改不启用搜索；不再提供 AI 复盘复制文本入口；案例主观题仍支持判分 JSON 离线回填（[aiGradeImport.ts](../src/lib/aiGradeImport.ts)），回执必须绑定本轮 `runId` 与每题 `answerDigest`，拒绝旧轮次或改作答后的旧回执；所有 AI 响应只要 `finish_reason` 为 `length`（即使正文非空）即视为失败，客户端统一约束输入/请求体、追问历史与工具状态体积，结算轮次存在待评题时自动批改、解析预览与回填统一限定为待评主观题。
2. **数据预扁平化、LF 归一化、按科优先加载与独立讲义包懒加载**：题库（`public/data/*.json`）与配套 2026 讲义包（`*_lectures.json`）均由 `manifest.json` 索引并以 [.gitattributes](../.gitattributes) 强制 LF 行尾；[sync-manifest.mjs](../scripts/sync-manifest.mjs) 与 [packLoader.ts](../src/lib/packLoader.ts) 联合执行 CRLF→LF 12 位 SHA-256 核验、跨科唯一性、配图路径统一严格白名单（`isSafeDataImagePath`：仅 `data/images/` 下图片扩展名）、结构化表格几何与 `linkedQuestionId`↔`lectureRef` 双向关联校验。首屏仅加载 `manifest.json` 与当前科目题库，其余科目于 SW 就绪后空闲后台预取，讲义包与图片缓存按需懒加载。
3. **客户端端到端加密、凭证隔离与严格 CSP**：云同步通过 [crypto.ts](../src/lib/crypto.ts) 使用 **PBKDF2-HMAC-SHA256（600,000 次迭代）+ AES-256-GCM**（`v2` 自动启用 Gzip+AAD 绑定，缺失原生流解压的老版本 Safari 由 [gunzip.ts](../src/lib/gunzip.ts) 兜底），全入口统一口令 trim + ≥8 位校验并默认拒绝远端明文合并；GitHub PAT 与同步口令仅存 IndexedDB 专属键 `sync-creds-v1`，AI 渠道配置与 API Key 仅存 `ai-config-v1`，均严禁入 `localStorage`、备份与云同步，且 AI Base URL 的 origin 必须匹配当前所选渠道预设，不能仅靠改地址将 Key 路由到另一家白名单厂商；[SECURITY.md](./SECURITY.md) 明确同源脚本、恶意扩展、本机 Profile 与 GitHub Pages 无法配置 `frame-ancestors` 的残余风险；首屏脚本检测 iframe 并在应用挂载前阻断交互；重载的同步传输/调度/加密代码集中至 `src/features/cloudSync/`，仅在有效凭证或待清除操作时动态加载；[index.html](../index.html) 启用严格 CSP（外置 [theme-init.js](../public/theme-init.js)，限定 `connect-src` 为 `'self'`、GitHub API 与内置模型渠道官方域名白名单）与 `no-referrer`。自动同步由 [useCloudSync.ts](../src/hooks/useCloudSync.ts) + [githubSync.ts](../src/lib/githubSync.ts) 协同 ETag/SHA 缓存、指数退避、24MB/16MB 载荷上限、[historyArchive.ts](../src/lib/historyArchive.ts) 归档及双端持久化 `PendingCloudClear` 驱动。清除请求保留确认时的记录 ID 与版本，旧请求按时间截止点兼容。
4. **本地耐久存储、跨标签页同步与两步安全恢复**：[storage.ts](../src/lib/storage.ts) 读取时合并 IndexedDB 与同重置代次 `localStorage` 退出镜像（`LocalSettings` 白名单落盘至 `learnloop:prefs-v1`），设置/凭证变更经串行队列落盘，同步目标与凭证更新使用单个 IndexedDB 事务避免半成功回滚；[useProgressPersistence.ts](../src/hooks/useProgressPersistence.ts) 处理跨标签页采纳与退出刷盘；刷题笔记 350ms 防抖、错因补充 600ms 防抖并在切题/交卷/切后台时显式刷盘；顶层 [ErrorBoundary.tsx](../src/components/ErrorBoundary.tsx) 强制先导出快照（失败即中止）并二次确认后方可清空恢复。
5. **Apple Liquid Glass 外观、按路由懒加载 CSS 与全站无障碍断点**：采用「浮层/导航液态玻璃（指针高光经 `requestAnimationFrame` + 250ms `DOMRect` 缓存节流）+ 高遮罩实体阅读表面」双层结构与三态主题切换，全站达 WCAG 2.2 AA。主导航与刷题工作台采用 `960px` 主断点（`<768px` 底部 `TabBar`、`1200px` 案例三栏、`44px` 粗指针热区），[practice.css](../src/styles/practice.css)、[lecture.css](../src/styles/lecture.css) 与 [settings.css](../src/styles/settings.css) 拆分为独立按视图懒加载模块且各自自包含响应式及回退规则、零 `@layer` 兼容 Safari 15.4+，[responsive.css](../src/styles/responsive.css) 置于首屏入口末尾，确认弹窗统一使用 `ActionDialog`。
6. **确定性可交换、可结合且幂等的 CRDT 合并（`schemaVersion: 1 | 2`）与深度校验**：[merge.ts](../src/lib/merge.ts) 对客观/主观题草稿及结算流水（含 `SubjectiveGradeBundle`、`noteUpdatedAt`、`textAnswerUpdatedAt`、`restoredRunIds`、`starredQuestions`、`starredTables`、`reviewNote`、`mistakeAnnotation` 与 `settledRuns` 墓碑）执行确定性、可交换、可结合且幂等的 LWW 合并与键序无关指纹计算；[progressSanitize.ts](../src/lib/progressSanitize.ts) 校验分值/要点/题型一致并拦截原型污染键；显式导入保留对应的归档恢复时间，遇放弃标记时为恢复草稿分配新 ID。主观评分只合并相同作答，结算冲突文本独立保留并按确定性胜者合并可变复盘字段。带 `restoredRunIds` 的恢复快照对同名卷内容具权威性：多次恢复取较新恢复时间独占、同时刻才字段级合并，无恢复标记的副本不并入已恢复卷，使「墓碑 + 恢复 + 批注」三元组合并仍满足结合律。
7. **三桶版本化 Service Worker 与平滑升级**：[vite.config.ts](../vite.config.ts) 注入 12 位桶版本戳与完整 64 位 SHA-256 摘要表（App Shell、数据包与 80 张题图），[sw.js](../public/sw.js) 分桶执行规范路径解码、全类型 MIME 与 64 位哈希 fail-closed 校验；跨版本数据戳失配返回 `409` + `X-LearnLoop-Stamp-Mismatch: 1` 由 [packCache.ts](../src/lib/packCache.ts) 单次 `reload` 自愈；[swRegister.ts](../src/lib/swRegister.ts) 跟踪多标签激活并向设置页暴露非打扰升级与真实离线媒体计数。
8. **判分规则、单调计时、知识点自适应与全科备考闭环**：[scoring.ts](../src/lib/scoring.ts) 覆盖单选、多选、案例不定项（少选 0.5 封顶 1.5）与主观简答三态要点自评；[usePracticeTimer.ts](../src/hooks/usePracticeTimer.ts) 基于单调时钟在切后台自动暂停；[adaptive.ts](../src/lib/adaptive.ts) 按主考点执行 1/3/7/14/30 天跨天变式验证（隔离题与待评分题不计入），[stats.ts](../src/lib/stats.ts) 与 [historyDiagnostics.ts](../src/lib/historyDiagnostics.ts) 保留单题巩固周期、走势图、分篇掌握度与 7 类错因画像；[tableDrill.ts](../src/lib/tableDrill.ts) 聚合讲义规范表支持数字挖空抽背与收藏。
9. **纯 Hash 路由、首页 Tab 顺序与模块边界**：采用纯 Hash 路由（`#/home`、`#/history`、`#/settings`、`#/practice/<runId>`）保护 `./data/*` 相对路径与子路径部署；首页学习方式固定为「跟随讲义」「历年真题」「错题笔记」「全库检索」（默认「跟随讲义」），自适应与跨年仿真模考位于学习进度卡；交卷前统一进入可逐题修改核对摘要；搜索、讲义与练习视图下沉至 `search/`、`lecture/` 与 `PracticeContext.tsx` 子模块。
10. **自动语义版本发布与双端并行 CI 门禁**：[bump-version.mjs](../scripts/bump-version.mjs) 与 [auto-version.yml](../.github/workflows/auto-version.yml) 依据 Conventional Commits 自动同步 `package.json`、`package-lock.json` 与本日志基线版本号（不创建 Git 标签）；[deploy.yml](../.github/workflows/deploy.yml) 经 `workflow_run` 检出同一次 release SHA 执行全依赖 Moderate `npm audit`、类型/Lint/格式/题库/版本/Python 脚本语法检查、Vitest 覆盖率（80/65/80/85 + 关键文件阈值）、Vite 构建、离线体积预算、Chromium + WebKit 并行 Playwright + axe-core WCAG 2.2 AA 回归并部署 GitHub Pages，全部 Actions 固定至 Node 24 兼容的 40 位 SHA；[dependabot.yml](../.github/dependabot.yml) 每月检查 npm、Actions 与 Python 直接依赖（仅小版本/补丁分组 PR，忽略大版本；Vitest 相关包同组更新），题库占位解析和全角截断硬阻断构建。

---

## 迭代记录

### 2026-12-21 00:17（UTC+8） · 全量修复 13 项高频交互缺陷

- **首页与工作台效率**：按科目内存缓存各 Tab 筛选/展开状态，练习退出返回原来源页签；讲义支持多章展开、展开/收起全部、全选本章与「刷本章」；错题本对齐当前错题角标、快捷露出「到期二刷」并支持原地展开答案解析；新增待自评提醒横幅、同条件未乱序草稿自动续接与批量清理草稿。
- **刷题工作台与导航**：逐题看新增「单选即核」与常驻「答对自动跳题」（延迟放宽至 `1.5s`），未揭晓选项平级提供 44px 排除按钮，单题/全核对无标疑支持一键完成交卷，空草稿退出自动清理；答题卡新增未答/待评筛选并联动上下题、滑动与快捷键，支持非模考轮次中途切模式，移动端底栏按语境切换「留在本题 / 核对答案 / 去待评题 / 成绩报告」。
- **AI、错因、抽屉、设置与历史**：AI 弹窗支持 LRU 会话缓存、切标签不自动发请求与「加入本题笔记」，批改弹窗直露「AI 自动批改」并折叠技术说明；逐题看错题可即刻标注错因并纳入 CRDT 合并与结算继承，补充说明折叠保留挂载；规范表与讲义支持返回原抽屉及分章快速跳讲；设置支持 `#/settings?section=ai` 定位返回、密码显隐、脏状态提示与开关自动保存/同步前自动保存；历史记录新增搜索、类型筛选与 20 条分页。
- **验证与 CI 回归修复**：新增 [uxImprovements.test.ts](../src/__tests__/uxImprovements.test.ts) 并修复首次 CI 检出的 2 项双端 E2E 回归（恢复手动回填弹窗标题「导入 AI 主观题评分 JSON」、移除 `.gridFilterCount` 透明度降对比度并放大技术说明 `summary` 热区，补齐单测守护）；2026-12-18 最早 1 条记录归档至 [DEV_LOG_ARCHIVE.md](./DEV_LOG_ARCHIVE.md)。`format:check`、`lint`、`typecheck`、`test:coverage`（57 文件 / 625 用例，全局 `86.92% / 78.26% / 91.04% / 90.59%`）与 `build`（首屏 gzip `91.8 KiB` / 100 KiB、离线负载 `6.25 MiB` / 11 MiB）全部通过。

### 2026-12-20 23:22（UTC+8） · 全量深度审计与分层加固

- **CRDT、存储与同步安全**：修复归档重导误铸 `restoredRunIds`（C1）、单调放弃时间戳与主观评分/页码合并边界（H4/H5）、严格 FIFO 写队列屏障（M5）与 IDB 补写（L5）；加固流式 Gzip 解压上限（H1）、原子口令轮换锁（H2）、重定向/40 位 SHA 校验与明文迁移剥离 `restoredRunIds`（M1）。
- **AI、Markdown 与离线缓存**：批改预算裁剪前冻结 `answerDigest` 并拒绝严重塌缩（C2），收敛 Base URL 原始路径校验（M4）、防嵌套链接与凭据 URL 校验（H3）、导出笔记实体解码消毒（M2）与重开防双发（M3）；SW 补齐 409 映射清理（H6）、按需升级预热/媒体迁移/导航 `SKIP_WAITING`（M9–M12）与 BOM 校验（L7），并修正 `swRegister` 失败后 `updateError` 透传。
- **UI 传送门、无障碍与 CI/脚本/题库**：8 个弹层统一 Portal 至 `document.body` 并改为栈式 `inert` 管理（H9），修复 `useExitTransition` 禁关态（H8）、安全区 `dvh` `@supports` 回退（M16）、选项图非嵌套重试按钮（M16）、错误边界隐藏重置步骤（M14）、搜索页图片灯箱与表格无障碍标签（L2）；加固 CI 产物输出/掩码认证、同步脚本 BOM/`examConfig`/讲义校验并修正 `fire_comprehensive.json` `#903181` 笔误（变基合并后 `sha: 55af20f9e55b`）。
- **验证与归档**：补充各域回归断言并将 2026-12-18 最早 2 条记录归档至 [DEV_LOG_ARCHIVE.md](./DEV_LOG_ARCHIVE.md)；`data:sync`、`data:check`、`format:check`、`lint`、`typecheck`、`scripts:check`、`version:check`、`test:coverage`（56 文件 / 614 用例，全局 `87.03% / 78.28% / 91.13% / 90.62%`）与 `build`（首屏 gzip `88.9 KiB` / 100 KiB、离线负载 `6.25 MiB`）全部通过。

### 2026-12-20 13:37（UTC+8） · 更新 GB 40248-2026 题库复核提示

- **规范口径更新**：依据 GB 40248-2026（2026-09-28 发布、2027-04-01 实施）修订三科相关复核提示，补充条款迁移、新增与删除要求及旧注勘误，并统一提示 2027 年备考以新版强制国标为准。
- **数据与验证**：同步更新 [manifest.json](../public/data/manifest.json) 的基线日期与三科 12 位 SHA-256，题量、可出题数与答案不变；`npm test`（56 文件 / 591 用例）与 `npm run build`（含题库校验、类型检查与性能预算）通过。

### 2026-12-19 15:23（UTC+8） · 模块化拆分大型 CSS 文件并独立懒加载 AI 弹窗样式

- **独立拆包**：将 [practice-case.css](../src/styles/practice-case.css) 中的 AI 讲解与判分回填弹窗样式拆出为独立懒加载模块 [practice-ai.css](../src/styles/practice-ai.css)（`8.37 kB` / gzip `2.13 kB`），由 [AiAssistantModal.tsx](../src/components/practice/AiAssistantModal.tsx) 与 [AiGradeImportModal.tsx](../src/components/practice/AiGradeImportModal.tsx) 按需引入，[practice-case.css](../src/styles/practice-case.css) 产物由 `24.32 kB` 降至 `16.13 kB`。
- **无损模块化**：将 [practice.css](../src/styles/practice.css)（2,516 行）、[home.css](../src/styles/home.css)（1,706 行）与 [base.css](../src/styles/base.css)（1,333 行）分别按原级联顺序拆分为 `@import` 入口与功能子模块（`practice-layout/question/overlays/responsive.css`、`home-hero/kp.css`、`base-shell/controls.css`），保持零 `@layer` 且首屏与练习页构建产物哈希字节级一致；全仓所有样式文件均控制在 `1,050` 行以内。
- **测试适配与守卫**：新增 [readCssBundle.ts](../src/__tests__/helpers/readCssBundle.ts) 递归展开 `@import` 保持全部样式静态断言完整生效，在 [uiPolish.test.ts](../src/__tests__/uiPolish.test.ts) 新增单文件 `1,050` 行上限与 `practice-ai.css` 隔离守卫，并将 2026-12-18 旧记录滚动归档至 [DEV_LOG_ARCHIVE.md](./DEV_LOG_ARCHIVE.md)；`npm run format:check`、`npm run lint`、`npm test`（56 文件 / 591 用例）与 `npm run build` 全部通过。

### 2026-12-19 15:05（UTC+8） · 全量审计加固：AI 校验、存储串行队列与 SW 缓存上限

- **AI 与网络加固**：[aiConfig.ts](../src/lib/aiConfig.ts) 增加 API Key 可见 ASCII 校验避免非法请求头；[aiClient.ts](../src/lib/aiClient.ts) 统一归一化 `baseUrl`/修剪 `apiKey`，并为 `testAiConnection` 放宽至 `32` token 与允许 `length` 结束；[AiAssistantModal.tsx](../src/components/practice/AiAssistantModal.tsx) 重开弹窗时重新同步 `showCitations` 并在未配置时清理待重试追问；[transport.ts](../src/lib/githubSync/transport.ts) 显式补齐 `credentials: 'omit'` 与 `referrerPolicy: 'no-referrer'`。
- **存储、容错与 SW 边界**：[storageWriteQueue.ts](../src/lib/storageWriteQueue.ts) 新增 `enqueueSerializedWrite` 供 [storage.ts](../src/lib/storage.ts) 将 `saveSettingsWithCredentials` 纳入统一写队列，消除与 `saveSettings` 的并发覆盖；[ErrorBoundary.tsx](../src/components/ErrorBoundary.tsx) 为降级样式懒加载补充 `.catch(() => {})`；[sw.js](../public/sw.js) 为 `previousDataByClient` 设置 64 条上限防止长期驻留增长。
- **回归与验证**：新增 [auditHardening.test.ts](../src/__tests__/auditHardening.test.ts) 与 [aiAssistant.test.ts](../src/__tests__/aiAssistant.test.ts) 回归用例（覆盖剪贴板回退、传输安全默认值、设置/凭证队列串行与错题重练分支），并将 2026-12-18 旧记录滚动归档至 [DEV_LOG_ARCHIVE.md](./DEV_LOG_ARCHIVE.md)；`npm test`（56 文件 / 590 用例）、`npm run build`、`npm run lint`、`npm run format:check` 全部通过。

### 2026-12-19 12:30（UTC+8） · 清理构建告警并拆分大型 UI 组件

- **构建与拆分边界**：清除记录改用静态导入，避免误以为会拆出代码块；Vite 配置统一使用 import.meta.dirname。知识点页拆分筛选控件、章节列表和考点行，AI 弹窗拆分对话内容、引用展示与会话类型。
- **回归守护**：更新组件位置相关的静态 UI 断言；原有交互、对话与引用的集成测试继续覆盖新组件。
- **验证**：npm test（55 文件 / 582 用例）、npm run build、npm run lint、npm run format:check 全部通过；未运行本地 E2E。

### 2026-12-19 10:16（UTC+8） · 修复跨标签页交卷竞态与连续版本缓存回退

- **简答作答保全**：[activeRunMutations.ts](../src/hooks/progress/activeRunMutations.ts) 在本标签页防抖写入晚于其他标签页交卷时，将新文本并入结算题目的「其他设备作答」，保留原提交内容与评分；新增跨标签合并、延迟写入和再次同步回归。
- **旧版本离线兼容**：[sw.js](../public/sw.js) 在数据单独更新时保留旧题库缓存，升级时保留最近两个旧版外壳与数据桶，并在其中查找旧页面懒加载资源；新增数据单独更新及连续两次升级后旧页面加载回归。
- **验证**：`npm test`（55 文件 / 582 用例）、`npm run build`（含题库校验、类型检查与离线性能预算）、`npm run lint` 与 `npm run format:check` 通过。

### 2026-12-19 09:30（UTC+8） · AI 截断、批改范围与请求预算六项加固

- **截断与输出预算**：[aiClient.ts](../src/lib/aiClient.ts) 将非空但 `finish_reason=length` 的响应统一判为失败；非 DeepSeek 批量批改按题数分配 `1,800–8,192` token；新增 [aiBudget.ts](../src/lib/aiBudget.ts) 统一限制请求总字符、请求体、提示词与追问历史/工具状态窗口。
- **批改范围与旧预览**：[practiceAiScope.ts](../src/components/practice/practiceAiScope.ts) 让提示词、格式示例与解析预览共用待评目标范围，[useSubjectiveReviewActions.ts](../src/hooks/progress/useSubjectiveReviewActions.ts) 在回填层再次忽略非待评题；[AiGradeImportModal.tsx](../src/components/practice/AiGradeImportModal.tsx) 启动自动批改时清空旧 JSON，并禁止错误态确认预览。
- **回归与验证**：新增截断、额外题号隔离、旧预览、非 DeepSeek 动态预算、追问上下文与超长输入裁剪回归；`npm test`（54 文件 / 580 用例）、`typecheck`、`lint`、`format:check` 与 `npm run build`（Vite 8 / Vitest 5 基线，首屏 gzip `86.7 KiB`）通过。

### 2026-12-18 21:44（UTC+8） · Dependabot 忽略大版本升级

- **原因**：上次整合释放 PR 名额后，Dependabot 随即开出 `#37` preact 11、`#38` TypeScript 7、`#39` @types/node 26（与 Node 22 引擎不匹配）等大版本 PR。
- **调整**：[dependabot.yml](../.github/dependabot.yml) 为 npm、Actions、pip 统一忽略 `version-update:semver-major`，仅保留小版本/补丁分组 PR；关闭 `#37`–`#39`，大版本升级改为按需人工评估。
- **验证**：`format:check`、`version:check`、`npm test` 与 `build` 通过。

### 2026-12-18 20:46（UTC+8） · 整合升级依赖与 Actions 并优化 Dependabot 规则

- **整合 PR `#30`–`#36`**：单次提交统一升级 [package.json](../package.json) 与 [package-lock.json](../package-lock.json) 中的 `vite 8.4.4`、`vitest 5.1.2`、`@vitest/coverage-v8 5.1.2`、`eslint 10.17.0`、`prettier 3.10.3`、`typescript-eslint 8.76.0`，并将 [auto-version.yml](../.github/workflows/auto-version.yml) 与 [deploy.yml](../.github/workflows/deploy.yml) 中的 `actions/checkout@v7.0.1`、`actions/setup-node@v7.2.0`、`actions/cache@v6.1.0` 固定至最新 40 位 SHA。
- **优化 Dependabot 分组与频率**：[dependabot.yml](../.github/dependabot.yml) 新增 `vitest` 组（绑定 `vitest` 与 `@vitest/*`，避免大版本拆分导致 peer dependency 冲突），并将 `npm`、`github-actions`、`pip` 检查周期调整为 `monthly`；同时将 2026-12-17 旧记录滚动归档至 [DEV_LOG_ARCHIVE.md](./DEV_LOG_ARCHIVE.md)。
- **验证**：`npm ci`、`npm audit --audit-level=moderate`（全量与仅生产均 0 漏洞）、`typecheck`、`lint`、`format:check`、`data:check`、`scripts:check`、`version:check`、`test:coverage`（53 文件 / 572 用例，覆盖率 `86.66% / 78.07% / 90.54% / 90.15%`）与 `build`（首屏 gzip `86.7 KiB` / 100 KiB、离线负载 `6.25 MiB`）全部通过。

### 2026-12-18 20:24（UTC+8） · AI 参考来源默认隐藏并增加设置开关

- **默认隐藏来源**：[aiConfig.ts](../src/lib/aiConfig.ts) 的 `AiConfig` 新增 `showCitations`（默认 `false`，旧配置迁移同样关闭）并随 `ai-config-v1` 落盘；[AiAssistantModal.tsx](../src/components/practice/AiAssistantModal.tsx) 仅在 DeepSeek 且开关开启时渲染「参考来源」，复制回复也不附来源，关闭时仍按需联网并保留「已联网检索」标记。
- **设置开关与提示同步**：[AiAssistantSettingsCard.tsx](../src/components/settings/AiAssistantSettingsCard.tsx) 新增「在回复下方显示参考来源」复选框（仅 DeepSeek 显示，点击「保存 AI 配置」生效），同步调整弹窗提示、[aiPrompts.ts](../src/lib/aiPrompts.ts) 系统提示及 [README.md](../README.md)、[SECURITY.md](./SECURITY.md) 的来源展示边界说明。
- **验证**：新增默认关闭、显式开启持久化与默认隐藏渲染回归；`npm test`（53 文件 / 572 用例）、`npm run typecheck`、`npm run lint`、`npm run format:check` 与 `npm run build` 通过。

### 2026-12-18 19:52（UTC+8） · 工程审计 1–5 项修复收口

- **设置与同步一致性**：[useSettingsSyncConfig.ts](../src/components/app/useSettingsSyncConfig.ts) 将设置/凭证变更串行化并让同步元数据写入基于最新目标，[storage.ts](../src/lib/storage.ts) 以单个 IndexedDB 事务保存同步配置与凭证，失败时完整回退；无 IndexedDB 环境保留明确的 `IndexedDB` 错误提示，并新增并发失败、回滚、元数据排队与无库回退回归。
- **AI 隔离与数据/CI 治理**：[aiConfig.ts](../src/lib/aiConfig.ts) 强制 `Base URL` origin 匹配所选渠道；[sync-manifest.mjs](../scripts/sync-manifest.mjs) 将占位解析与全角截断改为硬门禁，新增 `pdfplumber` 锁版本、Python 脚本语法检查与 Dependabot 周更配置。
- **架构与构建治理**：抽取共享 `activeRunBuilder`、练习 Context/Prompt 构建与 App 统计 Hook，并继续将 `PracticeView` 拆为 `PracticeWorkspace`、`PracticeOverlays`、`usePracticeUiState` 与 `usePracticePromptActions`，主视图由 1,111 行降至 810 行且无 Hook 依赖屏蔽；清理 ErrorBoundary 无效动态拆包和公共 CSS 构建警告，覆盖范围纳入拆出 Hook 并新增关键文件阈值；触控守卫同时校验 computed `min-height: 44px` 并容忍 Chromium 亚像素盒模型误差。
- **验证**：`npm test`（53 文件 / 570 用例）、`test:coverage`（86.62% / 78% / 90.54% / 90.11%）、`lint`、`format:check`、`typecheck`、`version:check`、`data:check`、`build`（首屏 gzip `87.8 KiB`）与 `perf:check` 通过；本机无可用 Python，`scripts:check` 本地按设计跳过，CI 使用 `python3` 执行语法门禁。

### 2026-12-18 19:18（UTC+8） · DeepSeek AI 讲解接入按需联网搜索与引用

- **模型自主检索**：[aiClient.ts](../src/lib/aiClient.ts) 仅为 DeepSeek 的讲解、错因归纳与多轮追问声明服务端 `deepseek_web_search`（不发送 `tool_choice: required`、`forced_search` 或 `web_search_options`），按思考档位发送 `thinking` 状态并开启 `safety_check`，为搜索延长等待超时；其他渠道与自动批改保持原请求。
- **引用与多轮上下文**：[AiAssistantModal.tsx](../src/components/practice/AiAssistantModal.tsx) 与 [aiPrompts.ts](../src/lib/aiPrompts.ts) 解析服务端 `annotations`，在回复下方展示经 http(s) 校验的参考来源与「已联网检索」标记，追问时原样回传 `server_tool_calls`，并把网页内容列为不可信输入，要求无可靠来源时仍提示核对现行规范。
- **验证与文档**：补请求体、模型跳过搜索、非 DeepSeek 隔离、引用过滤、多轮回传与组件渲染回归；`npm test`（48 文件 / 547 用例）、`typecheck`、`lint`、`format:check` 与 `npm run build`（首屏 gzip `88.1 KiB`）通过，[README.md](../README.md) 与 [SECURITY.md](./SECURITY.md) 同步联网边界。

### 2026-12-18 19:01（UTC+8） · 修复夜间 AI 追问气泡文字对比度

- **高对比度用户气泡**：[practice-case.css](../src/styles/practice-case.css) 将追问消息背景由亮青主题色 `--brand` 改为固定品牌蓝 `--brand-solid`，白字提升至 600 字重并增加品牌阴影；夜间对比度由约 1.69:1 提升到 6.03:1，浅色为 6.34:1。
- **视觉与回归守护**：实际样式在 WebKit 深色/浅色场景渲染确认文字清晰；补充组件样式断言，禁止后续再使用低对比度 `--brand` 作为白字气泡背景。
- **验证**：AI 助手定向单测 22 项、生产构建与性能预算通过，后续全量单测、Lint 与 Prettier 复验通过。

### 2026-12-18 18:54（UTC+8） · 通用品牌与首页入口文案调整

- **通用产品标识**：侧栏品牌区仅保留 `LearnLoop`，移除固定的“一级注册消防工程师”副标题及相关样式；浏览器标题、PWA 名称与描述同步改为通用离线学习工具，为后续扩充其他科目保留空间。
- **入口文案统一**：首页学习方式「按讲义出题」更名为「跟随讲义」，同步更新 Tab 与可访问名称、回归断言及 README；具体考试倒计时继续保留“一级注册消防工程师考试”说明，不与产品品牌绑定。
- **验证**：WebKit 440×956 与 1440 宽屏截图确认品牌区与 Tab 对齐正常、无截断；定向 WebKit 首页与 axe 用例、`npm test`（48 文件 / 541 用例）、`npm run build`、Lint、Prettier 全部通过。
