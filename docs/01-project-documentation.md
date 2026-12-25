# 项目架构文档

## 1. 概述

网页围棋（Go Game Monorepo）是一个基于 **Vue 3 + Hono (BFF) + TypeScript + Supabase** 的全栈围棋应用，采用 **pnpm Workspace Monorepo** 架构。项目实现完整围棋规则（落子、提子、打劫、中国数子法），支持本地 IndexedDB 持久化、棋局导入导出（JSON/SGF）、模拟复盘、1v1 联机对战（房间制，BFF WebSocket 实时通道）等功能。

**三层架构**：

```
Vue 3 前端 (apps/web)  →  Hono BFF (apps/server)  →  Supabase (PostgreSQL + Auth)
     Vite dev server            Hono 路由 + WebSocket         with RLS policies
     :3000 (代理 /api → 3001)   :3001 (联机实时走 BFF WS)     (managed via Infisical)
```

仓库名：`go_game_web`，Git 根目录为 `go-game-monorepo/`。

## 2. 技术栈

| 技术                  | 版本  | 用途                                                                   |
| --------------------- | ----- | ---------------------------------------------------------------------- |
| Vue 3                 | ^3.5  | 前端框架（Composition API + SFC）                                      |
| Vite (Rolldown)       | ^7.0  | 前端构建工具（Rolldown 引擎）                                          |
| Hono                  | ^4.13 | BFF 服务端框架（API 路由 + 中间件）                                    |
| @hono/node-server     | ^2.1  | 在 Node.js 运行时上托管 Hono 应用                                      |
| dotenv                | ^17.4 | 加载 `apps/server/.env.local` 环境变量                                 |
| tsx                   | ^4.23 | 开发期直接运行 TypeScript（`tsx watch` 热重载）                        |
| TypeScript            | ^5.8  | 类型安全                                                               |
| Pinia                 | ^2.3  | 前端状态管理                                                           |
| Tailwind CSS          | ^3.4  | 原子化 CSS                                                             |
| LocalForage           | ^1.10 | IndexedDB 封装（本地持久化）                                           |
| Supabase              | —     | 后端即服务（PostgreSQL + Auth；实时通道由 BFF WebSocket 承载）         |
| @supabase/ssr         | ^0.5  | Supabase SSR 客户端（服务端 cookie 读写）                              |
| @supabase/supabase-js | ^2.49 | Supabase JS 客户端                                                     |
| Infisical SDK         | ^2.0  | 密钥管理（SUPABASE_URL / PUBLISHABLE_KEY / SERVICE_ROLE_KEY 动态注入） |
| Vue Router            | ^4.5  | SPA 前端路由                                                           |
| pnpm                  | ^9.0  | Workspace Monorepo 包管理                                              |

## 3. Monorepo 目录结构

```
go-game-monorepo/
├── apps/
│   ├── web/                          # Vue 3 前端应用
│   │   ├── src/
│   │   │   ├── main.ts               # 应用启动入口（createApp + router + pinia）
│   │   │   ├── App.vue               # 根组件（RouterView）
│   │   │   ├── router/index.ts       # SPA 路由（/ → HomeView, /game → GameView）
│   │   │   ├── stores/               # Pinia 状态管理
│   │   │   │   ├── gameStore.ts      # 围棋游戏状态（封装 GoGame 实例）
│   │   │   │   ├── authStore.ts      # 认证状态（登录/注册/登出/会话，fetch BFF API）
│   │   │   │   ├── uiStore.ts        # UI 状态（弹窗、通知、棋盘大小选择）
│   │   │   │   ├── onlineGameStore.ts # 联机对局状态单例（连接/阶段/终局/成员/再来一局）
│   │   │   │   └── onlineRoomStore.ts # 全局等待房间（轮询/浮框/开始棋局）
│   │   │   ├── views/                # 页面级组件
│   │   │   │   ├── HomeView.vue      # 初始页面
│   │   │   │   ├── RoomsView.vue     # 联机大厅（房间列表/创建/加入）
│   │   │   │   └── GameView.vue      # 游戏主页面（单机/联机共用）
│   │   │   ├── components/auth/      # 认证组件
│   │   │   │   └── AuthModal.vue     # 登录/注册弹窗
│   │   │   ├── components/rooms/     # 联机大厅组件
│   │   │   │   └── GlobalWaitingBadge.vue # 全局等待浮框（任意页面可见）
│   │   │   ├── components/game/      # 对局页组件
│   │   │   │   ├── MobileControlsSheet.vue # 移动端底部操作面板
│   │   │   │   ├── MobileChatSheet.vue     # 移动端聊天弹层（顶栏图标唤起、键盘上移适配）
│   │   │   │   ├── OnlineMembersCard.vue   # 联机成员列表（宽屏左侧栏 / 小屏右侧栏复用）
│   │   │   │   └── ChatPanel.vue           # 对局聊天面板（用户消息 + 彩色系统消息）
│   │   │   ├── components/modals/    # 弹窗组件
│   │   │   │   ├── ExitConfirmModal.vue   # 退出确认
│   │   │   │   ├── GameOverModal.vue      # 对局结束
│   │   │   │   ├── LoadGameModal.vue      # 导入棋局（JSON/SGF）
│   │   │   │   ├── NewGameConfirm.vue     # 新局确认
│   │   │   │   ├── SaveGameModal.vue      # 保存棋局
│   │   │   │   └── SavedGamesModal.vue    # 查看已保存棋局列表
│   │   │   ├── composables/          # Vue 组合函数（业务逻辑桥接层）
│   │   │   │   ├── useGame.ts        # 游戏操作（落子、悔棋、停手、模拟控制）
│   │   │   │   ├── useKeyboard.ts    # 全局键盘快捷键
│   │   │   │   ├── useStorage.ts     # 存储/导入/导出操作
│   │   │   │   ├── useReplay.ts      # 复盘自动播放控制（1 秒前进 1 手）
│   │   │   │   └── useMediaQuery.ts  # 响应式视口检测（移动端 H5 适配）
│   │   │   └── assets/styles/        # 全局样式（Tailwind 基础层）
│   │   ├── index.html
│   │   ├── vite.config.ts            # 构建配置（resolve.alias 包映射，port 3000）
│   │   └── tailwind.config.js
│   └── server/                       # Hono BFF 服务端
│       ├── src/
│       │   ├── index.ts              # 进程入口：dotenv 加载 .env.local → @hono/node-server serve（PORT 默认 3001）
│       │   ├── app.ts                # Hono 应用实例：logger + cors(/api/*) + onError 兜底 + 路由挂载
│       │   ├── routes/
│       │   │   ├── auth.ts           # 认证接口（register/login/logout/me/callback/resend-confirmation）
│       │   │   ├── rooms.ts          # 房间接口（REST 11 端点 + WS 实时通道，已实现）
│       │   │   └── ai.ts             # AI 接口（501 占位，待实现）
│       │   └── lib/
│       │       ├── infisical/index.ts  # Infisical SDK 封装（60s 缓存 secrets）
│       │       ├── room-pool.ts        # 房间连接池/广播/断线宽限/心跳（进程内）
│       │       ├── room-cleanup.ts     # 超时房间定时清理（每 60s）
│       │       └── supabase/
│       │           ├── server.ts       # createClient(c: Context)（Cookie 读写 + Infisical 密钥）
│       │           └── admin.ts        # createAdminClient()（service_role 绕过 RLS）
│       ├── .env.example               # 环境变量模板（INFISICAL_* / PORT / WEB_ORIGIN）
│       ├── eslint.config.mjs          # 独立 ESLint flat config（替代原 next lint）
│       ├── tsconfig.json              # NodeNext，typecheck 用（noEmit）
│       ├── tsconfig.build.json        # 构建用（outDir: dist）
│       └── package.json               # @go-game/server（默认 port 3001）
├── packages/
│   ├── core/                         # 围棋核心引擎（纯逻辑，无 UI 依赖）
│   │   └── src/
│   │       ├── GoGame.ts             # 主游戏类（状态机：playing → ko_check → capture → switch）
│   │       ├── board.ts              # 棋盘算法（BFS 找连通组、气数计算、提子、星位）
│   │       ├── territory.ts          # 中国数子法目数计算
│   │       ├── sgf.ts                # SGF 格式解析 / 生成
│   │       ├── replay.ts             # 复盘按步序号复原棋盘（含提子）
│   │       └── types.ts              # 类型定义与枚举常量
│   ├── ui/                           # 可复用 UI 组件库
│   │   └── src/components/
│   │       ├── GoBoard/              # Canvas 2D 棋盘渲染（DPR 适配 + 渐变棋子）
│   │       ├── GameInfo/             # 对局信息面板（玩家/目数/提子/领地/步数）
│   │       ├── GameControls/         # 操作按钮面板（新局/悔棋/停手/认输/模拟）
│   │       ├── ReplayControls/       # 复盘控制条（进度条 + 后退/播放暂停/前进 + 退出）
│   │       └── BoardSizeSelector/    # 棋盘大小选择器（9×9 / 13×13 / 19×19）
│   ├── storage/                      # 本地持久化存储
│   │   └── src/GameStorage.ts        # LocalForage 单例（GoGameDB → savedGames store）
│   ├── ai/                           # AI 对战引擎（预留，typescript 空壳）
│   └── network/                      # 联机通信层（BFF WebSocket 客户端，已实现）
├── docs/                             # 项目文档（01 架构 / 02 实现计划 / 03 SOP）
├── .gitignore
├── .npmrc                            # pnpm 配置
├── .prettierrc                       # 代码格式化
├── package.json                      # 根 scripts（dev/build/typecheck/lint/format）
├── pnpm-workspace.yaml               # Monorepo 工作区声明
└── tsconfig.base.json                # 共享 TypeScript 配置
```

