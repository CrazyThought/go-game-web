<script setup lang="ts">
/**
 * RoomsView —— 联机对战房间列表页
 *
 * 职责：
 * - 展示 waiting 状态的公开房间（房主名 / 棋盘尺寸 / 加入按钮），并过滤掉自己创建的房间
 *   以及已有对手但尚未开局的满员房间；
 * - 提供「创建房间」区（棋盘尺寸三选一 + 对手加入后自动开始勾选）；
 * - 等待房间统一由全局 onlineRoomStore 维护（含状态轮询与跨路由保持），
 *   本页仅读取 `waitingRoom` 并展示全局浮框提供的操作入口；
 * - 加入 / 创建成功后调用 gameStore.startOnlineGame 初始化执子颜色与棋盘，并跳转 /game。
 *
 * 联机前置：需登录（BFF 创建/加入接口均要求登录态），未登录时提示并返回首页。
 */
import { computed, onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import { BoardSizeSelector } from '@go-game/ui';
import { BoardSize, StoneColor } from '@go-game/core';
import { useAuthStore } from '../stores/authStore';
import { useGameStore } from '../stores/gameStore';
import { useOnlineRoomStore } from '../stores/onlineRoomStore';
import type { RoomRow } from '../stores/onlineRoomStore';
import { useUIStore } from '../stores/uiStore';
import { useOnlineGameStore } from '../stores/onlineGameStore';
import BaseModal from '../components/BaseModal.vue';

const router = useRouter();
const authStore = useAuthStore();
const gameStore = useGameStore();
const uiStore = useUIStore();
const online = useOnlineGameStore();
const roomStore = useOnlineRoomStore();

const rooms = ref<RoomRow[]>([]);
const loading = ref(false);
const createBoardSize = ref<BoardSize>(BoardSize.Large);
/** 创建房间时是否在对手加入后自动开始（默认关闭，由房主手动开始） */
const autoStart = ref(false);
/** 创建请求是否进行中：用于禁用按钮，防止连续点击产生重复请求 */
const creating = ref(false);
/** 当前用户自己的等待房间：由全局 store 维护，大厅列表不展示 */
const myWaitingRoom = computed(() => roomStore.waitingRoom);
/** 切换房间前的确认目标：创建新房间 / 加入指定房间 */
const confirmTarget = ref<{ type: 'create' } | { type: 'join'; room: RoomRow } | null>(null);

/** 数字棋盘尺寸 → 枚举（BFF 仅返回 9/13/19） */
function toBoardSize(size: number): BoardSize {
  if (size === BoardSize.Small) return BoardSize.Small;
  if (size === BoardSize.Medium) return BoardSize.Medium;
  return BoardSize.Large;
}

/** 棋盘尺寸展示文案 */
function boardSizeLabel(size: number): string {
  return size === 9 ? '9×9' : size === 13 ? '13×13' : '19×19';
}

/** 相反执子颜色 */
function oppositeColor(color: 'black' | 'white'): StoneColor {
  return color === 'black' ? StoneColor.White : StoneColor.Black;
}

/** 根据房间行与当前用户推导本方执子颜色：房主用 host_color，访客用相反色 */
function myColorOf(room: RoomRow): StoneColor {
  const isHost = room.host_id === authStore.user?.id;
  if (isHost) {
    return room.host_color === 'black' ? StoneColor.Black : StoneColor.White;
  }
  return oppositeColor(room.host_color);
}

/**
 * 拉取 waiting 房间列表，并过滤掉：
 * - 自己创建的房间（等待房间由全局 store 统一维护）；
 * - 已有对手（guest_id 非空）但尚未开局的满员房间，避免其他玩家重复加入。
 */
async function loadRooms(): Promise<void> {
  loading.value = true;
  try {
    const res = await fetch('/api/rooms', { credentials: 'include' });
    if (res.status === 401) {
      uiStore.toast('请先登录后查看联机房间', 'warning');
      router.push('/');
      return;
    }
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error((body as { error?: string }).error || '加载房间失败');
    }
    const list = (body as { rooms: RoomRow[] }).rooms ?? [];
    const myId = authStore.user?.id;
    rooms.value = list.filter((room) => room.host_id !== myId && room.guest_id === null);
    // 等待房间与轮询统一交给全局 store：与列表刷新保持同步，且跨路由不丢失
    await roomStore.hydrate();
  } catch (error) {
    uiStore.toast(error instanceof Error ? error.message : '加载房间失败', 'error');
  } finally {
    loading.value = false;
  }
}

