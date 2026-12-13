# 定投提醒

网页通过 `REMINDER_API` 启用订阅入口，留空即可关闭。启用需要一个 Cloudflare Workers 免费账户和 D1、一个开启 SMTP 的专用 163 邮箱。Telegram 渠道另需专用机器人。用户不用注册 DCA 账号。日期提醒独立运行，策略提醒依赖主站构建发布的公开行情摘要。

## 配置

1. 在 163 邮箱设置开启 IMAP/SMTP，生成客户端授权码。Worker 通过 TLS 连接 `smtp.163.com:465`。正式使用前测试实际送达和垃圾箱情况。若启用 Telegram，在 [BotFather](https://t.me/BotFather) 创建专用机器人，记录用户名和 token。已有 D1 的环境跳过建库。升级到 v3.3.2 时，在部署 Worker 前执行一次 schema.sql，补建 confirmations 表。
2. 在仓库根目录运行以下命令。Wrangler 仅作部署工具，不加入网站依赖。

```sh
cd reminders
cp -n wrangler.example.toml wrangler.toml
npx wrangler@4 login
npx wrangler@4 d1 create dca-reminders
```

3. 填写本地的 `wrangler.toml`。把创建结果中的 UUID 填进 `database_id`。将 `SITE_URL` 设为含路径的实际网站首页，`API_URL` 填 Worker 的 HTTPS 地址且末尾不带斜杠，`BOT_NAME` 不带 @，`FROM_EMAIL` 填与授权码对应的完整 163 邮箱地址。保留单个 DB 绑定。只在本地输入密钥，勿写入网页、仓库或聊天记录。
4. 在 Cloudflare 控制台确认仍是免费计划。以下命令会初始化远端数据库并发布 Worker，仅在决定上线时运行。首次部署完成后，在开放网页入口前通过提示录入邮箱授权码。仅启用 Telegram 时才需额外录入 Bot token 和独立的 Webhook 随机密钥。可用 `openssl rand -hex 32` 生成后者并存进密码管理器。

```sh
npx wrangler@4 d1 execute dca-reminders --remote --file=schema.sql
npx wrangler@4 deploy
npx wrangler@4 secret put SMTP_AUTH_CODE
# 以下两项仅用于 Telegram
npx wrangler@4 secret put BOT_TOKEN
npx wrangler@4 secret put WEBHOOK_SECRET
```

5. 若启用 Telegram，在本地 zsh 用同一组值注册 [Telegram Webhook](https://core.telegram.org/bots/api#setwebhook)。该操作会替换此机器人的原 Webhook。检查返回的 ok 为 true。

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

6. 可先访问 Worker 的 `/reminders` 独立页面验收邮箱验证码。先核对新 Worker、D1 和 Pages 构建的 `reminder-signals.json`。决定开放主站入口后，将 [reminder-config.mjs](../public/js/reminder-config.mjs) 的 `REMINDER_API` 设为相同的 Worker 公开地址。按项目正常流程构建发布网站。浏览器请求仅接受 `SITE_URL` 和 `API_URL` 的来源。此限制不能替代限流。
7. 用自己的邮箱和机器人私聊验收。在订阅页面输入邮件中的 6 位验证码并确认，机器人需点击 Start。验证码和机器人链接均在 30 分钟后过期。每次申请最多尝试 5 次验证码，同一标签页可在会话存储可用时恢复申请，浏览器不保存验证码。确认成功后请保管私密管理链接。核验修改、暂停、恢复、实际到期日投递和退订。TG 也支持 /manage 和 /stop。关闭网页入口不会停止已有推送，停止发送需另行停用 Worker 的 Cron Trigger。

## 数据和发送规则

- 主站单标的和组合弹窗直接读取当前表单，不用再次输入参数。仅支持内置美股标的，组合忽略零配比。组合当前编辑值无需先应用到本机。按下发送验证码即提交本次方案，输入验证码成功后生效。本机继续修改不会自动改云端，重新订阅同一范围即可更新。
- 每邮箱可独立拥有每个标的一份单标的策略、一个组合、一份原有日期提醒。D1 中用 `email:标的`、`email:portfolio` 区分策略，symbols 存放校验后的方案 JSON，原有 email 和 telegram 的数组格式保持不变。确认只替换本范围的方案和管理密钥。退订仅删除对应计划。管理链接等同密码，勿转发。
- 保存邮箱、日期、语言、策略、分档系数、恐慌阈值、各标的权重及加投倍数和投递状态。默认不上传金额，只有主动勾选时才保存基础总额并在邮件中显示金额。仓位和交易记录始终不上传。未验证的申请 30 分钟后过期，每小时清理。邮箱服务商另有留存规则。
- Pages 构建用内置标的的主站算法生成最近 90 个交易日的定投日、加权 K、回撤和公开指数历史，不写入订阅数据。Worker 只在相关收盘行情齐备后计算，指数取盘后已核验序列。指数已有后续日期但中间缺一天时，只判断缺失日的月度信号。超出行情窗口的旧进度从最近收盘恢复。行情迟到会延迟邮件。
- Cron 每两分钟检查。策略按信号日汇总，月度和额外加投分列，额外加投可单独触发，回升至阈值加 5 后才重新允许触发。邮件预计执行日为下一交易日，不自动下单。旧日期提醒保持纽约时间 8 点起发送，仅提醒计划到期。两类提醒并存时可能分别收到邮件。
- 验证订阅或更新邮件方案后，Worker 会立即尝试发送确认邮件。策略预览采用所有标的都有行情的最近收盘日，行情不可用时仅列出已保存的参数。确认邮件使用独立队列，失败后每隔至少 5 分钟重试，共尝试 3 次，不改变正式提醒进度。
- 每批每个渠道最多 4 条。失败 30 分钟后可重试。持续失败的收件人需要运营者排查。外部平台已收下消息、成功状态尚未落库时若进程中断，仍有重复投递的可能。暂停、修改或取消不能撤回已经发出的请求。
- UTC 自然日内最多尝试发送 290 封邮件，含最多 100 封验证邮件。第 250 封在 Worker 日志告警。每邮箱每天最多 3 次验证申请（发送失败也计入），每 IP 每小时最多 12 次渠道申请。这些是应用层限制，163 实际额度和风控可能更严格。达到上限可能延迟，不能承诺准点送达。关注 D1 和 Workers 免费额度以及公开接口滥用情况。
- 在仓库根目录用 Node 24 运行 `node --test test/reminders.test.mjs`。使用内存 SQLite 和模拟发送，不连接生产服务。缺少 node:sqlite 的旧版 Node 会跳过集成用例。

## 私有订阅管理

[独立管理 Worker 的开发和验收说明](admin/README.md)。主站与公开提醒接口不提供管理入口。升级前需执行幂等的 schema.sql 补建历史和调度状态表。定时任务每轮最多领取两封待重试或手动补发的确认邮件，首次验证成功仍立即尝试发送。
