import { ref, onMounted, onUnmounted } from 'vue';

/**
 * 基于 window.matchMedia 的响应式媒体查询组合函数。
 *
 * 返回一个布尔值 ref，用于在运行时判定是否匹配指定媒体查询，并在视口
 * 跨越断点时自动更新，无需手动刷新页面。
 *
 * @param query 媒体查询字符串，例如 '(max-width: 1023px)'
 * @returns 匹配状态 ref（无 window 环境时始终为 false）
 */
export function useMediaQuery(query: string) {
  const matches = ref(false);

  // SSR / 无 window 环境兜底：直接返回 false，不注册监听
  if (typeof window === 'undefined' || !window.matchMedia) {
    return matches;
  }

  const mediaQuery = window.matchMedia(query);

  // 初始化当前匹配状态
  matches.value = mediaQuery.matches;

  // 媒体查询状态变化时同步到响应式 ref
  const onChange = (event: MediaQueryListEvent) => {
    matches.value = event.matches;
  };

  onMounted(() => {
    mediaQuery.addEventListener('change', onChange);
  });

  onUnmounted(() => {
    mediaQuery.removeEventListener('change', onChange);
  });

  return matches;
}
