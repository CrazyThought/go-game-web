/**
 * 认证相关路由（挂载于 /api/auth）。
 *
 * 由 Next.js App Router 的 6 个 route.ts 迁移而来，接口路径、请求体、响应体与
 * 状态码契约与迁移前完全一致：
 * - POST /register              注册（构造邮箱验证回调地址、已注册邮箱 409 判别）
 * - POST /login                 登录
 * - POST /logout                登出
 * - GET  /me                    获取当前用户
 * - GET  /callback              邮箱验证 PKCE 回调（换取会话后 302 回前端）
 * - POST /resend-confirmation   重发注册确认邮件
 */
import { Hono } from 'hono';
import type { Context } from 'hono';
import { isAuthRetryableFetchError } from '@supabase/supabase-js';
import { createClient } from '../lib/supabase/server.js';

const auth = new Hono();

/**
 * 上游不可达（BFF → Supabase 网络故障）的统一提示。
 * 与「邮箱或密码错误」等凭证类错误严格区分。
 */
const UPSTREAM_UNREACHABLE_MESSAGE = '认证服务暂时不可用，请稍后重试';

/**
 * 上游不可达响应（502 Bad Gateway）。
 *
 * 当请求未能到达 Supabase（网络中断、DNS 失败、TLS 被重置等），auth-js 会抛出
 * AuthRetryableFetchError（status 恒为 0），这与 Supabase 服务端正常返回的
 * AuthApiError（如 invalid_credentials）本质不同。若一律按凭证错误处理，
 * 网络故障会被误报成 401「密码错误」，因此这里单独映射为 502。
 */
function upstreamUnreachable(c: Context) {
  return c.json({ error: UPSTREAM_UNREACHABLE_MESSAGE, code: 'AUTH_UPSTREAM_UNREACHABLE' }, 502);
}

/**
 * 构造邮箱验证回调地址。
 * 指向 BFF 的 callback 端点（经前端代理可达），并携带 next 参数，
 * 以便 exchangeCodeForSession 完成后 302 跳回前端首页。
 */
function buildEmailRedirectTo(frontBase: string): string {
  return `${frontBase}/api/auth/callback?next=${encodeURIComponent(frontBase)}`;
}

/** 注册：创建 Supabase 用户，区分「已注册邮箱」与「需邮箱确认」两种结果 */
auth.post('/register', async (c) => {
  const { email, password, redirectBase } = await c.req.json();
  const supabase = await createClient(c);

  // redirectBase 为前端基址（如 http://localhost:3000，需在 Supabase 回调白名单内），
  // 由前端 window.location.origin 传入；缺省时回退为 BFF 自身 origin
  const frontBase = (redirectBase as string | undefined) || new URL(c.req.url).origin;
  const emailRedirectTo = buildEmailRedirectTo(frontBase);

  const { data, error } = await supabase.auth.signUp({
    email,
    password,
    options: emailRedirectTo ? { emailRedirectTo } : undefined,
  });

  if (error) {
    if (isAuthRetryableFetchError(error)) return upstreamUnreachable(c);
    return c.json({ error: error.message }, 400);
  }

  // 已注册邮箱判别：开启邮箱确认的项目中，Supabase 对已注册邮箱不报错、不发邮件，
  // 而是返回混淆假 user（identities 为空数组、无 session）。新注册用户 identities 长度 >= 1。
  if (data.user && !data.user.identities?.length) {
    return c.json({ error: '该邮箱已被注册，请直接登录', code: 'EMAIL_ALREADY_REGISTERED' }, 409);
  }

  // 开启邮箱确认时不会返回 session，用户需先验证邮箱
  if (!data.session) {
    return c.json({ requiresEmailConfirmation: true });
  }
  return c.json({ user: data.user });
});

/** 登录：邮箱密码换取会话，认证 cookie 由 createClient(c) 的 setAll 自动写回响应 */
auth.post('/login', async (c) => {
  const { email, password } = await c.req.json();
  const supabase = await createClient(c);
  const { data, error } = await supabase.auth.signInWithPassword({ email, password });

  if (error) {
    if (isAuthRetryableFetchError(error)) return upstreamUnreachable(c);
    return c.json({ error: error.message }, 401);
  }
  return c.json({ user: data.user });
});

