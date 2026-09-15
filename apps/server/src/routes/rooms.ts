/**
 * 房间（联机对战）路由占位（挂载于 /api/rooms）。
 *
 * 迁移说明：由 Next.js 的 5 个 route.ts 合并为单个 Hono 子应用，路径与语义保持不变。
 * 联机对战能力尚未实现，所有端点统一返回 501 Not Implemented，前端据此识别未上线能力。
 */
import { Hono } from 'hono';
import type { Context } from 'hono';

const rooms = new Hono();

/** 统一占位响应：联机对战能力尚未实现 */
const notImplemented = (c: Context) => c.json({ message: 'Not implemented yet' }, 501);

rooms.get('/', notImplemented); // 房间列表
rooms.post('/', notImplemented); // 创建房间
rooms.get('/:id', notImplemented); // 房间详情
rooms.post('/:id/join', notImplemented); // 加入房间
rooms.post('/:id/leave', notImplemented); // 离开房间
rooms.post('/:id/moves', notImplemented); // 落子

export default rooms;
