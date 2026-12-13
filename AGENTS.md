# AGENTS.md

## 协作与只读边界
- **先核实再改，最小改动**：提问、反馈异常或要求 review 时默认只读分析给方案，拿到明确修改授权后再动手；只改必需内容，不顺带重构或改写历史。
- **按风险分级复审**：普通小 bug 用“先写失败复现测试 → 最小修复 → 跑绿测试”闭环验证。仅在跨模块重构、核心策略计算或用户明确要求深度审查时，派 2 个独立只读 subagent 各自审查完整范围（不拆分、不互通结论），主 agent 核实后汇报位置/触发条件/影响/方案，修复后再复审；单 Agent 环境下可降级为独立分步自审。

## 仓库边界与上下文保护
- **依赖与运行环境**：根目录 `package.json` 保持零第三方依赖且 `Node >= 20`（`npm run lint` 强校验），不得在根目录 `npm install` 装包。`reminders/admin/` 为独立私有后台，单独维护自己的 `package.json`。
- **双部署与数据边界**：主站静态页唯一线上部署入口是 `.github/workflows/pages.yml`（本地 `npm run build` 只生成 `dist/`）；`reminders/` 与 `reminders/admin/` 独立通过 Wrangler 部署。`public/data/` 仅允许追踪内置行情快照，个人自选股数据不得入库。
- **上下文保护**：禁止全文读取 `public/data/*` 与 `CHANGELOG.md`，查结构或历史时只读头部片段或抽样；大文件先搜索定位再局部读取。开发阶段优先跑定向单测，收尾再跑全量 `npm test`。

## 操作范围（按需执行，不自动追加）
- **普通开发/修复**：从最新 `main` 切功能分支改动并验证，不自动 `commit`/`push`/`tag`/`deploy`/升版本；合入 `main` 走 PR，由 `.github/workflows/ci.yml` 跑测通过后再合并。
- **`commit`**：核对差异、按风险验证、逐项暂存授权文件并本地提交（中文标题；发版提交用 `v{VERSION} 简要标题` 无句号 + 空行 + 要点）；不自动 push/tag/deploy/升版本。
- **`push`**：仅推送指定引用，不新建提交或打标；纯文档免部署提交可加 `[skip ci]`。
- **`push tag`**：仅推送指定已有标签，不新建 Release 或推其他分支。
- **`deploy`**：主站线上部署仅通过 `.github/workflows/pages.yml`（合入 `main` 或手动 `Run workflow`）；`reminders/` 与 `reminders/admin/` 通过各自 Wrangler 配置独立部署；核验线上结果，不做无关提交或打标。
- **`tag` / 完整发版**：改 `package.json` 版本 → 在 `CHANGELOG.md` 顶部写用户可感知更新（`npm run lint` 强校验格式）→ `npm run version:sync` → `npm test` + `npm run lint` + `npm run build` + `git diff --check` + 核验关键页面与 `/DCA-tool/` → 通过 PR 合入并确认远端 `main` 落定 → 拉齐最新 `main` 后再打 `v{VERSION}` 标签并推送标签（避免先打本地标签与定时快照提交冲突）→ 创建 GitHub Release → 跟进 `.github/workflows/pages.yml` 部署并核验线上版本徽标与核心功能（不重复触发同版本部署，不复用旧版本号或强推旧标签）。

## 验证、安全与汇报
- **核验与数据保护**：按风险运行定向测试及 `npm test`、`npm run lint`、`npm run build`、`git diff --check`（改动 `reminders/admin/` 时另跑该目录 `npm test`）；测试须用临时隔离目录，运行更新进程时禁删 `public/data/.refresh.lock`。
- **CI 恢复**：Actions 失败时在 `main` 点 **Run workflow**，绝不点历史任务的 **Re-run jobs**。
- **汇报口径**：未运行的检查绝不宣称通过；严格区分 `本地提交 ≠ 远端推送`、`本地标签 ≠ 远端标签`、`构建成功 ≠ 部署成功`。
