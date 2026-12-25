# Checklist：再来一局换边（邀请方可选「换边」）

## A 数据库

- [ ] A1 `rooms.rematch_swap_colors` 存在，类型 `boolean not null default false`。
- [ ] A2 存量房间该列为 `false`，不影响既有房间。

## B 服务端

- [ ] B1 `POST /:id/rematch/request` 带 `{swapColors:true}` → 房间 `rematch_requested_by=发起者` 且 `rematch_swap_colors=true`。
- [ ] B2 `POST /:id/rematch/request` 不带 body → `rematch_swap_colors=false`。
- [ ] B3 广播 `rematch_invited` 含 `fromUserId` 与 `swapColors`。
- [ ] B4 `accept` 且 `rematch_swap_colors=true` → `host_color` 翻转、`status='playing'`、两个邀请字段均清空。
- [ ] B5 `accept` 且 `rematch_swap_colors=false` → `host_color` 不变，其余同上。
- [ ] B6 `accept` 后广播 `rematch` 含 `hostColor`（新值），顺序仍为 `rematch` → `game_started`。
- [ ] B7 `decline` 后 `rematch_requested_by` 与 `rematch_swap_colors` 均为空/false。
- [ ] B8 对手离线时的 `reopened` 分支：`host_color` 与 `rematch_swap_colors` 均不变/为 false，广播 `rematch` 不含 `hostColor`。

## C 前端

- [ ] C1 终局面板在对手在线时出现两个按钮，文案分别为「再来一局」「再来一局（黑白互换）」。
- [ ] C2 点击「再来一局（黑白互换）」后，本方按钮区显示含「下一局黑白互换」的等待文案。
- [ ] C3 被邀请方看到的文案与本局是否换边一致。
- [ ] C4 刷新终局页面后，若存在待处理邀请，文案仍能正确显示是否换边（来源 `rematch_swap_colors`）。
- [ ] C5 换边成功后 `gameStore.myColor` 与旧值相反，成员卡片颜色同步互换。
- [ ] C6 换边后棋盘为空、黑方先行；执白方不可落子（`isMyTurn` 生效）。
- [ ] C7 换边后刷新 `/game?room=<id>`，颜色与换边后一致。
- [ ] C8 对手离线场景无「黑白互换」按钮，文案仍为「重新开放房间（等待新对手）」。

## D 工程校验

- [ ] D1 `pnpm --filter @go-game/server typecheck` 通过。
- [ ] D2 `pnpm --filter @go-game/web typecheck` 通过。
- [ ] D3 两包 `lint` 无新增告警。
- [ ] D4 diff 仅覆盖 spec §5 所列文件。
- [ ] D5 `docs/` 三份文档已同步，§8 SQL 已补。

## E 人工联调（需两个已登录账号 + BFF + 已执行 SQL）

- [ ] E1 A 建房、B 加入准备、A 开始、A 认输。
- [ ] E2 A 发起「再来一局（黑白互换）」，B 看到换边文案 → 同意 → B 执黑先行。
- [ ] E3 B 发起「再来一局」（不换），A 同意 → 颜色保持。
- [ ] E4 B 关闭页面后 A 点「重新开放房间」→ A 颜色不变，房间回大厅。
