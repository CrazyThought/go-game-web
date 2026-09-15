/**
 * Supabase 服务端客户端（基于请求 Cookie 的会话读写）。
 *
 * 迁移说明：原实现依赖 Next.js 的 cookies() / NextResponse，迁移到 Hono 后改为
 * 从 Hono Context 读取与写回 Cookie：
 * - 读取：用 @supabase/ssr 的 parseCookieHeader 解析请求的 Cookie 头；
 * - 写入：用 serializeCookieHeader 生成 Set-Cookie，并以 append 方式写入响应头，
 *   避免 Supabase 会话 cookie 被分片（.0 / .1）时相互覆盖导致会话损坏。
 */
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
