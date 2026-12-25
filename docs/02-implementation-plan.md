# 具体实现计划

## 1. 初始化开发环境

```bash
# 安装依赖
pnpm install

# 启动开发服务器
pnpm dev        # Vite 前端 → http://localhost:3000

# 启动 BFF 服务器（单独终端）
pnpm --filter @go-game/server dev   # → http://localhost:3001

# 类型检查
pnpm typecheck

# 构建
pnpm build
```

> **端口注意事项**：BFF 固定监听 3001（可由 `PORT` 环境变量覆盖），Vite 前端固定 3000，并在 `apps/web/vite.config.ts` 中已配置 `/api` 代理到 `http://localhost:3001`。两者端口不同，不存在冲突，也无需手工改端口或同步 CORS。

## 2. 项目模块划分

| 模块     | 包名               | 职责                                                      | 状态                                    |
| -------- | ------------------ | --------------------------------------------------------- | --------------------------------------- |
| 游戏引擎 | `@go-game/core`    | 围棋棋谱规则、状态机、SGF 解析                            | ✅ 已实现                               |
| UI 组件  | `@go-game/ui`      | 棋盘 Canvas 渲染、信息面板、控制按钮                      | ✅ 已实现                               |
| 本地存储 | `@go-game/storage` | IndexedDB（LocalForage）持久化                            | ✅ 已实现                               |
| BFF 服务 | `@go-game/server`  | Hono API 网关，Infisical 密钥管理，Supabase 代理，WS 广播 | 🚧 部分实现（auth/rooms ✅，ai 未实现） |
| AI 对战  | `@go-game/ai`      | AI 引擎接口                                               | 🔧 预留（空壳）                         |
| 网络对战 | `@go-game/network` | 联机通信层（BFF WebSocket 客户端）                        | ✅ 已实现                               |
| Web 应用 | `@go-game/web`     | 页面路由、状态管理、组合函数、弹窗                        | ✅ 已实现                               |

## 3. 已实现功能清单

### 3.1 前端（Vue 3）

