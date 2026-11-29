# LearnLoop-PWA 开发日志

记录项目基线、关键架构决策、每次迭代变更与后续待办，方便跨会话继续开发。日期与时间统一使用北京时间（UTC+8）。

---

## 当前基线（截至 2026-11-29）

| 项目 | 当前状态 |
| --- | --- |
| 应用版本 | `v1.2.0`（[package.json](../package.json)） |
| 仓库与部署 | `vc7k8jhtvc-netizen/LearnLoop-PWA`（Public），GitHub Pages 线上地址：`https://vc7k8jhtvc-netizen.github.io/LearnLoop-PWA/` |
| 分支结构 | `main`（前端源码 + 静态题库 + 自动部署）；`sync`（独立孤儿分支，存客户端加密后的 `progress.json`，写同步不触发 Pages 重建） |
| 技术栈 | TypeScript + Vite 6 + Preact 10 + 原生 CSS + IndexedDB + Web Crypto API + Service Worker + Vitest 4 |
| 题库基线 | 一级注册消防工程师 **2021–2026 真题**（共 1,200 题，源自 `LearnLoop` 备份 `20261123` + `2026-11-24` 内容审计 + `2026-11-29` 2026 真题导入）：<br>• `fire_technical`：600 题（597 可出题，3 题隔离：`902665`/`903008`/`903062`；含 2026 年真题 100 题 `903662`–`903761` 及 3 条原卷校订提示；`sha: feb6f5ce3881`），161 个讲义考点（含 6 个暂无真题关联考点）<br>• `fire_comprehensive`：600 题（600 可出题；含 2026 年真题 100 题 `903762`–`903861`；`sha: 4070108bd654`），97 个讲义考点（含 2 个暂无真题关联考点） |
| 核心源码 | [App.tsx](../src/App.tsx)、[HomeView.tsx](../src/components/HomeView.tsx)、[PracticeView.tsx](../src/components/PracticeView.tsx)、[QuestionStem.tsx](../src/components/QuestionStem.tsx)、[ImageLightbox.tsx](../src/components/ImageLightbox.tsx)、[ErrorBoundary.tsx](../src/components/ErrorBoundary.tsx)、[HistoryView.tsx](../src/components/HistoryView.tsx)、[SettingsView.tsx](../src/components/SettingsView.tsx)、[Icons.tsx](../src/components/Icons.tsx)、[crypto.ts](../src/lib/crypto.ts)、[githubSync.ts](../src/lib/githubSync.ts)、[merge.ts](../src/lib/merge.ts)、[packLoader.ts](../src/lib/packLoader.ts)、[scoring.ts](../src/lib/scoring.ts)、[stats.ts](../src/lib/stats.ts)、[prompt.ts](../src/lib/prompt.ts)、[storage.ts](../src/lib/storage.ts)、[app.css](../src/styles/app.css)、[sw.js](../public/sw.js)、[theme-init.js](../public/theme-init.js) |
| 自动化测试 | [scoring.test.ts](../src/__tests__/scoring.test.ts)、[merge.test.ts](../src/__tests__/merge.test.ts)、[prompt.test.ts](../src/__tests__/prompt.test.ts)、[crypto.test.ts](../src/__tests__/crypto.test.ts)、[storage.test.ts](../src/__tests__/storage.test.ts)、[data.test.ts](../src/__tests__/data.test.ts)、[sw.test.ts](../src/__tests__/sw.test.ts)、[githubSync.test.ts](../src/__tests__/githubSync.test.ts)、[stats.test.ts](../src/__tests__/stats.test.ts) |
| 协作规则 | [AGENTS.md](../AGENTS.md)（约定每次迭代与提交推送前自动同步更新开发日志、题库摘要与构建测试校验） |

---

## 关键架构决策（后续改动请保持一致）

