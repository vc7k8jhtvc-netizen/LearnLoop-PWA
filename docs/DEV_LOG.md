# LearnLoop-PWA 开发日志

记录项目基线、关键架构决策与每次迭代变更，方便跨会话继续开发。日期与时间统一使用北京时间（UTC+8）。

---

## 当前基线（截至 2026-12-18）

| 项目 | 当前状态 |
| --- | --- |
| 应用版本 | `v1.27.1`（[package.json](../package.json)） |
| 仓库与部署 | `vc7k8jhtvc-netizen/LearnLoop-PWA`（Public），GitHub Pages 线上地址：`https://vc7k8jhtvc-netizen.github.io/LearnLoop-PWA/` |
| 分支结构 | `main`（前端源码 + 静态题库 + 自动部署）；`sync`（已重建干净孤儿分支 `0e9fc83`，仅存客户端加密后的 `progress.json`，写同步不触发 Pages 重建） |
| 技术栈 | TypeScript + Vite 8 + Preact 10 + 原生 CSS + IndexedDB + Web Crypto API + Service Worker + ESLint 10 + Vitest 5 + Playwright + axe-core |
| 本地进度持久化 | [useProgressPersistence.ts](../src/hooks/useProgressPersistence.ts) 统一处理本地写入、跨标签页采纳和退出镜像，由 [storage.ts](../src/lib/storage.ts) 合并 IndexedDB 和退出镜像 |
| AI 助手（BYOK） | [aiConfig.ts](../src/lib/aiConfig.ts)、[aiClient.ts](../src/lib/aiClient.ts)、[aiPrompts.ts](../src/lib/aiPrompts.ts) 提供 7 个 OpenAI 兼容渠道直连（默认 DeepSeek，支持思考深度与模型温度配置）；配置与 API Key 仅存 IndexedDB `ai-config-v1`（不入 `localStorage` / 备份 / 云端），支持单题讲解、错因归纳、多轮追问聊天（关闭弹窗保留会话，重新生成时清空）与主观题自动批改，回复以安全 Markdown 排版展示，并支持主观题评分 JSON 回填；DeepSeek 讲解/错因归纳/追问声明服务端 `deepseek_web_search`，由模型自主决定是否联网检索，引用来源默认不展示（可在设置中开启），开启后仅列出经 http(s) 校验的链接，追问原样回传 `server_tool_calls`，其他渠道与自动批改不启用搜索 |
| 题库基线 | 一级注册消防工程师 **2021–2026 真题**（共 1,447 题，全部 0 题隔离、80 张全量 WebP 配图共 `1.91 MB`、190 条题库复核提示）与 **2026 教材精讲班全三科离线讲义包**（269 讲、890 张结构化表格、732 道随堂例题）：<br>• `fire_technical`：600 题（**600 可出题，0 题隔离**；含 3 张题干图与 27 张解析配图（`.webp`）存放在 `public/data/images/fire_technical/`；`sha: 995d84401bd0`；58 条规范复核提示），135 个讲义考点（119 讲 2026 教材精讲班 + 16 个真题补充考点，含 5 个纯讲义考点；配套 `fire_technical_lectures.json` `lectureSha: 09457c8f0039`，含 390 张表格与 295 道例题）<br>• `fire_comprehensive`：600 题（**600 可出题，0 题隔离**；含 38 张解析配图（`.webp`）覆盖 35 题存放在 `public/data/images/fire_comprehensive/`；`sha: ce45896a5e19`；85 条规范复核提示），97 个讲义考点（88 讲 2026 教材精讲班 + 9 个真题补充考点，含 4 个纯讲义考点；配套 `fire_comprehensive_lectures.json` `lectureSha: 95e3f41c53e4`，含 221 张表格与 341 道例题）<br>• `fire_case`：247 题（**247 可出题，0 题隔离**；36 个案例背景、139 不定项 + 108 主观简答，每年满分 120 分，12 张核验案例附图（`.webp`）存放在 `public/data/images/fire_case/`；47 条已对照 2027 年考试口径复核的 `verification_pending` 提示；`sha: 9225017848e3`），62 个讲义考点（62 讲 2026 教材精讲班，含 12 个纯讲义考点；配套 `fire_case_lectures.json` `lectureSha: 467bf5c38634`，含 279 张表格与 96 道例题、63 处原题双向关联） |
| 核心源码与配置 | `src/`：组件、Hooks、`features/` 功能模块、业务逻辑与样式；`public/`：静态题库、离线讲义/题图、主题初始化与 Service Worker；`scripts/`：题库、讲义、原子写入、版本与离线性能预算脚本；`.github/workflows/`：自动版本与 Pages 发布 |
| 自动化测试 | Vitest：`src/__tests__/` 下 53 个测试文件、572 项用例（覆盖 `src/lib/`、`src/hooks/`、`src/features/`、`src/components/app/` 与练习页拆出的关键状态 Hook，门禁 80/65/80/85 并叠加关键文件阈值）；Playwright + axe-core：`e2e/` 5 个领域 spec 共 32 条端到端回归，由 GitHub Actions 双端并行矩阵覆盖 Chromium 与 WebKit（64 项） |
| 协作规则 | [AGENTS.md](../AGENTS.md)：自动维护轻量开发日志与滚动归档；本地提交前运行 `npm test` 后执行 `npm run build`；全量 Chromium、WebKit 与 axe-core 门禁交由 GitHub Actions CI |