- [x] 9×9 / 13×13 / 19×19 三种棋盘
- [x] 完整围棋规则：落子、提子、打劫、自杀检测
- [x] 中国数子法实时目数计算（`calculateTerritory`）
- [x] 无限悔棋（`undoMove`，维护 `moveHistory` 回滚）
- [x] 停一手、认输
- [x] 双停手 → 死棋标记 → 终局目数计算
- [x] 棋局保存到 IndexedDB（LocalForage → GoGameDB）
- [x] 棋局导入导出（JSON 格式文本 + 文件上传；SGF 格式文本 + 文件上传）
- [x] 模拟模式（分支探索 → 应用/丢弃）
- [x] 初始页面路由（HomeView：开始对局 / 导入棋局 / 查看棋局）
- [x] 初始页面棋盘大小选择（BoardSizeSelector 集成到 HomeView）
- [x] 已保存棋局列表弹窗（SavedGamesModal → IndexedDB 多局管理）
- [x] 棋局列表操作：进入棋局 / 删除 / 下载（JSON/SGF）
- [x] 退出确认弹窗 + 返回首页清除数据
- [x] Canvas DPR 缩放正确坐标转换（`ctx.setTransform(dpr,0,0,dpr,0,0)`）
- [x] 落子悬停预览 → 径向渐变 + 跟随当前玩家颜色（`#555→#000` / `#fff→#ccc`）
- [x] 模拟历史改为悬浮浮层（紫色按钮 + absolute 定位面板，z-50）
- [x] SavedGamesModal 下拉菜单 position:fixed 防裁剪（z-[60]）
- [x] 键盘快捷键（Ctrl+Z/S/N，Escape）
- [x] BaseModal 新增 `overlayClose`（单击/双击/不关闭）与 `showCloseButton`（右上角 ×）能力；登录弹窗改为双击空白处关闭 + 右上角关闭按钮
- [x] 移动端 H5 适配：`useMediaQuery` 视口检测（<1024px）；移动端隐藏侧栏操作按钮，顶部栏状态右侧新增汉堡按钮，点击从底部滑出操作面板（含关闭按钮 + 遮罩关闭）
- [x] 棋盘四周坐标定位标注：上/下边标列字母（A 起连续、不跳过 I），左/右边标行数字（底部为 1、向上递增）
- [x] 复盘模式：棋谱列表与终局弹窗对「已结束」棋局提供「复盘」入口，支持逐手回放（可拖动进度条 + 后退/播放暂停/前进图标按钮 + 退出复盘；播放每 1 秒前进 1 手）
- [x] 联机大厅（`RoomsView`）：房间列表 / 创建 / 加入 / 切换房间确认 / 创建按钮提交中禁用
- [x] 全局等待浮框（`GlobalWaitingBadge` + `onlineRoomStore`）：任意页面可见、2.5s 轮询、取消房间 / 开始棋局
- [x] 联机对局页（`onlineGameStore`）：准备 / 开始棋局、成员卡片与在线状态、终局再来一局（双向邀请）、解散弹窗
- [x] 联机刷新恢复：对局页 URL 为 `/game?room=<id>`，刷新后按房间状态恢复，房间不存在/已终局回大厅
- [x] 联机时隐藏「新局」「开启模拟」（`GameControls` / `MobileControlsSheet` 的 `online` prop）
- [x] 联机聊天（`ChatPanel`）：用户消息左右气泡 + 系统事件彩色播报（加入/准备/开局/终局/邀请/拒绝/重开/离开/解散/换边），REST 上报 + WS 广播，上限 100 条、300ms 节流、终局后可继续聊
- [x] 联机聊天布局：宽屏（xl）左侧栏承载「成员列表 + 聊天」（`OnlineMembersCard` + `ChatPanel`），中等屏两者留在右侧栏；竖屏在操作菜单按钮左侧加聊天图标，唤起 `MobileChatSheet`，监听 `visualViewport` 随软键盘上移，未读时图标右上角红点；顶栏状态徽章位置保持不变；消息区固定高度（`h-56` / `h-[38vh]`），无消息不坍缩

### 3.2 BFF 服务端（Hono）

- [x] Hono 项目框架搭建（`app.ts` 应用实例 + `@hono/node-server` 启动）
- [x] 移除 Next.js / React，改由 `tsx watch`（开发）/ `tsc` + `node dist`（生产）驱动
- [x] Infisical SDK 集成（密钥管理 + 60s 缓存）
- [x] Supabase 客户端两种模式（server / admin）
- [x] Cookie 会话适配（`createClient(c: Context)` 读写 Cookie，`Set-Cookie` 以 append 写入）
- [x] CORS 中间件（Hono `cors`，仅 `/api/*`，来源由 `WEB_ORIGIN` 决定，默认 localhost:3000）
- [x] Hono 路由骨架搭好（auth / rooms / ai 三大模块子应用）
- [x] **auth 认证四接口**：register / login / logout / me（见 3.2.1）
- [x] **邮箱验证回调**：`GET /api/auth/callback`（PKCE 会话换取，见 3.2.2）
- [x] **联机房间接口（全量）**：列表 / 创建 / 详情 / 加入 / 准备 / 开始 / 再来一局（request/accept/decline）/ 离开 / 落子 + `GET /:id/ws` WebSocket 实时通道
- [x] **房间运行时**（`lib/room-pool.ts`）：进程内连接池、`broadcast` 广播、`closeRoom` 关闭连接、断线宽限两段式（5s 未连接 / 20s 踢出）、应用层心跳（60s 检测）
- [x] **房间清理**（`lib/room-cleanup.ts`）：每 60s 删除创建超过 30 分钟的 `waiting / finished / aborted` 房间，不触碰 `playing`
- [x] **终局归档**：双停手 / 认输 / 主动退出写入 `games`（`result` 枚举），含 SGF 与 `game_data` 快照
- [x] **再来一局**：房主与访客均可发起邀请（`rematch_requested_by`），对方同意后清空落子直接开新局；对手离线时房主重开为 `waiting`
- [x] **再来一局换边**：发起方可在「再来一局」与「再来一局（黑白互换）」中二选一（`rematch_swap_colors` 随邀请落库），被邀请方看到对应文案后同意才生效；同意时翻转 `host_color` 并广播 `rematch.hostColor`；对手离线重开分支不换边
- [x] **房间去重**：同一房主最多一个 `waiting` 房间（部分唯一索引 + 创建接口幂等）
- [x] **聊天接口**：`POST /api/rooms/:id/chat`（`requireUser` + 参与者校验 + 长度 1–200 + 每用户每房间 300ms 节流），成功后广播 `chat` 事件（`userId` / `username` / `text` / `at`）；不校验房间状态，终局后可继续聊
- [x] **断线重连自愈**：`onOpen` 广播 `player_joined{reconnect:true}`（前端只刷新在线标记，不重置准备状态）；断线宽限拆两段——5s 广播 `player_left` 只标未连接，20s 才释放访客座位/中止对局，避免「刷新页面即误报对手已离开」与「未连接与踢出同时发生」
- [x] **房间删除外键兜底**：`games.room_id` 未配置级联，删除已归档房间会报 23503；解散等待房间改为「先删、冲突则置 `finished`」，`player_left` 类的收尾不再先广播后失败；定时清理先排除被 `games` 引用的房间并先删 `moves`

