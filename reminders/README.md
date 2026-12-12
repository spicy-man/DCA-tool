# 每月定投提醒

网页默认关闭订阅入口。启用需要一个 Cloudflare Workers 免费账户和 D1、一个专用 Telegram 机器人、一个已开通事务邮件的 Brevo 账户和验证过的发件人。用户不用注册 DCA 账号。此功能独立于 Pages 的行情和部署工作流。

## 配置

1. 在 [BotFather](https://t.me/BotFather) 创建专用机器人，记录用户名和 token。在 Brevo 验证发件人并创建[事务邮件 API 密钥](https://developers.brevo.com/reference/send-transac-email)。关闭邮件链接跟踪，避免改写确认和管理链接。正式使用前测试实际送达和垃圾箱情况。
2. 在仓库根目录运行以下命令。Wrangler 仅作部署工具，不加入网站依赖。

```sh
cd reminders
cp -n wrangler.example.toml wrangler.toml
npx wrangler@4 login
npx wrangler@4 d1 create dca-reminders
```

3. 填写本地的 `wrangler.toml`。把创建结果中的 UUID 填进 `database_id`。将 `SITE_URL` 设为含路径的实际网站首页，`API_URL` 填 Worker 的 HTTPS 地址且末尾不带斜杠，`BOT_NAME` 不带 @，`FROM_EMAIL` 填已验证的邮箱。保留单个 DB 绑定。只在本地输入密钥，勿写入网页、仓库或聊天记录。
4. 在 Cloudflare 控制台确认仍是免费计划。以下命令会初始化远端数据库并发布 Worker，仅在决定上线时运行。首次部署完成后，在开放网页入口前通过提示分别录入 Bot token、Brevo API 密钥和独立的 Webhook 随机密钥。可用 `openssl rand -hex 32` 生成后者并存进密码管理器。

```sh
npx wrangler@4 d1 execute dca-reminders --remote --file=schema.sql
npx wrangler@4 deploy
npx wrangler@4 secret put BOT_TOKEN
npx wrangler@4 secret put BREVO_KEY
npx wrangler@4 secret put WEBHOOK_SECRET
```

5. 在本地 zsh 用同一组值注册 [Telegram Webhook](https://core.telegram.org/bots/api#setwebhook)。该操作会替换此机器人的原 Webhook。检查返回的 ok 为 true。

```zsh
read "API_URL?Worker HTTPS 地址（无尾斜杠） "
read -s "BOT_TOKEN?Bot token "
read -s "WEBHOOK_SECRET?Webhook 随机密钥 "
curl --silent --show-error --fail-with-body --config - <<EOF_WEBHOOK
url = "https://api.telegram.org/bot${BOT_TOKEN}/setWebhook"
data-urlencode = "url=${API_URL}/telegram"
data-urlencode = "secret_token=${WEBHOOK_SECRET}"
data-urlencode = "allowed_updates=[\"message\"]"
EOF_WEBHOOK
unset BOT_TOKEN WEBHOOK_SECRET API_URL
```

6. 将 [reminder-config.mjs](../public/js/reminder-config.mjs) 的 `REMINDER_API` 设为相同的 Worker 公开地址。按项目正常流程构建发布网站。仅匹配 `SITE_URL` 的来源可以在浏览器中提交订阅。此限制不能替代限流。
7. 用自己的邮箱和机器人私聊验收。邮件链接打开后还需按确认，机器人需点击 Start。两种链接均在 30 分钟后过期。核验修改、暂停、恢复、实际到期日投递和退订。TG 也支持 /manage 和 /stop。关闭网页入口不会停止已有推送，停止发送需另行停用 Worker 的 Cron Trigger。

## 数据和发送规则

- 每个收件地址或私聊各有一个独立计划。确认新计划会替换相应渠道的旧计划，旧管理链接随即失效。管理链接相当于密码，不要转发。丢失时可重新订阅。TG 只应点击本人生成的绑定链接。
- 保存收件地址或聊天 ID、标的、日期、语言和投递状态。多个内置美股标的共用一个日期，合成一条消息。金额、仓位、交易记录均不上传。退订删除该计划。过期验证记录和短期限流记录每小时清理。服务商另有自己的留存规则。
- 每两分钟检查一次，纽约时间上午 8 点起发送。短月按月末，休市按项目美股日历顺延。只提醒计划到期，不代表策略已确认或成交。同一天合并提醒。积压只补发一次，恢复订阅从恢复当天重新计算。
- 每批每个渠道最多 4 条。失败 30 分钟后可重试。持续失败的收件人需要运营者排查。外部平台已收下消息、成功状态尚未落库时若进程中断，仍有重复投递的可能。暂停、修改或取消不能撤回已经发出的请求。
- UTC 自然日内最多尝试发送 290 封邮件，含最多 100 封验证邮件。第 250 封在 Worker 日志告警。每邮箱每天最多 3 次验证申请，每 IP 每小时最多 12 次渠道申请。建议专用 Brevo 账户，服务商实际限额和重置时间以其控制台为准。达到上限可能延迟，不能承诺准点送达。关注 D1 和 Workers 免费额度以及公开接口滥用情况。
- 在仓库根目录用 Node 24 运行 `node --test test/reminders.test.mjs`。使用内存 SQLite 和模拟发送，不连接生产服务。缺少 node:sqlite 的旧版 Node 会跳过集成用例。
