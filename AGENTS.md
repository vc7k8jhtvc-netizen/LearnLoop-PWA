# LearnLoop-PWA 项目协作规则

## 本地运行环境（必须遵守）

- 项目运行环境固定为 Node.js `22.14.0`（见 `.nvmrc`；`package.json` 要求 `>=22.13.0 <23`）。执行 `npm ci`、`npm install`、测试、构建或其他 Node/npm 命令前，必须先核验 `node -v`；版本不符时通过本机版本管理器（如 nvm 的 `nvm use`）切换到 `.nvmrc` 指定版本。
- 禁止在 Node 22 之外生成或更新 `package-lock.json` 与依赖目录；不得擅自切换 pnpm/yarn，也不得顺手执行 `npm update`、`npm audit fix` 或重写锁文件。只有任务明确要求变更依赖时，才使用 npm 同步更新 `package-lock.json`。
- `scripts/requirements.txt` 仅供可选的 PDF 数据提取脚本使用。运行相关脚本时优先使用 `uv run --with-requirements scripts/requirements.txt python3 <script>`；不要为此全局安装 Python 包，未明确要求时不要创建 `.venv` 或调整系统 Python。
- 本机代理、镜像和工具路径属于个人环境配置，不得写入仓库文档、脚本或 CI。

## 开发日志同步（必须自动执行）

- 每次完成功能迭代、UI/交互改动、题库增改、Bug 修复或架构调整后，以及 `git commit` / `git push` 前，**主动同步更新 `docs/DEV_LOG.md`**。
- 更新规则：
  1. **当前基线**：仅更新变动的数值或目录概览，严禁罗列逐文件清单。
  2. **关键架构决策**：仅在长期红线（存储/同步/加密/缓存/路由/断点/CI）变动时就地修订，每条 1–2 句、总数 ≤ 10 条。
  3. **迭代记录**：按北京时间（UTC+8）倒序置顶，每条控制在 **1–2 条短要点**（只写改了什么与为什么，不抄测试覆盖率、构建字节数或逐文件 diff）；同日连续补充合并到同一条，纯自动升版不单开条目。
- **自动裁剪**：当「迭代记录」超过 **10 条**或 `docs/DEV_LOG.md` 超过 **100 行**时，直接删除最早的旧条目（完整历史保留在 `git log` 中），不再维护单独归档文件。

## 推送后 CI 监控（必须自动执行）

- 每次 `git push` 后主动定位并监控对应 GitHub Actions 工作流，直至构建、Chromium、WebKit、axe-core 与 Pages 部署全部结束。
- CI 失败时立即读取日志、修复问题并补必要断言，重新提交推送后继续监控到成功；CI 未完成前不得宣称推送或部署完成。

## 移动端适配基线

- 移动端仅以 **iPhone 17 Pro Max 竖屏** 为基线：物理 `1320 × 2868`、DPR `3x`、CSS 视口 `440 × 956`（首屏约 `440 × 800`）。
- 使用 `viewport-fit=cover` 与 `env(safe-area-inset-*)` 适配安全区（典型顶 `62px` / 底 `34px`），固定栏、抽屉和浮层不得侵入安全区；除非明确要求，不再为其他手机宽度新增专门适配。

## 题库与提交校验

- 增改 `public/data/*.json` 后，同步更新 `public/data/manifest.json` 中的 `questionCount`、`eligibleCount`、`years` 与 12 位 SHA-256 `sha`。
- 提交前运行 `npm test && npm run build`；**默认不在本地运行全量 E2E / WebKit 回归**（统一由 CI 门禁执行，仅失败排查或明确要求时定向运行）。
