<script setup lang="ts">
/**
 * GlobalWaitingBadge —— 全局联机等待浮框
 *
 * readme：
 * - 场景：用户创建房间后处于 waiting 状态时，在任意页面（首页/大厅/对局页）都能看到等待状态；
 * - 形态：右下角固定定位小卡片，无遮罩、不拦截页面操作，仅卡片自身区域可交互；
 * - 能力：展示棋盘尺寸与等待提示，提供「开始棋局」（对手已加入时）、「进入房间」「取消房间」动作；
 * - 数据：房间与轮询统一由 onlineRoomStore 维护；本组件负责登录态兜底、跳转对局与提示，
 *   并在轮询到「房间已开始」的一次性事件后自动进入对局；
 * - 自动保存：进入联机前若正在下已有落子的单机棋局，先自动保存为「自动保存-时间戳」再切换。
 */
import { computed, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { BoardSize, StoneColor } from '@go-game/core';
import { useAuthStore } from '../../stores/authStore';
import { useGameStore } from '../../stores/gameStore';
import { useOnlineRoomStore } from '../../stores/onlineRoomStore';
import type { RoomRow } from '../../stores/onlineRoomStore';
import { useUIStore } from '../../stores/uiStore';
import { useOnlineGameStore } from '../../stores/onlineGameStore';
import { useStorage } from '../../composables/useStorage';

const route = useRoute();
const router = useRouter();
const authStore = useAuthStore();
const roomStore = useOnlineRoomStore();
const gameStore = useGameStore();
const uiStore = useUIStore();
const online = useOnlineGameStore();
const storage = useStorage();

/** 是否正在请求「开始棋局」，用于防止重复点击（按钮置灰） */
const starting = ref(false);

/** 生成 `YYYYMMDD-HHmmss` 格式的本地时间戳，作为自动保存的棋局名 */
function formatTimestamp(date: Date): string {
  const pad = (n: number): string => String(n).padStart(2, '0');
  return (
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}` +
    `-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  );
}

/**
 * 进入联机前自动保存单机棋局。
 * 仅在单机模式且已有落子时保存；保存失败只提示、不阻断进入联机，避免因存储异常卡住对局。
 */
async function autoSaveSingleGame(): Promise<void> {
  if (gameStore.playMode !== 'single' || gameStore.gameState.moveHistory.length === 0) return;
  try {
    const name = `自动保存-${formatTimestamp(new Date())}`;
    await storage.saveCurrentGame(name, '进入联机对局前自动保存');
  } catch (error) {
    uiStore.toast(error instanceof Error ? error.message : '单机棋局自动保存失败', 'error');
  }
}

/** 棋盘尺寸展示文案（BFF 仅返回 9/13/19） */
const boardSizeLabel = computed(() => {
  const size = roomStore.waitingRoom?.board_size;
  return size === BoardSize.Small ? '9×9' : size === BoardSize.Medium ? '13×13' : '19×19';
});

/** 数字棋盘尺寸 → 枚举（BFF 仅返回 9/13/19） */
function toBoardSize(size: number): BoardSize {
  if (size === BoardSize.Small) return BoardSize.Small;
  if (size === BoardSize.Medium) return BoardSize.Medium;
  return BoardSize.Large;
}

/**
 * 推导本方执子颜色：当前用户是房主则用 host_color，否则取相反色。
 * （房间行中的 host_color 描述房主颜色，访客颜色必然相反）
 */
function myColorOf(room: RoomRow): StoneColor {
  const hostColor = room.host_color === 'black' ? StoneColor.Black : StoneColor.White;
  if (room.host_id === authStore.user?.id) return hostColor;
  return hostColor === StoneColor.Black ? StoneColor.White : StoneColor.Black;
}

/**
 * 进入指定房间：先自动保存单机棋局（若有），再初始化联机执子颜色/棋盘并跳转对局页。
 * 保存必须先于 startOnlineGame ——后者会重置本地棋盘，之后再保存就只剩联机空局。
 * 顺序要求：必须先把 playMode 置为 online，再写入 activeRoomId，
 * 否则 GameView 的 watch 守卫（playMode === 'online'）会拦掉首次建连。
 */
async function enterRoom(room: RoomRow): Promise<void> {
  await autoSaveSingleGame();
  gameStore.startOnlineGame({ color: myColorOf(room), boardSize: toBoardSize(room.board_size) });
  online.setRoomId(room.id);
  // 已在对局页：不重复导航（router.push 到当前路由不会重新挂载），
  // 由 GameView 的 watch 感知 activeRoomId 变化后自行建连
  if (route.path === '/game') return;
  // URL 带 room 参数：便于刷新对局页时据此恢复联机状态
  void router.push({ path: '/game', query: { room: room.id } });
}

/** 判断当前是否已停留在同一房间的对局页（此时不应重复初始化，否则会重置棋盘） */
function isAlreadyInRoom(roomId: string): boolean {
  return route.path === '/game' && online.activeRoomId === roomId;
}