> 说明：迁移到 Hono 后已移除 `next`、`react`、`react-dom`、`eslint-config-next` 依赖，改用 `apps/server` 独立的 `eslint.config.mjs`（替代原 `next lint`）；BFF 不再产出浏览器 bundle，原浏览器端 Supabase 客户端 `lib/supabase/client.ts` 一并删除。

#### 3.2.1 auth 认证接口（已实现）

- `POST /api/auth/register` — `supabase.auth.signUp()`，支持 `redirectBase` 构造邮箱验证回调地址；已注册邮箱（identities 为空）返回 409 `EMAIL_ALREADY_REGISTERED`
- `POST /api/auth/login` — `supabase.auth.signInWithPassword()` + cookie 写入
- `POST /api/auth/logout` — `supabase.auth.signOut()` + cookie 清除
- `GET /api/auth/me` — `supabase.auth.getUser()`，未登录返回 401
- `POST /api/auth/resend-confirmation` — 对已注册但未验证邮箱重发确认邮件（`resend({ type: 'signup' })`）

#### 3.2.2 邮箱验证回调链路（PKCE）

- 触发前提：Supabase 开启「Confirm email」
- `register` 传入 `redirectBase`（前端 origin）→ BFF 构造 `emailRedirectTo = {redirectBase}/api/auth/callback?next={redirectBase}`
- 邮件点击后 Supabase 带 `code` 302 到 callback（经 Vite 代理到 BFF）
- `createClient(c)` 读取 cookie 中 code_verifier，`exchangeCodeForSession(code)` 换取会话写 cookie
- 完成后 302 回 `next`（前端首页），失败时携带 `auth_error` 参数
- 前端 HomeView `onMounted` 调 `fetchMe()` 刷新登录态，并解析 `auth_error` 做 toast 提示
- **已注册邮箱处理**：`signUp` 对已注册邮箱不报错不发邮件（返回混淆假 user，identities 为空），register 判别后返回 409；AuthModal 展示「该邮箱已被注册」+「去登录」+「重新发送验证邮件」
- **注意**：`{redirectBase}/api/auth/callback` 需加入 Supabase Redirect URLs 白名单，否则验证跳转会被拒

## 4. 待实现功能

### 4.1 高优先级 — AI 对战

