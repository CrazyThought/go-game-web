<script setup lang="ts">
import { GameControls } from '@go-game/ui';

withDefaults(
  defineProps<{
    open: boolean;
    canUndo: boolean;
    isPlaying: boolean;
    isSimulation: boolean;
    isGameOver: boolean;
    /** 联机模式：透传给 GameControls，隐藏本地专属入口 */
    online?: boolean;
  }>(),
  { online: false },
);

const emit = defineEmits<{
  close: [];
  'new-game': [];
  undo: [];
  pass: [];
  resign: [];
  save: [];
  export: [format: 'json' | 'sgf'];
  'start-simulation': [];
  'end-simulation': [];
  'apply-simulation': [];
}>();
</script>

<template>
  <Teleport to="body">
    <!-- 半透明遮罩：点击空白处关闭 -->
    <Transition name="sheet-fade">
      <div v-if="open" class="fixed inset-0 z-40 bg-black/40" @click="emit('close')" />
    </Transition>

    <!-- 从底部滑出的操作面板 -->
    <Transition name="sheet-slide">
      <div
        v-if="open"
        class="fixed inset-x-0 bottom-0 z-50 max-h-[85vh] overflow-y-auto rounded-t-2xl bg-white shadow-2xl"
      >
        <div class="sticky top-0 flex justify-end bg-white px-4 pb-1 pt-3">
          <button
            class="text-xl leading-none text-gray-400 transition-colors hover:text-gray-600"
            aria-label="关闭操作面板"
            @click="emit('close')"
          >
            ✕
          </button>
        </div>

        <GameControls
          :online="online"
          :can-undo="canUndo"
          :is-playing="isPlaying"
          :is-simulation="isSimulation"
          :is-game-over="isGameOver"
          @new-game="emit('new-game')"
          @undo="emit('undo')"
          @pass="emit('pass')"
          @resign="emit('resign')"
          @save="emit('save')"
          @export="emit('export', $event)"
          @start-simulation="emit('start-simulation')"
          @end-simulation="emit('end-simulation')"
          @apply-simulation="emit('apply-simulation')"
        />
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.sheet-fade-enter-active,
.sheet-fade-leave-active {
  transition: opacity 0.2s ease;
}
.sheet-fade-enter-from,
.sheet-fade-leave-to {
  opacity: 0;
}

.sheet-slide-enter-active,
.sheet-slide-leave-active {
  transition: transform 0.25s ease;
}
.sheet-slide-enter-from,
.sheet-slide-leave-to {
  transform: translateY(100%);
}
</style>