## 4. 核心架构分层

### 4.1 游戏引擎层（packages/core）

**GoGame 类** 是整个应用的逻辑核心，采用状态机模式管理一局围棋的完整生命周期：

| 阶段               | 动作                                                           | 说明                                      |
| ------------------ | -------------------------------------------------------------- | ----------------------------------------- |
| `placeStone(x, y)` | 位置校验 → 克隆棋盘 → 落子 → 检测对方提子 → 自杀检测 → ko 检测 | 返回 `PlaceResult { success, error? }`    |
| `pass()`           | 记录停手 → consecutivePasses++ → 切换玩家                      | 双停手触发死棋标记流程（由 useGame 检测） |
| `resign()`         | 立即结束 → winner = 对手                                       | 模拟模式中不可用                          |
| `undoMove()`       | 弹出最后一步 → 恢复棋盘/提子/ko → 重算领土                     | 模拟/正常模式各自维护                     |

**内部数据结构 (GameState)**：

```
board: StoneColor[][]        # 棋盘二维数组
currentPlayer: StoneColor    # 当前玩家（Black/White）
moveHistory: Move[]          # 正式落子历史（含 step/capturedStones）
lastKoPosition: Position?    # 当前打劫点（禁落子）
isGameOver: boolean          # 游戏结束标志
winner: StoneColor?          # 胜方
consecutivePasses: number    # 连续停手计数
isSimulationMode: boolean    # 是否处于模拟模式
simulationMoves: Move[]      # 模拟步数（独立于 moveHistory）
preSimulationState: GameState? # 进入模拟前的状态快照（deep copy via JSON）
territory: TerritoryResult   # 实时目数统计
```

**模拟模式机制**：

- `startSimulation()`：深拷贝当前 GameState → 进入模拟模式
- 模拟中落子写入 `simulationMoves[]` 而非 `moveHistory[]`
- `applySimulation()`：将 simulationMoves 合并到 moveHistory
- `endSimulation()`：丢弃所有模拟步数，恢复 preSimulationState

**棋盘算法（board.ts）**：

- `getGroup(board, pos)` — BFS 广度优先搜索找连通棋子组
- `countLiberties(board, group)` — 计算气数
- `removeGroup(board, group)` — 提子（将棋组所有位置设为 Empty）
- `getStarPoints(boardSize)` — 星位坐标（不同棋盘大小不同星位布局）
- `opponentColor(color)` — 翻转颜色

**数子法（territory.ts）**：

- `calculateTerritory(board, capturedBlack, capturedWhite, deadStones?)` — 中国数子法填空算法
- 遍历所有空格 BFS 找区域 → 检测区域边界颜色 → 全黑/全白边境 → 归属对应颜色
- 总目数 = 领地 + 提子数（黑: blackTerritory + capturedWhite, 白: whiteTerritory + capturedBlack）

**SGF 支持（sgf.ts）**：

- `generateSGF(boardSize, moves, komi=6.5)` — 生成标准 SGF 文本（GM/SZ/KM/AP 元数据 + B[]/W[] 步序列）
- `parseSGF(sgf)` — 解析 SGF 为 `{ boardSize, moves, komi }`
- `replayMoves(boardSize, moves)` — 回放步序列重建棋盘

### 4.2 BFF 服务层（apps/server）

**架构设计**：Hono 作为 BFF（Backend For Frontend），运行在 `@hono/node-server` 之上，位于 Vue 前端和 Supabase 之间，负责：

