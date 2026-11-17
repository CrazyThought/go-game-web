# 标准操作程序 (SOP)

## 1. 环境准备

### 1.1 前置条件

- Node.js >= 20.19
- pnpm >= 9.0
- Supabase 项目已配置（`supabase_url`、`publishable_key`、`service_role_key`）
- Infisical 项目已配置（`INFISICAL_TOKEN`、`INFISICAL_PROJECT_ID`）
  - Infisical 中需存储三个密钥：`SUPABASE_URL`、`SUPABASE_PUBLISHABLE_KEY`、`SUPABASE_SERVICE_ROLE_KEY`

### 1.2 初始化

```bash
cd go-game-monorepo
pnpm install
```

### 1.3 BFF 环境变量

```env
# apps/server/.env.local（不提交到 Git，由 src/index.ts 中的 dotenv 加载）
# Infisical 连接信息
INFISICAL_TOKEN=your-infisical-service-token
INFISICAL_PROJECT_ID=your-infisical-project-id

# 可选：自托管 Infisical 时才需要
# INFISICAL_SITE_URL=https://infisical.your-domain.com

# BFF 监听端口（可选，默认 3001）
# PORT=3001

# 允许跨域的前端来源（可选，默认 http://localhost:3000）
# WEB_ORIGIN=http://localhost:3000
```

- `PORT`：BFF 监听端口，缺省为 `3001`；仅本地需要改端口时才配置。
- `WEB_ORIGIN`：Hono `cors` 中间件允许的来源，缺省为 `http://localhost:3000`（Vite 前端）；前端地址变更时同步修改。

### 1.4 前端环境变量（联机功能时，暂不使用）

```env
# apps/web/.env（不提交到 Git）
# 注意：通过 BFF 代理后，前端不再需要直接配置 Supabase 密钥
# VITE_SUPABASE_URL=https://your-project.supabase.co
# VITE_SUPABASE_PUBLISHABLE_KEY=your-publishable-key
```

## 2. 开发流程

### 2.1 同时启动前端和 BFF

BFF 固定监听 3001（可由 `PORT` 覆盖），Vite 前端固定 3000，并在 `apps/web/vite.config.ts` 中已配置 `/api` 代理到 `http://localhost:3001`，因此无需手工改端口或同步 CORS。

**方式一：同时启动前端与 BFF**

```bash
# 终端 1 — BFF（监听 3001）
pnpm --filter @go-game/server dev

# 终端 2 — 前端（使用 3000，/api 请求经 Vite 代理转发到 BFF）
pnpm dev
```

**方式二：仅开发前端（本地模式）**

```bash
pnpm dev
# → http://localhost:3000
# 支持 HMR 热更新，所有功能仅依赖 IndexedDB 本地存储
```

### 2.2 代码编写规范

#### 2.2.1 Vue 组件编写

- 所有组件必须使用 `<script setup lang="ts">` 语法
- 模板中不允许新增注释
- Props 和 Emits 使用 TypeScript 类型声明：
  ```typescript
  const props = defineProps<{
    foo: string;
    bar?: number;
  }>();
  const emit = defineEmits<{
    'event-name': [param: Type];
  }>();
  ```

#### 2.2.2 Store 使用

- 使用 Pinia `defineStore` 创建 store
- Store 内不包含 UI 渲染逻辑
- 通过 composable 桥接 store 和组件

#### 2.2.3 BFF Hono 路由开发规范

- 所有 Supabase 数据库操作必须在 BFF 中执行，前端通过 `fetch('/api/...')` 调用
- 每个模块为一个 Hono 子应用（如 `src/routes/auth.ts`），由 `app.route('/api/auth', auth)` 挂载
- 路由中通过 `createClient(c)` 获取带 cookie 认证的 Supabase 客户端（`c` 为 Hono `Context`）
- 需要绕过 RLS 的操作使用 `createAdminClient()`（service_role）
- 迁移后源码使用带 `.js` 扩展名的相对导入（如 `../lib/supabase/server.js`），不再使用 `@/` 别名
- 路由写法：

  ```typescript
  // 使用 auth cookie 的普通请求
  import { Hono } from 'hono';
  import { createClient } from '../lib/supabase/server.js';

  const auth = new Hono();

  auth.post('/login', async (c) => {
    const supabase = await createClient(c);
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return c.json({ error: 'Unauthorized' }, 401);
    // ... 业务逻辑
    return c.json({ user });
  });

  export default auth;
  ```

  ```typescript
  // 需要 service_role 的特权请求
  import { Hono } from 'hono';
  import { createAdminClient } from '../lib/supabase/admin.js';

  const adminRoute = new Hono();

  adminRoute.get('/some-admin-thing', async (c) => {
    const supabase = await createAdminClient();
    // ... 绕过 RLS 的操作
    return c.json({ ok: true });
  });

  export default adminRoute;
  ```

