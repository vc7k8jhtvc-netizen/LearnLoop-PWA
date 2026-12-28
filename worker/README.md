# LearnLoop OpenCode 同源中转 Worker

OpenCode Go / Console 的推理接口目前不返回浏览器跨域所需的 CORS 预检响应，纯静态页面无法带 API Key 直连。这个可选 Worker 提供固定路径的同源中转，并在需要时顺带代理 LearnLoop 静态站点。

- `POST /api/opencode/go/v1/chat/completions` → `https://opencode.ai/inference/go/openai/v1/chat/completions`
- `POST /api/opencode/openai/v1/chat/completions` → `https://opencode.ai/inference/openai/v1/chat/completions`
- 只转发 `Authorization`、`Content-Type`、`Accept` 和 `x-opencode-session`；不记录、不存储 API Key。
- 仅允许 `ALLOWED_ORIGINS` 中的来源以及 Worker 自身来源访问中转接口。

## 部署

要求已安装 Node.js，并在本目录登录 Cloudflare：

```powershell
npx wrangler login
npx wrangler deploy
```

按提示部署后，任选一种接入方式：

1. **直接使用 Worker 地址**：打开部署输出的 `https://<worker>.workers.dev/`，Worker 会代理 LearnLoop 静态资源并注入同源中转标记。首次在该来源打开时需在设置页重新保存一次 OpenCode 配置。
2. **保留 GitHub Pages 来源**：在 GitHub 仓库 `Settings → Secrets and variables → Actions → Variables` 新增 `VITE_OPENCODE_RELAY_ORIGIN`，值为 Worker 的 HTTPS 源（例如 `https://learnloop-opencode-relay.example.workers.dev`，不带路径），再重新触发 Pages 部署。构建会只把该精确源加入 `connect-src` CSP，不放开通配符。

如使用自定义域名或本地开发地址，可在 `wrangler.toml` 的 `ALLOWED_ORIGINS` 中追加逗号分隔的来源。

OpenCode Go 模型也可配合 LearnLoop 的独立联网搜索开关使用：模型按需请求检索时，前端调用 DeepSeek Search API，再把摘要交回 OpenCode 模型；该搜索 Key 与 OpenCode 模型 Key 分开保存，Worker 不参与搜索请求。