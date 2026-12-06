# LearnLoop-PWA 开发日志

记录项目基线、关键架构决策、每次迭代变更与后续待办，方便跨会话继续开发。日期与时间统一使用北京时间（UTC+8）。

---

## 当前基线（截至 2026-12-06）

| 项目 | 当前状态 |
| --- | --- |
| 应用版本 | `v1.10.2`（[package.json](../package.json)） |
| 仓库与部署 | `vc7k8jhtvc-netizen/LearnLoop-PWA`（Public），GitHub Pages 线上地址：`https://vc7k8jhtvc-netizen.github.io/LearnLoop-PWA/` |
| 分支结构 | `main`（前端源码 + 静态题库 + 自动部署）；`sync`（已重建干净孤儿分支 `0e9fc83`，仅存客户端加密后的 `progress.json`，写同步不触发 Pages 重建） |
| 技术栈 | TypeScript + Vite 6 + Preact 10 + 原生 CSS + IndexedDB + Web Crypto API + Service Worker + Vitest 4 + Playwright + axe-core |
| 本地进度持久化 | [useProgressPersistence.ts](../src/hooks/useProgressPersistence.ts) 统一处理本地写入、跨标签页采纳和退出镜像，由 [storage.ts](../src/lib/storage.ts) 合并 IndexedDB 和退出镜像 |
| 题库基线 | 一级注册消防工程师 **2021–2026 真题**（共 1,447 题，源自 `LearnLoop` 备份 `20261123` + `2026-11-24` 内容审计 + `2026-11-29` 2026 真题导入 + `2026-12-01` 全量题图补全与全池清零解除隔离 + `2026-12-02` 深度审计修复 + `2026-12-02` 2026 教材精讲班讲义全量重映射与离线讲义包关联 + `2026-12-03` 解析配图替代文本补全）：<br>• `fire_technical`：600 题（**600 可出题，0 题隔离**；含 2026 年真题 100 题 `903662`–`903761`、3 张题干图与 27 张解析配图存放在 `public/data/images/fire_technical/`；`sha: 07d07772dc69`），135 个讲义考点（119 讲 2026 教材精讲班 + 16 个真题补充考点，含 5 个暂无真题关联讲次；配套离线讲义包 `fire_technical_lectures.json` `lectureSha: a3080a8f4f69`，含 390 张表格与 295 道随堂例题）<br>• `fire_comprehensive`：600 题（**600 可出题，0 题隔离**；含 2026 年真题 100 题 `903762`–`903861`、38 张解析配图覆盖 35 题存放在 `public/data/images/fire_comprehensive/`；`sha: 7e7b8a7bfcbc`），97 个讲义考点（88 讲 2026 教材精讲班 + 9 个真题补充考点，含 4 个暂无真题关联讲次；配套离线讲义包 `fire_comprehensive_lectures.json` `lectureSha: 95e3f41c53e4`，含 221 张表格与 341 道随堂例题）<br>• `fire_case`：247 题（**247 可出题，0 题隔离**；36 个案例背景、139 道不定项选择 + 108 道主观简答，2021–2026 每年满分 120 分，12 张核验案例附图存放在 `public/data/images/fire_case/`；14 条已对照现行规范复核的 `verification_pending` 提示；`sha: ca9d5e3ef9f2`），15 个案例专题考点（`901–915`，0 孤立考点） |
| 核心源码与配置 | `src/`：组件、Hooks、业务逻辑与样式；`public/`：静态题库、离线讲义/题图、主题初始化与 Service Worker；`scripts/`：题库、讲义、原子写入与版本脚本；`.github/workflows/`：自动版本与 Pages 发布 |
| 自动化测试 | Vitest：`src/__tests__/` 下 33 个测试文件、307 项用例（覆盖率门禁 80/65/80/85）；Playwright + axe-core：`e2e/` 5 个领域 spec 共 26 条端到端回归，由 GitHub Actions 双端并行矩阵覆盖 Chromium 与 WebKit（52 项） |
| 协作规则 | [AGENTS.md](../AGENTS.md)：自动维护轻量开发日志与滚动归档；本地提交前运行 `npm test` 后执行 `npm run build`；全量 Chromium、WebKit 与 axe-core 门禁交由 GitHub Actions CI |

---

## 关键架构决策（后续改动请保持一致）

