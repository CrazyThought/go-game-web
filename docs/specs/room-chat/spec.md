# Spec：联机房间聊天（REST 上报 + WS 广播，含彩色系统消息）

> 状态：待批准（SOP 3.2 规格阶段）· 方案 B（REST 上报）+ 终局后可聊 + 系统消息
> 关联文档：`docs/01-project-documentation.md`、`docs/02-implementation-plan.md`、`docs/03-sop.md`

## 1. Why

联机对局目前双方零交流。协议层早已预留：`NetworkEventType.ChatMessage` / `sendChat()` 在 `@go-game/network` 是**空实现占位**（[index.ts L194-196](../../../packages/network/src/index.ts#L194-L196)、[L309-312](../../../packages/network/src/index.ts#L309-L312)）；服务端 `onMessage` 明确忽略 `chat`（[rooms.ts L1240-1252](../../../apps/server/src/routes/rooms.ts#L1240-L1252)）。

同时把「加入/离开/准备/开局/终局/邀请/解散」这类**系统事件**以彩色消息落到聊天流里，用户不必在多个卡片间来回扫。

## 2. 传输方案选型

| 方案                              | 说明                                                 | 优点                                                                                    | 缺点                                    | 结论     |
| --------------------------------- | ---------------------------------------------------- | --------------------------------------------------------------------------------------- | --------------------------------------- | -------- |
| A 纯 WS 双向                      | `socket.send` 上行                                   | 少一次往返                                                                              | 需在 `onMessage` 自写鉴权/校验/错误丢弃 | 不采用   |
| **B REST 上报 + WS 广播（采用）** | `POST /api/rooms/:id/chat`，服务端校验后 `broadcast` | 复用 `requireUser`、403/404 语义与 `{error}` 契约；与落子同口径；校验逻辑集中在 HTTP 层 | 多一次 HTTP 往返（聊天无感）            | **采用** |
| C 入库 `chat_messages`            | 持久化                                               | 有历史                                                                                  | 需手工 SQL + 保留策略，超出本轮         | 后续     |

## 3. 需求与场景

### R1 服务端（`apps/server/src/routes/rooms.ts`）

新增 `POST /:id/chat`：

1. `requireUser(c)` → 未登录 401；
2. 查房间 → 不存在 404（`房间不存在`）；
3. 参与者校验 `colorOfUser()` → 非参与者 403（`非本房间参与者`）；
4. **不校验房间状态**：`waiting / playing / finished / aborted` 均可发言（终局后可继续聊）；
5. `text` 校验：必须为字符串，`trim()` 后长度 1–200，否则 400（`消息内容不合法`）；
6. 节流：内存 `Map<"roomId:userId", number>`，同一用户同一房间 300ms 内只接受 1 条，超出返回 429（`发言过于频繁`）；
7. 广播 `{ type: 'chat', userId, username, text, at }`：`username` 取 `profiles`（单次查询，缺失回退「匿名玩家」），`at` 为服务端 ISO 时间；
8. 返回 `{ success: true }`。

> 昵称查询：路由处按 `userId` 单条查询 `profiles.username`，聊天频次低，不做缓存。

### R2 网络层（`packages/network/src/index.ts`）

- `sendChat(text)` 改为 `POST /api/rooms/${roomId}/chat`（复用 `postAction` 的风格：`credentials: 'include'`，非 2xx 抛 `{error}` 文案）。
- `handleMessage` 新增 `case 'chat'` → `emit(NetworkEventType.ChatMessage, payload)`。
- 导出 `ChatMessagePayload { userId: string; username: string; text: string; at: string }`。
- `MockNetworkService.sendChat` 保持空实现。

### R3 前端状态（`apps/web/src/stores/onlineGameStore.ts`）

- 统一消息模型，**用户消息与系统消息同列**：

```ts
interface ChatItem {
  id: string; // 本地生成，用于 v-for key
  kind: 'user' | 'system';
  level?: 'info' | 'success' | 'warning' | 'danger'; // 仅 system 使用
  userId?: string; // user 消息的作者；system 可空
  username?: string;
  text: string;
  at: string;
}
```

- `chatMessages`（上限 100 条，超出丢最旧）+ `sendChat(text)`。
- 订阅 / 退订 `ChatMessage`；`connectFromSnapshot` 切换房间、`destroy`、`detach` 时清空。
- **系统消息由既有 WS 事件在前端派生**（不新增服务端消息类型），颜色分级：

| 触发事件           | 文案                                                         | level（颜色）                                      |
| ------------------ | ------------------------------------------------------------ | -------------------------------------------------- |
| `player_joined`    | `{昵称} 加入了房间`                                          | success（绿）                                      |
| `player_ready`     | `{昵称} 已准备`                                              | info（蓝）                                         |
| `game_started`     | `对局开始`                                                   | success（绿）                                      |
| `game_end`         | 复用 `resultText`（如「黑方中盘胜」）                        | info（蓝）/ `leave`、`disconnect` 用 warning（橙） |
| `rematch_invited`  | `对方邀请再来一局` / `对方邀请再来一局（黑白互换）`          | info（蓝）                                         |
| `rematch_declined` | `对方拒绝了再来一局`                                         | warning（橙）                                      |
| `rematch`          | `新对局开始`（`reopened` 时为 `对手已离开，房间已重新开放`） | info / warning                                     |
| `player_left`      | `{昵称} 离开了房间`                                          | warning（橙）                                      |
| `room_closed`      | `房主已解散房间`                                             | danger（红）                                       |
| 换边生效           | `本局双方交换黑白`                                           | info（蓝）                                         |

- 昵称来源：`players` 数组中按 `userId` 反查，缺失回退「匿名玩家」（`player_left` 需在移除成员前取名字）。

### R4 界面（新增 `apps/web/src/components/game/ChatPanel.vue`）

- 侧栏「对局成员」卡片下方新增「对局聊天」卡片；移动端侧栏在棋盘下方，同一组件复用。
- 消息列表 `max-h-56 overflow-y-auto`：
  - 用户消息：`text-sm`，自己靠右（天蓝底）、对方靠左（灰底），带昵称与 `HH:mm`；
  - 系统消息：居中、`text-xs`，按 `level` 取色（绿/蓝/橙/红），不带气泡。
- 输入区：单行 `input` + 「发送」按钮，Enter 发送；空白不可发；发送中禁用按钮。
- 空态：「暂无消息，发个招呼吧（仅本次对局可见，刷新后清空）」。
- 新消息自动滚底（`watch` + `nextTick`）。
- 仅在 `playMode === 'online'` 时渲染。

### 场景

- S1 A 发送「你好」→ A、B 各看到 1 条，A 无重复（不做本地回显，等广播）。
- S2 空白 / 201 字 → 前端禁用；服务端 400，A 侧 toast 提示。
- S3 300ms 内连发两条 → 第二条 429，A 侧 toast「发言过于频繁」。
- S4 终局后：输入框仍可用，系统消息显示终局结果（橙色）。
- S5 刷新页面：消息清空（内存版），空态提示仍在。
- S6 对手加入/准备/开局 → 聊天流出现绿色系统消息，与普通消息视觉可区分。
- S7 房主解散 → 红色系统消息 + 既有解散弹窗。
- S8 非参与者调用 `POST /chat` → 403，前端 toast。

## 4. 影响范围

| 文件                                         | 变更                                                                                            |
| -------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `apps/server/src/routes/rooms.ts`            | 新增 `POST /:id/chat`（校验 + 节流 + 广播）；文件头协议注释把 `chat` 标为已实现、`clock` 仍预留 |
| `packages/network/src/index.ts`              | `sendChat` 改 REST；`case 'chat'`；`ChatMessagePayload`                                         |
| `apps/web/src/stores/onlineGameStore.ts`     | `ChatItem` / `chatMessages` / `sendChat` / 订阅退订 / 清空 / 各事件追加系统消息                 |
| `apps/web/src/components/game/ChatPanel.vue` | **新增**（按仓库扁平约定，与 `MobileControlsSheet.vue` 同级）                                   |
| `apps/web/src/views/GameView.vue`            | 侧栏引入 `<ChatPanel>`（约 10 行）                                                              |
| `docs/` 三份                                 | 协议、数据流、排查要点                                                                          |

**无 DB 迁移**（不入库）。

## 5. 非目标

- 不入库、不拉历史、不做跨刷新恢复（留待 `chat_messages` 表方案）。
- 不做私聊、表情、图片、@、已读回执、敏感词过滤。
- 不做系统消息的服务端落地（前端派生，避免重复来源）。