---

## 关键架构决策（后续改动请保持一致）

1. **纯静态离线优先与单通道 AI 直连**：不引入独立后端服务或数据库，所有刷题、草稿、主观自评与笔记均在本地浏览器完成；AI 仅采用可选「BYOK 站内直连」（设置页配置 OpenAI 兼容渠道，调用单题讲解/错因归纳/多轮追问/主观题自动批改，用户主动触发才发送当前题目、笔记与所需对话上下文），其中 DeepSeek 的讲解、错因归纳与多轮追问向服务端声明 `deepseek_web_search`（不强制检索，由模型自主决定是否搜索；引用来源默认不展示，可在设置中开启，开启后只展示经 http(s) 校验的链接，追问原样回传 `server_tool_calls`），其他渠道与自动批改不启用搜索；不再提供 AI 复盘复制文本入口；案例主观题仍支持判分 JSON 离线回填（[aiGradeImport.ts](../src/lib/aiGradeImport.ts)），回执必须绑定本轮 `runId` 与每题 `answerDigest`，拒绝旧轮次或改作答后的旧回执。
2. **数据预扁平化、LF 归一化、按科优先加载与独立讲义包懒加载**：题库（`public/data/*.json`）与配套 2026 讲义包（`*_lectures.json`）均由 `manifest.json` 索引并以 [.gitattributes](../.gitattributes) 强制 LF 行尾；[sync-manifest.mjs](../scripts/sync-manifest.mjs) 与 [packLoader.ts](../src/lib/packLoader.ts) 联合执行 CRLF→LF 12 位 SHA-256 核验、跨科唯一性、配图路径统一严格白名单（`isSafeDataImagePath`：仅 `data/images/` 下图片扩展名）、结构化表格几何与 `linkedQuestionId`↔`lectureRef` 双向关联校验。首屏仅加载 `manifest.json` 与当前科目题库，其余科目于 SW 就绪后空闲后台预取，讲义包与图片缓存按需懒加载。
3. **客户端端到端加密、凭证隔离与严格 CSP**：云同步通过 [crypto.ts](../src/lib/crypto.ts) 使用 **PBKDF2-HMAC-SHA256（600,000 次迭代）+ AES-256-GCM**（`v2` 自动启用 Gzip+AAD 绑定，缺失原生流解压的老版本 Safari 由 [gunzip.ts](../src/lib/gunzip.ts) 兜底），全入口统一口令 trim + ≥8 位校验并默认拒绝远端明文合并；GitHub PAT 与同步口令仅存 IndexedDB 专属键 `sync-creds-v1`，AI 渠道配置与 API Key 仅存 `ai-config-v1`，均严禁入 `localStorage`、备份与云同步，且 AI Base URL 的 origin 必须匹配当前所选渠道预设，不能仅靠改地址将 Key 路由到另一家白名单厂商；[SECURITY.md](./SECURITY.md) 明确同源脚本、恶意扩展、本机 Profile 与 GitHub Pages 无法配置 `frame-ancestors` 的残余风险；首屏脚本检测 iframe 并在应用挂载前阻断交互；重载的同步传输/调度/加密代码集中至 `src/features/cloudSync/`，仅在有效凭证或待清除操作时动态加载；[index.html](../index.html) 启用严格 CSP（外置 [theme-init.js](../public/theme-init.js)，限定 `connect-src` 为 `'self'`、GitHub API 与内置模型渠道官方域名白名单）与 `no-referrer`。自动同步由 [useCloudSync.ts](../src/hooks/useCloudSync.ts) + [githubSync.ts](../src/lib/githubSync.ts) 协同 ETag/SHA 缓存、指数退避、24MB/16MB 载荷上限、[historyArchive.ts](../src/lib/historyArchive.ts) 归档及双端持久化 `PendingCloudClear` 驱动。清除请求保留确认时的记录 ID 与版本，旧请求按时间截止点兼容。
4. **本地耐久存储、跨标签页同步与两步安全恢复**：[storage.ts](../src/lib/storage.ts) 读取时合并 IndexedDB 与同重置代次 `localStorage` 退出镜像（`LocalSettings` 白名单落盘至 `learnloop:prefs-v1`），设置/凭证变更经串行队列落盘，同步目标与凭证更新使用单个 IndexedDB 事务避免半成功回滚；[useProgressPersistence.ts](../src/hooks/useProgressPersistence.ts) 处理跨标签页采纳与退出刷盘；刷题笔记 350ms 防抖、错因补充 600ms 防抖并在切题/交卷/切后台时显式刷盘；顶层 [ErrorBoundary.tsx](../src/components/ErrorBoundary.tsx) 强制先导出快照（失败即中止）并二次确认后方可清空恢复。
5. **Apple Liquid Glass 外观、按路由懒加载 CSS 与全站无障碍断点**：采用「浮层/导航液态玻璃（指针高光经 `requestAnimationFrame` + 250ms `DOMRect` 缓存节流）+ 高遮罩实体阅读表面」双层结构与三态主题切换，全站达 WCAG 2.2 AA。主导航与刷题工作台采用 `960px` 主断点（`<768px` 底部 `TabBar`、`1200px` 案例三栏、`44px` 粗指针热区），[practice.css](../src/styles/practice.css)、[lecture.css](../src/styles/lecture.css) 与 [settings.css](../src/styles/settings.css) 拆分为独立按视图懒加载模块且各自自包含响应式及回退规则、零 `@layer` 兼容 Safari 15.4+，[responsive.css](../src/styles/responsive.css) 置于首屏入口末尾，确认弹窗统一使用 `ActionDialog`。
6. **确定性可交换、可结合且幂等的 CRDT 合并（`schemaVersion: 1 | 2`）与深度校验**：[merge.ts](../src/lib/merge.ts) 对客观/主观题草稿及结算流水（含 `SubjectiveGradeBundle`、`noteUpdatedAt`、`textAnswerUpdatedAt`、`restoredRunIds`、`starredQuestions`、`starredTables`、`reviewNote`、`mistakeAnnotation` 与 `settledRuns` 墓碑）执行确定性、可交换、可结合且幂等的 LWW 合并与键序无关指纹计算；[progressSanitize.ts](../src/lib/progressSanitize.ts) 校验分值/要点/题型一致并拦截原型污染键；显式导入保留对应的归档恢复时间，遇放弃标记时为恢复草稿分配新 ID。主观评分只合并相同作答，结算冲突文本独立保留并按确定性胜者合并可变复盘字段。带 `restoredRunIds` 的恢复快照对同名卷内容具权威性：多次恢复取较新恢复时间独占、同时刻才字段级合并，无恢复标记的副本不并入已恢复卷，使「墓碑 + 恢复 + 批注」三元组合并仍满足结合律。
7. **三桶版本化 Service Worker 与平滑升级**：[vite.config.ts](../vite.config.ts) 注入 12 位桶版本戳与完整 64 位 SHA-256 摘要表（App Shell、数据包与 80 张题图），[sw.js](../public/sw.js) 分桶执行规范路径解码、全类型 MIME 与 64 位哈希 fail-closed 校验；跨版本数据戳失配返回 `409` + `X-LearnLoop-Stamp-Mismatch: 1` 由 [packCache.ts](../src/lib/packCache.ts) 单次 `reload` 自愈；[swRegister.ts](../src/lib/swRegister.ts) 跟踪多标签激活并向设置页暴露非打扰升级与真实离线媒体计数。
8. **判分规则、单调计时、知识点自适应与全科备考闭环**：[scoring.ts](../src/lib/scoring.ts) 覆盖单选、多选、案例不定项（少选 0.5 封顶 1.5）与主观简答三态要点自评；[usePracticeTimer.ts](../src/hooks/usePracticeTimer.ts) 基于单调时钟在切后台自动暂停；[adaptive.ts](../src/lib/adaptive.ts) 按主考点执行 1/3/7/14/30 天跨天变式验证（隔离题与待评分题不计入），[stats.ts](../src/lib/stats.ts) 与 [historyDiagnostics.ts](../src/lib/historyDiagnostics.ts) 保留单题巩固周期、走势图、分篇掌握度与 7 类错因画像；[tableDrill.ts](../src/lib/tableDrill.ts) 聚合讲义规范表支持数字挖空抽背与收藏。
9. **纯 Hash 路由、首页 Tab 顺序与模块边界**：采用纯 Hash 路由（`#/home`、`#/history`、`#/settings`、`#/practice/<runId>`）保护 `./data/*` 相对路径与子路径部署；首页学习方式固定为「跟随讲义」「历年真题」「错题笔记」「全库检索」（默认「跟随讲义」），自适应与跨年仿真模考位于学习进度卡；交卷前统一进入可逐题修改核对摘要；搜索、讲义与练习视图下沉至 `search/`、`lecture/` 与 `PracticeContext.tsx` 子模块。
10. **自动语义版本发布与双端并行 CI 门禁**：[bump-version.mjs](../scripts/bump-version.mjs) 与 [auto-version.yml](../.github/workflows/auto-version.yml) 依据 Conventional Commits 自动同步 `package.json`、`package-lock.json` 与本日志基线版本号（不创建 Git 标签）；[deploy.yml](../.github/workflows/deploy.yml) 经 `workflow_run` 检出同一次 release SHA 执行全依赖 Moderate `npm audit`、类型/Lint/格式/题库/版本/Python 脚本语法检查、Vitest 覆盖率（80/65/80/85 + 关键文件阈值）、Vite 构建、离线体积预算、Chromium + WebKit 并行 Playwright + axe-core WCAG 2.2 AA 回归并部署 GitHub Pages，全部 Actions 固定至 Node 24 兼容的 40 位 SHA；[dependabot.yml](../.github/dependabot.yml) 每月检查 npm、Actions 与 Python 直接依赖（Vitest 相关包同组更新），题库占位解析和全角截断硬阻断构建。

