<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import { BoardSizeSelector } from '@go-game/ui';
import type { BoardSize } from '@go-game/core';
import { useGameStore } from '../stores/gameStore';
import { useUIStore } from '../stores/uiStore';
import { useStorage } from '../composables/useStorage';
import LoadGameModal from '../components/modals/LoadGameModal.vue';
import SavedGamesModal from '../components/modals/SavedGamesModal.vue';
import { useAuthStore } from '../stores/authStore';
import AuthModal from '../components/auth/AuthModal.vue';

const router = useRouter();
const gameStore = useGameStore();
const uiStore = useUIStore();
const storage = useStorage();
const authStore = useAuthStore();
const showSavedGames = ref(false);
const showAuthModal = ref(false);

function handleStartGame() {
  gameStore.reset(uiStore.selectedBoardSize);
  router.push('/game');
}

function handleBoardSizeSelect(size: BoardSize) {
  uiStore.selectedBoardSize = size;
}

function handleImportGame() {
  uiStore.showLoadModal = true;
}

// 联机对战入口：需登录，未登录仅提示不跳转
function handleOnlineGame() {
  if (!authStore.isAuthenticated) {
    uiStore.toast('请先登录后再进行联机对战', 'warning');
    return;
  }
  router.push('/rooms');
}

function handleGameLoaded() {
  router.push('/game');
}

onMounted(async () => {
  // 邮箱验证回调：成功后 BFF 已写 cookie，这里刷新会话
  await authStore.fetchMe();
  // 处理回调失败参数（如链接过期），URL 形如 ?auth_error=xxx
  const params = new URLSearchParams(window.location.search);
  const authError = params.get('auth_error');
  if (authError) {
    uiStore.toast(authError, 'error');
    window.history.replaceState({}, '', window.location.pathname);
  }
});

async function handleLogout() {
  await authStore.logout();
}
</script>

