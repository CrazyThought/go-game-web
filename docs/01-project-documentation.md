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
| Supabase              | —     | 后端即服务（PostgreSQL + Auth + Realtime）                             |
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
│   │   │   │   └── uiStore.ts        # UI 状态（弹窗、通知、棋盘大小选择）
│   │   │   ├── views/                # 页面级组件
│   │   │   │   ├── HomeView.vue      # 初始页面
│   │   │   │   └── GameView.vue      # 游戏主页面
│   │   │   ├── components/auth/      # 认证组件
│   │   │   │   └── AuthModal.vue     # 登录/注册弹窗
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
│   │   │   │   └── useReplay.ts      # 复盘自动播放控制（1 秒前进 1 手）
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
│       │   │   ├── rooms.ts          # 房间接口（REST 6 端点 + WS 实时通道，已实现）
│       │   │   └── ai.ts             # AI 接口（501 占位，待实现）
│       │   └── lib/
│       │       ├── infisical/index.ts  # Infisical SDK 封装（60s 缓存 secrets）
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
5. **WebSocket 广播**：联机实时通道由 BFF 承载（`/api/rooms/[id]/ws`），落子写库后由 BFF 进程内连接池直接向房间广播，不依赖 Supabase Realtime

**Cookie 会话适配**（迁移要点）：迁移到 Hono 后不再有 `cookies()` / `NextResponse`。[lib/supabase/server.ts](../apps/server/src/lib/supabase/server.ts) 暴露 `createClient(c: Context)`：

- 读取：用 `@supabase/ssr` 的 `parseCookieHeader(c.req.header('Cookie'))` 解析请求 Cookie
- 写入：用 `serializeCookieHeader(...)` 生成 `Set-Cookie`，并以 `append: true` 追加写入响应头，避免 Supabase 会话 cookie 被分片（`.0` / `.1`）时相互覆盖
- 路由调用方写法为 `const supabase = await createClient(c)`

**Supabase 客户端两种模式**：

| 客户端                         | 路径                                                                | 用途                               | 密钥来源                                               |
| ------------------------------ | ------------------------------------------------------------------- | ---------------------------------- | ------------------------------------------------------ |
| `server.ts→createClient(c)`    | [lib/supabase/server.ts](../apps/server/src/lib/supabase/server.ts) | 路由中服务端操作（含 cookie 读写） | Infisical `SUPABASE_URL` + `SUPABASE_PUBLISHABLE_KEY`  |
| `admin.ts→createAdminClient()` | [lib/supabase/admin.ts](../apps/server/src/lib/supabase/admin.ts)   | 绕过 RLS 的特权操作                | Infisical `SUPABASE_URL` + `SUPABASE_SERVICE_ROLE_KEY` |

> 说明：原浏览器端客户端 `lib/supabase/client.ts` 已随迁移删除——BFF 不再产出浏览器 bundle，前端也不直接持有 Supabase 密钥。联机实时通道由 BFF WebSocket（`/api/rooms/[id]/ws`）承载，前端仅通过同域 WebSocket 客户端（`@go-game/network`）连接，无需直连 Supabase Realtime、也不持有 Supabase 密钥。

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

| 方法 | 路径                            | 说明                       | 状态      |
| ---- | ------------------------------- | -------------------------- | --------- |
| POST | `/api/auth/register`            | 用户注册（含邮箱验证回调） | ✅ 已实现 |
| POST | `/api/auth/login`               | 用户登录                   | ✅ 已实现 |
| POST | `/api/auth/logout`              | 用户登出                   | ✅ 已实现 |
| GET  | `/api/auth/me`                  | 获取当前用户               | ✅ 已实现 |
| GET  | `/api/auth/callback`            | 邮箱验证 PKCE 回调         | ✅ 已实现 |
| POST | `/api/auth/resend-confirmation` | 重发注册确认邮件           | ✅ 已实现 |
| GET  | `/api/rooms`                    | 房间列表                   | ✅ 已实现 |
| POST | `/api/rooms`                    | 创建房间                   | ✅ 已实现 |
| GET  | `/api/rooms/[id]`               | 房间详情                   | ✅ 已实现 |
| POST | `/api/rooms/[id]/join`          | 加入房间                   | ✅ 已实现 |
| POST | `/api/rooms/[id]/leave`         | 离开房间                   | ✅ 已实现 |
| POST | `/api/rooms/[id]/moves`         | 落子（服务端裁决）         | ✅ 已实现 |
| GET  | `/api/rooms/[id]/ws`            | 房间 WebSocket 实时通道    | ✅ 已实现 |
| POST | `/api/ai/move`                  | AI 落子                    | 🚧 501    |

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