#### 2.2.4 Infisical 密钥使用规范

- 不要在代码中硬编码 Supabase 密钥，全部通过 `getSecret()` 从 Infisical 获取
- `getSecret()` 内置 60s TTL 缓存，避免频繁调用 Infisical API
- 生产环境 (`NODE_ENV=production`) 从 `prod` 环境获取，否则从 `dev` 环境获取
- `INFISICAL_TOKEN` 和 `INFISICAL_PROJECT_ID` 仅存在于 `.env.local` 中，不提交到 Git

#### 2.2.5 文件操作规范

- 修改前必须先 `Read` 文件查看内容
- 优先使用 `Edit` 精确修改，避免全文件重写
- 仅修改必要的代码，最小变更原则

### 2.3 修改后验证

```bash
# TypeScript 类型检查（前端）
pnpm --filter @go-game/web typecheck

# TypeScript 类型检查（BFF）
pnpm --filter @go-game/server typecheck

# 全局类型检查
pnpm typecheck

# Lint 检查
pnpm --filter @go-game/web lint
pnpm --filter @go-game/server lint

# BFF 构建检查
pnpm --filter @go-game/server build

# 代码格式化
pnpm format
```

## 3. 特性开发流程（Spec-driven）

### 3.1 分析阶段

1. 阅读相关源码，理解现有逻辑
2. 定位问题的根本原因（根因分析）
3. 确定影响范围（哪些文件需要修改，涉及前端还是 BFF）

### 3.2 规格阶段（Proposal）

1. 编写 `spec.md`：Why / What Changes / Impact / Requirements（含 Scenario）
2. 编写 `tasks.md`：有序任务列表，含子任务分解
3. 编写 `checklist.md`：可验证的检查点（每个可量化）
4. 向用户呈现规格文档，等待批准

### 3.3 实施阶段（Apply）

1. 按 tasks.md 顺序执行
2. **必须使用子 Agent 并行执行** 无依赖关系的任务
3. 每完成一个任务立即在 tasks.md 中打勾 `[x]`
4. 实施完成后运行 typecheck + lint（前端和 BFF 分别检查）

### 3.4 验证阶段（Verify）

1. 逐条对照 checklist.md 验证
2. **使用子 Agent 并行验证**
3. 通过的检查点标记为 `[x]`
4. 失败的检查点新建修复任务

## 4. Supabase 集成指南（通过 BFF）

### 4.1 架构概览

```
[Vue 前端] ←→ fetch('/api/*') + WebSocket('/api/rooms/[id]/ws') ←→ [Hono BFF] ←→ Supabase
   (浏览器)          HTTP + WS                               (服务器)      PostgreSQL + Auth
                                                 cookie 传递 / Infisical 密钥
```

**核心原则**：前端不直接持有 Supabase 密钥，所有数据库操作通过 BFF API 代理。

### 4.2 BFF 中创建 Supabase 客户端

