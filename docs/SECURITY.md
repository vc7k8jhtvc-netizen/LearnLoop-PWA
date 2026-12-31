# 安全模型与已知边界

说明 LearnLoop-PWA 的本地存储、云同步与托管层安全边界，重点记录 **GitHub PAT、同步口令与 AI API Key 以明文存于 IndexedDB** 这一有意接受的风险。

## 1. 数据分层

| 数据 | 默认位置 | 是否明文 | 进入普通备份 | 说明 |
| --- | --- | --- | --- | --- |
| 学习进度、草稿、笔记、收藏与判分记录 | IndexedDB `learnloop-pwa-db` | 是 | 是 | 需在浏览器直接读写 |
| 学习进度退出镜像 | `localStorage['learnloop:progress-v1']` | 是 | 是 | 仅用于页面隐藏、崩溃恢复与无库降级 |
| 主题、字号、同步仓库等偏好 | IndexedDB + `localStorage` | 是 | 部分 | 不含 PAT、口令或 AI Key |
| GitHub PAT 与同步口令 | IndexedDB `sync-creds-v1` | **是** | **否** | 不写 `localStorage`，不入备份或云端 |
| AI 配置与 API Key | IndexedDB `ai-config-v1` | **是** | **否** | 不写 `localStorage`，不入备份或云端 |
| 云端 `progress.json` | GitHub `sync` 分支或自定义私有仓库 | 否 | 不适用 | PBKDF2-SHA256 + AES-256-GCM 加密，大载荷用 v2 Gzip |
| 导出的 JSON 备份 / Markdown 手册 | 用户指定路径 | 是 | 不适用 | 含笔记与学习记录，需自行妥善保存 |

## 2. 信任边界

### 受信任

- 当前设备浏览器运行时、同源应用代码与用户主动安装的浏览器/系统更新。
- 用户配置的 GitHub 账户、Fine-grained PAT 与 DeepSeek 官方 API（调用时相关题目、作答、笔记及模型触发的联网检索上下文会发往 DeepSeek）。

### 不受信任

- 网络远端响应与同步文件（题库校验 SHA-256，默认拒绝远端明文合并）。
- 用户导入的 JSON（导入前执行路径、原型污染键与超限清理）。
- 第三方 AI 输出及联网检索内容（可能存在错误、过时规范或提示注入，不能替代现行规范）。
- 浏览器扩展及可读取本机浏览器 Profile 的其他程序。

## 3. 已知残余风险

1. **同源脚本、恶意扩展或本机 Profile 泄露可读取 IndexedDB**。CSP 与无 `innerHTML` 仅降低 XSS 风险，IndexedDB 不是硬件安全区；明文保存的 PAT、同步口令与 AI API Key 会一并暴露。另需注意 GitHub Pages 项目站点按账号共享源 `https://<user>.github.io`（浏览器按源而非路径隔离 IndexedDB/localStorage）：同账号下的其他 Pages 仓库（或其 XSS）也能读取 `learnloop-pwa-db` 中的同步凭证与 AI Key。高安全需求请使用独立自定义域名/专用账号托管，或不长期保存 PAT 与 API Key。
2. **Meta CSP 不是响应头 CSP**。GitHub Pages 不支持自定义 `Content-Security-Policy`、`X-Frame-Options` 或 `frame-ancestors`；首屏脚本检测 iframe 阻断交互只是缓解，不能替代响应头强制保护。
3. **本地备份与导出默认为明文**；**同步口令丢失不可恢复**（无服务端恢复密钥）。
4. **默认仓库与同步分支公开**。虽文件内容为密文，但提交时间、大小等元数据可见；高隐私需求请改用私有仓库。
5. **AI 调用与联网搜索会将学习内容发往第三方**。触发调用时题干、选项/评分要点、参考答案与解析、共享案例背景材料、题目关联图片及图片替代文字、题源/修订提示、关联讲义考点与页码、选项洗牌映射、作答、笔记、错因标注、历史作答统计与评分状态通过 HTTPS 发往 DeepSeek API（批量批改时对范围内已作答的多道主观题分别发送）；模型按需联网检索时，检索词与必要上下文由 DeepSeek 服务端处理公开网页并返回摘要与引用。调用费用由用户的 DeepSeek 账户承担。
6. **AI 输出不可完全信任**。可能受提示注入影响或给出错误规范条文，应用不会据此自动改分，主观题批改仍须用户预览确认。

## 4. 现有缓解措施

- **加密同步**：新口令至少 12 字符，拒绝纯空白/不可见/零宽字符、常见弱口令及重复/连续低强度口令；PBKDF2-HMAC-SHA256 迭代 600,000 次；AES-256-GCM 使用随机 salt/IV 并绑定 AAD；限制加解密与解压体积，拒绝远端明文降级。明文迁移会剥离墓碑/空笔记/取消收藏/恢复标记并钳制未来时间戳，同 ID 冲突已交卷记录改名保留。口令轮换在远端 PUT 前落盘 pending 恢复记录，崩溃后下次启动自动收敛。SW 消息仅接受同源且位于 scope 内的受控 Client，预缓存按隐藏科目过滤。
- **凭证与 AI 隔离**：PAT、口令与 AI API Key 不写 `localStorage`、不入导出/同步；AI Base URL 须匹配 CSP 白名单与 DeepSeek 官方 origin，请求使用 `Authorization` 头、`credentials: 'omit'`、`no-referrer`，错误脱敏 Key；服务端联网工具状态仅驻留当前会话内存。
- **AI 搜索与回填**：DeepSeek 通过原生 `deepseek_web_search` 工具按需联网检索，客户端仅声明工具而不强制搜索；引用来源默认展示，关闭后隐藏，展示时仅渲染经 http(s) 校验的 `noopener noreferrer nofollow` 链接；自动批改仅针对已填写作答的主观题，回执强制校验本轮绑定并需人工预览确认。
- **页面与缓存安全**：禁用 `style-src 'unsafe-inline'` 与动态脚本执行；首屏检测 iframe 并通过 `hidden` + `inert` 阻断；SW 校验 64 位 SHA-256、规范路径与 MIME，数据戳失配返回 `409`，客户端去除 stamp 重取一次，若仍与 manifest 的 SHA-256 不符则提示用户刷新页面（不会自动 reload）；题库/讲义加载强制校对 manifest 中 12 位 SHA-256，缺少 Web Crypto 时 fail-closed 拒绝缓存；Markdown 导出消毒 HTML 与危险协议链接。

## 5. 运维与事件响应

- GitHub PAT 仅授目标仓库 Contents 最小权限；AI 使用限额专用 Key 并定期轮换；共享设备使用后清除学习记录、同步凭证与 AI 配置。
- 怀疑泄露时立即撤销对应 PAT / Key 或轮换同步口令（Git 历史中的旧密文需另行处理）；若遇异常远端变化，先导出本机备份再核查审计日志。
- 若需完整响应头点击劫持防护，应迁移至支持自定义响应头的托管/CDN。

## 6. 非安全目标

不防御已被完全控制的浏览器、操作系统、设备、恶意扩展或被窃取的 GitHub 账户，不提供服务端密钥托管与找回。

**最近复核：2026-12-31**