1. **纯静态离线优先、去 ChatGPT / 去云后端化**：不引入独立后端服务或数据库，所有刷题、草稿、判分与笔记均在本地浏览器完成；AI 复盘统一采用「一键复制结构化 Markdown」解耦。
2. **数据预扁平化与运行时校验**：题库按科目存放在 `public/data/*.json`（由 `public/data/manifest.json` 索引），导出时已展开 `canonicalId`、`acceptedAnswerSets`、`notice`、`isolated` 和 `kpIds`；[packLoader.ts](../src/lib/packLoader.ts) 加载时执行结构校验与 12 位 SHA-256 完整性核验，且由 [data.test.ts](../src/__tests__/data.test.ts) 在测试阶段全量回归。
3. **客户端端到端加密与凭证 `localStorage` 隔离**：
   - 云同步通过 [crypto.ts](../src/lib/crypto.ts) 强制使用 **PBKDF2-HMAC-SHA256（600,000 次迭代）+ AES-256-GCM** 在本地加密 `SyncableProgress` 后再上传至 GitHub `sync` 分支，并对解码后的 `salt`（16B）/ `iv`（12B）/ 密文长度做严格校验；默认拒绝远端未加密明文自动合并（抛出 `RemotePlaintextError` 防降级/墓碑注入），仅在用户手动确认迁移（`allowPlaintextMigration: true`）后执行合并并密文覆写。
   - GitHub Fine-grained PAT 与加密口令（`SyncCredentials`）**仅保存于本机 IndexedDB 专属键 `sync-creds-v1`**（一次填写长期免重输、不随本地备份导出），严禁写入 `localStorage`；无 IndexedDB 环境下写入非空密钥将显式拒绝而非静默假成功（清除/空凭证放行）；[storage.ts](../src/lib/storage.ts) 与 [theme-init.js](../public/theme-init.js) 启动时自动清除历史遗留的 `localStorage['learnloop:settings-v1']`，并将旧版 IndexedDB `settings-v1` 中的 `githubToken` 自动迁移至 `sync-creds-v1` 后净化原记录。
   - [index.html](../index.html) 启用严格 CSP（移除所有内联脚本，外置 [theme-init.js](../public/theme-init.js)，限定 `connect-src 'self' https://api.github.com`）与 `Referrer-Policy: no-referrer`。
4. **本地耐久存储、跨标签页同步与防抖队列**：[storage.ts](../src/lib/storage.ts) 缓存单实例 `IDBDatabase` Promise、使用按 key 合并的串行写入队列、单调递增 `revision` 信封与 `progressResetEpoch` 防止并发乱序覆盖及重置回写，并通过带 per-tab `senderId` 的 `BroadcastChannel` + `storage` 事件实现同浏览器跨标签页进度合并；刷题笔记在 [PracticeView.tsx](../src/components/PracticeView.tsx) 采用本地即时状态 + 350ms 防抖落盘（切题/交卷/失焦/卸载/`visibilitychange`/`pagehide` 自动 flush），双端持久化均失败时向用户明确报错。
5. **清爽学院风双主题与多端响应式布局**：
   - 默认启用清爽日间柔白画布，支持一键切换护眼深海靛灰暗夜模式（主题偏好在 `localStorage['learnloop:theme']` 中仅保存 `'light' | 'dark'`）。
   - 主导航断点 `768px`：`< 768px` 为原生底部毛玻璃 `TabBar`；`>= 768px` 为居中胶囊式顶栏 + 右侧会话同步与主题切换按钮（均满足触控尺寸与对比度）。
   - 刷题工作台断点 `960px`：`< 960px` 为单栏阅读卡片 + 固定底部操作坞 + 模态题卡抽屉 + 切题 `window.scrollTo` 回顶；`>= 960px` 为左右分栏（切题重置 `.readingPane.scrollTop`）。
