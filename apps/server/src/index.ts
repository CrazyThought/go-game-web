/**
 * BFF 进程入口（Hono + @hono/node-server + WebSocket）。
 *
 * 职责：
 * 1. 先加载 apps/server/.env.local（Infisical 连接信息），替代原 Next.js 内置的环境变量加载；
 * 2. 再动态导入 Hono 应用实例并启动 HTTP 服务（默认 3001，可由 PORT 覆盖）；
 * 3. 同时注入 WebSocket 服务（房间实时通道，对应 routes/rooms.ts 的 /:id/ws 端点），
 *    并启动进程级心跳（见 lib/room-pool.ts）。
 *
 * 为什么用动态 import：ESM 的静态 import 会被提升到文件顶部执行，
 * 若静态导入 ./app.js，app.ts 模块初始化期读取的 WEB_ORIGIN 会早于 dotenv 加载，导致配置失效。
 */
import { config } from 'dotenv';
import { serve } from '@hono/node-server';
import { WebSocketServer } from 'ws';
import { startHeartbeat } from './lib/room-pool.js';
import { startWaitingRoomCleanup } from './lib/room-cleanup.js';

config({ path: '.env.local' });

const { app } = await import('./app.js');

// WebSocket 服务：noServer=true，升级握手交给 @hono/node-server 的路由（upgradeWebSocket）接管，
// 从而在升级前完成鉴权（401/403 拒绝升级）
const wss = new WebSocketServer({ noServer: true });

// 进程级心跳：应用层 ping/pong 检测不活跃连接（选型理由见 room-pool.ts 的 startHeartbeat 注释）
startHeartbeat();

// 进程级清理：定期删除超时未推进的等待房间（阈值与假设见 room-cleanup.ts 头注释）
startWaitingRoomCleanup();

const port = Number(process.env.PORT ?? 3001);

serve({ fetch: app.fetch, websocket: { server: wss }, port }, (info) => {
  console.log(`[BFF] Hono server listening on http://localhost:${info.port}`);
});
