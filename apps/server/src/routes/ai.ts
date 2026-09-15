/**
 * AI 对战路由占位（挂载于 /api/ai）。
 *
 * 说明：AI 落子需要独立的推理服务（云端 agent + 围棋模型），BFF 仅作为转发层，
 * 当前尚未接入，故统一返回 501 Not Implemented。
 */
import { Hono } from 'hono';
import type { Context } from 'hono';

const ai = new Hono();

/** 统一占位响应：AI 对战能力尚未实现 */
const notImplemented = (c: Context) => c.json({ message: 'Not implemented yet' }, 501);

ai.post('/move', notImplemented); // AI 落子

export default ai;