1. **纯静态离线优先、去 ChatGPT / 去云后端化**：不引入独立后端服务或数据库，所有刷题、草稿、判分与笔记均在本地浏览器完成；AI 复盘统一采用「一键复制结构化 Markdown」解耦。
2. **数据预扁平化、LF 归一化、按科优先加载与独立讲义包懒加载**：
   - 题库按科目存放在 `public/data/*.json`（由 `public/data/manifest.json` 索引），配套离线讲义正文拆分为独立的 `public/data/*_lectures.json`（在 `manifest.json` 中通过 `lectureFile` / `lectureSha` 索引，避免拖慢冷启动首屏并由 SW 随 `DATA_CACHE_NAME` 原子预缓存），[.gitattributes](../.gitattributes) 强制 `*.json` 与 `*.webmanifest` 统一使用 LF 行尾；[sync-manifest.mjs](../scripts/sync-manifest.mjs) 提供 `npm run data:check` 与 `npm run data:sync` 自动化校验及 `manifest.json` 同步工具（覆盖 LF 行尾、跨科 `canonicalId`/`sourceKey` 唯一性、选项与答案集合、题图/选项配图/解析配图相对路径与磁盘存在性、`substantive_issue` 隔离、纯图解析缺失替代文本告警、题目 `lectureRef` 锚点及讲义包结构与 `lectureSha` 校验）；[packLoader.ts](../src/lib/packLoader.ts) 与 [vite.config.ts](../vite.config.ts) 计算 SHA-256 前均通过 CRLF→LF 归一化（`normalizeLineEndingsToLfBytes`），并执行相对路径安全检查（含题目 `imagePaths`、选项 `imagePath` 与解析 `explanationImagePaths` 图片路径校验）、题目/选项/解析及讲义包严格结构校验（`validateLecturePack` 校验有限有序页码与正整数 `linkedQuestionId`，JSON 解析或结构校验失败时自动清理对应 `DATA_CACHE` 脏条目）、12 位 SHA-256 核验（失配自动触发一次 `cache: 'reload'` 恢复重试）与并发请求去重。
   - [App.tsx](../src/App.tsx) 启动时优先加载 `manifest.json` 与当前科目题库立即解锁首屏，将已校验题库写入版本化 `DATA_CACHE_NAME`，等待 SW 注册并完成 `clients.claim()`（`controllerchange`）后再于浏览器空闲期后台加载其余科目（配合 [packLoader.ts](../src/lib/packLoader.ts) 过渡期直读缓存，确保单次冷启动每套题库至多发生 1 次真实网络下载），按科目拆分加载与错误状态支持单科独立重试，且由 [data.test.ts](../src/__tests__/data.test.ts)、[packLoader.test.ts](../src/__tests__/packLoader.test.ts) 与 [syncManifest.test.ts](../src/__tests__/syncManifest.test.ts) 回归守护。
3. **客户端端到端加密与凭证 `localStorage` 隔离**：
   - 云同步通过 [crypto.ts](../src/lib/crypto.ts) 强制使用 **PBKDF2-HMAC-SHA256（600,000 次迭代）+ AES-256-GCM** 在本地加密 `SyncableProgress` 后再上传至 GitHub `sync` 分支（默认在载荷 `>= 512B` 且压缩后更小时生成 `v2` Gzip+AES-GCM 密文并将 `compression` 绑定至 GCM AAD、解压设 `32MB` 防爆上限，且在 Base64 解码与 PBKDF2 之前对 Gzip 密文及非压缩密文均施加严格长度/字节上限防护，运行时缓存盐采用 `crypto.getRandomValues`，100% 向后兼容 `v1` 密文解密；在缺少原生 `DecompressionStream` 的 Safari / iOS 15.4–16.3 环境由零依赖纯 JS [gunzip.ts](../src/lib/gunzip.ts) RFC 1952/1951 解压器无缝兜底），全入口统一经 `normalizeSyncPassphrase` 去除首尾空白并由 `isValidSyncPassphrase` 校验有效口令 ≥ 8 位，并对解码后的 `salt`（16B）/ `iv`（12B）/ 密文长度做严格校验；默认拒绝远端未加密明文自动合并（抛出 `RemotePlaintextError` 防降级/墓碑注入），仅在用户手动确认迁移（`allowPlaintextMigration: true`）后执行合并并密文覆写。
   - 云端自动同步由 [useCloudSync.ts](../src/hooks/useCloudSync.ts)（`CloudSyncController`）、[autoSync.ts](../src/lib/autoSync.ts) 与 [githubSync.ts](../src/lib/githubSync.ts) 协作驱动：覆盖未交卷答题草稿/切题/笔记防抖（`6s` 防抖 + `20s` 最小推送间隔 + `30s` 连续编辑兜底上限）、交卷/退出练习立即刷盘（`150ms`）、启动拉取合并、切后台同步刷盘（`visibilitychange` / `pagehide` 配合 [PracticeView.tsx](../src/components/PracticeView.tsx) 捕获阶段先落盘笔记）、回前台冷却拉取（`45s`）与断网重连自动补传（`online`），对链式续传设 `MAX_SYNC_CHAIN_DEPTH` 上限防无限递归（超限转为 dirty 待下次调度），在 `await saveProgress` 返回后复核 `progressResetEpoch`、`syncConfigEpoch` 与实时指纹比对（`stillDirty = latestFp !== remoteFp`）与外部并发合并采纳，结合内存级 ETag `If-None-Match` (`304`) / `SHA` 快照缓存避免重复 PBKDF2 解密，统一使用 `normalizeStrictSyncPath` 严格拒绝非法同步路径并将 HTTP 422 重试收敛为 `isMissingSha422Conflict` 缺失 SHA/并发新建冲突，且以 `GitHubSyncError` + 指数退避（`15s`–`300s`）区分可重试瞬态故障与鉴权/口令错误。高危「清除学习记录」额外经 [storage.ts](../src/lib/storage.ts) 持久化绑定目标仓库坐标（`owner`/`repo`/`branch`/`path`）的 `PendingCloudClear`（`pending-cloud-clear-v1`，IndexedDB + `localStorage` 双端兜底），在启动、联网恢复、配置切换、外部重置事件及普通同步中自动延续执行 `clearProgressRecords` + `clearProgressRecordsUpTo`（保留清除后离线新建记录），仅在远端加密写入与本地落盘双双成功后移除。
   - 同步载荷与历史轮次治理：在 [crypto.ts](../src/lib/crypto.ts) 与 [githubSync.ts](../src/lib/githubSync.ts) 设立加密前 `24 MB` 明文上限（`MAX_ENCRYPT_PLAINTEXT_BYTES`）与上传/拉取解码前 `16 MB` 密文信封上限（`MAX_ENCRYPTED_ENVELOPE_BYTES` / `MAX_ENCRYPTED_ENVELOPE_B64_CHARS`），配合 `8 MB` / `200` 轮软告警与 [historyArchive.ts](../src/lib/historyArchive.ts) 提供导出优先的历史轮次归档与保留策略（归档 JSON 可经 [backupSnapshot.ts](../src/lib/backupSnapshot.ts) 重新导入，本地已归档轮次写墓碑同步精简云端）。
   - GitHub Fine-grained PAT 与加密口令（`SyncCredentials`）**仅保存于本机 IndexedDB 专属键 `sync-creds-v1`**（一次填写长期免重输、不随本地备份导出），严禁写入 `localStorage`；无 IndexedDB 或隐私模式拦截（`SecurityError` / `InvalidStateError`）下写入非空密钥将显式拒绝且不更新内存已解锁状态，而不含密钥的非敏感 `LocalSettings` 经 `sanitizeSettingsForStorage` 白名单过滤后同步落盘至 `localStorage['learnloop:prefs-v1']` 作为真实回退（仅双端均失败时显式报错）；[storage.ts](../src/lib/storage.ts) 与 [theme-init.js](../public/theme-init.js) 启动时自动清除历史遗留的 `localStorage['learnloop:settings-v1']`，并将旧版 IndexedDB `settings-v1` 中的 `githubToken` 自动迁移至 `sync-creds-v1` 后净化原记录。
   - [index.html](../index.html) 启用严格 CSP（移除所有内联脚本，外置 [theme-init.js](../public/theme-init.js)，限定 `connect-src 'self' https://api.github.com`）与 `Referrer-Policy: no-referrer`。