- [ ] **POST `/api/ai/move`** — AI 落子请求（难度、当前棋盘状态）→ 返回坐标
- [ ] AI 对战界面（难度选择 1-4 + AI 落子动画）
- [ ] AI 对局历史列表（`saved_games` 表 `type='ai'` 查询）

### 4.2 中优先级

- [ ] 用户个人信息页（profiles 读写）
- [ ] 用户等级分（rating）显示与更新
- [ ] 联机对局历史列表（games 表查询）
- [x] 端口冲突解决（BFF → 3001）

### 4.3 低优先级

- [ ] PWA 离线支持
- [ ] i18n 国际化
- [ ] 暗色主题
- [ ] 棋局分析引擎
- [ ] 单元测试覆盖率

## 5. 组件开发规范

### 5.1 Vue 组件规范

- 使用 `<script setup lang="ts">` 语法
- Props / Emits 使用 TypeScript 泛型声明
- 样式使用 Tailwind CSS 原子类
- 组件目录：每个组件一个文件夹（含 `.vue` 文件）

### 5.2 弹窗组件模式

所有弹窗统一使用 `BaseModal` 基座，支持以下可配置能力：

- `overlayClose`：覆盖层关闭触发方式 `'single' | 'double' | 'none'`，默认 `'single'`（单击关闭）；`'double'` 需双击 overlay 才关闭，`'none'` 不响应关闭
- `showCloseButton`：是否在右上角渲染关闭按钮（×），默认 `false`
- `closeOnOverlay`：兼容旧布尔语义（`true`→single，`false`→none），未显式传 `overlayClose` 时回退使用
- `maxWidth` / `bodyClass`：尺寸与内边距控制

```vue
<template>
  <!-- 遮罩层：overlayClose 控制单击/双击/不关闭 -->
  <div
    class="fixed inset-0 z-40 flex items-center justify-center bg-black/40"
    @click.self="handleOverlayClick"
    @dblclick.self="handleOverlayDblClick"
  >
    <!-- 弹窗主体：showCloseButton 时右上角渲染 × 按钮 -->
    <div class="bg-white rounded-xl shadow-2xl w-full max-w-md max-h-[90vh] flex flex-col relative">
      <!-- Header / Body / Footer 三段式结构 -->
    </div>
  </div>
</template>
```

> **登录弹窗（AuthModal）**：`overlay-close="double"` + `show-close-button`，即单击空白处不关闭、双击关闭、右上角提供 × 按钮；其余弹窗保持默认单击关闭。

### 5.3 状态管理规范

- 游戏状态 → `useGameStore`（全局单例，封装 `GoGame` 实例）
- UI 状态 → `useUIStore`（全局单例，弹窗/通知/选中等）
- 业务逻辑 → `composables/` 组合函数（桥接 Store ⇔ View）
- 认证状态 → `useAuthStore`（登录/注册/登出/会话，通过 fetch BFF API）

### 5.4 命名约定

- 组合函数：`use` 前缀（`useGame`、`useStorage`、`useKeyboard`）
- Pinia Store：`use` 前缀 + `Store` 后缀
- 事件处理：`handle` 前缀
- Props/Emits：kebab-case（模板）/ camelCase（脚本）

### 5.5 BFF Hono 路由开发规范

- 每个模块拆分为独立 Hono 子应用（`routes/auth.ts` / `routes/rooms.ts` / `routes/ai.ts`），通过 `app.route('/api/<module>', subApp)` 挂载
- 路由处理器使用 `app.post('/login', async (c) => { ... })` 形式，输出统一用 `return c.json(data, status)`
- 使用 `const supabase = await createClient(c)` 获取带当前请求 cookie 的 Supabase 客户端（`createClient` 接收 Hono `Context`）
- 使用 `createAdminClient()` 执行需要 service_role 的特权操作
- 错误处理使用 try/catch，返回 `{ error: string }` + 对应 HTTP 状态码；未捕获异常由 `app.onError` 兜底为 500 JSON
- 敏感操作（如创建房间、落子）需先验证用户登录状态（`supabase.auth.getUser()`）