/** 「进入房间」：用户主动进入当前等待房间（不提示「对手已加入」） */
async function handleEnter(): Promise<void> {
  const room = roomStore.waitingRoom;
  if (!room) return;
  // 已在该房间对局页时无需重复初始化（重复调用 startOnlineGame 会清空棋盘）
  if (isAlreadyInRoom(room.id)) return;
  await enterRoom(room);
}

/**
 * 「开始棋局」：对手已加入但房间仍处于 waiting 时，由房主手动开局。
 * 成功后由轮询感知 playing 并触发一次性进入事件，本组件无需自行跳转。
 */
async function handleStartGame(): Promise<void> {
  // 防守：对手未准备时服务端会 409，这里提前拦截避免无谓请求
  if (!roomStore.waitingRoom?.guest_ready) {
    uiStore.toast('对手尚未准备', 'info');
    return;
  }
  if (starting.value) return;
  starting.value = true;
  try {
    await roomStore.startGame();
    uiStore.toast('已开始对局', 'success');
  } catch (error) {
    uiStore.toast(error instanceof Error ? error.message : '开始对局失败', 'error');
  } finally {
    starting.value = false;
  }
}

/** 「取消房间」：退出并删除等待房间；若正停在对局页则回到首页 */
async function handleCancel(): Promise<void> {
  try {
    await roomStore.cancelWaitingRoom();
    uiStore.toast('已取消等待', 'success');
    if (route.path === '/game') {
      void router.push('/');
    }
  } catch (error) {
    uiStore.toast(error instanceof Error ? error.message : '退出房间失败', 'error');
  }
}

// 一次性事件：轮询到房间已开始 → 进入对局 → 消费事件 → 提示（顺序避免组件重复响应）
watch(
  () => roomStore.joinedRoom,
  async (room) => {
    if (!room) return;
    // 已停留在该房间的对局页时，落子同步由页面内 WebSocket 负责；
    // 此处只消费事件，避免再次 startOnlineGame 重置棋盘与重复提示
    const alreadyInRoom = isAlreadyInRoom(room.id);
    roomStore.consumeJoinedRoom();
    if (alreadyInRoom) return;
    await enterRoom(room);
    uiStore.toast('对手已加入，进入对局', 'success');
  },
);

onMounted(async () => {
  // 应用启动时可能尚未拉取登录态（HomeView 未访问等），此处兜底刷新
  if (!authStore.user) {
    await authStore.fetchMe();
  }
  // 已登录才从服务端识别自己的等待房间，未登录无需轮询
  if (authStore.isAuthenticated) {
    await roomStore.hydrate();
  }
});
</script>

<template>
  <div
    v-if="roomStore.waitingRoom"
    class="fixed bottom-4 left-4 right-4 z-40 sm:left-auto sm:right-4 sm:w-72"
  >
    <div class="badge-card">
      <div class="flex items-center justify-between mb-1">
        <h3 class="text-sm font-semibold text-stone-800">联机等待中</h3>
        <span class="text-xs font-medium text-stone-500">{{ boardSizeLabel }}</span>
      </div>
      <p class="text-xs text-stone-500 mb-3">
        {{
          roomStore.waitingRoom.guest_id
            ? roomStore.waitingRoom.guest_ready
              ? '对手已准备，可以开始'
              : '对手已加入，等待准备'
            : '等待对手加入…'
        }}
      </p>

      <!-- 对手已准备后才允许开始：未准备时服务端会拒绝，按钮保持禁用并给出提示 -->
      <button
        v-if="roomStore.waitingRoom.guest_id && roomStore.waitingRoom.status === 'waiting'"
        class="btn-start mb-2 w-full"
        :disabled="starting || !roomStore.waitingRoom.guest_ready"
        @click="handleStartGame"
      >
        {{ starting ? '开始中…' : '开始棋局' }}
      </button>

      <div class="flex gap-2">
        <button class="btn-enter" @click="handleEnter">进入房间</button>
        <button class="btn-cancel" @click="handleCancel">取消房间</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
/* 卡片本体：白底轻阴影，非模态；仅卡片区域可点击，不遮挡页面其他操作 */
.badge-card {
  @apply rounded-xl border border-stone-200 bg-white/95 px-4 py-3 shadow-lg;
}
/* 主行动：进入房间，沿用大厅的紫色主色观感 */
.btn-enter {
  @apply flex-1 rounded-lg px-3 py-1.5 text-xs font-semibold text-white shadow
    bg-gradient-to-r from-violet-500 to-purple-600
    hover:from-violet-600 hover:to-purple-700 transition-all duration-200;
}
/* 主行动：开始棋局（房间已有对手时出现），强调可执行的下一步 */
.btn-start {
  @apply rounded-lg px-3 py-1.5 text-xs font-semibold text-white shadow
    bg-gradient-to-r from-emerald-500 to-green-600
    hover:from-emerald-600 hover:to-green-700 transition-all duration-200
    disabled:opacity-60 disabled:cursor-not-allowed;
}
/* 次行动：取消房间，中性灰避免与主行动争夺注意力 */
.btn-cancel {
  @apply flex-1 rounded-lg bg-gray-200 px-3 py-1.5 text-xs font-medium text-gray-700
    hover:bg-gray-300 transition-colors;
}
</style>