1. **密钥安全管理**：通过 Infisical SDK 动态获取 Supabase 密钥，避免客户端暴露 `service_role`
2. **服务端认证**：使用 `@supabase/ssr` 的 `createServerClient` 在 Hono 路由中读写 cookie，完成用户会话管理
3. **Admin 权限操作**：`createAdminClient` 使用 `service_role` key 执行需要绕过 RLS 的特权操作
4. **API 代理**：前端通过 `fetch('/api/...')` 调用 BFF，BFF 再操作 Supabase，前端不直接持有 Supabase 密钥
5. **WebSocket 广播**：联机实时通道由 BFF 承载（`/api/rooms/:id/ws`），落子写库后由 BFF 进程内连接池直接向房间广播，不依赖 Supabase Realtime

**Cookie 会话适配**（迁移要点）：迁移到 Hono 后不再有 `cookies()` / `NextResponse`。[lib/supabase/server.ts](../apps/server/src/lib/supabase/server.ts) 暴露 `createClient(c: Context)`：

- 读取：用 `@supabase/ssr` 的 `parseCookieHeader(c.req.header('Cookie'))` 解析请求 Cookie
- 写入：用 `serializeCookieHeader(...)` 生成 `Set-Cookie`，并以 `append: true` 追加写入响应头，避免 Supabase 会话 cookie 被分片（`.0` / `.1`）时相互覆盖
- 路由调用方写法为 `const supabase = await createClient(c)`

**Supabase 客户端两种模式**：

| 客户端                         | 路径                                                                | 用途                               | 密钥来源                                               |
| ------------------------------ | ------------------------------------------------------------------- | ---------------------------------- | ------------------------------------------------------ |
| `server.ts→createClient(c)`    | [lib/supabase/server.ts](../apps/server/src/lib/supabase/server.ts) | 路由中服务端操作（含 cookie 读写） | Infisical `SUPABASE_URL` + `SUPABASE_PUBLISHABLE_KEY`  |
| `admin.ts→createAdminClient()` | [lib/supabase/admin.ts](../apps/server/src/lib/supabase/admin.ts)   | 绕过 RLS 的特权操作                | Infisical `SUPABASE_URL` + `SUPABASE_SERVICE_ROLE_KEY` |

> 说明：原浏览器端客户端 `lib/supabase/client.ts` 已随迁移删除——BFF 不再产出浏览器 bundle，前端也不直接持有 Supabase 密钥。联机实时通道由 BFF WebSocket（`/api/rooms/:id/ws`）承载，前端仅通过同域 WebSocket 客户端（`@go-game/network`）连接，无需直连 Supabase Realtime、也不持有 Supabase 密钥。

**Infisical 密钥管理**（[lib/infisical/index.ts](../apps/server/src/lib/infisical/index.ts)）：

- 初始化需要 `INFISICAL_TOKEN` + `INFISICAL_PROJECT_ID` 环境变量
- `getSecret(secretName)` 从 Infisical 获取对应环境的密钥（dev/prod）
- 内置 Map 内存缓存，TTL 60 秒，避免每次请求都调用 Infisical API
- 环境变量仅在 server 侧（`INFISICAL_*`），不暴露给浏览器

**CORS 配置**（[src/app.ts](../apps/server/src/app.ts)）：

- 由 Hono 内置 `cors` 中间件处理，仅作用于 `/api/*` 路径
- 允许来源由 `WEB_ORIGIN` 决定（默认 `http://localhost:3000`，即 Vite 前端）
- 允许 `Content-Type` / `Authorization` header，支持 `credentials: true`（cookie 认证）
- 原 `next.config.mjs` 的 `headers()` CORS 方案已随迁移废弃

**API 路由结构**（Hono 子应用，auth / rooms 已实现，ai 待实现）：

各模块拆分为独立 Hono 子应用（`routes/auth.ts` / `routes/rooms.ts` / `routes/ai.ts`），由 [app.ts](../apps/server/src/app.ts) 通过 `app.route('/api/auth', auth)` 等方式挂载；接口路径、请求体与成功响应保持不变，**错误响应统一为 `{ error: string, code?: string }`，状态码按上游错误语义映射**（认证接口见下方「认证错误契约」）。

| 方法 | 路径                             | 说明                                  | 状态      |
| ---- | -------------------------------- | ------------------------------------- | --------- |
| POST | `/api/auth/register`             | 用户注册（含邮箱验证回调）            | ✅ 已实现 |
| POST | `/api/auth/login`                | 用户登录                              | ✅ 已实现 |
| POST | `/api/auth/logout`               | 用户登出                              | ✅ 已实现 |
| GET  | `/api/auth/me`                   | 获取当前用户                          | ✅ 已实现 |
| GET  | `/api/auth/callback`             | 邮箱验证 PKCE 回调                    | ✅ 已实现 |
| POST | `/api/auth/resend-confirmation`  | 重发注册确认邮件                      | ✅ 已实现 |
| GET  | `/api/rooms`                     | 房间列表（仅 waiting，附带房主昵称）  | ✅ 已实现 |
| POST | `/api/rooms`                     | 创建房间（同一房主 waiting 幂等复用） | ✅ 已实现 |
| GET  | `/api/rooms/:id`                 | 房间详情 + 按 step 升序的落子列表     | ✅ 已实现 |
| POST | `/api/rooms/:id/join`            | 加入房间（写入 guest_id，等待准备）   | ✅ 已实现 |
| POST | `/api/rooms/:id/ready`           | 访客准备（auto_start 房间直接开局）   | ✅ 已实现 |
| POST | `/api/rooms/:id/start`           | 房主开始棋局（校验已准备 + 访客在线） | ✅ 已实现 |
| POST | `/api/rooms/:id/rematch/request` | 发起再来一局邀请（房主/访客均可）     | ✅ 已实现 |
| POST | `/api/rooms/:id/rematch/accept`  | 同意再来一局（清盘并直接开新局）      | ✅ 已实现 |
| POST | `/api/rooms/:id/rematch/decline` | 拒绝再来一局                          | ✅ 已实现 |
| POST | `/api/rooms/:id/leave`           | 离开房间（等待解散 / 对局中判负）     | ✅ 已实现 |
| POST | `/api/rooms/:id/moves`           | 落子/停手/认输（服务端规则裁决）      | ✅ 已实现 |
| POST | `/api/rooms/:id/chat`            | 发送聊天消息（长度/频率校验后广播）   | ✅ 已实现 |
| GET  | `/api/rooms/:id/ws`              | 房间 WebSocket 实时通道               | ✅ 已实现 |
| POST | `/api/ai/move`                   | AI 落子                               | 🚧 501    |

**房间运行时模块（BFF 进程内）**：

