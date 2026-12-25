# Tasks：再来一局换边（邀请方可选「换边」）

> 状态：代码已完成并通过 typecheck / lint；T0.2（执行 SQL）与 T5 中的联合调试待用户执行。

## T0 数据库

- [x] T0.1 在 `docs/02-implementation-plan.md` §8 建表 SQL 追加 `rematch_swap_colors` 的 `alter` + `comment`。
- [ ] T0.2 **需用户在 Supabase 执行该 SQL**（代码已按列存在实现，未执行时 `request` 会因未知列报错）。

## T1 服务端

- [x] T1.1 `RoomRow` 增加 `rematch_swap_colors: boolean`。
- [x] T1.2 `POST /:id/rematch/request`：`swapColors = body?.swapColors === true`；与 `rematch_requested_by` 同一次 update 写入；`rematch_invited` 广播带 `swapColors`。
- [x] T1.3 `POST /:id/rematch/accept`：读 `rematch_swap_colors`，为 true 时翻转 `host_color` 并同一次 update 写入 `status='playing'` + 清空两个邀请字段；广播 `rematch` 带 `hostColor`。
- [x] T1.4 `POST /:id/rematch/decline`：追加清空 `rematch_swap_colors`。
- [x] T1.5 `reopened` 分支：显式忽略换边，`rematch_swap_colors` 写 `false`。
- [x] T1.6 文件头协议注释补充 `rematch.hostColor` 与 `rematch_invited.swapColors`。

## T2 前端 store

- [x] T2.1 `RoomInfo` 增加 `rematch_swap_colors`；`RematchInvitedPayload` 增加 `swapColors?`；`RematchPayload` 增加 `hostColor?`。
- [x] T2.2 `postRoomAction` 支持可选 body。
- [x] T2.3 `requestRematch(swapColors = false)` 传 body。
- [x] T2.4 `onRematchInvited` 同步 `roomInfo.rematch_swap_colors`。
- [x] T2.5 `onRematch` 按 `hostColor` 推导 `myColor`，同步 `roomInfo.host_color` 与 `players[].color`；无 `hostColor` 时回退旧逻辑。

## T3 界面

- [x] T3.1 无邀请 + 对手在线：渲染「再来一局」与「再来一局（黑白互换）」两个按钮，`handleRematch(swapColors)` 共用 loading。
- [x] T3.2 对手离线：仅保留「重新开放房间（等待新对手）」。
- [x] T3.3 已发送邀请：按 `rematch_swap_colors` 显示是否换边。
- [x] T3.4 被邀请：按同一标记显示「对方邀请再来一局（黑白互换）」或「对方邀请再来一局」。

## T4 验证

- [x] T4.1 `pnpm --filter @go-game/server typecheck`
- [x] T4.2 `pnpm --filter @go-game/web typecheck`
- [x] T4.3 两包 `lint`
- [x] T4.4 静态复核 `myColor → isMyTurn → 棋盘 disabled` 链路。

## T5 文档同步

- [x] T5.1 `01-project-documentation.md`：数据流、`rooms` 字段、终局面板文案。
- [x] T5.2 `02-implementation-plan.md`：§3.2 清单、§8 SQL、§10.3 由"未实现"改为已实现。
- [x] T5.3 `03-sop.md`：5.9 补换边排查要点。
