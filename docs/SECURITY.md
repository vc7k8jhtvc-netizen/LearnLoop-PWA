# 安全模型与已知边界

说明 LearnLoop-PWA 的本地存储、云同步与托管层安全边界，重点记录 **GitHub PAT、同步口令、AI 模型 Key 与搜索 Key 以明文存于 IndexedDB** 这一有意接受的风险。

## 1. 数据分层

| 数据 | 默认位置 | 是否明文 | 进入普通备份 | 说明 |
| --- | --- | --- | --- | --- |
| 学习进度、草稿、笔记、收藏与判分记录 | IndexedDB `learnloop-pwa-db` | 是 | 是 | 需在浏览器直接读写 |
| 学习进度退出镜像 | `localStorage['learnloop:progress-v1']` | 是 | 是 | 仅用于页面隐藏、崩溃恢复与无库降级 |
| 主题、字号、同步仓库等偏好 | IndexedDB + `localStorage` | 是 | 部分 | 不含 PAT、口令或 AI Key |
| GitHub PAT 与同步口令 | IndexedDB `sync-creds-v1` | **是** | **否** | 不写 `localStorage`，不入备份或云端 |
| AI 渠道配置、模型 Key 与搜索 Key | IndexedDB `ai-config-v1` | **是** | **否** | 不写 `localStorage`，不入备份或云端；搜索 Key 可独立填写 |
| 云端 `progress.json` | GitHub `sync` 分支或自定义私有仓库 | 否 | 不适用 | PBKDF2-SHA256 + AES-256-GCM 加密，大载荷用 v2 Gzip |
| 导出的 JSON 备份 / Markdown 手册 | 用户指定路径 | 是 | 不适用 | 含笔记与学习记录，需自行妥善保存 |

## 2. 信任边界

### 受信任

- 当前设备浏览器运行时、同源应用代码与用户主动安装的浏览器/系统更新。
- 用户配置的 GitHub 账户、Fine-grained PAT、第三方 AI 渠道（含 OpenCode Go / Console 与 DeepSeek Search API；调用时相关题目、作答、笔记与搜索摘要会发往对应服务）以及用户自行部署的 OpenCode 同源中转 Worker。

### 不受信任

- 网络远端响应与同步文件（题库校验 SHA-256，默认拒绝远端明文合并）。
- 用户导入的 JSON（导入前执行路径、原型污染键与超限清理）。
- 第三方 AI 输出及联网检索内容（可能存在错误、过时规范或提示注入，不能替代现行规范）。
- 浏览器扩展及可读取本机浏览器 Profile 的其他程序。

## 3. 已知残余风险

1. **同源脚本、恶意扩展或本机 Profile 泄露可读取 IndexedDB**。CSP 与无 `innerHTML` 仅降低 XSS 风险，IndexedDB 不是硬件安全区；明文保存的 PAT、同步口令、模型 Key 与搜索 Key 会一并暴露。
2. **Meta CSP 不是响应头 CSP**。GitHub Pages 不支持自定义 `Content-Security-Policy`、`X-Frame-Options` 或 `frame-ancestors`；首屏脚本检测 iframe 阻断交互只是缓解，不能替代响应头强制保护。
3. **本地备份与导出默认为明文**；**同步口令丢失不可恢复**（无服务端恢复密钥）。
4. **默认仓库与同步分支公开**。虽文件内容为密文，但提交时间、大小等元数据可见；高隐私需求请改用私有仓库。
5. **AI 调用与联网搜索会将学习内容发往第三方**。触发调用时题干、作答、笔记与解析通过 HTTPS 发往所选模型渠道；模型请求联网检索时，检索词会发往 DeepSeek Search API，返回的公开网页摘要会随原问题发送给当前模型渠道；为 OpenCode 启用同源中转时还会经过用户自己部署的 Worker。
6. **AI 输出不可完全信任**。可能受提示注入影响或给出错误规范条文，应用不会据此自动改分，主观题批改仍须用户预览确认。

## 4. 现有缓解措施

- **加密同步**：口令至少 8 字符，PBKDF2-HMAC-SHA256 迭代 600,000 次；AES-256-GCM 使用随机 salt/IV 并绑定 AAD；限制加解密与解压体积，拒绝远端明文降级。
- **凭证与 AI 隔离**：PAT、口令与模型/搜索 Key 不写 `localStorage`、不入导出/同步；AI Base URL 须同时匹配 CSP 白名单与当前所选渠道预设 origin，请求使用 `Authorization` 头、`credentials: 'omit'`、`no-referrer`，错误脱敏 Key；OpenCode 仅附加随机会话 ID `x-opencode-session`，`opencode.json/jsonc` 导入只在本机内存解析且不自动保存或上传。启用 OpenCode 中转时，构建仅将精确 HTTPS Worker 源注入 `connect-src`，Worker 只接受允许来源、固定转发官方 Chat Completions 路径且不记录或存储 Key；独立搜索只调用固定 DeepSeek Search API，搜索结果仅驻留请求内存。
- **AI 搜索与回填**：联网搜索为独立开关，由模型通过受限文本协议按需请求，客户端固定调用 DeepSeek Search API 且只向模型注入有长度上限的公开摘要；引用来源默认隐藏，开启后仅渲染经 http(s) 校验的 `noopener noreferrer nofollow` 链接；搜索结果仅驻留请求内存。自动批改回执强制校验本轮绑定并需人工预览确认。
- **页面与缓存安全**：禁用 `style-src 'unsafe-inline'` 与动态脚本执行；首屏检测 iframe 并通过 `hidden` + `inert` 阻断；SW 校验 64 位 SHA-256、规范路径与 MIME，数据戳失配返回 `409` 单次重载自愈；题库/讲义加载强制校对 manifest 中 12 位 SHA-256，缺少 Web Crypto 时 fail-closed 拒绝缓存；Markdown 导出消毒 HTML 与危险协议链接。

## 5. 运维与事件响应

- GitHub PAT 仅授目标仓库 Contents 最小权限；AI 使用限额专用 Key 并定期轮换；共享设备使用后清除学习记录、同步凭证与 AI 配置。
- 怀疑泄露时立即撤销对应 PAT / Key 或轮换同步口令（Git 历史中的旧密文需另行处理）；若遇异常远端变化，先导出本机备份再核查审计日志。
- 若需完整响应头点击劫持防护，应迁移至支持自定义响应头的托管/CDN。

## 6. 非安全目标

不防御已被完全控制的浏览器、操作系统、设备、恶意扩展或被窃取的 GitHub 账户，不提供服务端密钥托管与找回。

**最近复核：2026-12-28**
