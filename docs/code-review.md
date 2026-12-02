# 代码审查台账 (Code Review)

> **使用约定**：本文件仅保留**当前待修 Bug**（统一按 `P1 / P2 / P3` 分级）与**最近一轮审查摘要**。
> - 长期重构与架构整理见 [技术债清单](./tech-debt.md)
> - 已修复归档与历史审查记录见 [历史审查归档](./review-archive.md)
> - 已修复并验证通过的 Bug 直接移出本文件并归档留痕，不保留删除线。

---

## 一、当前待修 Bug 概览

_当前无待修 Bug（全部已知缺陷已修复并归档至 [历史审查归档](./review-archive.md)）。_

---

## 二、最近一轮审查摘要

- **2026-12-02（全量代码双人独立审查 + 台账 `#9 / #14–#22 / #24` 清零闭环）**：完成全仓库双人独立只读审查与两阶段修复闭环（第一阶段 3 轮复审：修复全量审查发现的 9 项有效问题及联动 `snapshot-changes.mjs` 时间戳归一化回归；第二阶段 2 轮复审：修复历史台账剩余全部 10 项 `#9 / #14 / #15 / #17–#22 / #24`，连同第一阶段顺带修复的 `#16` 共清零全部 11 项待修 Bug；最终同一份代码两方独立审查者均确认无未解决的有效发现，`npm test` 272/272 与 `git diff --check` 通过），详见 [历史审查归档](./review-archive.md)。

- **2026-12-02（`#25 / #29 / #31` 核实与修复闭环）**：完成修复与三轮双人独立只读复审闭环（两方审查前均未预读 `docs/code-review.md`、`docs/tech-debt.md` 与 `docs/review-archive.md`；第 1 轮检出 `public/index.html` 与 `allocation-dialog.mjs` 中文默认文案与早退重置遗漏，第 2 轮检出新增前端测试隔离问题，第 3 轮基于同一份最终代码两方均回报 `NO_ISSUES_FOUND`），已移入 [历史审查归档](./review-archive.md)。

- **2026-11-19（全项目接手认知成本与文档双人独立只读审查）**：经双人独立评估并落地第一批改动——将 `AGENTS.md`、`COMMIT_GUIDE.md`、`PROJECT_RELEASE.md` 合一为单文件 `AGENTS.md`，删除过期的 `handoff.md`（并将剩余未修项迁入本台账 `#31`）与已归档的 `workflow-schedule-diagnosis.md`，重写 `README.md`、`docs/architecture.md`、`docs/deployment.md`，并完成首批低风险代码止血（斩断 `overlay.mjs` 靠 `setKDTierFactor` 副作用刷新主图、消除首屏 `deployment.json` 重复请求、补齐 CLI 错误日志与隐式契约注释）。架构拆分项已记入 [技术债清单](./tech-debt.md)。
- **2026-11-16（`#23 / #26 / #27 / #28 / #30` 核实与修复闭环）**：两轮双人独立复审通过，已移入 [历史审查归档](./review-archive.md)。
