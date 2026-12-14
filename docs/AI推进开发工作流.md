# AI 用研发中台推进开发的工作流

> 核心原则：**所有读写只走 `rdhub` CLI**；状态、进度、验收、文档链接、事件都是事实，不是装饰。AI 每次会话先读现状，每次推进都留下可审计的痕迹，让下一个 AI（或人）能接着做。

## 一、会话开始：先看清现状

```bash
rdhub projects                    # 确认当前项目，不凭记忆猜 id
rdhub tree                        # 看目标树：名称 / 优先级 / 进度 / 状态
rdhub next                        # 方向闸门：只做这里给出的可执行事项
rdhub show <节点>                  # 看目标、验收条件、依赖、飞书文档链接
rdhub events --limit 20           # 看最近发生了什么（AI 的审计入口）
```

判断「下一步做什么」**以 `rdhub next` 的输出为准**，不要自己从树里挑方向：

- `可开工` 列表由领域层的 `ready` 计算（已排除系统、容器、草稿、暂停、终态和被阻塞节点），并按 `metadata.priority`（P0 优先）和截止日排序；用其中的 `id` 或 `path` 引用；
- `被阻塞` 列表给出卡在前置的事项——先解依赖，不要绕过；
- 需要更多细节再 `rdhub show <节点>`，不要凭名字猜状态。

## 二、推进中：边做边记

1. **开工**：`rdhub status <节点> in_progress`
2. **设计/方案**：写飞书文档（机器人自动建文档并带链接通知），把链接挂到事项：
   ```bash
   rdhub update <节点> --doc-link <url> --doc-title "标题"
   ```
   文档驱动型事项（如系统设计、配置表设计）至少挂一份文档。
3. **阶段进度**：`rdhub progress <叶节点> 50`（0–100，仅叶节点；容器进度自动加权聚合）
4. **关键决策/产出**：`rdhub evidence <节点> --uri <链接> --description "说明"`
5. **验收条件**：
   ```bash
   rdhub criterion add <节点> "验收描述"        # 默认必要
   rdhub evidence <节点> --uri <链接> --criterion <id>
   rdhub criterion met <节点> <条件 id>
   ```

## 三、收尾：完成或取消

```bash
rdhub status <节点> review                  # 提交验收
rdhub complete <节点> --reason "验收通过"    # 校验验收条件后完成
rdhub cancel <节点> --reason "范围调整"      # 取消，级联后代并记录原因
```

`completed` / `cancelled` 只能走专用命令——它们写入 `completedAt`、进度快照、原因和级联事件，是 AI 审计的依据。活跃状态（草稿/未开始/进行中/待验收/暂停）可自由切换。

## 四、汇报与审计

- `rdhub events --limit N` — 事件流带 `actor` / `reason` / 时间戳，AI 可据此生成日报、周报、卡点清单；
- `rdhub export --out backup.json` — 批量改动前留快照；
- `rdhub state` — 完整事实状态（节点 / 依赖 / 事件 / systemLinks）。

## 五、AI 必须遵守的约定

1. 只用 `rdhub`，不用 `curl` / `Invoke-RestMethod` / SSH 查库或读接口（见 `命令行说明.md`）。
2. 凭据每次从服务器读入环境变量、用完即销毁，不写进 `~/.rdhub/config.json`。
3. 直接把状态改成 `completed` / `cancelled` 会被拒绝，走专用命令。
4. 失败要 Fail Fast：明确报告根因和定位信息，不静默跳过。
5. 需求不清时先按最小风险默认方案推进，并在最终报告写明假设。
6. 没把握的字段优先读 `rdhub show`，不要猜 id；重名用路径或 id 引用。
7. `next` 是方向闸门：不要做 `next` 之外的事项；确需新增时先 `rdhub add` 到目标树下，再重新 `rdhub next`。

## 六、一次典型的 AI 会话

```
rdhub projects → rdhub tree → rdhub next → rdhub show 道具系统/系统设计
→ rdhub status 系统设计 in_progress
→ （写飞书设计文档，rdhub update --doc-link 挂链接）
→ rdhub criterion add 系统设计 "规则覆盖全部功能模块"
→ rdhub evidence 系统设计 --uri <飞书链接>
→ rdhub progress 系统设计 80
→ rdhub status 系统设计 review → rdhub complete 系统设计 --reason "验收通过"
→ rdhub events --limit 10  # 留下本次推进记录
```
