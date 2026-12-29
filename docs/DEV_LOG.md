# LearnLoop-PWA 开发日志

记录当前基线、长期架构红线与近期迭代，日期时间统一使用北京时间（UTC+8）。完整历史见 `git log`。

---

## 当前基线（截至 2026-12-29）

| 项目 | 当前状态 |
| --- | --- |
| 应用版本 | `v1.29.20`（[package.json](../package.json)） |
| 仓库与部署 | `vc7k8jhtvc-netizen/LearnLoop-PWA`（Public），GitHub Pages：`https://vc7k8jhtvc-netizen.github.io/LearnLoop-PWA/`（`main` 构建部署，`sync` 孤儿分支仅存加密 `progress.json`） |
| 技术栈 | TypeScript + Vite 8 + Preact 10 + 原生 CSS + IndexedDB + Web Crypto + Service Worker + ESLint 10 + Vitest 5 + Playwright + axe-core |
| 题库与讲义 | 注册类真题 1,751 题（0 隔离、135 张 WebP 配图）+ 2026 精讲讲义 348 讲（消防 269 讲 / 890 表 / 755 例题；注安其他安全 79 讲 / 21 表 / 91 例题）：消防实务 600 题（`acb3438d2fa9` / 讲义 `6e5960e7c48e`）、消防综合 600 题（`6a5a29941dba` / 讲义 `c4aa8b051312`）、消防案例 247 题（`07d342a5193e` / 讲义 `7e276400451b`）、注安其他安全 304 题（`eacb75633a27` / 讲义 `b66960963bd2`，100 讲义考点；2022 年 10/11 月分卷） |
| 自动化测试 | Vitest 63 文件 / 778 用例（覆盖率统计 `src/**/*.{ts,tsx}`，全局门禁 73/64/64/76）；Playwright + axe-core 54 条 E2E（Chromium 全量 54 + WebKit 关键路径，含 409 冲突恢复） |

---

## 关键架构决策（长期红线）

1. **纯静态离线优先与 BYOK AI**：无独立后端，AI 助手仅支持 DeepSeek（默认 `deepseek-flash`、思考深度 `high`、参考来源默认展示），讲解/追问声明服务端 `deepseek_web_search` 由模型按需联网检索，搜索结果不落盘；主观题仅批改已填写作答的题，直连与外部 AI 回执均强制绑定 `runId`/`answerDigest`，`finish_reason=length` 判失败。
2. **数据校验与按需加载**：题库与讲义强制 LF/无 BOM，由 `manifest.json` 联合校验 12 位 SHA-256、分卷 `paperKey`、配图白名单/具体替代文本、`linkedQuestionId`↔`lectureRef` 双向关联、随堂例题完整性与答案一致、notice 与答案键一致；首屏仅加载当前科题库，隐藏科目不参与后台预取/预热，其余讲义懒加载。
3. **端到端加密同步与凭证隔离**：云同步使用客户端 PBKDF2（600,000 次）+ AES-256-GCM（v2 自动 Gzip+AAD）并默认拒绝远端明文；同步凭证与 AI API Key 仅存 IndexedDB 专用键、不入导出与云端，普通改口令前验证远端、云清除保留墓碑后更新且显式备份恢复使用新标识，完整安全边界见 [SECURITY.md](./SECURITY.md)。
4. **本地持久化与崩溃恢复**：IndexedDB 与同代次 `localStorage` 退出镜像合并读取，设置/凭证经串行写队列与单事务落盘；`ErrorBoundary` 必须先成功导出快照并二次确认才允许清空恢复。
5. **样式体系与响应式断点**：Liquid Glass 浮层 + 高遮罩实体阅读卡，三态主题达 WCAG 2.2 AA；零 `@layer` 兼容 Safari 15.4+，主断点 `960px`（`<768px` 底栏、`44px` 触控热区），视图 CSS 按需懒加载，确认框统一 `ActionDialog`。
6. **确定性 CRDT 合并**：`merge.ts` 对草稿、主观评分、复盘批注与 `settledRuns` 墓碑执行可交换、可结合、幂等的 LWW 合并；普通备份导入保留原始时间戳参与 CRDT，恢复标记仅在对抗墓碑/清除时产生，合并入口双向保护墓碑冲突。
7. **三桶版本化 SW 与自愈**：构建期注入 64 位 SHA-256 摘要表、可见科目与批量预缓存策略，SW 执行 fail-closed 与 MIME 校验；跨版本数据戳失配返回 `409` 后客户端去 stamp 重取一次并校对 manifest SHA，不符时提示刷新页面；升级与旧媒体清理遵循网络门控并在在线时回退网络。
8. **判分、计时与自适应**：本地覆盖单选/多选/案例不定项（少选 0.5 封顶 1.5）/主观三态自评；计时器基于单调时钟切后台自动暂停；切换练习模式或修改主观题作答会清空旧自评状态，自适应按知识点 1/3/7/14/30 天跨天变式验证并同轮按最不利结果聚合（隔离题与待评题不计入）。
9. **纯 Hash 路由与首页顺序**：使用纯 Hash 路由保护 `./data/*` 相对路径与子路径部署；首页学习方式固定为「跟随讲义 / 历年真题 / 错题笔记 / 全库检索」（默认跟随讲义）。
10. **自动发布与 CI 门禁**：`bump-version.mjs` 按 Conventional Commits 自动同步版本与本日志基线，升版前执行 lint/单测（构建由 deploy 统一以 `npm run build` 执行，无版本变更不触发部署）；`deploy.yml` 以 `npm ci --ignore-scripts` 安装并执行安全审计、静态/题库/版本校验、限并发覆盖率（统计全部 `src/**/*.{ts,tsx}`）、构建预算及零重试 Chromium 全量 + WebKit 关键路径 + axe E2E 后部署 Pages。Chromium 覆盖全部用例，WebKit 聚焦真触摸/DPR3 的 440×956 移动基线、SW/离线、主题无障碍、AI 与同步安全，Actions 固定 40 位 SHA。