```typescript
// apps/server/src/lib/supabase/server.ts — 服务端客户端（Hono 路由使用）
import type { Context } from 'hono';
import { createServerClient, parseCookieHeader, serializeCookieHeader } from '@supabase/ssr';
import type { CookieMethodsServer } from '@supabase/ssr';
import { getSecret } from '../infisical/index.js';

let _url: string | null = null;
let _publishableKey: string | null = null;

/** 读取并缓存 Supabase 连接配置（URL + publishable key），避免每次请求都访问 Infisical */
async function getSupabaseConfig() {
  if (!_url || !_publishableKey) {
    [_url, _publishableKey] = await Promise.all([
      getSecret('SUPABASE_URL'),
      getSecret('SUPABASE_PUBLISHABLE_KEY'),
    ]);
  }
  return { url: _url, publishableKey: _publishableKey };
}

/**
 * 创建绑定当前请求的 Supabase 服务端客户端。
 * @param c Hono 请求上下文，用于读取请求 Cookie 与写回 Set-Cookie
 */
export async function createClient(c: Context) {
  const { url, publishableKey } = await getSupabaseConfig();

  // 显式标注为 CookieMethodsServer：createServerClient 存在 deprecated 重载，
  // 不标注会导致 setAll 参数被推断为 any（TS7006）
  const cookies: CookieMethodsServer = {
    getAll() {
      return parseCookieHeader(c.req.header('Cookie') ?? '');
    },
    setAll(cookiesToSet) {
      for (const { name, value, options } of cookiesToSet) {
        // append: true 保证多条 Set-Cookie 同时存在（主会话 cookie 与分片 cookie 并存）
        c.header('Set-Cookie', serializeCookieHeader(name, value, options), {
          append: true,
        });
      }
    },
  };

  return createServerClient(url, publishableKey, { cookies });
}
```

```typescript
// apps/server/src/lib/supabase/admin.ts — Admin 客户端（绕过 RLS）
import { createClient } from '@supabase/supabase-js';
import { getSecret } from '../infisical/index.js';

let adminClient: ReturnType<typeof createClient> | null = null;

export async function createAdminClient() {
  if (adminClient) return adminClient;

  const [url, serviceRoleKey] = await Promise.all([
    getSecret('SUPABASE_URL'),
    getSecret('SUPABASE_SERVICE_ROLE_KEY'),
  ]);

  adminClient = createClient(url, serviceRoleKey, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
  });

  return adminClient;
}
```

### 4.3 认证接口示例（登录）

```typescript
// apps/server/src/routes/auth.ts
import { Hono } from 'hono';
import { createClient } from '../lib/supabase/server.js';

const auth = new Hono();

auth.post('/login', async (c) => {
  const { email, password } = await c.req.json();
  const supabase = await createClient(c);

  const { data, error } = await supabase.auth.signInWithPassword({
    email,
    password,
  });

  if (error) {
    return c.json({ error: error.message }, 401);
  }

  return c.json({ user: data.user });
});

export default auth;
```

### 4.4 联机对战数据流示例

```typescript
// 1. 前端创建 / 加入房间（REST，均需传递 auth cookie）
const res = await fetch('/api/rooms', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  credentials: 'include', // 传递 auth cookie
  body: JSON.stringify({ board_size: 19 }),
});
const { room } = await res.json();

await fetch(`/api/rooms/${room.id}/join`, {
  method: 'POST',
  credentials: 'include',
});

// 2. BFF Hono 路由创建房间（apps/server/src/routes/rooms.ts，节选）
rooms.post('/', async (c) => {
  const userId = await requireUser(c);
  if (typeof userId !== 'string') return userId;
  const { board_size } = await c.req.json();
  const supabase = await createClient(c);
  const { data, error } = await supabase
    .from('rooms')
    .insert({ host_id: userId, board_size, status: 'waiting', host_color: 'black' })
    .select()
    .single();
  if (error) return c.json({ error: error.message }, 500);
  return c.json({ room: data });
});

// 3. BFF WebSocket 端点（apps/server/src/routes/rooms.ts，节选）
// 前置中间件鉴权（401/403），upgradeWebSocket 回调内维护连接池并派发事件
rooms.get(
  '/:id/ws',
  async (c, next) => {
    const userId = await requireUser(c);
    if (typeof userId !== 'string') return userId;
    // ... 读取房间、判定执子颜色，写入 c.set('roomSession', { userId, roomId, myColor, room })
    await next();
  },
  upgradeWebSocket(async (c) => {
    const { userId, roomId, myColor, room } = c.get('roomSession');
    const lastStep = Number(c.req.query('lastStep') ?? '0') || 0;
    // ... 按 lastStep 增量读取落子（断线续传）
    return {
      onOpen(_evt, ws) {
        cancelGrace(roomId, userId);
        addConnection(roomId, {
          ws,
          userId,
          color: myColor === StoneColor.Black ? 'black' : 'white',
          lastPongAt: Date.now(),
        });
        ws.send(
          JSON.stringify({ type: 'snapshot', room, moves: newMoves, myColor, status: room.status }),
        );
      },
      onMessage(evt, ws) {
        /* 仅处理 pong 心跳；chat / clock 为预留类型 */
      },
      onClose(_evt, ws) {
        /* 注销连接，启动断线宽限（30s） */
      },
    };
  }),
);

// 4. 前端联机客户端（packages/network/src/index.ts，节选）
import { WebSocketNetworkService, NetworkEventType } from '@go-game/network';

const network = new WebSocketNetworkService();
const snapshot = await network.connect(room.id, 0); // 返回 { room, moves, myColor, status }
network.on(NetworkEventType.MoveMade, (payload) => {
  gameStore.applyExternalMove(payload.x, payload.y); // 渲染对手落子
});

// 落子上报走 REST（由 BFF 服务端裁决后写库并广播）
await fetch(`/api/rooms/${room.id}/moves`, {
  method: 'POST',
  credentials: 'include',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ action: 'move', x: 3, y: 15 }),
});
```

