# LearnLoop-PWA 开发日志归档

历史迭代记录按时间倒序保存；后续归档内容应加入本文件顶部的「迭代记录」之下。

---

## 迭代记录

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

### 2026-12-09 15:20（UTC+8） · UI 精进与断点/交互打磨（P0–P2）

- **P0 断点与核心入口**：[home.css](../src/styles/home.css) 为 `768–959px` 平板端 `.scopeSegmentBar` 补齐 `top: calc(78px + var(--safe-top))` 防顶栏重叠并改为实体不透明底色；[LearningHeroCard.tsx](../src/components/home/LearningHeroCard.tsx) 与 [KnowledgePointsTab.tsx](../src/components/home/KnowledgePointsTab.tsx) 将移动端「出题设置」与「规范表抽背」移出折叠区直达首屏，同步更新 [helpers.ts](../e2e/helpers.ts) 与 [home-navigation.spec.ts](../e2e/home-navigation.spec.ts)。
- **P1 工作台与信息密度**：[practice.css](../src/styles/practice.css) 收紧 `<=560px` 刷题顶栏并提升焦点 `scroll-margin-top`；[KnowledgePointsTab.tsx](../src/components/home/KnowledgePointsTab.tsx) 为章节手风琴补齐已选徽标、错题高亮与进度条；[QuestionGridPanel.tsx](../src/components/practice/QuestionGridPanel.tsx)、[PracticeSidePane.tsx](../src/components/practice/PracticeSidePane.tsx) 与 [PracticeMobileDockAndDrawer.tsx](../src/components/practice/PracticeMobileDockAndDrawer.tsx) 新增答题卡筛选实时计数、模考未结算禁用空错题筛选及统一移动端 AI 复盘按钮样式；[table-drill.css](../src/styles/table-drill.css) 压缩窄屏抽背抽屉头部。
- **P2 骨架屏、样式卫生与 Token 化**：[base.css](../src/styles/base.css)、[HomeView.tsx](../src/components/HomeView.tsx)、[LectureDrawer.tsx](../src/components/LectureDrawer.tsx) 与 [TableDrillDrawer.tsx](../src/components/TableDrillDrawer.tsx) 替换纯文本加载态为无障碍轻量骨架屏（零 `opacity` 动画）；[responsive.css](../src/styles/responsive.css) 合并重复 `420px` 媒体查询并清理失效规则；[tokens.css](../src/styles/tokens.css) 与各样式表收口剩余硬编码色值。
- **守护与全量验证**：[uiPolish.test.ts](../src/__tests__/uiPolish.test.ts) 新增全量 P0–P2 守卫；`format:check`、`lint`、`typecheck`、`npm test`（41 文件 / 366 用例）、`build` 及 Playwright 双端全量 E2E（Chromium 28/28 + WebKit 28/28 = 56/56，0 axe 违规）全绿。

### 2026-12-09 14:03（UTC+8） · Liquid Glass 收口为悬浮界面材质

- **范围收口**：科目/范围/模式切换、Hero 概览、设置吸顶导航、恢复卡与记录/题库/设置内容卡统一改为实体 `surface + line` 层级；玻璃只保留给顶栏、底栏、刷题浮栏、多选浮条、弹窗、抽屉与遮罩。
- **去嵌套玻璃**：桌面导航、顶栏工具按钮、滑动胶囊、练习卡与选项改用实色选中态和轻阴影，内容区移除 `backdrop-filter`、玻璃填充与高光 token，减少背景透色与视觉层级竞争。
- **守护与验证**：新增逐选择器 Liquid Glass 白名单 CSS 守护，设置页 E2E 断言 `backdrop-filter: none`；`npm test`（41 文件 / 365 用例）、build、lint、format:check 与 Chromium/WebKit 定向 theme/axe 全绿，440×956 明暗截图手检通过。

### 2026-12-09 13:07（UTC+8） · iPhone 17 Pro Max 移动端复盘与信息密度修正

- **复盘动线**：移动端切题自动将成绩报告收起为紧凑摘要，题卡定位到 sticky 顶栏下方并把焦点移到题号；修正“还差…达到…”及格线文案与“错题/未答 AI 复盘”语义。
- **设置与讲义**：设置分类在 440px 下改为 4 项吸顶栏；焦点陷阱同时锁定 `html`/`body` 滚动，消除讲义抽屉的背景滚动条；讲义快捷入口触控高度补至 44px。
- **错题笔记与守护**：细分筛选和错因筛选收进“更多细分筛选”；新增 440×956 E2E 断言、移动端静态 CSS 守护与焦点锁定测试，并让设置吸顶用例在分区导航落位后执行 axe 扫描，避免遮挡误报。
- **验证**：`npm test`（41 文件 / 364 用例）、`build`、`lint`、`format:check` 全绿；Chromium/WebKit 定向设置吸顶 E2E 通过，440×956 手检复盘收起、讲义单滚动条与错题筛选展开/收起。

### 2026-12-09 12:30（UTC+8） · 移动端顶栏去浮层化

- 将 `<=767px` 顶栏从高对比玻璃胶囊改为轻量透明 app bar：移除背景、边框、阴影、`backdrop-filter` 与伪元素高光；品牌标识缩至 `34px`，主题/云同步改为无容器 ghost 按钮，页面标题上移并与品牌左缘对齐。
- 保留 `44px` 触控热区、横屏安全区与平板/桌面 Liquid Glass 不变；新增移动顶栏静态 CSS 守护，避免后续回退成重浮层。
- 验证：`npm test`（41 文件 / 363 用例）、`build`、`lint`、`format:check` 全绿；390/320px 明暗模式与 768px 平板回归目检通过。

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

历史记录见 [DEV_LOG_ARCHIVE.md](./DEV_LOG_ARCHIVE.md)。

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

---

### 2026-12-06 19:50（UTC+8） · 学习记录顶部统计卡升级为可视化仪表盘

- **汇总指标与可视化仪表**：在 [historyDiagnostics.ts](../src/lib/historyDiagnostics.ts) 新增纯聚合函数 `buildHistorySummary`，并在 [HistorySummaryDashboard.tsx](../src/components/history/HistorySummaryDashboard.tsx) 替换原有纯数字卡：完成练习配备 8 轮节奏柱状条 + 60% 参考线、累计作答配备四色堆叠构成条、综合得分率与 60% 达标次数配备 220° 弧形刻度仪表盘（带 60% 及格标线与柔光弧轨），统一保持四卡同材质底色；[HistoryDiagnosticsPanel.tsx](../src/components/history/HistoryDiagnosticsPanel.tsx) 为得分率走势曲线补齐柔和品牌蓝面积渐变。
- **响应式与单测守护**：[settings.css](../src/styles/settings.css)（`>=1080px` 四列、`1080px` 以下 2×2）与 [responsive.css](../src/styles/responsive.css) 适配小屏间距与减少透明/动态回退；新增 [historySummary.test.ts](../src/__tests__/historySummary.test.ts)（4 用例）及 [uiPolish.test.ts](../src/__tests__/uiPolish.test.ts)（新增第 10 项守卫），`format:check`、`lint`、`typecheck`、`version:check`、`test:coverage`（35 文件 / 323 用例，覆盖率 84.52%/75.19%/87.98%/88.26%）与 `build` 全部通过。

### 2026-12-06 17:07（UTC+8） · Playwright E2E 并发加速与 `axe-core` 去重

- **并发化与冷启动隔离**：[playwright.config.ts](../playwright.config.ts) 开启 `fullyParallel: true`、CI `workers: 2` 与 `45_000` 默认超时，并将 [home-navigation.spec.ts](../e2e/home-navigation.spec.ts) 冷启动请求计数用例迁移至独立随机端口 HTTPS 服务消除跨 worker 竞争。
- **`axe-core` 唯一视觉状态去重**：保留全部 27 条 E2E 用例与每类页面、弹窗及明暗主题无障碍审计，移除重复全页扫描后单端总扫描由 40 次（代码 39 处）收敛至 27 次（双端 80→54 次；同步调整 [practice-lecture.spec.ts](../e2e/practice-lecture.spec.ts)、[case-analysis.spec.ts](../e2e/case-analysis.spec.ts) 与 [sync-storage-sw.spec.ts](../e2e/sync-storage-sw.spec.ts)）。
- **验证**：`format:check`、`lint`、`typecheck`、`npm test`（33 文件 / 309 用例）、`npm run build` 与 `version:check` 全部通过。

### 2026-12-06 16:40（UTC+8） · 《消防安全案例分析》题库与 62 讲讲义全量精修（P0–P3）

- **案例真题全量精修（`fire_case.json`，`sha: 442e702b34b6`）**：修订真题答案与解析冲突并对齐全部 3 处 `verbatim` 冲突（`Q910052`=`ABCE`、`Q910144`=`BD`、`Q910102`=`BCD`），补充 `GB 35181-2025`（`Q910050`）使规范复核 `verification_pending` 提示增至 15 条；扩充 `MANUAL_RUBRIC_OVERRIDES` 至 19 题并重写关键词语义提取（消除残缺切片与泛化词）；核验修正 4 张案例附图 alt 文本、36 个案例标题、背景/选项错漏及全库 OCR/单位/标点问题；全部规则沉淀至 [extract-fire-case.py](../scripts/extract-fire-case.py) 并新增 `--polish-existing` 幂等模式。
- **62 讲讲义精修与映射收口（`fire_case_lectures.json`，`lectureSha: d016515aeb8d`）**：重建 `KP917` 表 2-5-1 标准 15×7 表格，修复 4 张单列表误标表头、`KP930` 键值表、`KP946`/`KP947` 公式与 `KP956`（`Q910102`）例题答案，统一 62 讲标题前缀与单位；补齐 7 题主考点映射激活 `KP914`（纯讲义考点 13→12），全部固化进 [extract-fire-case-lectures.py](../scripts/extract-fire-case-lectures.py)；同步更新 [data.test.ts](../src/__tests__/data.test.ts)、[lectureIntegration.test.ts](../src/__tests__/lectureIntegration.test.ts) 并在 [caseAnalysis.test.ts](../src/__tests__/caseAnalysis.test.ts) 新增全维度精修与讲义表格回归守护。
- **WebKit A11y 竞态修复与校验**：针对 WebKit CI 中 `LectureDrawer` 讲义加载完成瞬间「下一讲」按钮 `opacity` 过渡未结束引发的 `axe-core` 对比度误报，在 [helpers.ts](../e2e/helpers.ts) 的 `expectNoAxeViolations` 前统一等待有限 CSS 动画/过渡完成，并在 [case-analysis.spec.ts](../e2e/case-analysis.spec.ts) 增补 `opacity: 1` 守卫；`data:check`、`version:check`、`format:check`、`lint`、`typecheck`、`npm test`（33 文件 / 309 用例）与 `npm run build` 全部通过。

### 2026-12-06 17:43（UTC+8） · 全站 UI 布局精修、桌面侧栏可发现性与 CSS 模块化治理（P1–P3）

- **首页与记录页视觉统一**：[HomeView.tsx](../src/components/HomeView.tsx) 与 [home.css](../src/styles/home.css) 将三科切换器改造为动态 `--subject-cols` 单行三列短名展示，扁平化 `.paperCard`、补齐 `.bankHeaderCard` 垂直 `gap`、统一 `.kpToolbar`/`.kpList` 立体卡片材质并修正 `.kpMetaChip.adaptive.due` 琥珀色语义；[settings.css](../src/styles/settings.css) 与 [responsive.css](../src/styles/responsive.css) 同步移除学习记录页 `.summaryTile.accent` 的蓝色边框与渐变底色，保持第 3 张（蓝字）与第 4 张（绿字）仅数字着色、卡片统一白底及减少透明回退一致，并更新 [sync-storage-sw.spec.ts](../e2e/sync-storage-sw.spec.ts) 对应样式断言。
- **刷题工作台与微交互打磨**：[PracticeView.tsx](../src/components/PracticeView.tsx)、[PracticeHeaderBar.tsx](../src/components/practice/PracticeHeaderBar.tsx) 与 [PracticeSidePane.tsx](../src/components/practice/PracticeSidePane.tsx) 为桌面端常规练习默认展开「答题卡与笔记」并升级带文字与未读圆点的顶栏切换按钮，在 `960–1199px` 案例分析浮层补齐遮罩、`Esc` 关闭、关闭按钮与 `--shadow-float` 液态玻璃景深；[QuestionReadingCard.tsx](../src/components/practice/QuestionReadingCard.tsx) 改为双行题头减负；为弹窗与抽屉补充纯 `transform` 微动效（规避 WebKit `opacity` 对比度竞态）。
- **样式归位与守护验证**：将原分散在 [responsive.css](../src/styles/responsive.css) 与 [settings.css](../src/styles/settings.css) 的非响应式规则归位至所属样式模块并清理重复边框覆写，实现 CSS 自定义属性与顶层单选择器零未定义/零重复；新增 [uiPolish.test.ts](../src/__tests__/uiPolish.test.ts)（9 用例），`format:check`、`lint`、`typecheck`、`npm test`（34 文件 / 318 用例）、`npm run build` 与 `version:check` 全部通过。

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

### 2026-12-05 15:50（UTC+8） · 规范表抽背、教材分篇掌握度、首屏分包与并行 E2E CI

- **PWA 完善与收尾**：生成 72% 安全区专用 `maskable` PNG 图标（`icon-maskable-192/512.png`），同步 `manifest.webmanifest`（新增 3 条桌面 `shortcuts` 快捷直达）、`sw.js` 与 `vite.config.ts`；`useHashRoute.ts` 支持 `#/home?tab=kp|annual|bank|search` 并与首页标签同步；抽取 `src/hooks/useThemeMode.ts`；同步 `README.md`。
- **一消备考增益**：新增 `src/lib/tableDrill.ts`、懒加载 `TableDrillDrawer.tsx` 与独立 `table-drill.css`（支持分篇、检索、收藏高频表持久化 `LocalSettings.starredTableIds`、随机抽背、数字挖空重盖与直达原讲义，窄屏 320/390px 零溢出）；`KnowledgePointsTab` 新增「纯讲义 (N)」筛选与清晰标识（冷启动不预拉讲义包）；`stats.ts` 新增 `partBreakdown` 教材分篇掌握度并在 `HistoryDiagnosticsPanel` 展示分篇进度条与一键重练错题。
- **首屏分包与样式去重**：懒加载 `PracticeView`、`FullTextSearchTab`、`TableDrillDrawer` 及旧版 Safari `gunzip.ts` 兜底，主入口 `index-*.js` 由 `358.63 kB`（gzip `115.44 kB`）降至 `265.60 kB`（gzip `85.71 kB`，**-25.9%**）；合并 `base.css`/`lecture.css`/`settings.css`/`practice.css` 全部 6 处重复顶层单选择器（`src/styles/` 重复清零）。
- **工程与验证**：`e2e/app.spec.ts` 拆分为 `e2e/helpers.ts` + 4 个领域 spec（同步 `batch3.test.ts`）；`deploy.yml` 升级为 `build` + 并行 `e2e` matrix（`chromium`/`webkit`）+ `deploy`；通过 `data:check`/`typecheck`/`lint`/`format:check`/`test:coverage`（31 文件 / 277 用例，Statements 85.01% / Branches 75.89% / Functions 87.58% / Lines 88.50%）/`build` 与 Playwright + axe-core 回归（WebKit 22/22 通过，Chromium 21/22 直接通过，云同步用例仍因沙箱无外网网卡致 `navigator.onLine=false`）；修复 Chromium 中懒加载练习工作台尚未挂载便读取选项的 E2E 竞态，增加选项可见性守护断言。

### 2026-12-05 14:40（UTC+8） · Liquid Glass 全量 UI 打磨（P0–P2）与样式架构统一

- **P0 可访问性与交互一致性**：加深双主题 Hero 渐变与次按钮压暗玻璃底、修正 `--brand`（`#005cc2`）与错误/正确/青色实心徽章及不透明 `.toast.error` 对比度均 ≥ 4.5:1；移除 `.topbar`/`.practiceBar` 重复 `padding-top`；将 `HistoryDiagnosticsPanel` 的 `<p>`/`<ol>` 辅助文本移出 `<svg>`；全站 6 处 `window.confirm`（含异步云同步明文迁移）全部替换为 `ActionDialog`；重绘蓝系液态玻璃 PWA 图标（SVG 与无外框全出血 PNG）。
- **P1 体验与视觉打磨**：新增 `'system'` 跟随系统主题并同步全部 `meta[name="theme-color"]`；统一主题切换无障碍文案；日间讲义抽屉顶栏改为亮色毛玻璃；设置页侧栏新增 `IntersectionObserver` 滚动高亮与三列主题卡，强化未选中主题/字号卡边界对比；统一字重至 `400/500/600/700`、结果数字改用无衬线 `tabular-nums`；修复移动端批量浮条底距与桌面端居中偏移、420px 下 44px 触控热区、减弱透明度悬停回退与高对比浅色边框。
- **P2 性能与样式收敛**：删除 `src/styles/glass.css` 并原生合入 7 个基础样式文件（`responsive.css` 居末且收敛全部 `@media (hover: hover)`）；以 `body::before` 替代 `background-attachment: fixed`，移除 `liquidDrift` 无限模糊动画与静态卡片 `backdrop-filter`，清理 7 个冗余 token 及死类并规范圆角 token。
- **验证**：`npm run data:check`、`typecheck`、`lint`、`format:check`、Vitest（30 文件 / 271 用例）与 `npm run build` 全部通过；新增系统主题、`theme-init.js` 与 Liquid Glass E2E 回归（Playwright WebKit 21/21 通过，Chromium 20/21 直接通过；云同步用例因沙箱无外网网卡致 Chromium `navigator.onLine=false`，模拟在线复测加密推送通过）。

### 2026-12-05 14:02（UTC+8） · 自动版本升级至 v1.8.4

- **版本同步**：package.json 与 package-lock.json 已同步，当前基线版本更新为 v1.8.4。
- **版本校验**：版本脚本已确认 package.json 与 package-lock.json 一致；自动版本工作流只同步版本号与日志，不创建标签。
### 2026-12-05 13:58（UTC+8） · Liquid Glass 刷题与无障碍回归修复

- 移动刷题底栏在安全区内居中。短屏交卷弹层滚动摘要，底部「返回修改」「确认交卷」始终可操作。
- 答题卡以外圈标识当前题并保留作答状态色。加深双主题主按钮蓝色，补齐桌面侧栏及移动工具按钮的减少透明度样式。
- 通过 268 项单测、题库校验、类型检查和生产构建。Chrome 实测窄屏题目切换、横屏交卷、作答状态、主按钮对比度与减少透明度，现有浏览器用例已补充回归断言。

### 2026-12-05 13:18（UTC+8） · 自动版本升级至 v1.8.3

- **版本同步**：package.json 与 package-lock.json 已同步，当前基线版本更新为 v1.8.3。
- **版本校验**：版本脚本已确认 package.json 与 package-lock.json 一致；自动版本工作流只同步版本号与日志，不创建标签。

### 2026-12-05 13:09（UTC+8） · 自动版本升级至 v1.8.2

- **版本同步**：package.json 与 package-lock.json 已同步，当前基线版本更新为 v1.8.2。
- **版本校验**：版本脚本已确认 package.json 与 package-lock.json 一致；自动版本工作流只同步版本号与日志，不创建标签。

### 2026-12-05 12:58（UTC+8） · 推送后 CI 监控约定

- 项目协作规则新增推送后自动监控 GitHub Actions 的强制约定，覆盖构建、Chromium、WebKit、axe-core 与 Pages 部署。
- 失败时必须主动读取日志、修复可复现问题并重新推送监控到成功；最终需向用户报告工作流、修复提交、CI 结论与线上状态。

### 2026-12-05 12:50（UTC+8） · 自动版本升级至 v1.8.1

- **版本同步**：package.json 与 package-lock.json 已同步，当前基线版本更新为 v1.8.1。
- **版本校验**：版本脚本已确认 package.json 与 package-lock.json 一致；自动版本工作流只同步版本号与日志，不创建标签。
### 2026-12-05 12:17（UTC+8） · 自动版本升级至 v1.8.0

- **版本同步**：package.json 与 package-lock.json 已同步，当前基线版本更新为 v1.8.0。
- **版本校验**：版本脚本已确认 package.json 与 package-lock.json 一致；自动版本工作流只同步版本号与日志，不创建标签。
### 2026-12-05 12:12（UTC+8） · Apple Liquid Glass UI 全面重构

- 导航、分段控件、操作坞、弹窗与讲义浮层统一为 Apple Liquid Glass 双层结构；正文、题干和选项使用高遮罩阅读表面，避免玻璃叠玻璃影响可读性。
- 日间改为雾蓝与多层冷色光晕，夜间改为深空玻璃；同步 PWA 系统栏、Manifest、主题预览与品牌导航样式，并覆盖减弱透明度、无背景模糊和高对比回退。
- Chromium 交互回归覆盖首页、讲义、刷题、答题卡、交卷、记录和设置；axe 在浅色与深色下均为 0 违规，320/375/768/960/1440 与横屏无横向溢出。通过 30 个测试文件、268 项用例、题库校验、TypeScript 检查和生产构建。
- 修复结果页得分环与历史页综合得分率卡的黑底回归，统一为玻璃描边和蓝色强调；同时处理主题按钮无障碍名称、讲义对比度与快捷键挂载时序，并通过定向 Chromium/WebKit 回归。
### 2026-12-05 11:33（UTC+8） · 今日温故重构与间隔修正

- 当前科目有可出的复习题时显示「今日温故」和本轮题数，移除「立刻开练」及自动启动年度真题的兜底逻辑。
- 只从待修复或已到期的考点选题。同题间隔至少 24 小时，到期优先选本轮未验证的题，单题考点也能按时复习。
- 到期跨日答对后升档，证据不足时档位停在 3 天，补足后逐档延长至 30 天。保留漏选回退和同批次按考点判定到期的规则。
- Node 22.23.5 下通过 30 个测试文件、268 项用例、题库校验、TypeScript 检查和生产构建。回归覆盖选题、升档、冷却刷新与 30 天维护，构建产物已移除旧入口。

### 2026-12-05 11:02（UTC+8） · 自动版本升级至 v1.7.1

- **版本同步**：package.json 与 package-lock.json 已同步，当前基线版本更新为 v1.7.1。
- **版本校验**：版本脚本已确认 package.json 与 package-lock.json 一致；自动版本工作流只同步版本号与日志，不创建标签。

### 2026-12-05 10:05（UTC+8） · 自动版本升级至 v1.7.0

- **版本同步**：package.json 与 package-lock.json 已同步，当前基线版本更新为 v1.7.0。
- **版本校验**：版本脚本已确认 package.json 与 package-lock.json 一致；自动版本工作流只同步版本号与日志，不创建标签。

### 2026-12-05 09:31（UTC+8） · 精简开发日志规则并启用滚动归档

- 将 [AGENTS.md](../AGENTS.md) 的日志要求调整为数值/目录级基线、长期架构红线、2–4 条短迭代记录，并增加超过 15 条或 150 行时的自动归档规则。
- 当前基线的逐文件清单已收敛为目录级概览；原有历史记录已迁至 [DEV_LOG_ARCHIVE.md](./DEV_LOG_ARCHIVE.md)，主日志保留本次记录与最近 8 条功能/修复记录。
- 验证：git diff --check 与 Prettier 检查通过；本次仅修改协作规则与开发日志，无代码或题库变化。

### 2026-12-05 09:21（UTC+8） · 自动版本升级至 v1.6.3

- **版本同步**：package.json 与 package-lock.json 已同步，当前基线版本更新为 v1.6.3。
- **版本校验**：版本脚本已确认 package.json 与 package-lock.json 一致；自动版本工作流只同步版本号与日志，不创建标签。

### 2026-12-05 09:20（UTC+8） · 首页检索、讲义与练习组件模块化