| 模块     | 路径                                                          | 职责                                                                                                                                                                                                                  |
| -------- | ------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 连接池   | [lib/room-pool.ts](../apps/server/src/lib/room-pool.ts)       | 维护 `roomId → 连接集合` 映射；提供 `broadcast` 房间广播、`closeRoom` 关闭连接并清理定时器；断线宽限两段式（5s 广播未连接 / 20s 判定踢出，期间重连取消）；应用层心跳每 60s 发送 `ping`，超过 90s 未回 `pong` 强制断开 |
| 定时清理 | [lib/room-cleanup.ts](../apps/server/src/lib/room-cleanup.ts) | 每 60s 扫描并删除 `status ∈ (waiting, finished, aborted)` 且创建超过 30 分钟的房间；不触碰 `playing`                                                                                                                  |
| 进程入口 | [src/index.ts](../apps/server/src/index.ts)                   | 启动时注册心跳与清理任务，并注入 `WebSocketServer({ noServer: true })` 接管升级握手                                                                                                                                   |

> 两个运行时模块均为**进程内内存实现**，依赖「BFF 单实例长驻」假设；多实例部署需迁移到 Redis 等共享存储。

**认证错误契约（统一映射）**：

认证接口（register / login / logout / resend-confirmation / callback）的失败响应统一由 [lib/supabase/auth-error.ts](../apps/server/src/lib/supabase/auth-error.ts) 映射：响应体形如 `{ error, code }`，`error` 为中文提示、`code` 为业务错误码，前端据此展示提示或做分支处理。

| 上游情况                                                                                                                                  | 响应状态                                   | code                        | 中文提示                               |
| ----------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ | --------------------------- | -------------------------------------- |
| 网络不可达（`AuthRetryableFetchError`）                                                                                                   | 502                                        | `AUTH_UPSTREAM_UNREACHABLE` | 认证服务暂时不可用，请稍后重试         |
| 上游 5xx（含确认邮件发送失败 `unexpected_failure`）                                                                                       | 502                                        | `AUTH_UPSTREAM_ERROR`       | 认证服务暂时不可用，请稍后重试         |
| 限流（`over_email_send_rate_limit` / `over_request_rate_limit` / 429）                                                                    | 429                                        | `AUTH_RATE_LIMITED`         | 操作过于频繁，请稍后重试               |
| 邮箱已注册（`email_exists` / `user_already_exists`）                                                                                      | 409                                        | `EMAIL_ALREADY_REGISTERED`  | 该邮箱已被注册，请直接登录             |
| 邮箱未验证（`email_not_confirmed`）                                                                                                       | 401                                        | `EMAIL_NOT_CONFIRMED`       | 邮箱尚未验证，请先查收验证邮件         |
| 登录凭证错误（`invalid_credentials`）                                                                                                     | 401                                        | `INVALID_CREDENTIALS`       | 邮箱或密码错误                         |
| 邮箱格式非法（`email_address_invalid` / `validation_failed`）                                                                             | 400                                        | `INVALID_EMAIL`             | 邮箱格式不正确，请检查后重试           |
| 密码过弱（`weak_password`）                                                                                                               | 400                                        | `WEAK_PASSWORD`             | 密码强度不足，请至少使用 6 位字符      |
| 注册被关闭（`signup_disabled`）                                                                                                           | 403                                        | `SIGNUP_DISABLED`           | 当前未开放注册                         |
| 验证链接无效/过期（`pkce_code_verifier_not_found` / `flow_state_not_found` / `flow_state_expired` / `bad_code_verifier` / `otp_expired`） | 400                                        | `EMAIL_VERIFICATION_FAILED` | 验证链接无效或已过期，请重新登录或重试 |
| 其他 4xx                                                                                                                                  | 接口默认（register/resend 400、login 401） | 上游 code 或 `AUTH_ERROR`   | 操作失败，请稍后重试（原文仅进日志）   |

同时 BFF 会输出结构化日志 `[auth] <scope> failed: { name, status, code, message }`，其中 `scope` 为具体接口动作；原始英文错误（如 `Error sending confirmation email`）只进日志、不回传前端。

**联机对战数据流（通过 BFF，动作用 REST、实时推送走 BFF WebSocket）**：

```
[Vue 前端]  fetch('/api/auth/login', { email, password })
    ↓
[Hono BFF]  createClient(c) → supabase.auth.signInWithPassword()
    ↓ (set auth cookie)
[房主]      POST /api/rooms { board_size, auto_start } → 写入 waiting 房间（同房主幂等复用）
    ↓
[访客]      POST /api/rooms/:id/join → 写入 guest_id、guest_ready=false，广播 player_joined
    ↓
[双方]      new WebSocket(`/api/rooms/:id/ws?lastStep=0`)
    ↓
[Hono BFF]  upgradeWebSocket：鉴权(401/403) → 建连 → 下发 snapshot（room / 增量 moves / myColor / status / players）
    ↓
[访客]      POST /api/rooms/:id/ready → guest_ready=true，广播 player_ready；auto_start 房间同时置 playing 并广播 game_started
    ↓
[房主]      POST /api/rooms/:id/start → 校验「已准备 + 访客在连接池中」→ 置 playing，广播 game_started
    ↓
[落子方]    POST /api/rooms/:id/moves { action: 'move' | 'pass' | 'resign', x, y }
    ↓
[Hono BFF]  GoGame 重放棋谱裁决 → supabase.from('moves').insert()
    ↓ (room-pool.broadcast)
[对手]      WS 收到 move_client 事件 → 棋盘更新
    ↓
[终局]      BFF 归档 games（result 枚举）→ 置 rooms.status=finished → 广播 game_end
    ↓
[再来一局]  POST /rematch/request → 对方在线则广播 rematch_invited，等待 accept/decline；
            对方同意 → 删除 moves、置 playing、广播 rematch + game_started
```

### 4.3 状态管理层（apps/web/src/stores/）

**gameStore**（封装单个 GoGame 实例）：

```typescript
defineStore('game', () => {
  const goGame = ref(new GoGame(BoardSize.Large));
  const gameState = computed(() => goGame.value.getState()); // 只读
  // 方法: placeStone, undo, pass, resign, reset(boardSize?),
  //       startSimulation, endSimulation, applySimulation,
  //       loadGame(data), exportToSGF, importFromSGF, markDeadStones,
  //       canUndo, calculateTerritory
});
```

**uiStore**（所有 UI 状态标志）：

```typescript
defineStore('ui', () => {
  // 弹窗标志
  const showSaveModal = ref(false); // 保存棋局弹窗
  const showLoadModal = ref(false); // 导入棋局弹窗
  const showGameOverModal = ref(false); // 对局结束弹窗
  const showDeadStoneMarker = ref(false); // 死棋标记模式
  const showSimHistory = ref(false); // 模拟历史浮层
  const showNewGameConfirm = ref(false); // 新局确认弹窗
  const showExitConfirm = ref(false); // 退出确认弹窗
  // 棋盘设置
  const selectedBoardSize = ref(BoardSize.Large); // 当前选中大小
  const pendingBoardSize = ref<BoardSize | null>(null); // 待确认大小
  // Toast 通知
  const toasts = ref<Toast[]>([]); // 3 秒自动消失
  function toast(message, type); // 显示通知
  function dismissToast(id); // 手动关闭通知
});
```

