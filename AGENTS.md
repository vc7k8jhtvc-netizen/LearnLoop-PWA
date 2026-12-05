# LearnLoop-PWA 项目协作规则

## 开发日志同步（必须自动执行）

- 每次完成功能迭代、UI/交互改动、题库增改、Bug 修复或架构调整后，以及每次执行 `git commit` / `git push` 之前，**必须主动同步更新 `docs/DEV_LOG.md`**，绝不要等用户提醒。
- 更新范围：
  1. **顶部「当前基线」**：若题库/讲义统计、SHA-256、测试数量、基线日期或目录结构有变化，仅更新对应数值或**目录级概览**；**严禁**在表格中罗列逐文件清单。
  2. **「关键架构决策（长期红线）」**：仅在打破或新增长期不变量（存储/同步/加密/缓存/路由/断点/CI 机制）时就地修订对应条款，常规修 Bug 或样式微调不改此区，总数尽量不超过 10 条。
  3. **「迭代记录」**：按时间倒序（北京时间 UTC+8）在顶部补充本次记录，每条控制在 **2–4 条短要点**（只写改了什么、为什么与验证结果，不复述逐文件 diff）。同一功能/修复在当天产生的连续补充提交（如 CI 回归修复、补齐 commit hash）直接合并到同一条记录中；纯自动升版由 `scripts/bump-version.mjs` 同步基线版本号，不再单开样板条目。
- **自动滚动归档（防再次膨胀）**：当「迭代记录」超过 **15 条**或 `docs/DEV_LOG.md` 超过 **150 行**时，更新日志时顺手将最早的旧记录剪切归档至 `docs/DEV_LOG_ARCHIVE.md` 顶部（保持时间倒序），使主日志长期维持轻量可读。

## 题库与提交校验

- 增改 `public/data/*.json` 后，必须同步更新 `public/data/manifest.json` 中的 `questionCount`、`eligibleCount`、`years` 与 12 位 SHA-256 `sha`。
- 代码或题库变更提交前，在 PowerShell 中仅需运行 `npm test; if ($LASTEXITCODE -eq 0) { npm run build }` 确认单元测试、题库校验、类型检查与构建全部通过；**默认不在本地运行全量 E2E / WebKit 回归**（统一由 GitHub Actions CI 作为 Chromium + WebKit + axe-core 门禁，仅在 CI 失败排查或用户明确要求时于本地定向运行 Playwright 用例）。