- 应用 CSS 与组件重构补丁：`FullTextSearchTab` 拆出搜索控制区、题目/讲义结果组件及共享高亮与类型；`LectureDrawer` 拆出讲义内容列表和过滤/展开辅助；`PracticeView` 引入 `PracticeContext` 并收敛头部、移动抽屉、题卡、笔记、侧栏与交卷弹窗的职责边界。
- 删除冗余 `src/styles/redesign.css`，将 Quiet Ink 主题和组件覆盖合并到基础、首页、练习与响应式样式，保留现有 `960px` / `768px` 布局断点与主题方案。
- 验证：`npm test` 通过 30 个测试文件、260 项用例；`npm run build` 完成题库与 manifest 校验、TypeScript 类型检查和 Vite 生产构建。题库数量、年份与 SHA-256 均未变化。

### 2026-12-04 20:29（UTC+8） · README 对齐当前实现

- 将 README 从旧版「纸上习卷」暖纸主题修正为「静谧研习 / Quiet Ink」日间与暗色双主题，并同步当前色值、字体层次和阅读字号说明。
- 校准 `960px` / `768px` 响应式断点、桌面左侧导航、移动底部 TabBar、可展开题卡/笔记侧栏、首页默认标签及仿真模考策略，移除旧版渐变与常驻分栏描述。
- 将本地常规校验修正为 `npm test` 后执行 `npm run build`，补充 Node 版本、按需检查与数据同步命令；全量 Chromium、WebKit 与 axe-core E2E 明确交由 GitHub Actions CI 执行。
- 验证：Prettier 检查通过；`npm test` 通过 30 个测试文件、260 项用例；`npm run build` 完成题库与 manifest 校验、TypeScript 检查和 Vite 生产构建。题库数量、年份与 SHA-256 均未变化。

### 2026-12-04 17:41（UTC+8） · 自动版本升级至 v1.6.2

- **版本同步**：package.json 与 package-lock.json 已同步，当前基线版本更新为 v1.6.2。
- **版本校验**：版本脚本已确认 package.json 与 package-lock.json 一致；自动版本工作流只同步版本号与日志，不创建标签。

### 2026-12-04 17:40（UTC+8） · 稳定崩溃恢复端到端测试

- GitHub Actions #47304991976 的 40 项浏览器测试通过 39 项。失败快照显示 WebKit 已进入崩溃恢复页面，用例仍在等待已移除的科目按钮。两条恢复用例现在在同一次浏览器任务中注入一次性异常并打开「历年真题」，随后核验恢复页面和错误消息。
- 本地通过 260 项单测、题库校验、TypeScript 类型检查和 Vite 构建。Chromium 与 WebKit 分别重复运行两条恢复用例，共 8 次全部通过，覆盖导出失败、取消、确认重置与导入还原。
- 17:46（UTC+8），GitHub Actions #47308873866 在发布提交 `3f5896b` 上通过 260 项单测和 40 项 Chromium、WebKit 与 axe-core 浏览器回归，GitHub Pages 部署成功。线上设置页资源已核验为 v1.6.2。

### 2026-12-04 17:16（UTC+8） · 自动版本升级至 v1.6.1

- **版本同步**：package.json 与 package-lock.json 已同步，当前基线版本更新为 v1.6.1。
- **版本校验**：版本脚本已确认 package.json 与 package-lock.json 一致；自动版本工作流只同步版本号与日志，不创建标签。

### 2026-12-04 17:15（UTC+8） · 修复 Quiet Ink 的 CI 回归

- GitHub Actions #47299321958 的端到端用例仍沿用改版前的首页默认标签和练习入口。测试现在从「按讲义出题」确认题库就绪，在整卷流程显式打开「历年真题」，并适配「仿真模考」、继续草稿和桌面可折叠的答题卡与笔记栏。
- 提高日间次要文字、重点链接和讲义页码标签的对比度，并加深暗夜主题的蓝底按钮和正确答案标记。学习方式标签切换时同步更新文本和背景色，「放弃草稿」按钮的无障碍名称使用可见文案。
- 本地通过 260 项单测、题库与 manifest 校验、TypeScript 类型检查、Vite 构建、ESLint 与 Prettier 检查。Chromium 和 WebKit 定向覆盖首页与练习、暗夜模式、讲义、并发笔记、离线升级和学习记录清除。

### 2026-12-04 16:38（UTC+8） · 自动版本升级至 v1.6.0

- **版本同步**：package.json 与 package-lock.json 已同步，当前基线版本更新为 v1.6.0。
- **版本校验**：版本脚本已确认 package.json 与 package-lock.json 一致；自动版本工作流只同步版本号与日志，不创建标签。

### 2026-12-04 16:35（UTC+8） · Quiet Ink UI 重设计落地

- 应用 UI 重设计补丁：引入「静谧研习 / Quiet Ink」视觉层，日间 `#f7f8fa` / `#ffffff`、暗夜 `#0f1115` / `#161920`，以深钴蓝为单一主强调色，移除纸纹与装饰性背景，并同步 PWA `theme-color`。
- 桌面 `>= 960px` 改为 `232px` 左侧导航栏；首页学习进度卡收敛为继续/自适应/模考主操作与三列指标，默认进入「按讲义出题」；刷题页精简元信息与操作区，桌面题卡/笔记侧栏改为按需展开，移动端保留单行底部操作坞与答题卡抽屉。
- 新增 [redesign.css](../src/styles/redesign.css) 作为最后加载的设计覆盖层，并同步 Chromium 回归断言。
- 验证：`npm test`（30 个测试文件、260 项用例）、`npm run lint`、`npm run format:check` 与 `npm run build`（题库校验、TypeScript 类型检查、Vite 构建）全部通过。未在本地运行全量 E2E / WebKit，由 GitHub Actions CI 门禁执行。
- 题库基线未变（1,200 题，`manifest.json` 数量与 SHA-256 未改动）。

### 2026-12-04 15:52（UTC+8） · 自动版本升级至 v1.5.11

- **版本同步**：package.json 与 package-lock.json 已同步，当前基线版本更新为 v1.5.11。
- **版本校验**：版本脚本已确认 package.json 与 package-lock.json 一致；自动版本工作流只同步版本号与日志，不创建标签。

### 2026-12-04 15:33（UTC+8） · 学习页与清除入口精简

- 将「讲义章节」移到「历年真题」前面，打开讲次列表时默认按讲义顺序排列。
- 将自适应练习与跨年仿真模考合并到学习进度下方的两个按钮。点击模考后选择「均衡随机」或「薄弱/未做优先」，弹窗显示题型和倒计时规格。
- 设置页通过「清除学习记录…」按钮打开确认弹窗。将风险、云端影响、笔记与收藏的可选范围及备份入口放入弹窗，改选范围后重新勾选确认。
- 提交前在 Node 22.23.5 下复验通过 30 个测试文件的 260 项单测、题库校验、TypeScript 检查与生产构建。Chromium 桌面及 375 像素视口抽查通过，校验了标签键盘切换、两种模考策略、清除前导出、取消、按范围清除及焦点恢复。更新现有浏览器回归断言，完整回归由 CI 执行。

### 2026-12-04 14:34（UTC+8） · 自动版本升级至 v1.5.10

- **版本同步**：package.json 与 package-lock.json 已同步，当前基线版本更新为 v1.5.10。
- **版本校验**：版本脚本已确认 package.json 与 package-lock.json 一致；自动版本工作流只同步版本号与日志，不创建标签。

### 2026-12-04 14:30（UTC+8） · 讲义与真题解析表格回归加固

- 结构化表格按逻辑列定位首列，纵向合并的首列标签居中，横向合并单元格保持原有正文对齐。键值表按逻辑列推断行头，修复两科 63 张表中 171 个续行正文被渲染为表头的问题，其中 60 个单元格恢复数字挖空。合并格重叠时回退到 Markdown。
- 讲义和真题解析表按列数及阅读字号确定最小宽度。两列表在窄屏换行，宽表保留表格区域的横向滚动和键盘操作。
- 提交前在 Node 22.23.5 下复验通过 30 个测试文件、260 项单测、题库校验、TypeScript 和生产构建。逐表核对两科 611 张讲义表的网格。浏览器抽查实务 P40、P121、P272 在 375 像素下的对齐、挖空和滚动，以及第 902830 题在 320 像素下的解析表与搜索高亮。新增两条浏览器回归用例，随 Chromium 和 WebKit CI 执行。

### 2026-12-04 14:09（UTC+8） · 自动版本升级至 v1.5.9

- **版本同步**：package.json 与 package-lock.json 已同步，当前基线版本更新为 v1.5.9。
- **版本校验**：版本脚本已确认 package.json 与 package-lock.json 一致；自动版本工作流只同步版本号与日志，不创建标签。

### 2026-12-04 14:08（UTC+8） · 讲义普通表格左列居中修正

- 上一版仅覆盖 `keyValue` 表，普通讲义表格的左侧表头与行标签仍继承左上对齐。现由 [ExplanationText.tsx](../src/components/ExplanationText.tsx) 按逻辑 `gridCol` 标记最左列，Markdown 回退表格按首列索引同步标记；[responsive.css](../src/styles/responsive.css) 统一设置水平、垂直居中，`rowSpan` 后续行的第二列不会误套用。
- 本地视觉实测 P261「火灾危险等级」表：首列表头、轻危险级、中危险级均为 `text-align: center` / `vertical-align: middle`，第二列「Ⅱ级」仍保持左对齐。30 个测试文件 259 项、题库校验、TypeScript、Lint、Prettier 与生产构建全部通过。

### 2026-12-04 13:43（UTC+8） · 自动版本升级至 v1.5.8

- **版本同步**：package.json 与 package-lock.json 已同步，当前基线版本更新为 v1.5.8。
- **版本校验**：版本脚本已确认 package.json 与 package-lock.json 一致；自动版本工作流只同步版本号与日志，不创建标签。

### 2026-12-04 13:39（UTC+8） · 讲义键值表左列居中

- 修复 `.explanationTableKeyValue tbody th` 沿用通用表格单元格左上对齐的问题：键值表左列改为水平、垂直居中，普通表格行头仍保持左对齐。
- 更新结构化表格样式单测；`npm test` 30 个文件 259 项通过，题库校验、TypeScript 检查和生产构建通过。

### 2026-12-04 13:17（UTC+8） · 自动版本升级至 v1.5.7

- **版本同步**：package.json 与 package-lock.json 已同步，当前基线版本更新为 v1.5.7。
- **版本校验**：版本脚本已确认 package.json 与 package-lock.json 一致；自动版本工作流只同步版本号与日志，不创建标签。

### 2026-12-04 13:16（UTC+8） · WebKit 离线冷启动和升级回归

- Pages 运行 `47268821626` 的 WebKit 离线重开用例首次超时，重试通过。离线用例现在轮询浏览器端异步检查的结果，确认清单列出的题库和讲义响应可读后才断网。跨版本用例检查指定清单摘要的缓存桶，双标签页测试等待两份笔记实际落盘。
- 已有控制器在 `activating` 阶段被读到时，页面监听其状态变化，在 `activated` 时重新发起离线数据探测。单测覆盖状态提示从准备中恢复为已缓存。
- 本地通过 259 项单测、题库校验、类型检查、生产构建、ESLint 和格式检查。WebKit 的离线冷启动和跨版本升级各通过 3 次，Chromium 对应场景、题包去重和双标签页落盘共 4 项通过。

### 2026-12-04 12:44（UTC+8） · 自动版本升级至 v1.5.6

- **版本同步**：package.json 与 package-lock.json 已同步，当前基线版本更新为 v1.5.6。
- **版本校验**：版本脚本已确认 package.json 与 package-lock.json 一致；自动版本工作流只同步版本号与日志，不创建标签。

### 2026-12-04 12:43（UTC+8） · 冷启动题包去重与原讲义核对

- 复现 Pages 运行 `47266125917` 中 Chromium 冷启动重复请求综合题包。Worker 在网络下载和写入缓存期间向受控页面复用同一响应。预缓存仍等待成功写入，显式重新下载仍会校验摘要。
- 讲义脚本用标题确认科目。封面无年份时由文件名前缀和 PDF 创建年份共同确认。续表比较采用单元格正文，候选重复时可用原页码和完整结构精确匹配。
- 桌面两份 2026 原讲义试跑分别匹配实务 390 张、综合 221 张。两份重抽数据与发布包逐项一致，交换两份输入均被拒绝。
- 本地通过 258 项单测、题库校验、类型检查、生产构建、ESLint 和格式检查。Chromium 冷启动用例连续通过 5 次，Chromium 与 WebKit 的离线冷启动和跨版本升级共 4 项通过。

### 2026-12-04 12:22（UTC+8） · 自动版本升级至 v1.5.5

- **版本同步**：package.json 与 package-lock.json 已同步，当前基线版本更新为 v1.5.5。
- **版本校验**：版本脚本已确认 package.json 与 package-lock.json 一致；自动版本工作流只同步版本号与日志，不创建标签。

### 2026-12-04 12:20（UTC+8） · 分阶段审计修复与发布验证

- 清除请求先按确认时的仓库坐标和操作 ID 持久化。同一目标可以积压多次请求，完成后只确认对应操作。IndexedDB 事务记录重置代次，降级镜像不会推进未读的 IndexedDB 修订，应急导入会合并同代双槽。
- GitHub 同步的截止时间覆盖响应正文。限流期限随交卷和重连保留，轮换结果未知时用新口令确认远端。原始口令只保留在 IndexedDB，新密文仍按归一化口令派生密钥。
- Worker 按摘要校验入口、应用壳和数据包，用清单指纹隔离请求和淘汰。首装的应用壳和完整离线数据分别就绪。更新失败回收本次独占缓存，题图显式下载项参与统一配额管理。
- 修复跨页切题和双击排除的并发覆盖，计时写入与游标变更分别合并。旧报告补记保留现有题库笔记。搜索等待当前查询生效，摘要按可见结果生成。坏日期、备选答案和大跨度表格分别在对应入口降级处理。
- 升版仅写入主线，遇主线推进时重算。Pages 在部署前核对实际构建提交。README 题量摘要参与一致性检查。清单同步与讲义重抽核验整批输入后替换，歧义讲义表保留原内容。
- 本地通过 30 个文件、257 项单测、题库校验、TypeScript 检查、生产构建及 ESLint。68 张题图和现行备选答案均通过本地检查，题库与清单摘要未变。浏览器回归交 CI 执行。原讲义 PDF 逐表核对及 iOS 真机锁屏待核实。

### 2026-12-04 10:22（UTC+8） · 审计 P0 修复

- 清除前持久化确认时的云端目标。仓库切换后保留原目标的待处理记录。轮次、笔记和收藏使用各自的清除截止时间。
- 弃卷标记仅过滤进行中草稿，沿用 v1 客户端可往返保留的操作标记，从原标记显式删除的历史轮次仍按既有规则合并。
- Service Worker 在构建变更时保留上一代入口及题库，已经取得旧 HTML 的页面可精确读取旧哈希资源。正常导航仍使用新版本。仅数据变更会回收相同构建的旧缓存。
- 云同步、存储、合并和 SW 定向单测共 94 项通过。浏览器回归交由 CI 执行。题库内容与摘要未变。

### 2026-12-03 19:53（UTC+8） · 自动版本升级至 v1.5.4

- **版本同步**：package.json 与 package-lock.json 已同步，当前基线版本更新为 v1.5.4。
- **版本校验**：版本脚本已确认 package.json 与 package-lock.json 一致；自动版本工作流只同步版本号与日志，不创建标签。

### 2026-12-03 19:53（UTC+8） · WebKit 离线状态与设置页点击区域

- 已受 Service Worker 控制的页面直接核对当前发布的题库和讲义缓存；题图状态查询未收到 Worker 回执时，从当前版本的配图缓存统计。
- 桌面设置页顶栏随文档滚动，解决 WebKit 下「保存模板」按钮被吸顶栏部分遮挡的 axe 点击区域失败。
- 244 项单测和生产构建通过，CI 中失败的两条用例已在本地 WebKit 定向复测通过。

### 2026-12-03 19:43（UTC+8） · 自动版本升级至 v1.5.3

- **版本同步**：package.json 与 package-lock.json 已同步，当前基线版本更新为 v1.5.3。
- **版本校验**：版本脚本已确认 package.json 与 package-lock.json 一致；自动版本工作流只同步版本号与日志，不创建标签。

### 2026-12-03 19:40（UTC+8） · 本地进度恢复与离线题图状态

- 启动时合并 IndexedDB 与退出镜像中的有效进度，保留独立编辑并遵循记录删除标记。事务写入吸收尚未落入 IndexedDB 的镜像，保留事务期间出现的新镜像。
- 将本地保存、退出刷盘、跨标签页采纳与保存失败反馈收敛到同一个 Hook。新增同修订号笔记恢复、保存失败、合并回写和重置期间的单测，并将该 Hook 纳入覆盖率统计。
- 设置页分别展示题库与讲义的就绪状态、已缓存题图数量和手动缓存结果。更新 README，并在现有离线冷启动用例里校验两类状态。
- Node 22.23.5 下 30 个测试文件、244 项单测通过，题库校验、TypeScript 检查和生产构建通过。浏览器回归交由 GitHub Actions 执行。

### 2026-12-03 19:22（UTC+8） · 自动版本升级至 v1.5.2

- **版本同步**：package.json 与 package-lock.json 已同步，当前基线版本更新为 v1.5.2。
- **版本校验**：版本脚本已确认 package.json 与 package-lock.json 一致；自动版本工作流只同步版本号与日志，不创建标签。

### 2026-12-03 19:20（UTC+8） · 深度审计修复与部署提交绑定

- 云端清除在加密快照中保留按目标、请求时间和范围生成的回执。重复请求合并后续进度，不再执行第二次清除。同步凭据和默认仓库设计保持原样。
- 备份恢复对重复轮次合并复盘补记与错因；归档确认核对导出时的轮次指纹并跳过期间变动的轮次。超过 32 MiB 的普通备份和历史归档拆分为可一次选择导入的分卷，同批恢复上限 128 MiB。
- 新 Service Worker 安装升级前校验索引与全部题库和讲义 SHA；失败时保留上一版离线缓存。首次安装保持前台优先，缓存完整后才显示就绪。
- 修复非限时 Shift+A–E 排除，新增关闭字符快捷键的偏好。将 38 道缺少反链的真题调整为考点关联，保留页码与小节，构建门禁同时核对关联类型、讲次、小节和页码。
- 自动版本任务上传确切发布 SHA，Pages 以该 SHA 构建和部署。本地 241 项单测、题库校验、类型检查与生产构建通过，浏览器回归交由 GitHub Actions 执行。

### 2026-12-03 16:05（UTC+8） · 自动版本升级至 v1.5.1

- **版本同步**：package.json 与 package-lock.json 已同步，当前基线版本更新为 v1.5.1。
- **版本校验**：版本脚本已确认 package.json 与 package-lock.json 一致；自动版本工作流只同步版本号与日志，不创建标签。

### 2026-12-03 16:04（UTC+8） · Issue #16 结构化讲义表提取、渲染与质量断言修复

- **讲义表提取与数据修正**：更新 [reextract-lecture-tables.py](../scripts/reextract-lecture-tables.py) 并重新生成 [fire_technical_lectures.json](../public/data/fire_technical_lectures.json)、[fire_comprehensive_lectures.json](../public/data/fire_comprehensive_lectures.json) 与 [manifest.json](../public/data/manifest.json)：统一全角 `％/／` 为半角 `%/ /`；规范单行多列与左侧通高合并栏位处理；新增首行数据行识别（编号列表、长句及无 `colSpan` 仅 `rowSpan` 场景）并限定多行列表头必须含 `colSpan > 1`，彻底消除跨 `thead/tbody` 合并格。当前统计：技术实务 390 张（`keyValue=80`、`caption=37`、含合并格 `236`，`lectureSha: a3080a8f4f69`），综合能力 221 张（`keyValue=26`、`caption=16`、含合并格 `122`，`lectureSha: 95e3f41c53e4`）。
- **前端渲染与样式修复**：[ExplanationText.tsx](../src/components/ExplanationText.tsx) 空表头单元格不再填充占位符 `—`；[tableMask.ts](../src/lib/tableMask.ts) 在 `resolveStructuredTable` 增加跨表头边界防御回退；[responsive.css](../src/styles/responsive.css) 改用 `border-style: hidden` 与统一 `1px` 单元格边框（移除破坏合并格边框的 `:last-child` / `tr:last-child` 覆盖），并将折行改为 `overflow-wrap: break-word`、`thead th` 改为 `white-space: pre-line`。
- **回归测试与门禁**：[structuredTable.test.ts](../src/__tests__/structuredTable.test.ts) 新增全量 611 张讲义表的矩形网格几何（无重叠、无 `rowSpan` 越界、无锯齿行）、首行非列表/长句列表头与零全角 `％/／` 断言，以及空表头/`border-style: hidden` 样式校验；`npm test`（29 文件 / 237 用例）、`npm run build`（`data:check` + `tsc --noEmit` + `vite build`）、`npm run lint`（0 errors）、`npm run format:check` 与 `npm run version:check`（`v1.5.0`）全部通过；按 [AGENTS.md](../AGENTS.md) 约定未在本地运行全量 E2E/WebKit，交由 GitHub Actions CI 门禁执行。

### 2026-12-03 15:32（UTC+8） · 自动版本升级至 v1.5.0

- **版本同步**：package.json 与 package-lock.json 已同步，当前基线版本更新为 v1.5.0。
- **版本校验**：版本脚本已确认 package.json 与 package-lock.json 一致；自动版本工作流只同步版本号与日志，不创建标签。

### 2026-12-03 15:25（UTC+8） · Issue #16 方案 A 全量落地（结构化表格渲染器 + 611 张讲义表矢量框线重抽 + 真题表修复）

- **前端结构化表格与样式（方案 A 第 1 步）**：扩展 [types.ts](../src/types.ts) `LectureBlock.table`（支持 `caption`、`keyValue` 无列头键值对模式、`rowSpan`/`colSpan` 与 `isHeader`），并在 [packLoader.ts](../src/lib/packLoader.ts) 与 [sync-manifest.mjs](../scripts/sync-manifest.mjs) 增加严格 schema 校验；升级 [ExplanationText.tsx](../src/components/ExplanationText.tsx)、[LectureDrawer.tsx](../src/components/LectureDrawer.tsx) 与 [responsive.css](../src/styles/responsive.css)，移除 `.explanationTable thead th` 的 `white-space: nowrap` 改为自然换行，原生支持 `<caption>`、`<th scope="row">` 与合并单元格渲染；同步适配 [tableMask.ts](../src/lib/tableMask.ts) 与 [search.ts](../src/lib/search.ts) 确保合并单元格列头识别、数字挖空计数与全文检索摘要准确无误。
- **真题解析表瑕疵修复（方案 A 第 3 步）**：修正 `public/data/fire_technical.json` 中 `902830`（补齐两列表头 `敷设项目 / 电气火灾隐患情形`）、`902915`（`0≤15°` / `0>30°` 改为 `θ≤15°` / `θ>30°`）与 `903052`（`防护却` 改为 `防护冷却`），并执行 `npm run data:sync` 同步更新 `public/data/manifest.json`（`fire_technical` `sha` 更新为 `077af94fb58e`）。
- **2026 原讲义 611 张表格矢量框线全量重抽（方案 A 第 2 步完成）**：新增并执行 [reextract-lecture-tables.py](../scripts/reextract-lecture-tables.py)，基于两份 2026 原讲义 PDF 矢量框线坐标、`dedupe_chars(tolerance=1.2)` 消除伪粗体叠字、全宽标题行提取为 `caption`、键值对表识别及跨页续表合并，完成全部 **611 / 611** 张表格重抽（技术实务 390/390，其中 `keyValue=18`、`withSpan=239`、`caption=25`；综合能力 221/221，其中 `keyValue=10`、`withSpan=123`、`caption=14`；0 未匹配、0 质量告警），严格保持 `kpId` / `section.id` / 页码 / `linkedQuestionId` 与 `lectureRef` 零漂移，并同步更新 `manifest.json`（`fire_technical` `lectureSha: e0b1890e5fe8`，`fire_comprehensive` `lectureSha: 921ff9db6f41`）。
- **回归测试与门禁**：新增 [structuredTable.test.ts](../src/__tests__/structuredTable.test.ts)（7 项用例，覆盖合并表头、键值对表、数字挖空、检索摘要、schema 校验、CSS 换行、3 处真题修复以及全量 611 张讲义表 100% 结构化覆盖与零回归质量断言）；`npm run build`（`data:check` + `tsc --noEmit` + `vite build`）与相关 Vitest 单元测试全部通过。