---

## 迭代记录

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

### 2026-12-18 18:48（UTC+8） · 首页增加 2027 年考试倒计时提醒

- **北京时间日历倒计时**：[examCountdown.ts](../src/lib/examCountdown.ts) 按北京时间自然日计算距离 2027 年 11 月 7 日一消考试的天数，首页横幅显示考试日期与剩余天数，并在零点、窗口聚焦或切回前台后更新。
- **状态与视觉校验**：[ExamCountdownBanner.tsx](../src/components/home/ExamCountdownBanner.tsx) 覆盖备考中、考试当天和开考后三种状态；WebKit 440×956 / 440×800 与 1440 宽屏截图确认横幅无溢出、无遮挡，定向 WebKit 首页 axe 用例通过。
- **验证**：新增北京时间边界与组件渲染回归；`npm test`（48 文件 / 541 用例）与 `npm run build`（含性能预算）通过。

### 2026-12-18 18:15（UTC+8） · 保留 AI 解读会话直到显式重新生成

- **关闭不丢失**：[PracticeView.tsx](../src/components/PracticeView.tsx) 首次打开后保持弹窗实例常驻，并按 run、当前题和结算态隔离；关闭只中止进行中的请求并隐藏界面，已生成讲解、追问记录、草稿与错误状态均保留，同一题重新打开不会重复请求。
- **显式重置与验证**：仅点击「重新生成」清空当前模式会话并重新请求；新增关闭/重开保留历史与重新生成清空的组件回归，`npm test`（47 文件 / 537 用例）、`npm run build`、`npm run lint`、`npm run format:check` 全部通过。