6. **确定性可交换合并、深度校验容错与分桶式离线冷启动**：
   - [merge.ts](../src/lib/merge.ts) 独立记录 `DraftItem.noteUpdatedAt`，引入确定性内容 tie-breaker 保证 `merge(A, B) === merge(B, A)`，统一 `settledRuns` 墓碑判定为 `>=`，提供键序无关的 `canonicalProgressFingerprint` 供同步变更检测；`sanitizeProgressWithReport` 逐层深度校验轮次/作答/笔记、拦截 `__proto__`/`constructor`/`prototype` 危险键并隔离损坏记录，顶层 [ErrorBoundary.tsx](../src/components/ErrorBoundary.tsx) 提供原始备份导出与进度重置恢复入口。
   - [vite.config.ts](../vite.config.ts) 在构建结束时从 `manifest.json` 动态收集全部科目包、计算 `manifest.json` 哈希生成 `__DATA_STAMP__` 并扫描 `dist/assets/` 的 JS/CSS 产物一并注入 [sw.js](../public/sw.js)；SW 将 App Shell（`CACHE_NAME`）与题库包（`DATA_CACHE_NAME`）分桶缓存以避免发版重下题库，所有后台 `cache.put` 由 `event.waitUntil` 保护，离线未命中统一返回 `503`，且仅清理自身 `learnloop-pwa-` 前缀缓存。
7. **不触发冗余 CI 与供应链固定**：[deploy.yml](../.github/workflows/deploy.yml) 仅监听 `main` 分支，全部 GitHub Actions 均固定到不可变 commit SHA，并在 CI 中执行 `npm audit && npm audit --omit=dev` 全量/生产审计与 `npm run typecheck`。

---

## 迭代记录

### 2026-11-29 · v1.2.0 全量代码审计 14 项缺陷闭环修复（H1–H3、M1–M6、L1–L5）

- **P0 高危同步与安全闭环（H1–H3）**：
  - [App.tsx](../src/App.tsx) 引入 `syncingRef` 重入互斥锁，并在 `syncWithGitHub` 返回后与当前 `progressRef.current` 二次 `mergeProgress`，彻底消除异步同步耗时期间新本地作答/笔记被覆盖的竞态风险。
  - [githubSync.ts](../src/lib/githubSync.ts) 默认拒绝远端未加密明文自动合并（抛出 `RemotePlaintextError` 防止明文墓碑注入），仅在用户手动确认迁移（`allowPlaintextMigration: true`）后执行加密升级；同时改用 [merge.ts](../src/lib/merge.ts) 导出的 `canonicalProgressFingerprint` 做键序无关变更检测，消除无实质改动时的重复推送抖动。
- **P1 离线缓存、存储与交互一致性（M1–M6）**：
  - [sw.js](../public/sw.js) 与 [vite.config.ts](../vite.config.ts) 拆分 `DATA_CACHE_NAME`（按 `manifest.json` 哈希分桶）避免发版重下 1.85MB 题库；全部后台 `cache.put` 均由 `event.waitUntil` 保护，离线未命中统一返回合法 `503` 响应。
  - [storage.ts](../src/lib/storage.ts) 修复无 IndexedDB 环境下保存非空 `sync-creds-v1` 静默假成功问题（同时保证清除/空凭证不误报错）；新增带 per-tab `senderId` 过滤的 `BroadcastChannel` + `storage` 跨标签页进度同步订阅，避免同标签页自回环；在 `resetProgressStorage` 及 IDB `await` 完成后双重校验 `progressResetEpoch` 防止在途旧写任务回写已清空的进度。
  - [App.tsx](../src/App.tsx) 为失效练习路由补充独立兜底界面（不再误穿透至设置页），并将 `practiceStats` 纳入 `useMemo` 缓存；[merge.ts](../src/lib/merge.ts) 统一 `settledRuns` 墓碑判定为 `>=` 并拦截 `__proto__` / `constructor` / `prototype` 危险键。
  - [HomeView.tsx](../src/components/HomeView.tsx) 将「错题笔记」默认口径与顶部「待修错题」卡片对齐（新增「待修错题」与「历史曾错」双筛选）并缓存各年多选题计数；[SettingsView.tsx](../src/components/SettingsView.tsx) 将「测试连接」改为只读验证不提前落盘，导入备份时改为 `sanitizeProgressWithReport` 并提示被隔离的异常条目数。