4. **本地耐久存储、跨标签页同步与防抖队列**：[storage.ts](../src/lib/storage.ts) 在读取时合并 IndexedDB 和 `localStorage` 中的有效进度，按记录时间及删除标记解决冲突。退出和降级写入为镜像分配写入标识，供后续 IndexedDB 事务识别和吸收，并保护事务期间出现的新镜像。[useProgressPersistence.ts](../src/hooks/useProgressPersistence.ts) 采纳跨标签页更新，处理重置、退出刷盘和保存失败提示，向云端调度转交本地变更。刷题笔记采用 350ms 防抖并在切题、交卷、失焦、卸载或退到后台时刷盘。崩溃恢复快照可在设置页导入。
5. **Apple Liquid Glass 液态玻璃双层外观、三态主题与多端响应式布局**：
   - 采用「浮层/导航液态玻璃（毛玻璃 + 内高光）+ 静态阅读表面高遮罩实体卡」双层结构，默认日间雾蓝（`#eef4fc`），支持在日间、深空夜间（`#070a10`）与「跟随系统」三态间切换（`localStorage['learnloop:theme']` 持久化 `'light' | 'dark' | 'system'`，[theme-init.js](../public/theme-init.js) 与 [App.tsx](../src/App.tsx) 同步更新全部 `meta[name="theme-color"]` 与 iOS 状态栏）；以 Apple 钴蓝（日间 `--brand: #005cc2` / 夜间 `#69d4ff`）为主强调色，保留「衬线标题/题干/解析（`--font-serif`）+ 无衬线界面控件与等宽数字（`--font-sans` / `tabular-nums`）」排版层次；语义色、Hero 渐变、不透明 Toast 与回退规则（`prefers-reduced-transparency` / `prefers-contrast` / `pointer: coarse`）统一保持 WCAG AA（≥ 4.5:1）；独立覆盖层 `glass.css` 已合入各模块样式文件，[responsive.css](../src/styles/responsive.css) 固定最后加载并收敛全部 `@media (hover: hover)` 规则。
   - 主导航采用 `960px` 主断点：`>= 960px` 为 `232px` 左侧固定导航栏 + 右侧内容区；`< 960px` 使用紧凑顶栏，其中 `< 768px` 为原生底部 `TabBar`，`768–959px` 保留横向顶栏导航；`.topbar`、`appMainSlot` 与页面留白随断点切换，`html` 继续配置 `scroll-padding-top` / `scroll-padding-bottom` 保护自动滚动留白。
   - 刷题工作台断点 `960px`：`< 960px` 为单栏阅读卡片 + 固定底部操作坞 + 模态题卡抽屉 + 切题 `window.scrollTo` 回顶；`>= 960px` 为单栏专注阅读 + 头部按需展开的题卡/笔记侧栏，切题重置 `.readingPane.scrollTop`。
   - 交卷前核对：未结算练习的所有交卷入口先进入可逐题返回修改的摘要对话框，展示已答、留空和笔记统计；摘要不额外揭晓答案；原有「逐题看」核对流程不受影响。顶部进度条按已答题数计算，结算页标题区分错选、漏选及错漏混合，但持久化判分仍保持原有四态口径。