### 4.5 WebSocket 连接生命周期管理

```typescript
// 进入对局时建连（lastStep 用于断线续传）
const network = new WebSocketNetworkService();
const snapshot = await network.connect(roomId, gameStore.onlineLastStep);

// 组件卸载 / 退出房间时必须断开，停止自动重连（指数退避最多 5 次）
onUnmounted(() => {
  network.disconnect();
});
```

## 5. 常见问题排查

### 5.1 Canvas 坐标偏移

- **根因**：DPR 缩放未正确处理，`canvas.width = boardPixelSize * dpr`
- **修复**：使用 `ctx.setTransform(dpr, 0, 0, dpr, 0, 0)` 统一缩放坐标系

### 5.2 页面高度异常增长

- **根因**：每次 `draw()` 重新设置 canvas.width/height 引发重排
- **修复**：追踪上次尺寸（`lastCanvasSize` / `lastDpr`），仅在变化时更新

### 5.3 弹窗内子元素被裁剪

- **根因**：父容器 `overflow-y-auto` 裁剪了 `position: absolute` 子元素
- **修复**：使用 `position: fixed` + `getBoundingClientRect()` 动态坐标定位，提升 z-index 到 z-[60]

### 5.4 组件 Props 传递

- 新增 prop 时确保在组件定义、父组件传递两处同步修改
- Props 使用 kebab-case（模板）/ camelCase（TypeScript）

### 5.5 落子预览双方无颜色区分

- **根因**：`drawHoverPreview` 使用平涂 fill，白方 `#fff` 在 burlywood 背景几乎不可见
- **修复**：改用 `createRadialGradient` 径向渐变（与 `drawStones` 相同绘制方式）

### 5.6 BFF 401 未授权

- 检查是否在 `fetch()` 中设置了 `credentials: 'include'`
- 检查 BFF 的 Hono `cors` 中间件是否配置了 `credentials: true`
- 检查 `createClient(c)` 是否正确读取了 auth cookie（`parseCookieHeader` 解析请求 Cookie 头）

### 5.7 Infisical 密钥获取失败

- 确认 `INFISICAL_TOKEN` 和 `INFISICAL_PROJECT_ID` 已正确配置在 `.env.local`
- 确认 Infisical 项目中 `SUPABASE_URL` / `SUPABASE_PUBLISHABLE_KEY` / `SUPABASE_SERVICE_ROLE_KEY` 三个密钥已创建
- 确认密钥所在的 environment（dev/prod）与 `NODE_ENV` 匹配

### 5.8 Supabase RLS 拒绝问题

- 检查 `auth.uid()` 是否与 `player_id` 匹配
- 检查是否在 `is_room_participant` 返回 true 的房间中
- 检查 `board_size` 是否在允许值范围（9/13/19）
- 如需绕过 RLS，在 BFF 中使用 `createAdminClient()`

### 5.9 联机 WebSocket 排查要点

