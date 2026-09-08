<script setup lang="ts">
import { computed } from 'vue';

const props = withDefaults(
  defineProps<{
    maxWidth?: 'sm' | 'md' | 'lg';
    closeOnOverlay?: boolean;
    // 覆盖层关闭触发方式：'single'（单击关闭，默认）| 'double'（双击关闭）| 'none'（不关闭）
    overlayClose?: 'single' | 'double' | 'none';
    // 是否在右上角显示关闭按钮
    showCloseButton?: boolean;
    bodyClass?: string;
  }>(),
  {
    maxWidth: 'md',
    closeOnOverlay: true,
    overlayClose: 'single',
    showCloseButton: false,
    bodyClass: 'p-6',
  },
);

const emit = defineEmits<{
  close: [];
}>();

const maxWidthClass = computed(() => {
  switch (props.maxWidth) {
    case 'sm':
      return 'max-w-sm';
    case 'lg':
      return 'max-w-lg';
    default:
      return 'max-w-md';
  }
});

// 解析覆盖层关闭模式：优先使用 overlayClose，未显式传入时回退到 closeOnOverlay 布尔语义
const closeMode = computed<'single' | 'double' | 'none'>(() => {
  if (props.overlayClose !== 'single') return props.overlayClose;
  return props.closeOnOverlay ? 'single' : 'none';
});

function handleOverlayClick() {
  if (closeMode.value === 'single') emit('close');
}

function handleOverlayDblClick() {
  if (closeMode.value === 'double') emit('close');
}
</script>

<template>
  <div
    class="fixed inset-0 z-40 flex items-center justify-center bg-black/40"
    @click.self="handleOverlayClick"
    @dblclick.self="handleOverlayDblClick"
  >
    <div
      class="bg-white rounded-xl shadow-2xl w-full mx-4 relative"
      :class="[maxWidthClass, bodyClass]"
    >
      <button
        v-if="props.showCloseButton"
        type="button"
        class="absolute top-3 right-3 text-gray-400 hover:text-gray-600 text-2xl leading-none w-8 h-8 flex items-center justify-center rounded-md hover:bg-gray-100 transition-colors"
        aria-label="关闭"
        @click="emit('close')"
      >
        ×
      </button>
      <slot />
    </div>
  </div>
</template>