6. **确定性可交换合并、深度一致性校验、两步安全恢复与分桶离线冷启动**：
   - [merge.ts](../src/lib/merge.ts) 独立记录 `DraftItem.noteUpdatedAt`，引入确定性内容 tie-breaker（含 `paperYear`/`isFullPaper`）保证 `merge(A, B) === merge(B, A)`，统一 `settledRuns` 墓碑判定为 `>=`，提供键序无关的 `canonicalProgressFingerprint` 供同步变更检测；`sanitizeProgressWithReport` 逐层深度校验并检查 `SettledRun` 题号集合/去重/计数与分值汇总、`SettledItem` 得分与 `outcome`/`selected` 一致性、`ActiveRun` 整数未越界索引与草稿键归属、拦截 `__proto__`/`constructor`/`prototype` 危险键并隔离损坏记录；顶层 [ErrorBoundary.tsx](../src/components/ErrorBoundary.tsx) 配合 [download.ts](../src/lib/download.ts) 提供严格两步安全恢复流程（导出失败立即中止重置并保持进度不变；导出后需用户勾选确认并二次确认影响范围方可执行清空）。
   - [vite.config.ts](../vite.config.ts) 在构建结束时从 `manifest.json` 动态收集全部科目包及配套讲义包（`lectureFile`）、计算 LF 归一化 `manifest.json` 哈希生成 `__DATA_STAMP__`、通过 `computeAppShellBuildStamp` 对 `dist/assets/` 的 JS/CSS 产物及全部 `CORE_ASSETS` 静态壳文件联合求哈希生成 `__BUILD_STAMP__`，并通过 `collectMediaAssets` / `computeMediaStamp` 收集 `dist/data/images/**` 题图与解析图并计算确定性内容哈希 `__MEDIA_STAMP__` 一并注入 [sw.js](../public/sw.js)；SW 将纯 App Shell（`CACHE_NAME = 'learnloop-pwa-__BUILD_STAMP__-__DATA_STAMP__'`）、`./data/manifest.json` + 题库包 + 离线讲义包（`DATA_CACHE_NAME`，install 阶段采用 `Promise.allSettled` 尽力预缓存避免单包瞬态波动阻断外壳安装）与 `./data/images/` 题图资源（`MEDIA_CACHE_NAME = 'learnloop-pwa-media-__MEDIA_STAMP__'`，在 `activate` 与 `PRECACHE_MEDIA` 消息中后台尽力预缓存，运行时 Cache-First + 200 条 FIFO 上限，纯文本勘误发布不失效图片缓存）彻底分桶，防止连续发版期活跃旧 SW 把新版 HTML 写入旧桶并与旧 `DATA_CACHE_NAME` 混配；预缓存响应经 `isCacheableResponse` 严格过滤（`status === 200 && type === 'basic' && !redirected`），导航采用基于 `CACHE_NAME` 的**版本化发布原子 Cache-First**，其余静态资源亦采用 Cache-First（全路径 `cache.match` 启用 `{ ignoreVary: true }` 规避 `crossorigin` 模块资源因 `Vary` 导致的离线 503，支持 `cache: 'reload'` 强制绕过缓存）；离线未命中统一返回 `503`，且仅清理自身 `learnloop-pwa-` 前缀缓存；[swRegister.ts](../src/lib/swRegister.ts) 以 `{ updateViaCache: 'none' }` 注册 SW、跟踪注册/安装与 `update_available` 状态，通过 [App.tsx](../src/App.tsx) 与 [SettingsView.tsx](../src/components/SettingsView.tsx) 提供非打扰升级入口与 `applyServiceWorkerUpdate` 平滑切换刷新，并在注册失败时明示「离线缓存不可用」。
7. **不触发冗余 CI、最小权限、供应链固定与 E2E/axe 回归门禁**：[deploy.yml](../.github/workflows/deploy.yml) 在 `pull_request` / `workflow_dispatch` 时运行，并在 Auto Version Bump 成功完成后通过 `workflow_run` 以版本任务产物中记录的 commit SHA 执行构建与部署（避免同一代码重复构建）；自动版本工作流与 PR 对纯文档提交配置 `paths-ignore`，顶层权限最小化为 `contents: read`（`pages: write` / `id-token: write` 仅授予 `deploy` job），全部 GitHub Actions（含 `actions/cache@v4.3.0`）均固定到不可变 40 位 commit SHA；CI 依次执行 `npm audit --audit-level=high && npm audit --omit=dev --audit-level=moderate` 分级安全审计、覆盖 `src`/`vite.config.ts`/`playwright.config.ts`/`e2e` 的 `npm run typecheck`、`npm run data:check` 题库与索引校验、Vitest 单元测试、`npx vite build` 构建与由零依赖自签名 HTTPS 服务（[e2e-https-server.mjs](../scripts/e2e-https-server.mjs)）托管的 Playwright 桌面 Chromium + WebKit HTTPS + axe-core WCAG 2.0/2.1/2.2 A/AA 端到端回归测试（双端并行 `matrix.browser: [chromium, webkit]`，`26 条 × 2 端 = 52 项`，含用例内现代手机视口专项回归），本地 `npm run build` 同步串联 `npm run data:check && tsc --noEmit && vite build`。
8. **v1.3/v1.4 进度兼容扩展、可见性计时、轻量间隔巩固与安全 Hash 返回**：
   - `DraftItem.flagged`、`SettledItem.flagged`、`ActiveRun.elapsedMs` / `timerLimitSec`、`SettledRun.elapsedMs` 与 `SyncableProgress.starredQuestions`（按 `updatedAt` + tie-breaker 执行可交换 LWW 合并）全部保持 `schemaVersion: 1` 向前/向后兼容，旧版本或空字段无痛合并。
   - [usePracticeTimer.ts](../src/hooks/usePracticeTimer.ts) 监听 `visibilitychange` / `pagehide` 在切后台时自动暂停并防抖落盘净耗时，真题整卷与 120 分随机模考（`scopeKind: 'mock'`）默认启用 `9000s`（150 分钟）温和倒计时（余 30m / 10m / 0m 柔和 Toast 提示，不强制收卷）。
   - [stats.ts](../src/lib/stats.ts) 按既有结算流水推导「错题（`wrong`）→ 答对一次进入巩固（`consolidating`）→ 3 天后（`259,200,000ms`）到期提醒 → 连续答对 2 次掌握（`mastered`）」周期，`buildHistoryDiagnostics` 与 [HistoryDiagnosticsPanel.tsx](../src/components/history/HistoryDiagnosticsPanel.tsx) 基于纯 SVG 渲染得分率走势、单/多选统计、TOP 10 薄弱考点一键重练（含直达对应讲义）与全站按题去重的「错因画像」分科重练；该层仍为单题历史口径，首页「知识点自适应」使用第 9 条的独立调度。
   - [App.tsx](../src/App.tsx) 采用纯 Hash 路由（`#/home`、`#/history`、`#/settings`、`#/practice/<runId>`）绑定 `popstate`/`hashchange` 响应系统/浏览器返回并自动触发交卷前退出异步同步，严禁改写 `location.pathname`，保护静态相对 `./data/*.json` 资源寻址与 GitHub Pages 子路径部署；阅读字号通过 `document.documentElement.dataset.fontScale`（`normal`/`large`/`xlarge`）局部放大题目与解析字号而不挤压顶/底导航栏。