---

## 迭代记录

### 2026-12-29 19:35（UTC+8） · 工程性审查整改（三批：正确性、结构与测试门禁）

- 正确性与门禁：修复单符号 Huffman gzip 拒解、Markdown 转义/代码段与表格列解析漂移（表格拆分收敛到 `markdown.ts`），补考点列表 key 与按 `examConfig.fullScore` 判定整卷；移除不可达进度 hook 与 v1 pending-clear 写入路径，抽 `historyMaintenance`/缓存命名/主题色单源；云同步 `lastSyncedAt` 失败隔离并透传链式 trigger；miniDom 不支持的属性操作符抛错，WebKit 补跑 409 冲突用例；性能预算外置 `perf-budget.json`，auto-version 无变更跳过部署、deploy 统一 `npm run build` 入口；同步修正 SW 升级 E2E 对模板化 `CACHE_NAME` 的构建戳解析。
- 结构与测试：练习 Context 拆为运行/笔记/作答草稿三上下文；SW 可见科目、网络策略与缓存前缀改由构建期单源注入并把缓存辅助拆到 `public/sw-cache.js`；同步目标校验统一到 `storageSettings`；口令轮换在远端换钥后始终落盘新口令；拆出 `types/`、`vite-plugins/swStamp.ts`、`vitest.config.ts`、`promptPresets.ts`、`swOfflineProbe.ts`、`pendingClearRegistry.ts`、`syncRunPlan.ts`、`storageProgressMerge.ts`、`adaptiveCore/adaptiveCopy`、`aiGradeRepair.ts`、`validateActive.ts`、`latexTables.ts`、`markdownLinks/markdownTable.ts`；合并笔记/作答防抖为 `useDebouncedDraft`，动画/搜索标签改用 `useDebouncedValue`，收敛非规范 CSS 断点并加守卫；批次测试改为领域 case 模块并入聚合测试入口，源码守卫移入 `scripts/check-source-guards.mjs`，Python 共享工具抽到 `scripts/lib/pdf_extract.py` 并以事务写入替代逐文件写入。

### 2026-12-29 17:10（UTC+8） · Dependabot 检查时间固定、部署 CI 竞态与 apt 依赖安装加固