- **P2 无障碍、加密参数与工程细节（L1–L5）**：
  - [PracticeView.tsx](../src/components/PracticeView.tsx) 避免 `Enter` 快捷键劫持聚焦按钮/链接，补充 `visibilitychange` / `pagehide` 自动 flush 笔记防抖，切换已结算轮次自动重置题号并在筛选为空时显示提示。
  - [crypto.ts](../src/lib/crypto.ts) 将默认 PBKDF2-SHA256 迭代数提升至 `600,000` 并严格校验解码后 `salt`（16B）/ `iv`（12B）/ 密文长度；[githubSync.ts](../src/lib/githubSync.ts) 清洗首尾斜杠并友好包装空文件/非法 JSON 异常；[stats.ts](../src/lib/stats.ts) 与 [types.ts](../src/types.ts) 引入结构化 `paperYear` / `isFullPaper` 字段；[scoring.ts](../src/lib/scoring.ts) 补齐空二维答案集回退；[manifest.webmanifest](../public/manifest.webmanifest) 对齐 `theme_color` 为 `#F6F7FB`。
- **单元测试扩充与验证记录**：
  - 扩充 [githubSync.test.ts](../src/__tests__/githubSync.test.ts)、[merge.test.ts](../src/__tests__/merge.test.ts)、[storage.test.ts](../src/__tests__/storage.test.ts)（含无 IDB 清除凭证、`BroadcastChannel` 同页过滤与在途写重置防回写回归）、[crypto.test.ts](../src/__tests__/crypto.test.ts)、[scoring.test.ts](../src/__tests__/scoring.test.ts) 与 [sw.test.ts](../src/__tests__/sw.test.ts)。
  - `npm audit` 与 `npm audit --omit=dev` 均显示 `0 vulnerabilities`；Vitest 9 个测试文件 / 37 项测试用例全部通过；`tsc --noEmit && vite build` 零错误通过，核验 `dist/sw.js` 已准确注入 `CACHE_NAME`、`DATA_CACHE_NAME`、`DATA_ASSETS` 与 `BUILD_ASSETS`。

### 2026-11-29 · v1.2.0 复测六项 P2/P3 问题闭环（统计分离、动态 SW、深度校验、暗色对比度、选项配图与 CI 加固）