9. **知识点级自适应与复盘证据链**：[adaptive.ts](../src/lib/adaptive.ts) 从既有结算流水派生主考点的复习状态，按薄弱和到期考点分配题量。同题至少间隔 24 小时，到期优先用变式做跨日验证，按 1/3/7/14/30 天逐档延长间隔，覆盖证据不足时停在 3 天。配合 [useReviewRefreshClock.ts](../src/hooks/useReviewRefreshClock.ts) 基于有界定时器（1 小时上限防 32 位延迟溢出）及 `visibilitychange`/`pageshow` 回前台事件，在页面长期保持打开跨越复习时间边界时自动刷新自适应与单题巩固到期状态。原 [stats.ts](../src/lib/stats.ts) 的单题历史仍用于记录、错题本和诊断，不替代知识点调度。新增 [MistakeAnnotationPanel.tsx](../src/components/practice/MistakeAnnotationPanel.tsx)、[mistakeAnnotations.ts](../src/lib/mistakeAnnotations.ts) 与 `SettledItem.reviewNote` / `mistakeAnnotation`：交卷时的 `note` 作为只读证据保留，交卷后的补记与结构化错因独立合并，并经 `buildCanonicalMistakeAnnotations` 统一聚合至历史记录「错因画像」、错题本按错因筛选/预览、笔记手册导出及首页/检索 AI 复盘 Markdown 复制；继续使用 `schemaVersion: 1` 的可选字段兼容旧备份。

10. **数据恢复与 SW 媒体预缓存边界（Issue #15 Batch 1）**：云同步配置以目标绑定（owner/repo/branch/path）+ epoch 双重复核，待清库意图必须 IndexedDB 与 localStorage 双端删除成功后才可移除；用户显式导入备份时采用“保留墓碑的 CRDT 合并”之外的独立恢复路径，对冲突轮次生成新 runId 并推进笔记/收藏时间戳。Service Worker 的 80 张题图不再阻塞 activate，改由前端空闲消息触发、5 个并发 worker 与 12 秒单请求超时保护。
    设置页单独查询当前发布的题图缓存数量。手动下载与自动预缓存复用同一次任务，下载结束后回报实际缓存结果。离线重开时可直接通过 Cache Storage 检查当前数据包和题图缓存。

11. **学习状态与输入边界（Issue #15 Batch 2）**：错因补充说明使用 600ms 防抖并在切题、卸载、切后台与复制复盘前显式刷盘；显式空写不再生成墓碑。知识点自适应对当前错题优先重考并以 1 天冷却替代 7 天死锁，隔离题流水不再参与调度；巩固期 deadline 基于首次有效答对时间。计时器统一采用 performance.now 单调时钟，并在每次读取耗时时对休眠gap封顶。

12. **无障碍与工程卫生（Issue #15 Batch 3）**：讲义抽屉与练习弹层统一使用 44px 热区，焦点陷阱以 getClientRects 和计算样式判定可见性，桌面断点自动关闭移动抽屉；表格挖空、讲义检索作用域和 375px 顶栏均按窄屏约束处理。讲义与 Markdown 解析表格中，仅占首列的单元格水平、垂直居中。结构化表格按合并后的网格定位首列，键值表沿用该坐标推断行头，跨列说明按正文对齐。最小表宽随列数与阅读字号调整，宽表在表格区域横向滚动。暗夜色板、输入边框、Safari 遮罩前缀、常驻 aria-live 与 Shift+A–E 非限时排除键共同满足 WCAG 2.2 AA；设置页可关闭字符快捷键，方向键与 Enter 仍可使用；构建期校验真题与讲义例题的双向关联，E2E axe 门禁纳入 moderate。

13. **语义版本自动发布与版本化部署**：[bump-version.mjs](../scripts/bump-version.mjs) 根据 Conventional Commits 推导 major/minor/patch，校验并同步 package.json 与 package-lock.json，并在版本提交前同步当前基线版本号（不再插入空泛自动升版流水记录）；[auto-version.yml](../.github/workflows/auto-version.yml) 以 chore(release) 提交同步 package.json、package-lock.json 与开发日志，并从最近一次版本提交之后的 Conventional Commits 推导下一版本；不创建 Git 标签。应用版本由 [vite.config.ts](../vite.config.ts) 注入设置页；[deploy.yml](../.github/workflows/deploy.yml) 读取对应运行及尝试次数上传的提交 SHA，再检出、测试和部署该提交。

---

14. **清除、离线更新与版本发布的一致性**：待清除请求按目标和操作 ID 单独持久化。旧标记继续读取，弃卷操作只影响草稿。进度封套以重置代次隔离跨页写入，应急还原合并同代双槽。Worker 校验应用壳和同代数据，新构建接管时保留一代旧入口及其题包供已启动的页面使用。受控页面和预缓存任务复用同一静态数据包的进行中下载，显式重试仍可绕过缓存。页面若发现现有控制器仍在激活，会在激活完成后重新探测离线数据。自动升版和 Pages 发布均验证主线提交，README 摘要改动独立执行题量一致性检查。