/** 进入房间：初始化联机状态并跳转对局页 */
function enterGame(room: RoomRow): void {
  const color = myColorOf(room);
  const boardSize = toBoardSize(room.board_size);
  online.setRoomId(room.id);
  gameStore.startOnlineGame({ color, boardSize });
  // URL 带 room 参数：便于刷新对局页时据此恢复联机状态
  router.push({ path: '/game', query: { room: room.id } });
}

/** 加入房间（无冲突时的原逻辑） */
async function doJoin(room: RoomRow): Promise<void> {
  try {
    const res = await fetch(`/api/rooms/${room.id}/join`, {
      method: 'POST',
      credentials: 'include',
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error((body as { error?: string }).error || '加入失败');
    }
    enterGame((body as { room: RoomRow }).room);
  } catch (error) {
    uiStore.toast(error instanceof Error ? error.message : '加入失败', 'error');
    // 房间可能已被他人加入或状态变化，刷新列表保持展示一致
    void loadRooms();
  }
}

/**
 * 创建房间（host 默认执黑）；auto_start 决定对手加入后是否自动开局。
 * 服务端对同一房主的等待房间做幂等复用：`reused = true` 表示未新建而是返回已有等待房间。
 * 用 creating 标记 + try/finally 保证请求期间按钮禁用、结束后无条件复位。
 */
async function doCreate(): Promise<void> {
  // 防重复：请求未结束前的重复点击直接忽略
  if (creating.value) return;
  creating.value = true;
  try {
    const res = await fetch('/api/rooms', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        board_size: createBoardSize.value,
        auto_start: autoStart.value,
      }),
    });
    const body = await res.json().catch(() => ({}));
    if (res.status === 401) {
      uiStore.toast('请先登录后创建房间', 'warning');
      return;
    }
    if (!res.ok) {
      throw new Error((body as { error?: string }).error || '创建房间失败');
    }
    // 创建后不跳转对局页：写入全局 store（由 store 负责轮询），浮框在任意页面都能看到
    const { room: created, reused } = body as { room?: RoomRow; reused?: boolean };
    if (created) {
      roomStore.setWaitingRoom(created);
    }
    // 复用已有等待房间时提示语义不同，避免让用户误以为又新建了一个房间
    uiStore.toast(
      reused ? '你已有一个等待中的房间' : '房间已创建，等待对手加入',
      reused ? 'info' : 'success',
    );
    await loadRooms();
  } catch (error) {
    uiStore.toast(error instanceof Error ? error.message : '创建房间失败', 'error');
  } finally {
    // 无论成功/失败/提前返回都复位，避免按钮永久停留在「创建中…」
    creating.value = false;
  }
}

/** 创建房间入口：已有等待房间时先确认是否退出旧房间 */
function handleCreate(): void {
  if (myWaitingRoom.value) {
    confirmTarget.value = { type: 'create' };
    return;
  }
  void doCreate();
}

/** 加入房间入口：已有等待房间时先确认是否退出旧房间 */
function handleJoin(room: RoomRow): void {
  if (myWaitingRoom.value) {
    confirmTarget.value = { type: 'join', room };
    return;
  }
  void doJoin(room);
}

/** 确认退出当前等待房间，并继续执行原先的创建 / 加入动作 */
async function confirmSwitch(): Promise<void> {
  const target = confirmTarget.value;
  confirmTarget.value = null;
  if (!target) return;
  if (roomStore.waitingRoom) {
    try {
      await roomStore.cancelWaitingRoom();
    } catch (error) {
      // 退出旧房间失败即中止：否则旧房间未释放又去创建/加入，容易出现两个等待房间
      uiStore.toast(error instanceof Error ? error.message : '退出房间失败', 'error');
      return;
    }
    await loadRooms();
  }
  if (target.type === 'create') {
    await doCreate();
  } else {
    await doJoin(target.room);
  }
}

/** 关闭切换确认弹窗，不做任何变更 */
function cancelSwitch(): void {
  confirmTarget.value = null;
}

function handleCreateBoardSize(size: BoardSize): void {
  createBoardSize.value = size;
}

function handleBack(): void {
  router.push('/');
}

onMounted(async () => {
  // 进入联机页前刷新登录态（HomeView 未先访问也会在此兜底）
  await authStore.fetchMe();
  if (!authStore.isAuthenticated) {
    uiStore.toast('请先登录后进入联机对战', 'warning');
    router.push('/');
    return;
  }
  await loadRooms();
});
</script>