- **P2 年度整卷与子集练习分离**：[stats.ts](../src/lib/stats.ts) 仅将完整覆盖年度题目的整卷轮次设为 `latestFullRun`，子集练习（「仅多选」「未做」「错题」）归入 `latestSubsetRun`；[HomeView.tsx](../src/components/HomeView.tsx) 卡片主成绩徽章只显示整卷成绩，子集练习独立展示为「最近练习：多选 X/Y分」。
- **P2 manifest 驱动动态题库预缓存**：移除 [sw.js](../public/sw.js) 硬编码题库路径，改为由 [vite.config.ts](../vite.config.ts) 的 `collectManifestDataAssets` 在构建时从 `manifest.json` 自动收集并注入 `DATA_ASSETS`，新增科目无需改写 SW 即可参与首次离线冷启动预缓存。
- **P2 深度 Schema 校验与顶层错误边界**：[merge.ts](../src/lib/merge.ts) 新增 `sanitizeProgressWithReport` 逐层校验 `activeRuns`、`settledRuns`、`items`、`deletedRunIds` 与 `questionNotes` 并隔离坏记录；[storage.ts](../src/lib/storage.ts) 新增不含凭证的 `exportRawStorageSnapshot` 与 `resetProgressStorage`；[ErrorBoundary.tsx](../src/components/ErrorBoundary.tsx) 包裹 [main.tsx](../src/main.tsx) 提供「导出原始备份」「保留备份并重置进度」「刷新重试」。
- **P2 暗色动态状态对比度达标**：[app.css](../src/styles/app.css) 为双主题引入 `--brand-solid`（`#4f46e5`）、`--teal-solid`（`#0f766e`）、`--correct-solid`（`#047857`）、`--wrong-solid`（`#b91c1c`）与 `--solid-ink`，修复暗色下 `.resumePill`、选中/正误 `.optLetter` 等白字压亮底（从 1.92–2.98:1 全部提升至 ≥ 5.4:1）。
- **P3 选项配图闭环与灯箱焦点陷阱**：新增支持完整 `Tab`/`Shift+Tab` 焦点陷阱与 `Escape` 焦点还原的 [ImageLightbox.tsx](../src/components/ImageLightbox.tsx)；[PracticeView.tsx](../src/components/PracticeView.tsx) 完整渲染 `QuestionOption.imagePath` 缩略图与无障碍兄弟「大图」按钮。
- **P3 自动化测试与 CI 加固**：新增 [githubSync.test.ts](../src/__tests__/githubSync.test.ts)（加密上传、无变更跳过、409 重试、明文升级、错口令拒绝与连接测试）、[stats.test.ts](../src/__tests__/stats.test.ts)，扩充 [merge.test.ts](../src/__tests__/merge.test.ts)、[storage.test.ts](../src/__tests__/storage.test.ts)（跨标签 revision 择新、恢复备份脱敏与重置）及 [sw.test.ts](../src/__tests__/sw.test.ts)；[package.json](../package.json) 新增 `typecheck` 脚本，[deploy.yml](../.github/workflows/deploy.yml) 固定 Actions commit SHA 并升级为全量 `npm audit`。
- **验证记录**：
  - `npm audit` 与 `npm audit --omit=dev` 均显示 `0 vulnerabilities`。
  - Vitest 9 个测试文件 / 30 项测试用例全部通过；`tsc --noEmit && vite build` 零错误通过，检查 `dist/sw.js` 已准确注入 `DATA_ASSETS` 与 `BUILD_ASSETS`。

### 2026-11-29 · v1.2.0 Lighthouse 对比度收口与 `robots.txt` 补全

- **对比度修复**：针对 Lighthouse 复测指出的日间「仅多选」按钮对比度（`3.59:1`）问题，在 [app.css](../src/styles/app.css) 中将日间 `--teal` 由 `#0d9488` 加深至 `#0f766e`（`--teal-soft` 底上对比度提升至 `5.25:1`），同步将日间 `--correct` 加深至 `#047857`（`5.21:1`）、`--wrong` 加深至 `#b91c1c`（`5.91:1`），并固定 `.paperSubBtn.multi:hover` 与 `.paperSubBtn.wrong:hover` 悬停背景为 `#0f766e` / `#b91c1c` 以确保双主题白字均满足 WCAG AA（≥ 4.5:1）。
- **静态爬虫声明**：新增 [robots.txt](../public/robots.txt)（`User-agent: *` / `Allow: /`）。
- **验证记录**：Vitest 7 个测试文件 / 20 项用例全过，`tsc --noEmit && vite build` 零错误通过并确认输出 `dist/robots.txt`。

### 2026-11-29 · v1.2.0 全量安全审计与质量专项修复（P0–P3 共 18 项，`main@635a103`）

