# Spec：再来一局换边（邀请方可选「换边」）

> 状态：待批准（SOP 3.2 规格阶段）· 方案 B（邀请方选择性换边）
> 关联文档：`docs/01-project-documentation.md`、`docs/02-implementation-plan.md`、`docs/03-sop.md`

## 1. Why

连续对局时黑白固定，先手方长期占优；围棋让先惯例是每局互换黑白。
`docs/02-implementation-plan.md` 10.3 已把「换边」列为后续项。当前再来一局复用原 `host_color`，连下三局同一方恒执黑。

同时保留「这局不换」的表达能力，因此采用**邀请方显式选择**而非强制自动交替。

## 2. 现状（代码实测）

| 事实                                                                                      | 位置                                                                                      |
| ----------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| 房间内颜色的唯一真源是 `rooms.host_color`，访客恒取相反色                                 | `colorOfUser()` [rooms.ts L147-156](../../../apps/server/src/routes/rooms.ts#L147-L156)   |
| 再来一局是**邀请 + 同意**两步：`request` 只写 `rematch_requested_by`，`accept` 才清盘重开 | [rooms.ts L709-857](../../../apps/server/src/routes/rooms.ts#L709-L857)                   |
| `accept` 目前只更新 `rematch_requested_by / status`，**不改 `host_color`**                | [rooms.ts L844-L852](../../../apps/server/src/routes/rooms.ts#L844-L852)                  |
| 前端 `onRematch` 直接用**旧的** `gameStore.myColor` 重置棋盘                              | [onlineGameStore.ts L389-L411](../../../apps/web/src/stores/onlineGameStore.ts#L389-L411) |
| 刷新恢复路径从 `GET /api/rooms/:id` 的 `host_color` 推导颜色，天然能恢复正确颜色          | [GameView.vue L452-460](../../../apps/web/src/views/GameView.vue#L452-L460)               |
| 成员卡片颜色来自 `snapshot.players`，`onRematch` 未刷新该数组                             | [GameView.vue L753-789](../../../apps/web/src/views/GameView.vue#L753-L789)               |
| 轮次判断 `isMyTurn = currentPlayer === myColor`，改 `myColor` 即自动纠正                  | [gameStore.ts L22-26](../../../apps/web/src/stores/gameStore.ts#L22-L26)                  |
| `postRoomAction` 只发无 body 的 POST                                                      | [onlineGameStore.ts L558-569](../../../apps/web/src/stores/onlineGameStore.ts#L558-L569)  |

## 3. 合意模型结论（是否一言堂）

**结论：换边不新增许可环节，而是叠加在现有「双方合意」邀请上——发起方提出"是否换边"，被邀请方看到对应文案后同意或拒绝，不存在单方决定。**

| 方案                     | 说明                                                                             | 优点                                           | 缺点                           | 结论     |
| ------------------------ | -------------------------------------------------------------------------------- | ---------------------------------------------- | ------------------------------ | -------- |
| A 自动交替               | `accept` 必然换色                                                                | 无新字段                                       | 无法表达"这局不换"             | 不采用   |
| **B 邀请方选择（采用）** | `request` 携带 `swapColors`，随邀请一起落库；被邀请方看到「换边」文案后同意/拒绝 | 表达完整；沿用同一条邀请记录；被邀请方知情同意 | 需 1 个 boolean 列 + 手工 SQL  | **采用** |
| C 房主单方改色           | 房主可单方翻转                                                                   | 实现最少                                       | 与合意模型冲突，对方不知情换色 | 不采用   |

**配套约束**

- 被邀请方文案必须显式标注是否换边，保证"同意"覆盖了换边决策。
- 对手离线时的 `reopened` 分支（房间回到 `waiting` 等新对手）**不换边**，UI 也不展示「换边」按钮——此时没有对手可以同意。

## 4. 需求与场景

### R1 数据模型

`rooms` 新增 `rematch_swap_colors boolean not null default false`：本次未决邀请是否要求黑白互换；无邀请时恒为 `false`。

SQL（需手工在 Supabase 执行，并同步进 `docs/02-implementation-plan.md` §8）：

```sql
alter table public.rooms
  add column if not exists rematch_swap_colors boolean not null default false;

comment on column public.rooms.rematch_swap_colors is
  '再来一局邀请是否要求黑白互换；同意后按此翻转 host_color，处理后复位为 false';
```

### R2 服务端（`apps/server/src/routes/rooms.ts`）

| 接口                        | 变更                                                                                                                                                              |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /:id/rematch/request` | 读取可选 body `{ swapColors?: boolean }`；与 `rematch_requested_by` 同一次 update 写入；`rematch_invited` 广播增加 `swapColors`                                   |
| `POST /:id/rematch/accept`  | 读 `room.rematch_swap_colors`；为 `true` 时把 `host_color` 取反，一次 update 同时写 `status='playing'`、清空两个邀请字段；广播 `rematch` 携带 `hostColor`（新值） |
| `POST /:id/rematch/decline` | 追加清空 `rematch_swap_colors`                                                                                                                                    |
| `reopened` 分支（对手离线） | 忽略 `swapColors`，`rematch_swap_colors` 恒写 `false`，`rematch` 广播不带 `hostColor`                                                                             |

`RoomRow` 增加 `rematch_swap_colors: boolean` 字段声明；文件头协议注释补充 `rematch.hostColor` / `rematch_invited.swapColors`。

### R3 前端（`onlineGameStore`）

- `RoomInfo` 增加 `rematch_swap_colors: boolean`；`RematchInvitedPayload` 增加 `swapColors?: boolean`。
- `postRoomAction(path, fallbackMessage, body?)` 支持可选 JSON body。
- `requestRematch(swapColors = false)` 传 `{ swapColors }`。
- `onRematchInvited` 同步 `roomInfo.rematch_swap_colors`。
- `onRematch` 按 `payload.hostColor` + `isHost` 推导 `myColor`，同步 `roomInfo.host_color` 与 `players[].color`；缺省时回退旧逻辑。

### R4 界面（`GameView.vue` 终局面板）

- 无邀请且对手在线：两个按钮「再来一局」「再来一局（黑白互换）」。
- 对手离线（房主）：仅「重新开放房间（等待新对手）」，不出现换边字样。
- 我方已发起：`已发送邀请，等待对方同意` / `已发送邀请（下一局黑白互换），等待对方同意`。
- 对方发起：`对方邀请再来一局` / `对方邀请再来一局（黑白互换）`。

### 场景

- S1 房主点「再来一局（黑白互换）」→ 访客看到含「黑白互换」的邀请 → 同意 → 访客执黑（原房主执黑时）。
- S2 房主点「再来一局」→ 访客同意 → 颜色不变。
- S3 访客发起换边、房主同意 → 同样互换（与发起方无关，只看 `accept`）。
- S4 拒绝 → 颜色不变、`rematch_swap_colors` 清空，可重新发起（可改选换边/不换）。
- S5 对手离线、房主点「重新开放房间」→ 房主颜色不变，房间回 `waiting`。
- S6 换边后刷新 `/game?room=<id>` → 颜色由 `GET /api/rooms/:id` 的 `host_color` 恢复。
- S7 换边后棋盘归零、黑方先行（`startOnlineGame` 内部 reset 保证）。
- S8 邀请待处理期间刷新 → 从房间行恢复 `rematch_requested_by` + `rematch_swap_colors`，文案正确。

## 5. 影响范围

| 文件                                     | 变更                                                                                                                                   |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/server/src/routes/rooms.ts`        | `RoomRow` 字段、`request` 读 body、`accept` 换色、`decline` 清零、协议注释                                                             |
| `apps/web/src/stores/onlineGameStore.ts` | `RoomInfo` / `RematchPayload` / `RematchInvitedPayload` 类型、`postRoomAction` body、`requestRematch`、`onRematch`、`onRematchInvited` |
| `apps/web/src/views/GameView.vue`        | 终局面板两个按钮 + 4 处文案 + `handleRematch(swap)` 入参                                                                               |
| `docs/02-implementation-plan.md`         | §8 建表 SQL 追加 `rematch_swap_colors`                                                                                                 |
| `docs/01` / `03`                         | 数据流、生命周期与排查要点                                                                                                             |

## 6. 非目标

- 不让子、不改贴目、不做战绩/等级分。
- 不做"下一局指定执黑/执白"（只做二元互换）。
- 不改「房主发起 / 访客发起」的资格规则与离线重开语义。
