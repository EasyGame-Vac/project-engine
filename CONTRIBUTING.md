# Contributing

感谢参与 Project Engine。这个项目优先保证「事实与验收」的正确性，其次才是功能数量。

## 开发环境

```bash
pnpm install
pnpm test        # 领域 / 协议 / API 测试
pnpm typecheck
pnpm build
```

本地运行后端需要 MySQL 8 与 `apps/api/.env`（从 `.env.example` 复制）。前端用 `pnpm dev`，默认 `http://localhost:5173`。

## 提交前

请至少保证：

```bash
pnpm test
pnpm typecheck
```

改动涉及界面时，再跑一次 `pnpm build`。

## 代码约定

- 领域写入只能新增/修改 `packages/core` 的命令，并补不变量测试；不要在 API 或界面里绕过命令层直接改状态。
- 派生数据（进度、阻塞、验收）必须可计算，不要新增可以手填的冗余字段。
- 新增命令要同时更新 `packages/schema` 的 zod 协议、CLI 与文档。
- 错误要 Fail Fast：配置缺失、契约违约在最早能发现的位置明确报错，不要静默跳过。
- 注释与文档使用中文；对外 API、命令名保持英文。

## Commit

沿用 Conventional Commits 风格，例如：

```text
feat(core): 支持按版本过滤可执行事项
fix(cli): 同时增删文档链接时保留新增项
docs: 补充本地开发说明
```

## Pull Request

- 一个 PR 只做一件事，附带动机与验收方式；
- 涉及行为变化时更新对应文档；
- 如果改了领域规则，请说明对既有数据与导出格式的兼容性。
