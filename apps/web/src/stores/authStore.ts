import { defineStore } from 'pinia';
import { ref, computed } from 'vue';

// 前端使用的认证用户信息（仅取所需字段）
export interface AuthUser {
  id: string;
  email: string;
}

/**
 * 认证请求错误。
 * 统一承载 BFF 返回的错误信息：message 为可直接展示给用户的中文文案，
 * code 为业务错误码（如 EMAIL_ALREADY_REGISTERED），status 为 HTTP 状态码。
 */
export class AuthRequestError extends Error {
  /** 业务错误码（如邮箱已注册），可能不存在 */
  readonly code?: string;
  /** HTTP 状态码（如 409/429/502），可能不存在 */
  readonly status?: number;

  constructor(message: string, options: { code?: string; status?: number } = {}) {
    super(message);
    this.name = 'AuthRequestError';
    this.code = options.code;
    this.status = options.status;
  }
}

// 按 HTTP 状态码生成中文兜底文案：避免把服务端英文原文直接暴露给用户
function fallbackErrorMessage(status: number): string {
  if (status === 429) return '操作过于频繁，请稍后重试';
  // 5xx（含 502 认证服务不可用）统一按服务不可用提示
  if (status >= 500) return '认证服务暂时不可用，请稍后重试';
  return '操作失败，请稍后重试';
}

// 将非 2xx 响应转换为 AuthRequestError：优先使用响应体的中文 error，否则按状态码兜底
function toAuthRequestError(status: number, body: unknown): AuthRequestError {
  const data = (body ?? {}) as { error?: string; code?: string };
  return new AuthRequestError(data.error || fallbackErrorMessage(status), {
    code: data.code,
    status,
  });
}

export const useAuthStore = defineStore('auth', () => {
  const user = ref<AuthUser | null>(null);
  const loading = ref(false);
  const isAuthenticated = computed(() => user.value !== null);

  // 统一请求封装：携带 cookie、解析 JSON、非 2xx 抛 AuthRequestError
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
      throw toAuthRequestError(res.status, body);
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
      const data = body as {
        error?: string;
        code?: string;
        user?: AuthUser;
        requiresEmailConfirmation?: boolean;
      };
      // 已注册邮箱：BFF 返回 409 或业务码 EMAIL_ALREADY_REGISTERED，
      // 需提示用户改用登录或重发验证邮件（两种判断都保留以兼容不同版本的 BFF）
      if (res.status === 409 || data.code === 'EMAIL_ALREADY_REGISTERED') {
        return { emailAlreadyRegistered: true };
      }
      if (!res.ok) {
        throw toAuthRequestError(res.status, body);
      }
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
      throw toAuthRequestError(res.status, body);
    }
  }

  async function logout(): Promise<void> {
    await request<{ success?: boolean }>('/api/auth/logout', { method: 'POST' });
    user.value = null;
  }

  return { user, loading, isAuthenticated, fetchMe, login, register, resendConfirmation, logout };
});
