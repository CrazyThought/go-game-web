/**
 * Supabase 认证错误映射与日志（BFF 专用）。
 *
 * readme：
 * - 背景：Supabase Auth 的失败原因分散在 error.code / error.status / error.message 中，
 *   路由层若一律按 400 返回且不记录详情，线上只能看到「400」而无法定位真实原因
 *   （例如邮件发送失败返回的 500 unexpected_failure）。
 * - 用途：把 auth-js 抛出的错误统一转换成「HTTP 状态码 + 业务错误码 + 中文提示」，
 *   其中中文提示回传前端，原始英文 message 只写日志。
 * - 约定：不依赖 Hono Context，纯函数便于复用与单测；错误对象可能来自网络层，
 *   字段读取全部做安全判断，避免二次抛错。
 */
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { isAuthRetryableFetchError } from '@supabase/supabase-js';

/**
 * 认证错误的宽松结构。
 * auth-js 的错误（AuthApiError / AuthRetryableFetchError）均满足该结构，
 * 同时允许传入普通对象或未知值，便于日志安全取值。
 */
export interface AuthErrorLike {
  name?: string;
  message?: string;
  status?: number;
  code?: string;
}

/** 认证错误映射结果：状态码可直接传给 Hono 的 c.json(body, status) */
export interface AuthErrorResponse {
  status: ContentfulStatusCode;
  code: string;
  message: string;
}

/** 上游（Supabase Auth）不可达时的统一中文提示 */
const UPSTREAM_UNREACHABLE_MESSAGE = '认证服务暂时不可用，请稍后重试';

/** 频率限制时的统一中文提示 */
const RATE_LIMITED_MESSAGE = '操作过于频繁，请稍后重试';

/** 邮箱已注册时的统一中文提示 */
const EMAIL_ALREADY_REGISTERED_MESSAGE = '该邮箱已被注册，请直接登录';

/**
 * 输出结构化的认证错误日志。
 *
 * 只记录 name/status/code/message 四个关键字段，既保留排查所需信息，
 * 又避免把整个错误对象（可能含请求上下文）打进日志。
 *
 * @param scope 出错环节，如 register、login、callback
 * @param error 原始错误，可能不是标准对象（网络层、字符串等）
 */
export function logAuthError(scope: string, error: unknown): void {
  // error 可能是 null、字符串或任意值，先判断再取字段，取不到 message 时退化为字符串化
  const source = typeof error === 'object' && error !== null ? (error as AuthErrorLike) : undefined;
  console.error(`[auth] ${scope} failed:`, {
    name: source?.name,
    status: source?.status,
    code: source?.code,
    message: source?.message ?? String(error),
  });
}

/**
 * 将认证错误映射为对前端友好的响应体。
 *
 * 映射优先级（与 spec 契约严格一致）：
 * 1. 网络不可达（AuthRetryableFetchError）→ 502 AUTH_UPSTREAM_UNREACHABLE；
 * 2. 明确的业务错误码 → 对应的 4xx 业务码；
 *    其中验证链接类错误（pkce_code_verifier_not_found / flow_state_not_found /
 *    flow_state_expired / bad_code_verifier / otp_expired）统一映射为
 *    400 EMAIL_VERIFICATION_FAILED，提示用户重新登录或重新发起验证；
 * 3. HTTP 429 → 限流；
 * 4. HTTP >= 500（如 unexpected_failure、邮件发送失败）→ 502 AUTH_UPSTREAM_ERROR；
 * 5. 其余情况 → fallbackStatus + 通用错误码与提示。
 *
 * 原始英文 message 不在此返回，只通过 logAuthError 落日志，避免泄露上游细节。
 *
 * @param error auth-js 或网络层抛出的错误
 * @param fallbackStatus 无法识别时的兜底状态码，由各接口按语义指定
 * @returns 包含状态码、业务错误码与中文提示的映射结果
 */
export function mapAuthError(
  error: AuthErrorLike,
  fallbackStatus: ContentfulStatusCode | number,
): AuthErrorResponse {
  // 1. 网络层未拿到任何 HTTP 响应（auth-js 的 status 恒为 0），与业务错误严格区分
  if (isAuthRetryableFetchError(error)) {
    return {
      status: 502,
      code: 'AUTH_UPSTREAM_UNREACHABLE',
      message: UPSTREAM_UNREACHABLE_MESSAGE,
    };
  }

  // 2. 按 Supabase Auth 错误码精确映射，命中后不再看 status
  switch (error.code) {
    case 'over_email_send_rate_limit':
    case 'over_request_rate_limit':
      return { status: 429, code: 'AUTH_RATE_LIMITED', message: RATE_LIMITED_MESSAGE };
    case 'email_exists':
    case 'user_already_exists':
      return {
        status: 409,
        code: 'EMAIL_ALREADY_REGISTERED',
        message: EMAIL_ALREADY_REGISTERED_MESSAGE,
      };
    case 'email_not_confirmed':
      return {
        status: 401,
        code: 'EMAIL_NOT_CONFIRMED',
        message: '邮箱尚未验证，请先查收验证邮件',
      };
    case 'invalid_credentials':
      return { status: 401, code: 'INVALID_CREDENTIALS', message: '邮箱或密码错误' };
    case 'email_address_invalid':
    case 'validation_failed':
      return { status: 400, code: 'INVALID_EMAIL', message: '邮箱格式不正确，请检查后重试' };
    // 验证链接类错误：PKCE verifier / flow state 缺失或过期、OTP 过期，
    // 均属于链接失效，前端应引导用户重新登录或重新发起验证
    case 'pkce_code_verifier_not_found':
    case 'flow_state_not_found':
    case 'flow_state_expired':
    case 'bad_code_verifier':
    case 'otp_expired':
      return {
        status: 400,
        code: 'EMAIL_VERIFICATION_FAILED',
        message: '验证链接无效或已过期，请重新登录或重试',
      };
    case 'weak_password':
      return { status: 400, code: 'WEAK_PASSWORD', message: '密码强度不足，请至少使用 6 位字符' };
    case 'signup_disabled':
      return { status: 403, code: 'SIGNUP_DISABLED', message: '当前未开放注册' };
    default:
      break;
  }

  // 3. Supabase 已明确返回 429（例如网关层限流，未必带业务码）
  if (error.status === 429) {
    return { status: 429, code: 'AUTH_RATE_LIMITED', message: RATE_LIMITED_MESSAGE };
  }

  // 4. 上游服务端异常（>= 500），如 unexpected_failure、邮件发送失败，
  //    这类错误不是用户输入问题，统一按网关错误返回并提示稍后重试
  if (typeof error.status === 'number' && error.status >= 500) {
    return {
      status: 502,
      code: 'AUTH_UPSTREAM_ERROR',
      message: UPSTREAM_UNREACHABLE_MESSAGE,
    };
  }

  // 5. 未识别的错误：使用调用方指定的兜底状态码，前端只看到通用提示
  //    ContentfulStatusCode 排除 204/304 等无实体状态码，这里兜底值由调用方保证可携带响应体
  return {
    status: fallbackStatus as ContentfulStatusCode,
    code: error.code || 'AUTH_ERROR',
    message: '操作失败，请稍后重试',
  };
}
