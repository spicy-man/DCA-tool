# DCA 私有订阅管理

管理 Worker 使用独立域名，入口仅供管理员收藏。公开网站、订阅邮件和用户自助管理页面均不链接此处。

## 开发验证

在隔离的仓库副本中使用 Node 24，进入 reminders/admin，执行 `npm ci --ignore-scripts` 和 `npm test`。测试生成临时 RSA 密钥并模拟 Access 公钥、行情和内存 SQLite，无需真实邮箱、Cloudflare 凭据或 SMTP。仓库根目录的 `npm test` 单独覆盖提醒服务。仅后台依赖 [jose](https://github.com/panva/jose)（MIT，见 [许可](JOSE-LICENSE.txt)）。

## 获准部署后的顺序

1. 备份提醒库，在同一个 D1 上执行上级目录的 schema.sql，核对新增 reminder_events 和 reminder_health，再更新公开提醒 Worker。检查调度心跳和原有订阅。无需修改 Pages。
2. 从 wrangler.example.toml 复制本地 wrangler.toml。确认独立 Worker 名称和 D1 绑定，禁用预览地址，不绑定 SMTP、Telegram 密钥或定时器。ADMIN_ORIGIN 填唯一管理站点的 HTTPS 源，末尾不加斜杠。先保留 ADMIN_WRITES 为 off 且不设 ADMIN_EMAIL，未配置时所有请求均拒绝。
3. 在 Cloudflare Access 保护整个独立主机名及全部路径。仅设一条允许指定管理员完整邮箱的策略，使用可信身份提供方并开启多因素认证。避免 Everyone、Bypass、其他可登录身份提供方和额外路由。将团队签发地址和本应用的 AUD 分别配置为 ACCESS_ISSUER 和 ACCESS_AUD。按 [Access JWT 校验说明](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/) 检查应用令牌。
4. 确认 Access 已拦截匿名访问后，再在后台目录用 `wrangler secret put ADMIN_EMAIL` 录入同一邮箱。Worker 对页面、脚本及 API 都校验主机、签名、签发方、受众、有效期、令牌类型和邮箱。勿把真实邮箱或令牌写进版本库。验收本人可查看、其他账号和匿名用户不可访问、只读时无操作按钮。需要操作权限时才将 ADMIN_WRITES 设为 on。此开关由应用执行，D1 绑定本身具备写权限。
5. 回退时先关闭写入，必要时停用独立 Worker，保留 Access 保护。关闭后台不会撤回已入队的邮件，也不会暂停正式提醒。

## 数据含义

- 首页含左侧导航：总览、订阅列表（默认脱敏，可按方案和状态筛选，管理单条须二次确认后才显示完整邮箱）、未来 30 天发送日历（区分预计、等待行情、已确定，接近 290 额度时预警）、邮件记录、系统状态和操作日志。日历为上限估算，不含验证码和确认邮件占用的额度。
- 总览只统计邮件订阅，显示最近 30 条事件。完整邮箱查询仅在 POST 正文传入，返回脱敏邮箱和近 100 条记录。界面不提供批量导出、金额、验证码、管理密钥或任意地址发信。
- 邮件事件按邮箱摘要和方案类型关联，无法区分同类方案的历史版本。摘要可关联到已知邮箱，仍需保护数据库。每小时清理超过 30 天的记录。上线前的投递无法追溯。SMTP 接收不代表收件箱送达。监控写入故障可能留下记录空缺。
- 补发只入队当前订阅的确认邮件，同一邮箱同类方案 60 秒内最多手动入队一次。正式提醒由原调度自动重试。暂停不撤回确认邮件，取消订阅会删除对应方案及待发回执，已在投递中的邮件可能仍会送达。重置仅清除该邮箱当日申请计数，不清除验证码错误次数、IP 或全站限额。配额按 UTC 日统计，北京时间 08:00 重置。
