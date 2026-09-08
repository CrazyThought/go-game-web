<script setup lang="ts">
/**
 * 复盘控制条：进度条 + 后退 / 播放暂停 / 前进图标按钮 + 步数显示 + 退出复盘
 */
defineProps<{
  /** 当前步序号（0 ~ total） */
  current: number;
  /** 总手数 */
  total: number;
  /** 是否正在自动播放 */
  isPlaying: boolean;
}>();

const emit = defineEmits<{
  'step-change': [step: number];
  back: [];
  forward: [];
  'play-pause': [];
  exit: [];
}>();

function onInput(e: Event) {
  const target = e.target as HTMLInputElement;
  emit('step-change', Number(target.value));
}
</script>

<template>
  <div class="w-full max-w-xl rounded-lg bg-white p-3 shadow space-y-2">
    <div class="flex items-center justify-between text-xs text-gray-500">
      <span class="font-medium">复盘</span>
      <span class="font-mono">第 {{ current }} / {{ total }} 手</span>
      <button class="text-gray-400 transition-colors hover:text-gray-600" @click="emit('exit')">
        退出复盘
      </button>
    </div>

    <input
      type="range"
      class="w-full accent-amber-600"
      :min="0"
      :max="total"
      :value="current"
      @input="onInput"
    />

    <div class="flex items-center justify-center gap-4">
      <button
        class="flex h-10 w-10 items-center justify-center rounded-full bg-gray-100 text-gray-700 transition-colors hover:bg-gray-200 disabled:cursor-not-allowed disabled:opacity-40"
        aria-label="后退一步"
        :disabled="current <= 0"
        @click="emit('back')"
      >
        <svg
          xmlns="http://www.w3.org/2000/svg"
          class="h-5 w-5"
          viewBox="0 0 24 24"
          fill="currentColor"
        >
          <path d="M6 4h2v16H6zM20 5v14l-10-7z" />
        </svg>
      </button>

      <button
        class="flex h-12 w-12 items-center justify-center rounded-full bg-amber-500 text-white transition-colors hover:bg-amber-600"
        aria-label="播放/暂停"
        @click="emit('play-pause')"
      >
        <svg
          v-if="isPlaying"
          xmlns="http://www.w3.org/2000/svg"
          class="h-5 w-5"
          viewBox="0 0 24 24"
          fill="currentColor"
        >
          <path d="M6 5h4v14H6zM14 5h4v14h-4z" />
        </svg>
        <svg
          v-else
          xmlns="http://www.w3.org/2000/svg"
          class="h-5 w-5"
          viewBox="0 0 24 24"
          fill="currentColor"
        >
          <path d="M7 5v14l12-7z" />
        </svg>
      </button>

      <button
        class="flex h-10 w-10 items-center justify-center rounded-full bg-gray-100 text-gray-700 transition-colors hover:bg-gray-200 disabled:cursor-not-allowed disabled:opacity-40"
        aria-label="前进一步"
        :disabled="current >= total"
        @click="emit('forward')"
      >
        <svg
          xmlns="http://www.w3.org/2000/svg"
          class="h-5 w-5"
          viewBox="0 0 24 24"
          fill="currentColor"
        >
          <path d="M16 4h2v16h-2zM4 5v14l10-7z" />
        </svg>
      </button>
    </div>
  </div>
</template>
