# X_filter_for_SBBlueV 开发交付报告（DEV_REPORT）

- **交付日期**：2026-12-31（UTC+8）
- **仓库**：`Hentilix/X_filter_for_SBBlueV`（`main` 分支）
- **工具链**：Bun `1.5.0` / TypeScript `5.9.3` / Vite `6.2.0` / Cloudflare Workers + D1 SQLite

---

## 一、各 Slice 完成情况与提交记录

| Slice | 目标 | 关键交付物 | Commit |
| :--- | :--- | :--- | :--- |
| **Slice 1** | Monorepo 骨架 + `shared/` 核心引擎 + 初始 `data/blocklist.json` | `package.json`、`tsconfig.base.json`、`.gitignore`、`data/blocklist.json`、`shared/src/{constants,types,schema,scoring,filter,index}.ts` 及 3 份单测（16 tests） | `ce38be4` |
| **Slice 2** | Chrome MV3 扩展 MVP | `extension/public/manifest.json`、Vite 多入口构建与 manifest 产物校验脚本 `extension/scripts/build.ts`、主世界 GraphQL 拦截器 `inject.ts`、`graphqlParser.ts`、`surfaceDetector.ts`、`domFilter.ts`、`blocklistSync.ts`、`slowMuteQueue.ts`、`background.ts`、`content.ts`、Popup UI 及 4 份单测（+10 tests） | `c6d4767` |
| **Slice 3** | BYOK 分布式 AI 扫雷模块 | `extension/src/aiClient.ts`（OpenAI 兼容接口 + JSON 校验 + 截断 ≤200 字）、`extension/src/aiScanner.ts`（漏斗预过滤、7 天正常缓存、每日硬预算熔断、自定义 Prompt 禁止同步公共池、低置信单条隐藏 / 2 次命中或 ≥0.85 账号屏蔽）、Popup 配置与用量展示、Mock OpenAI 完整单测（+6 tests） | `23edfc0` |
| **Slice 4** | Cloudflare Worker 公共池闭环 + 扩展对接 + 完整文档 | `worker/wrangler.toml`、`worker/migrations/0001_init.sql`、`worker/src/{jwt,db,githubClient,app,index}.ts`、真实 `bun:sqlite` + Mock GitHub 全链路测试（+2 e2e tests）、扩展 Popup GitHub OAuth Token 绑定、`README.md`、`docs/DEPLOY.md`、`DEV_REPORT.md` | 本次提交 |

---

## 二、全仓自动化验证实测结果

在仓库根目录执行：

```bash
bun run typecheck && bun test && bun run build
```

实测结果（全部 0 错误退出）：
1. **TypeScript 类型检查（`bun run typecheck`）**：
   - `@xfilter/shared`: PASS
   - `@xfilter/extension`: PASS
   - `@xfilter/worker`: PASS
2. **自动化测试（`bun test`）**：
   - **34 pass / 0 fail**，共 **170 个 `expect()` 断言**，覆盖 9 个测试文件：
     - `shared/test/scoring.test.ts`（账户年龄权重、人工/AI 权重、去重、蓝 V 3.0 / 非蓝 V 5.0 阈值、防女巫、Vouch 自愈、确定性编译）
     - `shared/test/filter.test.ts`（白名单 > 已关注保护 > 本地黑名单 > 公共黑名单优先级、三区域独立开关、三档置信度）
     - `shared/test/schema.test.ts`（真实 `data/blocklist.json` 校验 + 异常输入拒绝）
     - `extension/test/graphqlParser.test.ts`（模拟 X `HomeTimeline` 与 `TweetWithVisibilityResults` 提取 `rest_id` 与 `tweetAuthors`）
     - `extension/test/domFilter.test.ts`（`happy-dom` 实测改名后按 `rest_id` 命中、折叠条按钮交互、三区域开关、彻底隐藏、🛡️ 按钮）
     - `extension/test/blocklistSync.test.ts`（jsDelivr CDN + ETag 304 + GitHub Raw 自动回退 + 双失败抛错）
     - `extension/test/slowMuteQueue.test.ts`（≥30s 限流、去重、429/403 指数退避自动暂停）
     - `extension/test/aiScanner.test.ts`（漏斗过滤、文本截断、自定义 Prompt 禁止上报、低置信防误杀、预算熔断、HTTP/JSON 错误透传）
     - `worker/test/worker.test.ts`（真实 SQLite 执行 `0001_init.sql` + Mock GitHub API，覆盖 OAuth/state/JWT、`/api/me`、`/api/vote` 去重、Cron 编译合法 `blocklist.json`、Vouch 自愈移出）
