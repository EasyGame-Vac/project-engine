# Project Engine

> 一个面向 AI 协作的项目推进工具：**目标树 + 依赖图 + 验收事实 + 事件流**。
>
> 它不只记录项目，而是回答三个问题：**下一步做什么、什么卡住了、做完没有。**

[![CI](https://github.com/EasyGame-Vac/project-engine/actions/workflows/ci.yml/badge.svg)](https://github.com/EasyGame-Vac/project-engine/actions/workflows/ci.yml)

> **在线 Demo**：<http://110.40.204.165/hub/>  
> 演示账号：`demo` / `demo123456`（数据为示例项目，可自由查看）

Project Engine 是一个自托管的研发中台。它把「方向、下一步、完成标准、历史」变成 AI 必须面对的硬事实，让 Agent 在受约束的轨道上推进，而不是自由发挥。

**English**: Project Engine is a self-hosted, AI-friendly project advancement tool. It combines a goal tree, dependency graph, acceptance criteria with evidence gates, and an append-only event stream. Humans use the web UI; agents use the `rdhub` CLI. The same command layer enforces invariants for both.

## 为什么

AI 的天然倾向是「能跑就继续跑」——沿着自己找到的方向推进，最后做出一套看起来完整、实则偏离需求的东西。

这个工具的首要价值不是帮人做表格，而是：

- 每次开工先读目标树和现状，只能做依赖允许的可执行节点；
- 完成必须过验收并提交证据，不能自我声明；
- 所有写入生成事件，能回答「怎么走到这的」；
- 进度由子节点加权聚合，未知不会被悄悄算成 0。

## 核心能力

- **目标树**：项目 → 版本 → 系统 → 事项，容器进度按权重聚合；
- **依赖与阻塞**：阻塞由前置计算，前置完成自动解除，并给出可执行清单；
- **验收门禁**：`complete` 要求处于 `review`、必要验收条件全部 `met`、必要子目标完成，且验收前必须有证据；
- **验收检查**：`check` 在本地执行命令并把命令、退出码与输出尾部记为事实；必要条件的检查失败或过期会阻断完成，没有检查时保持原行为；
- **作业单与结果回收**：`assignment/v1` 组合开工 / 工作 / 验证 / 收工投影并给出提交合同；`submission/v1` 只把结果编译成一条提案，批准与应用仍由人完成；
- **完成契约**：人把完成前必须满足的标准记在版本上，完成时在验收之后检查（版本还要先有 ship 裁决）；策略满足不是验收通过，未知不算满足；
- **授权与代批**：人记录项目级有界授权（固定授权码、单提案命令上限、累计批准上限）；Agent 的提案只在授权白名单内自动批准，台账可见预算与历史，撤销记录空授权；
- **提案审批**：计划先记录为提案事实，批准只授权这份具体命令集、不执行；应用按 `planId` 一次性落库，Agent 的不可逆命令必须引用已批准提案；
- **事件流**：每次写入记录 actor、原因与时间，可审计、可复盘；
- **版本 / 目标 / 事项 / 系统**：版本管理目标，事项可关联多个系统；
- **Web 界面**：概览、目标、版本、事项、系统、依赖、缺陷、汇报、文档等页面；
- **`rdhub` CLI**：给人、脚本和 Agent 使用，JSON 输出、稳定退出码、乐观锁；
- **多项目与成员**：owner / editor / viewer 角色，Cookie 会话与 Bearer Token 两种身份。

## 快速开始

要求：Node.js ≥ 22.9、pnpm ≥ 10、MySQL 8。

```bash
git clone https://github.com/EasyGame-Vac/project-engine.git
cd project-engine
pnpm install

# 1. 配置后端
cp apps/api/.env.example apps/api/.env
# 编辑 apps/api/.env，至少填写 DATABASE_URL 和 API_TOKEN
# 例：mysql://project_engine:password@127.0.0.1:3306/project_engine

# 2. 建表
pnpm --filter @project-engine/api prisma:migrate

# 3. 启动后端（读取 apps/api/.env）
pnpm --filter @project-engine/api start

# 4. 另开一个终端启动前端
pnpm dev
# 打开 http://localhost:5173
```

首次启动后使用 `ADMIN_USERNAME` / `ADMIN_PASSWORD` 登录；数据库为空时会引导创建第一个项目。

也可以直接把前端构建产物交给任意静态服务器，把 `/api` 反向代理到后端 `8091` 端口。

## rdhub CLI

```bash
pnpm --filter @project-engine/cli build

export RDHUB_TOKEN=<API_TOKEN>
export RDHUB_API_URL=http://127.0.0.1:8091

node packages/cli/bin/rdhub.mjs projects
node packages/cli/bin/rdhub.mjs tree
node packages/cli/bin/rdhub.mjs next --json --limit 10
node packages/cli/bin/rdhub.mjs intake "V0.2 提案审批 登录功能" --json
node packages/cli/bin/rdhub.mjs memory --status active
node packages/cli/bin/rdhub.mjs memory add "先完成 V0.2 记忆闭环" --kind decision --scope project
node packages/cli/bin/rdhub.mjs memory retract <结论 id> --reason "结论已过时"
node packages/cli/bin/rdhub.mjs handoff --version <版本> --limit 5
node packages/cli/bin/rdhub.mjs delivery <版本>
node packages/cli/bin/rdhub.mjs delivery record <版本> ship --reason "验收通过"
node packages/cli/bin/rdhub.mjs proof <版本>
node packages/cli/bin/rdhub.mjs findings --status open
node packages/cli/bin/rdhub.mjs finding resolve <findingId> --resolution fixed --reason "已补充反例验证"
node packages/cli/bin/rdhub.mjs inquiries --status open
node packages/cli/bin/rdhub.mjs inquiry ask "登录用 Cookie 还是 Token？" --option "Cookie 会话" --option "Bearer Token" --recommend 1 --blocking
node packages/cli/bin/rdhub.mjs inquiry answer <问询 id> --option 1 --reason "与现有鉴权保持一致"
node packages/cli/bin/rdhub.mjs risk dispose <风险> mitigate --reason "准备降级方案" --review-at 2026-12-31
node packages/cli/bin/rdhub.mjs risk dispositions --risk <风险>
node packages/cli/bin/rdhub.mjs reality <版本>
node packages/cli/bin/rdhub.mjs reality declare <事项> --path packages/core/src --reason "核心代码"
node packages/cli/bin/rdhub.mjs reality git <版本> --from <rev> --out changes.json
node packages/cli/bin/rdhub.mjs reality context <版本> --limit 5
node packages/cli/bin/rdhub.mjs reality propose --from reality-draft.json
node packages/cli/bin/rdhub.mjs work assign <事项> --json > assignment.json
node packages/cli/bin/rdhub.mjs work submit <事项> --from result.json
node packages/cli/bin/rdhub.mjs round start <事项> --intent "排查登录失败" --reason "用户反馈"
node packages/cli/bin/rdhub.mjs round open <事项> --intent "排查登录失败" --reason "用户反馈"
node packages/cli/bin/rdhub.mjs round show <事项> --json
node packages/cli/bin/rdhub.mjs round finish <事项> --from result.json --summary "登录已修复" --reason "已验证"
node packages/cli/bin/rdhub.mjs round close <事项> --summary "登录已修复" --reason "已验证"
node packages/cli/bin/rdhub.mjs case
node packages/cli/bin/rdhub.mjs case <提案> --narrative narrative.json
node packages/cli/bin/rdhub.mjs case apply [<目标>] --option <key> [--reason <原因>] [--yes] [--dry-run]
node packages/cli/bin/rdhub.mjs policy <版本>
node packages/cli/bin/rdhub.mjs policy record <版本> --require require_check --reason "本版本完成标准"
node packages/cli/bin/rdhub.mjs show <节点>
node packages/cli/bin/rdhub.mjs status <节点> in_progress
node packages/cli/bin/rdhub.mjs progress <叶节点> 60
node packages/cli/bin/rdhub.mjs evidence <节点> --uri <链接> --description "说明"
node packages/cli/bin/rdhub.mjs check <节点> --criterion <条件 id> -- pnpm test
node packages/cli/bin/rdhub.mjs witness <节点>
node packages/cli/bin/rdhub.mjs witness bind <节点> --criterion <条件 id> -- pnpm test
node packages/cli/bin/rdhub.mjs witness run <节点> --criterion <条件 id>
node packages/cli/bin/rdhub.mjs status <节点> review
node packages/cli/bin/rdhub.mjs complete <节点> --reason "验收通过"
```

### 提案：先记录，再批准，最后应用

```bash
# 1. 写一份待批准的计划；commands 为 1–49 条，可选 expectedRevision / planId / reason
cat > proposal.json <<'JSON'
{
  "commands": [
    {
      "type": "set_project_direction",
      "expectation": "先完成 V0.2 的提案审批闭环",
      "reason": "示例计划"
    }
  ],
  "reason": "记录一条可批准的计划"
}
JSON

# 2. 先审查：--intent 只做意图覆盖提示，不改变命令合法性
node packages/cli/bin/rdhub.mjs plan check proposal.json --intent "提案审批闭环"

# 3. 记录提案：本地先预演，有 blocking 审查项时不落库；--id 便于后续复制命令
node packages/cli/bin/rdhub.mjs plan propose proposal.json \
  --id demo-proposal --reason "记录一条可批准的计划" --intent "提案审批闭环"

# 4. 查看提案，然后批准或驳回（批准只写 plan.approved，不执行命令）
node packages/cli/bin/rdhub.mjs plan proposals
node packages/cli/bin/rdhub.mjs plan approve demo-proposal --reason "同意"
# 驳回用：plan reject demo-proposal --reason "风险过高"

# 5. 应用已批准且未应用的提案；整批原子，--dry-run 只预演
node packages/cli/bin/rdhub.mjs plan apply demo-proposal --dry-run
node packages/cli/bin/rdhub.mjs plan apply demo-proposal
```

提案是**事实记录**，不是执行证明；批准授权的是提案里的那份命令集，不是无限权限。
`planId` 同一项目只能应用一次，重复应用会在执行任何命令前被拒绝。命令细节见
`pnpm rdhub --help`，协议口径见 [实现决策](docs/实现决策.md) §26、§27。

节点可以用 **id / 唯一名称 / 路径** 引用；重名会返回 `AMBIGUOUS_NODE` 和候选路径。完整命令见 `pnpm rdhub --help` 或 `packages/cli`。

`check` 在本地执行 `--` 后的命令，记录退出码与输出尾部（默认最多 2000 字符，`--no-output` 可关闭）；检查失败也会记录。它是检查事实，不是服务端的执行证明。

### 见证：可执行主张，不是正确性证明

```bash
# 绑定见证：只追加 criterion.witness_set，不执行命令；清除 = command 为 null 的同一命令（Web 表单提供清除）
node packages/cli/bin/rdhub.mjs witness bind <事项> --criterion <条件 id> -- pnpm test
# 读回：每条件的最新绑定与最近一条同命令检查（只读）
node packages/cli/bin/rdhub.mjs witness <事项>
# 显式执行：在本地依次运行已绑定命令，并经 record_check 记录退出码 / 输出尾部 / 耗时
node packages/cli/bin/rdhub.mjs witness run <事项> --criterion <条件 id>
```

必要验收条件**显式绑定**见证后，完成门禁追加一条约束：最近一条与绑定命令相同的检查必须存在、未过期，且退出码等于期望退出码。边界必须说清：

- **见证是可执行主张，不是正确性证明**：它只说明「这条命令在本地跑过、得到某个退出码」，不判断代码是否正确，也不证明条件语义真的被覆盖。
- **通过不等于条件 met**：见证不写 `met`、不替代证据，也不替代独立审查或交付裁决；完成仍要过原有验收门禁（版本还要 ship 裁决）。
- **命令只在本地 CLI 执行，不是沙箱**：服务端与 Web 不执行命令，只接收 `record_check` 事实；没有隔离、签名或服务端复核，信任不超过提交者的权限与诚实度。
- **绑定可清除、可审计**：每次绑定 / 清除都追加带 `from` 的事件，历史保留；清除后门禁约束随之消失。
- **改动后过期是保守提示**：检查之后同一事项又有改动、重开或条件重置时，旧结论标为过期并按「未运行」处理；它只按事件先后判断，不判断改动是否真的影响该条件，也不保证没有事件就等于代码没变。
- **没有绑定就没有行为变化**：未绑定条件的检查口径与完成门禁完全不变。

协议口径见 [实现决策](docs/实现决策.md) §57。

### 版本草案：先拉上下文，再检查，最后落地

```bash
# 0. 拉取 AI 拆解上下文（只读）：版本 / 子句 / 预期 / 已确认 Q&A / 记忆 / 未答问询 /
#    现有树 / 空骨架 / 拆解规则与输出合同；默认文本摘要，--json 输出完整 JSON，--out 写文件
node packages/cli/bin/rdhub.mjs draft context <版本>
node packages/cli/bin/rdhub.mjs draft context <版本> --json --out context.json

# 1. 把现有版本导出成可编辑草案（只读，默认 stdout；--out 写文件）
node packages/cli/bin/rdhub.mjs draft export <版本> --out draft.json

# 2. 校验结构与引用（含命令上限）；有 blocking 时退出码 1
node packages/cli/bin/rdhub.mjs draft check draft.json

# 3. 对比草案与现状：新增 / 漂移 / 缺失（缺失只报告，不删除）
node packages/cli/bin/rdhub.mjs draft diff draft.json

# 4. 预演后落地：结构 → 接线两个阶段；已有 draftKey 时改为增量补差
node packages/cli/bin/rdhub.mjs draft apply draft.json --dry-run
node packages/cli/bin/rdhub.mjs draft apply draft.json
```

`draft context` 只提供输入：上下文、现有树与一个合法空骨架，**不会自动生成目标或事项，也不调用 LLM**；
拆解仍由人或 Agent 完成，再写入草案文件。草案支持两个可选注解：

- `baseRevision`：`draft export` 与 `draft context` 骨架写入当前项目 revision；`draft check` 在它与当前
  revision 不一致时给 `stale_base` warning（不阻断，`draft apply` 仍按 `expectedRevision` 防并发覆盖）。
- 目标的 `serves`：声明该目标服务哪些版本子句 key（有对账时为对账子句，没有对账时为 `delivery`）。
  `draft check` 对未知子句、没有声明 `serves` 的目标、没有被任何目标服务的子句给
  `unknown_clause / goal_without_clause / clause_unserved` warning。**声明是待复核映射，不是覆盖证明**：
  它不进入落地命令，也不改变 `draft diff` 的结果。

草案只编译现有命令，不替代验收门禁；两阶段不是原子的，失败时按「已落地 / 未落地阶段」报告，
修好后重跑即可。协议口径见 [实现决策](docs/实现决策.md) §31、§41。

### 承诺答辩：从承诺反面提问，问题进入问询

```bash
# 1. 读上下文（只读）：版本承诺 / 预期修订 / 目标与事项 / 对账子句与范围决定 /
#    已确认与未确认 Q&A / 有效记忆 / 未答问询 / 当前发现与启发式提示 / 草案合同
node packages/cli/bin/rdhub.mjs promise review <版本>
node packages/cli/bin/rdhub.mjs promise review <版本> --json

# 2. 写 promise-draft/v1：每条 issue 会编译成一条版本问询；claim / question 必填，
#    options 1–5 条（label 唯一），recommendationIndex 为 0 基下标，blocking 缺省 false
cat > promise-draft.json <<'JSON'
{
  "schemaVersion": "promise-draft/v1",
  "versionId": "<版本>",
  "reason": "从反面复核版本承诺",
  "intent": "把承诺疑问落成可回答的问题",
  "issues": [
    {
      "kind": "promise",
      "claim": "承诺里的「闭环」可能指两种范围",
      "question": "这一版的闭环是否包含所有问询回答？",
      "options": [
        { "label": "包含", "tradeoff": "范围更大" },
        { "label": "不包含", "tradeoff": "范围更小" }
      ],
      "recommendationIndex": 1,
      "blocking": true
    }
  ]
}
JSON

# 3. 预演：结构 + 引用时效 / 归属 + 命令层预演；不落库
node packages/cli/bin/rdhub.mjs promise propose --from promise-draft.json --dry-run

# 4. 成案：只写一条 record_proposal，内嵌的 record_inquiry 不执行
node packages/cli/bin/rdhub.mjs promise propose --from promise-draft.json

# 5. 人批准并应用：应用后才追加 inquiry.recorded
node packages/cli/bin/rdhub.mjs plan approve <提案 id> --reason "同意提出这些问题"
node packages/cli/bin/rdhub.mjs plan apply <提案 id>

# 6. 读回与回答：回答只追加 inquiry.answered，不改事项状态或验收条件
node packages/cli/bin/rdhub.mjs inquiries --status open
node packages/cli/bin/rdhub.mjs inquiry answer <问询 id> --option 1 --reason "确认范围"
```

`promise review` 只组合既有投影，不重算规则；`hints` 全部标注 `heuristic: true`，只是注意力，
不是结论。草案只校验结构与引用（同一 `kind` 重复引用会拒绝，blocking issue 最多 5 条），领域语义
交给命令层预演。**问题是输入，不是结论；草案不是裁决；提案不是执行；回答不替代验收门禁**：
`promise propose` 只写提案，批准只授权这份命令集，应用后才追加 `inquiry.recorded`；回答只追加
`inquiry.answered`，不改变事项状态、验收条件、证据或进度，也不证明需求已被验证。
MCP 对应工具为 `promise_review`（只读）与 `propose_promise`（只写提案，不批准、不应用）。
协议口径见 [实现决策](docs/实现决策.md) §44。

### 独立审查：先看包，再记结论

```bash
# 1. 审查包只读：契约、条件与证据、检查、未决问题、最新结论与历史
node packages/cli/bin/rdhub.mjs review <事项>

# 2. 记录结论：只追加 review.recorded，不改事项状态或字段
node packages/cli/bin/rdhub.mjs review record <事项> --verdict approve --reason "验收通过"
node packages/cli/bin/rdhub.mjs review record <事项> --verdict reject --reason "证据不足" \
  --finding "必须能登录:fail:evidence:缺少登录验证证据" \
  --finding "接口回归:fail:drift:实现与证据不一致" \
  --finding "性能检查:concern:check:只跑过单元测试"
```

`--finding <条件 id|描述>:<pass|fail|blocked|concern>[:<kind>:<说明>]` 的 `kind` 可选
`evidence | check | counterexample | drift | other`（缺省 `other`）：`evidence` 表示证据不足 / 不符，
`check` 表示检查不足 / 失败 / 过期，`counterexample` 表示存在反例，`drift` 表示实现或证据漂移。
旧格式 `<条件>:<status>[:说明]` 继续可用，`kind` 记为 `other`。Web 审查表单还支持为发现选择目标
`evidenceId`（必须属于该条件）与 `changeId`（必须属于该事项）；悬空引用展示为未知。

#### 可证伪性提示（启发式）

`rdhub review <事项>` 的审查包包含只读的「可证伪性」分节（Web 审查面板同源），对每条必要验收条件给出
证据摘要、最新检查、最近改动 / 最近审查 revision 与提示码：`no_check`、`check_failed`、`check_stale`、
`change_after_review`、`no_review_with_change`、`evidence_before_change`。记录审查时还会写入独立性快照
`independence`（`self | independent | unknown`，依据该事项最近一条完成性事件的操作者）与
`basisEventId / basisActorId`。

**提示是启发式的，不是审查结论；结论仍由审查承担。** 可证伪性提示、finding 类型 / 目标和独立性快照
不替代验收门禁，不改变 `work close` 的既有规则（当前有效的 `reject` 才阻断 `accept`），
也不改变版本 `ship` 裁决；自审与审查后改动只作为 warning 提醒。

无审查不阻断；当前有效的 reject 会让 `work close --verdict accept` 返回 `REVIEW_REJECTED`，
但审查本身不替代验收门禁：`approve` 也不会让未满足的验收条件通过。协议口径见
[实现决策](docs/实现决策.md) §32、§34。

#### 发现处置：处置是事实，不是完成事项

```bash
# 1. 读回发现：默认全部，--status open 只看未处置
node packages/cli/bin/rdhub.mjs findings --status open
node packages/cli/bin/rdhub.mjs findings --item <事项> --json

# 2. 记录处置：只追加 finding.resolved，不改事项状态或验收条件
node packages/cli/bin/rdhub.mjs finding resolve <findingId> --resolution fixed --reason "已补充反例验证"
```

`--resolution` 固定为 `fixed | accepted | deferred | invalid`。处置不等于事项完成：事项仍要按验收门禁
完成；`delivery/v1` 对已完成事项的未处置 `fail / blocked / counterexample` 发现只给
`completed_item_open_finding` warning，处置后消失，不改变 blocking 或版本 `ship` 裁决。
协议口径见 [实现决策](docs/实现决策.md) §35。

### 判断回合：AI 成案，人裁决

```bash
# 1. 读判断请求（只读）：review 事项逐条给出必要条件的证据 / 检查 / 最近改动 / 历史发现 / 可证伪提示；
#    非 review 明确返回 decision:null 与原因，不伪造请求
node packages/cli/bin/rdhub.mjs judge <事项>
node packages/cli/bin/rdhub.mjs judge <事项> --json

# 2. 预审草案落成提案：只写 record_proposal（内含 record_review），不执行审查
cat > review-draft.json <<'JSON'
{
  "verdict": "reject",
  "reason": "报告没有覆盖边界",
  "findings": [
    { "criterionId": "<条件 id>", "status": "fail", "kind": "evidence", "note": "缺少边界用例" }
  ],
  "intent": "预审：补齐边界证据"
}
JSON
node packages/cli/bin/rdhub.mjs judge propose <事项> --from review-draft.json --dry-run
node packages/cli/bin/rdhub.mjs judge propose <事项> --from review-draft.json

# 3. 人批准并应用：应用后才追加 review.recorded；Web 预审面板的「接受」= 批准 + 应用
node packages/cli/bin/rdhub.mjs plan approve <提案> --reason "同意记录这次预审"
node packages/cli/bin/rdhub.mjs plan apply <提案>

# 4. 版本交付判断：blocking / warning、ship 状态与 allowed 的 ship / hold（只读）
node packages/cli/bin/rdhub.mjs judge delivery <版本>

# 5. 交付裁决草案同理：{"decision":"ship|hold","reason":"..."} → 提案 → 批准 → 应用
node packages/cli/bin/rdhub.mjs judge delivery propose <版本> --from delivery-draft.json
```

`judgment/v1` 只组合既有投影（开工包、审查包、发现、交付审查、对账、范围、记忆），不新增表或事件：
事项判断字段是 `item / decision / reason / sources`，版本判断用 `targetKind: "version"` 判别并给出
`delivery / alignment / scope / memory / inquiries / ship / allowed`。MCP 对应工具为 `judge_item`、
`judge_delivery`（只读）与 `propose_review`（只写提案）。

**边界**：AI 成案不是结论，人裁决才是事实。判断包不阻断任何命令，也不替代验收、审查或交付裁决；
提案只是事实，批准只授权这份命令集，应用后才产生审查 / 裁决事件。`hold` 不会自动解除。
协议口径见 [实现决策](docs/实现决策.md) §42。

### 记忆维护：复核 → 草案 → 提案 → 人批准 / 应用

```bash
# 1. 只读复核：事件窗口、有效结论、开放假设、计数 / 截断、启发式提示与草案合同
node packages/cli/bin/rdhub.mjs memory review --since 0 --limit 50
node packages/cli/bin/rdhub.mjs memory review --version <版本> --json

# 2. 记录一条待审查假设（走命令层）
node packages/cli/bin/rdhub.mjs memory add "会话可以复用" --kind assumption --scope project --reason "暂定"

# 3. 写 memory-draft/v1：operations 只允许 record_conclusion / retract_conclusion /
#    record_assumption_review；每操作 evidence 必须是 1~20 个现有 eventId
cat > memory-draft.json <<'JSON'
{
  "schemaVersion": "memory-draft/v1",
  "reason": "整理登录记忆",
  "operations": [
    {
      "type": "record_assumption_review",
      "conclusionId": "<假设 id>",
      "status": "confirmed",
      "reason": "实现验证可复用",
      "evidence": ["<eventId>"]
    }
  ]
}
JSON

# 4. 预演：结构 + eventId 引用 + 命令层预演，不落库
node packages/cli/bin/rdhub.mjs memory propose --from memory-draft.json --dry-run

# 5. 成案：只写一条 record_proposal，不批准、不应用
node packages/cli/bin/rdhub.mjs memory propose --from memory-draft.json

# 6. 人裁决：批准只授权，应用后才追加记忆事件
node packages/cli/bin/rdhub.mjs plan approve <提案> --reason "同意这组记忆维护"
node packages/cli/bin/rdhub.mjs plan apply <提案>

# 7. 读回
node packages/cli/bin/rdhub.mjs assumptions
node packages/cli/bin/rdhub.mjs memory --status all
```

`memory review` 是只读投影：`--since` 只过滤事件窗口，`--version` 只过滤结论与假设，`--limit`
（默认 50）逐节截断，计数与事件摘要仍覆盖全量。`memory propose` 的草案每操作最多 20 个 evidence、
整份最多 49 个操作，evidence 必须是本项目现有 eventId，并写进 reason 后缀
`[evidence: ...]`。**AI 成案不是结论，人裁决才是事实**：提案不执行内嵌命令，也不替代审查 / 验收、
不改变事项状态；命令层门禁不变。协议口径见 [实现决策](docs/实现决策.md) §43。

### 改动记录：提交事实，不是验收

```bash
# 1. 读回改动：只读投影，最新在前；--item 只看指定事项
node packages/cli/bin/rdhub.mjs changes
node packages/cli/bin/rdhub.mjs changes --item <事项> --json

# 2. 记录一次改动：手工提供 commit 与文件，或从本机 git 采集
node packages/cli/bin/rdhub.mjs change record <事项> --commit <sha> --summary "修复订单校验" --file src/order.ts
node packages/cli/bin/rdhub.mjs change record <事项> --from-git HEAD --summary "修复订单校验"
```

改动只追加 `change.recorded`：commit、文件清单与统计是事实。**凭据是事实，判断仍由审查承担**：
它不替代验收、依赖、ready 或交付裁决，也不是代码审查或知识库，不改变事项状态或字段。
git 采集只在 CLI 本地执行；核心与 Web 不运行 git。协议口径见
[实现决策](docs/实现决策.md) §33。

### 工程现实：路径声明是意图，漂移是启发式提示

```bash
# 1. 声明事项拥有的路径：只追加 item.paths_declared；0–20 条相对路径，
#    拒绝绝对路径与 ..；--dry-run 只预演，不改事项状态 / 进度 / 验收 / 证据
node packages/cli/bin/rdhub.mjs reality declare <事项> \
  --path packages/core/src/login.ts --path packages/core/src/auth \
  --reason "登录模块"
node packages/cli/bin/rdhub.mjs reality declare <事项> --reason "暂无路径" --dry-run

# 2. 读工程现实对账（只读）：每事项最新声明、最新改动 / 证据 / 检查 / 审查 / 完成
#    revision、覆盖计数与固定 code 顺序的启发式漂移
node packages/cli/bin/rdhub.mjs reality <版本>
node packages/cli/bin/rdhub.mjs reality <版本> --json

# 3. 从本机 git 归属改动（只读项目；--out 只写本地文件）：
#    唯一命中生成 record_change 草案，多命中 ambiguous 只列候选，无命中 unassigned
node packages/cli/bin/rdhub.mjs reality git <版本> --from <rev> --out changes.json
#    草案是 { commands } 提案形状：先审查，再走提案路径
node packages/cli/bin/rdhub.mjs plan check changes.json

# 4. 读上下文与草案合同（只读）：版本承诺 / 子句、事项路径与漂移、
#    最近改动 / 证据 / 检查 / 审查、命令白名单、上限与截断
node packages/cli/bin/rdhub.mjs reality context <版本> --limit 5

# 5. 成案：reality-draft/v1 → 一条 record_proposal；批准并应用后才追加内嵌事件
cat > reality-draft.json <<'JSON'
{
  "schemaVersion": "reality-draft/v1",
  "version": "<版本>",
  "reason": "收敛工程现实",
  "operations": [
    {
      "type": "declare_item_paths",
      "item": "<事项>",
      "paths": ["packages/core/src"],
      "reason": "核心代码"
    }
  ]
}
JSON
node packages/cli/bin/rdhub.mjs reality propose --from reality-draft.json --dry-run
node packages/cli/bin/rdhub.mjs reality propose --from reality-draft.json
node packages/cli/bin/rdhub.mjs plan approve <提案 id> --reason "同意"
node packages/cli/bin/rdhub.mjs plan apply <提案 id>
```

**漂移是启发式提示，不是门禁；路径声明是意图，不是覆盖证明；改动事实不是审查或验收。**
`reality` 只读，不写 state、不产生事件；提示固定 `heuristic: true`，同一 code 每事项最多一条，
不阻断命令，也不改变 `ready / complete / ship`。路径声明只追加 `item.paths_declared`，
不改变事项状态、验收条件、证据或进度；覆盖按「相等或目录前缀」判断，未声明的改动不在对账范围内。
`reality git` 只在 CLI 本地运行 git，归属是确定性的路径匹配草案，不自动写入项目；
`reality propose` 只记录提案，批准与应用仍由人完成。协议口径见 [实现决策](docs/实现决策.md) §52。

### 问询：待回答的事实，不是门禁

```bash
# 1. 列出问询：默认全部，open 在前；--status open|answered|all
node packages/cli/bin/rdhub.mjs inquiries --status open

# 2. 记录问询：只追加 inquiry.recorded；--recommend 为 0 基下标
node packages/cli/bin/rdhub.mjs inquiry ask "登录用 Cookie 还是 Token？" \
  --option "Cookie 会话" --option "Bearer Token" --recommend 1 --blocking

# 3. 回答：只追加 inquiry.answered；同一问询只能回答一次
node packages/cli/bin/rdhub.mjs inquiry answer <问询 id> --option 1 --reason "与现有鉴权保持一致"
```

`blocking` 是注意力级别，不是门禁：它不会阻断 `complete`、`work close` 或版本 `ship`。回答也不等于
事项完成，不改变状态、验收条件、证据或进度；只有已回答的问询会进入 `memory/v1`（未回答的不进入）。
协议口径见 [实现决策](docs/实现决策.md) §36。

### 回合契约与对账：规则算偏差，人做判断，ack 留理由

```bash
# 1. 记录本回合契约：只追加 work.contract_recorded，不改事项 / 条件 / 状态
node packages/cli/bin/rdhub.mjs work contract <事项> \
  --criterion <条件 id> --intent "完成登录校验" \
  --stop "验收通过" --reason "本回合范围"

# 2. 读工作回合与 reconcile/v1 对账（只读）：契约、验收审查、偏差 code / 严重度 / 关闭提示
node packages/cli/bin/rdhub.mjs work <事项>

# 3. 确认一条当前偏差：只追加 work.deviation_acknowledged，必须命中当前契约偏差
node packages/cli/bin/rdhub.mjs work ack <事项> \
  --code criterion_unmet --entity <条件 id> --reason "已人工核对，接受该偏差"

# 4. 预演 / 执行接受：存在未确认 blocking 偏差时返回 WORK_CONTRACT_DEVIATION
node packages/cli/bin/rdhub.mjs work close <事项> --verdict accept --reason "验收通过" --dry-run
node packages/cli/bin/rdhub.mjs work close <事项> --verdict accept --reason "验收通过"

# 5. 不受偏差阻断的改判路径：redirect 需要 --goal
node packages/cli/bin/rdhub.mjs work close <事项> --verdict rework --reason "先补证据"
node packages/cli/bin/rdhub.mjs work close <事项> --verdict redirect --goal "先打通登录" --reason "调整方向"
```

`reconcile/v1` 是只读投影：`blocking`（验收条件未满足 / 缺证据 / 检查失败 / 检查过期）、`warning`（契约后改动 /
未处置发现 / 未回答问询）与 `info`（无契约）。`counts` 按原始严重度统计，ack 不改变严重度；`ready` 只表示
没有未确认的 `blocking` 偏差，不是完成或验收通过。无契约只给 `contract_missing`（info），不阻断。

`work ack` 必须命中当前契约下现有的偏差（`--code` + `--entity`），原因去空白后 1–2000 字；重复确认保留历史、
最新一条生效；重新记录契约会生成新 `contractId`，旧确认不再适用。ack 不是完成：只留决定理由，不改变事项状态、
验收条件、证据或进度。未确认 `blocking` 偏差会阻断 `work close --verdict accept` 与 `complete_node`
（`WORK_CONTRACT_DEVIATION`）；`rework` / `redirect` 不受阻，且确认后仍须通过原有审查与验收门禁。
契约意图、停止条件与假设是否真的被遵守仍由人与审查判断。协议口径见 [实现决策](docs/实现决策.md) §39。

### 反证：尝试记录，不是验收通过

```bash
# 1. 读反证投影（只读）：每条验收条件的覆盖状态、最新结论、历史计数与固定提示
node packages/cli/bin/rdhub.mjs challenge <事项>
node packages/cli/bin/rdhub.mjs challenge <事项> --json

# 2. 读上下文与草案合同（只读）：条件覆盖、最近挑战、hints、challenge-draft/v1 合同
node packages/cli/bin/rdhub.mjs challenge context <事项> --limit 5

# 3. 直接记录一次反证尝试：只追加 challenge.recorded，不改事项 / 条件 / 证据 / 进度
node packages/cli/bin/rdhub.mjs challenge record <事项> \
  --criterion <条件 id> --method counterexample --outcome refuted \
  --attempt "输入错误密码没有错误提示" --reason "复现反例"

# 4. 或先成案：草案 → 一条 record_proposal，人批准并应用后才落 challenge.recorded
cat > challenge-draft.json <<'JSON'
{
  "schemaVersion": "challenge-draft/v1",
  "item": "<事项>",
  "reason": "本轮反证",
  "operations": [
    {
      "type": "record_challenge",
      "criterionId": "<条件 id>",
      "method": "test",
      "outcome": "survived",
      "attempt": "补跑回归用例，未复现",
      "reason": "上次反例不再出现"
    }
  ]
}
JSON
node packages/cli/bin/rdhub.mjs challenge propose --from challenge-draft.json --dry-run
node packages/cli/bin/rdhub.mjs challenge propose --from challenge-draft.json
node packages/cli/bin/rdhub.mjs plan approve <提案 id> --reason "同意记录"
node packages/cli/bin/rdhub.mjs plan apply <提案 id>

# 5. 未解决的 refuted 进入回合对账（blocking），确认要留理由；新的 survived 才让它消失
node packages/cli/bin/rdhub.mjs work <事项>
node packages/cli/bin/rdhub.mjs work ack <事项> --code challenge_refuted --entity <条件 id> --reason "已复核，接受该反证"
```

`method` 固定为 `counterexample | test | inspection | question`，`outcome` 固定为
`refuted | survived | unknown`；`unknown` 不能当作通过。提示码
`no_challenge / challenge_refuted / challenge_unknown / challenge_stale` 只是启发式注意力。

**挑战是尝试记录，不是验收通过；`survived` 是幸存，不是证明；`refuted` 进入契约对账但可被 ack，不是自动否决。**
记录反证不改变事项状态、验收条件、证据或进度，也不替代验收门禁、独立审查或交付裁决。
协议口径见 [实现决策](docs/实现决策.md) §51。

### 验证：尝试记录，不是验收通过

```bash
# 1. 读验证台账（只读）：每个条件的主张基线（最新证据 / 检查 / 改动 / 审查）、
#    历次尝试（独立性 / 陈旧）、状态、固定 hints、计数与截断
node packages/cli/bin/rdhub.mjs verify <事项>
node packages/cli/bin/rdhub.mjs verify <事项> --json

# 2. 读上下文与草案合同（只读）：主张基线、条件与已有尝试、可引用事实 ref、上限与 hints
node packages/cli/bin/rdhub.mjs verify context <事项> --limit 5

# 3. 直接记录一次验证尝试：只追加 verification.recorded，不改事项 / 条件 / 证据 / 进度；
#    事项必须处于 review；--evidence 可重复，--dry-run 只预演不落库
node packages/cli/bin/rdhub.mjs verify record <事项> \
  --criterion <条件 id> --method test --outcome survived \
  --attempt "补跑回归用例，全部通过" --reason "复核上次反例" \
  --evidence <证据 id>
node packages/cli/bin/rdhub.mjs verify record <事项> \
  --criterion <条件 id> --method test --outcome survived \
  --attempt "补跑回归用例，全部通过" --reason "复核上次反例" --dry-run

# 4. 或先成案：导出骨架 → 填写 → 一条 record_proposal，人批准并应用后才落 verification.recorded
node packages/cli/bin/rdhub.mjs verify draft <事项> --out verification-draft.json
node packages/cli/bin/rdhub.mjs verify propose --from verification-draft.json --dry-run
node packages/cli/bin/rdhub.mjs verify propose --from verification-draft.json
node packages/cli/bin/rdhub.mjs plan approve <提案 id> --reason "同意记录"
node packages/cli/bin/rdhub.mjs plan apply <提案 id>

# 5. 未解决的 refuted 进入回合对账（blocking），确认要留理由；新的 survived 才让它消失
node packages/cli/bin/rdhub.mjs work <事项>
node packages/cli/bin/rdhub.mjs work ack <事项> --code verification_refuted --entity <条件 id> --reason "已复核，接受该反驳"
```

`method` 固定为 `counterexample | test | inspection | question`，`outcome` 固定为
`refuted | survived | unknown`；`unknown` 不能当作通过。提示码
`no_attempt / refuted_outcome / unknown_outcome / self_attempt / unknown_actor / stale_attempt / refuted_unresolved`
只是启发式注意力。`verify draft` 为每个当前条件导出一条占位操作（默认 `outcome=unknown`）；
空事项得到空 `operations`，需先补条件才能成案。MCP 对应 `verification_context`（只读）与
`propose_verification`（只写提案，不批准、不应用）。

**验证是尝试记录，不是验收通过；独立性是 actor 快照，不是证明；`refuted` 进入契约对账但可被 ack，不是自动否决。**
记录验证不改变事项状态、验收条件、证据或进度，也不替代验收门禁、独立审查或交付裁决。
`self` 不会因为多记一条就变成 `independent`，`unknown` 也不算通过。
协议口径见 [实现决策](docs/实现决策.md) §53。

### 收工归档：整理本回合事实，不是验收、完成或审查结论

```bash
# 1. 读收工上下文（只读）：事项 / 进度 / 验收 / 所属版本 / 窗口内的改动与回合 /
#    推进记录 / 有效记忆 / 未答问询 / 启发式提示 / 草案约定；--since 为窗口起点
node packages/cli/bin/rdhub.mjs capture <事项>
node packages/cli/bin/rdhub.mjs capture <事项> --since <revision> --json

# 2. 写 capture-draft/v1：五节都映射到既有命令，至少写一节
cat > capture-draft.json <<'JSON'
{
  "schemaVersion": "capture-draft/v1",
  "item": "<事项>",
  "reason": "收工整理本回合事实",
  "progress": { "value": 0.6 },
  "record": { "kind": "implementation", "content": "完成登录校验" },
  "changes": [
    { "commit": "abcdef1", "summary": "实现登录校验", "files": ["src/login.ts"] }
  ],
  "conclusions": [
    { "kind": "decision", "text": "登录沿用会话", "scope": "item" }
  ],
  "inquiries": [
    {
      "scope": "item",
      "question": "会话多久过期？",
      "options": ["30 分钟", "7 天"],
      "blocking": false
    }
  ]
}
JSON

# 3. 预演 / 成案：只写一条 record_proposal，内嵌命令不执行
node packages/cli/bin/rdhub.mjs capture propose --from capture-draft.json --dry-run
node packages/cli/bin/rdhub.mjs capture propose --from capture-draft.json

# 4. 人批准并应用：应用后才追加进度 / 记录 / 改动 / 结论 / 问询事件
node packages/cli/bin/rdhub.mjs plan approve <提案 id> --reason "同意归档"
node packages/cli/bin/rdhub.mjs plan apply <提案 id>
```

五节固定映射：`progress → set_progress`、`record → add_progress_record`、`changes → record_change`、
`conclusions → record_conclusion`、`inquiries → record_inquiry`；每节上限 progress 1 / record 1 /
changes 10 / conclusions 10 / inquiries 10，整份不超过提案的 49 条命令上限。

**归档是事实整理，不是验收、不是完成、不是审查结论；提案不是执行。** 草案不能做状态流转、完成、
审查、交付裁决、删除或取消；`capture propose` 只记录提案，批准只授权这份命令集，应用后才写事件。
上下文里的 `hints` 固定 `heuristic: true`，只是注意力，不是结论，也不阻断提案。`progress.value`
结构层接受 0–100 或 null，但 `set_progress` 的领域范围仍是 0~1，超过 1 的值会在命令层预演被拒绝。
MCP 对应工具为 `capture_context`（只读）与 `propose_capture`（只写提案，不批准、不应用）；
Web 事项详情有同源「收工归档」分节。协议口径见 [实现决策](docs/实现决策.md) §45。

### 对账：AI 判断的可复核记录，不是验收门禁

```bash
# 1. 读上下文包与当前对账（只读）：交付、目标、事项、记忆、未回答问询与写出规范
node packages/cli/bin/rdhub.mjs align <版本>

# 2. 写映射文件后记录：只追加 alignment.recorded；--dry-run 只预演不落库
cat > alignment.json <<'JSON'
{
  "schemaVersion": "alignment-map/v1",
  "versionId": "<版本>",
  "promise": "与当前版本交付一致的一句话",
  "clauses": [
    { "key": "login", "text": "能登录", "goalIds": ["<目标 id>"] }
  ],
  "reason": "核对承诺与目标映射"
}
JSON
node packages/cli/bin/rdhub.mjs align record alignment.json --dry-run
node packages/cli/bin/rdhub.mjs align record alignment.json

# 3. 生成修复骨架：只输出可审查的保守命令，不自动改树、不自动完成
node packages/cli/bin/rdhub.mjs align repair <版本> --dry-run
node packages/cli/bin/rdhub.mjs align repair <版本> --out repair.json
```

对账是 AI 判断的可复核记录：`covered` 只表示子句至少有一个仍有效目标引用，**不证明映射真的服务于承诺**。
它是提醒，不是验收门禁：不阻断 `complete`、`work close` 或版本 `ship`，不改变目标 / 事项 / 版本字段，
除 revision 外不改变任何状态。修复骨架只生成可审查的保守命令（含 `TODO:` 的需人补全），不会自动改树或自动完成。
协议口径见 [实现决策](docs/实现决策.md) §37。

### 范围决定：解释漂移，不是改范围

```bash
# 1. 读范围（只读）：子句 / 目标现状、未解释漂移、有效 / 失效决定与计数
node packages/cli/bin/rdhub.mjs scope <版本>
node packages/cli/bin/rdhub.mjs scope <版本> --json

# 2. 写决定文件：快照必须与当前子句文本或目标名称一致
cat > scope-change.json <<'JSON'
{
  "schemaVersion": "scope-change/v1",
  "targetKind": "clause",
  "targetId": "<子句 key>",
  "targetSnapshot": "<当前子句文本>",
  "resolution": "keep",
  "reason": "本轮保留该子句，未覆盖部分另行跟进"
}
JSON

# 3. 预演 / 记录：只追加 scope.changed，不改版本、目标、事项或预期
node packages/cli/bin/rdhub.mjs scope record <版本> --from scope-change.json --dry-run
node packages/cli/bin/rdhub.mjs scope record <版本> --from scope-change.json
```

`targetKind` 为 `clause` 时，`targetId` 是对账子句 key、`targetSnapshot` 是当前子句文本；为 `goal` 时，
`targetId` 是目标 id、`targetSnapshot` 是当前目标名称。`resolution` 固定为
`keep | drop | add | defer | replan`，只是决定标签，不会自动改树、增删目标或修改验收条件。

决定只解释未覆盖子句 / 未映射目标（`explained`），**不把 `covered` / `mapped` 改成 true，也不改变承诺、
目标、事项或预期**。它不是验收：不阻断也不替代 `complete`、`work close` 或版本 `ship`，`explained`
不等于需求已验证。同一目标只取最新一条决定；重新对账或目标改名会让旧决定失效
（`target_missing` / `snapshot_changed`），失效决定会显式展示并要求重新决定，不会被静默套用。
协议口径见 [实现决策](docs/实现决策.md) §40。

### 体验验收：观察是事实，不是验收通过

```bash
# 1. 读体验上下文（只读）：版本交付 / 预期、每个场景的最新观察与计数、
#    未答问询、启发式提示与草案合同；--json 输出完整协议
node packages/cli/bin/rdhub.mjs experience <版本>
node packages/cli/bin/rdhub.mjs experience <版本> --json

# 2. 写 experience-draft/v1：observations 为 1–49 条，scenarioKey 草案内唯一
cat > experience-draft.json <<'JSON'
{
  "schemaVersion": "experience-draft/v1",
  "version": "<版本 id 或唯一名称>",
  "reason": "本轮体验验收",
  "intent": "确认登录与结算的主路径",
  "observations": [
    {
      "scenarioKey": "login",
      "title": "登录",
      "expectation": "正确账号能进入首页",
      "description": "实际进入首页，无报错",
      "outcome": "pass"
    },
    {
      "scenarioKey": "checkout",
      "title": "结算",
      "expectation": "能完成支付",
      "description": "支付结果未确认",
      "outcome": "unknown"
    }
  ]
}
JSON

# 3. 预演 / 成案：只写一条 record_proposal，内嵌 record_experience 不执行
node packages/cli/bin/rdhub.mjs experience propose --from experience-draft.json --dry-run
node packages/cli/bin/rdhub.mjs experience propose --from experience-draft.json

# 4. 人批准并应用：应用后才追加 experience.recorded
node packages/cli/bin/rdhub.mjs plan approve <提案 id> --reason "同意记录观察"
node packages/cli/bin/rdhub.mjs plan apply <提案 id>

# 5. 读回：每个场景只显示最新一条观察
node packages/cli/bin/rdhub.mjs experience <版本>
```

`outcome` 固定为 `pass | fail | unknown`；同一 `scenarioKey` 的新观察覆盖旧观察的展示，但历史事件全部保留，
事件流仍是唯一事实来源。`unknown` 表示还没验证清楚，**不能当作通过**。草案只编译白名单命令
`record_experience`：版本必须存在、未删除、未取消，观察不改版本字段、状态或进度。

**体验观察是事实，不是验收通过。** 提示固定 `heuristic: true`，只是注意力，不是结论；交付审查的
`experience_missing / experience_failed / experience_unknown` 只是提醒，不进入 ship 门禁，也不改变
blocking / ready。只有 `delivery.recorded` 的裁决事实才是版本 `ship` 的依据；体验记录不会自动完成版本，
也不替代验收门禁。MCP 对应工具为 `experience_context`（只读）与 `propose_experience`（只写提案，
不批准、不应用）；Web 版本页有同源「体验验收」分节。协议口径见 [实现决策](docs/实现决策.md) §46。

### 体验覆盖：覆盖是投影，不是验收

```bash
# 1. 读覆盖（只读）：场景 → 目标 → 事项 → 条件 / 检查 → 观察，附缺口与关闭提示；
#    版本级还列出承诺子句与未答问询。每节独立上限（--limit 1..500），--json 输出完整协议
node packages/cli/bin/rdhub.mjs cover <版本>
node packages/cli/bin/rdhub.mjs cover <版本> --limit 50 --json

# 2. 读覆盖上下文（只读）：覆盖 + 稳定事实索引 + cover-draft/v1 合同
node packages/cli/bin/rdhub.mjs cover context <版本>
node packages/cli/bin/rdhub.mjs cover context <版本> --json

# 3. 写 cover-draft/v1：baseRevision 取上下文的 baseRevision，
#    record_requirement.refs 只能引用上下文 facts[].ref
cat > cover-draft.json <<'JSON'
{
  "schemaVersion": "cover-draft/v1",
  "version": "<版本 id 或唯一名称>",
  "baseRevision": 3,
  "reason": "补齐覆盖缺口",
  "operations": [
    {
      "type": "record_experience",
      "scenarioKey": "login",
      "title": "登录",
      "expectation": "正确账号能进入首页",
      "description": "实际进入首页，无报错",
      "outcome": "pass"
    },
    {
      "type": "record_inquiry",
      "scope": "version",
      "scopeId": "<版本 id>",
      "question": "结算失败是否属于本版范围？",
      "options": [{ "label": "属于", "tradeoff": "本版修复" }, { "label": "下版处理" }],
      "blocking": false
    },
    {
      "type": "record_requirement",
      "kind": "assumption",
      "text": "登录场景只覆盖主路径",
      "refs": ["scenario:<场景 id>", "goal:<目标 id>"],
      "falsify": "出现子路径失败但主路径通过"
    }
  ]
}
JSON

# 4. 预演 / 成案：只写一条 record_proposal，内嵌命令不执行；
#    基线过期 / 未知 ref 阻断，未绑定 scenarioKey 只警告
node packages/cli/bin/rdhub.mjs cover propose --from cover-draft.json --dry-run
node packages/cli/bin/rdhub.mjs cover propose --from cover-draft.json

# 5. 人批准并应用后才追加 record_* 事件
node packages/cli/bin/rdhub.mjs plan approve <提案 id> --reason "同意补齐覆盖"
node packages/cli/bin/rdhub.mjs plan apply <提案 id>

# 6. 读回
node packages/cli/bin/rdhub.mjs cover <版本>
```

场景是 experience-scenarios 的描述性数据（`eventSourced: false`），不是事件账本事实，可能比事件旧；
观察只来自 `experience.recorded` 事件：`scenarioKey === scenario.id` 才是确定绑定，同版本唯一标题只列为
启发式候选，**绝不按前缀 / 相似度猜测**；两者都不命中的观察单独列为未绑定，不并入任何场景。
缺口 code 固定顺序，每条 `heuristic: true` 且带关闭提示；每节独立截断，计数仍按完整数据。

**覆盖是投影，不是验收。** 覆盖由场景 / 目标 / 事项 / 条件 / 检查 / 最新观察派生，只读、不写 state、
不产生事件、不改 revision；`complete` 只表示「没有已知缺口」，不是验收通过。它不改变
`complete` / `work close` / `ship` 的判定，也不改变事项状态、验收条件、证据或进度。
`scenarioKey` 不强制绑定场景表：未绑定只警告，不制造假门禁。MCP 对应工具为 `cover_context`（只读）与
`propose_cover`（只写提案，不批准、不应用）；Web 版本页有同源「体验覆盖」分节。协议口径见
[实现决策](docs/实现决策.md) §62。

### 有据问答：回答不是决定，引用不是真实性证明

```bash
# 1. 读事实包（只读）：问题 → 固定分节 + 回答合同 + 路由；--json 输出完整协议
node packages/cli/bin/rdhub.mjs ask "为什么登录卡住"
node packages/cli/bin/rdhub.mjs ask "为什么登录卡住" --version <版本> --json

# 2. 写 answer-draft/v1：baseRevision 取事实包的 revision，
#    citations 只能引用事实包里的稳定事实 id（如 node:… / dependency:…->…）
cat > answer-draft.json <<'JSON'
{
  "schemaVersion": "answer-draft/v1",
  "question": "为什么登录卡住",
  "baseRevision": 3,
  "claims": [
    {
      "text": "登录依赖的接口事项仍未完成",
      "citations": ["dependency:<前置 id>-><事项 id>", "node:<前置 id>"]
    }
  ],
  "action": {
    "reason": "把回答里的下一步记录成提案",
    "commands": [
      {
        "type": "add_progress_record",
        "nodeId": "<事项 id>",
        "kind": "exploration",
        "content": "定位登录阻塞的前置"
      }
    ]
  }
}
JSON

# 3. 预演 / 成案：只写一条 record_proposal，内嵌命令不执行
node packages/cli/bin/rdhub.mjs ask propose --from answer-draft.json --dry-run
node packages/cli/bin/rdhub.mjs ask propose --from answer-draft.json

# 4. 人批准并应用：应用后才执行 action 里的命令
node packages/cli/bin/rdhub.mjs plan approve <提案 id> --reason "同意按回答记录下一步"
node packages/cli/bin/rdhub.mjs plan apply <提案 id>
```

`ask` 只做空白规范化与固定关键词分类，不声称理解语义。事实 id 形如 `node:<id>`、
`check:<事项>:<条件>`、`dependency:<前置>-><事项>`，只来自既有实体、条件、事件或它们的确定组合；
每个事实分节有独立预算并受总量上限约束，截断显式标注 `truncated / originalLength / keptLength`。

`ask propose` 按当前 revision 重算事实包，只校验结构与引用：`baseRevision` 过期报
`stale_answer`（阻断），引用不存在报 `unknown_fact`（阻断），引用仍在但基线已变化报 `stale_fact`
（警告），事实包截断报 `fact_pack_truncated`（警告）；空 claim、缺引用、缺 action 也会阻断。
校验通过后只记录一条提案，不批准、不应用，也没有其它写入路径。

**回答不是决定；引用不是真实性证明；事实包不是需求验证。** ask 不改变任何门禁：不替代验收、
审查或交付裁决，也不改变事项状态、验收条件、证据或进度。引用只表示该 id 出现在当时的事实包里，
不证明 claim 为真；分类只是字面关键词，不是语义理解。MCP 对应工具为 `ask_context`（只读）与
`propose_answer`（只写提案，不批准、不应用）；Web 有同源「问项目」页。协议口径见
[实现决策](docs/实现决策.md) §47。

### 承诺证明：证明链是支持，不是证明

```bash
# 1. 读承诺证明（只读）：子句 → 目标 → 事项 → 条件 / 检查 / 审查；
#    默认文本摘要，--json 输出完整 promise-proof/v1
node packages/cli/bin/rdhub.mjs proof <版本>
node packages/cli/bin/rdhub.mjs proof <版本> --json

# 2. 子句太多时只截断子句列表：计数 / 提示 / 未知仍按全量
node packages/cli/bin/rdhub.mjs proof <版本> --limit 5
```

子句来源：有最新对账时按对账记录的子句顺序；没有对账时回退为单一 `delivery` 子句（文本取版本交付，
空时取版本名称，目标取该版本全部未取消目标）。范围决定的 `drop / defer / replan` 可以把未覆盖子句
标为 `explained`；`keep / add` 不解释，仍报 `clause_unmapped`。

每个 gap 有固定 code 与严重度（如 `item_unfinished / criterion_unmet / evidence_missing /
check_failed / review_rejected` 为 blocking，`clause_unmapped / check_missing / review_missing`
等为 warning），同类合并计数并给出关闭提示。`--limit` 默认 20、最大 200，只截断子句列表；
每条子句的事项列表和每类引用另有固定上限，所有截断都显式给出保留数 / 全量数。

**证明链是支持，不是证明；`supported` 不是承诺已满足。** 它不替代验收、审查或交付裁决，不改变
任何门禁：不改变事项状态、验收条件、证据或进度，也不改变 `complete`、`work close` 或版本 `ship`。
有任何未知时不会给出 `supported`，未知显式列出而不是当作通过。MCP 对应工具为 `promise_proof`
（只读，默认只显示 5 条子句），Web 版本页有同源「承诺证明」分节；交付审查只把已被目标覆盖但
未 supported 的子句汇总成一条 `promise_clause_unproven` warning，不改变 blocking / ready。
协议口径见 [实现决策](docs/实现决策.md) §48。

### 收敛：把诊断合成行动清单，草案只成案

```bash
# 1. 读收敛计划（只读）：固定阶段 delivery → promise → finding → inquiry；
#    每条动作带来源 code / 引用 / 严重度 / 说明 / 关闭提示（命令模板或 TODO）
pnpm rdhub converge <版本>
pnpm rdhub converge <版本> --json

# 2. 导出可填写草案（只读；默认 stdout，--out 写文件）
pnpm rdhub converge draft <版本> --out converge-draft.json

# 3. 校验并逐条预演（converge propose --dry-run）：只检查，不落库
pnpm rdhub converge propose --from converge-draft.json --dry-run

# 4. 成案：只记录一条 record_proposal，不执行内嵌命令
pnpm rdhub converge propose --from converge-draft.json

# 5. 人批准并应用：仍走原命令层
pnpm rdhub plan approve <提案 id> --reason "同意"
pnpm rdhub plan apply <提案 id>

# 6. 应用后读回
pnpm rdhub converge <版本>
```

`converge` 只搬运已有诊断，不重算规则：`delivery` 来自交付审查，`promise` 来自承诺证明，
`finding` 来自仍需处置的审查发现，`inquiry` 来自未回答问询。每条动作保留来源 code、引用 id、
严重度与说明；关闭提示以 `rdhub ` 开头时才填 `command`，否则保留为 `todo`。未知显式列出
（不按 0 计），阶段 / 引用截断显式标记，`counts` 与 `fullCounts` 对照保留全量计数。

`converge draft` 导出 `converge-draft/v1`：`baseRevision`、`version` 与固定七个字段的 `entries[]`
（`stage / code / refId / severity / command / todo / refs`）。生成的草案不会把命令模板塞进
`command`：模板只留在 `todo`，等人补全参数。`converge propose` 校验结构、基线、版本与固定命令
白名单，并逐条预演；命令类型只允许 `resolve_finding / answer_inquiry / record_alignment /
record_scope_change / record_review / record_experience / record_risk_disposition`，永远不允许
`complete_node / cancel_node / delete_node / change_status / record_delivery` 或任何提案裁决 /
应用命令。预演失败的条目会降级为 TODO 并列出原因，命令上限 49 条；没有可执行命令时不写提案。

**草案不是裁决：它不是验收、不是裁决、不自动执行；批准与应用仍走原命令层**
（`plan approve` / `plan apply`）。收敛计划只把来源诊断摆到一张清单上，不改变事项状态、验收条件、
证据、进度或任何门禁；草案只成案，不批准、不应用，也不执行内嵌命令。MCP 对应工具为
`converge_context`（只读）与 `propose_convergence`（只写提案，不批准、不应用）。协议口径见
[实现决策](docs/实现决策.md) §49。

### 计划体检与重规划：体检是注意力，修订是提案

```bash
# 1. 计划体检（只读）：固定阶段 source → promise → outcome → experience → delivery，
#    每阶段只搬运一个既有投影；动作保留来源 code / 引用 / 严重度 / 说明 / 关闭提示。
#    --limit 只截断每阶段动作（1–500），counts 仍按全量。
pnpm rdhub plan review <版本>
pnpm rdhub plan review <版本> --limit 10 --json

# 2. 重规划上下文（只读）：同一批信号（稳定 ref signal:<stage>:<code>:<refId>）+
#    版本 / 子句 / 预期 / 已确认 Q&A / 现有树 / 空骨架 + 来源块 / 活动论证 / 未答问询 /
#    facts[] + 计数 / 截断 + 草案合同；--out 写文件，--json 输出完整协议（与 --out 同用只输出写入摘要）。
pnpm rdhub replan context <版本>
pnpm rdhub replan context <版本> --limit 10 --json --out replan-context.json

# 3. 修订草案骨架（只读；--out 只写本地文件）：基线、当前信号的 addresses 与空版本草案。
#    骨架不是自动生成的修订：目标 / 系统 / 事项 / 交付 / 预期仍要人或 Agent 填写。
pnpm rdhub replan draft <版本> --out replan-draft.json

# 4. 编辑 replan-draft.json：addresses 只能引用上面 signals[].ref；draft 是 version-draft/v1。
#    保留骨架里的 baseRevision / version / draftId，至少补一个目标、事项、系统或交付 / 预期变更。

# 5. 预演：解析信封、校验基线 / addresses / 版本归属与版本草案，并跑命令层预演；不落库。
pnpm rdhub replan propose --from replan-draft.json --dry-run

# 6. 成案：只记录一条 record_proposal（plan.proposed），不批准、不应用、不执行内嵌命令。
pnpm rdhub replan propose --from replan-draft.json

# 7. 人批准，再应用：批准只写 plan.approved；应用才把内嵌的既有命令整批原子落库。
pnpm rdhub plan approve <提案 id> --reason "同意修订"
pnpm rdhub plan apply <提案 id>

# 8. 应用后重新体检：信号不会自动关闭，也不保证一次修订全覆盖。
pnpm rdhub plan review <版本>
```

一份可提交的 `replan-draft/v1` 形状如下（把版本、revision 与 addresses 换成实际值；`draft` 沿用
`replan draft` 骨架）：

```json
{
  "schemaVersion": "replan-draft/v1",
  "baseRevision": 42,
  "reason": "承诺子句 c1 没有目标：补目标与事项",
  "addresses": ["signal:promise:clause_unmapped:c1"],
  "draft": {
    "schemaVersion": "version-draft/v1",
    "draftId": "replan-v1-42",
    "version": "V1.0",
    "baseRevision": 42,
    "delivery": null,
    "expectation": null,
    "goals": [
      {
        "key": "g-login",
        "name": "登录可用",
        "content": "让用户能登录",
        "kind": "implementation",
        "items": ["i-login"],
        "serves": ["c1"]
      }
    ],
    "systems": [],
    "items": [
      {
        "key": "i-login",
        "name": "登录事项",
        "goal": "g-login",
        "type": null,
        "parent": null,
        "system": null,
        "criteria": [{ "description": "登录可用", "required": true }],
        "dependsOn": []
      }
    ]
  }
}
```

如果版本当前没有信号，`replan context` 仍可读取（`signals` 为空），但 `replan draft` 的 `addresses`
也是空，`replan propose` 会拒绝（addresses 至少 1 条）：「没有信号」不是「计划已通过」，只是没有
可回应的修订入口。

`draft propose` 是不经过计划体检的通用版本草案入口，和 `replan propose` 共用同一条编译路径：

```bash
pnpm rdhub draft propose version-draft.json --phase structure --dry-run
pnpm rdhub draft propose version-draft.json --phase structure --id proposal:login --reason "补登录目标"
pnpm rdhub draft propose version-draft.json --phase wiring   # 结构阶段已应用后
```

`replan propose` 固定按结构阶段（已有 `draftKey` 或结构已应用时走增量）编译，不接受 `--phase`；
接线阶段仍用 `draft propose --phase wiring`。

**固定边界**：

- **计划体检是注意力，不是门禁**：它只提示计划可能哪里已经不对，不判断信号真假，也不改树；不新增门禁，
  不改变 `ready / complete / work close / ship`。
- **草案提案不是执行**：`replan propose` / `draft propose` 只写一条 `record_proposal`，内嵌命令不执行。
- **提案不是批准**：提案只是待裁决的审查批次；`plan approve` 才写批准（有代批授权时也只追加批准）。
- **批准不等于应用**：`plan approve` 不执行任何命令；只有 `plan apply` 整批原子应用后才改变版本 / 目标 /
  事项 / 验收条件 / 进度。
- **已提案不是已修订**：提案存在（甚至已批准）都不等于版本结构已改变；以应用后的读回为准。

已知缺口（都不是已有能力）：不会自动生成修订草案（`replan draft` 只是占位骨架）；`addresses` 只校验
命中信号 ref，不校验草案是否真的回应了信号；没有批量应用（一次只应用一份提案）；来源块与目标 / 事项 /
验收条件仍没有对齐；`replan propose` 不接受 `--limit`，按默认阶段上限重建上下文，信号被截断时 addresses
可能命中不了。MCP 工具为 `plan_review`（只读）与 `propose_replan`（只写提案，不批准、不应用）；Web
版本页「计划体检」页签只读。协议口径见 [实现决策](docs/实现决策.md) §66。

### 需求源头：来源是引用账本，不是文档库

来源只把需求原文与引用锚点记成一条 `source.recorded` 事件，不建实体表、不复制原文、不解析成目标或事项。
分块规则固定为 `paragraph-2000/v1`：CRLF → LF，按空行分段累积，合并后超过 2000 字的另起一块，超长单段按
2000 字硬切；每块带稳定引用 `source:<sourceId>:cN`（从 1 开始）。来源只读：不提供编辑、删除、附件或版本
管理，读取端遇到未知分块规则显示 `unknown`，绝不按新规则重切旧事实。

```bash
# 0. 准备来源原文（本地文件；--from 只在本地读取，分块在命令层按同一规则计算）
cat > prd.md <<'MD'
登录：玩家不知道怎么开始登录。

边界：本版不做第三方登录。
MD

# 1. 记录来源原文：只追加一条 source.recorded；--from 只在 CLI 本地读文件，不把文件路径上传为文本
node packages/cli/bin/rdhub.mjs source add --from prd.md --title "登录 PRD" --reason "本轮需求来源"
# 也可以不落文件，直接用 --text 记录：
# node packages/cli/bin/rdhub.mjs source add --text "玩家不知道怎么开始登录" --title "登录 PRD" --json

# 2. 读回来源与块引用（只读）：未知来源明确报 NODE_NOT_FOUND
node packages/cli/bin/rdhub.mjs source
node packages/cli/bin/rdhub.mjs source show <来源 id 或标题>

# 3. 读来源上下文（只读）：来源与分块、版本承诺 / 对账子句 / 目标与事项 / 现有论证 /
#    未答问询、稳定 facts[]、启发式提示与 source-draft/v1 合同；
#    baseRevision 取这里的 revision，--limit 只截断各节并保留全量计数
node packages/cli/bin/rdhub.mjs source context <版本>
node packages/cli/bin/rdhub.mjs source context <版本> --limit 50 --json

# 4. 写 source-draft/v1：operations 1–49 条，只允许 record_requirement；
#    sourceRefs 1–5 条必须命中上面列出的来源块 ref，可选 refs 必须命中 facts[].ref；
#    assumption 必须写 falsify；baseRevision 必须等于当前 revision
cat > source-draft.json <<'JSON'
{
  "schemaVersion": "source-draft/v1",
  "version": "<版本 id 或唯一名称>",
  "baseRevision": 3,
  "reason": "从来源提取问题与边界",
  "operations": [
    {
      "type": "record_requirement",
      "kind": "problem",
      "text": "玩家不知道怎么开始登录",
      "sourceRefs": ["source:<sourceId>:c1"]
    },
    {
      "type": "record_requirement",
      "kind": "boundary",
      "text": "本版不做第三方登录",
      "sourceRefs": ["source:<sourceId>:c1"]
    }
  ]
}
JSON

# 5. 预演：解析草案、校验基线 / 引用并跑命令层 checkPlan / simulatePlan；不落库
node packages/cli/bin/rdhub.mjs source propose --from source-draft.json --dry-run

# 6. 成案：只写一条 record_proposal，内嵌的 record_requirement 不执行
node packages/cli/bin/rdhub.mjs source propose --from source-draft.json

# 7. 人批准并应用：应用后才追加 requirement.recorded
node packages/cli/bin/rdhub.mjs plan approve <提案 id> --reason "同意从来源提取论证"
node packages/cli/bin/rdhub.mjs plan apply <提案 id>

# 8. 读回覆盖（只读）：按来源块列出 mapped / superseded_only / unmapped / unknown、
#    引用论证与启发式提示；--json 输出完整 source-coverage/v1
node packages/cli/bin/rdhub.mjs source coverage <版本>
node packages/cli/bin/rdhub.mjs source coverage <版本> --limit 50 --json
```

`source context` 的稳定事实 `facts[].ref` 前缀为 `source:` / `clause:` / `goal:` / `item:` /
`requirement:` / `inquiry:`，草案的 `refs` 只能引用这些 id；`sourceRefs` 只能引用
`sources[].chunks[].ref`。`source propose` 的 `baseRevision` 过期返回 `VERSION_CONFLICT`，未知块或
未知事实引用 `INVALID_ARGUMENT` 阻断，未知字段 / 非白名单命令 / 超限整份拒绝，任一失败都不落库。
`source coverage` 只按当前版本的论证 `refs` 与来源块 `ref` 做**精确字符串命中**，不按文本相似度、
标题或前缀猜测；被取代论证的引用单独计入 `superseded_only`，来源 `chunking=unknown` 记为 `unknown`
（不重切、不按未映射处理）。

边界（固定口径）：

- **来源是引用账本，不是文档库**：只保存原文与块锚点，不提供编辑、删除、附件、版本管理或全文检索，
  不解析成目标 / 事项 / 验收条件，也不调用 LLM；`source add --from` 只在本地读文件。
- **AI 提取是材料，不是需求验证**：草案 / AI 拆解只能在白名单内写 `record_requirement`；按来源块
  引用只说明引用了哪块文本，不证明论证正确、需求已验证或版本可以完成。
- **覆盖是投影，不是验收**：`mapped` 只表示存在当前有效论证精确引用了该块，`superseded_only`
  只表示被已取代论证引用，`unmapped` 表示两者都没有，`unknown` 表示来源分块规则未知。覆盖不参与
  任何门禁、提案校验或完成策略，**不新增门禁，不改变 `ready / complete / work close / ship`**；
  `source-coverage/v1` 的 `boundary.statement` 在每个覆盖投影里重复同一边界。
- **草案只是提案**：`source propose` 只记录 `record_proposal`，不批准、不应用、不执行内嵌命令；
  批准与应用仍走 `plan approve` / `plan apply`。

Demo 说明：上面的 `prd.md` 若只有一段较短文本，分块结果只有 `source:<sourceId>:c1`，草案里的
`sourceRefs` 直接引用 `c1` 即可；多块来源请先 `source show` / `source context` 查看实际块引用，
再替换草案中的 `source:<sourceId>:c1`。MCP 对应工具为 `source_context`（只读）与 `propose_source`
（只写提案，不批准、不应用）；Web 版本页有同源只读「需求源头」分节（消费 `source/v1` 与
`source-coverage/v1`）。已知缺口：没有来源与目标 / 事项 / 验收条件的对齐，没有来源级问询，
没有来源编辑 / 删除 / 附件 / 版本，也没有内置 LLM 提取或自动生成草案；协议口径见
[实现决策](docs/实现决策.md) §65。

### 需求论证：把问题、证据、边界、备选与假设写成事实

```bash
# 1. 读上下文（只读）：版本承诺 / 预期、对账子句、现有活动论证、来源事实索引、
#    计数与截断、启发式提示与草案合同；--limit 只截断各节，--json 输出完整协议
node packages/cli/bin/rdhub.mjs requirement <版本>
node packages/cli/bin/rdhub.mjs requirement <版本> --json

# 2. 写 requirement-draft/v1：kind 为 problem / evidence / boundary / alternative / assumption，
#    assumption 必须写 falsify；refs 只能引用上下文 facts[].ref；baseRevision 取上下文 revision
cat > requirement-draft.json <<'JSON'
{
  "schemaVersion": "requirement-draft/v1",
  "version": "<版本 id 或唯一名称>",
  "baseRevision": 3,
  "reason": "补齐本版需求论证",
  "intent": "把要解决的问题与边界写清楚",
  "requirements": [
    {
      "kind": "problem",
      "text": "登录失败后没有恢复路径",
      "refs": ["clause:login"],
      "reason": "来自版本承诺复核"
    },
    { "kind": "boundary", "text": "本版不做第三方登录" },
    { "kind": "assumption", "text": "会话可以复用", "falsify": "并发登录时旧会话失效" }
  ]
}
JSON

# 3. 预演：解析草案、校验 refs 与基线并跑命令层预演；不落库
node packages/cli/bin/rdhub.mjs requirement propose --from requirement-draft.json --dry-run

# 4. 成案：只写一条 record_proposal，内嵌的 record_requirement 不执行
node packages/cli/bin/rdhub.mjs requirement propose --from requirement-draft.json

# 5. 人批准并应用：应用后才追加 requirement.recorded
node packages/cli/bin/rdhub.mjs plan approve <提案 id> --reason "同意记录本版论证"
node packages/cli/bin/rdhub.mjs plan apply <提案 id>

# 6. 读回：活动论证、被取代条目与按种类计数
node packages/cli/bin/rdhub.mjs requirement <版本>
```

论证只来自 `requirement.recorded` 事件，不复制到实体表，也不改版本交付、预期、状态或进度。
`supersedes` 只能引用同一版本当前有效的论证 id；被取代的条目显示为 `superseded`，历史全部保留。
`baseRevision` 过期或 `refs` 未命中来源事实索引会阻断提案；事实在基线之后变化只给 `stale_fact`
warning。版本必须存在、未删除且未取消。

**论证是材料，不是需求验证，不替代验收、审查或交付裁决**：它不改变 `complete`、`work close`
或版本 `ship`，也不改变事项状态、验收条件、证据或进度；`assumption` 的可证伪条件只是待验证
声明，**写了论证不等于需求已验证**。上下文提示固定 `heuristic: true`，只是注意力，不是结论；
交付审查在版本 `review` 时对缺少 problem 或仍有 assumption 只给 warning，不改变 blocking / ready。
MCP 对应工具为 `requirement_context`（只读）与 `propose_requirement`（只写提案，不批准、不应用）；
Web 版本页有同源「需求论证」分节。协议口径见 [实现决策](docs/实现决策.md) §50。

### 开题：从原始材料到版本定义

开题把「这一版要定义什么」写成一份 `inception-draft/v1`：版本交付与预期、来源支撑的论证、待回答问询，
以及可选的版本树结构（内嵌 `version-draft/v1`，只编译结构阶段）。它只把草案编译成**一条**
`record_proposal`；不批准、不应用、不执行内嵌命令。

```bash
# 0. 先把 PRD 原文记成来源（--from 只在本地读文件）
cat > prd.md <<'MD'
登录：玩家不知道怎么开始登录。

边界：本版不做第三方登录。
MD
node packages/cli/bin/rdhub.mjs source add --from prd.md --title "登录 PRD" --reason "V1 开题材料"

# 1. 读开题上下文（只读）：来源与分块引用、承诺子句、目标与事项、现有论证、未答问询、
#    facts、显式截断、规则、合法空骨架与草案合同；baseRevision 取这里的 revision。
#    --source 只收紧来源与来源 fact；--limit 是每节上限；--out 只写本地文件。
node packages/cli/bin/rdhub.mjs inception context V1.0
node packages/cli/bin/rdhub.mjs inception context V1.0 --source "登录 PRD" --limit 50 --json --out inception-context.json

# 2. 导出骨架（只读）：基线 / 版本 id / 空数组；--source 只填一条带真实来源块引用的 TODO 占位，
#    未填写前 check 会报 todo_placeholder（blocking）。
node packages/cli/bin/rdhub.mjs inception draft V1.0 --source "登录 PRD" --out inception.json

# 3. 编辑 inception.json：baseRevision 换成上一步的 revision（示例里的 2 只是占位），
#    <来源 id> 换成 source add 输出的来源 id。填 reason / delivery / expectation /
#    requirements / inquiries，可选嵌入 draft（这里只编译结构阶段）。
cat > inception.json <<'JSON'
{
  "schemaVersion": "inception-draft/v1",
  "version": "V1.0",
  "baseRevision": 2,
  "reason": "用登录 PRD 定义 V1",
  "intent": "从原始材料写出版本定义",
  "delivery": "玩家可以完成登录并看到失败提示",
  "expectation": "正确账号能进入，错误密码有明确提示",
  "requirements": [
    {
      "kind": "problem",
      "text": "玩家不知道怎么开始登录",
      "sourceRefs": ["source:<来源 id>:c1"]
    },
    {
      "kind": "boundary",
      "text": "本版不做第三方登录",
      "sourceRefs": ["source:<来源 id>:c1"]
    },
    {
      "kind": "evidence",
      "text": "版本交付子句已存在",
      "refs": ["clause:delivery"]
    }
  ],
  "inquiries": [
    {
      "question": "登录失败是否要区分账号不存在与密码错误？",
      "options": [
        { "label": "区分" },
        { "label": "不区分", "tradeoff": "更少的信息泄露" }
      ],
      "recommendationIndex": 1,
      "blocking": false
    }
  ],
  "draft": {
    "draftId": "v1-login",
    "version": "V1.0",
    "goals": [
      {
        "key": "login",
        "name": "登录可用",
        "content": "玩家能完成登录",
        "items": ["login-api"],
        "serves": ["delivery"]
      }
    ],
    "systems": [{ "key": "auth", "name": "认证服务" }],
    "items": [
      {
        "key": "login-api",
        "name": "登录接口",
        "system": "auth",
        "criteria": ["正确账号返回成功"]
      }
    ]
  }
}
JSON

# 4. 检查并逐条预演（只读）：结构 / 引用 / 基线 / 内嵌版本草案 / 命令；有 blocking 时退出码 1
node packages/cli/bin/rdhub.mjs inception check --from inception.json

# 5. 提案预演（与 check 同一份 findings，不落库；可带提案身份）
node packages/cli/bin/rdhub.mjs inception propose --from inception.json --dry-run --id proposal:v1-inception

# 6. 成案：只写一条 record_proposal，不批准、不应用
node packages/cli/bin/rdhub.mjs inception propose --from inception.json \
  --id proposal:v1-inception --reason "V1 开题"

# 7. 人批准并应用：批准只授权，应用后才落交付 / 预期 / 论证 / 问询 / 结构命令
node packages/cli/bin/rdhub.mjs plan approve proposal:v1-inception --reason "同意"
node packages/cli/bin/rdhub.mjs plan apply proposal:v1-inception

# 8. 读回：现有论证、未答问询、目标与事项应出现在上下文里
node packages/cli/bin/rdhub.mjs inception context V1.0
```

固定顺序：版本交付 `update_node` → 预期 `set_version_expectation` → `record_requirement[]` →
`record_inquiry[]` → 内嵌草案的结构阶段 `create_goal[] → create_node[]`。交付 / 预期只在有变化时生成命令；
命令总数 1–49 条，超过必须按阶段拆分。

**固定边界**：

- **开题草案是材料，不是需求验证**：`sourceRefs` 命中来源块、`refs` 命中事实索引只说明引用了哪条材料，
  不证明论证为真、需求已验证，也不证明版本可以完成。
- **提案不是批准**：`inception propose` 只写 `record_proposal`；`plan approve` 才写批准，代批也只追加批准。
- **批准不是应用**：`plan approve` 不执行内嵌命令；只有 `plan apply` 整批原子应用。
- **开题不新增门禁**：不改变 `ready / complete / work close / ship`，不新增验收条件、证据、进度或完成规则；
  blocking 问询只是注意力级别。
- **上下文不调用 LLM，也不自动生成草案**：`inception context` 只组合既有投影、规则、空骨架与草案合同，
  不选择目标或事项；内容由人或 Agent 填写。
- **已提案不是已定义**：提案存在（甚至已批准）都不等于版本已定义；以应用后的读回为准。

已知缺口（都不是已有能力）：不会自动生成草案（骨架是空信封，`--source` 只是 TODO 占位）；内嵌版本草案
只编译结构阶段，接线阶段另走 `draft propose --phase wiring`，两阶段不是原子的；命令上限 49 条，没有
开题专用的批量 / 应用入口（应用仍是 `plan apply`，一次一份提案）；`inception check` 只接受 `--from` /
`--json`；来源与目标 / 事项 / 验收条件没有对齐，`assumption` 的可证伪条件也没有跟踪或自动验证；Web 版本页
「开题」只读，MCP 只有 `inception_context`（只读）与 `propose_inception`（只成案），都不能批准 / 应用。
协议口径见 [实现决策](docs/实现决策.md) §67。

### 作业单与结果回收：作业单是投影，提交只成案

```bash
# 1. 生成作业单（只读）：brief / work / verification / capture 的定长切片 +
#    submission 合同（白名单操作、上限、模板与后续步骤）
node packages/cli/bin/rdhub.mjs work assign <事项>
node packages/cli/bin/rdhub.mjs work assign <事项> --limit 10 --json > assignment.json

# 2. 按 submission.template 填写 result.json：operations 至少 1 条，操作只允许
#    set_progress / add_progress_record / submit_evidence / record_check / record_verification
cat > result.json <<'JSON'
{
  "schemaVersion": "submission/v1",
  "item": "<事项>",
  "reason": "本次提交解决了什么",
  "baseRevision": 12,
  "operations": [
    { "type": "add_progress_record", "kind": "implementation", "content": "实现登录校验" },
    { "type": "submit_evidence", "uri": "artifact://login", "criterionIds": ["<条件 id>"] }
  ]
}
JSON

# 3. 预演：结构 / 槽位 / 基线 / 引用 + 命令层预演，不落库
node packages/cli/bin/rdhub.mjs work submit <事项> --from result.json --dry-run

# 4. 成案：只写一条 record_proposal，内嵌命令不执行
node packages/cli/bin/rdhub.mjs work submit <事项> --from result.json

# 5. 人批准并应用后才追加进度 / 记录 / 证据 / 检查 / 验证事件
node packages/cli/bin/rdhub.mjs plan approve <提案 id> --reason "同意提交"
node packages/cli/bin/rdhub.mjs plan apply <提案 id>
```

**作业单是投影，不是验收单；提交只成案，不是完成。** `assignment/v1` 只组合既有
brief / work / verify / capture 投影，每节有上限并显式保留 `total / truncated`；它只读，
不写 state、不产生事件，同一 revision 输出稳定。`submission/v1` 只编译上面五种既有命令，
统一包进 `record_proposal`：不包含完成、取消、删除、状态流转或目标修改，也不批准、不应用、
不执行内嵌命令。`baseRevision` 过期固定返回 `VERSION_CONFLICT`；槽位重复、条件 / 证据不属于
该事项、超过上限都在落库前拒绝。`record_check` 的退出码与输出是提交者提供的事实，不是服务端
执行证明；`submit_evidence` 可以按既有命令标记条件 `met`，但完成仍要过验收门禁与 `complete_node`。
MCP 对应 `work_assignment`（只读）与 `propose_submission`（只写提案，不批准、不应用）；
Web 事项详情有同源「作业单」分节。协议口径见 [实现决策](docs/实现决策.md) §54。

### 完成契约：人声明标准，完成时检查，满足不是验收

```bash
# 1. 记录策略（人执行；Agent 会被命令层拒绝）：1–8 条要求码，最新一条完全替换旧策略
node packages/cli/bin/rdhub.mjs policy record <版本> \
  --require require_check --require require_independent_review \
  --reason "本版本完成前必须满足的标准"

# 2. 读回（只读）：来源版本 / 事件 / 记录者 / 逐条要求现状 / 未满足项与关闭命令
node packages/cli/bin/rdhub.mjs policy <版本|事项>
node packages/cli/bin/rdhub.mjs policy <版本> --json

# 3. 预演：走同一命令层，显示这条策略落地后会卡住多少必要条件，不落库
node packages/cli/bin/rdhub.mjs policy record <版本> \
  --require require_verification --reason "..." --dry-run

# 4. 完成：验收通过之后才检查策略；版本还要先有针对当前 revision 的 ship 裁决
node packages/cli/bin/rdhub.mjs complete <节点> --reason "验收与策略都通过"
```

要求码固定为 8 个：`require_check`、`require_independent_review`、`require_verification`、
`require_challenge`、`require_no_open_findings`、`require_experience_pass`、
`require_no_blocking_delivery`、`require_promise_proof_supported`；前五个约束事项 / 系统 / 版本子树，
后三个只在版本目标上评估。策略记录在版本上，事项沿父链继承所属版本的最新策略，系统不继承；
没有策略时默认不额外约束。

**边界**：策略满足不是验收通过，也不是完成证明——`complete_node` 仍先要求 `review`、必要验收
条件全 `met`、必要子目标完成；版本还要求当前 revision 的 ship 裁决。策略未满足不是 `hold`：
它不改变交付裁决，也不会自动解除 `hold`；记录策略会推进 revision，使旧 ship 过期，补齐后要重新
裁决。未知不算满足：没有检查 / 审查、`unknown`、`stale`、`unattempted`、`refuted` 都不通过；
关闭提示只是下一条命令，不会自动执行。Agent 不能记录策略（`APPROVAL_REQUIRED`），只能只读消费，
把未满足项当作待办。协议口径见 [实现决策](docs/实现决策.md) §55。

### 授权与代批：策略是人的预先授权，代批只覆盖可逆白名单

```bash
# 1. 记录授权（人执行；Agent 会被命令层拒绝）：固定授权码 1–3 条，
#    单份提案最多 1–20 条命令，累计最多 1–100 次批准
node packages/cli/bin/rdhub.mjs authority record \
  --grant delegate_memory --grant delegate_inquiry \
  --max-commands 5 --max-approvals 20 \
  --reason "记忆与问询整理可代批"

# 2. 读回监督台账（只读）：当前授权 / 预算 / 策略与代批历史 / 启发式提示
node packages/cli/bin/rdhub.mjs authority
node packages/cli/bin/rdhub.mjs authority --json

# 3. 只读评估一份提案能否代批：逐条覆盖、禁止命令、预算
node packages/cli/bin/rdhub.mjs authority check <提案 id>

# 4. 影响预览：假设采用某策略，历史提案中多少份会被代批（不落库）
node packages/cli/bin/rdhub.mjs authority preview \
  --grant delegate_memory --max-commands 5 --max-approvals 20

# 5. 撤销：记录空授权；历史保留，已批准 / 已应用批次不追溯
node packages/cli/bin/rdhub.mjs authority record --revoke --reason "停止代批"
```

固定授权码与可代批命令：

| 授权码 | 覆盖命令 |
| --- | --- |
| `delegate_memory` | `record_conclusion`、`retract_conclusion`、`record_assumption_review` |
| `delegate_inquiry` | `record_inquiry`、`answer_inquiry` |
| `delegate_capture` | `set_progress`、`add_progress_record`、`record_change` |

**代批条件**：Agent 记录提案时，若当前策略未撤销、每条命令都被已授权码覆盖、没有禁止代批的命令、
提案检查没有 blocking、命令数不超过上限且批准预算未用尽，则同一命令内自动追加 `plan.approved`；
否则退化为普通提案，等人工批准。代批只写批准，不应用提案。

**边界**：

- 策略是人的预先授权，不是 AI 自批：Agent 不能记录、替换或撤销策略；`record_delegation_policy` 是人专属命令。
- 代批只覆盖可逆白名单：不包含状态流转、完成、取消、删除、审查、交付裁决、风险处置或提案生命周期。
- 不替代验收、审查或交付裁决：验收门禁、独立审查、ship / hold 与 `complete_node` 的校验都不变。
- 预算是信任上限，不是安全证明：`maxApprovals` 的已用数按全部批准计（含人工），是保守上界；
  它不证明批准来自委派，也不证明提案正确。
- 撤销不追溯已应用批次：空授权只从新策略事件起生效；之前的批准、`delegatedBy` 与已应用命令保持不变。
- 代批事件可追溯到策略：`plan.approved` 带 `delegatedBy: { policyId, grantCodes, policyEventId }`，
  台账按策略聚合代批历史。

Web 在计划审查页提供「授权与监督」分节；MCP `delegation_context` 只读同一台账。
协议口径见 [实现决策](docs/实现决策.md) §56。

### 决策：决定是事实，不是执行证明

`decision/v1` 把「要选什么、有哪些选项、选了之后执行哪些命令、为什么选」记成只追加事实；
`decision-context/v1` 把当前事实 / 选项 / 推荐 / 既有决定 / 开放问询与提案收成只读简报，
`decision-draft/v1` 是据此填写的草案，`decide propose` 只把草案落成一条 `record_proposal`。

```bash
# 1. 写 decision-draft/v1 并预演 / 记录（只追加 decision.recorded）
cat > decision.json <<'JSON'
{
  "schemaVersion": "decision-draft/v1",
  "decisionId": "decision:login-session",
  "title": "登录采用哪种会话方案",
  "question": "这一版登录保持哪种会话方式？",
  "reason": "影响鉴权实现与后续扩展",
  "options": [
    { "key": "cookie", "label": "Cookie 会话", "tradeoff": "实现快，跨端需另做适配",
      "commands": [{ "type": "change_status", "nodeId": "<事项 id>", "to": "in_progress" }] },
    { "key": "token", "label": "Bearer Token", "commands": [] }
  ],
  "recommendation": "cookie",
  "refs": ["node:<事项 id>"],
  "revisitWhen": "登录量或跨端需求明显变化后"
}
JSON
node packages/cli/bin/rdhub.mjs decide record --from decision.json --dry-run
node packages/cli/bin/rdhub.mjs decide record --from decision.json

# 2. 读回投影 / 简报（只读）
node packages/cli/bin/rdhub.mjs decide --json
node packages/cli/bin/rdhub.mjs decide context --target decision:login-session --limit 5

# 3. 人裁决：resolve_decision 与所选选项的可逆命令同批原子提交
node packages/cli/bin/rdhub.mjs decide resolve decision:login-session --option cookie --reason "复用现有会话"

# 4. 从简报导出草案骨架，再转成待批提案（只成案，不批准、不应用）
node packages/cli/bin/rdhub.mjs decide draft --target item:<事项 id> --out decision-draft.json
node packages/cli/bin/rdhub.mjs decide propose --from decision-draft.json --dry-run
node packages/cli/bin/rdhub.mjs decide propose --from decision-draft.json

# 5. 回访：只追加 decision.revisited（不重开 / 不裁决 / 不取代）
node packages/cli/bin/rdhub.mjs decide revisit decision:login-session --reason "登录量变化，复核会话方案"
```

**边界**：

- **决定是事实，不是执行证明**：`record_decision` 只追加 `decision.recorded`，不改事项状态、验收条件、证据或进度；`resolve_decision` 自身只追加 `decision.resolved`。CLI / Web 裁决时把 `resolve_decision` 与所选选项的可逆命令放进**同一批**提交，整批原子；单独提交 `resolve_decision` 不会自动执行选项命令。投影里 `executedCommandCount` / `commandCountMatches` 只是只读标记，不是门禁。
- **只有可逆命令可直接裁决**：选项禁止嵌套 `record_decision` / `resolve_decision` / `revisit_decision` / `record_proposal` / `resolve_proposal` 元命令；固定不可逆 / 受限集合（`complete_node` / `cancel_node` / `delete_node` / `resolve_decision` / `revisit_decision` / `record_decision` / `record_proposal` / `resolve_proposal`）的选项可以记录，但不能由 `resolve_decision` 直接执行，必须另转提案，由人批准并应用。
- **Agent 只能记录决定或提案，不能裁决**：`resolve_decision` 对 Agent 一律 `APPROVAL_REQUIRED`；授权白名单也不覆盖决定或裁决，代批不会替人做出决定。
- **回访只是提示，不是门禁**：`revisit_decision` 只追加 `decision.revisited`，不重开、不重新裁决、不取代；只有「已裁决 + 带 `revisitWhen` + 之后有项目事件」才派生回访候选，不判断条件语义或日期；回访候选只在 Inbox 以 info 提示，不阻断任何命令；已被取代的决定不能裁决或回访。
- **记忆条目是派生，不是第二本账**：每条决定派生一条 `decision_record` 记忆，裁决后更新同一条，`supersedes` 链把旧决定标为 superseded；只读派生、不写事件，不能对派生条目执行 `memory retract`（撤回只针对显式结论）。
- **不替代验收、审查、交付裁决或委派授权**：决定不把验收条件标 `met`、不替代证据、独立审查、`delivery.recorded` 的 ship / hold 或授权策略；选项命令仍走各自命令层校验与门禁。它与范围决定（§40）、风险处置（§30）、交付裁决（§29）是不同事实，不统一、不互相替代。
- **已知缺口**：
  - CLI `decide revisit` 处理器与帮助已存在，但主分派尚未接入 `revisit`，当前 `rdhub decide revisit` 会落到只读 `rdhub decide` 投影；核心 `revisit_decision` 命令、schema、回放候选与 Inbox 回访条目已存在。
  - `record_proposal` 的 schema 内嵌命令白名单仍用基础命令集，未包含 `record_decision`，因此 HTTP 写入 `decide propose`（非 `--dry-run`）与 MCP `propose_decision` 真实写入会被 Zod 拒绝；核心 `decisionProposalCommand` 与 `--dry-run` 正常。`decide record` 的顶层 `record_decision` 不受影响。
  - Web 只有 Inbox 的决定卡、决定简报与裁决对话框，没有决定创建 / 草案 / 提案面板；Web 裁决批次未携带 `planId`，投影中的执行计数核验字段为 `null`。
  - 回访不自动触发、不判断条件语义，也不按日期检查；人专属策略命令未列入 `resolve` 的固定不可逆集合。详见 [实现决策](docs/实现决策.md) §58。

协议口径见 [实现决策](docs/实现决策.md) §58。

### 回合：工作事实容器，不是验收、门禁或租约

`round/v1` 把「这一轮要做什么、为什么开、窗口里发生了什么、收尾留下什么」记成只追加事实：
`round.opened` / `round.closed` 按 `roundId` 配对，同一事项同时最多一个开放回合。回合不是验收、
不是门禁、不是租约，也不替代 `thread/v1` 从工作事件派生的回合。

```bash
# 1. 开启回合：只追加 round.opened，不改事项状态 / 条件 / 证据 / 进度
node packages/cli/bin/rdhub.mjs round open <事项> --intent "排查登录失败" --reason "用户反馈"

# 1b. 开局带契约：round.opened 与 work.contract_recorded 同批原子写入
#     （契约是事项级最新契约，不属于这个回合；条件必须属于该事项）
node packages/cli/bin/rdhub.mjs round start <事项> --intent "排查登录失败" --reason "用户反馈" \
  --criterion <条件 id> --stop "验收通过"
# 可选：--assumption "没有并发改动"

# 2. 读回合上下文（只读）：当前开放 / 最近关闭、窗口事实计数，以及租约 / 契约 /
#    作业单摘要 / 收尾上下文 / 旧线程回填的定长切片
node packages/cli/bin/rdhub.mjs round show <事项>
node packages/cli/bin/rdhub.mjs round show <事项> --json

# 3. 收口提案：submission/v1 结果 + close_round 合成一条 record_proposal；
#    --dry-run 只校验与预演，批准并应用后提交事实与 round.closed 同时出现
node packages/cli/bin/rdhub.mjs round finish <事项> \
  --from result.json --summary "登录已修复" --reason "已验证"

# 4. 或直接结束回合：只追加 round.closed，窗口由 roundId 配对固定；没有开放回合时拒绝
node packages/cli/bin/rdhub.mjs round close <事项> --summary "登录已修复" --reason "已验证"
```

- **边界**：回合是工作事实容器，不是验收、不是门禁、不是租约。它不写 `met`、证据、进度或状态，
  不阻断 `complete`、`work close` 或版本 `ship`；唯一约束是同一事项最多一个开放回合、没有开放
  回合不能关闭。它不认领 / 续租 / 交还租约，`round show` 的 `leases` 分节只是 `work-lease/v1`
  的定长切片。
- **窗口**：只统计固定事实（`progress_record.added` / `evidence.submitted` / `criterion.checked` /
  `challenge.recorded` / `verification.recorded` / `review.recorded`），按 `(open, close]`、
  事项 `nodeId`、固定顺序输出，零也保留。事件不带 `roundId`，所以计数不是事实归属，也不判断
  事实是否有效或通过。
- **与 `thread/v1` 的边界**：线程回合按 `work:<事项>:<revision>` 从工作事件派生（裁决 / 回流 /
  命令 / 产出），仍是 Inbox、议程、任务板与收工窗口等消费方的来源；两种回合不合并、不互相
  替代。只有事项完全没有 `round/v1` 回合时，`round show` 才用 `thread/v1` 回填 `legacy`。
- **与契约 / 收工 / 作业单的边界**：`round show` 的 `contract` / `assignment` / `capture` 分节
  是事项级既有投影的定长切片，不按回合窗口过滤。`round start --criterion ... --stop ...`
  只是把一条 `record_work_contract` 与 `round.opened` 同批写入，写下的仍是**事项级最新契约**，
  不是回合专属账本：契约不带 `roundId`，不随回合关闭消失，`round show` 的 `contract` 分节
  始终显示该事项的最新契约。已有开放回合时再带契约参数会被明确拒绝，改用 `rdhub work contract`。
  契约与 `ack`、收工草案、作业单 / 提交合同仍各自独立：`round open` / `round close` 不写契约、
  不生成收工草案、不完成事项，也不产生 `work` 裁决或 handoff。
  `handoff/v1` 与 `assignment/v1` 的 `round` 分节只是读取 `round/v1` 的当前 / 上一回合与遗留项。
- **回合包与收口提案**：`round start` 输出的 `round-start/v1` 是只读投影，不是作业单：
  它只把回合 id、契约状态、作业单裁决、阻断原因、提交操作数与下一步命令收成定长切片，
  完整明细仍看 `round show`。`round finish` / `propose_round_finish` 只把「提交结果 + 关闭」
  合成一条 `record_proposal`；`propose_round_close` 只把关闭结论成案。一条提案是一个
  **审查批次**，不是验收结论。批准并应用后才会出现提交事实与 `round.closed`。关闭回合
  只是结束工作事实窗口，**不是完成事项**：完成仍要过验收门禁与 `complete_node`。
- **Agent 面**：MCP 回合工具为 `round_context`（只读，与 `round show` 同源）、
  `round_start`（无开放回合时写 `open_round`，已有开放回合只读；不写契约）、
  `propose_round_close`（只写一条 `record_proposal`，内嵌 `close_round`）与
  `propose_round_finish`（把 `submission/v1` 提交命令与 `close_round` 合成一条提案）。
  四个工具都不批准、不应用、不执行内嵌命令；批准并应用后才出现对应事实。
- **已知缺口**：Web 事项详情有推进回合分节与收口提案预演 / 提交，但只提交一条
  `record_proposal`，批准与应用仍在预审提案页；CLI 没有通用 `round propose`，
  `round show` 也不暴露 `--limit`（MCP 才有）。

协议口径见 [实现决策](docs/实现决策.md) §59、§60。

### 并行开工：波次是建议，不是锁

`work-parallel/v1` 回答「版本子树里哪些未完成叶子可以同时开工」，是只读投影：
版本子树内的未删除叶子先按终态 / 占用 / 待审查分类，再按未完成前置分层，
同层内按声明路径冲突与未知足迹规则串行成波次。它不新增表、列或事件类型，
也不改变 `ready / complete / work close / ship`。

```bash
# 1. 读并行建议（只读）：波次、冲突、occupied / review / blocked / excluded、
#    计数与截断；--limit 1..100（默认 10），只截断分节，counts 仍是全量
node packages/cli/bin/rdhub.mjs parallel <版本>
node packages/cli/bin/rdhub.mjs parallel <版本> --limit 20 --json

# 2. 整批认领一个波次：只生成既有 claim_work，同批原子提交
#    --ttl 5–1440 分钟（默认 60）；--dry-run 走同一批量预演，不落库
node packages/cli/bin/rdhub.mjs parallel claim <版本> --wave 1 \
  --session "agent-a" --ttl 120 --reason "开工" --dry-run
node packages/cli/bin/rdhub.mjs parallel claim <版本> --wave 1 \
  --session "agent-a" --ttl 120 --reason "开工"

# 3. 整批交还一个波次：只生成既有 release_work；归属与 --force 仍由命令层判断
node packages/cli/bin/rdhub.mjs parallel release <版本> --wave 1 --reason "收工" --dry-run
node packages/cli/bin/rdhub.mjs parallel release <版本> --wave 1 --reason "收工"

# 4. 并行上下文（只读）：work-parallel/v1 全部字段 + 稳定事实 ref +
#    parallel-draft/v1 合同（CLI 暂不支持 --limit；MCP parallel_context 支持）
node packages/cli/bin/rdhub.mjs parallel context <版本> --json

# 5. 成案：parallel-draft/v1 → 一条 record_proposal（内嵌 declare_item_paths /
#    record_inquiry）；baseRevision 必须等于当前 revision，refs 必须命中上下文事实
cat > parallel-draft.json <<'JSON'
{
  "schemaVersion": "parallel-draft/v1",
  "version": "<版本>",
  "baseRevision": 12,
  "reason": "补齐并行足迹",
  "operations": [
    {
      "type": "declare_item_paths",
      "item": "<事项>",
      "paths": ["packages/core/src"],
      "reason": "核心代码",
      "refs": ["item:<事项>", "wave:1"]
    }
  ]
}
JSON
node packages/cli/bin/rdhub.mjs parallel propose --from parallel-draft.json --dry-run
node packages/cli/bin/rdhub.mjs parallel propose --from parallel-draft.json
node packages/cli/bin/rdhub.mjs plan approve <提案 id> --reason "同意"
node packages/cli/bin/rdhub.mjs plan apply <提案 id>
```

- **边界：并行是建议，不是锁；路径声明是意图，不是覆盖证明；租约不是门禁。**
  `work-parallel/v1` 的 `boundary` 恒为 `advisory: true / lock: false / gate: false`；
  它不写 state、不产生事件、不改 revision，也不改变 `ready / complete / work close / ship`。
- **波次算法**：先按未完成前置做拓扑分层（层级是下界，前置必须严格更早）；
  再按事项顺序逐个落波：候选波次从层级开始，若该波已有与它冲突的成员就加一波。
  冲突来自声明路径相等或目录前缀重叠，或任一方未声明路径但双方同系统。
  同一波次只表示没有已知冲突，不保证现实不冲突：贪心分层不是最优调度，
  跨系统的未知足迹也只提示。
- **未知足迹**：双方都声明路径时看路径重叠；任一方未声明时，同系统保守串行，
  跨系统只给 warning 并明确「不声称安全」；已声明但为空同样只提示。
  **空声明不等于没有足迹，未知永远不当作安全。**
- **租约**：`parallel claim|release` 只生成既有 `claim_work|release_work`，
  不新增领域命令或事件；波次成员按「忽略租约」的视角计算，同一批不会因认领而漂移。
  本会话已持有的条目只报 `already_claimed`（不续租）；任一事项被他人持有则整批拒绝；
  交还同样整批校验，Agent 只能交还自己的租约。租约只是事实，不是并发锁。
- **Agent 与 Web**：MCP `parallel_context`（只读）与 `propose_parallel`（只成案）；
  Web 版本页「并行开工」分节与 CLI 同源，只读分组，不提供认领 / 交还 / 批准 / 应用。
- **已知缺口**：Web 不能认领或交还；MCP 没有认领 / 交还工具；CLI `parallel context`
  没有 `--limit`（MCP 有）；只按声明路径与系统关联估计足迹，不读改动记录推断真实足迹，
  也没有 glob / 语义归属；租约不会自动续期，也没有跨版本调度。

协议口径见 [实现决策](docs/实现决策.md) §63。

### 班次：建议不是锁，报告不是裁决

`work-shift/v1` 回答「这一班要做什么」：复用 `work-parallel/v1` 的版本解析、波次、
冲突与 occupied / review / blocked / excluded 分类，只追加班次 id、选中波次、逐事项的
验收门禁摘要、开放回合、有效租约、契约状态与预期的人判断。`shift-report/v1` 回答
「这一班留下了什么」：按班次 id（提案 id / `planId`）或「版本 + 波次的最新已应用提案」
定位，成员只来自该 `planId` 下的 `work.claimed` / `round.opened`，逐事项汇总回合窗口、
未决项、契约偏差、验收、开放发现 / 问询、租约与班次之后的提案，并给出固定 closeout 提示。

它不新增表、列或事件类型：**班次身份就是提案的 `planId`**（`shift start` 令
`proposalId = planId = shiftId`），没有班次实体表，也没有班次事件；唯一写入仍是一条
`record_proposal`。

```bash
# 1. 读班次建议（只读）：这一班做什么；--wave 默认第一波，--limit 1..100（默认 10）
node packages/cli/bin/rdhub.mjs shift <版本>
node packages/cli/bin/rdhub.mjs shift <版本> --wave 2 --limit 20 --json

# 2. 读班次上下文（只读）：work-shift/v1 全部字段 + 基线 revision +
#    稳定事实 ref（版本 / 波次 / 事项 / 条件 / 冲突 / 路径 / 租约 / 回合 / 问询）+
#    shift-draft/v1 合同；不自动生成草案，也不调用 LLM
node packages/cli/bin/rdhub.mjs shift context <版本> --wave 1 --json

# 3. 写 shift-draft/v1：operations 1–49 条，只允许 claim_work / open_round /
#    record_work_contract / record_inquiry；refs 只能引用上一步的 facts[].ref
cat > shift-draft.json <<'JSON'
{
  "schemaVersion": "shift-draft/v1",
  "version": "<版本>",
  "baseRevision": 12,
  "wave": 1,
  "operations": [
    {
      "type": "claim_work",
      "item": "<事项>",
      "ttlMinutes": 120,
      "session": "agent-a",
      "reason": "开工",
      "refs": ["item:<事项>", "wave:1"]
    },
    {
      "type": "record_work_contract",
      "item": "<事项>",
      "criteriaIds": ["<条件 id>"],
      "intent": "完成登录修复",
      "stopConditions": ["验收通过"],
      "reason": "本回合",
      "refs": ["criterion:<事项>:<条件 id>"]
    }
  ]
}
JSON

# 4. 校验并预演：只解析、校验引用、编译成既有命令并 simulatePlan，不落库；
#    有 blocking 时退出码 1
node packages/cli/bin/rdhub.mjs shift check --from shift-draft.json

# 5. 成案：只有一条 record_proposal（提案 id 与变更集 id 都是班次 id）；
#    --dry-run 只预演；不批准、不应用、不执行内嵌命令
node packages/cli/bin/rdhub.mjs shift start --from shift-draft.json --dry-run
node packages/cli/bin/rdhub.mjs shift start --from shift-draft.json
node packages/cli/bin/rdhub.mjs plan approve <班次 id> --reason "同意"
node packages/cli/bin/rdhub.mjs plan apply <班次 id>

# 6. 读班次回执（只读）：这一班留下了什么；--id 精确到班次，
#    否则取版本 + 波次的最新已应用提案；--limit 1..100（默认 10）
node packages/cli/bin/rdhub.mjs shift report <版本>
node packages/cli/bin/rdhub.mjs shift report <版本> --wave 1 --id <班次 id> --limit 20 --json
```

- **边界：班次是建议，不是锁；提案是审查批次，不是执行；报告是投影，不是裁决。**
  `work-shift/v1` / `shift-report/v1` 的 `boundary` 恒为 `advisory: true / lock: false /
  gate: false`（回执另带 `readOnly: true / writes: []`）；建议与上下文不写 state、不产生
  事件、不改 revision，也不改变 `ready / complete / work close / ship`。班次不替代验收、
  独立审查或交付裁决，也不是第二个任务台：回执只回执本版本视野内的事项与后续提案。
- **无调度、无抢占、无自动续租、无强制中断**：班次不分配工作、不排队、不抢占、不续租、
  不撤销租约、不关闭回合，也不会杀死 Agent。**停止条件是约定，不是强制中断**：
  停止码（`empty / conflict / occupied / review_pending / acceptance_pending / blocked`）只是投影提示，
  契约里的 `stopConditions` 也只是文本约定；系统不强制执行，遵守靠人与 Agent。
- **班次身份 = `planId`**：`shiftId` 形如 `shift:<版本 id>:w<波次>:r<revision>`，
  `shift start` 写入的提案 `proposalId` 与 `planId` 都等于它；回执的成员事件按 `planId`
  归属。没有班次表、班次列或班次事件类型。
- **草案只成案**：`shift-draft/v1` 只允许认领、开回合、记录契约、记问询，明确不包含完成、
  取消、删除、状态流转、交还租约或提案裁决；`refs` 只是草案引用，不进入命令。基线过期或
  `refs` 未命中都是 blocking，不构造半成品提案。
- **Agent 与 Web**：MCP `shift_context`（只读）、`propose_shift`（只成案，`dryRun` 只校验）、
  `shift_report`（只读）；Web 版本页「班次」页签与 CLI 同源，只做标签、分组与文案，
  不提供认领、启动、批准或关闭入口。
- **已知缺口**：没有共享调度器、抢占、自动续租或跨版本协调；班次本身不认领 / 交还，
  停止条件不被强制执行；回执的 closeout 只是静态提示与命令模板，不保证当前状态仍可执行；
  成员只按 `planId` 与 `work.claimed / round.opened` 归属，事件不带班次或回合 id；
  CLI `shift` 用墙钟判断租约过期，`shift context / report` 用项目更新时间，同一 revision
  可能对 occupied 分类不同。

协议口径见 [实现决策](docs/实现决策.md) §64。

### 判断正门：一个案件完成一次裁决

```bash
# 1. 读下一条案件（只读）：目标、按序命令、检查、diff、判断台、选项与后果、未知项、保守建议
node packages/cli/bin/rdhub.mjs case
node packages/cli/bin/rdhub.mjs case --version <版本> --json

# 2. 指定目标（提案 / 问询 / 发现 / 决定 / 回合 / 风险 / 交付）：
#    帮助里仍以 [<提案>] 简写；解析与 case apply 同口径
node packages/cli/bin/rdhub.mjs case <目标>

# 3. 附外部论证 case-narrative/v1（材料，不是裁决；只在本次输出渲染，不落库）：
#    每条论证必须引用本案已有事实 id；坏叙事整份拒绝，不半信半疑地渲染
node packages/cli/bin/rdhub.mjs case <目标> --narrative narrative.json

# 4. 执行案件里的一个显式选项（语法与 rdhub --help 一致）：
node packages/cli/bin/rdhub.mjs case apply [<目标>] --option <key> [--reason <原因>] \
  [--answer-text <回答>] [--review-at <YYYY-MM-DD>] [--round-summary <摘要>] \
  [--work-goal <目标>] [--yes] [--dry-run] [--json]

# Demo：提案 → 批准 → 预演应用 → 应用 → 下一条
node packages/cli/bin/rdhub.mjs case <提案>
node packages/cli/bin/rdhub.mjs case apply <提案> --option approve --reason "同意"
node packages/cli/bin/rdhub.mjs case apply <提案> --option apply --dry-run
node packages/cli/bin/rdhub.mjs case apply <提案> --option apply
node packages/cli/bin/rdhub.mjs case

# 其它目标走同一条路径（问询选项下标 0 基）：
node packages/cli/bin/rdhub.mjs case apply <问询> --option answer:0 --reason "先做"
node packages/cli/bin/rdhub.mjs case apply <发现> --option resolve:fixed --reason "已修复"
node packages/cli/bin/rdhub.mjs case apply <回合事项> --option round-close \
  --round-summary "本轮完成" --reason "收口"
node packages/cli/bin/rdhub.mjs case apply risk:<风险> --option dispose:mitigate \
  --reason "加监控" --review-at 2026-12-31

# 人专属选项（决定裁决、最终受理、交付裁决）必须 --yes 显式确认：
node packages/cli/bin/rdhub.mjs case apply <决定> --option decide:<选项> --reason "采用" --yes
node packages/cli/bin/rdhub.mjs case apply delivery:<版本> --option delivery:hold \
  --reason "暂缓交付" --yes

# 兼容写法：目标写在 apply 之前
node packages/cli/bin/rdhub.mjs case <提案> apply --option apply
```

`case/v1` 是单目标的最小充分案件：目标是提案 / 问询 / 发现 / 决定 / 回合 / 风险 / 交付之一，
分节原样来自判断台与各既有投影，并给出按序命令与不可逆标记、检查、diff、选项与后果、未知项与
唯一保守建议。没有待判断事实时显式 `status=empty`，不伪造案件。`case` 只读；`case apply` 是同一
目标上的显式动作：省略目标时两者都取下一条，指定目标时都走同一个案件入口；它把选中的选项编译
成既有命令批次，带当前 revision 的乐观锁提交，`--dry-run` 只做服务端预演、不落库。

选项按目标固定：提案 `approve / reject / apply`（只读 `hold`），问询
`answer:<n> / answer-text`（只读 `open / hold`），发现
`resolve:<fixed|accepted|deferred|invalid>`（只读 `open / hold`），决定 `decide:<选项>`
（只读 `open`），回合 `round-close / work:<accept|rework|redirect>`（只读 `open`），风险
`dispose:<accept|mitigate|watch>`（只读 `open`），交付 `delivery:<ship|hold>`（只读 `open`）。
`open` / `hold` 不写命令，`case apply` 不接受它们。**批准只写 `plan.approved`，驳回只写
`plan.rejected`，应用才提交已批准提案的命令与 `planId` 元信息**；风险处置可带复核点，发现只有
`deferred` 接受复核点，交付裁决不接受 `--review-at`。

`case-narrative/v1` 只是附加材料：`claims[]` 每条都必须逐句引用本案已有的事实 id，
`recommendedOptionKey` 必须是本案已有选项；引用不存在时整份拒绝。叙事推荐不可逆选项时不采纳，
保留核心建议并给固定警告。

**边界**：

- **案件是材料不是裁决。** 即使案件可执行，裁决也来自人选中的那条既有命令，不来自案件本身；
  案件不写事件、不改 revision，不改变事项状态、验收条件、证据或进度，保守建议永远只有一条。
- **建议不是授权。** `recommendation` 只是保守提示，不是批准、不是授权、不是执行；命令字符串
  带 `<原因>` 等占位符，不能当作已批准的指令，**永不推荐不可逆选项**。
- **叙事不是事实。** 叙事引用只证明事实 id 出现在本案，不证明论证为真；叙事不改变案件的事实、
  选项、命令、未知项或建议，也不进入项目状态。
- **CLI / Web 的 apply 是人的显式操作。** 写操作来自人选择的选项；CLI 对人专属选项要求
  `--yes`，Web 对应用、不可逆与人专属选项先展示后果摘要并要求确认。批准不等于应用。
- **AI 不能批准、驳回或应用。** Agent 面只能读案件、提交叙事文本做校验；MCP 没有批准 / 驳回 /
  应用案件的工具，案件也不替 Agent 裁决。
- **不新增门禁，不替代验收、审查或交付裁决。** `case apply` 只编译既有命令，命令层门禁不变；
  风险处置不等于关闭，交付裁决不等于完成版本。

**Web / MCP 入口**：

- Web「判断会话」一次只处理一个案件，按钮只把 core 选项翻译成既有命令并走同一命令层；成功后
  自动取下一条，失败保留当前案件。论证面板只在浏览器里校验与展示，不发送、不写库；风险处置与
  交付裁决同样可执行。
- MCP 只有只读 `next_case` 与 `case_narrative`：后者校验 Agent 写出的叙事并返回报告（含被拒绝
  的引用），不保存、不写库、不裁决。

**已知缺口**：

- 选项的 `command` 是带占位符的提示，不能原样执行；真正的命令由 `caseActionPlan` 构造。
- 案件只覆盖提案 / 问询 / 发现 / 决定 / 回合 / 风险 / 交付；事项 / 版本 / 目标 / 系统 / Q&A 不成案，
  议程里没有可成案目标的 bundle 会被跳过，只能得到显式 empty。
- 固定上限与显式截断（命令 49、检查明细 10、判断台条目 5、单段文本 500 等）；diff 只有计数，
  没有实体级 diff。
- 建议是保守启发式，不评估证据真实性、命令语义或执行后果，不是正确性证明。
- 叙事只做结构与引用校验：引用存在不等于论证相关、充分或诚实；CLI / Web / MCP 都不保存叙事，
  也不调用模型。
- `generatedAt` 取项目更新时间而不是墙钟，输出没有独立的新鲜度标记。
- 回合分节是事项级快照，不按某个回合窗口过滤；已确认偏差仍列在分节里。
- Web 的确认只是页面级 dry-run 摘要，不是服务端两阶段保护；没有预演令牌或撤销机制。
- 人专属靠入口约定与 `--yes`，不是服务端身份证明；持有 CLI / token 的自动化仍能执行同一命令。

协议口径见 [实现决策](docs/实现决策.md) §61、§68。

### MCP：Agent 工具入口（`agent-tools/v1`）

MCP 是新的对外接口，但只是**传输与工具发现**：它不新增门禁，也不提供绕过门禁的捷径；
写工具只构造现有领域命令并交给命令层，所有校验仍以命令层为准。

```bash
# 先启动后端，并构建 CLI
pnpm --filter @project-engine/cli build

export RDHUB_API_URL=http://127.0.0.1:8091
export RDHUB_TOKEN=<API_TOKEN>
export RDHUB_PROJECT=<项目 id 或名称>

# 启动 MCP stdio 服务：每行一个 JSON-RPC 2.0 帧，stdout 只输出协议帧，诊断走 stderr
node packages/cli/bin/rdhub.mjs mcp --project <项目 id 或名称>
```

客户端配置片段（Claude Desktop 风格；opencode 等客户端同样使用本机命令 + 参数 + 环境变量）：

```json
{
  "mcpServers": {
    "project-engine": {
      "command": "node",
      "args": [
        "/绝对路径/project-engine/packages/cli/bin/rdhub.mjs",
        "mcp",
        "--project",
        "<项目 id 或名称>"
      ],
      "env": {
        "RDHUB_API_URL": "http://127.0.0.1:8091",
        "RDHUB_TOKEN": "<API_TOKEN>"
      }
    }
  }
}
```

启动时项目解析顺序：`--project` > `RDHUB_PROJECT` > `~/.rdhub/config.json` 的 `currentProject`
（`rdhub use <项目>` 写入）；先按 id，再按唯一名称解析，重名或不存在直接失败。项目在启动时绑定一次，
一个 MCP 会话只服务一个项目。

工具清单（参数带 `?` 为可选）：

| 类别 | 工具 | 参数 | 说明 |
| --- | --- | --- | --- |
| 只读 | `get_project_context` | `version?`、`limit?` | 项目名、revision 与 `handoff/v1` 投影 |
| 只读 | `next_work` | `version?`、`limit?`（默认 10，1~50） | 当前版本可开工事项 |
| 只读 | `item_brief` | `item`、`memoryLimit?` | 事项开工包 `brief/v1` |
| 只读 | `check_plan` | `commands`、`intent?`、`target?`、`expectedRevision?` | 只审查命令序列，不写库 |
| 只读 | `review_draft` | `draft` | 只读审查版本草案：结构校验后跑 `checkVersionDraft` / `diffVersionDraft`，并统计结构 / 接线两阶段命令数；不记录提案、不应用、不改项目 |
| 安全写 | `record_progress` | `item`、`value`、`reason`、`expectedRevision?` | 构造 `set_progress` |
| 安全写 | `record_evidence` | `item`、`uri`、`description?`、`criterionIds?` | 构造 `submit_evidence`；证据声明不等于验收通过 |
| 安全写 | `declare_contract` | `item`、`intent`、`criteria`、`stopConditions`、`assumptions?`、`reason` | 构造 `record_work_contract`；声明不等于完成 |
| 安全写 | `ask_inquiry` | `question`、`options`、`reason`、`item?`、`recommendationIndex?`、`blocking?` | 构造 `record_inquiry`；问询不是门禁 |
| 安全写 | `record_change` | `item`、`commit`、`summary`、`files`、`totals?` | 构造 `record_change` |
| 提案 | `propose_plan` | `commands`、`reason`、`proposalId`、`planId?`、`intent?`、`expectedRevision?` | 先 `checkPlan`，再只记录提案；不批准、不应用 |
| 只读 | `memory_review` | `version?`、`since?`、`limit?` | 记忆复核 `memory-review/v1`：窗口、结论、假设、计数与截断；不写库 |
| 提案 | `propose_memory` | `draft` | 记忆草案 `memory-draft/v1` 只落一条提案；不批准、不应用 |
| 只读 | `reality_context` | `version`、`limit?` | 工程现实上下文 `reality-context/v1`：承诺 / 子句、路径与漂移、最近事实、命令白名单、上限与截断；不运行 git、不写库 |
| 提案 | `propose_reality` | `draft`、`dryRun?` | 工程现实草案 `reality-draft/v1` 只落一条提案；不批准、不应用、不暴露裁决入口 |
| 只读 | `work_assignment` | `item`、`limit?` | 作业单 `assignment/v1`：brief / work / verification / capture 定长切片 + 提交合同；不写库 |
| 提案 | `propose_submission` | `item`、`submission`、`dryRun?` | 作业提交 `submission/v1` 只落一条提案；不批准、不应用、不执行内嵌命令 |
| 只读 | `round_context` | `item`、`limit?` | 回合上下文 `round/v1`：当前开放 / 最近关闭、窗口计数与租约 / 契约 / 作业单 / 收尾上下文切片；不写库 |
| 安全写 | `round_start` | `item`、`intent?`、`reason?`、`limit?` | 开局包 `round-start/v1`；无开放回合时写 `open_round`，已有开放回合只读；不记契约、不批准、不应用 |
| 提案 | `propose_round_close` | `item`、`summary`、`reason`、`proposalId?`、`planId?`、`intent?`、`expectedRevision?`、`dryRun?` | 只落一条 `record_proposal`（内嵌 `close_round`）；不批准、不应用 |
| 提案 | `propose_round_finish` | `item`、`submission`、`summary`、`reason?`、`proposalId?`、`planId?`、`intent?`、`expectedRevision?`、`dryRun?` | `submission/v1` 提交命令 + `close_round` 合成一条提案；不批准、不应用、不执行内嵌命令 |
| 只读 | `delegation_context` | 无 | 委派授权上下文 `delegation/v1`：当前授权 / 上限 / 预算 / 代批历史 / 不可代批命令；不记录或撤销授权 |
| 只读 | `decision_context` | `target?`、`version?`、`limit?` | 决定简报 `decision-context/v1`：目标 / 事实（稳定引用）/ 可逆与不可逆选项 / 推荐 / 既有决定 / 开放问询与提案 / 草案合同 / 截断；不写库 |
| 提案 | `propose_decision` | `draft`、`dryRun?` | 把 `decision-draft/v1` 转成一条 `record_proposal`（内嵌 `record_decision`）；只成案，不批准、不应用、不裁决 |
| 只读 | `next_case` | `target?`、`version?` | 下一条待判断案件 `case/v1`：不带 target 时按议程取第一个可成案目标，带 target 时读取指定案件目标；只给材料 / 选项 / 保守建议，不批准、不驳回、不应用、不裁决；不接受叙事注入 |
| 只读 | `case_narrative` | `target?`、`version?`、`narrative` | 校验 Agent 写出的 `case-narrative/v1`：每条论证逐句引用本案事实 id；返回报告与被拒绝引用，不保存、不写库、不裁决 |

- **边界**：MCP 只是传输与工具发现，不新增门禁；Agent 仍受现有提案门禁与验收门禁约束。
  工具清单不包含 `complete_node` / `cancel_node` / `delete_node` / 批准或应用提案等不可逆入口；
  `propose_plan` 只记录待批提案，批准与应用仍由人完成。完成与验收只能走既有命令层。
- **错误**：工具业务拒绝以 `isError:true` 的文本 JSON `{ code, message, details }` 返回；
  协议层错误才是 JSON-RPC `error`。工具输出是事实与投影，**不等于审查结论，也不等于验收通过**。
- **已知缺口**：`decision_context` 只读正常；`propose_decision` 与 CLI `decide propose` 因
  `record_proposal` 的 schema 内嵌命令白名单未含 `record_decision`，真实写入会被 Zod 拒绝
  （`dryRun` 与核心编译正常），详见「决策」节与 [实现决策](docs/实现决策.md) §58。
- 完整协议常量、方法、错误码、工具边界与后端适配见
  [实现决策](docs/实现决策.md) §38。

## 目录结构

```text
project-engine/
├── packages/
│   ├── core/       # 纯领域引擎：命令、不变量、派生、依赖、状态机
│   ├── schema/     # 导出协议与命令协议的 zod schema
│   └── cli/        # rdhub 命令行客户端
├── apps/
│   ├── web/        # React + Vite 前端
│   └── api/        # NestJS + Prisma + MySQL 后端
├── docs/           # 产品定位、架构、数据模型与使用文档
└── .github/        # CI
```

## 设计原则

1. **进度不是字段**：容器进度由子节点加权聚合，计算口径写入 `strategyVersion`。
2. **未知 ≠ 0**：没有可靠进度的节点返回 `null` 并向上传播。
3. **完成必须验收**：直接改状态为 `completed` 会被拒绝。
4. **阻塞不是状态**：由前置依赖计算得出，不覆盖生命周期状态。
5. **取消不等于删除**：取消保留历史并级联后代；删除有严格前置条件。
6. **写入只能走命令**：每个命令校验不变量、生成事件、递增修订号。

## 文档

- [产品定位](docs/产品定位.md)
- [架构设计](docs/架构设计.md)
- [数据结构说明](docs/数据结构说明.md)
- [系统与事项](docs/系统与事项.md)
- [演化式项目管理](docs/演化式项目管理.md)
- [Q&A](docs/Q&A.md)
- [项目管理能力差距](docs/项目管理能力差距.md)

## 状态

当前为 **V0.2**：领域引擎、Web 界面、后台 API 与 CLI 已可用；MCP stdio 入口（`agent-tools/v1`）已实现。
后续方向包括汇报留档、审批流增强与自动规划；V0.5 的其余能力（审批流增强、自动规划）仍未完成。
详见 [项目管理能力差距](docs/项目管理能力差距.md)。

## 贡献

欢迎 issue 和 PR。开发前请先看 [CONTRIBUTING.md](CONTRIBUTING.md)。

## License

[MIT](LICENSE)
