/**
 * 认证相关路由（挂载于 /api/auth）。
 *
 * 由 Next.js App Router 的 6 个 route.ts 迁移而来，接口路径与请求体保持不变；
 * 成功响应契约不变，错误响应统一为 { error, code } 结构，并按上游错误语义映射
 * 状态码（如限流 429、邮箱已注册 409、上游异常 502）：
 * - POST /register              注册（构造邮箱验证回调地址、已注册邮箱 409 判别）
 * - POST /login                 登录
 * - POST /logout                登出
 * - GET  /me                    获取当前用户
 * - GET  /callback              邮箱验证 PKCE 回调（换取会话后 302 回前端）
 * - POST /resend-confirmation   重发注册确认邮件
 */
import { Hono } from 'hono';
import type { Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { isAuthRetryableFetchError } from '@supabase/supabase-js';
import { createClient } from '../lib/supabase/server.js';
import { logAuthError, mapAuthError } from '../lib/supabase/auth-error.js';
import type { AuthErrorLike } from '../lib/supabase/auth-error.js';

const auth = new Hono();

/**
 * 认证错误的统一出口：先落结构化日志，再按映射结果返回响应。
 *
 * 之所以统一封装：各接口若各自拼状态码与文案，容易出现「所有错误都 400」
 * 且不记录详情的问题；集中处理可保证错误码契约一致，并让上游错误在日志中可见。
 *
 * @param c Hono 请求上下文
 * @param scope 出错环节（用于日志定位）
 * @param error 原始错误，可能是 auth-js 错误或任意未知值
 * @param fallbackStatus 无法识别错误时的兜底状态码
 */
function respondAuthError(
  c: Context,
  scope: string,
  error: unknown,
  fallbackStatus: ContentfulStatusCode,
): Response {
  logAuthError(scope, error);
  const mapped = mapAuthError(error as AuthErrorLike, fallbackStatus);
  return c.json({ error: mapped.message, code: mapped.code }, mapped.status);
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
    // 注册失败原因多样（邮箱已存在、限流、上游 500 邮件发送失败等），统一映射后再返回
    return respondAuthError(c, 'register', error, 400);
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
    return respondAuthError(c, 'login', error, 401);
  }
  return c.json({ user: data.user });
});

/** 登出：清除服务端会话，过期 cookie 由 setAll 写回响应 */
auth.post('/logout', async (c) => {
  const supabase = await createClient(c);
  const { error } = await supabase.auth.signOut();

  if (error) {
    return respondAuthError(c, 'logout', error, 500);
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

  // 上游不可达与「未登录」语义不同：前者并非会话失效，不应让前端误判为登出。
  // 仅对可重试的网络错误走统一映射（结果为 502），其余错误仍按未登录处理
  if (error && isAuthRetryableFetchError(error)) {
    return respondAuthError(c, 'me', error, 401);
  }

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
      // 回调只能以 302 返回，无法用状态码区分，故把映射后的提示与业务码写入 param，
      // 以便前端区分「链接过期」「服务不可用」「限流」等不同原因
      logAuthError('callback', error);
      const mapped = mapAuthError(error as AuthErrorLike, 400);
      target.searchParams.set('auth_error', mapped.message);
      target.searchParams.set('auth_error_code', mapped.code);
    }
  } else if (authError) {
    // 原始英文原因只写日志，避免透传前端直接 toast；query 不带 Supabase 错误对象，
    // 用 { message } 包装以复用结构化日志
    logAuthError('callback-query', { message: authError });
    target.searchParams.set('auth_error', '验证链接无效或已过期，请重新登录或重试');
    target.searchParams.set('auth_error_code', 'EMAIL_VERIFICATION_FAILED');
  } else {
    target.searchParams.set('auth_error', '验证链接缺少必要参数，请重新登录或重试');
    target.searchParams.set('auth_error_code', 'EMAIL_VERIFICATION_FAILED');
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
    // 常见失败：邮箱已验证 / 用户不存在 / 触发频率限制，统一映射为可读提示
    return respondAuthError(c, 'resend-confirmation', error, 400);
  }
  return c.json({ success: true });
});

export default auth;
