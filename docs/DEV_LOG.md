# LearnLoop-PWA 开发日志

记录项目基线、关键架构决策、每次迭代变更与后续待办，方便跨会话继续开发。日期与时间统一使用北京时间（UTC+8）。

---

## 当前基线（截至 2026-11-29）

| 项目 | 当前状态 |
| --- | --- |
| 仓库与部署 | `vc7k8jhtvc-netizen/LearnLoop-PWA`（Public），GitHub Pages 线上地址：`https://vc7k8jhtvc-netizen.github.io/LearnLoop-PWA/` |
| 分支结构 | `main`（前端源码 + 静态题库 + 自动部署）；`sync`（独立孤儿分支，仅存 `progress.json`，写同步不触发 Pages 重建） |
| 技术栈 | TypeScript + Vite 6 + Preact 10 + 原生 CSS + IndexedDB + Service Worker + Vitest |
| 题库基线 | 一级注册消防工程师 2021–2025 真题（源自 `LearnLoop` 备份 `20261123` + `2026-11-24` 内容审计修正）：<br>• `fire_technical`：500 题（497 可出题，3 题隔离：`902665`/`903008`/`903062`，14 条提示），161 个讲义考点<br>• `fire_comprehensive`：500 题（500 可出题，4 条提示，含 `903353` 订正为 `ACE`），97 个讲义考点 |
| 核心源码 | [App.tsx](../src/App.tsx)、[HomeView.tsx](../src/components/HomeView.tsx)、[PracticeView.tsx](../src/components/PracticeView.tsx)、[HistoryView.tsx](../src/components/HistoryView.tsx)、[SettingsView.tsx](../src/components/SettingsView.tsx)、[scoring.ts](../src/lib/scoring.ts)、[merge.ts](../src/lib/merge.ts)、[githubSync.ts](../src/lib/githubSync.ts)、[prompt.ts](../src/lib/prompt.ts)、[storage.ts](../src/lib/storage.ts)、[app.css](../src/styles/app.css) |

---

## 关键架构决策（后续改动请保持一致）

1. **纯静态离线优先、去 ChatGPT / 去云后端化**：不引入独立后端服务或数据库，所有刷题、草稿、判分与笔记均在本地浏览器（IndexedDB，辅以 `localStorage` 镜像）完成；AI 复盘统一采用「一键复制结构化 Markdown」解耦。
2. **数据预扁平化**：题库按科目存放在 `public/data/*.json`（由 `public/data/manifest.json` 索引），导出时已展开同题身份 `canonicalId`、多解集合 `acceptedAnswerSets`、争议/截断 `notice`、隔离标记 `isolated` 和讲义考点关联 `kpIds`，前端不背负复杂关系查询。
3. **双端布局断点 `960px`**：`< 960px` 为 iPhone 竖屏纯黑 `#000` 单栏 + 底部玻璃操作坞 + 题号抽屉 + `visualViewport` 软键盘避让；`>= 960px` 为 Windows 宽屏左右分栏（左栏阅读/解析，右栏固定题号网格、理由笔记与快捷操作）。
4. **无损双向同步**：通过 GitHub Contents API v3 读写 `sync` 分支 `progress.json`；[merge.ts](../src/lib/merge.ts) 按时间戳与轮次 ID 确定性合并（已结算记录不可回退为进行中、删除使用 `deletedRunIds` 墓碑、冲突 409 自动拉取重试），Fine-grained PAT 仅存本机 `LocalSettings`，不上传不导出。
5. **不触发冗余 CI**：`deploy.yml` 仅监听 `main` 分支，确保每次 `sync` 分支同步提交不会触发 GitHub Pages 构建。

---

## 迭代记录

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

- **待实机/真实同步验证**：
  - [ ] iPhone 实机 Safari「添加到主屏幕」后的离线启动、软键盘弹出与剪贴板复制手感确认。
  - [ ] 填入真实 Fine-grained PAT 后，在 iPhone 与 Windows 间完成一次端到端 `sync` 分支双向合并同步验证。
- **后续可按需扩展（保持极简，用得到再做）**：
  - [ ] 若一消新增题图或补齐 3 道隔离题（`902665`、`903008`、`903062`），更新 `public/data/fire_technical.json` 与 `manifest.json` 的 `sha` 即可，前端已内置题图展示与点击放大灯箱。
  - [ ] 如需导入其他科目（如注安或一消案例），按 `public/data/manifest.json` 的科目包格式新增 JSON 文件，无需改核心流程。
  - [ ] 后续可根据实际刷题反馈微调 Windows 快捷键、分栏宽度比例或 AI 复盘默认提示词。