- **P0 安全架构加固**：
  - 新增 [crypto.ts](../src/lib/crypto.ts)，在 [githubSync.ts](../src/lib/githubSync.ts) 中强制要求至少 8 位口令进行 PBKDF2-SHA256 + AES-256-GCM 端到端加密同步；支持向后读取历史明文并立即升级覆写为密文，连接测试自动识别公开仓库并提示加密保护与历史清理建议。
  - 彻底将 `githubToken` 与 `syncPassphrase` 从 `localStorage` 与 `LocalSettings` 中剥离，改用本机 IndexedDB 专属键 `sync-creds-v1` 持久化（一次配置免重输、绝不写 `localStorage`、不随备份导出）；[storage.ts](../src/lib/storage.ts) 与 [theme-init.js](../public/theme-init.js) 启动时自动清除同源 `localStorage['learnloop:settings-v1']` 并将旧 IDB Token 迁移净化。
  - 为 [index.html](../index.html) 启用严格 CSP 与 `no-referrer` 策略，移除首帧内联脚本改为外置 `./theme-init.js`。
- **P1 高频 UI/交互修复**：
  - 修复 [app.css](../src/styles/app.css) 中通用 `.btn:hover` 覆盖 `.btn.primary` 导致桌面端悬停文字几乎不可见的问题，同步稳固 `.btn.ai` 与 `.btn.dangerGhost` 悬停规则。
  - 修复 [PracticeView.tsx](../src/components/PracticeView.tsx) 移动端切题不回顶问题，通过 `getComputedStyle(readingPane).overflowY` 动态判断滚动容器并在移动端执行 `window.scrollTo({ top: 0 })`。
- **P2 可靠性、统计与依赖修复**：
  - 升级 [vite.config.ts](../vite.config.ts) 与 [sw.js](../public/sw.js)，构建时自动扫描注入 `dist/assets/*.js` 与 `*.css` 至预缓存清单，保证首次添加主屏幕后离线冷启动完整可用。
  - 重构 [SettingsView.tsx](../src/components/SettingsView.tsx) 状态同步模型，拆离 `syncForm` / `credForm` 与脏标记，彻底消除旧草稿保存时回退顶栏刚切换主题或默认模式的问题。
  - 修复 [HistoryView.tsx](../src/components/HistoryView.tsx)「累计作答」口径（改为统计 `selected.length > 0` 的实际作答题数）。
  - 升级 `vitest` 至 `^4.1.12` 修复 `@vitest/mocker` 与 `tinypool` 安全漏洞，并在 CI 中新增 `npm audit --omit=dev`。
  - 重构 [storage.ts](../src/lib/storage.ts) 单实例 IDB 连接缓存、按 key 合并串行队列、单调 `revision` 择新与双写失败显式报错，并在 [PracticeView.tsx](../src/components/PracticeView.tsx) 为笔记编辑器增加 350ms 防抖与切题/交卷/失焦自动 flush。
  - `DraftItem` 新增独立 `noteUpdatedAt`，在 [App.tsx](../src/App.tsx) 与 [merge.ts](../src/lib/merge.ts) 中避免改选选项污染笔记时间戳。
  - 为 [packLoader.ts](../src/lib/packLoader.ts) 补全 manifest 与科目包运行时结构/SHA-256 校验，并新增 [data.test.ts](../src/__tests__/data.test.ts) 全量自动化检验。
  - 重新按 [icon.svg](../public/icons/icon.svg) 视觉渲染新版靛蓝渐变书本图标 `icon-192.png`、`icon-512.png` 与 `apple-touch-icon.png`。
- **P3 健壮性、无障碍、语义与文档同步**：
  - 拆分 [App.tsx](../src/App.tsx) 本地水合与题库加载状态，manifest 或题库失败时提供清晰错误卡片与「重新加载题库」恢复按钮。
  - 在 [merge.ts](../src/lib/merge.ts) 中补齐同时间戳不同内容的 UTF-16 确定性 tie-breaker，严格满足交换律。
  - 补全选项 `aria-pressed`、导航 `aria-current`、首页 `tablist`/`tabpanel` 关联、抽屉与灯箱 `role="dialog"` / `aria-modal` / Escape 关闭 / 焦点管理；提升 `--dim` 与 `--brand-grad` 对比度并将 `.iconToolBtn` 触控目标提升至 `44×44px`。
  - 区分完整 120 分整卷「官方及格线 72 分」与其他范围「本轮 60% 参考线」；`sw.js` 仅清理 `learnloop-pwa-` 前缀缓存；同步升级 `package.json` 至 `1.2.0` 与 [README.md](../README.md)。
