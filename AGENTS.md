# AGENTS.md

## 协作与只读边界
- **先核实再改，最小改动**：提问、反馈异常或要求 review 时默认只读分析给方案，拿到明确修改授权后再动手；只改必需内容，不顺带重构或改写历史。
- **双人独立 Review**：用户要求查 bug、分析疑难或 review 时，派 2 个独立只读 subagent 各自审查**完整范围**（不拆分、不互通结论），主 agent 核实后汇报位置/触发条件/影响/方案（不自动改代码）；修复后须再经双人独立复审直至无新增有效问题。

## 操作范围（按需执行，不自动追加）
- **普通开发/修复**：仅改代码并验证，不自动 `commit`/`push`/`tag`/`deploy`/升版本。
- **`commit`**：核对差异、按风险验证、逐项暂存授权文件并本地提交（中文标题；发版提交用 `v{VERSION} 简要标题` 无句号 + 空行 + 要点）；不自动 push/tag/deploy/升版本。
- **`push`**：仅推送指定引用，不新建提交或打标；纯文档免部署提交可加 `[skip ci]`。
- **`push tag`**：仅推送指定已有标签，不新建 Release 或推其他分支。
- **`deploy`**：构建并部署确定产物、核验线上结果，不无关提交或打标。
- **`tag` / 完整发版**：改 `package.json` 版本 → 在 `CHANGELOG.md` 顶部写用户可感知更新（`npm run lint` 强校验格式）→ `npm run version:sync` → `npm test` + `npm run build` + `git diff --check` + 核验关键页面与 `/DCA-tool/` → 提交、`v{VERSION}` 打标并推送 `main` 与标签 → 创建 GitHub Release → 跟进 `.github/workflows/pages.yml` 部署并核验线上版本徽标与核心功能（不重复触发同版本部署，不复用旧版本号或强推旧标签）。

## 验证、安全与汇报
- **核验与数据保护**：按风险运行定向测试及 `npm test`、`npm run lint`、`npm run build`、`git diff --check`；测试须用临时隔离目录，运行更新进程时禁删 `public/data/.refresh.lock`。
- **CI 恢复**：Actions 失败时在 `main` 点 **Run workflow**，绝不点历史任务的 **Re-run jobs**。
- **汇报口径**：未运行的检查绝不宣称通过；严格区分 `本地提交 ≠ 远端推送`、`本地标签 ≠ 远端标签`、`构建成功 ≠ 部署成功`。
