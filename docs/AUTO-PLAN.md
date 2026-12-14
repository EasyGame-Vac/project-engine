# 自动开发计划

> 由 SubQ 规划会话生成。任务按 `AUTO.md` 的顺序消费；完成一项后在 `AUTO.md` 勾选。

## T1 风险事项的核心语义与风险视图（已完成）

用 `type='risk'` 复用事项实体，新增 `RiskView` / `openRiskIds`，风险不参与交付进度，关闭风险必须有证据或明确结论。

- 改动：`packages/core/src/types.ts`、`derived.ts`、`commands.ts`、`test/risk.test.ts`
- 验收：`pnpm test`、`pnpm typecheck`、`pnpm build`
- 结果：PR #1 已合并

## T2 概览页风险登记面板

- 动机：在 T1 的 `RiskView` 上，把风险从只读信号变成可操作登记：展示严重度、关联目标与应对措施；用现有 `create_node` 命令登记风险，用 `complete_node` 加结论关闭，目标可一键跳转。
- 改动范围：`apps/web/src/pages/Overview.tsx`（风险面板、登记表单、关闭入口）、`apps/web/src/pages/shared.ts`（严重度选项与风险输入构造）、`apps/web/src/styles.css`（复用并补充 `risk-*` 样式）。
- 验收：`pnpm build:packages && pnpm --filter @project-engine/web build`，并跑完整 `pnpm test` / `typecheck`。
- 风险：依赖 T1 导出的 `RiskView` / `openRiskIds`；前端没有单测，靠类型检查与构建兜底；登记表单需处理空目标、重复提交和命令失败提示；风险事项仍会出现在事项树中，界面文案要说明它不是交付工作项。

## T3 核心汇报快照与周期对比

- 动机：P2 汇报闭环目前只有即时生成文本，没有可留档的快照与周期对比。把汇报生成下沉为 core 的纯函数 `report/v1`：从事实与事件生成快照（进度、完成/进行中/阻塞/未知、未关闭风险与严重缺陷、事件类型计数），并提供上一周期 diff；不引入时间管理。
- 改动范围：`packages/core/src/report.ts`（`buildReportSnapshot` / `diffReportSnapshots` / `ReportSnapshot` / `ReportDiff`）、`packages/core/src/index.ts`（导出）、`packages/core/test/report.test.ts`。
- 验收：`pnpm --filter @project-engine/core typecheck && pnpm vitest run packages/core/test/report.test.ts`，并跑完整 `pnpm test` / `typecheck`。
- 风险：快照一旦留档就要向后兼容，必须带 `schemaVersion` 且只增字段；周期用 revision 区间而不是日期，避免把汇报做成时间管理；固定 `now` 与排序以保证测试确定性。

## T4 汇报页周期留档、对比与 Markdown 导出

- 动机：在 T3 的 `report/v1` 上，把汇报页升级为可留档的周期闭环：输入周期标签保存当前快照，列出历史，与上一周期对比，并导出 Markdown；先覆盖个人使用场景（localStorage），服务端留档另开任务。
- 改动范围：`apps/web/src/pages/Reports.tsx`（保存 / 历史 / 对比 / 导出）、`apps/web/src/lib/report-archive.ts`（localStorage 读写、隐私模式与容量降级、取上一周期）、`apps/web/test/report-archive.test.ts`（用内存 storage 测纯逻辑）、`apps/web/src/styles.css`（档案列表与 diff 样式）。
- 验收：`pnpm build:packages && pnpm vitest run apps/web/test/report-archive.test.ts && pnpm --filter @project-engine/web build`，并跑完整 `pnpm test` / `typecheck`。
- 风险：依赖 T3 的快照类型；localStorage 不跨设备、可能被清空或禁用，失败必须可见而不是静默；只存聚合结果，避免事件全文撑爆配额。