- **验证记录**：
  - `npm audit` 与 `npm audit --omit=dev` 均显示 `0 vulnerabilities`。
  - Vitest 7 个测试文件 / 20 项测试用例全部通过；`tsc --noEmit && vite build` 零错误通过，实检 `dist/sw.js` 已注入构建资产、`dist/index.html` 无内联脚本。
  - 本地 `vite preview` 真实浏览器验证（`1280×840` 桌面端与 `390×844` 移动端）：全页加载零控制台/CSP 报错；桌面主按钮悬停保持渐变与白字清晰可见；设置页顶栏切暗夜主题后保存不回退；移动端第 1 题向下滚动后切题第 2 题 `<article>` 回到顶部 `y=80`；答题卡抽屉具有 `role="dialog"` 与 `aria-modal="true"`。

### 2026-11-29 · v1.1.0 清爽学院风 UI 重塑、2026 真题入库与交互打磨（`main@0279fd8`..`main@61bc381`）

- **UI/UX 全面重塑（`0279fd8`）**：
  - 告别纯黑 `#000` 工程控制台风格，建立浅/深双主题清爽学院风与统一线性 SVG 图标库（[Icons.tsx](../src/components/Icons.tsx)、[icon.svg](../public/icons/icon.svg)），更新 [manifest.webmanifest](../public/manifest.webmanifest) 与首帧主题注入。
  - 移动端升级为原生底部 `TabBar`，桌面端顶栏改为居中胶囊导航 + 静默云同步图标与一键主题切换，移除工程态文案。
  - 首页重塑为学习驾驶舱（SVG 环形已刷覆盖度仪表、三栏核心指标、智能续刷/消错引导）；记录页新增成长统计卡与达标分值徽章；设置页将界面外观预览卡与默认刷题模式置顶，收纳 GitHub Token 引导与仓库高级配置。
  - 刷题工作台采用纸面阅读卡片、彩色单/多选徽章、暖琥珀荧光笔否定词高亮；交卷报告新增结合一消 60%（72/120 分）及格线的环形得分率仪表盘，区分单选「正解」与多选「漏选」。
- **2026 两科真题完整入库（`5eea50e`）**：
  - 导入并逐题交叉核对 2026 年《消防安全技术实务》（100 题，`903662`–`903761`）与《消防安全技术综合能力》（100 题，`903762`–`903861`）完整真题及解析，全部映射至 2026 教材精讲班与真题补充考点。
  - 清洗 PDF 跨页断行、重复标记与印刷错字，将原卷解析中依赖插图表格的数据文字化，对原卷存在截断或表述瑕疵的题目（技术实务 Q13/Q81/Q95）补充 `notice` 提示，并更新 [manifest.json](../public/data/manifest.json) 题量、年份与 SHA-256 摘要。
- **真题卷卡与刷题高频交互精修（`47215bd`、`61bc381`）**：
  - 移除历年真题卡片冗余的 `1–20`～`81–100` 固定切片格子，精简为单行操作栏（「刷整卷」+「仅多选」+ 按当前状态智能显示的「错题 / 未做」）。
  - 去掉选项右侧独立 `×` 排除按钮，保留桌面端右键排除，新增兼容桌面鼠标与手机触屏的「双击选项排除/取消排除」（300ms 检测 + 原子恢复原选项状态，不误伤已有选择并禁用双击文字选中），排除项右侧显示柔和「已排除」胶囊。
  - 桌面端（`>= 960px`）将「上一题 / 下一题」从右侧栏底部移至左侧题目卡片底部，缩短选完选项后的鼠标操作动线并释放笔记区域高度。
