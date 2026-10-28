import { defineStore } from 'pinia';
import { ref, computed } from 'vue';

// 前端使用的认证用户信息（仅取所需字段）
export interface AuthUser {
  id: string;
  email: string;
}

export const useAuthStore = defineStore('auth', () => {
  const user = ref<AuthUser | null>(null);
  const loading = ref(false);
  const isAuthenticated = computed(() => user.value !== null);

  // 统一请求封装：携带 cookie、解析 JSON、非 2xx 抛错
  async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
    const res = await fetch(path, {
      ...options,
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        ...(options.headers as Record<string, string> | undefined),
      },
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error((body as { error?: string }).error || `请求失败(${res.status})`);
    }
    return body as T;
  }

  async function fetchMe(): Promise<void> {
    try {
      const data = await request<{ user: AuthUser }>('/api/auth/me');
      user.value = data.user;
    } catch {
      // 未登录（401）与上游不可达（502）此处都按未登录处理：BFF 不可达时
      // 无法判定会话有效性，保持保守的「未登录」态，避免误显示为已登录
      user.value = null;
    }
  }

  async function login(email: string, password: string): Promise<void> {
    loading.value = true;
    try {
      const data = await request<{ user: AuthUser }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email, password }),
      });
      user.value = data.user;
    } finally {
      loading.value = false;
    }
  }

  async function register(
    email: string,
    password: string,
    redirectBase: string,
  ): Promise<{ requiresEmailConfirmation?: boolean; emailAlreadyRegistered?: boolean }> {
    loading.value = true;
    try {
      const res = await fetch('/api/auth/register', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password, redirectBase }),
      });
      const body = await res.json().catch(() => ({}));
      // 已注册邮箱：返回 409，需提示用户改用登录或重发验证邮件
      if (res.status === 409) {
        return { emailAlreadyRegistered: true };
      }
      if (!res.ok) {
        throw new Error((body as { error?: string }).error || `请求失败(${res.status})`);
      }
      const data = body as { user?: AuthUser; requiresEmailConfirmation?: boolean };
      if (data.user) user.value = data.user;
      return { requiresEmailConfirmation: data.requiresEmailConfirmation };
    } finally {
      loading.value = false;
    }
  }

  // 对未验证邮箱重新发送确认邮件
  async function resendConfirmation(email: string, redirectBase: string): Promise<void> {
    const res = await fetch('/api/auth/resend-confirmation', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, redirectBase }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error((body as { error?: string }).error || `请求失败(${res.status})`);
    }
  }

  async function logout(): Promise<void> {
    await request<{ success?: boolean }>('/api/auth/logout', { method: 'POST' });
    user.value = null;
  }

  return { user, loading, isAuthenticated, fetchMe, login, register, resendConfirmation, logout };
});
