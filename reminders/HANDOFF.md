# 定投提醒交接

## 2026-12-13 私有后台交接

原 `codex/reminder-admin` 已通过 PR #13（`4791548`）合入 `main`，包含私有管理后台、行情失败具体原因与超时放宽（`507f2e3`），以及首页改版（`c565fb4`，左侧导航、14 天趋势、脱敏可筛选订阅列表、未来 30 天发送日历与额度预警、邮件记录、系统状态与操作日志）。先读根目录 AGENTS.md 和 [后台说明](admin/README.md)。以下旧版验收记录仅供追溯。

### 生产现状

- 已在原 D1 执行 schema.sql，新增 reminder_events 和 reminder_health。迁移前后均为 2 份方案。提醒 Worker 已部署，调度每两分钟运行。已为原单标的 QQQ 补发过一次确认邮件，队列已处理，收件箱未核实。不要重复补发或清理现有订阅。
- 独立管理 Worker 已部署。Cloudflare Access 全路径仅允许指定管理员邮箱，会话 1 小时。Worker 校验签名、签发方、应用受众和邮箱。已验证未登录访问页面、脚本与三个接口都跳转登录，管理员完成邮箱验证码登录并看到总览。ADMIN_WRITES 保持 off。未在线上执行管理写操作。
- 主站不放后台链接。真实配置在本地忽略的 reminders/wrangler.toml 和 reminders/admin/wrangler.toml，管理员邮箱为 Worker secret。不要用示例配置覆盖生产。CLI 当前可管理 Worker 和 D1，Access 策略通过 Cloudflare 控制台配置。

### 待办与用户反馈

1. 用户希望打开首页就看到全部方案、后续投递和异常。当前仅有计数、完整邮箱查询和最近事件。上轮提出左侧导航、总览趋势、默认脱敏可筛选的订阅列表、未来 30 天发送日历和额度预警、邮件记录、系统状态与操作日志。均为待确认设计，未实现。保留按方案管理和二次确认，避免向浏览器下发管理凭证、验证码或金额。区分预计日期、等待行情和已确定的发送任务。
2. 北京时间 08:42 刷新后调度完成时间已更新，行情和恐慌指数仍为“未知”。原因未确定。按 AGENTS.md 先双人独立只读排查。检查 admin/worker.mjs 的 prices()、线上 reminder-signals.json 的响应、超时及结构，与 strategy-delivery.mjs 的 loadFeed() 对照。当前后台将多种失败合并成 null，不能据此判断正式提醒失败。建议各项分别显示状态。
3. 当时发信尝试为 2，历史记录为空。配额计数早于新增日志，历史不会回填。SMTP 接收仅代表发件服务器接收。注意历史按邮箱摘要和方案类型关联，不能精确区分重订前后的版本。
4. 后台路由、查询和界面分别在 admin/worker.mjs、admin/store.mjs、admin/view.mjs。独立 Worker 的测试须在 admin 目录另跑。新一轮开发、开启写入、部署及发版按用户授权分别处理。

### 本轮验证

隔离副本 Node 24 下根目录 npm test 319 项、npm run lint 12 项、npm run build、后台 npm test 4 组和两个 Worker 的 Wrangler dry-run 均通过。用模拟身份和内存数据验证打包后的查询、补发入队及单标的暂停不影响组合。两人独立复审完成。线上只读验收范围见上。

## 早期交接记录

2026-12-12，Brevo 审核被拒后改用 163 SMTP。原验证邮件已送达 Gmail，打开确认链接失败，具体原因未确定。线上已通过 6 位邮件验证码确认旧日期计划，D1 和管理页已核对。

2026-12-13，Pages 行情摘要已发布（源码提交 `7cd5ac9`），策略 Worker 已部署（`086789a9-9f5c-4aad-85bd-df733d57b6d4`）。该轮验收时主站订阅入口关闭，Telegram 选项隐藏。

### 当时配置

- 分支 `codex/subscription-reminders`，先运行 `git status -sb` 保留未提交的修改。Worker 部署与 GitHub Pages 发布相互独立。
- 专用邮箱已开启服务，`FROM_EMAIL` 见[配置示例](wrangler.example.toml)。本地 Wrangler 配置和 Worker 密钥不随 Git 同步。勿记录授权码、验证码、私人邮箱或管理链接。
- Cron 每两分钟运行。升级 v3.3.2 前先执行 schema.sql 补建 confirmations 表。验证码摘要与旧链接凭证分开，错误次数按申请独立限制。
- 在隔离副本用 Node 24 运行 `node --test test/reminders.test.mjs`。自动测试模拟投递。线上另用两条临时 D1 计划验证 12 月 11 日信号，单标的和组合均获 SMTP 接收，管理页查看、暂停、恢复、退订均通过。两条记录已删除，原日期计划保留。此次未经过网页验证码流程，Gmail 收件及渲染待确认。

### 当时验收计划

1. 现有线上 `/reminders` 为日期提醒。保留已有计划，核验到期邮件。不要把测试邮箱或管理链接写进项目。
2. 主站支持单标的、组合策略订阅，默认不上传金额。策略信号需要同版 Worker 和 Pages 发布的 `reminder-signals.json`。主站入口由 [REMINDER_API](../public/js/reminder-config.mjs) 控制，已配置公开 Worker 地址。发布后核验网页订阅和实际收件。
3. 用同一邮箱验收单标的和组合订阅、更新、暂停、恢复、退订，核对盘后邮件与网站计算。详见[配置说明](README.md)。