**onlineGameStore**（联机对局状态的**唯一单例**，取代原 `useOnlineGame` 组合函数）：

- 持有 `WebSocketNetworkService` 单例，负责建连（拉取快照并重放历史）与销毁；
- 维护 `activeRoomId` / `phase`（waiting/playing/finished/aborted）/ `connectionState` / `resultText` / `hasGuest` / `players` / `roomInfo` / `roomClosedMessage` 等；
- 由服务端快照与 WS 事件驱动，把落子、加入/离开、准备、开局、终局、解散、再来一局等事件桥接到 `gameStore` / `uiStore`；
- 动作上报（落子/停手/认输、准备/开始、再来一局邀请/同意/拒绝）统一走 REST，WS 仅做服务端 → 客户端推送；
- 全局唯一：等待浮框与对局页共享同一份联机状态，避免各自持有 ref 导致状态不一致；
- 维护 `chatMessages` 聊天流（上限 100 条）：用户消息来自 `chat` 广播，系统消息由既有 WS 事件在前端派生并按 `level` 着色（success 绿 / info 蓝 / warning 橙 / danger 红），发送走 REST（`POST /api/rooms/:id/chat`）。

**onlineRoomStore**（全局等待房间）：

- 维护 `waitingRoom`（当前用户自己创建、仍为 waiting 的房间）与 2.5s 轮询；
- 对手加入/房间失效时更新状态，`joinedRoom` 作为一次性事件供全局浮框消费并跳转 `/game?room=<id>`；
- `hydrate()` 从 `GET /api/rooms` 重新识别自己的等待房间，支持刷新/切路由后恢复。

### 4.4 组合函数层（apps/web/src/composables/）

这是 **Store ↔ View 的桥接层**，封装业务流程：

**useGame()**：
| 方法 | 功能 |
|------|------|
| `handlePlaceStone(pos)` | 落子 → 检测结果 → 检测双停手触发死棋标记 |
| `handleUndo()` | 悔棋 |
| `handlePass()` | 停手 → 检测双停手 |
| `handleResign()` | 认输 → 弹出 GameOverModal |
| `handleNewGame()` | 弹出 NewGameConfirm |
| `handleBoardSizeChange(size)` | 设置 pendingBoardSize → 弹出确认 |
| `confirmNewGame()` | 确认新局 → reset 棋盘大小 |
| `cancelNewGame()` | 取消 → 清除 pendingBoardSize |
| `handleStartSimulation()` | 开启模拟 |
| `handleEndSimulation()` | 关闭模拟（丢弃） |
| `handleApplySimulation()` | 应用模拟步数 |

**useStorage()**：
| 方法 | 功能 | 涉及组件 |
|------|------|----------|
| `saveCurrentGame(name, note)` | 序列化 → GameStorage.saveGame() | SaveGameModal |
| `loadSavedGames(page, keyword)` | 分页查询 | SavedGamesModal |
| `loadGame(id, asSimulation?)` | 反序列化加载 | SavedGamesModal |
| `loadFromJSON(json)` | JSON 文本解析导入 | LoadGameModal |
| `importFromSGF(sgf)` | SGF 文本解析导入 | LoadGameModal |
| `deleteGame(id)` | 删除棋局 | SavedGamesModal |
| `downloadJSON()` | 浏览器下载 .json | SavedGamesModal |
| `downloadSGF()` | 浏览器下载 .sgf | SavedGamesModal |

**useKeyboard()**（全局键盘快捷键，`onMounted` 注册，`onUnmounted` 移除）：
| 快捷键 | 功能 |
|--------|------|
| `Ctrl+Z` | 悔棋 |
| `Ctrl+S` | 保存棋局（非模拟且非结束状态） |
| `Ctrl+N` | 新局确认 |
| `Escape` | 关闭当前弹窗 |

**其他组合函数**：`useReplay`（复盘自动播放）、`useMediaQuery`（移动端视口检测）。

> **联机状态已不再使用 `useOnlineGame`**：该组合函数已删除，联机状态上移为 `onlineGameStore` 单例（原因与职责见 4.3），避免浮框与对局页各持一份状态。

### 4.5 视图层

**路由**（[router/index.ts](../apps/web/src/router/index.ts)）：
| 路径 | 组件 | 说明 |
|------|------|------|
| `/` | [HomeView](../apps/web/src/views/HomeView.vue) | 初始页面（含「联机大厅」入口） |
| `/rooms` | [RoomsView](../apps/web/src/views/RoomsView.vue) | 联机大厅（房间列表 / 创建 / 加入） |
| `/game` | [GameView](../apps/web/src/views/GameView.vue) | 游戏主页面（单机 / 联机共用，联机时带 `?room=<id>`） |

**HomeView**（初始页面）：

- 围棋主题视觉（渐变背景 + 棋盘图案）
- **棋盘大小选择器**（BoardSizeSelector）：设置在 `uiStore.selectedBoardSize`
- 四个入口按钮：
  - **开始对局** → `gameStore.reset(uiStore.selectedBoardSize)` → 导航 `/game`
  - **导入棋局** → 打开 LoadGameModal（JSON Tab / SGF Tab）
  - **查看现有棋局** → 打开 SavedGamesModal（IndexedDB 本地列表）
  - **联机对战** → 校验登录态后导航 `/rooms`
- LoadGameModal 成功导入后通过 `@loaded` emit 导航到 `/game`

**RoomsView**（联机大厅）：

- 展示 `waiting` 公开房间（房主昵称 / 棋盘尺寸 / 加入按钮），并过滤自己创建的房间；
- 创建房间区：棋盘尺寸三选一 + `auto_start` 勾选（语义为「访客准备后自动开局」）；创建按钮有提交中禁用，防止重复请求；
- 已有等待房间时，创建/加入前先弹「切换房间」确认，避免同时存在两个等待房间；
- 创建成功后不跳转，交给 `onlineRoomStore` 维护等待房间并由全局浮框展示；
- 加入成功后初始化执子颜色与棋盘并跳转 `/game?room=<id>`。

**GlobalWaitingBadge**（全局等待浮框）：

- 右下角固定卡片，无遮罩、不拦截页面操作，任意页面可见；
- 展示棋盘尺寸与等待提示，提供「开始棋局」（对手已准备时）「进入房间」「取消房间」；
- 消费 `onlineRoomStore.joinedRoom` 一次性事件后自动跳转对局页；进入联机前若有单机棋局会自动保存。

**GameView**（游戏主页面）：