```typescript
// apps/server/src/routes/auth.ts — Hono 路由示例
import { Hono } from 'hono';
import { createClient } from '../lib/supabase/server.js';

const auth = new Hono();

auth.post('/login', async (c) => {
  const { email, password } = await c.req.json();
  const supabase = await createClient(c);
  const { data, error } = await supabase.auth.signInWithPassword({ email, password });
  if (error) return c.json({ error: error.message }, 401);
  return c.json({ user: data.user });
});

export default auth;
```

### 5.6 Supabase 调用规范（通过 BFF）

- 前端不直接引入 `@supabase/supabase-js`，所有 Supabase 操作通过 `fetch('/api/...')` 代理
- BFF 调用 `createClient(c)` 处理 cookie 认证
- 需要绕过 RLS 的操作（如管理员查询所有用户）使用 `createAdminClient()`
- **前端不直连 Supabase（含 Realtime）**：实时通道为 BFF WebSocket（`/api/rooms/:id/ws`）；所有联机动作走 REST（加入 / 准备 / 开始 / 落子 / 再来一局 / 离开），落子与终局由 BFF 服务端裁决；前端仅持有同域 WebSocket 客户端 `@go-game/network`

## 6. TypeScript 类型约定

- `packages/core/src/types.ts` 定义所有围棋领域类型
- 枚举值（`StoneColor`、`BoardSize`、`GameStatus`）用于运行时比较
- 接口（`Position`、`Move`、`GameState` 等）用于类型检查
- 使用 `type` 导入（`import type { ... }`）防止运行时导入
- 联机相关类型定义在 `@go-game/network` 包（`INetworkService` / `WebSocketNetworkService`，已实现）
- BFF API 请求/响应类型建议定义在 `apps/server/src/types/` 目录下

## 7. 包间依赖关系

```
@go-game/web (Vue 前端, Vite :3000)
  ├── @go-game/core       (workspace:*)     — 游戏引擎
  ├── @go-game/ui         (workspace:*)     — UI 组件
  ├── @go-game/storage    (workspace:*)     — IndexedDB
  ├── @go-game/network    (workspace:*)     — BFF WebSocket 客户端（联机实时）
  ├── pinia               ^2.3
  ├── vue                 ^3.5
  └── vue-router           ^4.5

@go-game/server (Hono BFF, :3001)
  ├── @go-game/core       (workspace:*)     — 共享围棋类型
  ├── hono                 ^4.13            — BFF 框架（路由 + 中间件）
  ├── @hono/node-server    ^2.1             — Node.js 运行时适配（内建 upgradeWebSocket）
  ├── ws                   ^8.22            — WebSocket 服务（noServer，升级握手交给 upgradeWebSocket）
  ├── dotenv               ^17.4            — 加载 .env.local
  ├── @supabase/ssr        ^0.5             — SSR 客户端（cookie）
  ├── @supabase/supabase-js ^2.49           — JS 客户端
  └── @infisical/sdk       ^2.0             — 密钥管理（@types/ws ^8.18 为 devDep）

@go-game/ui
  └── @go-game/core       (workspace:*)     — 类型依赖

@go-game/storage
  ├── localforage         ^1.10
  └── @go-game/core       (workspace:*)     — SavedGame 类型

@go-game/ai
  └── (独立预留包，TypeScript 空壳，无实现)

@go-game/network
  └── @go-game/core       (workspace:*)     — 类型引用（StoneColor / BoardSize / Move）
```

> **依赖说明**：WebSocket 由 `@hono/node-server` 内建的 `upgradeWebSocket` 接管升级握手，配合 `ws` 的 `WebSocketServer({ noServer: true })` 注入（见 `apps/server/src/index.ts`）；早期方案曾引入 `@hono/node-ws`，已废弃移除，改为上述组合。

Vite 通过 `resolve.alias` 直接引用各包源码目录，开发时无需预构建。

## 8. Supabase 数据库设计

### 表结构总览