- `.github/dependabot.yml` 三个生态的 `schedule` 增加 `time: "10:00"` 与 `timezone: Asia/Shanghai`，替代默认 UTC 随机时刻，改为每月 1 日北京时间 10:00 检查依赖更新；并按 Prettier 规范使用单引号，修复部署流水线 `format:check` 失败。
- 修复 WebKit 部署 CI 偶发失败：题图/解析配图懒加载按钮补 `24px` 最小触控尺寸，避免未加载时 2px 按钮触发 axe `target-size` 违规；AI 偏好草稿断言改为 `expect.poll` 等待渲染后 effect 落盘，并补最小触控尺寸样式守卫单测。
- 联网核验 29 个讲义专属孤立考点后，统一讲义对现行 `GB/T 33000-2025` 的引用，并为保留的历史例题标注旧标准已废止，避免把旧一级要素答案当作现行口径。
- 加固 `deploy.yml` Playwright apt 依赖安装：镜像慢导致 `install-deps` 两次 `timeout` 退出 124 时，兜底改用 `archive.ubuntu.com` 单镜像（不再回落慢的 azure 镜像）并把重试预算从 300s 放宽到 420s。
- 统一 E2E 为 440×956/440×800 移动基线并拆分复合长用例，CI 采用 Chromium 全量 54 项 + WebKit 关键路径 20 项（执行项 96→74），保留 SW/离线、axe、AI 与同步安全门禁的同时降低 WebKit 重复与抖动。

### 2026-12-28 19:15（UTC+8） · 设置页文案与信息层级精简

- 按「控件为主、说明按需展开」重做设置页信息层级：AI、云同步、备份卡移除常驻长段说明与警示块，细节收进底部折叠的 `settingsDetails`；压缩字段标签、占位符、开关小字与口令轮换提示，减少文本墙。
- 同步更新备份卡与云同步卡两处明文导出提示的 E2E 断言文案，修复 Chromium/WebKit 双端 CI 失败。

### 2026-12-28 13:45（UTC+8） · 全量深度审计修复（数据/同步/业务/AI/UI/CSS/门禁）

- 修复审计确认问题：9 道题库答案/题干硬伤与 12 道争议题口径统一，重建讲义例题关联并补齐完整性校验（例题 823→846），同步 manifest 与 README；修复备份恢复/墓碑对称合并、模式切换评分残留、跳过题与错题口径、笔记覆盖、AI 回执绑定与渲染溢出、AI 弹窗软键盘与双请求槽、跨路由滚动/历史与设置返回恢复等。
- 补齐移动端真触摸/DPR3 基线、AI 主流程与真实 SW 409 冲突 E2E，覆盖率统计扩至全部 `src/**/*.{ts,tsx}`，CI 改用 `npm ci --ignore-scripts` 并在升版前执行校验，开发模式 CSP 放行 Vite 样式/HMR，同步 SECURITY/DEV_LOG 文档。

### 2026-12-28 10:25（UTC+8） · AI 助手简化为 DeepSeek 原生联网搜索、公式渲染与用户视角审计修复

- AI 助手仅保留 DeepSeek 通道（默认 `deepseek-flash`、思考深度 `high`、参考来源默认展示），讲解/追问声明原生 `deepseek_web_search` 按需检索；移除 OpenCode 及多模型渠道、中转 Worker、独立搜索模块与对应 UI/CSP/E2E，旧非 DeepSeek 配置自动丢弃密钥；AI 回复新增轻量 LaTeX 渲染并修复公式泄漏。
- 用户视角审计修复：恢复「复制本轮判分 Prompt」与覆盖全部题目的 JSON 示例，主观题仅批改已填写作答的题并提示覆盖范围；笔记追加防静默截断、追问后「重新生成」加确认、新增停止生成/用量显示、默认 `high` 与展示来源、补充费用与隐私说明、清理多渠道残留错误文案，并适配 iOS 软键盘视口；AI 解析现在把题目关联原图以 DeepSeek 多模态内容发送，图片加载失败时阻止无图解析。

### 2026-12-26 13:47（UTC+8） · 全量深度审计修复与注安法规复核

