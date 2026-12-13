# 定投提醒交接

2026-12-12，Brevo 审核被拒后改用 163 SMTP。原验证邮件已送达 Gmail，打开确认链接失败，具体原因未确定。线上已通过 6 位邮件验证码确认旧日期计划，D1 和管理页已核对。

2026-12-13，Pages 行情摘要已发布（源码提交 `7cd5ac9`），策略 Worker 已部署（`086789a9-9f5c-4aad-85bd-df733d57b6d4`）。该轮验收时主站订阅入口关闭，Telegram 选项隐藏。

## 当前配置

- 分支 `codex/subscription-reminders`，先运行 `git status -sb` 保留未提交的修改。Worker 部署与 GitHub Pages 发布相互独立。
- 专用邮箱已开启服务，`FROM_EMAIL` 见[配置示例](wrangler.example.toml)。本地 Wrangler 配置和 Worker 密钥不随 Git 同步。勿记录授权码、验证码、私人邮箱或管理链接。
- Cron 每两分钟运行。升级 v3.3.2 前先执行 schema.sql 补建 confirmations 表。验证码摘要与旧链接凭证分开，错误次数按申请独立限制。
- 在隔离副本用 Node 24 运行 `node --test test/reminders.test.mjs`。自动测试模拟投递。线上另用两条临时 D1 计划验证 12 月 11 日信号，单标的和组合均获 SMTP 接收，管理页查看、暂停、恢复、退订均通过。两条记录已删除，原日期计划保留。此次未经过网页验证码流程，Gmail 收件及渲染待确认。

## 验收

1. 现有线上 `/reminders` 为日期提醒。保留已有计划，核验到期邮件。不要把测试邮箱或管理链接写进项目。
2. 主站支持单标的、组合策略订阅，默认不上传金额。策略信号需要同版 Worker 和 Pages 发布的 `reminder-signals.json`。主站入口由 [REMINDER_API](../public/js/reminder-config.mjs) 控制，已配置公开 Worker 地址。发布后核验网页订阅和实际收件。
3. 用同一邮箱验收单标的和组合订阅、更新、暂停、恢复、退订，核对盘后邮件与网站计算。详见[配置说明](README.md)。
