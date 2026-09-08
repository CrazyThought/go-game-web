import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';

export async function POST(request: NextRequest) {
  const { email, password, redirectBase } = await request.json();
  const supabase = await createClient();

  // redirectBase 为前端基址（如 http://localhost:3000，需在 Supabase 回调白名单内），
  // 由前端 window.location.origin 传入。邮箱确认开启时，验证邮件点击后 Supabase 会带
  // 授权码 code 302 到 emailRedirectTo：这里指向 BFF 的 callback 端点（经前端代理可达），
  // 并携带 next 参数以便交换完成后 302 跳回前端首页。
  const frontBase = (redirectBase as string | undefined) || new URL(request.url).origin;
  const emailRedirectTo = `${frontBase}/api/auth/callback?next=${encodeURIComponent(frontBase)}`;

  const { data, error } = await supabase.auth.signUp({
    email,
    password,
    options: emailRedirectTo ? { emailRedirectTo } : undefined,
  });

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 400 });
  }

  // 已注册邮箱判别：开启邮箱确认的项目中，Supabase 对已注册邮箱不报错、不发邮件，
  // 而是返回混淆假 user（identities 为空数组、无 session）。新注册用户 identities 长度 >= 1。
  if (data.user && !data.user.identities?.length) {
    return NextResponse.json(
      { error: '该邮箱已被注册，请直接登录', code: 'EMAIL_ALREADY_REGISTERED' },
      { status: 409 },
    );
  }

  // 开启邮箱确认时不会返回 session，用户需先验证邮箱
  if (!data.session) {
    return NextResponse.json({ requiresEmailConfirmation: true });
  }
  return NextResponse.json({ user: data.user });
}