- 复核 304 题、32 个案例及 79 讲讲义，修复解析口径、标准编号、单位/表段/公式与 OCR 错漏，并按 2026-12-26 法规基准完成 85 道题合规提示（含 911090 争议提示），同步 manifest 与[法规核验报告](./SAFETY_BANK_LEGAL_AUDIT.md)。
- 全量修复审计问题：墓碑/恢复不再吞掉跨设备更新，拆分《其他安全》2022 年 10/11 月两卷并修正整卷统计；补全 AI 图像替代文本与全局批改预算、未知渠道 Key 隔离、口令远端校验、凭据跨标签页刷新、练习返回/焦点/读屏、SW 更新竞态、表格日期挖孔与题库勘误；同步完成四科题库/348 讲符号与 OCR 清理（m²/℃、引号括号与全半角标点统一、60 余处错字/选项错漏修正）、讲义密集表格列宽与表头粘连修复，并按标准原文复核保留“管窿”“汉语语言”“市政桥桥头”等规范原词；补充全量数据质量与表格渲染门禁测试；同步加固 Vitest 并发超时、零重试 E2E、真触摸移动上下文、覆盖率/离线预算及文档基线；补齐分卷后的案例 E2E 与题卡新可访问名称选择器，并将全局标题聚焦限制在顶层视图切换，避免抢占页签键盘焦点。

### 2026-12-25 15:55（UTC+8） · 注安题库与讲义专项质检修复

- 全量校对注安《其他安全》304 题与 79 讲讲义：修正错别字、OCR 错字与乱码（如“操怍/满定/饺链/注事/成化/过氯乙酸/跺”等）、公式下标与化学式、题干与案例的名称/数字矛盾，补齐 4 题残缺/缺失解析并修正 5 处表格（补表头、粉尘防爆标志、职责与发证机关表头及法条表述）。
- 修正 Q911190 标准全称后同步讲义原题锚点（原题反向关联 52→53）；同步 manifest 摘要与回归断言，并将讲义缺失表格/答案段落等需原书补录项列入质检结论。

### 2026-12-25 13:51（UTC+8） · 中级注安接入、题库导入与 OpenCode AI 接入

- 首页考试倒计时调整为中级注册安全工程师（2027-10-24），默认科目切换为《其他安全》并隐藏一消三科入口，检索热词与导出标题同步当前考试；AI 辅导与主观题判分改为读取当前科目，同时接入 OpenCode Go / Console 与 `opencode.json/jsonc` 本机导入。
- 导入 2020–2026《其他安全》8 套真题共 304 题、32 个案例、55 张原卷图表、21 个主题考点及 79 讲配套讲义（11 表、91 例题），新增 100 分仿真模考策略；完成全量质量修复，校正公式/下标、错别字、括号与接线图替代文本，讲义锚点改为全内容块与案例成组匹配（52 道原题反向关联、37 条错链清零），补强弱覆盖讲次关联并同步 manifest 与回归测试；同步 E2E 适配单可见科目与注安题库，将 OpenCode 导入面板改为按需挂载（规避 WebKit 隐藏子树冻结过渡）并补充对应断言。

### 2026-12-23 18:25（UTC+8） · 深度审计全量修复与门禁加固

- 修复全量审计发现：修正 Preact 下驼峰 SVG 属性导致首页/历史图表失真、600ms 交卷窗口错因标注丢失、设置返回路由与错题本筛选跨科目串用、AI 批改截断与摘要绑定不一致、提示词预算不收敛、检索/年度卷无障碍与 Toast 读屏静音等交互缺陷；同时消除长轮次逐键重算并收紧题库运行时校验与 WebCrypto fail-closed 完整性校验。
- 同步加固依赖覆写与 2027 考试倒计时、DeepSeek 配置版本化迁移与统一写队列、导出分卷/单文件 32 MiB 导入上限与 Python 抽取覆写保护，拆分大型练习组件与样式并补充练习 Hook 单测及按文件覆盖率门禁。

### 2026-12-22 · 更新第23号令法规复核提示

- 两科题库补充第23号令生效日期、条文变化与旧题答案适用范围提示，并同步更新 manifest 摘要。