### 2026-12-18 17:49（UTC+8） · AI 解读支持多轮追问与精简开发日志

- **多轮追问**：[AiAssistantModal.tsx](../src/components/practice/AiAssistantModal.tsx) 按「本题讲解 / 错因归纳」分别保留对话，展示用户追问与 AI 回复，支持 Enter 发送、Shift+Enter 换行、2,000 字上限、失败重试与重新生成；[aiPrompts.ts](../src/lib/aiPrompts.ts) 将原始题目上下文、初始讲解和全部历史追问完整传入模型。
- **文档清理与验证**：删除开发日志尾部不再维护的边界与待办清单并按 15 条上限滚动归档；新增多轮消息构建与组件交互回归，`npm test`（47 文件 / 537 用例）、`npm run build`、`npm run lint`、`npm run format:check` 全部通过。

### 2026-12-18 17:14（UTC+8） · DeepSeek 思考深度与模型温度设置

- **默认与持久化**：确认 AI 默认渠道为 DeepSeek；[aiConfig.ts](../src/lib/aiConfig.ts) 新增思考深度（关闭 / 低 / 高 / 最高）与模型温度（0–2，默认 0.3）配置，旧 IndexedDB 配置读取时自动补齐默认值并校验范围。
- **请求与界面**：[aiClient.ts](../src/lib/aiClient.ts) 按 DeepSeek 档位发送 `reasoning_effort`，思考模式自动省略无效温度、关闭思考时发送用户温度，并提高高/最高档输出预算与超时；[AiAssistantSettingsCard.tsx](../src/components/settings/AiAssistantSettingsCard.tsx) 提供档位下拉与温度滑杆，讲解、错因归纳与自动批改统一读取配置。
- **验证**：补充配置校验/迁移、请求体档位与温度规则、连接测试非思考模式及 UI 守护用例；`npm test`（47 文件 / 535 用例）、`npm run build`、`npm run lint`、`npm run format:check` 全部通过。

