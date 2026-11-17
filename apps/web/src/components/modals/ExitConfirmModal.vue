<script setup lang="ts">
import BaseModal from '../BaseModal.vue';

// 文案可通过 props 覆盖：联机对局中退出会判负，需要更明确的标题与说明；不传时保持单机默认文案
withDefaults(
  defineProps<{
    title?: string;
    message?: string;
    confirmText?: string;
  }>(),
  {
    title: '退出对局',
    message: '当局游戏进度若无保存则清空，是否退出？',
    confirmText: '确认退出',
  },
);

const emit = defineEmits<{
  close: [];
  confirm: [];
}>();
</script>

<template>
  <BaseModal max-width="sm" body-class="p-6 text-center" @close="emit('close')">
    <h2 class="text-lg font-bold text-red-600 mb-2">{{ title }}</h2>
    <p class="text-sm text-gray-500 mb-6">{{ message }}</p>

    <div class="flex justify-center gap-3">
      <button
        class="px-6 py-2 bg-gray-200 text-gray-700 rounded-md hover:bg-gray-300 transition-colors text-sm font-medium"
        @click="emit('close')"
      >
        取消
      </button>
      <button
        class="px-6 py-2 bg-red-500 text-white rounded-md hover:bg-red-600 transition-colors text-sm font-medium"
        @click="emit('confirm')"
      >
        {{ confirmText }}
      </button>
    </div>
  </BaseModal>
</template>
