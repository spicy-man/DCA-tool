# 定投提醒交接

2026-12-12 暂停在 Brevo 新账户审核。**验证邮件尚未送达，网站订阅入口仍关闭。** 先用免费方案打通邮件，再接 Telegram。云端调度无需个人电脑开机。

## 换电脑继续

在项目根目录运行 `git status -sb`。如果有本地改动，先保留改动并核对分支。工作区干净时运行以下命令。

```sh
git fetch origin
git switch codex/subscription-reminders
git pull --ff-only origin codex/subscription-reminders
```

新对话可直接说「请读 AGENTS.md 和 reminders/HANDOFF.md，先核对当前分支和 Brevo 工单最新回复，再说明下一步。」

此分支已包含邮件优先的界面、渠道配置检查、脱敏日志和测试。无需套用旧补丁。功能尚未合入 main。换电脑看代码或跑模拟测试无需重新部署。密钥和本地 Wrangler 配置不随 Git 同步。

## 从审核结果继续

1. 在 Brevo 帮助中心的 Requests 查找 “Request to activate transactional email sending for DCA Tool”。12 月 12 日 14:03 北京时间已申请人工审核，状态为 Open。已说明预计每月最多 100 封提醒、邮箱确认、退订和人工处理永久退信的方案。尚未接入自动退信同步。
2. 若仍在审核，避免重复申请。若要求自有域名，先确认已验证的 Gmail 能否用于免费方案。若需表单证明，可提供不含个人信息的本地预览，注明入口尚未公开。
3. 若已开通，先确认测试收件人和发送授权。用 QQQ、每月 15 日重试。核对 Brevo 投递日志、收件箱和垃圾箱。确认链接未被改写，在 30 分钟内完成确认，核对 D1 的 pending 和 plans。
4. 验证修改、暂停、恢复、到期投递和退订。验收后再决定是否设置 `REMINDER_API` 并发布网站。回复客服、发信和部署前确认授权。

## 已配置的服务

- GitHub Pages 对应 `SITE_URL`。[网页配置](../public/js/reminder-config.mjs) 中的 `REMINDER_API` 留空。Telegram 选项已隐藏并禁用。
- Cloudflare Worker 已单独部署。`API_URL` 取自 Worker 公开地址。Cron 每两分钟检查一次，纽约时间上午 8 点起发送。暂停开发没有关闭 Cron。
- D1 的绑定名为 `DB`。已核实 plans、pending、limits_daily 三张表存在。无需重新建库。
- Brevo 发件人邮箱已验证。`FROM_EMAIL` 指向该邮箱。`BREVO_KEY` 使用 Worker 加密密钥，权限限于 Transactional email 的 All。
- 两次真实订阅测试均返回 503。第二次 Worker 日志为 `Brevo delivery failed 403 permission_denied activation`。客服确认账户正在审核。

详见[配置说明](README.md)。在隔离副本中用 Node 24 运行 `node --test test/reminders.test.mjs` 可验证模拟流程。真实送达需单独验收。下次暂停时更新日期、验证结果和下一步，勿写入密钥、私人地址或管理链接。