3. **生产构建（`bun run build`）**：
   - `extension/dist` 成功产出并由 `extension/scripts/build.ts` 自动核验全部 8 个 `manifest.json` 声明文件存在且非空：`manifest.json`、`background.js`、`content.js`、`content.css`、`inject.js`、`popup.html`、`icons/icon16.png`、`icons/icon48.png`、`icons/icon128.png`。

---

## 三、架构与安全边界说明

- **零服务端 AI 推理成本**：BYOK AI API Key 仅存在浏览器 `chrome.storage.local`，所有 LLM 请求由扩展 `service_worker` 直连用户配置的 OpenAI 兼容端点，绝不经过 Worker。
- **自定义 Prompt 隔离**：一旦用户在 Popup 填写自定义 Prompt，系统在 UI 与 `aiScanner.ts` 核心逻辑双重强制 `allowPublicPoolSync = false`，防止个人偏好污染公共黑名单池。
- **X 原生风控防护**：默认关闭原生接口联动；单次模式仅在用户手动点击 🛡️ 时发送 1 次请求；慢速后台 Mute 队列默认关闭，启用后强制 ≥30 秒间隔并在 429/403 时自动指数退避暂停。

---

## 四、已知局限与后续可优化项

1. **X 页面 DOM / GraphQL 结构变动**：X 前端偶尔会调整 `data-testid` 或 GraphQL 字段路径；目前 `graphqlParser.ts` 已兼容 `legacy`、`core`、`relationship_perspectives` 与 `TweetWithVisibilityResults`，但仍建议在真实登录的 X 页面上实测一次以确认最新 DOM 节点。
2. **慢速后台 Mute 队列回滚 UI**：队列已在 `chrome.storage.local` 记录 `syncedIds`，后续若需要一键批量 unmute 回滚，可基于 `syncedIds` 直接补一个 `mutes/users/destroy.json` 按钮。
3. **真实 Cloudflare 生产部署**：本地环境无你的 Cloudflare 凭据与 GitHub OAuth Secret，因此未执行 `wrangler deploy`，已通过真实 SQLite + Mock GitHub 完成 Worker 全链路验证。

---

## 五、明天起床后的一步步上手清单

### 1. 加载 Chrome 扩展（立即可用，免登录）
1. 拉取最新代码并确认构建产物（若在同一台机器已直接就绪）：
   ```bash
   cd /home/henti/projects/X_filter_for_SBBlueV
   bun run build
   ```
2. 打开 Chrome / Edge 访问 `chrome://extensions` → 开启右上角「开发者模式」→ 点击「加载已解压的扩展程序」→ 选择 `/home/henti/projects/X_filter_for_SBBlueV/extension/dist`。
3. 打开 [x.com](https://x.com)，点击扩展图标即可开关三区域过滤、切换折叠/隐藏模式、点击推文右下角 🛡️ 一键屏蔽，或填入你的 DeepSeek / Gemini / Ollama API Key 开启 BYOK AI 扫雷。

### 2. 部署 Cloudflare Worker（约 5 分钟，开启社区上报与公共池自动更新）
按 [docs/DEPLOY.md](docs/DEPLOY.md) 依次完成：
1. `bunx wrangler d1 create xfilter-votes` 并填入 `worker/wrangler.toml`。
2. `bunx wrangler d1 execute xfilter-votes --remote --file=./migrations/0001_init.sql`。
3. 在 GitHub 创建 OAuth App 与单仓库 `Contents: Read and write` Fine-grained PAT。
4. 通过 `bunx wrangler secret put` 写入 5 个 Secret 并执行 `bunx wrangler deploy`。
5. 在扩展 Popup 填入 Worker URL → 点击「打开 GitHub 登录」→ 复制 Token 验证保存即可。
