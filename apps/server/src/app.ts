/**
 * Hono 应用实例（BFF 网关）。
 *
 * 中间件顺序：logger（请求日志） → cors（仅作用于 /api/*） → 业务路由
 * 路由挂载：/api/auth、/api/rooms、/api/ai
 * 统一错误：onError 兜底返回 JSON 格式 { error } + 500，保持与各接口既有错误响应体一致
 */
import { Hono } from 'hono';
import { logger } from 'hono/logger';
import { cors } from 'hono/cors';
import auth from './routes/auth.js';
import rooms from './routes/rooms.js';
import ai from './routes/ai.js';

const app = new Hono();

app.use('*', logger());

// 跨域：允许前端来源（WEB_ORIGIN，默认本地 Vite 的 3000），并允许携带 Cookie 凭证
app.use(
  '/api/*',
  cors({
    origin: process.env.WEB_ORIGIN ?? 'http://localhost:3000',
    credentials: true,
    allowMethods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
    allowHeaders: ['Content-Type', 'Authorization'],
  }),
);

app.route('/api/auth', auth);
app.route('/api/rooms', rooms);
app.route('/api/ai', ai);

// 兜底错误处理：避免返回 HTML 错误页，保持 { error } 响应体契约
app.onError((err, c) => {
  console.error('[BFF] Unhandled error:', err);
  return c.json({ error: err.message || 'Internal Server Error' }, 500);
});

export { app };