15. 学习方式标签依次为「按讲义出题」「历年真题」「错题笔记」「全库检索」，默认选中「按讲义出题」，键盘导航与显示顺序一致。标签选中状态的文字和底色同步切换，过渡只作用于边框。讲次默认按讲义目录排序。自适应和跨年仿真模考使用学习进度卡中的主操作入口，模考策略在弹窗中选择。设置页清除操作在弹窗中选择范围、导出备份和确认，关闭时恢复焦点。

16. **搜索、讲义与练习视图的模块边界**：全库检索保留 [FullTextSearchTab.tsx](../src/components/home/FullTextSearchTab.tsx) 作为状态与跨科目聚合入口，将控制区、题目结果、讲义结果和共享类型/高亮分别下沉到 `src/components/home/search/`；讲义抽屉保留加载、滚动定位和抽屉交互，将内容块渲染与过滤/展开辅助拆到 [LectureBlockList.tsx](../src/components/lecture/LectureBlockList.tsx) 与 [lectureDrawerHelpers.tsx](../src/components/lecture/lectureDrawerHelpers.tsx)。练习页通过 [PracticeContext.tsx](../src/components/practice/PracticeContext.tsx) 向头部、移动端抽屉、题卡、笔记、侧栏和交卷弹窗共享派生状态与操作，顶层继续持有运行、计时和提交生命周期。样式层已移除叠加覆盖文件 `glass.css`，将 Liquid Glass 样式原生合入 `tokens.css`、`base.css`、`home.css`、`practice.css`、`lecture.css`、`settings.css` 与 `responsive.css`（`responsive.css` 保持最终引入），全站确认弹窗统一使用 `ActionDialog`（零 `window.confirm`）。

---

## 迭代记录

### 2026-12-06 12:15（UTC+8） · 全库多维只读审计修复（P1–P3 共 72 项，F-01–F-72）

- **安全、持久化与云同步**：CRDT `merge.ts` 增加 `restoredRunIds` 归档恢复防复活、`DraftItem.textAnswerUpdatedAt` 独立合并、同时间戳 `aiComment`/`rubricScores` 细粒度 tie-breaker 与安全键过滤；`progressSanitize.ts` 拒绝客观题携带主观 `gradingStatus` 并清理空 `reviewNote`；`storage.ts` 增加 IDB 修订号确认、重置代次过滤、大小写无关同步目标比对与 legacy v1 清理；`githubSync.ts` 在 `RemotePlaintextError` 携带 `sha`/`summary` 并防 TOCTOU、拒绝未知未来信封与空 200 响应；`useCloudSync.ts` 互斥保护 `rotatePassphrase` 与超限链式重调度；`crypto.ts`/`backupFile.ts` 强化解码前 `salt`/`iv` 与体积校验；`aiGradeImport.ts` 改为线性 O(n) 栈扫描；`exportNotes.ts` 转义 `<`/`>`，`QuestionStem`/`ExplanationText` 校验相对图片路径。
- **业务判分、PWA 与 UI/A11y**：`scoring.ts` 钳制 `manualScoreOverride`、要点半分向下取整至 0.5 并消除 `-0`；`stats.ts` 精确匹配 120 分 `case_3_3` 模考并排除 `pending` 待评分母；`sw.js` 加强 `hadExistingShellCache`/图片 MIME/循环 FIFO 裁剪与 `WeakMap` 缓冲；拆分 `historyArchiveFormat`/`historyDiagnostics`/`mediaCacheStatus` 使主包由 `293.92 kB` 降至 `290.58 kB`（gzip `92.78 kB`）；补齐 44px 粗指针热区、`1200px` 三栏案例断点、`--input-border`、双常驻 `aria-live`、`useFocusTrap` 懒回焦、`useHorizontalSwipe` 边缘防冲突、快捷键隔离与 `@media (hover: hover)` 收敛。
- **题库、CI 与文档回归**：修复 `extract-fire-case.py` 否定词守卫与单位边界（更新 33 条要点关键词），补充 12 题旧规 `verification_pending` 提示，修正 `Q903291`/`Q903394`/`Q903509`/`Q903555`（`XF/T 1463`）/`Q903578`（`1#`/`2#` OCR）/`Q903649` 错字与全库 `㎡`→`m²`、`°C`→`℃`、`m2`→`m²`、引号与混配括号（`fire_technical: 07d07772dc69`、`fire_comprehensive: 7e7b8a7bfcbc`、`fire_case: ca9d5e3ef9f2`）；加固 `deploy.yml`/`auto-version.yml`/`e2e-https-server.mjs`/`write-files-atomically.mjs`/`bump-version.mjs` 与 `.nvmrc`（`22.14.0`）；消除全部 `waitForTimeout` 并新增 `auditFixes3.test.ts`（14 用例）。`data:check`、`version:check`、`format:check`、`lint`、`typecheck`、`test:coverage`（33 文件 / 307 用例，84.42%/75.1%/87.95%/88.18%）、`build` 与 Playwright 双端全量 E2E（Chromium 26/26 + WebKit 26/26 = 52/52）全部通过。注：ESLint v10 升级（`F-52`）因共享 `node_modules` 锁定 `eslint@9.39.5`（0 漏洞）暂保留，待上游执行 `npm install -D eslint@^10 @eslint/js@^10`。

### 2026-12-06 09:06（UTC+8） · 自动版本升级至 v1.10.1