| 表名          | 说明             | 主键/引用                         | 核心字段                                                                                                                                                                   |
| ------------- | ---------------- | --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `profiles`    | 用户扩展信息     | `id → auth.users`                 | `username`, `avatar_url`, `rating(1200)`                                                                                                                                   |
| `rooms`       | 对局房间         | `id UUID`                         | `host_id`, `guest_id`, `board_size(9/13/19)`, `status(room_status)`, `host_color(black/white)`, `auto_start`, `guest_ready`, `rematch_requested_by`, `rematch_swap_colors` |
| `moves`       | 落子记录         | `id BIGINT`, `room_id → rooms`    | `player_id`, `color(stone_color)`, `x/y`（停手为 null）, `step`, `is_pass`；唯一索引 `(room_id, step)`                                                                     |
| `games`       | 已结束联机对局   | `id UUID`, `room_id → rooms`      | `black_id`, `white_id`, `winner_id`, `board_size`, `result(game_result)`, `komi(6.5)`, `sgf_data`, `game_data(jsonb)`, `move_count`, `started_at`, `ended_at`              |
| `saved_games` | 本地/AI 棋局快照 | `id UUID`, `user_id → auth.users` | `type(local/ai)`, `name`, `note`, `board_size`, `game_data(jsonb)`, `total_moves`, `difficulty(1-4)`, `user_color`, `deleted_at`                                           |

### RLS 安全矩阵

| 表            | SELECT                                | INSERT               | UPDATE                        | DELETE               |
| ------------- | ------------------------------------- | -------------------- | ----------------------------- | -------------------- |
| `profiles`    | 所有人                                | —                    | 仅自己（`uid() = id`）        | —                    |
| `rooms`       | `status='waiting'` → 公开；参与者可见 | `uid() = host_id`    | `uid() = host_id OR guest_id` | 仅 `uid() = host_id` |
| `moves`       | 参与者（`is_room_participant`）       | 参与者 + 落子人校验  | 禁止                          | 禁止                 |
| `games`       | `uid() = black_id OR white_id`        | 参与者               | 禁止                          | 禁止                 |
| `saved_games` | 仅 `uid() = user_id`                  | 仅 `uid() = user_id` | 仅 `uid() = user_id`          | 仅 `uid() = user_id` |

### 自动触发器

- `on_auth_user_created`：新用户注册 → `INSERT INTO profiles (id) VALUES (new.id)`
- `updated_at`：所有表 `BEFORE UPDATE` 自动设置为 `now()`

### 约束

- `board_size IN (9, 13, 19)`
- `host_id <> guest_id`
- `rooms.host_color IN ('black', 'white')`（默认 `'black'`，房主执子色，guest 恒为相反色）
- `rooms.status` 为枚举 `room_status`，取值 `waiting / playing / finished / aborted`（状态机 `waiting → playing → finished | aborted`，由 BFF 层管控）
- `rooms.auto_start` 默认 `false`，语义为「访客准备后自动开局」；`guest_ready` 记录访客是否已准备；`rematch_requested_by` 记录再来一局邀请发起者；`rematch_swap_colors` 记录该邀请是否要求黑白互换（同意即生效，处理后复位 `false`）
- 部分唯一索引：同一 `host_id` 最多一个 `status='waiting'` 的房间（配合创建接口幂等，冲突码 23505 回查复用）
- `moves (room_id, step)` 唯一索引（防止并发重复落子，冲突时接口返回 409）
- `moves.x BETWEEN 0 AND 18`，`moves.y BETWEEN 0 AND 18`；停手行 `x/y` 为 `null`
- `games.result` 为枚举 `game_result`：`black_win / white_win / draw / timeout / resign`（联机实际产生前四种）
- `games` 必填字段：`room_id`、`black_id`、`white_id`、`board_size`、`result`、`komi`、`move_count`、`started_at`；`winner_id` 和棋时为 `null`
- `saved_games.type IN ('local', 'ai')`
- `saved_games.difficulty BETWEEN 1 AND 4`（仅 `type = 'ai'` 使用）
- `saved_games.user_color IN ('black', 'white')`（仅 `type = 'ai'` 使用）

