# 工程与架构改进待办

按窗口顺序逐项推进，每个窗口独立开分支、完成验证并合入后再进入下一项。

## 窗口 0：收尾当前分支 `codex/reminder-admin`

- 状态：已完成
- 分支：`codex/reminder-admin`（已通过 PR #13 合入 `main`，本地与远端过时分支已清理）
- 改动范围：
  - 确认 PR #13（`4791548`）已合入 `main`，本地 `main` 已快进同步
  - 清理 4 个已合并的本地过时分支及远端残留分支 `origin/codex/subscription-reminders`
  - 同步更新 [reminders/HANDOFF.md](../reminders/HANDOFF.md)（对齐 PR #13 合并与首页改版现状）
- 验收标准：
  - `main` 与 `origin/main` 同步，过时分支已清理

## 窗口 1：修订 `AGENTS.md` 与新增 PR 自动测试门禁

- 状态：已完成待提交与提 PR
- 分支：`chore/agents-and-pr-ci`
- 改动范围：
  - 新增 `.github/workflows/ci.yml`，在 `pull_request` 时只运行 `npm test`、`npm run lint` 和 `reminders/admin` 测试，不触发部署
  - 修订 [AGENTS.md](../AGENTS.md)：
    - 明确日常开发走功能分支与 PR，测过后再合并进 `main`
    - 修正发版顺序：先确认远端 `main` 落定后再打 Tag，避免与定时行情提交冲突
    - 写明线上部署入口差异（GitHub Pages 走 [pages.yml](../.github/workflows/pages.yml)，`reminders/` 与 `reminders/admin/` 独立走 Wrangler）
    - 补齐仓库红线：零第三方依赖、`Node >= 20`、禁止全文读取 `public/data/*` 与 `CHANGELOG.md`、开发期优先定向跑测
    - 将强制双人独立复审改为按风险分级触发（小改动用复现测试加最小修复，大改动或用户点名时再启用独立复审）
- 验收标准：
  - 提 PR 时新工作流自动跑绿且不触发 Pages 部署
  - `npm run lint` 与 `npm test` 通过

## 窗口 2：内置行情数据迁往 Cloudflare Workers Static Assets

- 状态：待开始
- 分支：从 `main` 切出新分支（例如 `feat/cf-static-data`）
- 改动范围：
  - 新建免绑卡的 Cloudflare Workers Static Assets 静态数据项目，配置 `_headers` CORS 与缓存头（本阶段不引入 Workers KV）
  - 改造 [pages.yml](../.github/workflows/pages.yml)：抓取与校验留在 GitHub Actions，产出物直接推送到 Cloudflare，不再向 `main` 提交 `public/data/*`
  - 改造 [data-client.mjs](../public/js/services/data-client.mjs) 与 [build-site.mjs](../scripts/build-site.mjs)：线上静态站点读取 Cloudflare 数据域名，本地 `npm start` 继续读取 `./data/`
  - 将 `reminders/` 与 `reminders/admin/` 的信号与行情地址切到 Cloudflare 数据域名
  - 同步更新 `.gitignore` 与 [repo-hygiene.test.mjs](../test/repo-hygiene.test.mjs) 的数据文件白名单断言
- 验收标准：
  - 本地 `npm start`、线上 GitHub Pages、提醒 Worker 与管理后台均能正常读取最新数据
  - 定时抓取更新后不再往 `main` 产生新的快照提交
  - `npm test`、`npm run lint`、`npm run build` 及后台测试全部通过

## 窗口 3：按需观察项（暂不排期）

- 状态：待观察
- 触发条件：窗口 2 稳定运行 1 到 2 周后再评估
- 备选事项：
  - 评估是否需要清理 `.git` 历史大文件体积
  - 若提醒 Worker 同网段请求静态数据仍出现异常，再考虑为 `reminder-signals.json` 补 Workers KV
