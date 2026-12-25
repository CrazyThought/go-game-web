# Tasks：联机房间聊天（REST 上报 + WS 广播，含彩色系统消息）

> 状态：CP1 + CP2 代码已完成，`typecheck` / `lint` 通过；运行时联调待两个已登录账号验证。

## CP1 链路

- [x] T1.1 `apps/server/src/routes/rooms.ts`：新增 `POST /:id/chat`（requireUser → 房间存在 → 参与者 → text 校验 → 节流 → 查昵称 → broadcast）。
- [x] T1.2 节流用模块级 `Map<string, number>`（key `${roomId}:${userId}`），300ms 窗口，超出 429，并在超过 500 条时回收 1 分钟前的旧记录。
- [x] T1.3 广播体 `{ type:'chat', userId, username, text, at }`；昵称单条查 `profiles`，缺失回退「匿名玩家」。
- [x] T1.4 文件头协议注释：`chat` 改为已实现并列出字段，`clock` 保持预留。
- [x] T1.5 `packages/network/src/index.ts`：新增 `ChatMessagePayload`；`sendChat` 改 REST POST（返回 Promise）；`case 'chat'` 分发。
- [x] T1.6 `onlineGameStore.ts`：`ChatItem` 类型、`chatMessages`（上限 100）、`sendChat()`、订阅/退订 ChatMessage、房间切换与 destroy/detach 清空。

## CP2 系统消息 + UI

- [x] T2.1 各事件处理器追加系统消息：`player_joined` / `player_ready` / `game_started` / `game_end` / `rematch_invited` / `rematch_declined` / `rematch` / `player_left` / `room_closed` / 换边生效。
- [x] T2.2 `player_left` 在移除成员前取昵称；`game_end` 复用 `resultText` 并按 reason 决定 level。
- [x] T2.3 新增 `apps/web/src/components/game/ChatPanel.vue`（props：`messages`、`myUserId`、`disabled`；emit：`send`），文件头中文 readme 注释。
- [x] T2.4 用户消息左右气泡 + 系统消息居中彩色小字；空态提示；自动滚底；`HH:mm` 时间。
- [x] T2.5 输入区：空白不可发、Enter 发送、前端 300ms 节流；失败 toast 显示服务端 `{error}`。
- [x] T2.6 `GameView.vue` 侧栏「对局成员」下方引入组件，`disabled` 仅在连接未就绪时置 true（终局仍可聊）。

## T3 验证

- [x] T3.1 `pnpm --filter @go-game/server typecheck`
- [x] T3.2 `pnpm --filter @go-game/web typecheck`
- [x] T3.3 两包 `lint`（含 `@go-game/network`）
- [x] T3.4 静态复核：`sendChat` 未连接时的行为、store 清空时机、`chatMessages` 截断。

## T4 文档同步

- [x] T4.1 `01-project-documentation.md`：API 表补 `/api/rooms/:id/chat`；WS 事件补 `chat`；状态管理补 `chatMessages`；数据流补聊天时序；组件目录补 `ChatPanel.vue`。
- [x] T4.2 `02-implementation-plan.md`：10.2 标注内存版已实现 + 系统消息前端派生；§3.1/§3.2 清单补条目。
- [x] T4.3 `03-sop.md`：5.9 补聊天排查（400/429/403、刷新即丢、系统消息不入库）。