- **Top Bar**：← 返回首页 + BoardSizeSelector + 游戏状态标签（进行中/模拟中/复盘中/已结束）
- **GoBoard**：Canvas 2D 棋盘，支持落子、悬停预览（径向渐变 + 玩家颜色区分）、最后落子标记、模拟步数标签、死棋标记
- **GameInfo**：当前玩家、目数统计、提子数、领地、步数
- **游戏控制**（GameControls）：新局、悔棋、停一手、认输、保存棋局、导入棋局、导出（JSON/SGF）、模拟控制
- **模拟历史**：紫色悬浮按钮（📜）→ 点击展开浮层面板（z-50），列出模拟步数
- **复盘控制**（ReplayControls）：棋盘下方可拖动进度条 + 后退/播放暂停/前进图标按钮 + 步数显示 + 退出复盘，用于对已结束棋局逐手回放（播放每 1 秒前进 1 手）
- **死棋标记**：双停手后出现，用户标记死棋 → 确认 → 弹出 GameOverModal
- **Toast 通知**：右上角固定定位，success/error/warning/info 四种类型，3 秒自动消失
- **联机成员卡片**：展示房主/访客昵称、执子颜色与在线状态（数据来自 `snapshot.players` 与增量事件）
- **对局聊天**（`ChatPanel`）：宽屏（≥1280px）与成员列表一起置于**棋盘左侧栏**，中等屏（1024–1279px）留在右侧栏，竖屏通过顶栏聊天图标唤起底部弹层（`MobileChatSheet`）。消息区**固定高度**（侧栏 `h-56`、弹层 `h-[38vh]`），无消息时保持空白占位不坍缩
- **竖屏聊天入口**：聊天图标位于操作菜单按钮左侧，收到**对方**发言且弹层收起时右上角显示红点，打开即清除；弹层监听 `visualViewport`，输入时整体上移到软键盘上沿，保证边输入边看消息
- **联机成员列表**（`OnlineMembersCard`）：昵称 / 执子颜色 / 在线状态；宽屏时与聊天同列放在棋盘左侧，小屏仍在右侧栏，组件复用同一份实现
- **联机等待阶段**：访客显示「准备」、房主显示「开始棋局」（访客已准备才可用）；`auto_start` 房间准备后自动开局
- **联机终局面板**：显示胜负文案，支持**双方**发起「再来一局」或「再来一局（黑白互换）」；被邀请方看到的文案带换边标注，显示「同意/拒绝」，拒绝后可再次发起
- **解散弹窗**：收到 `room_closed` 后提示「房间已解散」，点击确定返回大厅
- **URL 刷新恢复**：对局页 URL 为 `/game?room=<id>`，刷新后按房间状态恢复；房间不存在/已终局则提示并回大厅
- **联机模式限制**：`GameControls` / `MobileControlsSheet` 通过 `online` prop 隐藏「新局」「开启模拟」

### 4.6 持久化层

#### 4.6.1 本地持久化（packages/storage）

**GameStorage** 单例（LocalForage）：

```
store name: GoGameDB / savedGames
索引: id (UUID v4)
CRUD: saveGame / getGameById / getAllSavedGames / deleteGame / deleteGames / clearAllGames
分页: getSavedGames(page, pageSize, keyword?) — 内存排序 + 分页
查询: searchGames(keyword) — 全表扫描 name 模糊匹配
```

**SavedGame 结构**：

```typescript
interface SavedGame {
  id: string; // crypto.randomUUID()
  name: string; // 棋局名称
  note: string; // 备注
  boardSize: BoardSize; // 9/13/19
  gameData: string; // GoGame.serialize() JSON 字符串
  totalMoves: number; // moveHistory 长度
  createdAt: string; // ISO 8601
  updatedAt: string; // ISO 8601
}
```

#### 4.6.2 云端持久化（Supabase，通过 BFF 访问）

**Supabase** 提供 PostgreSQL 关系型数据库与内置 Auth（邮箱验证码/密码登录）。前端不直接调用 Supabase SDK，而是通过 BFF API 代理；联机实时通道由 **BFF WebSocket** 承载（Supabase Realtime 已不再使用）。

**数据库表结构**：

| 序号 | 表名          | 说明             | 关键字段                                                                                                                                                                   |
| ---- | ------------- | ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1    | `profiles`    | 用户扩展信息     | `id → auth.users`, `username`, `avatar_url`, `rating(1200)`                                                                                                                |
| 2    | `rooms`       | 对局房间         | `host_id`, `guest_id`, `board_size(9/13/19)`, `status(room_status)`, `host_color(black/white)`, `auto_start`, `guest_ready`, `rematch_requested_by`, `rematch_swap_colors` |
| 3    | `moves`       | 落子记录         | `id(bigint)`, `room_id`, `player_id`, `color(stone_color)`, `x/y`（停手为 null）, `step`, `is_pass`；唯一索引 `(room_id, step)`                                            |
| 4    | `games`       | 已结束联机对局   | `room_id`, `black_id`, `white_id`, `winner_id`, `board_size`, `result(game_result)`, `komi(6.5)`, `sgf_data`, `game_data(jsonb)`, `move_count`, `started_at`, `ended_at`   |
| 5    | `saved_games` | 本地/AI 棋局快照 | `user_id`, `type(local/ai)`, `name`, `note`, `board_size`, `game_data`, `total_moves`, `difficulty`, `user_color`, `deleted_at`                                            |

> 注：原 `ai_games` 表已并入 `saved_games`（以 `type = 'ai'` 区分），不再单独建表。

**RLS 策略规则**：

| 表            | SELECT                      | INSERT           | UPDATE     | DELETE  |
| ------------- | --------------------------- | ---------------- | ---------- | ------- |
| `profiles`    | 所有人                      | —                | 仅自己     | —       |
| `rooms`       | waiting 公开 / 参与者可见   | 登录用户         | host/guest | 仅 host |
| `moves`       | 对局参与者                  | 参与者（落子人） | 禁止       | 禁止    |
| `games`       | 黑/白方                     | 参与者           | 禁止       | 禁止    |
| `saved_games` | 仅自己（`uid() = user_id`） | 仅自己           | 仅自己     | 仅自己  |

**额外配置**：

