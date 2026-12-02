# LearnLoop-PWA 项目协作规则

## 开发日志同步（必须自动执行）
- 每次完成功能迭代、UI/交互改动、题库增改、Bug 修复或架构调整后，以及每次执行 `git commit` / `git push` 之前，**必须主动同步更新 `docs/DEV_LOG.md`**，绝不要等用户提醒。
- 更新范围：
  1. 若题库数量/年份/SHA-256、核心文件清单或基线日期有变化，同步更新顶部「当前基线」表格。
  2. 若布局断点、主题方案、同步机制或交互约定有变化，同步更新「关键架构决策」。
  3. 在「迭代记录」顶部按时间倒序补充本次变更摘要与验证结果（日期时间统一使用北京时间 UTC+8；推送后若需补齐精确 commit hash 可一并更新）。

## 题库与提交校验
- 增改 `public/data/*.json` 后，必须同步更新 `public/data/manifest.json` 中的 `questionCount`、`eligibleCount`、`years` 与 12 位 SHA-256 `sha`。
- 代码或题库变更提交前，在 PowerShell 中仅需运行 `npm test; if ($LASTEXITCODE -eq 0) { npm run build }` 确认单元测试、题库校验、类型检查与构建全部通过；**默认不在本地运行全量 E2E / WebKit 回归**（统一由 GitHub Actions CI 作为 Chromium + WebKit + axe-core 门禁，仅在 CI 失败排查或用户明确要求时于本地定向运行 Playwright 用例）。