- **版本同步**：package.json 与 package-lock.json 已同步，当前基线版本更新为 v1.10.1。
- **版本校验**：版本脚本已确认 package.json 与 package-lock.json 一致；自动版本工作流只同步版本号与日志，不创建标签。
### 2026-12-06 08:25（UTC+8） · 《消防安全案例分析》14 条现行消防规范复核回写

- **规范口径修订与勘误**：回写 `scripts/extract-fire-case.py` 并重抽 `public/data/fire_case.json`（`sha: cd74ed673125`，同步 `manifest.json`）：按 `GB 55037-2022` 修订 `Q910195`（§7.1.10(3)(4) 直通室外地面楼层 `2.00h` 无开口隔墙及各层入口标识）与 `Q910244`（§4.2.2(3) 直接服务于生产、`2.00h` 隔墙、§6.4.3(8) 门不低于乙级并移除过期水印评分要点）；勘误 `Q910197` 第⑥条（依 `GB 50974-2014` §11.0.19 移除“未设置消火栓按钮”计分，重配 5 条要点合计 4.0 分）；修复 `Q910026` 参考答案断行错位与 `Q910175` D 项净高算式（`4.5m×10%`）；将 `MANUAL_RUBRIC_OVERRIDES` 扩至 12 题（总要点维持 421 条），全部 14 条 `MANUAL_NOTICES` 细化精确条文号并标注 `Q910176` 等复核结论（保持 0 题隔离）。
- **回归验证**：`src/__tests__/caseAnalysis.test.ts` 新增 14 条规范复核回写守卫用例；`data:check`、`format:check`、`lint`、`typecheck`、`npm test`（32 文件 / 293 用例）与 `build` 全绿。

### 2026-12-05 23:18（UTC+8） · 《消防安全案例分析》题库 P1/P2/P3 质量精修与回归守卫

- **脚本与题库修复**：更新 `scripts/extract-fire-case.py` 并重抽 `public/data/fire_case.json`（`sha: 57e5aa02852d`，同步 `manifest.json`）：补标 `Q910176`、`Q910244` 过期/新规 `notice`（12→14 条）；`MANUAL_RUBRIC_OVERRIDES` 原子重切 9 道主观题要点（407→421 条，消除单条要点与碎片切分）；修复 15 处 `#` 号 OCR 误识、选项重复前缀 `E、`、`Q910004` 题干重复短语、叠字/漏字及 `Q910139` 无配图「如图」引用；`assign_kp_ids` 改为题内文本优先并收紧 `KP 906/909/914` 正则（修正 47 题跨系统串标）；全库统一 `m²`/`m³`/`℃`/`×`、中英文引号与括号、2026 估分抬头、2025 `答：` 前缀与 35 题干尾标点。
- **回归验证**：`src/__tests__/caseAnalysis.test.ts` 新增内容与格式质量守卫用例；`data:check`、`format:check`、`lint`、`typecheck`、`npm test`（32 文件 / 292 用例）与 `build` 全绿。

### 2026-12-05 20:08（UTC+8） · 自动版本升级至 v1.10.0

- **版本同步**：package.json 与 package-lock.json 已同步，当前基线版本更新为 v1.10.0。
- **版本校验**：版本脚本已确认 package.json 与 package-lock.json 一致；自动版本工作流只同步版本号与日志，不创建标签。
### 2026-12-05 20:02（UTC+8） · 引入《消防安全案例分析》全套真题与主观题判分闭环

- **题库抽取与契约扩展**：新增 `scripts/extract-fire-case.py`，由 2021–2026 真题 PDF 抽取生成 `public/data/fire_case.json`（`sha: 62915cc469cd`，LF 行尾，36 案例 / 247 题：139 不定项 + 108 主观简答，每年严格 120 分，15 考点 0 孤立，12 张 `public/data/images/fire_case/*.jpg` 附图与 12 条 `verification_pending` 规范提示）；同步 `manifest.json`、`README.md`、`src/types.ts`、`dataContract.mjs`、`packLoader.ts` 与 `sync-manifest.mjs`。
- **判分、CRDT v2 同步与 AI JSON 回填**：`scoring.ts` 支持 `indefinite_choice`（1–5 正确项、少选 0.5 封顶 1.5、错选 0）与 `short_answer`（三态 `0/0.5/1` 要点清单、±0.5 手动改分、模考 `pending` 待评）；新增 `src/lib/aiGradeImport.ts`（Markdown/散文 JSON 提取、原型污染防御、重复/客观题拦截、1000 码点代理对安全截断）；`progressSanitize.ts` 与 `merge.ts` 单调升级 `schemaVersion: 1 | 2` 并实现 `SubjectiveGradeBundle` 可交换 LWW 合并（同时间戳 `self > ai_assisted > pending`）。
- **分栏工作台、搜索、模考与诊断**：新增 `CaseMaterialPane`（`>=960px` 独立滚动分栏且同 `caseId` 保滚动位置、`<960px` 折叠条 + 焦点陷阱抽屉）、`SubjectiveAnswerCard`（本地关键词高亮、文本框快捷键隔离、`Ctrl/Cmd+Enter` 核对、留空直评）、`SubjectiveRubricPanel` 与 `AiGradeImportModal`；适配分组题卡、组内保序乱序、Prompt 按 `caseId` 背景去重与 `case_grading` 模板、背景全文搜索与三科联查、`case_3_3` 模考（180 分钟）、`HistoryDiagnosticsPanel` 不定项/主观得分率与 `exportNotes`；补齐 Liquid Glass 样式与 `>=44px` 移动触控热区。
- **验证**：`data:check`、`format:check`、`lint`、`typecheck`、`test:coverage`（32 文件 / 291 用例，Stmts 84.30% / Branch 74.75% / Funcs 87.78% / Lines 88.12%）与 `build` 全绿；Playwright + axe-core WCAG 2.2 AA 全量回归中 `case-analysis.spec.ts` 双端 8/8 通过，WebKit 26/26 全通（`17. LectureDrawer` 复测通过），Chromium 25/26 通过（`sync-storage-sw` 云同步用例因沙箱无外网致 `navigator.onLine=false`，WebKit 同用例已过）。