- **代理 ws 未开启**：Vite 代理 `/api` 需配置 `ws: true`（`apps/web/vite.config.ts` 已配置），否则 WS 升级请求会被回退或 404
- **cookie 鉴权 401**：WS 升级前 `requireUser` 校验登录，未登录返回 401；确认建连使用同源相对路径（`/api/rooms/:id/ws`）且带 auth cookie（`cors` 已开 `credentials: true`）
- **升级前鉴权 403**：非房间参与者连接 WS 返回 403，确认当前用户已被写入 `host_id` / `guest_id`
- **心跳 / 断线宽限**：服务端每分钟发应用层 `ping`，前端收到须回 `pong`（`@go-game/network` 已自动回）；连续 90s 未回会被关闭连接；断线后 30s 内未重连房间置 `aborted`
- **step 唯一冲突 409**：并发落子命中 `moves(room_id, step)` 唯一索引时接口返回 409「落子冲突，请重试」，前端需重试或重新拉取快照

### 5.10 端口约定与冲突排查

- 端口约定：前端 Vite 固定 3000，BFF 固定 3001（可由 `PORT` 覆盖）
- 前端已配置 `/api` 代理到 `http://localhost:3001`（见 `apps/web/vite.config.ts`），无需手工改端口
- BFF 允许来源由 `WEB_ORIGIN` 控制（默认 `http://localhost:3000`），前端地址变更时同步修改
- 两个服务端口不同，原「前端与 BFF 均为 3000 导致冲突」的问题已解决

### 5.11 API 路由报 500：Infisical SDK 原生二进制打包失败（历史问题，迁移后已消除）

- **现象（历史）**：BFF 终端报 `Module parse failed: Unexpected character`，指向 `@infisical/sdk-*/infisical.*.node`，`POST /api/auth/*` 返回 500
- **根因**：`@infisical/sdk` 是 NAPI-RS 原生绑定（Rust 编译的 `.node` 二进制），Next.js 用 webpack 编译 API route 时无法解析 `.node` 文件
- **原方案**：在 `apps/server/next.config.mjs` 中通过 webpack 配置将 `@infisical/sdk` 标记为服务端 `externals`，交给 Node 运行时原生加载
- **现状**：迁移到 Hono 后不再经过打包器（开发用 `tsx` 直接运行源码，生产用 `tsc` 只做编译、不打包），`@infisical/sdk` 的 `.node` 文件由 Node 运行时直接加载，该问题自然消失，**现无需任何 `externals` 配置**
- **注意**：该 SDK 依赖原生二进制，部署到不同平台时需确认对应平台的 optional 二进制可用；长期可考虑改用 Infisical REST API 替代原生 SDK

### 5.12 认证接口报 4xx/5xx 的排查顺序

1. **先看 BFF 终端的结构化日志** `[auth] <scope> failed: { name, status, code, message }`，确认 `status` / `code` / `message`。例如注册返回 502 且日志为 `unexpected_failure` + `Error sending confirmation email`，说明是 Supabase 确认邮件发送失败，而非请求参数错误
2. **对照错误映射表理解语义**（详见 [01-project-documentation.md](./01-project-documentation.md) 的「认证错误契约」小节）：
   - 502 + `AUTH_UPSTREAM_UNREACHABLE` / `AUTH_UPSTREAM_ERROR`：连不上 Supabase，或上游 5xx
   - 429 + `AUTH_RATE_LIMITED`：触发邮件/请求限流，需等待后重试
   - 409 + `EMAIL_ALREADY_REGISTERED`：邮箱已注册，引导直接登录
   - 401 + `INVALID_CREDENTIALS` / `EMAIL_NOT_CONFIRMED`：密码错误，或邮箱尚未验证
   - 400 / 403：邮箱格式、密码强度不合格，或注册通道关闭
   - 验证链接类错误（`pkce_code_verifier_not_found` 等）会以 302 回跳并在 `auth_error` 中带「验证链接无效或已过期」提示，需引导用户重新登录或重新发起验证
3. **邮件发送失败的处理**：到 Supabase Dashboard → Authentication → Logs 查看底层 SMTP 错误；检查是否配置自定义 SMTP、默认邮件服务配额是否超限；本地开发可临时关闭 Email Provider 的 "Confirm email"，或改用本地 Supabase（Inbucket）接收邮件
4. **前端提示**：前端不再展示英文原文，未知错误统一提示「操作失败，请稍后重试」；断网提示「网络异常，请检查网络后重试」