### 2026-12-18 16:38（UTC+8） · 修复 AI 渠道 Key 串用与 DeepSeek 批量批改截断

- **渠道凭证隔离**：切换模型渠道时立即清空编辑态 API Key，要求填写对应渠道的 Key 后才能测试或保存，避免将旧渠道 Key 发往新渠道。
- **DeepSeek 批量批改**：按目标题数设置 2,048–32,768 token 输出预算，采用低推理强度与 JSON 输出模式；自动回填前校验本轮题目完整覆盖、回执绑定和正常结束状态，缺题或截断时阻止确认，编辑 JSON 后仍可手动回填。
- **回归验证**：新增 Key 切换隔离、动态输出预算、缺题检测与 token 截断测试；`npm test`（47 文件 / 533 用例）、`npm run build`、`npm run lint`、`npm run format:check` 全部通过。

### 2026-12-18 14:30（UTC+8） · 删除全部 AI 复盘复制文本入口

- **入口清理**：移除练习页顶部栏、桌面侧栏、解析面板、结算报告与移动端 Dock 的 AI 复盘 / 判分 Prompt 复制按钮，移除首页错题本、全库检索、学习记录页的 AI 复盘复制与分批复制，以及设置页「复盘模板」卡片；保留站内直连「AI 讲解 / 错因归纳 / AI 自动批改」、判分 JSON 回填与 JSON 格式示例复制。
- **代码收口**：删除 `homeReviewExport.ts`、`practiceReviewCopy.ts`、`PromptTemplateCard.tsx` 及异步剪贴板批处理辅助，[practiceReviewHelper.ts](../src/components/practice/practiceReviewHelper.ts) 仅保留站内 AI 单题与主观判分 Prompt 构建；[README.md](../README.md) 同步去除复制功能说明，历史 `promptTemplate` 同步字段仅作旧数据兼容保留。
- **验证**：更新 [aiAssistant.test.ts](../src/__tests__/aiAssistant.test.ts) 等回归守护入口彻底删除；`npm test`（47 文件 / 530 用例）、`lint`、`format:check` 与 `npm run build`（首屏 gzip 87.2 KiB / 100 KiB、离线负载 6.25 MiB）全通过。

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