**联机对战数据流（通过 BFF，实时走 BFF WebSocket）**：

```
[Vue 前端]  fetch('/api/auth/login', { email, password })
    ↓
[Hono BFF]  createClient(c) → supabase.auth.signInWithPassword()
    ↓ (set auth cookie)
[Vue 前端]  fetch('/api/rooms', { method: 'POST', body: { board_size } })
    ↓
[Hono BFF]  createClient(c) → supabase.from('rooms').insert() → 返回房间信息
    ↓
[Vue 前端]  new WebSocket(`/api/rooms/${roomId}/ws?lastStep=0`)
    ↓
[Hono BFF]  upgradeWebSocket：鉴权(401/403) → 建连 → 下发 snapshot（房间 + 已落子 + 我的颜色）
    ↓
[Vue 前端]  fetch(`/api/rooms/${roomId}/moves`, { method: 'POST', body: { x, y } })
    ↓
[Hono BFF]  用 GoGame 重放棋谱裁决 → supabase.from('moves').insert()
    ↓ (BFF 进程内连接池 broadcast)
[对手]  WS 收到 move_client 事件 → 棋盘更新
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

### 4.5 视图层

**路由**（[router/index.ts](../apps/web/src/router/index.ts)）：
| 路径 | 组件 | 说明 |
|------|------|------|
| `/` | [HomeView](../apps/web/src/views/HomeView.vue) | 初始页面 |
| `/game` | [GameView](../apps/web/src/views/GameView.vue) | 游戏主页面 |

**HomeView**（初始页面）：

- 围棋主题视觉（渐变背景 + 棋盘图案）
- **棋盘大小选择器**（BoardSizeSelector）：设置在 `uiStore.selectedBoardSize`
- 三个入口按钮：
  - **开始对局** → `gameStore.reset(uiStore.selectedBoardSize)` → 导航 `/game`
  - **导入棋局** → 打开 LoadGameModal（JSON Tab / SGF Tab）
  - **查看现有棋局** → 打开 SavedGamesModal（IndexedDB 本地列表）
- LoadGameModal 成功导入后通过 `@loaded` emit 导航到 `/game`

**GameView**（游戏主页面）：

- **Top Bar**：← 返回首页 + BoardSizeSelector + 游戏状态标签（进行中/模拟中/复盘中/已结束）
- **GoBoard**：Canvas 2D 棋盘，支持落子、悬停预览（径向渐变 + 玩家颜色区分）、最后落子标记、模拟步数标签、死棋标记
- **GameInfo**：当前玩家、目数统计、提子数、领地、步数
- **游戏控制**（GameControls）：新局、悔棋、停一手、认输、保存棋局、导入棋局、导出（JSON/SGF）、模拟控制
- **模拟历史**：紫色悬浮按钮（📜）→ 点击展开浮层面板（z-50），列出模拟步数
- **复盘控制**（ReplayControls）：棋盘下方可拖动进度条 + 后退/播放暂停/前进图标按钮 + 步数显示 + 退出复盘，用于对已结束棋局逐手回放（播放每 1 秒前进 1 手）
- **死棋标记**：双停手后出现，用户标记死棋 → 确认 → 弹出 GameOverModal
- **Toast 通知**：右上角固定定位，success/error/warning/info 四种类型，3 秒自动消失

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

**Supabase** 提供 PostgreSQL 关系型数据库、内置 Auth（邮箱验证码/密码登录）、Realtime WebSocket 推送。前端不直接调用 Supabase SDK，而是通过 BFF API 代理。

**数据库表结构**：

| 序号 | 表名          | 说明             | 关键字段                                                                                                                        |
| ---- | ------------- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| 1    | `profiles`    | 用户扩展信息     | `id → auth.users`, `username`, `avatar_url`, `rating(1200)`                                                                     |
| 2    | `rooms`       | 对局房间         | `host_id`, `guest_id`, `board_size(9/13/19)`, `status`, `host_color(black/white)`                                               |
| 3    | `moves`       | 落子记录         | `room_id`, `player_id`, `color`, `x/y`, `step`, `is_pass`                                                                       |
| 4    | `games`       | 已结束联机对局   | `black_id`, `white_id`, `winner_id`, `result`, `sgf_data`, `game_data`, `komi`                                                  |
| 5    | `saved_games` | 本地/AI 棋局快照 | `user_id`, `type(local/ai)`, `name`, `note`, `board_size`, `game_data`, `total_moves`, `difficulty`, `user_color`, `deleted_at` |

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
- **Realtime**：联机实时通道已改用 **BFF WebSocket 广播**（落子写库后由 BFF 直接向房间内连接推送），不再依赖 Supabase Realtime；`moves` 表曾加入 `supabase_realtime` 发布的配置可保留不删，但当前不再使用
- **房间状态机**：`rooms.status` 取值为 `waiting → playing → finished | aborted`，由 BFF 层管控（数据库未加 check 约束）
- **断线宽限**：对局中 WS 连接断开后进入 30 秒宽限期，期间重连则增量续传（`lastStep` 补拉），超时置 `aborted` 并广播 `player_left` / `game_end`
- **工具函数**：`is_room_participant(room_id, user_id)` — 供 BFF 服务端判断房间归属
- **软删除墓碑**：`saved_games` 删除仅标记 `deleted_at`，不物理删除，避免多端同步时已删数据被云端"复活"
- **快照格式约定**：云端权威格式为 `game_data(jsonb)`（`GoGame.serialize()` 的 JSON 快照），`sgf_data` 仅作导出/分享，避免格式漂移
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
 Vue ↔ BFF: fetch('/api/rooms/...')（REST 建/加房/离开/落子）+ WebSocket('/api/rooms/[id]/ws')（实时事件）
 BFF ↔ Supabase: createClient(c).from('rooms/moves/games').insert/select + GoGame 重放裁决
 BFF ↔ 房间连接: room-pool 进程内连接池 → broadcast（snapshot / move_client / player_joined / player_left / game_end）
```

