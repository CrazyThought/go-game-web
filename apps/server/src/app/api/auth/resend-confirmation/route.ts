import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';

/**
 * 重新发送注册确认邮件（Sign up）。
 * 场景：用户使用「已注册但邮箱尚未验证」的账号再次注册时，Supabase 的 signUp 不会重发邮件，
 * 前端提供「重新发送验证邮件」入口，通过本接口调用 supabase.auth.resend 补发确认邮件。
 */
export async function POST(request: NextRequest) {
  const { email, redirectBase } = await request.json();
  const supabase = await createClient();

  // redirectBase 为前端基址，用于构造与 register 一致的 emailRedirectTo，保证验证后跳回前端
  const frontBase = (redirectBase as string | undefined) || new URL(request.url).origin;
  const emailRedirectTo = `${frontBase}/api/auth/callback?next=${encodeURIComponent(frontBase)}`;

  const { error } = await supabase.auth.resend({
    type: 'signup',
    email,
    options: emailRedirectTo ? { emailRedirectTo } : undefined,
  });

  if (error) {
    // 常见失败：邮箱已验证 / 用户不存在 / 触发频率限制，错误信息原样返回供前端引导
    return NextResponse.json({ error: error.message }, { status: 400 });
  }
  return NextResponse.json({ success: true });
}