/** 登出：清除服务端会话，过期 cookie 由 setAll 写回响应 */
auth.post('/logout', async (c) => {
  const supabase = await createClient(c);
  const { error } = await supabase.auth.signOut();

  if (error) {
    return c.json({ error: error.message }, 500);
  }
  return c.json({ success: true });
});

/** 获取当前登录用户；未登录返回 401，上游不可达返回 502 */
auth.get('/me', async (c) => {
  const supabase = await createClient(c);
  const {
    data: { user },
    error,
  } = await supabase.auth.getUser();

  // 上游不可达与「未登录」语义不同：前者并非会话失效，不应让前端误判为登出
  if (error && isAuthRetryableFetchError(error)) return upstreamUnreachable(c);

  if (!user) {
    return c.json({ error: 'Unauthorized' }, 401);
  }
  return c.json({ user });
});

/**
 * 邮箱验证回调接口（PKCE 流程）。
 * 读取 cookie 中的 PKCE code_verifier，调用 exchangeCodeForSession 换取会话，
 * 认证 cookie 通过 createClient(c) 的 setAll 写回；无论成功失败最终 302 回 next。
 */
auth.get('/callback', async (c) => {
  const url = new URL(c.req.url);
  const code = url.searchParams.get('code');
  const next = url.searchParams.get('next') || url.origin;

  // 若 Supabase 校验 token 失败，会直接带 error 参数跳回，无需再走 code 分支
  const authError = url.searchParams.get('error_description') || url.searchParams.get('error');

  const target = new URL(next);
  if (code) {
    const supabase = await createClient(c);
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    if (error) {
      // 回调只能以 302 返回，无法用状态码区分，故用 param 标识上游不可达，
      // 以便前端提示「链接过期」与「服务不可用」两种不同原因
      if (isAuthRetryableFetchError(error)) {
        target.searchParams.set('auth_error', UPSTREAM_UNREACHABLE_MESSAGE);
        target.searchParams.set('auth_error_code', 'AUTH_UPSTREAM_UNREACHABLE');
      } else {
        target.searchParams.set('auth_error', error.message);
      }
    }
  } else if (authError) {
    target.searchParams.set('auth_error', authError);
  } else {
    target.searchParams.set('auth_error', 'Missing code');
  }

  // 重定向回前端：Hono 中通过 c.header 写入的 Set-Cookie 会随 c.redirect 一并返回，
  // 因此上面 setAll 写入的会话 cookie 不会丢失；成功时无多余参数（前端 fetchMe 即登录）
  return c.redirect(target.toString(), 302);
});

/**
 * 重新发送注册确认邮件（Sign up）。
 * 场景：用户使用「已注册但邮箱尚未验证」的账号再次注册时，Supabase 的 signUp 不会重发邮件，
 * 前端提供「重新发送验证邮件」入口，通过本接口调用 supabase.auth.resend 补发确认邮件。
 */
auth.post('/resend-confirmation', async (c) => {
  const { email, redirectBase } = await c.req.json();
  const supabase = await createClient(c);

  const frontBase = (redirectBase as string | undefined) || new URL(c.req.url).origin;
  const emailRedirectTo = buildEmailRedirectTo(frontBase);

  const { error } = await supabase.auth.resend({
    type: 'signup',
    email,
    options: emailRedirectTo ? { emailRedirectTo } : undefined,
  });

  if (error) {
    // 上游不可达与「邮箱已验证 / 用户不存在 / 频率限制」等业务失败区分开
    if (isAuthRetryableFetchError(error)) return upstreamUnreachable(c);
    // 常见失败：邮箱已验证 / 用户不存在 / 触发频率限制，错误信息原样返回供前端引导
    return c.json({ error: error.message }, 400);
  }
  return c.json({ success: true });
});

export default auth;