- **自动触发器**：新用户注册 → 自动创建 `profiles` 记录；`updated_at` 自动维护
- **实时通道**：联机实时通道为 **BFF WebSocket**（`/api/rooms/:id/ws`），落子写库后由进程内 `room-pool` 直接向房间连接广播；**Supabase Realtime 已不再使用**，`moves` 表曾加入 `supabase_realtime` publication 的配置不再需要（可保留不删）
- **房间状态机**：`rooms.status` 为枚举 `room_status`，取值 `waiting → playing → finished | aborted`，由 BFF 层管控
- **开局准备**：`auto_start` 语义为「访客准备后自动开局」；`guest_ready` 记录访客是否已准备；`rematch_requested_by` 记录当前再来一局邀请的发起者；`rematch_swap_colors` 记录该邀请是否要求黑白互换（同意即生效并复位）
- **房间去重**：同一房主最多一个 `waiting` 房间（部分唯一索引 + 创建接口幂等复用）
- **断线宽限（两段式）**：WS 断开后先等 **5 秒**广播 `player_left`（对端成员卡片变「未连接」，房间阶段不变），再等 **15 秒**（共 20 秒）仍无连接才判定踢出：`waiting` 释放访客座位、`playing` 置 `aborted` 并广播 `game_end`（**不判负**，与主动退出区分）。期间重连会取消后续定时器，按 `lastStep` 续传并广播 `player_joined{reconnect:true}` 把在线标记刷回
- **主动退出**：对局中调用 `POST /leave` 视为认输，归档 `games`（`result=resign`）并结束对局
- **工具函数**：`is_room_participant(room_id, user_id)` — 供 BFF 服务端判断房间归属
- **软删除墓碑**：`saved_games` 删除仅标记 `deleted_at`，不物理删除，避免多端同步时已删数据被云端"复活"
- **快照格式约定**：云端权威格式为 `game_data(jsonb)`（`GoGame.serialize()` 的 JSON 快照），`sgf_data` 仅作导出/分享，避免格式漂移
- **终局归档**：`games.result` 为枚举 `game_result`（`black_win / white_win / draw / timeout / resign`），联机实际产生前四种；`room_id`、`black_id`、`white_id`、`board_size`、`move_count`、`started_at` 为必填
- **约束检查**：棋盘大小限制 9/13/19，host ≠ guest，落子坐标 0-18

## 5. 组件通信模式

```
GameView.vue
 ├── <GoBoard> ──(emit: place-stone)──→ useGame.handlePlaceStone() ──→ gameStore.placeStone()
 ├── <GoBoard> ←──(props: boardState/currentPlayer/simMoves/deadStones)── gameStore.gameState
 ├── <GameInfo> ←──(props: territory/currentPlayer/stepCount/isGameOver/winnner)── gameStore
 ├── <GameControls> ──(emit: save/undo/pass/...)──→ useGame.handlers ──→ gameStore
 ├── <BoardSizeSelector> ──(emit: change)──→ useGame.handleBoardSizeChange() ──→ uiStore
 ├── <SaveGameModal> ──(emit: save)──→ useStorage.saveCurrentGame() ──→ GameStorage
 ├── <LoadGameModal> ←──(props: storage)──→ useStorage.loadFromJSON / importFromSGF
 ├── <GameOverModal> ──(emit: new-game/replay)──→ handleNewGameAfterOver / handleReplayAfterOver
 ├── <NewGameConfirm> ──(emit: confirm/cancel)──→ useGame.confirmNewGame / cancelNewGame
 ├── <ExitConfirmModal> ──(emit: confirm)──→ gameStore.reset() + router.push('/')
 └── <SavedGamesModal> ←──(props: storage)──→ useStorage.loadGame / deleteGame / download*

[联机相关（已实现）]
 Vue ↔ BFF: fetch('/api/rooms/...')（REST 创建/加入/准备/开始/落子/再来一局/离开）+ WebSocket('/api/rooms/:id/ws')（实时事件）
 BFF ↔ Supabase: createClient(c).from('rooms/moves/games').insert/select + GoGame 重放裁决
 BFF ↔ 房间连接: room-pool 进程内连接池 → broadcast（snapshot / move_client / player_joined / player_left /
              game_started / game_end / room_closed / rematch / player_ready / rematch_invited / rematch_declined）
 全局浮框 ↔ onlineRoomStore ↔ RoomsView/GameView（等待房间轮询、进入对局、结束清理）
```

## 6. 数据流

### 6.1 本地对局

```
用户交互 → UI 组件 emit → composable 处理 → Pinia store 操作 → GoGame 引擎计算 → computed 响应 → UI 更新
```

### 6.2 联机对局（REST 动作 + BFF WebSocket 推送）

```
[创建/加入]  POST /api/rooms → POST /api/rooms/:id/join（写 guest_id，广播 player_joined）
    ↓
[准备/开局]  访客 POST /:id/ready（广播 player_ready；auto_start 房间直接 playing + game_started）
             房主 POST /:id/start（校验已准备 + 访客在线 → playing + game_started）
    ↓
[落子]       用户交互（落子/停手/认输）→ POST /api/rooms/:id/moves → BFF 用 GoGame 重放棋谱裁决
             → 写 moves → room-pool.broadcast(move_client)
    ↓        对手 WS 收到 move_client → 棋盘更新（applyExternalMove）
[聊天]       任一方 POST /api/rooms/:id/chat（长度 1–200 + 300ms 节流 + 参与者校验）
             → room-pool.broadcast(chat) → 双方聊天面板追加（无本地回显，终局后仍可聊）
[终局]       双停手/认输/主动退出 → 归档 games（result 枚举）→ rooms.status=finished → 广播 game_end
    ↓
[再来一局]   POST /:id/rematch/request { swapColors } → 对方在线：写 rematch_requested_by + rematch_swap_colors，
             广播 rematch_invited（含 swapColors），等待 accept/decline
             对方同意：删除 moves、置 playing；swapColors=true 时翻转 host_color，
             广播 rematch（含 hostColor）+ game_started
             对手离线：房主侧清空座位并回到 waiting（rematch.reopened，不换边）；访客侧 409「房主已离开」
    ↓
[解散/清理]  房主解散等待房间：先删除房间（失败见下方外键兜底）→ 广播 room_closed → closeRoom 关闭连接
             外键兜底：房间已被 games.room_id 引用时（对局结束后「再来一局」重新开放的房间），
             不物理删除，改为置 status=finished 并清空座位/邀请字段，房间随即从大厅消失；
             断线：5s 后标未连接、20s 后踢出（超时置 aborted，不判负）；定时任务清理超 30 分钟的 waiting/finished/aborted 房间
```

- **单向数据流**：State → View → Action → State
- **引擎与 UI 分离**：GoGame（纯逻辑） → gameStore（Pinia 桥接） → Vue 组件（响应式渲染）
- **本地持久化**：gameStore.serialize() ↔ GameStorage（IndexedDB）
- **云端持久化**：fetch BFF API → createClient(c) → Supabase（PostgreSQL）
- **实时通道**：BFF WebSocket（`/api/rooms/:id/ws`），由 BFF 自产自播（snapshot / move_client / player_joined / player_left / game_started / game_end / room_closed / rematch / player_ready / rematch_invited / rematch_declined / chat），前端经 `@go-game/network` 消费

## 7. GoBoard Canvas 渲染架构

