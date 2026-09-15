/**
 * BFF 进程入口（Hono + @hono/node-server）。
 *
 * 职责：
 * 1. 先加载 apps/server/.env.local（Infisical 连接信息），替代原 Next.js 内置的环境变量加载；
 * 2. 再动态导入 Hono 应用实例并启动 HTTP 服务（默认 3001，可由 PORT 覆盖）。
 *
 * 为什么用动态 import：ESM 的静态 import 会被提升到文件顶部执行，
 * 若静态导入 ./app.js，app.ts 模块初始化期读取的 WEB_ORIGIN 会早于 dotenv 加载，导致配置失效。
 */
import { config } from 'dotenv';
import { serve } from '@hono/node-server';

config({ path: '.env.local' });

const { app } = await import('./app.js');

const port = Number(process.env.PORT ?? 3001);

serve({ fetch: app.fetch, port }, (info) => {
  console.log(`[BFF] Hono server listening on http://localhost:${info.port}`);
});