### 2026-12-03 14:19（UTC+8） · 自动版本升级至 v1.4.2

- **版本同步**：package.json 与 package-lock.json 已同步，当前基线版本更新为 v1.4.2。
- **版本校验**：版本脚本已确认 package.json 与 package-lock.json 一致；自动版本工作流只同步版本号与日志，不创建标签。

### 2026-12-03 14:17（UTC+8） · 自动版本递增不创建标签

- **版本流程**：保留自动递增 package.json / package-lock.json；版本提交同步开发日志，递增依据改为最近一次 chore(release) 提交之后的 Conventional Commits。
- **标签清理**：移除前次误生成的 v1.4.1 Git 标签；自动版本工作流不再创建或推送标签。
- **验证记录**：npm test 的 28 个测试文件、230 个用例通过；npm run build 的题库校验、TypeScript 检查和 Vite 构建通过。未在本地运行全量 E2E，由 GitHub Actions 门禁执行。
- **题库基线**：未改动 public/data/*.json 或 manifest.json；题库数量及 SHA-256 未变化。

### 2026-12-03 14:02（UTC+8） · 自动版本升级至 v1.4.1

- **版本同步**：package.json 与 package-lock.json 已同步，当前基线版本更新为 v1.4.1。
- **版本校验**：版本脚本已确认 package.json 与 package-lock.json 一致；自动版本工作流只更新版本号与开发日志，不创建 Git 标签。

### 2026-12-03 13:59（UTC+8） · 审计修复与自动版本补丁

- **界面与交互**：历史、设置与讲义抽屉改为按需加载；讲义数字挖空仅在表格含可遮蔽数值时显示；补齐讲义抽屉窄屏/E2E 覆盖，并修复练习路由引用、计时器回调和错因注记同步边界。
- **版本与部署**：新增 Conventional Commits 版本递增与版本文件一致性检查；版本脚本在发布提交前同步本日志。Pages 等自动版本工作流完成后再构建最新 main，部署包中的版本与发布版本一致。
- **验证记录**：
  - npm test：28 个测试文件、229 个用例全部通过。
  - npm run build：题库校验、TypeScript 检查和 Vite 构建全部通过；现有孤立考点质量提示为 5 + 4 个，Vite 对 theme-init.js 的提示保留。
  - 按 AGENTS.md 未在本地运行全量 E2E；由 GitHub Actions Chromium + WebKit + axe-core 门禁验证。
- **题库基线**：未改动 public/data/*.json 或 manifest.json，题库仍为 1,200 题，SHA-256 未变化。

### 2026-12-03 13:04（UTC+8） · Issue #15 CI 失败修复：E2E 夹具与归档/恢复交互对齐

- **CI 失败**：推送后的 `Deploy LearnLoop-PWA to GitHub Pages` run `47037249107` 在 `Run E2E and accessibility tests` 失败，6 个用例（3 个场景 × Chromium/WebKit）未通过；前序 typecheck、lint、format、题库校验、单测与 PWA 构建均通过。
- **GitHub 同步夹具**：Issue #15 Batch 1 新增远端 `data.sha` 40 位十六进制强校验后，E2E 原先返回的 `e2e-sha-N` 在第二次同步 GET 时被拒绝（「远端文件 SHA 格式无效，已拒绝继续同步」），导致退出练习未产生第二次 PUT。测试夹具改为 `putCount.toString(16).padStart(40, "0")`，保持真实 GitHub blob SHA 格式；应用侧强校验不变。
- **ErrorBoundary 恢复提示**：Batch 1 将备份恢复改为显式汇报「恢复 N 条有效内容 / 跳过 M 条重复或无效记录」，E2E 断言同步更新为新提示，不再期待旧的「已合并导入本地进度备份」。
- **历史归档两步精简**：Batch 1 将归档导出与本地精简拆成两步确认，E2E 依次点击「第一步：导出归档文件」、勾选归档保存确认、点击「第二步：确认精简本地记录」；归档导入提示同步对齐为「历史归档已恢复 N 轮记录」。
- **定向验证**：CI 失败排查范围内，在本地定向运行上述 3 个场景：Chromium 3/3 通过、WebKit 3/3 通过；未在本地运行全量 Playwright/WebKit E2E，仍由 GitHub Actions 完成全量门禁。

### 2026-12-03 12:42（UTC+8） · Issue #15 × Issue #13 合并收口与最终门禁

- **合并策略**：将 `origin/main` 的 Issue #13 修复合入 Issue #15 三批提交；保留 Issue #15 的数据安全、学习逻辑与无障碍主改动，同时恢复 Issue #13 的口令强度与轮换 UI、归档恢复入口、更具体的 25 道纯图替代文本、SW 自动预缓存网络判断与 E2E axe moderate 严格门禁。
- **SW 消息口径**：显式 `requestMediaPrecache()` 使用 `PRECACHE_MEDIA`（忽略网络启发式，强制补齐离线题图）；注册及首次 controller claim 的空闲预缓存使用 `AUTO_PRECACHE_MEDIA`，由 SW 的 `maybePrecacheMediaAssets()` 按 save-data / cellular / 2G / 3G 条件跳过。
- **题库基线**：`npm run data:sync` 后 `fire_technical` sha 为 `2aaeecf8514d`、`fire_comprehensive` sha 为 `97f4ad2623ee`，`manifest.json` 与本文顶部基线表已同步。
- **验证记录**：
  - `npm test`：26 个测试文件 / 223 个用例全部通过。
  - `npm run build`：`data:check` + `tsc --noEmit` + `vite build` 全部通过；纯图解析缺替代文本告警为零。
  - `npm run lint`：0 errors（11 条既有 `exhaustive-deps` warnings）。
  - `npm run format:check`：全部文件符合 Prettier 规范。
  - `npm run data:check`：1,200 题、207 讲、纯图替代文本完整；仅剩 5 + 4 个孤立考点质量提示（非本批问题）。
  - 按 AGENTS.md 未在本地运行全量 Playwright/WebKit E2E，交由 GitHub Actions CI 做 Chromium + WebKit + axe-core 全量门禁。

### 2026-12-03 12:26（UTC+8） · Issue #15 Batch 3：UI、WCAG 2.2 AA、Safari 兼容与测试基建

- **交互与布局（H16、H18、H19、M17）**：讲义关闭按钮改用 44px iconToolBtn；焦点陷阱不再过滤 position:fixed 元素，并以可见矩形与样式判定还焦目标；桌面断点自动关闭移动练习抽屉，交卷后聚焦成绩报告标题。讲义搜索态小节导航在目标被过滤时自动清空搜索，跨小节定位优先限定目标 section；补齐 bankHeaderCard、adaptive 考点标签样式，清理取消讲义加载的 loading 标志、路由切题残留讲义与连接测试卸载后更新。375px 下隐藏返回文字、收紧顶栏间距并保留触控热区。
- **无障碍与 Safari（M18、M19、L7）**：提亮暗夜 seal/wrong 色，表单控件统一使用 input-border，放大表格挖空/讲义清除/归档链接/引用按钮触控区域；补齐 -webkit-backdrop-filter、横屏安全区、灯箱图片尺寸约束、常驻 aria-live，图表增大顶部留白并补充键盘说明与 UTC+8 日期朗读列表。非限时模式支持 Shift+A–E 排除选项，IME Escape 与 e.repeat 不再误触。
- **数据、脚本与工程卫生（L5、L6、L8、M20a）**：为全部解析配图补齐 explanationImageAltTexts，纯图解析替代文本告警清零；npm run data:sync 后题库 SHA 更新为 550fd0470eaa / 66feb061e4cf。sync-manifest 增加讲义随堂例题 linkedQuestionId 校验，E2E 静态服务补齐 jpg/jpeg MIME；.gitignore 忽略 coverage/ 并清理本地过期覆盖率文件。E2E axe 门禁扩展到 moderate，并新增 375px 模考顶栏回归。
- **验证记录**：
  - npm test：25 个测试文件 / 215 个用例全部通过（新增 Batch 3 静态与行为守护、前面批次全部回归）。
  - npm run data:check：1,200 题、207 讲、全部解析配图替代文本完整；仅剩 5 + 4 个孤立考点质量提示（非本批问题）。
  - 按 AGENTS.md 未在本地运行全量 Playwright/WebKit E2E，交由 GitHub Actions CI 做 Chromium + WebKit + axe-core 全量门禁。

### 2026-12-03 12:12（UTC+8） · Issue #15 Batch 2：学习逻辑、计时器与近期特性闭环

- **错因与复盘笔记（H11、H15、H17、M20b）**：错因面板增加 600ms 防抖、切题/卸载/visibilitychange/pagehide 捕获刷盘，复制复盘前显式 flush 并覆盖最新错因；空输入不再写墓碑，错因排序、时间戳与 CRDT 合并统一为码位序与非负原始时间。导出笔记区分首次提交笔记与复盘补记，显式清空复盘补记不再让 questionNotes 旧值复活；清空时保留本轮原始笔记索引。已交卷题卡同时识别原始笔记与复盘补记。
- **自适应与统计（H12、M10、M12）**：weak 考点优先重考当前错题（1 天冷却），隔离题不进入重放流水；单题考点池轮转从固定 1 天推进至 3 天验证间隔。巩固 nextReviewAt 改为基于 lastCorrectAt，避免同日重复确认推迟到期；年份卡片收紧标题回退并排除重练污染；120 分整卷判定不再把 60 题多选专项误计为整卷；诊断科目顺序固定，智能抽题按 canonicalId 去重。
- **表格挖空、检索与提示词（H13、M11、M13、M14）**：数字挖空支持变量阈值、全角/半角分数与区间、负号、双单位范围及 mA、m/s、kW、V、N、t 等完整单位；面积列 2000 不再误当年份，序号列不参与挖空。讲义表索引改用清洗后的文本，搜索跳转保留表格范围过滤，题干与选项同字段全词命中获得更高权重；跨科检索显式传入真实题数，消除“共 0 题”。
- **计时器与输入边界（H14、L4、M15、M16、L3）**：计时器使用单调时钟、读取耗时即封顶休眠 gap，监听改为捕获阶段且 timerLimitSec 变化不再回跳 baseElapsed；复习刷新使用实时 Date.now 并在 settledRuns 变化时刷新。IME Escape、e.repeat、横向可滚动表格方向键、SVG/Text 触摸目标与过期题库加载 token 均得到防护，活动练习重复题目 ID 在交卷前去重。
- **验证记录**：
  - npm test：24 个测试文件 / 211 个用例全部通过（新增错因/笔记导出、表挖空边界、weak 与单题调度、统计去重、提示词题数、讲座表格过滤、计时延迟与重复题交卷回归）。
  - npm run build：data:check、tsc --noEmit、vite build（79 modules）全部通过。纯图解析替代文本告警仍留待 Batch 3。

### 2026-12-03 11:51（UTC+8） · Issue #15 Batch 1：数据零丢失、云同步与 PWA/SW 稳定性

- **云同步数据安全（H1–H5、M1、M6、M8、L1–L2）**：
  - [githubSync.ts](../src/lib/githubSync.ts) 仅在 x-ratelimit-remaining === 0 时解析限流重置时间，403 权限错误不再被误判为可重试；新增 PAT 可打印 ASCII、owner/repo/branch 路径卫生及 40 位 data.sha 校验，并在清库合并前提升清除后离线新建笔记/收藏的 LWW 时间戳。
  - [useCloudSync.ts](../src/hooks/useCloudSync.ts) 统一处理配置切换后的续传收尾，切换目标时丢弃旧目标的 pendingResync；同步使用启动时设置/凭证快照并在每个 await 后复核 epoch，待清库标记删除失败不再静默吞错，保留内存意图并安排重试。
  - [storage.ts](../src/lib/storage.ts) 将待清库删除改为 IndexedDB + localStorage 双端成功门禁；[CloudSyncSettingsCard.tsx](../src/components/settings/CloudSyncSettingsCard.tsx) 同步配置与凭证改为顺序提交、失败回滚，消除 Promise.all 半提交。
- **本地恢复与并发持久化（H3、H7、H8、M2–M5、M7、M9）**：
  - 新增显式备份恢复路径：墓碑不再静默吞掉归档/清前备份，恢复轮次自动生成新 ID，笔记/收藏时间戳越过墓碑，并明确汇报恢复/跳过数量；历史归档精简改为“先导出、确认文件保存、再精简”的两步确认。
  - 修复 flushWriteQueue 旧 IDB 回调回写覆盖 pagehide 新镜像、每轮写入前重新等待 reset、loadProgress/启动 hydration 与跨标签重置竞态、活动练习越界草稿键、纯笔记/看答案错误推进草稿版本、恢复导出空快照及 CRDT 零值规范化口径。
- **PWA/SW 与题库缓存（H6、H9–H10）**：
  - [sw.js](../public/sw.js) 将媒体预缓存移出 activate.waitUntil，改为空闲 PRECACHE_MEDIA、最多 5 并发与 12 秒超时；JSON 入桶强校验 Content-Type。
  - [swRegister.ts](../src/lib/swRegister.ts) 首次 clients.claim() 正确记录初始 controller、仅将 installing → redundant 判为安装失败，并在激活后空闲期请求媒体预热；[packLoader.ts](../src/lib/packLoader.ts) 对损坏/错误 MIME 的 manifest 缓存执行驱逐 + cache: 'reload' 单次重试。
- **验证记录**：
  - npm test：23 个测试文件 / 197 个用例全部通过（新增 GitHub 403/配置卫生、墓碑恢复、SW 并发媒体预热、controller 首次 claim、manifest 损坏恢复、存储镜像/待清库双端删除等回归）。
  - npm run build：data:check（1,200 题、207 讲、1,200/1,200 可出题）、tsc --noEmit、vite build（79 modules）全部通过。纯图解析替代文本告警仍为 Batch 3 范围（12 + 13）。

### 2026-12-03 10:15（UTC+8） · Issue #13 可执行审计项闭环（P1×1 + P2×3 + P3×6）

- **P1 归档恢复语义（[historyArchive.ts](../src/lib/historyArchive.ts)、[merge.ts](../src/lib/merge.ts)、[progressSanitize.ts](../src/lib/progressSanitize.ts)、[useProgressActions.ts](../src/hooks/useProgressActions.ts)、[LocalBackupCacheCard.tsx](../src/components/settings/LocalBackupCacheCard.tsx)）**：新增 `restoredRunIds` 显式恢复时间戳与独立 `restoreHistoryArchive()`；归档导入不再走普通备份合并，恢复时间高于旧墓碑时轮次重新可见，旧快照仍不会复活已删除记录，后续真实删除仍按 LWW 覆盖恢复。新增归档导出→精简→重新导入 E2E 回归及多设备旧墓碑合并单测。
- **P2 无障碍与移动端（[responsive.css](../src/styles/responsive.css)、[fire_technical.json](../public/data/fire_technical.json)、[fire_comprehensive.json](../public/data/fire_comprehensive.json)、[sync-manifest.mjs](../scripts/sync-manifest.mjs)、[e2e/app.spec.ts](../e2e/app.spec.ts)）**：移动端输入框/文本域/下拉框统一不小于 `16px`，不禁用页面缩放；补齐 3 张题干图与 25 道纯图解析题的具体 alt，题库校验对题干图及纯图解析的空值/通用占位直接报错；axe 门禁改为默认 `violations.length === 0`，不再按 critical/serious 过滤。
- **P3 同步、缓存与工程治理（[crypto.ts](../src/lib/crypto.ts)、[githubSync.ts](../src/lib/githubSync.ts)、[CloudSyncSettingsCard.tsx](../src/components/settings/CloudSyncSettingsCard.tsx)、[sw.js](../public/sw.js)、[swRegister.ts](../src/lib/swRegister.ts)、[.github/workflows/deploy.yml](../.github/workflows/deploy.yml)）**：新增口令强度提示与显式轮换流程（旧口令解密→新口令重加密→按 blob SHA 原子上传，失败保留旧密文/旧本机口令）；Service Worker 在可识别 Wi-Fi/非省流量网络自动预缓存题图，蜂窝网络按需缓存，设置页提供手动全量缓存；加入 `.nvmrc` Node 22、ESLint、Prettier、Vitest V8 覆盖率阈值与 Playwright 失败产物上传；统一 LF 与 `\r+\n` 归一化，修复跨平台 build stamp。
- **题库与基线**：两科仍各 600 题、1,200 题全部可出题；`fire_technical` SHA `acf0c7506278`，`fire_comprehensive` SHA `bea1907bb5c9`，manifest 已同步。
- **残余内容风险**：自动化仅验证结构、答案 ID、图片替代文本与代码行为，无法独立证明真题答案、规范时效、讲义语义及版权授权；Issue #13 中列出的内容质量残余风险仍需人工与来源侧核验。
- **验证**：`npm test` 通过（24 个测试文件 / 189 个用例）；`npm run test:coverage` 通过（`src/lib` 语句 86.19%、分支 75.39%、函数 90.41%、行 89.44%，阈值 80/65/80/85）；`npm run lint` 通过（8 条既有 hook 依赖 warning）；`npm run format:check` 通过；`npm run build` 通过（80 modules，CSS 100.33 kB / JS 377.28 kB）。按项目策略未在本地跑全量 E2E/WebKit，新增归档恢复 E2E 交由 CI 的 Chromium + WebKit + axe 门禁执行。

### 2026-12-02 23:32（UTC+8） · 修复讲义直达按钮 WCAG 2.5.3（`label-content-name-mismatch`）无障碍门禁报错

- **问题根因**：
  - GitHub Actions CI（run `46909939173`）在 Chromium E2E 用例 11 的历史诊断看板触发 axe-core `label-content-name-mismatch`（serious）：[HistoryDiagnosticsPanel.tsx](../src/components/history/HistoryDiagnosticsPanel.tsx) 中 `.kpLectureInlineBtn` 可见文字为「看讲义」，但 `aria-label` 写为 `查看 ${entry.kp.title} 讲义`，未包含连续可见文本「看讲义」。
  - 顺带全站巡检所有带 `aria-label` 的按钮，发现 [KnowledgePointsTab.tsx](../src/components/home/KnowledgePointsTab.tsx) 中纯讲义零真题行亦存在同类隐患：`.kpSelectBtn.lectureOnly` 用 `aria-label` 覆盖了内部大纲与页码可见文本；`.kpLectureBtn` 在无真题时可见文字为「阅读讲义」但 `aria-label` 仍为 `查看 ${kp.title} 讲义`。
- **修复与回归守护**：
  - [HistoryDiagnosticsPanel.tsx](../src/components/history/HistoryDiagnosticsPanel.tsx)：将 `.kpLectureInlineBtn` 的 `aria-label` 调整为 `` `看讲义：${entry.kp.title}` ``。
  - [KnowledgePointsTab.tsx](../src/components/home/KnowledgePointsTab.tsx)：移除 `.kpSelectBtn.lectureOnly` 覆盖性 `aria-label`（改为 `title`，与可刷题行保持一致以可见内容作为无障碍名称），并将 `.kpLectureBtn` 的 `aria-label` 按状态对齐为 `` hasQuestions ? `查看 ${kp.title} 讲义` : `阅读讲义：${kp.title}` ``。
  - [e2e/app.spec.ts](../e2e/app.spec.ts)：在用例 11 切出纯讲义零真题行 `.kpRow.lectureOnlyRow` 后补充 `expectNoSeriousAxeViolations(page)` 回归守卫。
- **验证记录**：
  - `npm run typecheck`、`npm test`（23 个测试文件 / 181 个用例）、`npm run build`（`data:check` + `tsc --noEmit` + `vite build`）全部通过。

### 2026-12-02 23:00（UTC+8） · Step 2：结构化错因全站闭环、讲义规范表「数字挖空」背诵与文档同步（`72dca21`）

- **统一结构化错因聚合（[mistakeAnnotations.ts](../src/lib/mistakeAnnotations.ts)、[exportNotes.ts](../src/lib/exportNotes.ts)）**：
  - 新增 `buildCanonicalMistakeAnnotations(pack, runs)`、`getMistakeReasonLabel`、`getMistakeReasonShortLabel`，按 `(updatedAt || settledAt, settledAt, run.id)` 为每道题确定性取最新 `MistakeAnnotation`（忽略未标注的旧/新轮次，且完整尊重用户显式清空 `reasons: [], note: ''` 后的最新状态）。
  - 重构 `buildNotesMarkdownHandbook` 复用同一聚合口径，确保 Markdown 笔记手册导出与界面展示保持一致。
- **历史记录诊断新增「错因画像」与一键专项重练（[stats.ts](../src/lib/stats.ts)、[HistoryDiagnosticsPanel.tsx](../src/components/history/HistoryDiagnosticsPanel.tsx)、[HistoryView.tsx](../src/components/HistoryView.tsx)）**：
  - 在 `buildHistoryDiagnostics` 中新增 `mistakeReasons` 聚合统计（跨已结算轮次按 `canonicalId` 去重，并按科目拆分 `subjects` 题号桶，确保一键重练始终以安全单科卷启动）。
  - 在 `HistoryDiagnosticsPanel` 新增横跨双栏的「错因画像（已标注 N 题）」卡片（横向条形占比分布 + 单科 `重练 (N)` 或跨科 `重练实务 / 重练综合` 按钮），由 `HistoryView` 启动标题为 `错因专项 · {错因}` 的专项练习。
- **错题本按错因筛选、卡片预览与 AI 复盘自动携带错因（[WrongBankTab.tsx](../src/components/home/WrongBankTab.tsx)、[HomeView.tsx](../src/components/HomeView.tsx)）**：
  - 在 `WrongBankTab` 新增条件展示的「按错因筛选」胶囊条（仅当当前池存在已标注题目时展示），错题卡片展示结构化错因标签与短评预览（`.bankMistakePreview`），刷题与 AI 复盘标题同步带入所选错因名称。
  - 在 `HomeView` 的单科错题本复制与两科联查 AI 复盘复制中自动注入对应题目的最新 `mistakeAnnotation`，与刷题页复盘 Markdown 格式保持一致。
- **讲义规范表「数字挖空背诵」模式（[tableMask.ts](../src/lib/tableMask.ts)、[ExplanationText.tsx](../src/components/ExplanationText.tsx)、[LectureDrawer.tsx](../src/components/LectureDrawer.tsx)、[lecture.css](../src/styles/lecture.css)、[home.css](../src/styles/home.css)、[settings.css](../src/styles/settings.css)）**：
  - 新增 `splitMaskableTableCell`，精准识别消防规范表格中的纯数字与带运算符/单位的参数值（如 `3.00`、`≥1.50`、`＜28℃`、`≥10％`、`36m³`、`≥0.15MPa`），同时保留 4 位年份（`2025`）、序号（`1．`）、国标号（`GB55037`）、令号/楼层（`61号`、`第3层`）。
  - `ExplanationText` 支持 `maskTableNumbers` 模式，将规范数字渲染为符合 WCAG AA 对比度的可点击 `.tableClozeChip` 按钮（默认显示 `···`，点击逐个翻开/重新遮盖）；`LectureDrawer` 在含表格讲次的工具栏提供「数字挖空 / 显示数字」切换与状态提示条。
- **文档同步与测试验证（[README.md](../README.md)、[mistakeAndCloze.test.ts](../src/__tests__/mistakeAndCloze.test.ts)、[e2e/app.spec.ts](../e2e/app.spec.ts)）**：
  - 同步更新 [README.md](../README.md)，对齐「纸上习卷」双主题说明、207 讲离线讲义闭环、结构化错因画像与规范表数字挖空背诵能力。
  - 新增 [mistakeAndCloze.test.ts](../src/__tests__/mistakeAndCloze.test.ts)（4 用例覆盖错因最新聚合/显式清空、`exportNotes` 同步、跨科 `mistakeReasons` 诊断与 `splitMaskableTableCell` 识别规则），并在 [e2e/app.spec.ts](../e2e/app.spec.ts) 用例 11 补充交卷后标注错因 → 历史记录「错因画像」断言、讲义「数字挖空」点击揭晓断言与 axe-core 无障碍检查。
  - `npm test`：23 个测试文件 / 181 个用例全部通过。
  - `npm run build`：`data:check`（1,200 题 + 207 讲义包校验通过）、`tsc --noEmit`、`vite build`（79 modules，CSS `98.90 kB` / JS `368.91 kB`）全部通过。

### 2026-12-02 22:43（UTC+8） · Step 1：207 讲离线讲义全站闭环打通（讲义全文检索、全站直达入口、按篇筛选与例题自测）

- **全库检索同步支持 2026 离线讲义（[search.ts](../src/lib/search.ts)、[FullTextSearchTab.tsx](../src/components/home/FullTextSearchTab.tsx)）**：
  - 在 `search.ts` 新增带 `WeakMap` 索引缓存的离线讲义检索引擎 `searchLectures`，支持跨讲次标题/章节/小节/Markdown 表格/正文/随堂例题的多词 AND 语境检索、按范围筛选（全部内容 / 仅规范表格 / 正文与要点 / 随堂例题）、Markdown 表格管道清洗片段与按讲聚合去重排序。
  - 在 `FullTextSearchTab.tsx` 新增「真题题库 / 2026 讲义」检索目标切换（沿用「仅当前科 / 两科联查」），仅切入讲义检索模式时才经 `loadSubjectLecturePack` 按需懒加载讲义包（保持冷启动零冗余下载），支持一键「翻看讲义 PXX」（预填高亮搜索词并定位页码/小节）与「刷本讲真题」。
- **全站补齐关联讲义直达入口（[lectureLink.ts](../src/lib/lectureLink.ts)、[WrongBankTab.tsx](../src/components/home/WrongBankTab.tsx)、[FullTextSearchTab.tsx](../src/components/home/FullTextSearchTab.tsx)、[HistoryView.tsx](../src/components/HistoryView.tsx)、[HistoryDiagnosticsPanel.tsx](../src/components/history/HistoryDiagnosticsPanel.tsx)、[HomeView.tsx](../src/components/HomeView.tsx)、[App.tsx](../src/App.tsx)）**：
  - 抽离共享工具 `resolveQuestionLectureLink`、`getKnowledgePointCategory`、`splitLectureExampleContent`。
  - 在错题本/收藏夹/笔记题卡片底栏新增「讲义 PXX」、在全库检索题目展开解析区新增关联讲义芯片与「翻看讲义 PXX」、在历史记录页「高频薄弱考点」行新增「看讲义」直达按钮。
- **「讲义章节」按篇筛选与释放 9 个无近 6 年真题讲次（[KnowledgePointsTab.tsx](../src/components/home/KnowledgePointsTab.tsx)）**：
  - 考点分类胶囊由粗粒度大组升级为按教材「篇」+「真题补充考点」筛选（技术实务 3 篇 + 补充，综合能力 4 篇 + 补充）。
  - 放开实务 5 讲、综合 4 讲共 9 个暂无近 6 年真题但具备完整离线讲义的讲次（标注「暂无近6年真题」、点击直接打开讲义阅读；在非「讲义顺序」排序下自动排在可刷题讲次之后，保持高频刷题动线）。
- **讲义抽屉随堂例题自测与原题反向联动（[LectureDrawer.tsx](../src/components/LectureDrawer.tsx)、[App.tsx](../src/App.tsx)、[lecture.css](../src/styles/lecture.css)、[home.css](../src/styles/home.css)、[settings.css](../src/styles/settings.css)）**：
  - 636 道随堂例题拆离选项正文与 `【答案】` 区块，默认隐藏答案提供「查看答案 / 隐藏答案」两段式自测切换（`resolveExampleAnswerVisible`，刷题页精准锚定原题或答案命中检索词时自动展开）；488 道已关联题库原题展示当前做题状态（未做 / 已答对 / 待修错题）并支持「单题去刷」直接入练。
  - `LectureOpenRequest` 新增 `initialSearchQuery`，抽屉内搜索支持结合讲义标题/大纲的跨词上下文匹配，并提供「显示本讲全文」一键恢复阅读。
- **测试与验证记录**：
  - 新增 [lectureIntegration.test.ts](../src/__tests__/lectureIntegration.test.ts)（6 用例）并扩充 [search.test.ts](../src/__tests__/search.test.ts)（新增 2 项讲义检索用例）；在 [e2e/app.spec.ts](../e2e/app.spec.ts) 用例 11 补充按篇筛选、纯讲义行展示、讲义检索表格筛选、抽屉打开与例题自测切换及 axe-core 回归断言。
  - `npm test`：22 个测试文件 / 177 个用例全部通过。
  - `npm run build`：`data:check`（1,200 题 + 207 讲义包校验通过）、`tsc --noEmit`、`vite build`（78 modules，CSS `96.25 kB` / JS `361.36 kB`）全部通过。

### 2026-12-02 22:14（UTC+8） · 移除作答中选中选项右侧对号，消除选中后文字排版跳动

- **问题根因**：
  - [QuestionOptionList.tsx](../src/components/practice/QuestionOptionList.tsx) 在未交卷/未核对状态下，选项被选中（`stateCls === 'selected'`）会在 `.optBtn` 末尾额外插入 `<span className="optEndMark selected"><CheckIcon /></span>`（宽度 `24px` + `gap: 13px` 共挤占 `37px` 横向空间），导致 `.optContent` 宽度突变、较长选项文字发生换行重排；同时选中态本身已具备实心圆形字母标、左侧 `3px` 强调条、高亮边框与背景底色（及 `aria-pressed="true"`），右侧对号属于视觉冗余。
- **修复与回归守护**：
  - **组件与样式清理（[QuestionOptionList.tsx](../src/components/practice/QuestionOptionList.tsx)、[practice.css](../src/styles/practice.css)）**：移除 `renderOptionStatusMark` 中 `stateCls === 'selected'` 分支的右侧对号渲染，并清理不再使用的 `.optEndMark.selected` 样式规则；交卷/核对后的判题对错图标（`correctChoice` / `wrongChoice`）与「正解 / 漏选 / 已排除」标签保持不变。
  - **E2E 回归守护（[e2e/app.spec.ts](../e2e/app.spec.ts)）**：在手机视口刷题回归用例中补充断言，验证未揭晓状态下点击选项不渲染 `.optEndMark` 且 `.optContent` 的 `clientWidth` / `clientHeight` 在选中前后完全一致。
- **验证记录**：
  - `npm test`：21 个测试文件 / 169 个用例全部通过。
  - `npm run build`：`data:check`（1,200 题 + 207 讲义包校验通过）、`tsc --noEmit`、`vite build`（77 modules，CSS `93.90 kB` / JS `346.03 kB`）全部通过。

### 2026-12-02 21:43（UTC+8） · 修复「讲义章节」窄屏横向溢出宽度问题与全站网格/弹性宽度约束加固

- **问题根因**：
  - [home.css](../src/styles/home.css) 中 `.kpList` 使用 `display: grid` 但未显式指定 `grid-template-columns: minmax(0, 1fr)`，隐式列轨默认按子项 `min-content` 撑宽；而 [lecture.css](../src/styles/lecture.css) 为 `.kpOutlineHint` 设置了 `white-space: nowrap`（单讲大纲最长 65 字约 `780px`），导致整张 `.kpRow` 卡片列表在手机（`360px`/`390px`）乃至平板（`768px`）视口下撑宽至 `772px`–`972px`，把卡片右侧的「讲义 / 刷本讲」按钮挤出屏幕并产生页面横向滚动。
  - 同时发现 [KnowledgePointsTab.tsx](../src/components/home/KnowledgePointsTab.tsx) 中位于 `<button>` 内的 `<span className="miniTrack kpMiniTrack">` 因 [base.css](../src/styles/base.css) 未声明 `display: block` 而渲染为 `0×0` 不可见。
- **修复与全站宽度加固**：
  - **讲义章节列表与进度条（[home.css](../src/styles/home.css)、[lecture.css](../src/styles/lecture.css)、[base.css](../src/styles/base.css)）**：为 `.kpList` 补齐 `grid-template-columns: minmax(0, 1fr)`，为 `.kpRow` / `.kpSelectBtn` / `.kpMain` / `.kpTitle` / `.kpOutlineHint` 补齐 `min-width: 0`、`max-width: 100%` 与块级盒模型，并在 `@media (max-width: 640px)` 下将 `.kpSelectBtn` 设为 `flex: none; width: 100%`、`.kpRowActions` 允许 `flex-wrap: wrap`；为 `.miniTrack` / `.miniFill` 补充 `display: block` 恢复讲义卡片完成进度条显示。
  - **全站网格与内嵌宽表格防溢出加固（[base.css](../src/styles/base.css)、[home.css](../src/styles/home.css)、[lecture.css](../src/styles/lecture.css)、[practice.css](../src/styles/practice.css)、[settings.css](../src/styles/settings.css)、[responsive.css](../src/styles/responsive.css)）**：为 `.resumeList`、`.bankList`、`.stemImages`、`.optionsList`、`.explanationImages`、`.mistakeAnnotationHead > div`、`.mobileDockMain`、`.summaryBody`、`.historyList`、`.archiveRetentionPanel`、`.breakdownStackList`、`.weakKpList` 及移动端 `.themeCardGrid`/`.fieldGrid2` 统一补齐 `minmax(0, 1fr)` 轨道与 `min-width: 0` 约束；将 `.lectureSheet` 宽度从 `100vw` 收口为 `100%` 并约束 `.lectureSheetBody`/`.lectureTableBlock`/`.explanationRich`/`.searchExpandPanel`/`.scrollPills`/`.modeSegment` 宽度，同时在 `html` 同步添加 `overflow-x: clip` 纵深防御。
  - **E2E 回归守护（[e2e/app.spec.ts](../e2e/app.spec.ts)）**：在用例 10（暗夜主题 + `390×844` 手机视口）中新增「讲义章节」横向宽度与 `.kpRow`/`.kpStartBtn`/`.kpMiniTrack` 几何回归断言，防止 Chromium 与 WebKit 端再次发生宽度溢出。
- **验证记录**：
  - 无头 Chrome 全视口溢出巡检（`360×800`、`390×844`、`640×800`、`768×1024`、`1280×800` 覆盖首页真题/两科讲义/讲义抽屉/全库检索展开表格/错题笔记/刷题/记录/设置）：全部页面 `scrollWidth === innerWidth`、`0` 个溢出元素；`390×844` 下 `.kpMiniTrack` 恢复为 `220×4px`，大纲单行省略且「讲义 / 刷本讲」按钮完全落在卡片内。
  - `npm test`：21 个测试文件 / 169 个用例全部通过。
  - `npm run build`：`data:check`（1,200 题 + 207 讲义包校验通过）、`tsc --noEmit`、`vite build`（77 modules，CSS `93.94 kB` / JS `346.13 kB`）全部通过。

### 2026-12-02 21:13（UTC+8） · 应用深度审计修复补丁（安全边界、讲义交互、离线媒体缓存与持久化加固）

- **补丁应用（`learnloop-pwa-audit-fixes-20261202.patch`）**：
  - **供应链与离线缓存加固（[deploy.yml](../.github/workflows/deploy.yml)、[public/sw.js](../public/sw.js)、[vite.config.ts](../vite.config.ts)、[src/__tests__/sw.test.ts](../src/__tests__/sw.test.ts)）**：
    - 将 `actions/cache@v4` 固定至不可变 commit SHA `0057852bfaa89a56745cba8c7296529d2fc39830`（`v4.3.0`），全工作流 100% 锁定 40 位 SHA。
    - 在构建期通过 `collectMediaAssets` 与 `computeMediaStamp` 收集 `dist/data/images/**`（68 张配图）并注入 `__MEDIA_STAMP__` 与 `MEDIA_ASSETS`；SW 将媒体缓存版本化为 `learnloop-pwa-media-__MEDIA_STAMP__`，在 `activate` 与 `PRECACHE_MEDIA` 消息下尽力预缓存题图/解析图；`fetchForPrecache` 改用 `isCacheableResponse` 校验响应可缓存性，`precacheDataPacks` 改用 `Promise.allSettled` 防止单包瞬态错误阻断 App Shell 安装。
  - **云同步与加解密安全边界（[crypto.ts](../src/lib/crypto.ts)、[githubSync.ts](../src/lib/githubSync.ts)、[useCloudSync.ts](../src/hooks/useCloudSync.ts)、[storage.ts](../src/lib/storage.ts)）**：
    - `crypto.ts` 新增 `MAX_ENCRYPTED_ENVELOPE_B64_CHARS`，在 Base64 解码与 PBKDF2 派生前对 Gzip 密文与非压缩密文一并执行体积上限拦截，并将运行时 `CACHE_KEY_SALT` 升级为 `crypto.getRandomValues`。
    - `storage.ts` 抽离共享严格路径校验 `normalizeStrictSyncPath` 供 `buildSyncTargetBinding` 与 `githubSync.ts` 复用，拒绝 `.`/`..`/空段/反斜杠/控制字符；`githubSync.ts` 增加远端 `size`/Base64/解码后字节上限检查并将 HTTP 422 重试收窄至 `isMissingSha422Conflict`。
    - `useCloudSync.ts` 引入 `MAX_SYNC_CHAIN_DEPTH = 4` 限制链式续传深度（超限自动标记 dirty 交由后续调度），并在 `onExternalProgressReset` 时保留活跃 `PendingCloudClear` 的待同步脏状态。
  - **本地持久化与题包校验加固（[storage.ts](../src/lib/storage.ts)、[App.tsx](../src/App.tsx)、[packLoader.ts](../src/lib/packLoader.ts)）**：
    - `storage.ts` 通过 `activeResetPromise` 串行化 `resetProgressStorage` 与写入队列，修复无 IndexedDB 环境下删除 `PENDING_CLOUD_CLEAR_KEY` 的成功判定条件，并新增 `flushProgressMirrorSync` 供 `App.tsx` 在 `pagehide`/`visibilitychange` 时同步写入 `localStorage` 镜像提升关闭页面持久性。
    - `packLoader.ts` 在题库/讲义 JSON 解析或结构校验异常时主动清理对应 `DATA_CACHE` 脏条目，并收紧 `validateLecturePack` 的有限有序页码与正整数 `linkedQuestionId` 约束。
  - **讲义抽屉交互、无障碍配图替代文本与 AI 复盘提示（[LectureDrawer.tsx](../src/components/LectureDrawer.tsx)、[types.ts](../src/types.ts)、[QuestionStem.tsx](../src/components/QuestionStem.tsx)、[ExplanationText.tsx](../src/components/ExplanationText.tsx)、[QuestionReadingCard.tsx](../src/components/practice/QuestionReadingCard.tsx)、[ResultExplanationPanel.tsx](../src/components/practice/ResultExplanationPanel.tsx)、[FullTextSearchTab.tsx](../src/components/home/FullTextSearchTab.tsx)、[prompt.ts](../src/lib/prompt.ts)、[scripts/sync-manifest.mjs](../scripts/sync-manifest.mjs)）**：
    - `LectureDrawer.tsx` 新增 `resolveExampleExpanded`（允许手动折叠自动展开的随堂例题，全局切换全展/全收时清空单题覆盖）、`filterSectionBlocksForSearch`（裁剪搜索无子命中的孤立小标题并计入小节标题命中）、`escapeAttrValue`（安全转义选择器属性）以及切科加载前清空旧讲义态。
    - 支持 `Question.imageAltTexts` 与 `explanationImageAltTexts` 透传至题干/解析/全文检索图片与放大预览；`prompt.ts` 在导出的 AI 复盘中标注解析配图数量；`sync-manifest.mjs` 新增「纯图解析缺替代文本」非阻断质量统计告警（当前技术实务 12 题、综合能力 13 题）。
- **补丁验收期间发现并同步修复的问题**：
  - **修复回归测试用例缺陷（[auditFixes2.test.ts](../src/__tests__/auditFixes2.test.ts)）**：补丁中「超限 Gzip 密文拦截」用例误填 `version: 1`（`isEncryptedEnvelope` 仅允许 `v2` 携带 `compression: 'gzip'`）且断言正则 `/超过安全上限/` 与 `crypto.ts` 报错文本 `'远端同步数据体积超出安全限制'` 不符，已修正为 `version: 2` 与 `/超出安全限制/`，并为 `flushProgressMirrorSync` 用例补齐状态重置与跨页外部修订合并验证。
  - **消除 `flushProgressMirrorSync` 多标签页修订竞态与空刷盘（[storage.ts](../src/lib/storage.ts)、[App.tsx](../src/App.tsx)）**：新增 `hasPendingProgressWrite()` 跟踪队列与在途进度写入，`App.tsx` 仅在 `hydratedRef.current && hasPendingProgressWrite()` 时于 `pagehide`/`visibilitychange` 触发同步镜像刷盘（避免未水合占位覆盖或切标签页产生冗余 `storage` 广播）；同时 `flushProgressMirrorSync` 在合并了未采纳外部修订或存在更高已观察修订时不再越权推进 `appliedProgressRevision`，防止后续保存静默丢弃其他标签页变更。
- **验证记录**：
  - `npm test`：21 个测试文件 / 169 个用例全部通过（新增 [auditFixes2.test.ts](../src/__tests__/auditFixes2.test.ts) 12 项回归用例）。
  - `npm run build`：`data:check`（1,200 题 + 207 讲义包校验通过）、`tsc --noEmit`、`vite build`（77 modules，CSS `92.52 kB` / JS `346.13 kB`，`dist/sw.js` 正确注入 `learnloop-pwa-media-0772ef438b93` 及 68 项 `MEDIA_ASSETS`）全部通过。

### 2026-12-02 18:19（UTC+8） · 顶栏品牌印章扶正

- **UI 调整（[base.css](../src/styles/base.css)）**：移除 `.brandMark` 的 `transform: rotate(-3deg)`，顶栏朱砂印章 LOGO 不再倾斜，与浏览器/PWA 图标方向一致（此前「微倾朱砂印章」设计作废）。
- **验证记录**：`npm test`（20 文件 / 157 用例）与 `npm run build`（`data:check`、`tsc --noEmit`、`vite build`）全部通过。

### 2026-12-02 17:26（UTC+8） · 基于谷歌网盘 2026 讲义 PDF 全量重映射 1,200 题并上线离线讲义阅读抽屉

- **问题根因与 2026 讲义结构化解析**：
  - 从谷歌网盘 `一消讲义` 读取《2026-《消防安全技术实务》教材精讲班-黄明峰-.pdf》（458 页，119 讲）与《2026-《消防安全技术综合能力》教材精讲班-黄明峰-.pdf》（358 页，88 讲）。
  - 交叉比对发现原题库 2021–2025 年共 1,000 道真题的 `kpIds` 存在大面积系统性错位（428 道原题直接收录在讲义中的真题，原映射错挂率达 89.0%）；同时补全了技术实务第 97 讲标题末尾缺失的「要求」二字。
  - 按精确讲次起止坐标解析全部 207 讲讲义，生成独立离线讲义包 `public/data/fire_technical_lectures.json`（667.2 KB，119 讲、390 张表格、295 道随堂例题，`lectureSha: e0b1890e5fe8`）与 `public/data/fire_comprehensive_lectures.json`（719.4 KB，88 讲、221 张表格、341 道随堂例题，`lectureSha: 921ff9db6f41`），对纯示意图页面自动插入图示对照提示。
- **1,200 题全量重映射、精确页码锚点与分组精简**：
  - 采用「Tier 1 讲义原题精准匹配（实务 202 题 + 综合 286 题 = 488 题）+ Tier 2 领域检索与 6 路全量逐题审核（剩余 712 题逐题核对讲义正文与规范条文）」完成 1,200 题精确关联：技术实务修正 `kpIds` 489 题（474 题归入 2026 精讲 + 126 题归入 16 个真题补充考点），综合能力修正 `kpIds` 483 题（552 题归入 2026 精讲 + 48 题归入 9 个真题补充考点）。
  - 清理技术实务零散的 26 个「高频专题」分组，保留清晰的两级分组（`2026教材精讲班` + `真题补充考点`）；保留所有 207 讲原有 `kp.id`/`code` 兼容性，并为每讲补充 `chapter`（篇·章）与 `outline`（小节大纲）。
  - 为全部 1,026 道归属 2026 讲义的真题写入精确 `lectureRef`（`kpId`、`page`、`sectionId`、`sectionTitle`、`matchType`），并把 488 道讲义原题通过 `linkedQuestionId` 反向关联到对应随堂例题卡片。
- **PWA 离线讲义阅读器、数据校验与 AI 复盘增强**：
  - 新增 [LectureDrawer.tsx](../src/components/LectureDrawer.tsx) 与 [lecture.css](../src/styles/lecture.css)（温暖纸质感抽屉，支持焦点陷阱与 `Esc` 关闭、按需懒加载与 SHA-256 校验重试、自动定位高亮目标页码/小节/原题卡片、本讲关键词检索与高亮、Markdown 表格渲染、随堂例题折叠/一键全展、上下讲切换与「刷本讲真题」直达）。
  - 在 [ResultExplanationPanel.tsx](../src/components/practice/ResultExplanationPanel.tsx) / [PracticeView.tsx](../src/components/PracticeView.tsx) 解析区新增「翻看讲义 PXX」一键定位按钮及点击考点展开的章节/大纲/查看讲义入口（打开抽屉时自动屏蔽快捷键与手势滑动）；在 [KnowledgePointsTab.tsx](../src/components/home/KnowledgePointsTab.tsx) / [HomeView.tsx](../src/components/HomeView.tsx) 支持按篇/章与大纲检索、展示章节标签与大纲摘要，并在每讲旁新增「讲义」阅读按钮。
  - 更新 [types.ts](../src/types.ts)、[packLoader.ts](../src/lib/packLoader.ts)（`validateLecturePack` / `loadSubjectLecturePack`）、[vite.config.ts](../vite.config.ts)（SW `DATA_ASSETS` 动态纳入 `lectureFile` 离线预缓存）、[scripts/sync-manifest.mjs](../scripts/sync-manifest.mjs)（`lectureFile` / `lectureSha` / `lectureRef` 全量校验与同步）、[prompt.ts](../src/lib/prompt.ts)（AI 复盘附带精确讲义定位页码与小节）及 [README.md](../README.md)。
- **自动化回归与验证记录**：
  - 在 [data.test.ts](../src/__tests__/data.test.ts)、[packLoader.test.ts](../src/__tests__/packLoader.test.ts)、[prompt.test.ts](../src/__tests__/prompt.test.ts) 与 [sw.test.ts](../src/__tests__/sw.test.ts) 新增讲义包 SHA/LF/结构校验、关键修正题防回退锁定、`loadSubjectLecturePack` 重试恢复、`lectureRef` 提示词定位及 SW 讲义预缓存收集用例。
  - `npm test`：20 个测试文件 / 157 个用例全部通过。
  - `npm run build`：`data:check`（1,200 题 + 207 讲义包校验，实务 135 考点/5 孤立、综合 97 考点/4 孤立）、`tsc --noEmit`、`vite build`（77 modules，CSS `92.54 kB` / JS `342.06 kB`）全部通过。

### 2026-12-02 13:14（UTC+8） · 修复 CI `playwright install-deps` 镜像超时并加固工作流（[deploy.yml](../.github/workflows/deploy.yml)）

- **上轮 CI 失败根因定位（Run `46812085251`）**：
  - 上次提交 `aafa2a0` 的依赖审计、`typecheck`、`data:check`、`npm test`、`vite build` 与 Playwright 浏览器缓存命中均在 31 秒内全部通过，无任何代码或测试失败；但 `npx playwright install --with-deps chromium webkit` 阶段被 GitHub Runner 的 `http://us-west-2.ec2.archive.ubuntu.com/ubuntu` 镜像源卡死（139 MB 依赖包拉取耗时 14 分 41 秒未完成），触及 `timeout-minutes: 15` 强行取消。
- **工作流加固（[deploy.yml](../.github/workflows/deploy.yml)）**：
  - 将 `jobs.build.timeout-minutes` 从 `15` 放宽至 `25`。
  - 拆分为先执行 `npx playwright install chromium webkit`，再写入 `/etc/apt/apt.conf.d/99-ci-timeouts`（`Acquire::http::Timeout "30"` / `Acquire::https::Timeout "30"` / `Acquire::Retries "3"`），并以 `sudo env "PATH=$PATH" timeout --kill-after=15 240 npx playwright install-deps chromium webkit` 限时安装系统依赖（由 `sudo` 运行 `timeout` 以确保根权限安全终止卡死的 `apt-get`）。
  - 若首轮安装超时或失败，发出 `::warning::` 并执行 `sudo dpkg --configure -a || true`，将 `/etc/apt/apt-mirrors.txt`（若存在）及 `/etc/apt/sources.list*` 中的 `*.ec2.archive.ubuntu.com/ubuntu` 切换至 `http://archive.ubuntu.com/ubuntu/` 与 `http://azure.archive.ubuntu.com/ubuntu/` 备用镜像后限时 300 秒自动重试。
- **本地验证记录**：
  - `npm test`：20 个测试文件 / 154 个用例全部通过。
  - `npm run build`：`data:check`（1,200 题校验）、`tsc --noEmit`、`vite build`（76 modules，CSS `83.29 kB` / JS `327.72 kB`）全部通过。

### 2026-12-02 13:06（UTC+8） · 「纸上习卷」温暖纸质感 UI 视觉重设计

- **视觉体系与设计令牌重塑（[tokens.css](../src/styles/tokens.css)、[base.css](../src/styles/base.css)、[responsive.css](../src/styles/responsive.css)）**：
  - 建立「纸上习卷」温暖纸质感双主题：日间「暖纸日间」（宣纸底 `#f4efe4` + 暖白纸面 `#fffcf5` + 微量纸纹噪声与暖褐边框）与夜间「夜读暗色」（暖褐灯影 `#17140f` / `#211d17`），主强调色转为靛青（`#2c4f7c` / `#a9bfe0`）配合朱砂印章（`--seal` / `--seal-solid`：日间 `#b23f28`，暗色文本 `#e57a62` 与印章实底 `#b5452d`），同步收紧卡片圆角体系（`8/12/16px`）。
  - 引入衬线阅读字体栈 `--font-serif`（优先 `Noto Serif SC` / 思源宋体 / `Songti SC` / `STSong` / `STZhongsong` / `Georgia`）用于品牌标题、页面主标题、统计数字、历年真题标题、题干选项、成绩单与记录看板，保持高频按钮、筛选胶囊与元数据使用无衬线字体 `--font-sans`。
  - 顶栏 `.brandMark` 重塑为微倾朱砂印章，桌面主导航改为书脊底划线激活样式，`.subjectSegBtn` 顶部增加朱砂细条高亮。
- **首页、刷题页与设置页细节重做（[home.css](../src/styles/home.css)、[practice.css](../src/styles/practice.css)、[settings.css](../src/styles/settings.css)、[AppearancePreferencesCard.tsx](../src/components/settings/AppearancePreferencesCard.tsx)）**：
  - 首页总览卡片顶部装饰条改为书卷双细线，学习模块栏（`.scopeSegmentBar`）由胶囊容器升级为底划线页签，历年真题年份标牌改为线框方印样式；调整展开项左缩进（`66px`）对齐。
  - 刷题卡片增加考卷题元虚线分隔与朱砂大号题号，选项字母改为圆形填涂气泡（选中态加靛青左竖线强调），反选题高亮改为荧光笔下划线底色，答题卡已答格改为靛青实底（并保证桌面端悬停对比度），思考笔记输入区引入随内容滚动的横线笔记本格纹（`background-attachment: local`），抽屉与交卷摘要遮罩统一为暖褐半透明调。
  - 更新 [AppearancePreferencesCard.tsx](../src/components/settings/AppearancePreferencesCard.tsx) 与主题色板缩略图（`.themeSwatch`）为「暖纸日间 / 夜读暗色」描述与色卡预览，并保留已有按钮 `aria-label` 与移动端大字号断点契约，避免破坏既有无障碍与回归定位。
- **PWA 主题色与品牌图标刷新（[index.html](../index.html)、[manifest.webmanifest](../public/manifest.webmanifest)、[theme-init.js](../public/theme-init.js)、[App.tsx](../src/App.tsx)、[sw.test.ts](../src/__tests__/sw.test.ts)、[icon.svg](../public/icons/icon.svg)）**：
  - 同步 `theme-color`、`manifest.webmanifest` 与运行时状态栏主题色至 `#f4efe4` / `#17140f`，并更新 [sw.test.ts](../src/__tests__/sw.test.ts) 断言。
  - 将 [icon.svg](../public/icons/icon.svg) 及 `public/icons/icon-192.png`、`icon-512.png`、`apple-touch-icon.png` 更新为朱砂印章书卷图标（PNG 采用全出血方底适配 `maskable` 与 iOS 主屏裁切）。
- **验证记录**：
  - Playwright + axe-core WCAG 2.0/2.1/2.2 A/AA 定向巡检（桌面明/暗双主题 首页真题/考点、设置、记录、逐题核对解析页 + `390×844` 移动端首页，共 11 项检查）：全部通过，0 项 violation（`serious/critical = 0`）。
  - `npm test`：20 个测试文件 / 154 个用例全部通过。
  - `npm run build`：`data:check`（1,200 题校验）、`tsc --noEmit`、`vite build`（76 modules，CSS `83.29 kB` / JS `327.72 kB`）全部通过。

### 2026-12-02 12:40（UTC+8） · 题库深度审计修复：13 道内容损坏题、解析与图片质量

- **题干/选项来源同步修复**：
  - 修复 `902804`、`902867`、`902877`、`902893`、`902894`、`902899`、`902900`、`903170`、`903178`、`903179`、`903211`、`903212`、`903444` 共 13 道题的题干、选项跨题污染、单位缺失和断句错位；其中 `903178` 的 D 选项和 `903211` 的 D 选项已去除相邻题残留。
- **解析与提示收敛**：
  - 修正 `903516` 将 GFC 误写为 GFM 的错误，澄清 `903409` 的否定方向，补齐 `903614` 的缺失依据，并完善 `902773`、`902846`、`902862`、`902913`、`902938`、`902939`、`902969`、`903242`、`903502`、`903639` 等解析。
  - `verification_pending` 由 14 条降至 3 条（仅保留 3 条历史规范更新提示）；`source_pending` 保留 6 条有校订记录的题目，`substantive_issue` 仍为 0。
- **图片质量**：
  - 重新生成 `2024_q47_stem.jpg` 并提升 `2023_q16_exp1/2`、`2023_q32_exp1`、`2022_q95_exp1`、`2022_q40_exp1`、`2024_q58_exp1`、`2023_q57_exp1` 共 8 张图片的展示尺寸/锐度；68 张题图与解析图全部有引用，无未引用或重复哈希图片。
- **保留项**：8 个孤立考点（技术实务 6 个、综合能力 2 个）属于当前讲义-only 基线，本次未强行挂接不相关真题；`data:check` 继续以非阻断告警跟踪，避免用虚假映射换取零告警。
- **回归保护**：
  - 在 [data.test.ts](../src/__tests__/data.test.ts) 增加深度审计回归用例，锁定 13 道修复题的关键文本、禁止跨题污染/截断片段，并校验 `verification_pending` 只保留 `902731`、`902742`、`902845` 三条历史规范提示。
- **验证记录**：
  - `npm test`：20 个测试文件 / 154 个用例全部通过。
  - `npm run build`：1,200 题校验、`tsc --noEmit`、Vite 构建全部通过（76 modules）。
  - `manifest.json` 已同步：`fire_technical` SHA `2d93440ad9e5`，`fire_comprehensive` SHA `b8eeacf99bb6`。

### 2026-12-02 11:10（UTC+8） · 为 CI 工作流配置纯文档 `paths-ignore`

- **工作流优化**：
  - 在 [deploy.yml](../.github/workflows/deploy.yml) 的 `push` 与 `pull_request` 触发器下添加 `paths-ignore: ['docs/**', 'AGENTS.md', 'README.md']`，纯文档提交不再触发全量 Playwright CI 与 GitHub Pages 重部署；含源码/配置/题库改动或手动 `workflow_dispatch` 时仍正常执行全量门禁。
- **验证记录**：
  - 执行 `npm test; if ($LASTEXITCODE -eq 0) { npm run build }` 全部通过（20 文件 / 153 用例、`data:check` 1,200 题校验、`tsc --noEmit`、`vite build` 76 modules）。

### 2026-12-02 11:03（UTC+8） · 调整提交校验策略为仅 CI 运行 E2E（方案 A）

- **协作规则更新**：
  - 在 [AGENTS.md](../AGENTS.md)「题库与提交校验」中明确提交前本地仅运行 `npm test; if ($LASTEXITCODE -eq 0) { npm run build }`，默认不再在本地执行全量 E2E / WebKit 回归；全量 Chromium + WebKit + axe-core 门禁统一由 GitHub Actions CI 执行，仅在 CI 失败或显式要求时本地定向运行对应 Playwright 用例。
- **验证记录**：
  - 执行 `npm test; if ($LASTEXITCODE -eq 0) { npm run build }` 全部通过（20 文件 / 153 用例、`data:check` 1,200 题校验、`tsc --noEmit`、`vite build` 76 modules）。

### 2026-12-02 10:56（UTC+8） · 修复 Issue #12 审计发现（P1/P2/P3）与题库观察复核

- **P1：持久化绑定目标仓库的待执行云端清除意图（防离线/失败后复活）**：
  - [types.ts](../src/types.ts) 新增 `SyncTargetBinding` 与 `PendingCloudClear`；[storage.ts](../src/lib/storage.ts) 新增 `buildSyncTargetBinding`、`isSameSyncTarget`、`mergePendingCloudClear`、`sanitizePendingCloudClear` 及 `pending-cloud-clear-v1`（IndexedDB + `localStorage` 双端持久化/清除）；[merge.ts](../src/lib/merge.ts) 新增 `clearProgressRecordsUpTo` 保留清除之后离线新建的本地记录。
  - [githubSync.ts](../src/lib/githubSync.ts) 支持 `clearRequestedAt` 无视远端时钟偏差清除远端旧记录；[autoSync.ts](../src/lib/autoSync.ts) 新增 `markDirty()`；[useCloudSync.ts](../src/hooks/useCloudSync.ts) 在启动、联网恢复、配置变更与普通同步时自动延续并重试待清除意图，仅在远端加密写入与本地落盘均成功后移除（即使用户关闭自动同步，存在待清除意图时联网仍自动补删）；[App.tsx](../src/App.tsx)、[useProgressActions.ts](../src/hooks/useProgressActions.ts)、[SettingsView.tsx](../src/components/SettingsView.tsx) 与 [LocalBackupCacheCard.tsx](../src/components/settings/LocalBackupCacheCard.tsx) 接入状态提示与全流程编排。
- **P2：焦点环无障碍、样式兼容回退、README 基线同步与 WebKit E2E 稳态**：
  - [home.css](../src/styles/home.css) 移除 `.kpSortSelect:focus { outline: none; }`，改为 `.kpSortSelectWrap:focus-within` 与 `.kpSortSelect:focus-visible` 可见焦点环（WCAG 2.4.7）。
  - [tokens.css](../src/styles/tokens.css)、[base.css](../src/styles/base.css)、[home.css](../src/styles/home.css)、[practice.css](../src/styles/practice.css)、[responsive.css](../src/styles/responsive.css) 与 [settings.css](../src/styles/settings.css) 彻底移除未受保护的 `color-mix()`（替换为明暗语义令牌），并为全部 `dvh` 声明补齐 `vh` 回退及 `@supports (height: 100dvh)` 保护，与 `Chrome/Edge 94+`、`Safari/iOS 15.4+` 基线严格一致。
  - [README.md](../README.md) 同步修正两科可出题/隔离基线为 `600 可出题 / 0 题隔离` 与样式兼容说明，并在 [data.test.ts](../src/__tests__/data.test.ts) 增加 README 与 `manifest.json` 自动化一致性校验。
  - [playwright.config.ts](../playwright.config.ts) 增设 `expect.timeout = 10_000`，[app.spec.ts](../e2e/app.spec.ts) 用例 1 引入 `technicalRequested` 请求握手、`15s` 断言超时与 `unrouteAll` 清理，消除 WebKit 全量回归偶发抖动。
- **P3：同步载荷安全阈值、历史轮次归档/保留策略与锁文件元信息同步**：
  - [crypto.ts](../src/lib/crypto.ts) 与 [githubSync.ts](../src/lib/githubSync.ts) 增加 `24 MB` 加密前明文上限、`16 MB` 上传前密文信封上限与 `8 MB / 200 轮` 软告警；新增 [historyArchive.ts](../src/lib/historyArchive.ts) 提供 5 档保留策略（保留最近 100/50/200 轮、归档 180/90 天前）、导出优先的归档精简与墓碑同步防复活，[backupSnapshot.ts](../src/lib/backupSnapshot.ts) 支持重新导入 `learnloop-history-archive` 归档文件；[LocalBackupCacheCard.tsx](../src/components/settings/LocalBackupCacheCard.tsx) 与 [settings.css](../src/styles/settings.css) 新增「同步载荷与历史轮次归档」交互区。
  - 运行 `npm install --package-lock-only` 同步 [package-lock.json](../package-lock.json) 根包版本（`1.4.0`）与 `engines`（`>=22.12.0 <23`），未改动任何第三方依赖版本。
- **题库内容观察项人工复核（保持 `public/data/*.json` 与 `manifest.json` 零改动）**：
  - 核查 3 组同题干题：技术实务 `902984`（2024#23）与 `903077`（2025#16）选项与考查点完全不同；`903089`（2025#28）与 `903689`（2026#28）年份与选项均不同；综合能力 `903833`（2026#72）与 `903834`（2026#73）为原卷相邻两题考查 GB/T 38315 不同子条目；18 条 `notice` 与 8 个暂无真题关联考点均为已知基线，无需改动题库。
- **测试与验证记录**：
  - 新增 [historyArchive.test.ts](../src/__tests__/historyArchive.test.ts)（3 例）并在 [storage.test.ts](../src/__tests__/storage.test.ts)、[autoSync.test.ts](../src/__tests__/autoSync.test.ts)、[githubSync.test.ts](../src/__tests__/githubSync.test.ts)、[crypto.test.ts](../src/__tests__/crypto.test.ts)、[auditFixes.test.ts](../src/__tests__/auditFixes.test.ts)、[data.test.ts](../src/__tests__/data.test.ts) 补齐回归用例，E2E 新增排序框键盘焦点环与归档面板无障碍断言。
  - 全量验证全部通过：`npm run typecheck` 通过、`npm test`（20 文件 / 153 用例）全过、`npm run build`（1,200 题校验、`tsc --noEmit`、`vite build` 76 modules）全过、`npm audit --audit-level=high` 与 `npm audit --omit=dev --audit-level=moderate` 均为 `0 vulnerabilities`、`npm run test:e2e`（Chromium + WebKit 共 30/30）及 WebKit `home loading` `--repeat-each=3`（3/3）全过。

### 2026-12-02 09:15（UTC+8） · 精简 E2E 矩阵（移除 `chromium-mobile-360`）

- **移除冗余 360px 超小屏测试项目**：
  - [playwright.config.ts](../playwright.config.ts) 删除 `chromium-mobile-360` 项目，仅保留桌面 `chromium` 与 `webkit` 两个项目，缩短本地与 CI 回归耗时（`45 → 30` 项）。
  - [app.spec.ts](../e2e/app.spec.ts) 将第 10 条用例的移动端大字号验证视口调整为现代手机 `390×844`（原 `412×915` 移动端交互、抽屉焦点与滑动用例保留）。
- **验证记录**：`npm test`（19 文件 / 141 用例）、`npm run build`（1,200 题校验、`tsc --noEmit`、`vite build`）与 `npm run test:e2e`（`chromium` + `webkit` 共 30/30）全部通过。

### 2026-12-02 09:12（UTC+8） · 首页入口收敛（方案 A + 方式 1：单一主 CTA、折叠低频项、真题合卡）

- **Hero 卡片瘦身与多余草稿折叠**：
  - [LearningHeroCard.tsx](../src/components/home/LearningHeroCard.tsx) 移除重复科目全称大标题、缩窄进度环至 `84×84`、精简自适应摘要文案，并将 `模考/逐题看`、`乱序出题`、`选项洗牌` 收纳入顶部「出题设置：…」可折叠胶囊（`#hero-practice-prefs`），保留卡片底部作为首页唯一蓝紫渐变主 CTA。
  - [HomeView.tsx](../src/components/HomeView.tsx) 将除主草稿外的其余未完成练习收进默认折叠条「另有 N 份未完成练习草稿」，切换科目时自动复位收起。
- **6 张历年真题卡合为 1 张紧凑清单卡 + 紧凑仿真模考条**：
  - [AnnualPapersTab.tsx](../src/components/home/AnnualPapersTab.tsx) 将 2026–2021 年真题合并进同一张 `.paperListCard` 清单卡：每行保留 1 个降级后的柔底「刷整卷」按钮与「专项 ▾」展开按钮（展开后按需显示 `仅多选` / `重练错题` / `只刷未做`）；将「120 分跨年仿真模考」压成紧凑单行横条并移至真题清单下方。
- **讲义工具栏压缩与错题 7 胶囊分层**：
  - [KnowledgePointsTab.tsx](../src/components/home/KnowledgePointsTab.tsx) 将 5 项排序按钮收敛为紧凑下拉选择框（`排序：智能优先` 等 5 项），与「全部 / 仅未做 / 仅错题」并排呈现在同一行（`.kpControlRow`）。
  - [WrongBankTab.tsx](../src/components/home/WrongBankTab.tsx) 将 7 个平铺胶囊收敛为「错题本 / 收藏夹 / 笔记题」3 个一级入口；选中「错题本」时下方展示 5 项次级细分胶囊（`待修错题 / 到期二刷 / 历史曾错 / 仅错选 / 仅少选`）并记忆上次子筛选。
- **样式与验证记录**：
  - 同步更新 [home.css](../src/styles/home.css)、[responsive.css](../src/styles/responsive.css) 与 [app.spec.ts](../e2e/app.spec.ts)（新增 `openHeroPracticePrefs` 适配及讲义排序/真题专项/错题二级筛选回归断言）。
  - 全量验证通过：`npm test`（19 文件 / 141 用例全部通过）、`npm run build`（1,200 题校验、`tsc --noEmit` 与 `vite build` 零错误）、`npm run test:e2e`（桌面 Chromium + 360px 移动 Chromium + WebKit HTTPS 共 45/45 全过，0 serious/critical axe 违例）。未改动 `public/data/*.json` 与 `manifest.json`。

### 2026-12-01 18:35（UTC+8） · 设置页新增「高危操作：清除学习记录（同步云端）」

- **防复活纯领域清除与原子云端覆盖**：
  - [merge.ts](../src/lib/merge.ts) 新增 `clearProgressRecords`（配合 `ClearProgressOptions` / `ClearProgressResult`）：清空 `settledRuns` 与 `activeRuns` 并为全部已清轮次写入 `Math.max(effectiveNow, run.updatedAt + 1)` 墓碑至 `deletedRunIds`；可选 `includeNotes` / `includeStarred` 将笔记置空或收藏置 `false` 并推进至 `Math.max(effectiveNow, existing.updatedAt + 1)`，避免多端/时钟偏差合并复活；保留 `promptTemplate`。
  - [githubSync.ts](../src/lib/githubSync.ts) 在 `SyncOptions` 新增 `clearOptions`：开启清除同步时绕过本地 ETag/SHA 缓存，先拉取远端最新加密进度与本地合并后再执行 `clearProgressRecords` 并一次性加密 `PUT` 上传，确保远端尚未拉取过的历史轮次、笔记或收藏同步清除。
  - [useCloudSync.ts](../src/hooks/useCloudSync.ts) 扩展 `CloudSyncController.runSync` 与 `pendingResync` 透传并合并 `clearOptions`（且允许排队中的清除请求穿透后台链深限制），[useProgressActions.ts](../src/hooks/useProgressActions.ts) 新增 `handleClearLearningRecords`，[App.tsx](../src/App.tsx) 新增 `handleClearProgress` 统一编排本地持久化与在线/离线云端同步清除反馈。
- **设置页高危警示与二次确认 UI**：
  - [SettingsView.tsx](../src/components/SettingsView.tsx)、[LocalBackupCacheCard.tsx](../src/components/settings/LocalBackupCacheCard.tsx) 与 [settings.css](../src/styles/settings.css) 在「本地数据备份与离线缓存」卡片下方新增高危操作专区：醒目标注「高危 · 不可撤销」徽标与警示文案（结合云同步开关/在线状态明示是否会直接同步清除 GitHub 云端记录）、提供默认不勾选的「同时清除全部题目笔记」「同时清空全部收藏题目」可选项，并在点击「清除学习记录…」后展开含受影响条目统计、快捷「先导出备份」入口与必选知情确认勾选框的二次确认区，亮/暗双主题均满足 WCAG AA 对比度。
- **测试与验证记录**：
  - 在 [merge.test.ts](../src/__tests__/merge.test.ts)（2 例）、[githubSync.test.ts](../src/__tests__/githubSync.test.ts)（1 例）、[autoSync.test.ts](../src/__tests__/autoSync.test.ts)（1 例）新增 4 条单元测试，并在 [app.spec.ts](../e2e/app.spec.ts) 新增第 15 条 E2E 与 axe 无障碍回归用例。
  - 验证全部通过：`npm test`（19 文件 / 141 用例全部通过）、`npm run build`（`data:check` 1,200 题校验、`tsc --noEmit` 与 `vite build` 零错误）与 `npm run test:e2e`（桌面 Chromium + 360px 移动 Chromium + WebKit HTTPS 共 45/45 全过，0 serious/critical axe 违例）。未改动 `public/data/*.json` 与 `manifest.json`。

### 2026-12-01 18:05（UTC+8） · 订正剩余 5 道隔离题解析与错字并全量解除隔离（1,200 题全池可出题）

- **解除全部 5 道剩余隔离题（两科实现 600/600 可出题、0 隔离）**：
  - [fire_technical.json](../public/data/fire_technical.json)（2 道）：
    - `2022#4`（`902765`）：保留答案 `D`，将解析改为贴合「可不设置消防电梯」题干方向的表述，清除 `isolated` 与 `notice`。
    - `2025#1`（`903062`）：保留答案 `C`（煤油），补充澄清汽油「密闭容器饱和蒸气」与题干「蒸气与空气混合」的差异，消除解析与单选答案冲突，清除 `isolated` 与 `notice`。
  - [fire_comprehensive.json](../public/data/fire_comprehensive.json)（3 道）：
    - `2021#61`（`903222`）：保留答案 `B`，订正解析中笔误「C选项错误」为「C选项正确」（与 GB 50974 5.3.5 一致），清除 `isolated` 与 `notice`。
    - `2025#29`（`903590`）：保留答案 `C`，修复 D 选项 OCR 错字「紫储存仓库→萘储存仓库」并订正解析笔误「D选项正确→D选项错误（地面应采用A级装修材料）」，解除 `isolated` 并保留轻量 `原卷校订` `notice`。
    - `2025#96`（`903657`，按方案一校订）：保留原卷答案 `ABD` 与规范一致，将题干误印的「不符合」校订为「符合」，修复 A/B/C 选项「电梯并」「闭楼梯间」等 OCR 缺字并补全 A–E 逐项解析，解除 `isolated` 并保留轻量 `原卷校订` `notice`。
- **索引同步与验证**：
  - 执行 `npm run data:sync` 更新 [manifest.json](../public/data/manifest.json)（`fire_technical` `可出题=600`、`sha: 2d93440ad9e5`；`fire_comprehensive` `可出题=600`、`sha: b8eeacf99bb6`）。
  - 运行 `npm test && npm run build` 验证全套单元测试、题库校验、`tsc --noEmit` 与 `vite build` 全部通过。

### 2026-12-01 17:42（UTC+8） · 补全 2021–2025 原卷 68 张题图与解析配图、新增 `explanationImagePaths` 渲染与校验

- **原卷题图与解析配图全量提取入库（共 68 张 JPEG）**：
  - 从 `D:\Files\一消\2021-2025年技术实务真题.pdf` 与 `2021-2025年综合能力真题.pdf` 提取并核验全部 68 张有效原卷图表（已排除封面、页眉、二维码、广告页，确认 2026 两科 PDF 均无题干图且 3 张解析表已在 JSON 中文本化）。
  - `public/data/images/fire_technical/`（30 张）：补齐 3 道题干图/表（`2024#47` `903008`、`2021#10` `902665`、`2021#47` `902702`）与 27 道解析配图/表，解除 `903008`（七氟丙烷非均衡管网示意图）与 `902665`（排烟系统设置表）的 `isolated` 隔离状态，清理已解决的缺图/缺表 `notice`、修复 `2021#29`/`2022#10` 末尾逗号截断，并将纯依赖图片的占位解析替换为「详见下方原卷解析图示/对照表。」；`fire_technical` 可出题数量由 `596` 升至 `598`。
  - `public/data/images/fire_comprehensive/`（38 张）：补齐 35 道题的解析配图/表（含 `2023#16`、`2022#60`、`2022#80` 各 2 张），同步清理 `2022#38`/`2023#57` 缺表 `notice` 并更新占位解析文案。
- **新增 `explanationImagePaths` 端到端支持与防剧透隔离**：
  - [types.ts](../src/types.ts) 在 `Question` 新增 `explanationImagePaths?: string[]`；[packLoader.ts](../src/lib/packLoader.ts) 与 [sync-manifest.mjs](../scripts/sync-manifest.mjs) 补齐相对路径安全校验、磁盘文件存在性校验及缺表兜底核验。
  - [ExplanationText.tsx](../src/components/ExplanationText.tsx)、[ResultExplanationPanel.tsx](../src/components/practice/ResultExplanationPanel.tsx)、[FullTextSearchTab.tsx](../src/components/home/FullTextSearchTab.tsx)、[practice.css](../src/styles/practice.css) 与 [settings.css](../src/styles/settings.css) 接入解析配图渲染与 [ImageLightbox.tsx](../src/components/ImageLightbox.tsx) 放大灯箱，确保解析配图仅在交卷/查看解析后呈现，不在题干阶段剧透答案。
- **校验、单测与构建验证**：
  - 扩展 [data.test.ts](../src/__tests__/data.test.ts)（遍历核验全部 `imagePaths`/`explanationImagePaths`/`opt.imagePath` 磁盘文件存在）、[packLoader.test.ts](../src/__tests__/packLoader.test.ts) 与 [syncManifest.test.ts](../src/__tests__/syncManifest.test.ts)。
  - 执行 `npm run data:sync` 同步 [manifest.json](../public/data/manifest.json)（`fire_technical` `sha: d5e6137bacad`，`fire_comprehensive` `sha: 67d580cd5ab5`）；运行 `npm test && npm run build` 全部通过（19 个测试文件 / 137 条用例全部通过，`data:check`、`tsc --noEmit` 与 `vite build` 零错误）。

### 2026-12-01 17:12（UTC+8） · 核心大文件模块化拆分减负（PracticeView / SettingsView / storage / merge / App）

- **核心大型视图与状态模块拆分（严格等价重构，零外部行为与 CSS/ARIA 变更）**：
  - [PracticeView.tsx](../src/components/PracticeView.tsx)（1,606 → 729 行）：抽离 [usePracticeDerivedState.ts](../src/components/practice/usePracticeDerivedState.ts)（245 行）、[QuestionReadingCard.tsx](../src/components/practice/QuestionReadingCard.tsx)（276 行）、[QuestionOptionList.tsx](../src/components/practice/QuestionOptionList.tsx)（243 行，含 300ms 双击排除与选项图灯箱）、[PracticeHeaderBar.tsx](../src/components/practice/PracticeHeaderBar.tsx)（188 行）、[PracticeNoteEditor.tsx](../src/components/practice/PracticeNoteEditor.tsx)（116 行）、[PracticeSidePane.tsx](../src/components/practice/PracticeSidePane.tsx)（172 行）、[PracticeMobileDockAndDrawer.tsx](../src/components/practice/PracticeMobileDockAndDrawer.tsx)（200 行，内聚抽屉 `useFocusTrap` 与触发焦点恢复）、[practiceReviewHelper.ts](../src/components/practice/practiceReviewHelper.ts)（119 行）与 [usePracticeShortcuts.ts](../src/hooks/usePracticeShortcuts.ts)（104 行）。
  - [SettingsView.tsx](../src/components/SettingsView.tsx)（879 → 98 行）：按 4 组独立卡片拆出 [AppearancePreferencesCard.tsx](../src/components/settings/AppearancePreferencesCard.tsx)（183 行）、[CloudSyncSettingsCard.tsx](../src/components/settings/CloudSyncSettingsCard.tsx)（408 行，保留同步 `dirtyRef` 防 WebKit 首帧挂载回写修复）、[PromptTemplateCard.tsx](../src/components/settings/PromptTemplateCard.tsx)（100 行）与 [LocalBackupCacheCard.tsx](../src/components/settings/LocalBackupCacheCard.tsx)（202 行）。
  - [storage.ts](../src/lib/storage.ts)（1,150 → 867 行）：拆出 [idbClient.ts](../src/lib/idbClient.ts)（196 行，底层 IndexedDB 连接与信封读写原语）及 [backupSnapshot.ts](../src/lib/backupSnapshot.ts)（127 行，崩溃恢复快照格式化与直接导入解析），原文件通过无环导入与 re-export 保持全部公开 API 兼容。
  - [merge.ts](../src/lib/merge.ts)（1,006 → 506 行）：将深层 schema 校验、原型污染防护与畸形条目隔离逻辑抽入 [progressSanitize.ts](../src/lib/progressSanitize.ts)（534 行），并保留完整 re-export。
  - [useProgressActions.ts](../src/hooks/useProgressActions.ts)（868 → 720 行）：将纯运行构造与隔离/缺失题过滤结算 helper 抽入 [runBuilder.ts](../src/lib/runBuilder.ts)（168 行）并保留 re-export。
  - [App.tsx](../src/App.tsx)（952 → 746 行）：抽离纯 Hash 路由 Hook [useHashRoute.ts](../src/hooks/useHashRoute.ts)（89 行）与外壳导航组件 [AppShellChrome.tsx](../src/components/AppShellChrome.tsx)（203 行）。
- **保持内聚未拆分模块审视**：`githubSync.ts`（737 行）、`HomeView.tsx`（686 行）、`FullTextSearchTab.tsx`（691 行）、`stats.ts`（665 行）、`useCloudSync.ts`（581 行）与领域 CSS 文件均职责单一内聚，保留整体性避免过度碎片化。
- **验证与单测补充**：
  - 在 [prompt.test.ts](../src/__tests__/prompt.test.ts) 与 [auditFixes.test.ts](../src/__tests__/auditFixes.test.ts) 增补 `collectPracticeReviewEntries` 与 `routeToHash`/`parseHashToRoute` 单元测试。
  - 全量验证通过：`npm run typecheck`（0 错误）、`npm test`（19 文件 / 137 用例全部通过）、`npm run build`（1,200 题校验通过，Vite 75 modules 构建成功）、`npm run test:e2e`（Chromium 桌面 + Chromium 360px 移动 + WebKit HTTPS 共 42/42 全过，0 serious/critical axe 违例）。未改动 `public/data/*.json` 与 `manifest.json`。

### 2026-12-01 14:10（UTC+8） · Issue #11 审计发现全量闭环（P1×4 + P2×5）

- **P1-1 多标签页并发写入不丢笔记/作答**：[storage.ts](../src/lib/storage.ts) 分离 `revisionsByKey` 与 `appliedProgressRevision`/`acknowledgeProgressRevision()`，将 `idbPutProgressMerged` 与 `localStorage` 回退路径统一基于「已采纳修订号」在写入前做外部并发合并并返回 `mergedExternal` + `data`；[App.tsx](../src/App.tsx) 采纳外合并结果后再确认修订号，若期间有新本地改动则继续重存。
- **P1-2 ErrorBoundary 崩溃恢复备份支持设置页直接导入**：[storage.ts](../src/lib/storage.ts) 为 `exportRawStorageSnapshot` 标记 `format: 'learnloop-recovery-snapshot'` 并导出 `parseImportedBackupWithReport`（兼容标准备份、信封对象及 `idbProgress`/`localProgress` 恢复容器并保留异常计数报告），接入 [SettingsView.tsx](../src/components/SettingsView.tsx)。
- **P1-3 云同步保存竞态与配置/重置 epoch 防丢失**：[autoSync.ts](../src/lib/autoSync.ts) 扩展 `onSyncCancelled({ keepDirty, reschedule })`；[useCloudSync.ts](../src/hooks/useCloudSync.ts) 抽离可单测的 `CloudSyncController`，在 `await saveProgress` 返回后复核 `progressResetEpoch` 与 `syncConfigEpoch`、采纳 `mergedExternal` 变更并基于实时 `getProgress()` 指纹差决定是否保留脏标记继续补传。
- **P1-4 Safari/iOS 15.4–16.3 Gzip `v2` 云同步兼容**：新增零依赖纯 JS RFC 1952/1951 解压模块 [gunzip.ts](../src/lib/gunzip.ts)（含 `FEXTRA`/`FNAME`/`FCOMMENT`/`FHCRC`、多成员、CRC-32/ISIZE 与 `32MB` 解压上限保护），接入 [crypto.ts](../src/lib/crypto.ts) 在缺少 `DecompressionStream` 时自动回退；同步更新 [README.md](../README.md) 兼容基线说明。
- **P2-5 重练/开练隔离校验与交卷前缺失题提示**：[useProgressActions.ts](../src/hooks/useProgressActions.ts) 统一在 `handleStartRun`、`handleRetestWrongFromRun` 与 `handleSubmitRun` 中过滤已隔离/缺失题目并基于实际有效题重新计算计数、分值与副标题；[PracticeView.tsx](../src/components/PracticeView.tsx)、[SubmitSummaryModal.tsx](../src/components/practice/SubmitSummaryModal.tsx) 与 [practice.css](../src/styles/practice.css) 在交卷确认框醒目提示缺失题数量并在无有效题时禁用提交。
- **P2-6 历史 AI 复盘答案快照与即时草稿一致性**：[prompt.ts](../src/lib/prompt.ts) 导出 `buildSettledReviewEntry`（优先采用已结算时的 `correctOptionIds`/`acceptedAnswerSets` 快照并在现行题库答案变更时附注提示），[HistoryView.tsx](../src/components/HistoryView.tsx) 与 [PracticeView.tsx](../src/components/PracticeView.tsx) 统一切换接入并在 `flushNote()` 后注入实时 `noteDraft`。
- **P2-7 WebKit HTTPS E2E 门禁、抽屉焦点恢复、对比度与 Preact 表单/Toast 加固**：
  - 新增零依赖自签名 HTTPS 服务 [e2e-https-server.mjs](../scripts/e2e-https-server.mjs)，完善 [playwright.config.ts](../playwright.config.ts)、[package.json](../package.json)（`test:e2e:webkit`）与 [deploy.yml](../.github/workflows/deploy.yml) 将 WebKit HTTPS 纳入默认门禁。
  - [useFocusTrap.ts](../src/hooks/useFocusTrap.ts) 过滤 `body`/`html`/禁用节点解决 WebKit 按钮点击聚焦回落；[App.tsx](../src/App.tsx) 按 `document.documentElement.dataset.theme` 惰性初始化主题消除水合闪白；[tokens.css](../src/styles/tokens.css) 与 [home.css](../src/styles/home.css) 修复暗夜 `--brand` 与 `.scopeSegBtn.active` 对比度；[tokens.css](../src/styles/tokens.css) 与 [settings.css](../src/styles/settings.css) 新增 `--toast-success-ink` 并移除 `.toast` 首帧 `opacity: 0` 动画消除 WebKit axe `4.29:1` 违例；[SettingsView.tsx](../src/components/SettingsView.tsx) 用同步 `dirtyRef` 与函数式状态更新防止 WebKit Preact 首帧挂载 `useEffect` 冲掉 `#gh-token` 输入。
- **P2-8 连续发版 SW 壳与题库版本原子一致性**：[sw.js](../public/sw.js) 将 `CACHE_NAME` 绑定为 `learnloop-pwa-__BUILD_STAMP__-__DATA_STAMP__` 并对导航请求改为同桶版本化原子 Cache-First；[swRegister.ts](../src/lib/swRegister.ts) 使用 `{ updateViaCache: 'none' }` 注册。
- **P2-9 长驻页面跨时间边界自动刷新待复习状态**：[adaptive.ts](../src/lib/adaptive.ts) 与 [stats.ts](../src/lib/stats.ts) 导出最近到期边界计算；新增 [useReviewRefreshClock.ts](../src/hooks/useReviewRefreshClock.ts)（有界 1 小时定时 + `visibilitychange`/`pageshow`）并接入 [HomeView.tsx](../src/components/HomeView.tsx) 与 [App.tsx](../src/App.tsx)。
- **回归测试与验证记录**：
  - 扩充 [storage.test.ts](../src/__tests__/storage.test.ts)、[autoSync.test.ts](../src/__tests__/autoSync.test.ts)、[crypto.test.ts](../src/__tests__/crypto.test.ts)、[auditFixes.test.ts](../src/__tests__/auditFixes.test.ts)、[prompt.test.ts](../src/__tests__/prompt.test.ts)、[sw.test.ts](../src/__tests__/sw.test.ts)、[adaptive.test.ts](../src/__tests__/adaptive.test.ts)、[stats.test.ts](../src/__tests__/stats.test.ts)，并在 [app.spec.ts](../e2e/app.spec.ts) 新增第 12（双标签并发笔记）、第 13（ErrorBoundary 恢复备份导入）、第 14（双版本 SW 升级与离线一致）端到端测试。
  - 验证全部通过：`npm run typecheck`（0 错误）、`npm test`（19 文件 / 135 用例）、`npm run build`（1,200 题校验通过，Vite 56 modules 构建成功）、`npm run test:e2e`（Chromium 桌面 + Chromium 360px 移动 + WebKit HTTPS 共 42/42 全过且 0 critical/serious axe 违例）、`npm audit --omit=dev` 与 `npm audit --audit-level=high`（均 0 vulnerabilities）。未改动 `public/data/*.json` 与 `manifest.json`。

### 2026-12-01 10:00（UTC+8） · 全量深度审计缺陷修复（P0/P1/P2/P3 全面加固）

- **多标签页存储安全与云同步加固（P0-1/P0-2/P1-01~05/P2-1~6）**：
  - [storage.ts](../src/lib/storage.ts) 将 `PROGRESS_KEY` 写入升级为单事务 `readwrite` 内 read-merge-write（`idbPutProgressMerged`），修正 `resetProgressStorage()` 为先删 IDB 再写重置信号与删 `localStorage`（不再吞掉非不可用类 IDB 删除错误），修正 `loadSettings()` 先比较双端版本再执行旧密钥迁移，并为 `exportRawStorageSnapshot` 增加安全序列化 replacer；[App.tsx](../src/App.tsx) 引入 `externalSyncSeqRef` 防重置后异步读回复活并在合并有本地新增改动时回写落盘。
  - [useCloudSync.ts](../src/hooks/useCloudSync.ts)、[autoSync.ts](../src/lib/autoSync.ts) 与 [githubSync.ts](../src/lib/githubSync.ts) 引入 `progressResetEpochRef` 拦截在途过期同步结果、隔离本地写盘异常与云端永久错误、免除切后台刷盘中断的指数退避惩罚、允许手动同步穿透自动链深截断；[crypto.ts](../src/lib/crypto.ts) 收紧 `MAX_ITERATIONS` 至 `2_000_000` 并为未压缩密文补齐 `32MB` 体积上限；[merge.ts](../src/lib/merge.ts) 补齐 `cloneSettledRun` 深拷贝、时间戳非负校验、选项去重与跨集合冲突规范化；[useProgressActions.ts](../src/hooks/useProgressActions.ts) 修复 `timerLimitSec: 0` 清零与 `hasOwnProperty` 自有属性读取；[ErrorBoundary.tsx](../src/components/ErrorBoundary.tsx) 补充备份导出失败后的强制重置兜底通道。
- **核心学习引擎与算法修正（P1-06~12/P2-1~11）**：
  - [adaptive.ts](../src/lib/adaptive.ts) 修复 `resetValidation` 防当天/同题击穿跨天验证、修复小知识点全题验证后永久卡死 `due` 死锁、将 7 天冷却移至跳过题判断之后并统一按 `canonicalId` 索引与回退查找、预构建 `kpById` Map 消除 $O((Q+H)\cdot K)$ 重复构建并修正 `splitQuota(1)`；[stats.ts](../src/lib/stats.ts) 增加单题二次巩固最小间隔、模考 `canonicalId` 去重与 `weak_first` 二次洗牌、修正 `avgSecPerQuestion` 仅计已答题并优化全科诊断分组。
  - [exportNotes.ts](../src/lib/exportNotes.ts) 补齐首次只读笔记 + 复盘补记 + 错因标注三段输出与 `canonicalId` 去重；[usePracticeTimer.ts](../src/hooks/usePracticeTimer.ts) 将 `runId` 纳入 effect 依赖捕获 `effectRunId` 并防休眠时钟跳变；[useDebouncedNote.ts](../src/hooks/useDebouncedNote.ts) 防切题首帧残留与 flush 回弹；[scoring.ts](../src/lib/scoring.ts)、[search.ts](../src/lib/search.ts)、[prompt.ts](../src/lib/prompt.ts)、[shuffle.ts](../src/lib/shuffle.ts) 与 [mistakeAnnotations.ts](../src/lib/mistakeAnnotations.ts) 补齐多项边界防御。
- **PWA 离线缓存、构建与 CI 强化（P1-13~16/P2-1~7）**：
  - [sw.js](../public/sw.js) 预缓存启用 `cache: 'reload'` 防 HTTP 缓存投毒、导航请求增设 3.5s 超时与 5xx 离线回退、收紧 `200 + basic` 写回条件、为 `trimMediaCache` 加互斥锁并支持 `EVICT_DATA_CACHE`；[swRegister.ts](../src/lib/swRegister.ts) 与 [App.tsx](../src/App.tsx) 增设全局 `controllerchange` 刷新、2.5s 升级超时兜底与回前台 `checkForServiceWorkerUpdate()` 探活；[packLoader.ts](../src/lib/packLoader.ts) 在 SHA 失败时强制驱逐缓存并补齐选项/答案校验；[useSubjectPacks.ts](../src/hooks/useSubjectPacks.ts) 规避 SW 安装期重复拉取；[vite.config.ts](../vite.config.ts)、[scripts/sync-manifest.mjs](../scripts/sync-manifest.mjs)、[package.json](../package.json) 与 [deploy.yml](../.github/workflows/deploy.yml) 完成 `outDir` 动态读取、答案去重与质量告警、CI 审计分层与 Playwright 缓存优化。
- **前端性能、样式与无障碍修复（P1-17~21/P2-2~7）**：
  - 抽离 [PracticeTimerButton.tsx](../src/components/practice/PracticeTimerButton.tsx) 隔离每秒 tick 重渲染，为 `QuestionStem`/`ExplanationText`/`QuestionGridPanel` 加 `memo`/`useMemo`，为 `MistakeAnnotationPanel` 绑 `key` 并按视口单挂载，修复 [App.tsx](../src/App.tsx) Hash 路由双触发与退出同步竞态及 `statsBySubject` 依赖粒度。
  - 修复移动端 `≤600px` 题干字号缩放失效、暗夜模式 2 处 WCAG AA 对比度违例、设置页 4 卡片网格与字号文案对齐、统一 `--z-*` 层级 Token、补齐粗指针 44px 触控热区与 ARIA role，并在 [app.spec.ts](../e2e/app.spec.ts) 增补暗夜全视图 axe 扫描与 360px 大字号断言。
  - **移动端无障碍回归补充修复**：针对 `chromium-mobile-360` 复测发现的 2 项 axe 违规，在 [base.css](../src/styles/base.css) 将 `.topbar` 吸顶限制在 `>= 768px`（`< 768px` 采用 `position: relative`）并设置 `html` `scroll-padding-top`/`scroll-padding-bottom` 消除粗指针模式 `.modeSegment` 被顶栏 `.brandBtn` 遮挡引发的 `target-size` 违规；在 [ExplanationText.tsx](../src/components/ExplanationText.tsx)（`.explanationTableWrap`）与 [HistoryDiagnosticsPanel.tsx](../src/components/history/HistoryDiagnosticsPanel.tsx)（`.trendChartWrap`）为横向可滚动区域补齐 `tabIndex={0}` 与语义角色/标签，消除窄屏 `scrollable-region-focusable` 违规。
- **验证记录**：`npm test` 通过（19 个测试文件 / 124 项用例）；`npm run build`（串联 `npm run data:check` + `tsc --noEmit` + `vite build`）通过（1,200 题校验通过并提示既有的 `fire_technical` 孤立考点=6、`fire_comprehensive` 孤立考点=2 告警，Vite 54 modules 构建正常）；`npm run test:e2e` 通过（Playwright `chromium` 桌面与 `chromium-mobile-360` 共 22 项及 axe-core WCAG 2.0/2.1/2.2 A/AA 全过）。未修改题库 JSON 或 `manifest.json`。

### 2026-12-01 09:05（UTC+8） · 知识点级自适应与复盘证据链

- **知识点级自适应复习**：新增 [adaptive.ts](../src/lib/adaptive.ts)，按主调度知识点聚合历史作答，采用跨天不同题验证、7 天同题冷却、1/3/7/14/30 天节奏与「薄弱 / 到期 / 未覆盖 / 维护」配额生成自适应题集；首页主卡与讲义章节页改为优先展示知识点状态，scopeKind 新增 adaptive。合成测试覆盖同题不升级、跨天异题验证、到期优先级与新手补位。
- **错因标注与原始笔记不可回写**：SettledItem.note 在交卷后保持只读，新增独立 reviewNote、reviewNoteUpdatedAt 与结构化 mistakeAnnotation；[MistakeAnnotationPanel.tsx](../src/components/practice/MistakeAnnotationPanel.tsx) 支持概念、记忆、推理、审题、题源等错因多选及补充说明，[merge.ts](../src/lib/merge.ts) 按字段时间戳可交换合并并支持清除墓碑，AI 复盘 Markdown 同时输出首次笔记、复盘补记和错因标注。旧 schemaVersion: 1 备份无需迁移。
- **验证记录**：npm run typecheck 通过；npm test 通过（19 个测试文件 / 97 个用例）；npm run build 通过（Vite 52 modules，构建产物正常）；npm run test:e2e 通过（Chromium 桌面与 360px 移动端共 22 项，含交卷后错因标注交互）。未修改题库 JSON 或 manifest。

### 2026-11-30 16:15（UTC+8） · v1.3 备考效率包与 v1.4 记忆闭环包交付

- **v1.3 备考效率包（标记、计时、薄弱排序、下钻与诊断看板）**：
  - **单轮「存疑」与跨轮次「收藏夹」**：做题页新增存疑按钮（快捷键 `F`）与星标收藏按钮，答题卡与交卷摘要支持「仅存疑」筛选，交卷报告及记录页支持「错题+存疑」AI 复盘；`starredQuestions` 通过 LWW 接入 IndexedDB、JSON 导入导出与 AES-256-GCM 同步（[types.ts](../src/types.ts)、[merge.ts](../src/lib/merge.ts)、[PracticeView.tsx](../src/components/PracticeView.tsx)、[WrongBankTab.tsx](../src/components/home/WrongBankTab.tsx)）。
  - **仿真倒计时与净耗时统计**：新增 [usePracticeTimer.ts](../src/hooks/usePracticeTimer.ts)，整卷真题与模考默认 150 分钟倒计时，点击顶部计时器可循环切换「倒计时 / 正计时 / 隐藏」，交卷报告（[SettledOverviewCard.tsx](../src/components/practice/SettledOverviewCard.tsx)）与记录卡自动展示净用时与题均耗时。
  - **考点薄弱排序与解析页原地钻取**：[KnowledgePointsTab.tsx](../src/components/home/KnowledgePointsTab.tsx) 支持 `讲义顺序 / 错题最多 / 考频最高 / 掌握率最低` 4 维排序；[ResultExplanationPanel.tsx](../src/components/practice/ResultExplanationPanel.tsx) 关联讲义芯片可点击展开题量/错题概况，一键发起全练、补未做或专攻错题。
  - **历史做题诊断看板（纯 SVG，零外部图表库）**：新增 [HistoryDiagnosticsPanel.tsx](../src/components/history/HistoryDiagnosticsPanel.tsx) 接入 [HistoryView.tsx](../src/components/HistoryView.tsx)，可视化近 12 次得分率走势（带 60% 及格参考线）、单/多选正确率堆叠条、平均耗时与 TOP 6/10 高频薄弱考点一键重练。
- **v1.4 记忆闭环包（间隔巩固、120 分模考、两科联查、手册导出与安全返回）**：
  - **2 连对 / 3 天轻量间隔巩固**：[LearningHeroCard.tsx](../src/components/home/LearningHeroCard.tsx) 智能续刷与 [WrongBankTab.tsx](../src/components/home/WrongBankTab.tsx)「待二刷巩固」融合未巩固错题、3 天到期巩固题与高频错题。
  - **120 分跨年仿真模考**：[AnnualPapersTab.tsx](../src/components/home/AnnualPapersTab.tsx) 新增「120 分全真随机组卷」入口（严格按 `80 单选 + 20 多选` 跨年份抽题，支持「均衡随机 / 薄弱及未做优先」）。
  - **两科联查与长列表分页**：[FullTextSearchTab.tsx](../src/components/home/FullTextSearchTab.tsx) 新增「仅当前科 / 两科联查（实务+综合）」切换、分科一键组卷与「生成规范对比表」提示词；错题本与检索结果均采用首屏 60 条 + 「加载更多（+60）」增量渲染。
  - **AI 预设模板、30 题分批复制与 Markdown 复习手册导出**：[prompt.ts](../src/lib/prompt.ts) 内置 4 套消防 AI 复盘预设并注入历史错题/存疑上下文；新增 [exportNotes.ts](../src/lib/exportNotes.ts) 与 [download.ts](../src/lib/download.ts) `downloadTextFile`，在 [SettingsView.tsx](../src/components/SettingsView.tsx) 支持一键导出「复习手册 (.md)」与「仅导出笔记 (.md)」。
  - **阅读字号三档与 Hash 路由安全返回**：[tokens.css](../src/styles/tokens.css)、[practice.css](../src/styles/practice.css) 与 [SettingsView.tsx](../src/components/SettingsView.tsx) 提供标准（100%）/ 较大（112%）/ 超大（124%）三档字号；[App.tsx](../src/App.tsx) 接入纯 Hash 路由（`#/home`、`#/history`、`#/settings`、`#/practice/<runId>`）与桌面/360px 移动端适配。
- **回归测试与全量校验**：
  - 新增 [exportNotes.test.ts](../src/__tests__/exportNotes.test.ts)，扩充 [merge.test.ts](../src/__tests__/merge.test.ts)、[storage.test.ts](../src/__tests__/storage.test.ts)、[stats.test.ts](../src/__tests__/stats.test.ts)、[prompt.test.ts](../src/__tests__/prompt.test.ts) 与 [app.spec.ts](../e2e/app.spec.ts) 第 11 条全流程端到端回归测试。
  - 实机回归后在 `360×640` 无障碍检查中顺手补齐 [PracticeView.tsx](../src/components/PracticeView.tsx) `.practiceBackBtn` 的 `aria-label="返回"` 与 [HistoryDiagnosticsPanel.tsx](../src/components/history/HistoryDiagnosticsPanel.tsx) `.stackedBar` 的 `role="img"`。
  - 验证通过项：`npm run data:check`（1,200 题通过）、`npm run typecheck`（0 错误）、`npm test`（18 文件 / 94 用例全部通过）、`npm run build`（通过）与 `npm run test:e2e`（桌面 + 360px 移动共 22 项 Playwright E2E + axe-core WCAG 2.0/2.1/2.2 A/AA 全过）。

### 2026-11-30 12:05（UTC+8） · 题库演进基建与工程可维护性重构

- **题库自动化校验与 Manifest 同步（[sync-manifest.mjs](../scripts/sync-manifest.mjs)、[package.json](../package.json)、[deploy.yml](../.github/workflows/deploy.yml)、[README.md](../README.md)）**：
  - 新增纯 Node 22 零依赖脚本 `scripts/sync-manifest.mjs`，支持 `npm run data:check`（默认只读门禁）与 `npm run data:sync`（自动归一化 CRLF→LF 并按实际题库回写 `questionCount`、`eligibleCount`、`kpCount`、降序 `years` 与 12 位 SHA-256；无实质变更时保持 `updatedAt` 与文件内容严格幂等 no-op，支持 `--touch-date`、`--data-dir`、`--public-dir`）。
  - 统一校验全库 LF 行尾、跨科 `canonicalId`/`sourceKey` 唯一性、选项与备选答案集完整性、`kpIds` 关联、`substantive_issue` 隔离、缺表/截断保护及题图/选项配图相对路径与磁盘存在性，并将 `npm run data:check` 接入 CI 构建工作流。
- **未来题图资产离线缓存与路径校验准备（[sw.js](../public/sw.js)、[packLoader.ts](../src/lib/packLoader.ts)）**：
  - 在 `public/sw.js` 中为 `./data/images/` 新增独立运行时缓存桶 `MEDIA_CACHE_NAME = 'learnloop-pwa-media-v1'`（上限 `MAX_MEDIA_CACHE_ENTRIES = 200` 条 FIFO 淘汰），采用运行时 Cache-First 策略（支持 `cache: 'reload'` 强制刷新、离线未命中返回 503），在 `DATA_CACHE_NAME` 文本勘误升级时保留已缓存题图且不拖慢冷启动预缓存安装。
  - 在 `packLoader.ts` `validateSubjectPack()` 补齐 `q.imagePaths` 与 `opt.imagePath` 安全相对路径校验，拒绝协议 URL 或 `..` 路径越界。
- **长期同步载荷 Gzip 压缩治理（[crypto.ts](../src/lib/crypto.ts)）**：
  - 升级客户端加密信封至 `v2`（`compression?: 'gzip' | 'none'`，默认在载荷 `>= 512B` 且流式 gzip 压缩后体积更小时自动启用 `v2 + gzip`，小载荷仍输出 `v1`），将 `compression` 算法头绑定至 AES-256-GCM AAD 防止头字段篡改，使用并发读写流避免背压死锁并设置 `32MB` 解压上限，同时保持对既有 `v1` 无压缩密文 100% 向后兼容解密。
- **三大核心前端文件模块化拆解（[App.tsx](../src/App.tsx)、[HomeView.tsx](../src/components/HomeView.tsx)、[PracticeView.tsx](../src/components/PracticeView.tsx)）**：
  - `App.tsx`（1,385 → 777 行）：抽离 [useCloudSync.ts](../src/hooks/useCloudSync.ts)（云同步调度、生命周期监听、缓存与重试）与 [useProgressActions.ts](../src/hooks/useProgressActions.ts)（开练、草稿、排除、交卷、笔记、删除与导入处理）。
  - `HomeView.tsx`（1,158 → 512 行）：沿 `src/components/home/` 拆出 [LearningHeroCard.tsx](../src/components/home/LearningHeroCard.tsx)（含 `ResumeRunCard`）、[AnnualPapersTab.tsx](../src/components/home/AnnualPapersTab.tsx)、[KnowledgePointsTab.tsx](../src/components/home/KnowledgePointsTab.tsx) 与 [WrongBankTab.tsx](../src/components/home/WrongBankTab.tsx)。
  - `PracticeView.tsx`（1,731 → 1,347 行）：在 `src/components/practice/` 下拆出 [SettledOverviewCard.tsx](../src/components/practice/SettledOverviewCard.tsx)、[ResultExplanationPanel.tsx](../src/components/practice/ResultExplanationPanel.tsx)、[QuestionGridPanel.tsx](../src/components/practice/QuestionGridPanel.tsx) 与 [SubmitSummaryModal.tsx](../src/components/practice/SubmitSummaryModal.tsx)，完整保留键盘快捷键、双击排除、焦点陷阱与滚动容器恢复契约。
- **回归测试与验证记录**：
  - 新增 [syncManifest.test.ts](../src/__tests__/syncManifest.test.ts)（3 用例），并扩充 [sw.test.ts](../src/__tests__/sw.test.ts)、[packLoader.test.ts](../src/__tests__/packLoader.test.ts) 与 [crypto.test.ts](../src/__tests__/crypto.test.ts)。
  - `npm run data:check` 通过，`npm run data:sync` 验证 `public/data/manifest.json` 无变更（strict no-op）。
  - `npm run typecheck` 零错误；`npm test` 17 个测试文件 / 90 项用例全部通过；`npm run build` 通过并核验 `dist/sw.js` 正确注入 `MEDIA_CACHE_NAME`、`DATA_ASSETS` 与 `BUILD_ASSETS`；`npm run test:e2e` 桌面 + 360px 移动共 20 项全过。

### 2026-11-30 11:41（UTC+8） · 全量深度审计 13 项问题闭环（P1–P3）

- **P1 离线缓存升级原子化与跨标签重置信号（[sw.js](../public/sw.js)、[vite.config.ts](../vite.config.ts)、[packLoader.ts](../src/lib/packLoader.ts)、[swRegister.ts](../src/lib/swRegister.ts)、[storage.ts](../src/lib/storage.ts)、[App.tsx](../src/App.tsx)、[SettingsView.tsx](../src/components/SettingsView.tsx)）**：
  - 将 `./data/manifest.json` 从 `CORE_ASSETS` / `CACHE_NAME` 迁入版本化 `DATA_CACHE_NAME` 原子数据桶，并在 `loadManifest()` 同步预种冷启动缓存，彻底消除仅更新题库发版时新 SW `install` 覆写活跃 `manifest.json` 引发的版本撕裂；导出 `computeAppShellBuildStamp` 将 `theme-init.js`、`manifest.webmanifest` 与图标文件纳入 `__BUILD_STAMP__`。
  - 在 `swRegister.ts` 增加 `WeakSet` 监听去重、`reg.waiting` 状态绑定与 `applyServiceWorkerUpdate()`（发送 `SKIP_WAITING` 后于一次性 `controllerchange` 刷新），并在 `App.tsx` 顶栏下方与 `SettingsView` 接入 `update_available` 非阻塞更新提示条与「立即更新并刷新」操作。
  - 在 `storage.ts` 导出独立跨标签重置信号键 `PROGRESS_RESET_SIGNAL_KEY`（`learnloop:progress-reset-at`），不再将 `localStorage` 满额淘汰 `learnloop:progress-v1` 镜像的 `newValue === null` 误判为进度重置。
- **P2 洗牌复盘对照、多选分类、同步配置竞态与检索/摘要一致性（[PracticeView.tsx](../src/components/PracticeView.tsx)、[HistoryView.tsx](../src/components/HistoryView.tsx)、[scoring.ts](../src/lib/scoring.ts)、[App.tsx](../src/App.tsx)、[ExplanationText.tsx](../src/components/ExplanationText.tsx)、[FullTextSearchTab.tsx](../src/components/home/FullTextSearchTab.tsx)、[HomeView.tsx](../src/components/HomeView.tsx)）**：
  - 为 `PracticeView` 单题 AI 复盘与 `HistoryView` 错题 AI 复盘补传洗牌 `displayedOptions`，确保导出均附带 `A=原X` 对照。
  - 修复 `classifyAnswer()` 在多选题 `acceptedAnswerSets` 场景下未校验全部候选集的问题，使其与 `scoreAnswer()` 口径完全一致。
  - 修复 `App.tsx` 中 `runSync` 在配置代际变更后的脏标记/时间戳回写竞态、`commitSettings` 内存态未先经过 `sanitizeSettingsForStorage` 清洗及 `runSync` 依赖数组缺项；统一全路由 Toast 渲染与错误 `role="alert"` 语义。
  - 修复 `PracticeView` 交卷摘要提示文案（明确交卷后仍可补充笔记）、统一已结算题卡快照答案口径并补充题库勘误提示；为 `ExplanationText` 增加可选关键词高亮并在 `FullTextSearchTab` 复用其渲染解析表格，同时补充 `notice` 警示、配图与防抖标题对齐；修正 `HomeView` 隔离题文案为「已隔离」。
- **P3 样式修复、焦点栈安全、性能与文档测试补全（[tokens.css](../src/styles/tokens.css)、[responsive.css](../src/styles/responsive.css)、[settings.css](../src/styles/settings.css)、[useFocusTrap.ts](../src/hooks/useFocusTrap.ts)、[README.md](../README.md)）**：
  - 在 `tokens.css` 补定义 `--radius-md: 12px`，重写 `responsive.css` `@media print` 失效选择器并放开桌面分栏高度限制；将 `PracticeView` `summaryEntries` 改为仅弹窗开启时惰性计算并清理跳转定时器；`useFocusTrap` 引入弹窗栈与 `body.overflow` 计数保护；同步更新 `README.md` 题库计数与验证命令。
- **回归测试与验证记录**：
  - 扩充 [sw.test.ts](../src/__tests__/sw.test.ts)、[swRegister.test.ts](../src/__tests__/swRegister.test.ts)、[storage.test.ts](../src/__tests__/storage.test.ts)、[scoring.test.ts](../src/__tests__/scoring.test.ts) 与 [auditFixes.test.ts](../src/__tests__/auditFixes.test.ts)。
  - `npm run typecheck`：零错误通过。
  - `npm test`：16 个测试文件、84 项用例全部通过。
  - `npm run build`：`tsc --noEmit && vite build` 通过，已核验 `dist/sw.js`。
  - `npm run test:e2e`：Playwright Chromium 桌面 + 360×640 移动共 20 项通过（0 条 `critical`/`serious` 无障碍违规）。

### 2026-11-30 11:09（UTC+8） · 交卷前摘要、真实已答进度与多选结果细分

- **交卷前核对摘要（[PracticeView.tsx](../src/components/PracticeView.tsx)）**：
  - 所有未结算交卷入口统一先打开可滚动摘要对话框，显示已答/留空/笔记统计，并逐题展示选择、题干摘要和笔记原文；点击任一道题可返回原题继续修改，只有摘要底部「确认交卷」才正式判分。
  - 摘要支持关闭按钮、点击遮罩、Escape 关闭与焦点陷阱/焦点恢复；摘要本身不展示正确答案，原有「逐题看」核对流程不受影响。
  - 顶部进度条从「当前题号/总题数」改为「已答题数/总题数」，并补充留空题数、笔记数及可访问 `progressbar` 语义。
  - 结算页多选结果按 `correct / omission_only / wrong_selection_only / mixed / skipped` 细分，结果横幅显示「错选 + 漏选」，总览补充「其中错漏混合」数量，原判分与历史统计口径不变。
- **判分展示工具（[scoring.ts](../src/lib/scoring.ts)）**：新增纯展示层 `classifyAnswer()` 与 `formatAnswerMatchLabel()`，不修改 `QuestionOutcome`、得分、同步数据结构或历史记录。
- **回归覆盖**：
  - [scoring.test.ts](../src/__tests__/scoring.test.ts) 新增纯漏选、纯错选、错漏混合、跳过和单选多解分类用例。
  - [app.spec.ts](../e2e/app.spec.ts) 更新移动端交卷路径，校验真实作答进度、摘要对话框焦点、100 题摘要完整渲染及 axe 无障碍结果。
- **验证记录**：
  - `npm run typecheck` 通过。
  - `npm test`：16 个测试文件、81 项用例全部通过。
  - `npm run build` 通过。
  - `npm run test:e2e`：Chromium 桌面与 360px 移动项目共 20 项全部通过，含交卷摘要与 axe 回归。

### 2026-11-30 10:37（UTC+8） · CI 热修复与移动端 E2E/无障碍回归修复

- 修复 [deploy.yml](../.github/workflows/deploy.yml) 中错误的 `actions/checkout` 固定提交标识；该错误导致 GitHub Actions 在 `Set up job` 阶段无法解析 Action，构建与部署任务均未执行。已用 `git ls-remote` 与 GitHub API 双向确认 v4 的有效 SHA 为 `11d5960a326750d5838078e36cf38b85af677262`。
- 修复 [app.spec.ts](../e2e/app.spec.ts) 在 360px 移动布局下仍查找桌面导航的问题，新增桌面/底部导航与答题卡抽屉的统一跳转 helper，并动态校验 4–5 个选项。
- 修复 [PracticeView.tsx](../src/components/PracticeView.tsx) 选项按钮的 `label-content-name-mismatch`：移除覆盖可见文本的 `aria-label`，为正确/错误图标补充屏幕阅读器文本。
- **自动化验证**：`npm test`（16/16 文件、79/79 用例）、`npm run build`、`npm run test:e2e`（Chromium 桌面 + 360×640 移动端共 20/20）全部通过。

### 2026-11-30 · 第三轮全量深度审计修复闭环（并发同步、离线升级、解析表格渲染与题库质检门禁）

- **数据层、加密与云同步加固（[merge.ts](../src/lib/merge.ts)、[storage.ts](../src/lib/storage.ts)、[crypto.ts](../src/lib/crypto.ts)、[githubSync.ts](../src/lib/githubSync.ts)、[autoSync.ts](../src/lib/autoSync.ts)）**：
  - `merge.ts` 全路径使用自有属性访问 `getOwn` 防范 `toString`/`valueOf` 等原型键崩溃，升级 `deletedRunIds` 为单调 2P-Set 墓碑保障三端合并结合律，抽离不可变字段 tie-breaker 并深拷贝单侧合并结果防止缓存污染。
  - `storage.ts` 将 `currentRevision` 拆分为按 key 隔离的 `revisionsByKey`，跨页重置同步取消本页待写队列并推进 `progressResetEpoch`，为 IndexedDB 事务增加 `InvalidStateError`/`AbortError` 自动重连重试（修复 iOS 后台恢复断连），在 `localStorage` 配额超限时清理过期镜像，且旧 Token 迁移失败时不再擦除原字段。
  - `crypto.ts` 与 `githubSync.ts` 新增口令 NFC 规范化（含旧非 NFC 回退兼容）、`updatedAt` 信封校验、带随机内存盐的口令摘要缓存、20s `AbortController` 请求超时、`Retry-After`/`x-ratelimit-reset` 与 `abuse detection` 限流识别；`autoSync.ts` 增加永久错误熔断、`inFlight` 后台刷盘防双触发与 `resetDirty()`。
- **UI 状态竞态、微交互与安全 Markdown 表格渲染（[App.tsx](../src/App.tsx)、[PracticeView.tsx](../src/components/PracticeView.tsx)、[ExplanationText.tsx](../src/components/ExplanationText.tsx)、[HomeView.tsx](../src/components/HomeView.tsx)、[ImageLightbox.tsx](../src/components/ImageLightbox.tsx)、[QuestionStem.tsx](../src/components/QuestionStem.tsx)、[SettingsView.tsx](../src/components/SettingsView.tsx)、[HistoryView.tsx](../src/components/HistoryView.tsx)）**：
  - 修复 `App.tsx` 题库重载 `loadingSubjectsRef` 死锁、跨标签页交卷未切换成绩报告、远端交卷瞬间丢弃防抖笔记、未水合前顶栏可点覆盖设置、`runSync` 配置代际号防污染与错误 Toast `role="alert"`。
  - 新增零 `innerHTML` 的 [ExplanationText.tsx](../src/components/ExplanationText.tsx) 渲染 34 道解析内嵌 Markdown 表格；修复 `PracticeView` 键盘 `keydown` 遗漏 `autoAdvanceOnCorrect` 依赖、滑动手势缩放/选区/WebKit `Text` 节点穿透、`ImageLightbox` 焦点闪烁、`QuestionStem` 切题灯箱滞留与 `HomeView` 检索 160ms 防抖。
- **PWA、核心库、题库与样式无障碍（[sw.js](../public/sw.js)、[swRegister.ts](../src/lib/swRegister.ts)、[packLoader.ts](../src/lib/packLoader.ts)、[prompt.ts](../src/lib/prompt.ts)、[search.ts](../src/lib/search.ts)、[scoring.ts](../src/lib/scoring.ts)、[stats.ts](../src/lib/stats.ts)、[vite.config.ts](../vite.config.ts)、[app.css](../src/styles/app.css)）**：
  - `sw.js` 升级期不再无条件 `skipWaiting()` 防撕裂并支持 `SKIP_WAITING` 消息、导航 `Content-Type` 校验与 `forceReload` 坏缓存防回传；`packLoader.ts` 引入 `cacheEpoch`/`capturedStamp` 防并发写错桶并主动驱逐坏缓存；`prompt.ts` 启用洗牌时附注字母映射与讲义出处；`search.ts` 去除选项前缀污染并引入 `WeakMap` 索引缓存；`vite.config.ts` 改用确定性构建哈希与路径越界检查。
  - 题库修复 `903002` 错位题干、`902830`/`903192`/`903339` OCR 错字，隔离 4 道 `substantive_issue` 争议题，补齐 7 题缺表与废止/截断解析 `notice`，并同步更新 `manifest.json`（`fire_technical` 596 可出题 `745021828631`，`fire_comprehensive` 597 可出题 `526e8920fadd`）；`app.css` 修复 3 类输入框高对比焦点轮廓、360px 超小屏适配、横屏安全区及高对比/打印样式。
- **Phase 3 架构解耦与工程门禁（[useFocusTrap.ts](../src/hooks/useFocusTrap.ts)、[useDebouncedNote.ts](../src/hooks/useDebouncedNote.ts)、[useHorizontalSwipe.ts](../src/hooks/useHorizontalSwipe.ts)、[useSubjectPacks.ts](../src/hooks/useSubjectPacks.ts)、[FullTextSearchTab.tsx](../src/components/home/FullTextSearchTab.tsx)、[tokens.css](../src/styles/tokens.css)–[responsive.css](../src/styles/responsive.css)、[playwright.config.ts](../playwright.config.ts)）**：
  - 从 `App.tsx` 抽离 `useSubjectPacks`（瘦身至 1,344 行）；从 `PracticeView.tsx` 抽离 `useDebouncedNote`、`useHorizontalSwipe` 并与 `ImageLightbox.tsx` 共享 `useFocusTrap`（瘦身至 1,472 行）；从 `HomeView.tsx` 抽离局部状态隔离的 `FullTextSearchTab.tsx`（瘦身至 1,159 行）。
  - 将 3,855 行 `src/styles/app.css` 按职责拆分为 `tokens.css`、`base.css`、`home.css`、`practice.css`、`settings.css`、`responsive.css` 六模块，打包产物逐字节一致；对齐 `@types/node` 至 `^22.10.0` 并声明 `engines.node`；扩展 `playwright.config.ts` 覆盖 360×640 超小屏与可选 `PW_INCLUDE_WEBKIT=1` WebKit 矩阵，并在 `e2e/app.spec.ts` 新增第 10 项暗色主题 `theme-init.js` 与 `HistoryView` 无障碍用例。
- **自动化验证**：新增 [auditFixes.test.ts](../src/__tests__/auditFixes.test.ts)（8 项回归用例）并强化 [data.test.ts](../src/__tests__/data.test.ts) 内容门禁；本地执行 `npm test`（16/16 文件、79/79 用例）与 `npm run build`（含 `tsc --noEmit`）均通过。

### 2026-11-30 · 功能迭代（#1 题序/选项乱序、#4 全题库离线检索组卷、#7 移动端滑动/自动跳题与离线暂存状态）

- **#1 确定性防记忆洗牌（[shuffle.ts](../src/lib/shuffle.ts)、[types.ts](../src/types.ts)、[merge.ts](../src/lib/merge.ts)、[App.tsx](../src/App.tsx)、[HomeView.tsx](../src/components/HomeView.tsx)、[PracticeView.tsx](../src/components/PracticeView.tsx)）**：
  - 实现基于 FNV-1a + Mulberry32 PRNG 的纯函数确定性洗牌 `shuffleWithSeed` 与 `buildDisplayedOptions`；支持首页仪表盘与设置页独立开关「乱序出题」（开练时按 `q:${runId}` 重排 `questionIds`）和「选项洗牌」（按 `${run.id}:${question.id}` 重排选项并重新分配显示字母 `A–D`）。
  - 底层答案作答、得分统计与 AI 复盘导出保持原始 `optionId` 不变，揭晓答案后在选项右侧标注 `原X`（满足 WCAG 2.5.3 `aria-label` 一致性）并在结果栏附注 `（原卷 …）` 对照官方解析；同步保留 `shuffleQuestions` / `shuffleOptions` 至 `ActiveRun`、`SettledRun` 与可交换合并规则。
- **#4 全题库离线多词检索与一键组卷（[search.ts](../src/lib/search.ts)、[HomeView.tsx](../src/components/HomeView.tsx)、[app.css](../src/styles/app.css)）**：
  - 首页新增第 4 标签页「全库检索」（移动端 `< 520px` 自适应垂直图标四栏导航），支持空格多词 AND 离线检索题干、选项、参考解析与个人笔记，提供常用消防规范热词快捷填充、字段范围筛选、单/多选题型与年份过滤、零 RegExp 安全关键词 `<mark>` 高亮、内联展开答案解析以及「组卷刷全部」「刷前 20 题」「单题开练」「复制 AI 横向复盘」。
- **#7 移动端高频微交互与离线状态区分（[swipe.ts](../src/lib/swipe.ts)、[PracticeView.tsx](../src/components/PracticeView.tsx)、[autoSync.ts](../src/lib/autoSync.ts)、[SettingsView.tsx](../src/components/SettingsView.tsx)、[Icons.tsx](../src/components/Icons.tsx)）**：
  - 练习页阅读区挂载 passive 原生触摸手势识别（水平位移 ≥ 64px、时长 ≤ 700ms、水平/垂直比 ≥ 1.5），自动规避垂直滚动、输入框、水平滚动元素与弹窗，支持左滑下一题 / 右滑上一题。
  - 「逐题即看」模式支持可选「答对自动跳题」（默认关闭，可在练习页或设置页开启；答对后倒计时 900ms 跳转并在横幅提供「留在本题」即时取消）。
  - 统一 `SyncVisualState` 与 `getSyncVisualMeta`，明确区分 `offline_dirty`（离线暂存中，琥珀色 `CloudOffIcon`）、`offline`（当前离线）、`pending`（在线等待自动同步）与 `synced` 状态，手点离线同步不再报错而是温和提示已暂存本机。
- **自动化测试与验证记录**：
  - 新增 [shuffle.test.ts](../src/__tests__/shuffle.test.ts)、[search.test.ts](../src/__tests__/search.test.ts)、[swipe.test.ts](../src/__tests__/swipe.test.ts)，并扩充 [storage.test.ts](../src/__tests__/storage.test.ts)、[merge.test.ts](../src/__tests__/merge.test.ts) 与 [e2e/app.spec.ts](../e2e/app.spec.ts)（离线暂存态验证 + 第 9 项乱序/全库检索组卷/自动跳题/412px 滑动切题与垂直免疫 E2E 用例）。
  - `npm run typecheck`：零错误通过。
  - `npm test`：Vitest **15 个测试文件 / 70 项用例**全部通过。
  - `npm run build`：`tsc --noEmit && vite build` 零错误通过。
  - `npm run test:e2e`：Playwright Chromium **9/9 E2E + axe 回归用例**全部通过（0 条 `critical`/`serious` 无障碍违规）。

### 2026-11-30 · 全场景自动加密云同步落地（未交卷草稿实时防抖同步、多端状态流转、ETag/SHA 缓存与退避保护）

- **核心调度器（[autoSync.ts](../src/lib/autoSync.ts)）**：
  - 新增框架无关的 `AutoSyncScheduler`，支持 8 类自动触发场景：`startup`（冷启动拉取/补推）、`edit_debounced`（未交卷选题/排除/切题/笔记/删除历史等本地改动 `6s` 防抖 + `20s` 最小推送间隔）、`edit_max_wait`（连续不间断答题 `30s` 强制落云上限）、`submit` / `exit_practice`（交卷或退出练习页面 `150ms` 立即刷盘）、`background_flush`（切后台/`pagehide` 同步触发）、`foreground_resume`（回前台 `45s` 冷却拉取，若有本地脏改则立即同步）以及 `online_reconnect`（断网恢复自动补传）。
  - 内置指数退避（`15s → 30s → … → 300s`），仅对网络断开、HTTP `409` / `429` / 限流 `403` / `5xx` 等瞬态错误自动调度重试，鉴权失败（`401`/权限 `403`）、口令错误或远端明文拒绝则停止自动重试并在配置变更时重置。
- **GitHub 同步层缓存与错误分级（[githubSync.ts](../src/lib/githubSync.ts)）**：
  - 新增内存级远端缓存（`If-None-Match` ETag + Git Blob `SHA` 快照校验，凭据或目标变更时由 `clearGitHubSyncCache` 立即清空）：命中 `304 Not Modified` 或相同 `SHA` 时直接复用已解密快照，避免频繁自动同步重复触发 60 万次 PBKDF2 解密与主限额消耗；冲突重试（`409` / `422`）强制 `bypassCache` 回源合并。
  - 新增 `GitHubSyncError` 与 `isRetryableSyncError` 精确区分瞬态限流/网络故障与永久错误。
- **全应用串联与练习页体验升级（[App.tsx](../src/App.tsx)、[PracticeView.tsx](../src/components/PracticeView.tsx)、[SettingsView.tsx](../src/components/SettingsView.tsx)、[app.css](../src/styles/app.css)）**：
  - `commitProgress` 统一感知一切进度改动与未提交草稿变化并驱动调度器，保持 `LocalSettings.autoSyncOnSubmit` 兼容键名同时扩展为全自动静默加密同步总开关；静默同步失败 Toast 去重，并新增 `.syncIconBtn.pending` 琥珀色待同步提示状态与设置页「有待同步改动」指示。
  - [PracticeView.tsx](../src/components/PracticeView.tsx) 将 `visibilitychange`/`pagehide` 笔记 flush 监听器提升至捕获阶段（确保笔记先落盘再触发后台同步），并在练习页顶栏（已开启同步时）增设一键云同步按钮；若当前进行中练习在其他设备已交卷，拉取合并后自动平滑切换至成绩报告页。
- **自动化测试与验证记录**：
  - 新增 [autoSync.test.ts](../src/__tests__/autoSync.test.ts)（9 项用例覆盖防抖、最小间隔、30s 上限、加急绕过、后台同步刷盘、前台冷却、离线重连与退避），并在 [githubSync.test.ts](../src/__tests__/githubSync.test.ts) 新增 ETag `304`/SHA 缓存免解密与错误分类测试，在 [e2e/app.spec.ts](../e2e/app.spec.ts) 新增未交卷草稿自动同步、退出刷盘、冷启动恢复及断网重连全链路 E2E + axe 用例。
  - `npm run typecheck`：零错误通过。
  - `npm test`：Vitest **12 个测试文件 / 63 项用例**全部通过。
  - `npm run build`：`tsc --noEmit && vite build` 零错误通过。
  - `npm run test:e2e`：Playwright Chromium **8/8 E2E + axe 回归用例**全部通过（0 条 `critical`/`serious` 无障碍违规）。

### 2026-11-30 · GitHub Issues #1–#10 全面闭环（Windows LF 校验、两步安全恢复、口令与存储一致、记录一致性、无障碍、按科优先加载与 Playwright/axe E2E 门禁）

- **Issue #1 · Windows CRLF 与题库 SHA-256 校验修复**：
  - 新增 [.gitattributes](../.gitattributes)（`*.json text eol=lf`、`*.webmanifest text eol=lf`）并重新检出归一化仓库中全部 JSON 与 `.webmanifest` 文件为 LF。
  - [packLoader.ts](../src/lib/packLoader.ts) 导出 `normalizeLineEndingsToLfBytes` 并在 `computeShortSha256`、`vite.config.ts` 的 `dataStamp` 与 [data.test.ts](../src/__tests__/data.test.ts) 中统一按 CRLF→LF 归一化字节计算摘要，同时在 [data.test.ts](../src/__tests__/data.test.ts) 断言磁盘无 `\r` 字节、在 [packLoader.test.ts](../src/__tests__/packLoader.test.ts) 补充 CRLF 响应与并发去重回归测试。
- **Issue #2 · 顶层异常边界两步安全恢复**：
  - 重构 [ErrorBoundary.tsx](../src/components/ErrorBoundary.tsx) 与 [app.css](../src/styles/app.css)，废弃备份失败后仍重置进度及 800ms 强刷逻辑；改为「第一步导出原始备份（失败立即中止并保留进度）→ 勾选确认已保存 → 第二步开启重置并弹出影响范围二次确认（支持取消与最终清空刷新）」两步安全流程，保留 `<main>` 地标语义并补全 `.btn.danger` 双主题高对比度样式。
- **Issue #3 & #4 · 同步口令口径统一与非密钥设置真实本地回退**：
  - [crypto.ts](../src/lib/crypto.ts) 导出 `normalizeSyncPassphrase` 并在 `assertValidPassphrase` / `deriveAesKey` / `encryptProgress` / `decryptProgress` 及 [storage.ts](../src/lib/storage.ts)、[SettingsView.tsx](../src/components/SettingsView.tsx)、[App.tsx](../src/App.tsx) 全入口统一 `trim()` 口令，避免带首尾空白的口令派生不一致。
  - [storage.ts](../src/lib/storage.ts) 移除 IDB 不可用时的设置保存假成功逻辑，将经 `sanitizeSettingsForStorage` 白名单过滤后的非敏感 `LocalSettings` 写入 `localStorage['learnloop:prefs-v1']`（严格隔离 PAT 与口令仅存 IndexedDB）并在 `loadSettings` 按 `revision` 择新合并；[App.tsx](../src/App.tsx) 与 [SettingsView.tsx](../src/components/SettingsView.tsx) 改为依据真实异步结果反馈保存状态并回滚失败写入。
- **Issue #5 · 进度记录内部一致性强校验**：
  - [merge.ts](../src/lib/merge.ts) 升级 `validateActiveRun`、`validateSettledItem` 与 `validateSettledRun`，强制校验证集/去重、整数非越界 `currentIndex`、草稿键归属 `questionIds`、`0 <= earnedScore <= maxScore`、`outcome` 与分值/作答一致性、4 项计数之和等于题数及 `totalScore`/`maxScore` 与条目汇总一致；[App.tsx](../src/App.tsx) `handleSubmitRun` 同步保证空条目拦截与 `questionIds`/`items` 一一对应。
- **Issue #6 & #7 · 移动端练习页与首页加载态无障碍修复**：
  - [app.css](../src/styles/app.css) 将窄屏 `.hideOnTiny` 由 `display: none` 改为视觉隐藏（保留「错题复盘」可访问名称）；[PracticeView.tsx](../src/components/PracticeView.tsx) 将移动端答题卡按钮 `aria-label` 补齐当前题号（`打开答题卡 X / Y`）、选项按钮 `aria-label` 纳入 `已排除`/`漏选`/`正解`/`已选，正确`/`已选，错误` 状态、配图放大按钮纳入 `大图` 原文，符合 WCAG 2.5.3。
  - [HomeView.tsx](../src/components/HomeView.tsx) 保持 `#home-scope-panel` 在加载中、加载失败与三种学习方式标签下始终挂载，修复慢网期无效 `aria-controls` 引用；同时为科目与学习方式两套 `tablist` 补全 `ArrowLeft`/`ArrowRight`/`Home`/`End` 键盘切换与 roving `tabIndex`。
- **Issue #8 & #9 · SW 注册失败可见提示与按科优先防重下载加载**：
  - 新增 [swRegister.ts](../src/lib/swRegister.ts) 统一管理 SW 注册、`installing -> redundant` 安装失败监测与订阅；[main.tsx](../src/main.tsx) 移除静默空 `catch`，[App.tsx](../src/App.tsx) 在注册失败时通过非阻塞 Toast 与 [SettingsView.tsx](../src/components/SettingsView.tsx) 状态区明示「离线缓存不可用」及重试入口（注册成功不打扰用户）。
  - [App.tsx](../src/App.tsx) 与 [packLoader.ts](../src/lib/packLoader.ts) 改为首屏仅等待当前科目题库并将已校验字节直写 `learnloop-pwa-data-<manifestHash>`，待 SW 注册并完成 `clients.claim()`（`controllerchange`）后再于空闲期加载其余科目（未接管窗口直读 `DATA_CACHE_NAME`），实现单科故障隔离与冷启动每题库仅 1 次有效网络下载；并在 E2E 验证中发现并修复了 [public/sw.js](../public/sw.js) 对带 `crossorigin` 属性 Vite 模块资源因 `Vary` 导致的离线 `cache.match` 失配问题（全部匹配统一启用 `{ ignoreVary: true }`）。
- **Issue #10 · Playwright E2E + axe-core 自动化回归与 CI 门禁**：
  - 新增 `@playwright/test` 与 `@axe-core/playwright` 开发依赖、配置 [playwright.config.ts](../playwright.config.ts) 与 [e2e/app.spec.ts](../e2e/app.spec.ts)，并在 [deploy.yml](../.github/workflows/deploy.yml) PR/Push 构建流程接入浏览器 E2E 与 WCAG 2.0/2.1/2.2 A/AA（`critical`/`serious` 零容忍）自动化门禁，完整覆盖首页加载/单科故障/键盘导航、冷启动防重下载、移动端 412px 练习/抽屉焦点恢复/结算/逐题看揭晓、设置/备份校验隔离/无 IDB 回退、断网冷刷新、SW 注册失败提示及 `ErrorBoundary` 失败/取消/确认重置全路径。
- **验证记录**：
  - `git ls-files --eol "*.json" "*.webmanifest"`：全部显示 `i/lf w/lf attr/text eol=lf`。
  - `npm audit` 与 `npm audit --omit=dev`：均为 `0 vulnerabilities`。
  - `npm run typecheck`：零错误通过（含 `src`、`vite.config.ts`、`playwright.config.ts`、`e2e`）。
  - `npm test`：Vitest **11 个测试文件 / 52 项用例**全部通过（新增 [swRegister.test.ts](../src/__tests__/swRegister.test.ts)，扩充 [data.test.ts](../src/__tests__/data.test.ts)、[packLoader.test.ts](../src/__tests__/packLoader.test.ts)、[crypto.test.ts](../src/__tests__/crypto.test.ts)、[storage.test.ts](../src/__tests__/storage.test.ts)、[merge.test.ts](../src/__tests__/merge.test.ts)、[sw.test.ts](../src/__tests__/sw.test.ts)）。
  - `npm run build`：`tsc --noEmit && vite build` 零错误通过并生成 `dist/`。
  - `npm run test:e2e`：Playwright Chromium **7/7 E2E + axe 回归用例**全部通过（0 条 `critical`/`serious` 无障碍违规）。

### 2026-11-29 · v1.2.0 二次全量深度审计 13 项问题全量闭环（`F-01`–`F-13`）与孤儿 `sync` 分支重建

- **P0 运维隐私清理（`F-01`）**：
  - 删除公开仓库旧 `sync` 分支（含 6 条历史明文提交 `65778f5`..`c8bdbed`），基于零父提交重建干净的孤儿分支 `sync@0e9fc83`（仅含说明 `README.md`，无明文 `progress.json`），首次客户端加密同步将自动生成 AES-256-GCM 密文文件。
- **P1 离线架构、同步并发、多页状态与暗夜可读性闭环（`F-02`–`F-06`）**：
  - [sw.js](../public/sw.js) 将 `/data/`（`manifest.json` 与题库包）改为分桶原子 Cache-First（同时支持 `cache: 'reload'` 显式回源刷新），彻底消除题库更新期 `manifest` 与大体积题库各自 SWR 导致的 SHA 撕裂与离线锁死风险；补齐导航/资源缓存 `!res.redirected` 保护，并将默认静态资源查找严格限定在 `CACHE_NAME`。
  - [App.tsx](../src/App.tsx) 为 `runSync` 增加 `pendingResyncRef` 补同步队列与在途本地编辑变更检测，交卷后自动同步或同步期间新增答题/笔记不再因互斥锁被静默丢弃。
  - [PracticeView.tsx](../src/components/PracticeView.tsx) 在 `[run.id, isSettled]` 变更时自动重置 `settledIdx`、`gridFilter` 与 `drawerOpen`（修复「重练错题」沿用旧筛选导致答题卡空显），并将 `currentIndex`、`answeredCount` 与交卷未答计数统一以实际解析后的 `questions.length` 约束。
  - [storage.ts](../src/lib/storage.ts) 与 [App.tsx](../src/App.tsx) 升级跨标签页订阅为 `'update' | 'reset'` 事件，`resetProgressStorage()` 主动广播 `progress-reset` 并在他页监听 `storage` 删除事件，彻底消除多页同时打开时重置后旧数据复活的问题。
  - [app.css](../src/styles/app.css) 为日/暗主题新增不透明语义浮层变量 `--toast-error-bg` / `--toast-success-bg`（暗夜 `#2d161b` / `#102a24`，对比度 6.11:1 / 7.92:1），修复暗夜模式 Toast 85% 透明叠字问题；同步移除 `.kpTagChip em`、`.historyScoreNum span` 与 `.optBtn.excluded` 的低对比度透明衰减并清理 4 个未使用的死 CSS 变量。
- **P2 兼容性、同步容错、加载隔离、无障碍与题库补注（`F-07`–`F-11`）**：
  - 新增 [download.ts](../src/lib/download.ts) 统一封装 Safari/iOS 安全的 DOM 挂接下载与 10 秒延迟 `URL.revokeObjectURL`；[ErrorBoundary.tsx](../src/components/ErrorBoundary.tsx) 在「保留备份并重置进度」导出后增加 800ms 缓冲再刷新，避免中断备份下载。
  - [githubSync.ts](../src/lib/githubSync.ts) 修复含 `/` 分支名在 `/git/ref/heads/` 被编码为 `%2F` 导致的 404，`testGitHubConnection` 纳入 `githubPath` 合法性校验，拦截指向目录的远端路径并友好包装非法 Base64 异常，补充双端首次建文件竞态 HTTP 422 自动重试；[crypto.ts](../src/lib/crypto.ts) 导出共享 `isValidSyncPassphrase` 拦截纯空格填充绕过；[SettingsView.tsx](../src/components/SettingsView.tsx) 无论 Token 是否为空均校验口令长度，并在表单存在未保存改动时提醒先保存再点击「立即同步」。
  - [App.tsx](../src/App.tsx) 将本地水合与题库加载拆分为两个独立 `useEffect`（重试加载题库不再重读/覆盖本地状态），采用 `Promise.allSettled` 实现单科故障隔离，拦截未加载科目包时点击「重练错题」创建幽灵轮次，并优化练习兜底页报错提示；[packLoader.ts](../src/lib/packLoader.ts) 增补相对路径安全校验、`explanation`/`sourceLabel`/选项结构校验及 SHA 失配单次 `cache: 'reload'` 自动恢复重试。
  - [PracticeView.tsx](../src/components/PracticeView.tsx) 与 [ImageLightbox.tsx](../src/components/ImageLightbox.tsx) 补全移动端抽屉焦点陷阱、弹窗/抽屉开启时背景滚动锁定与 `.drawerBody` `overscroll-behavior: contain`，键盘选选项时清零 `lastTapRef` 防止回滚误删选项，软键盘检测增加 `vv.scale <= 1.05` 过滤双指缩放误判；[storage.ts](../src/lib/storage.ts) 兼容隐私模式 `indexedDB.open` 抛 `SecurityError` 时的清除凭证与主题保存行为。
  - 题库补注：[fire_technical.json](../public/data/fire_technical.json) 为 2021 年第 47 题（`902702`，「根据下表」缺表真题）补充原卷 GB 50084 表 5.0.1 文字参数 `notice`（保持 597 可出题不变），同步更新 [manifest.json](../public/data/manifest.json) 摘要为 `ec833f4278c1`。
- **P3 合并、清单、CI 与测试补盲（`F-12`–`F-13`）**：
  - [merge.ts](../src/lib/merge.ts) 将 `paperYear` / `isFullPaper` 纳入 `mergeActiveRun` tie-breaker，并在 `sanitizeProgressWithReport` 中校验 `questionNotes` 键名与 `canonicalId` 一致、已结算轮次 `questionIds` 非空且分值计数非负；[scoring.ts](../src/lib/scoring.ts) 否定词高亮新增「可以排除 / 可排除」。
  - [manifest.webmanifest](../public/manifest.webmanifest) 将 `192×192` / `512×512` 图标拆分为独立的 `any` 与 `maskable` 条目；[deploy.yml](../.github/workflows/deploy.yml) 增加 `pull_request` 触发器并下沉写权限至 `deploy` job；新增 `@types/node`（devDependency）并将 [tsconfig.json](../tsconfig.json) 扩展至全量 `src` 与 [vite.config.ts](../vite.config.ts) 无排除项。
- **验证记录**：
  - 新增 [packLoader.test.ts](../src/__tests__/packLoader.test.ts)（3 用例），在 [sw.test.ts](../src/__tests__/sw.test.ts) 新增沙箱化 SW 运行时生命周期/缓存/重定向/强制刷新测试，并扩充 [githubSync.test.ts](../src/__tests__/githubSync.test.ts)、[merge.test.ts](../src/__tests__/merge.test.ts)、[storage.test.ts](../src/__tests__/storage.test.ts)、[crypto.test.ts](../src/__tests__/crypto.test.ts)、[scoring.test.ts](../src/__tests__/scoring.test.ts)。
  - `npm audit` 与 `npm audit --omit=dev` 均为 `0 vulnerabilities`；全量 `tsc --noEmit` 零错误；Vitest **10 个测试文件 / 45 项用例**全部通过；`vite build` 零错误通过并核验 `dist/sw.js` 注入正确。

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