### 2026-12-05 16:07（UTC+8） · 自动版本升级至 v1.9.1

- **版本同步**：package.json 与 package-lock.json 已同步，当前基线版本更新为 v1.9.1。
- **版本校验**：版本脚本已确认 package.json 与 package-lock.json 一致；自动版本工作流只同步版本号与日志，不创建标签。
### 2026-12-05 15:58（UTC+8） · 自动版本升级至 v1.9.0

- **版本同步**：package.json 与 package-lock.json 已同步，当前基线版本更新为 v1.9.0。
- **版本校验**：版本脚本已确认 package.json 与 package-lock.json 一致；自动版本工作流只同步版本号与日志，不创建标签。
### 2026-12-05 15:50（UTC+8） · 规范表抽背、教材分篇掌握度、首屏分包与并行 E2E CI

- **PWA 完善与收尾**：生成 72% 安全区专用 `maskable` PNG 图标（`icon-maskable-192/512.png`），同步 `manifest.webmanifest`（新增 3 条桌面 `shortcuts` 快捷直达）、`sw.js` 与 `vite.config.ts`；`useHashRoute.ts` 支持 `#/home?tab=kp|annual|bank|search` 并与首页标签同步；抽取 `src/hooks/useThemeMode.ts`；同步 `README.md`。
- **一消备考增益**：新增 `src/lib/tableDrill.ts`、懒加载 `TableDrillDrawer.tsx` 与独立 `table-drill.css`（支持分篇、检索、收藏高频表持久化 `LocalSettings.starredTableIds`、随机抽背、数字挖空重盖与直达原讲义，窄屏 320/390px 零溢出）；`KnowledgePointsTab` 新增「纯讲义 (N)」筛选与清晰标识（冷启动不预拉讲义包）；`stats.ts` 新增 `partBreakdown` 教材分篇掌握度并在 `HistoryDiagnosticsPanel` 展示分篇进度条与一键重练错题。
- **首屏分包与样式去重**：懒加载 `PracticeView`、`FullTextSearchTab`、`TableDrillDrawer` 及旧版 Safari `gunzip.ts` 兜底，主入口 `index-*.js` 由 `358.63 kB`（gzip `115.44 kB`）降至 `265.60 kB`（gzip `85.71 kB`，**-25.9%**）；合并 `base.css`/`lecture.css`/`settings.css`/`practice.css` 全部 6 处重复顶层单选择器（`src/styles/` 重复清零）。
- **工程与验证**：`e2e/app.spec.ts` 拆分为 `e2e/helpers.ts` + 4 个领域 spec（同步 `batch3.test.ts`）；`deploy.yml` 升级为 `build` + 并行 `e2e` matrix（`chromium`/`webkit`）+ `deploy`；通过 `data:check`/`typecheck`/`lint`/`format:check`/`test:coverage`（31 文件 / 277 用例，Statements 85.01% / Branches 75.89% / Functions 87.58% / Lines 88.50%）/`build` 与 Playwright + axe-core 回归（WebKit 22/22 通过，Chromium 21/22 直接通过，云同步用例仍因沙箱无外网网卡致 `navigator.onLine=false`）；修复 Chromium 中懒加载练习工作台尚未挂载便读取选项的 E2E 竞态，增加选项可见性守护断言。

### 2026-12-05 15:07（UTC+8） · 自动版本升级至 v1.8.5

- **版本同步**：package.json 与 package-lock.json 已同步，当前基线版本更新为 v1.8.5。
- **版本校验**：版本脚本已确认 package.json 与 package-lock.json 一致；自动版本工作流只同步版本号与日志，不创建标签。
历史记录见 [DEV_LOG_ARCHIVE.md](./DEV_LOG_ARCHIVE.md)。

---

## 已知边界与后续待办

- **待用户手工清理或实机验证**：
  - [x] 已删除并重建干净的孤儿 `sync` 分支（`sync@0e9fc83`，不含旧明文提交）；如历史曾使用过旧 Fine-grained PAT，请在 GitHub 手动轮换生成新 PAT。
  - [x] iPhone 实机 Safari「添加到主屏幕」后的首次离线冷启动、新品牌图标展示、软键盘弹出与剪贴板复制手感确认。
  - [x] 填入 Fine-grained PAT 与 ≥8 位加密口令后，在 iPhone 与 Windows 间完成一次端到端 AES-256-GCM 双向合并同步验证。
- **后续可按需扩展（保持极简，用得到再做）**：
  - [x] 已补齐原卷 68 张题图与解析配图，并完成全部 7 道历史隔离题核查校订与解除隔离（两科 1,200 题全部 100% 进入可出题学习池，0 隔离）；后续若有题库勘误，更新对应 JSON 与 `manifest.json` 的 `sha` 即可，前端与 [data.test.ts](../src/__tests__/data.test.ts) 会自动核验。
  - [x] 已引入《消防安全案例分析》（`fire_case`，2021–2026 真题 247 题 + 12 张附图）；后续如需扩展注安等其他科目或补充案例离线讲义包，按 `manifest.json` 科目包格式增量挂载即可。