- **验证记录**：
  - 200 道新增 2026 年真题答案与原 PDF 逐题交叉核对零错漏。
  - Vitest 单元测试 3 文件 / 7 用例全部通过，`tsc --noEmit && vite build` 构建零错误。
  - 浏览器实测桌面 `1280×840`（浅/深主题、分栏刷题、结算报告、设置页）与手机 `390×844`（底部 TabBar、单行标签、刷题底栏）均无控制台报错与横向溢出。

### 2026-11-29 · v1.0.0 初始版本上线（`main@2ed737f` / `sync@65778f5`）

- **完成内容**：
  - 初始化 `LearnLoop-PWA` 仓库、Vite + Preact + TypeScript 工程与 GitHub Pages 自动部署工作流（[.github/workflows/deploy.yml](../.github/workflows/deploy.yml)）。
  - 导出一消两科静态题库包（`fire_technical.json`、`fire_comprehensive.json`、`manifest.json`）并核验 1,000 题结构、考点映射与 `2026-11-24` 审计修正项。
  - 实现首页选题（年度真题整卷/分段切片、讲义章节搜索与多讲合并、错题/少选/笔记集、未完成轮次恢复、交卷判分/逐题即看切换）。
  - 实现刷题工作台（iPhone 竖屏与 Windows 左右分栏、排除选项、题干否定词高亮、单选/多选含少选 0.5 分本地判分、键盘快捷键 `A–E`/`1–5`/`←`/`→`）。
  - 实现一键复制 AI 复盘 Markdown（单题 / 仅错题 / 整轮 / 错题本批量，支持自定义模板）、历史记录回看与错题重练、GitHub Fine-grained PAT 同步及本地 JSON 导入导出兜底。
  - 配置 PWA 清单（[manifest.webmanifest](../public/manifest.webmanifest)）、图标与离线 Service Worker（[sw.js](../public/sw.js)，构建时自动写入时间戳缓存版本）。
- **验证记录**：
  - Vitest 单元测试 3 文件 / 7 用例全部通过（判分、同步合并、复盘模板）。
  - `tsc --noEmit && vite build` 构建通过；无头 Chrome 模拟检查 `390×844`（竖屏无溢出、刷新后 IndexedDB 恢复、剪贴板复盘复制）与 `1280×800`（左右分栏、多选连续按键、少选计分、记录/设置页）均通过。
  - 顺手修复两处模拟发现的问题：390px 顶栏导航换行（加 `white-space: nowrap` 及 `<=400px` 隐藏副标题）以及连续键盘多选时的闭包状态竞态（改为原子 `handleToggleOption` / `handleToggleExclude`）。
  - GitHub Pages 首次部署成功，外网回读首页与 `data/manifest.json` 正常。

---

## 已知边界与后续待办

- **待用户手工清理或实机验证**：
  - [ ] 若之前已向公开仓库 `sync` 分支同步过未加密的 `progress.json`，请先删除并重建干净的孤儿 `sync` 分支（或改用私有仓库），并重新生成 / 轮换 Fine-grained PAT。
  - [ ] iPhone 实机 Safari「添加到主屏幕」后的首次离线冷启动、新品牌图标展示、软键盘弹出与剪贴板复制手感确认。
  - [ ] 填入 Fine-grained PAT 与 ≥8 位加密口令后，在 iPhone 与 Windows 间完成一次端到端 AES-256-GCM 双向合并同步验证。
- **后续可按需扩展（保持极简，用得到再做）**：
  - [ ] 若一消新增题图或补齐 3 道隔离题（`902665`、`903008`、`903062`），同步补齐对应孤立考点真题映射并更新 `public/data/fire_technical.json` 与 `manifest.json` 的 `sha` 即可，前端与 [data.test.ts](../src/__tests__/data.test.ts) 会自动核验。
  - [ ] 如需导入其他科目（如注安或一消案例），按 `public/data/manifest.json` 的科目包格式新增 JSON 文件，无需改核心流程。