### Realtime 发布（已废弃，改由 BFF WebSocket）

- 联机实时通道已改用 **BFF WebSocket**（`/api/rooms/:id/ws`），落子由 BFF 服务端重放裁决后写库、再向房间内连接广播，不再依赖 Supabase Realtime
- `moves` 表曾加入 `supabase_realtime` publication 的配置可保留不删，但当前不再使用

### 建表 SQL（参考）

> 本次变更核心：新增 `saved_games` 表（统一承载本地保存与 AI 棋局快照），并为 `games` 表补充 `game_data(jsonb)` 快照字段；`rooms` 表补充 `rematch_swap_colors` 以支持「再来一局（黑白互换）」。

```sql
-- 通用 updated_at 触发器函数（若尚未存在）
create or replace function public.set_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

-- 新增 saved_games 表（本地保存棋局 + AI 对局统一快照）
create table if not exists public.saved_games (
  id          uuid primary key,                       -- 客户端生成 UUID，与本地 IndexedDB 主键一致
  user_id     uuid not null references auth.users(id) on delete cascade,
  type        text not null default 'local' check (type in ('local', 'ai')),
  name        text not null default '',
  note        text not null default '',
  board_size  smallint not null check (board_size in (9, 13, 19)),
  game_data   jsonb not null,                          -- GoGame.serialize() 完整 JSON 快照（权威格式）
  total_moves integer not null default 0,
  difficulty  smallint check (difficulty between 1 and 4),          -- 仅 type = 'ai'
  user_color  text check (user_color in ('black', 'white')),        -- 仅 type = 'ai'
  deleted_at  timestamptz,                             -- 软删除墓碑（多端同步用）
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

-- 索引：按用户 + 未删除 + 更新时间，支撑列表查询与增量同步
create index if not exists saved_games_user_sync_idx
  on public.saved_games (user_id, deleted_at, updated_at desc);

-- updated_at 自动维护
drop trigger if exists saved_games_set_updated_at on public.saved_games;
create trigger saved_games_set_updated_at
  before update on public.saved_games
  for each row execute function public.set_updated_at();

-- RLS：仅数据所有者可读写
alter table public.saved_games enable row level security;

drop policy if exists "saved_games_select_own" on public.saved_games;
create policy "saved_games_select_own"
  on public.saved_games for select
  using (auth.uid() = user_id);

drop policy if exists "saved_games_insert_own" on public.saved_games;
create policy "saved_games_insert_own"
  on public.saved_games for insert
  with check (auth.uid() = user_id);

drop policy if exists "saved_games_update_own" on public.saved_games;
create policy "saved_games_update_own"
  on public.saved_games for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "saved_games_delete_own" on public.saved_games;
create policy "saved_games_delete_own"
  on public.saved_games for delete
  using (auth.uid() = user_id);

-- games 表补充 game_data(jsonb)（若已按旧文档建表）
alter table public.games
  add column if not exists game_data jsonb;

-- rooms 表补充 rematch_swap_colors：再来一局邀请是否要求黑白互换（同意后翻转 host_color 并复位）
alter table public.rooms
  add column if not exists rematch_swap_colors boolean not null default false;

comment on column public.rooms.rematch_swap_colors is
  '再来一局邀请是否要求黑白互换；同意后按此翻转 host_color，处理后复位为 false';

-- 【可选】让 rooms 可被真正回收：把 games.room_id 改为可空 + 删除时置空
-- 现状：games.room_id 为 NOT NULL 且外键未配置级联，房间一旦被对局归档引用就无法删除，
-- 服务端已做代码兜底（改为置 status=finished）。若希望定时清理能回收这些房间，执行：
-- alter table public.games alter column room_id drop not null;
-- alter table public.games drop constraint if exists games_room_id_fkey;
-- alter table public.games
--   add constraint games_room_id_fkey foreign key (room_id)
--   references public.rooms(id) on delete set null;
```

