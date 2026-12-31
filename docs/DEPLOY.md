# Cloudflare Worker + D1 + GitHub OAuth 5 分钟部署指南

仅使用公共黑名单池和本地 BYOK AI 扫雷时**无需部署 Worker**。当你需要开启「页面内一键上报 / 误杀反票（Vouch）」并自动汇总更新 `data/blocklist.json` 时，按以下步骤部署免费版 Cloudflare Worker + D1。

---

## 前置条件

- 一个 Cloudflare 账号（Free 套餐即可，D1 与 Worker 均有免费额度）
- 已安装 `bun` 与 `wrangler`（或通过 `bunx wrangler` 调用）
- 本仓库的 GitHub 写入权限（用于生成细粒度 PAT 自动提交 `data/blocklist.json`）

---

## 第 1 步：创建 D1 数据库并执行 Migration

```bash
cd worker
bunx wrangler login
bunx wrangler d1 create xfilter-votes
```

复制命令输出中的 `database_id`，填入 `worker/wrangler.toml` 中的 `database_id = "..."`。

执行建表迁移（远程生产库）：

```bash
bunx wrangler d1 execute xfilter-votes --remote --file=./migrations/0001_init.sql
```

---

## 第 2 步：创建 GitHub OAuth App

1. 打开 GitHub **Settings → Developer settings → OAuth Apps → New OAuth App**。
2. 填写：
   - **Application name**: `X Filter for SBBlueV`
   - **Homepage URL**: `https://x-filter-sbbluev-worker.<你的子域名>.workers.dev`
   - **Authorization callback URL**: `https://x-filter-sbbluev-worker.<你的子域名>.workers.dev/auth/callback`
3. 创建后记下 **Client ID** 并生成一个 **Client Secret**。

---

## 第 3 步：创建仓库写入专用 GitHub PAT

1. 打开 GitHub **Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token**。
2. **Repository access**：仅选择 `X_filter_for_SBBlueV` 这一个仓库。
3. **Repository permissions**：仅授予 `Contents: Read and write`。
4. 生成并保存 Token（作为 `GITHUB_PAT`）。

---

## 第 4 步：写入 Worker Secrets 并部署

在 `worker/` 目录执行（按提示依次粘贴密钥，**切勿写入 git 仓库**）：

```bash
bunx wrangler secret put GITHUB_CLIENT_ID
bunx wrangler secret put GITHUB_CLIENT_SECRET
bunx wrangler secret put GITHUB_PAT
bunx wrangler secret put JWT_SECRET          # 任意 ≥32 位随机字符串，如 openssl rand -hex 32
bunx wrangler secret put ADMIN_SYNC_SECRET   # 可选：手动触发 POST /api/sync 的密钥
```

部署 Worker（同时注册每 10 分钟执行一次的 Cron Trigger）：

```bash
bunx wrangler deploy
```

部署成功后验证健康检查：

```bash
curl https://x-filter-sbbluev-worker.<你的子域名>.workers.dev/health
# 预期返回: {"ok":true}
```

---

## 第 5 步：在 Chrome 扩展中绑定登录

1. 打开扩展 Popup →「社区协同账号（GitHub OAuth）」。
2. 填入你的 Worker 地址（如 `https://x-filter-sbbluev-worker.<你的子域名>.workers.dev`）。
3. 点击「打开 GitHub 登录」，完成授权后复制页面生成的 JWT Token。
4. 粘贴到扩展输入框并点击「验证并保存 Token」，看到 `@你的用户名（权重 1.0）` 即完成闭环。

## 端点一览

| 端点 | 方法 | 鉴权 | 说明 |
| :--- | :--- | :--- | :--- |
| `/health` | `GET` | 无 | 健康检查 |
| `/auth/github` | `GET` | 无 | 发起 GitHub OAuth 登录（HMAC 防 CSRF `state`） |
| `/auth/callback` | `GET` | OAuth `state` | 换取 GitHub 用户信息并签发 30 天 HMAC JWT |
| `/api/me` | `GET` | `Bearer <JWT>` | 校验 JWT 并返回当前账号注册权重（`1.0` / `0.2`） |
| `/api/vote` | `POST` | `Bearer <JWT>` | 提交 `report` 或 `vouch` 投票，去重入库并标记 `dirty=1` |
| `/api/sync` | `POST` | `Bearer <ADMIN_SYNC_SECRET>` | 手动触发编译并提交 `data/blocklist.json`（加 `?force=1` 忽略脏标记） |