<template>
  <div
    class="min-h-screen flex items-center justify-center bg-gradient-to-br from-amber-50 via-stone-50 to-amber-100 p-6"
  >
    <!-- Background decoration -->
    <div class="absolute inset-0 overflow-hidden pointer-events-none">
      <div class="absolute -top-32 -left-32 w-96 h-96 rounded-full bg-amber-200/20 blur-3xl" />
      <div class="absolute -bottom-32 -right-32 w-96 h-96 rounded-full bg-stone-300/15 blur-3xl" />
    </div>

    <!-- 登录 / 用户状态 -->
    <div class="absolute top-4 right-4 z-20 flex items-center gap-2">
      <template v-if="!authStore.isAuthenticated">
        <button
          class="px-4 py-2 rounded-lg bg-white/70 text-stone-700 shadow hover:bg-white transition-colors text-sm font-medium"
          @click="showAuthModal = true"
        >
          登录 / 注册
        </button>
      </template>
      <template v-else>
        <span class="text-sm text-stone-600 max-w-[180px] truncate">
          {{ authStore.user?.email }}
        </span>
        <button
          class="px-3 py-2 rounded-lg bg-white/70 text-stone-700 shadow hover:bg-white transition-colors text-sm"
          @click="handleLogout"
        >
          登出
        </button>
      </template>
    </div>

    <div class="relative w-full max-w-md">
      <!-- Logo / header area -->
      <div class="text-center mb-10">
        <div
          class="inline-flex items-center justify-center w-24 h-24 rounded-full bg-amber-100/80 shadow-inner mb-6"
        >
          <svg
            class="w-12 h-12 text-amber-700"
            viewBox="0 0 48 48"
            fill="none"
            xmlns="http://www.w3.org/2000/svg"
          >
            <rect
              x="6"
              y="14"
              width="36"
              height="20"
              rx="4"
              stroke="currentColor"
              stroke-width="2.5"
              fill="none"
            />
            <line x1="6" y1="20" x2="42" y2="20" stroke="currentColor" stroke-width="2.5" />
            <line x1="6" y1="28" x2="42" y2="28" stroke="currentColor" stroke-width="2.5" />
            <circle cx="18" cy="20" r="3" fill="currentColor" />
            <circle cx="32" cy="28" r="3" fill="currentColor" />
          </svg>
        </div>
        <h1 class="text-4xl font-bold text-stone-800 tracking-wide">围棋</h1>
      </div>

      <!-- Action buttons -->
      <div class="space-y-4">
        <!-- Board Size Selection -->
        <div class="flex justify-center mb-2">
          <BoardSizeSelector
            :model-value="uiStore.selectedBoardSize"
            @change="handleBoardSizeSelect"
          />
        </div>

        <button class="btn-primary btn-amber" @click="handleStartGame">
          <span class="flex items-center justify-center gap-2">
            <svg
              class="w-5 h-5"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              viewBox="0 0 24 24"
            >
              <polygon points="5,3 19,12 5,21" fill="currentColor" stroke="none" />
            </svg>
            开始对局
          </span>
        </button>

        <button class="btn-primary btn-violet" @click="handleOnlineGame">
          <span class="flex items-center justify-center gap-2">
            <svg
              class="w-5 h-5"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              viewBox="0 0 24 24"
            >
              <path stroke-linecap="round" stroke-linejoin="round" d="M8 9l4-4 4 4m0 6l-4 4-4-4" />
              <path stroke-linecap="round" stroke-linejoin="round" d="M12 5v14" />
            </svg>
            联机对战
          </span>
        </button>

        <button class="btn-primary btn-blue" @click="handleImportGame">
          <span class="flex items-center justify-center gap-2">
            <svg
              class="w-5 h-5"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              viewBox="0 0 24 24"
            >
              <path
                stroke-linecap="round"
                stroke-linejoin="round"
                d="M4 16v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2M7 10l5-5 5 5M12 15V5"
              />
            </svg>
            导入棋局
          </span>
        </button>

        <button class="btn-primary btn-emerald" @click="showSavedGames = true">
          <span class="flex items-center justify-center gap-2">
            <svg
              class="w-5 h-5"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              viewBox="0 0 24 24"
            >
              <path
                stroke-linecap="round"
                stroke-linejoin="round"
                d="M19 11H5m14 0a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-6a2 2 0 0 1 2-2m14 0V9a2 2 0 0 0-2-2M5 11V9a2 2 0 0 1 2-2m0 0V5a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v2M7 7h10"
              />
            </svg>
            查看现有棋局
          </span>
        </button>
      </div>

      <!-- Footer -->
      <p class="mt-10 text-center text-stone-400 text-sm">执黑先行 · 落子无悔</p>
    </div>

    <!-- Modals -->
    <LoadGameModal
      v-if="uiStore.showLoadModal"
      :storage="storage"
      @close="uiStore.showLoadModal = false"
      @loaded="handleGameLoaded"
    />

    <SavedGamesModal v-if="showSavedGames" @close="showSavedGames = false" />

    <AuthModal v-if="showAuthModal" @close="showAuthModal = false" />
  </div>
</template>

<style scoped>
.btn-primary {
  @apply w-full py-4 px-6 rounded-xl text-lg font-semibold shadow-lg
    transition-all duration-200 text-white hover:shadow-xl
    hover:-translate-y-0.5 active:translate-y-0 active:shadow-md;
}
.btn-amber {
  @apply bg-gradient-to-r from-amber-500 to-orange-500
    hover:from-amber-600 hover:to-orange-600;
}
.btn-blue {
  @apply bg-gradient-to-r from-blue-500 to-indigo-500
    hover:from-blue-600 hover:to-indigo-600;
}
.btn-violet {
  @apply bg-gradient-to-r from-violet-500 to-purple-500
    hover:from-violet-600 hover:to-purple-600;
}
.btn-emerald {
  @apply bg-gradient-to-r from-emerald-500 to-green-600
    hover:from-emerald-600 hover:to-green-700;
}
</style>