**GoBoard** 是核心渲染组件，使用 Canvas 2D API 绘制棋盘：

- **尺寸计算**：根据容器宽度动态计算 `cellSize = (containerWidth - 2 * PADDING) / (boardSize - 1)`
- **DPR 适配**：`canvas.width = boardPixelSize * dpr`，通过 `ctx.setTransform(dpr, 0, 0, dpr, 0, 0)` 统一缩放（避免手动除以 dpr）
- **性能优化**：仅在 `boardPixelSize` 或 `devicePixelRatio` 变化时更新 Canvas 尺寸属性，避免模拟模式频繁重设导致页面高度抖动
- **坐标转换**：`worldToBoard(clientX, clientY)` — 物理屏幕坐标 → Canvas CSS 坐标 → 棋盘逻辑坐标
- **绘制层次**（从底到顶）：
  1. 背景（burlywood #DEB887 填充）
  2. 网格线（#333 细线 + 边框加粗）
  3. 星位点（小黑圆点）
  4. 棋子（径向渐变 `#555→#000` / `#fff→#ccc` + 描边 `#333` / `#bbb`）
  5. 最后落子标记（小实心方块）
  6. 死棋标记（红色虚线框 + ✕）
  7. 模拟步数标签（紫色数字圆点）
  8. 悬停预览（同上径向渐变 + 0.4 透明度，颜色由 `currentPlayer` prop 控制）
- **响应式**：`ResizeObserver` 监听容器宽度变化自动重绘

## 8. 包间依赖关系

```
@go-game/web (Vue 前端, Vite :3000)
  ├── @go-game/core       (workspace:*)     — 游戏引擎类型 + GoGame 运行时
  ├── @go-game/ui         (workspace:*)     — UI 组件
  ├── @go-game/storage    (workspace:*)     — IndexedDB 持久化
  ├── pinia               ^2.3             — 状态管理
  ├── vue                 ^3.5             — 框架
  └── vue-router           ^4.5             — 路由

@go-game/server (Hono BFF, :3001)
  ├── @go-game/core       (workspace:*)     — 共享围棋类型
  ├── hono                 ^4.13            — BFF 框架（路由 + 中间件）
  ├── @hono/node-server    ^2.1             — Node.js 运行时适配
  ├── dotenv               ^17.4            — 加载 .env.local
  ├── @supabase/ssr        ^0.5             — SSR 客户端（cookie）
  ├── @supabase/supabase-js ^2.49           — JS 客户端
  └── @infisical/sdk       ^2.0             — 密钥管理

@go-game/ui
  └── @go-game/core       (workspace:*)     — 类型引用（import type）

@go-game/storage
  ├── localforage         ^1.10            — IndexedDB 抽象
  └── @go-game/core       (workspace:*)     — SavedGame 类型

@go-game/ai
  └── (独立预留包，TypeScript 空壳，无实现)

@go-game/network
  └── @go-game/core       (workspace:*)     — BFF WebSocket 客户端（INetworkService / WebSocketNetworkService）
```

Vite 通过 `resolve.alias` 直接引用各包源码目录，开发时无需预构建。

## 9. 游戏对局完整生命周期

### 9.1 单机对局

```
[HomeView] 选择棋盘大小 → 点击"开始对局"
    ↓
[GameView] gameStore.reset(boardSize) → 新建 GoGame 实例
    ↓
[对局中] 黑/白交替落子 → placeStone() → ko/capture 检测 → moveHistory.push()
    ↓
[结束方式]
  ├─ 认输 → resign() → winner = 对手 → GameOverModal
  ├─ 双停手 → consecutivePasses >= 2 → 死棋标记 → confirmDeadStones → GameOverModal
  └─ 强制结束（标记死棋完成） → GameOverModal

[模拟/复盘]
  ├─ startSimulation() → 分支探索落子 → simulationMoves[]
  ├─ applySimulation() → 合并到 moveHistory
  └─ endSimulation() → 丢弃

[保存] serialize() → IndexedDB（本地）/ fetch BFF API → Supabase（云端）
[导入] deserialize() ← IndexedDB / JSON 文件 / SGF 文件
[导出] downloadJSON() / downloadSGF() → 浏览器下载
```

### 9.2 联机对局

```
[创建]     房主在 /rooms 创建房间 → waiting（同一房主最多一个 waiting，重复创建幂等复用）
    ↓
[加入]     访客加入 → 写入 guest_id、guest_ready=false，广播 player_joined
    ↓
[准备]     访客点击「准备」→ guest_ready=true，广播 player_ready
           （auto_start 房间准备成功即置 playing 并广播 game_started）
    ↓
[开始]     房主点击「开始棋局」→ 校验「已准备 + 访客在连接池中」→ playing，广播 game_started
    ↓
[落子]     POST /moves（action=move/pass/resign）→ GoGame 重放裁决 → 写 moves → 广播 move_client
    ↓
[终局]
  ├─ 双停手 → 数子裁决（black_win / white_win / draw）→ 归档 games → 广播 game_end
  ├─ 认输 → result=resign → 归档 games → 广播 game_end
  └─ 对局中主动退出 → 退出方判负（result=resign），对手收到「对手退出了战斗，你获胜」
    ↓
[再来一局]
  ├─ 房主或访客 POST /rematch/request → 对方在线则广播 rematch_invited；对方同意 → 清空 moves 并直接开新局
  ├─ 对方拒绝 → 广播 rematch_declined，可再次发起
  └─ 对手离线：房主「再来一局」退化为清空座位并重开房间（waiting）；访客侧 409「房主已离开」
    ↓
[解散/断线/清理]
  ├─ 房主解散等待房间 → 删除房间（被 games 引用时改为置 finished）→ 广播 room_closed → closeRoom 关闭连接
  ├─ 断线两段式：5s 广播 player_left（标未连接，阶段不变）；20s 踢出（waiting 释放座位 / playing 置 aborted，不判负）
  └─ 宽限内重连：取消定时器 + 广播 player_joined{reconnect:true}，对端在线标记自愈
  └─ 定时清理：每 60s 删除创建超过 30 分钟的 waiting/finished/aborted 房间（不碰 playing）
```

## 10. 端口配置

| 服务              | 端口 | 说明                       |
| ----------------- | ---- | -------------------------- |
| Vue 3 前端 (Vite) | 3000 | 开发服务器，HMR 热更新     |
| Hono BFF          | 3001 | API 路由，可由 `PORT` 覆盖 |

> **说明**：前端 Vite 已配置 `/api` 代理到 `http://localhost:3001`，因此浏览器侧调用相对路径 `/api/...` 即可，无需感知 BFF 端口；同时 BFF 的 Hono `cors` 中间件允许来源 `WEB_ORIGIN`（默认 `http://localhost:3000`）。两个服务使用不同端口，不存在端口冲突。