## 9. 构建与部署

- **前端开发**：`rolldown-vite` 直接解析 TypeScript/Vue 源文件，HMR 热更新
- **前端生产构建**：`vite build` → `apps/web/dist/` 静态资源
- **目标浏览器**：`baseline-widely-available`（现代浏览器）
- **BFF 开发**：`tsx watch src/index.ts` → 热重载（监听 3001）
- **BFF 构建**：`tsc -p tsconfig.build.json` → `apps/server/dist/`
- **BFF 生产启动**：`node dist/index.js`
- **BFF 部署**：任意 Node.js 运行环境（不再依赖 Next.js 平台特性；`tsc` 只做编译不打包，`@infisical/sdk` 的原生二进制由 Node 运行时直接加载）
- **前端部署**：Vercel / Netlify / Cloudflare Pages 等静态托管

## 10. 未来建设方案（规划）

> 以下为已明确的后续建设方向，本轮**均未实现**，仅写入规划；协议层的事件类型名已在上游预留。

### 10.1 计时 / 读秒

- **协议预留**：`clock`（服务端下发剩余时间 / 阶段切换）、`clock_tick`（倒计时 tick）事件类型已在服务端与 `@go-game/network` 客户端预留，本轮不发送。
- **数据结构方向**：后续对 `rooms` 表新增 `time_control`（如基本时限 + 读秒次数），对 `moves` 表新增 `deadline` 或对局级 `turn_started_at` / `move_timeout` 字段来支持超时判负；超时触发逻辑走 BFF（服务端权威计时，避免客户端篡改）。

### 10.2 聊天

- **内存版已实现**：上行 `POST /api/rooms/:id/chat`（REST，与落子同口径），服务端校验长度/频率后经 `room-pool.broadcast` 下发 `chat` 事件；前端 `ChatPanel` 展示，未连接时禁用输入，终局后可继续聊。
- **系统消息**：不在服务端落地，由前端按既有 WS 事件（join/ready/start/end/rematch/left/closed）派生为彩色小字，避免双来源与额外协议。
- **待做（需要历史时）**：新建 `chat_messages` 表（`room_id`、`sender_id`、`content`、`created_at`），进房时按时间倒序拉取最近 N 条；同时补保留/清理策略（可挂到 `room-cleanup`）。

### 10.3 观战 / 匹配 / 排位 / 私密房

- **观战**：当前 WS 的 `snapshot` / `move_client` 广播天然支持第三方只读连接，后续只需放开「非参与者可订阅」的鉴权并新增观战者身份标识。
- **匹配 / 排位**：`profiles.rating`（默认 1200）字段已就绪，可在此基础上实现匹配队列与 Elo 更新；`games` 表已记录 `winner_id` 支撑战绩统计。
- **邀请码 / 私密房**：在 `rooms` 表新增 `invite_code` / `visibility` 字段，房间列表与加入接口按可见性过滤即可。
- **再来一局（已实现）**：房主与访客均可发起邀请（`rematch_requested_by`），对方同意后清空落子直接开新局；**换边（已实现）**：发起时可选「再来一局」或「再来一局（黑白互换）」，标记随邀请落库（`rematch_swap_colors`），被邀请方看到对应文案后同意才翻转 `host_color`；对手离线重开房间的分支不换边。

### 10.4 多实例演进

- **现状约束**：`room-pool.ts` 为**进程内内存**实现（房间连接池、断线宽限定时器、心跳均存于单进程 `Map`），依赖「BFF 单实例长驻」假设。
- **演进方向**：多实例部署时，将连接池注册 / 房间广播 / 断线宽限改为 **Redis pub/sub**（广播 + 房间状态）或 **Postgres LISTEN/NOTIFY**（DB 变更通知）等共享存储，避免广播与宽限在多进程间失效。