<template>
  <div
    class="min-h-screen flex items-center justify-center bg-gradient-to-br from-amber-50 via-stone-50 to-amber-100 p-6"
  >
    <div class="relative w-full max-w-md">
      <!-- 顶部返回 -->
      <button
        class="mb-6 text-sm font-medium text-gray-500 hover:text-gray-700 transition-colors"
        @click="handleBack"
      >
        ← 返回首页
      </button>

      <div class="text-center mb-8">
        <h1 class="text-3xl font-bold text-stone-800 tracking-wide">联机对战</h1>
        <p class="mt-2 text-sm text-stone-500">创建房间等待对手，或加入已有房间</p>
      </div>

      <!-- 创建房间 -->
      <div class="bg-white/80 rounded-2xl shadow-lg p-6 mb-6">
        <h2 class="text-lg font-semibold text-stone-800 mb-4">创建房间</h2>
        <div class="flex items-center justify-between gap-3">
          <BoardSizeSelector :model-value="createBoardSize" @change="handleCreateBoardSize" />
          <button class="btn-primary btn-violet" :disabled="creating" @click="handleCreate">
            {{ creating ? '创建中…' : '创建' }}
          </button>
        </div>
        <label class="mt-3 flex items-center gap-2 text-xs text-stone-500 cursor-pointer">
          <input v-model="autoStart" type="checkbox" class="h-4 w-4 accent-violet-600" />
          对手加入后自动开始
        </label>
        <p class="mt-2 text-xs text-stone-400">
          {{
            autoStart
              ? '对手加入后将直接开始对局'
              : '创建后需等待对手加入，并由你点击「开始棋局」开始对局'
          }}
        </p>
      </div>

      <!-- 房间列表 -->
      <div class="bg-white/80 rounded-2xl shadow-lg p-6">
        <h2 class="text-lg font-semibold text-stone-800 mb-4">等待中的房间</h2>

        <p v-if="loading" class="text-sm text-stone-400 py-4 text-center">加载中…</p>

        <p v-else-if="rooms.length === 0" class="text-sm text-stone-400 py-6 text-center">
          暂无等待中的房间，来创建一个吧
        </p>

        <ul v-else class="space-y-3">
          <li
            v-for="room in rooms"
            :key="room.id"
            class="flex items-center justify-between gap-3 rounded-xl border border-stone-100 bg-stone-50 px-4 py-3"
          >
            <div class="min-w-0">
              <div class="text-sm font-medium text-stone-800 truncate">
                {{ room.host_username ?? '匿名玩家' }}
              </div>
              <div class="text-xs text-stone-400">{{ boardSizeLabel(room.board_size) }}</div>
            </div>
            <button class="btn-join" @click="handleJoin(room)">加入</button>
          </li>
        </ul>
      </div>
    </div>

    <!-- 切换房间前的退出确认 -->
    <BaseModal
      v-if="confirmTarget"
      max-width="sm"
      body-class="p-6 text-center"
      @close="cancelSwitch"
    >
      <h2 class="text-lg font-bold text-stone-800 mb-2">将退出当前房间</h2>
      <p class="text-sm text-stone-500 mb-6">创建/加入新房间会先退出你当前的等待房间</p>

      <div class="flex justify-center gap-3">
        <button
          class="px-6 py-2 bg-gray-200 text-gray-700 rounded-md hover:bg-gray-300 transition-colors text-sm font-medium"
          @click="cancelSwitch"
        >
          取消
        </button>
        <button
          class="px-6 py-2 bg-amber-500 text-white rounded-md hover:bg-amber-600 transition-colors text-sm font-medium"
          @click="confirmSwitch"
        >
          确认退出并继续
        </button>
      </div>
    </BaseModal>
  </div>
</template>

<style scoped>
.btn-primary {
  @apply px-5 py-2 rounded-lg text-sm font-semibold text-white shadow
    transition-all duration-200 hover:shadow-md
    disabled:opacity-40 disabled:cursor-not-allowed;
}
.btn-violet {
  @apply bg-gradient-to-r from-violet-500 to-purple-600
    hover:from-violet-600 hover:to-purple-700;
}
.btn-join {
  @apply px-4 py-2 rounded-lg bg-amber-500 text-white text-sm font-medium
    hover:bg-amber-600 transition-colors shrink-0;
}
</style>
