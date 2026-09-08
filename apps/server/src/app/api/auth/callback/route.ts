import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';

/**
 * 邮箱验证回调接口（PKCE 流程）。
 *
 * 流程说明：
 * - 注册时若开启邮箱确认，验证邮件链接的 redirect_to 指向本端点并携带 next（前端基址）。
 * - 用户在 Supabase 完成邮箱验证后，会被 302 到本端点并携带授权码 code。
 * - 本端点读取 cookie 中的 PKCE code_verifier，调用 exchangeCodeForSession 换取会话，
 *   认证 cookie 通过 createServerClient 自动写回浏览器。
 * - 无论成功失败，最终 302 重定向回前端基址（next），失败时附加 error 描述供前端提示。
 */
export async function GET(request: NextRequest) {
  const { searchParams, origin } = new URL(request.url);
  const code = searchParams.get('code');
  const next = searchParams.get('next') || origin;

  // 若 Supabase 校验 token 失败，会直接带 error 参数跳回，无需再走 code 分支
  const authError = searchParams.get('error_description') || searchParams.get('error');

  const target = new URL(next);
  if (code) {
    const supabase = await createClient();
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    if (error) {
      target.searchParams.set('auth_error', error.message);
    }
  } else if (authError) {
    target.searchParams.set('auth_error', authError);
  } else {
    target.searchParams.set('auth_error', 'Missing code');
  }

  // 重定向回前端，成功时无多余参数（已写 cookie，前端 fetchMe 即登录）
  return NextResponse.redirect(target);
}