## 6. 数据流

### 6.1 本地对局

```
用户交互 → UI 组件 emit → composable 处理 → Pinia store 操作 → GoGame 引擎计算 → computed 响应 → UI 更新
```

### 6.2 联机对局（通过 BFF WebSocket）

```
用户交互（落子/停手/认输） → fetch POST /api/rooms/[id]/moves → BFF Hono 路由 → createClient(c)
    ↓ BFF 用 GoGame 重放棋谱裁决 → 写 moves → broadcast
对手 → WS 收到 move_client / game_end 事件 → 棋盘更新（applyExternalMove）
```

- **单向数据流**：State → View → Action → State
- **引擎与 UI 分离**：GoGame（纯逻辑） → gameStore（Pinia 桥接） → Vue 组件（响应式渲染）
- **本地持久化**：gameStore.serialize() ↔ GameStorage（IndexedDB）
- **云端持久化**：fetch BFF API → createClient(c) → Supabase（PostgreSQL）
- **实时通道**：BFF WebSocket（`/api/rooms/[id]/ws`），由 BFF 自产自播（snapshot / move_client / player_joined / player_left / game_end），前端经 `@go-game/network` 消费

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

## 10. 端口配置

| 服务              | 端口 | 说明                       |
| ----------------- | ---- | -------------------------- |
| Vue 3 前端 (Vite) | 3000 | 开发服务器，HMR 热更新     |
| Hono BFF          | 3001 | API 路由，可由 `PORT` 覆盖 |

> **说明**：前端 Vite 已配置 `/api` 代理到 `http://localhost:3001`，因此浏览器侧调用相对路径 `/api/...` 即可，无需感知 BFF 端口；同时 BFF 的 Hono `cors` 中间件允许来源 `WEB_ORIGIN`（默认 `http://localhost:3000`）。两个服务使用不同端口，不存在端口冲突。
