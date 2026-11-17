<script setup lang="ts">
import { RouterView } from 'vue-router';
import GlobalWaitingBadge from './components/rooms/GlobalWaitingBadge.vue';
</script>

<template>
  <div class="min-h-screen bg-gray-100">
    <RouterView />
    <!-- 全局等待浮框：等待房间存在时在所有页面常驻显示 -->
    <GlobalWaitingBadge />
  </div>
</template>
