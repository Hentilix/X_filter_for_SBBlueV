# X_filter_for_SBBlueV

一套轻量、免人工审核的 X（Twitter）蓝 V 营销号 / AI Slop 社区协同过滤系统：**Chrome MV3 扩展 + BYOK 分布式客户端 AI 扫雷 + Cloudflare Worker 加权计票 + GitHub 公共黑名单池**。

## 核心特性

- **免登录即用（公共黑名单池）**：后台定时通过 jsDelivr CDN（ETag 条件请求，失败自动回退 GitHub Raw）同步 `data/blocklist.json`。
- **以永久数字 `rest_id` 为主键**：主世界（`world: "MAIN"`）拦截 X GraphQL 响应，建立推文与作者 `rest_id`、`is_blue_verified`、`following`、`bio` 映射，账号改 `@handle` 依然命中。
- **三区域独立开关**：`主时间线（For You / Following）`、`评论区（Conversation / Replies）`、`引用推文与搜索结果（Quotes & Search）` 互不干扰。
- **严格防误伤优先级**：`本地白名单` > `当前已关注保护（following === true）` > `本地黑名单` > `公共黑名单池（支持 Strict / Balanced / Conservative 置信度档位）`。
- **双隐藏模式 + 页面内 🛡️ 一键屏蔽**：支持「彻底隐藏」或「单行折叠占位条（展开查看 / 加入白名单 / 误杀反票 Vouch）」，可选联动 X 原生 Mute/Block（单次手动触发，或进阶慢速后台队列 ≥30s/次 + 遇 429/403 自动指数退避暂停）。
- **BYOK 分布式 AI 扫雷（零服务端推理成本）**：支持任意 OpenAI 兼容接口（DeepSeek / Gemini / OpenRouter / 本地 Ollama），API Key 仅存本地 `chrome.storage.local`；具备 7 天正常账号缓存、仅扫未关注蓝 V、5~10 条批量打包、每日硬预算熔断、自定义 Prompt 强制禁止同步公共池、低置信度防单条误杀等机制。
- **防女巫加权共识与自愈**：Cloudflare Worker + D1 SQLite，GitHub OAuth 鉴权（注册 ≥30 天权重 `1.0`，<30 天 `0.2`；人工 `1.0`，AI `0.5`），净分 `net = sum(report) - 1.5 * sum(vouch)`，蓝 V `≥ 3.0` / 非蓝 V `≥ 5.0` 入池，跌破自动移出并由 Cron 编译提交 `data/blocklist.json`。

## 仓库结构

```text
X_filter_for_SBBlueV/
├── package.json              # Bun workspaces monorepo
├── shared/                   # 共享类型、blocklist.json schema 校验、加权计分与过滤决策纯函数
├── extension/                # Chrome Extension (Manifest V3, Vite + TypeScript)
├── worker/                   # Cloudflare Worker + D1 SQLite (OAuth/JWT、投票、Cron 同步 GitHub)
├── data/blocklist.json       # 公共黑名单池（jsDelivr CDN 读取源）
├── docs/DEPLOY.md            # Cloudflare Worker + D1 + GitHub OAuth 5 分钟部署指南
└── DEV_REPORT.md             # 开发交付报告与验收记录
```

## 快速安装（推荐）

前往本仓库的 [Releases](https://github.com/Hentilix/X_filter_for_SBBlueV/releases/tag/latest) 页面下载 `x-filter-extension.zip`，解压到一个独立文件夹后：

1. 在 Chrome / Edge 打开 `chrome://extensions`
2. 开启右上角「开发者模式」
3. 点击「加载已解压的扩展程序」，选择解压出来的文件夹即可使用

## 本地构建与测试

需要 [Bun](https://bun.sh/)（实测版本 `1.5.0`）：

```bash
bun install
bun run typecheck
bun test
bun run build
```

构建完成后，在 Chrome / Edge 中打开 `chrome://extensions`，开启「开发者模式」，点击「加载已解压的扩展程序」，选择 `extension/dist` 目录即可使用。

如需部署自己的协同投票后端，请参阅 [docs/DEPLOY.md](docs/DEPLOY.md)。
