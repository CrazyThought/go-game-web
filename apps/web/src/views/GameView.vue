<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted, watch } from 'vue';
import { storeToRefs } from 'pinia';
import { useRouter } from 'vue-router';
import { GoBoard, GameInfo, BoardSizeSelector, GameControls, ReplayControls } from '@go-game/ui';
import { useGameStore } from '../stores/gameStore';
import { useUIStore } from '../stores/uiStore';
import { useOnlineGameStore } from '../stores/onlineGameStore';
import { useGame } from '../composables/useGame';
import { useStorage } from '../composables/useStorage';
import { useKeyboard } from '../composables/useKeyboard';
import { useMediaQuery } from '../composables/useMediaQuery';
import { useReplay } from '../composables/useReplay';
import type { Position } from '@go-game/core';
import SaveGameModal from '../components/modals/SaveGameModal.vue';
import LoadGameModal from '../components/modals/LoadGameModal.vue';
import GameOverModal from '../components/modals/GameOverModal.vue';
import NewGameConfirm from '../components/modals/NewGameConfirm.vue';
import ExitConfirmModal from '../components/modals/ExitConfirmModal.vue';
import MobileControlsSheet from '../components/game/MobileControlsSheet.vue';

useKeyboard();

// 移动端 H5 判定：视口宽度 < 1024px（与 Tailwind lg 断点一致）
const isMobile = useMediaQuery('(max-width: 1023px)');

const gameStore = useGameStore();
const uiStore = useUIStore();
const {
  handlePlaceStone: placeStoneLocal,
  handleUndo,
  handlePass: passLocal,
  handleResign: resignLocal,
  handleNewGame,
  handleBoardSizeChange,
  confirmNewGame,
  cancelNewGame,
  handleStartSimulation,
  handleEndSimulation,
  handleApplySimulation,
} = useGame();
const online = useOnlineGameStore();
// 拆出顶层 ref 供模板直接响应式读取（Pinia store 属性为值，需 storeToRefs 保留响应性；
// 模板中会自动解包，脚本内沿用 .value 写法）
const {
  phase: onlinePhase,
  connectionState: onlineConnection,
  resultText: onlineResultText,
  // 当前房间是否已有对手（等待态文案据此区分「等待对手加入」与「等待开局」）
  hasGuest: onlineHasGuest,
} = storeToRefs(online);

// 是否可操作：以服务端状态为准，必须处于 playing 且首帧快照已到达（连接 open）
const canOperate = computed(
  () => onlinePhase.value === 'playing' && onlineConnection.value === 'open',
);

// 联机对局进行中：退出会由服务端判负，需要弹窗二次确认并强调后果
const isOnlinePlaying = computed(
  () => gameStore.playMode === 'online' && onlinePhase.value === 'playing',
);

// 传给操作面板的「对局进行中」标记：联机看服务端阶段，单机沿用本地终局标记
const isPlayingForControls = computed(() =>
  gameStore.playMode === 'online' ? canOperate.value : !gameStore.gameState.isGameOver,
);

/**
 * 传给操作面板的「对局已结束」标记。
 * 联机模式下本地引擎的 isGameOver 永不置位，必须以服务端阶段（finished/aborted）为准，
 * 否则终局时 isPlaying 与 isGameOver 同时为假，「保存棋局」按钮不会出现。
 */
const isGameOverForControls = computed(() =>
  gameStore.playMode === 'online'
    ? onlinePhase.value === 'finished' || onlinePhase.value === 'aborted'
    : gameStore.gameState.isGameOver,
);
const storage = useStorage();
const { isAutoPlaying, togglePlayPause, stopAutoPlay } = useReplay();

const deadStones = ref<Position[]>([]);

// 复盘模式下棋盘显示按手序复原的局面，否则显示实时局面
const displayBoard = computed(() =>
  gameStore.isReplayMode ? gameStore.replayBoardState.board : gameStore.gameState.board,
);

const displayLastMove = computed(() => {
  if (gameStore.isReplayMode) return gameStore.replayBoardState.lastMove;
  const history = gameStore.gameState.moveHistory;
  return history.length > 0 ? (history[history.length - 1]?.position ?? null) : null;
});

const simMoves = computed(() =>
  gameStore.gameState.simulationMoves
    .filter((m) => m.position)
    .map((m) => ({ position: m.position!, step: m.step })),
);

function handleExport(format: 'json' | 'sgf') {
  if (format === 'json') {
    storage.downloadJSON();
  } else {
    storage.downloadSGF();
  }
}

// 联机桥接：本地落子成功后上报服务器；上报失败回滚本地棋子避免与远端分叉
async function handlePlaceStone(pos: Position) {
  // 联机守卫：连接未就绪或非对局阶段时不允许落子，避免与服务端状态分叉后收到 409
  if (gameStore.playMode === 'online' && !canOperate.value) {
    uiStore.toast(
      onlineConnection.value !== 'open' ? '连接建立中，请稍候' : '当前不能操作',
      'info',
    );
    return;
  }

  const ok = placeStoneLocal(pos);
  if (!ok || gameStore.playMode !== 'online') return;

  try {
    await online.sendMove(pos.x, pos.y);
    // 落子成交后轮到对手，进入等待态
    gameStore.isThinking = true;
  } catch (error) {
    // 服务器拒绝（未轮到/非法/房间非对局中）：回滚本地落子，保持与服务器一致
    gameStore.undo();
    gameStore.onlineLastStep = gameStore.gameState.moveHistory.length;
    uiStore.toast(error instanceof Error ? error.message : '落子上报失败', 'error');
  }
}

// 联机桥接：本地停手成功后上报服务器
async function handlePass() {
  // 联机守卫：连接未就绪或非对局阶段时不允许停手
  if (gameStore.playMode === 'online' && !canOperate.value) {
    uiStore.toast(
      onlineConnection.value !== 'open' ? '连接建立中，请稍候' : '当前不能操作',
      'info',
    );
    return;
  }

  const ok = passLocal();
  if (!ok || gameStore.playMode !== 'online') return;

  try {
    await online.sendPass();
    gameStore.isThinking = true;
  } catch (error) {
    gameStore.undo();
    gameStore.onlineLastStep = gameStore.gameState.moveHistory.length;
    uiStore.toast(error instanceof Error ? error.message : '停手上报失败', 'error');
  }
}

// 联机桥接：认输仅上报服务器，由服务端 game_end 统一提示终局
async function handleResign() {
  if (gameStore.playMode === 'online') {
    // 联机守卫：连接未就绪或非对局阶段时不允许认输
    if (!canOperate.value) {
      uiStore.toast(
        onlineConnection.value !== 'open' ? '连接建立中，请稍候' : '当前不能操作',
        'info',
      );
      return;
    }
    try {
      await online.sendResign();
      gameStore.isThinking = true;
    } catch (error) {
      uiStore.toast(error instanceof Error ? error.message : '认输上报失败', 'error');
    }
    return;
  }
  resignLocal();
}

// 移动端底部操作面板：以下操作触发后自动关闭抽屉
function handleMobileNewGame() {
  uiStore.showMobileControls = false;
  handleNewGame();
}

function handleMobileResign() {
  uiStore.showMobileControls = false;
  handleResign();
}

function handleMobileSave() {
  uiStore.showMobileControls = false;
  uiStore.showSaveModal = true;
}

function handleMobileStartSimulation() {
  uiStore.showMobileControls = false;
  handleStartSimulation();
}

function handleMobileEndSimulation() {
  uiStore.showMobileControls = false;
  handleEndSimulation();
}

function handleMobileApplySimulation() {
  uiStore.showMobileControls = false;
  handleApplySimulation();
}

function handleMarkDeadStone(pos: Position) {
  const idx = deadStones.value.findIndex((d) => d.x === pos.x && d.y === pos.y);
  if (idx >= 0) {
    deadStones.value.splice(idx, 1);
  } else {
    deadStones.value.push(pos);
  }
}

function confirmDeadStones() {
  gameStore.markDeadStones(deadStones.value);
  uiStore.showDeadStoneMarker = false;
  deadStones.value = [];

  gameStore.goGame.resign();
  gameStore.goGame.getState();
  uiStore.showGameOverModal = true;
}

const router = useRouter();

/**
 * 返回首页入口：按对局阶段区分语义
 * - 联机 playing：弹确认框（确认后服务端判负）
 * - 联机 waiting / finished / aborted：直接回首页，不弹窗也不主动离房（等待房间需保留）
 * - 单机：沿用「进度将清空」确认
 */
function handleExitClick() {
  if (gameStore.playMode === 'online') {
    if (onlinePhase.value === 'playing') {
      uiStore.showExitConfirm = true;
    } else {
      router.push('/');
    }
    return;
  }
  uiStore.showExitConfirm = true;
}

function handleNewGameAfterOver() {
  uiStore.showGameOverModal = false;
  gameStore.reset();
}

function handleReplayAfterOver() {
  uiStore.showGameOverModal = false;
  gameStore.startReplay();
}

function exitReplay() {
  stopAutoPlay();
  gameStore.exitReplay();
}

function handleExitConfirm() {
  uiStore.showExitConfirm = false;
  if (gameStore.playMode === 'online') {
    // 联机离房与状态清理统一交给 onUnmounted：此处不能先 endOnlineGame/reset，
    // 否则卸载时已判断不出联机状态，无法区分 waiting(detach) 与 playing(destroy→判负)
    router.push('/');
    return;
  }
  gameStore.reset();
  router.push('/');
}

// 进入联机对局页：存在房间 id 时建立连接（快照重放 + 订阅实时事件）
onMounted(() => {
  if (gameStore.playMode === 'online' && online.activeRoomId) {
    online.connectFromSnapshot(online.activeRoomId).catch((error) => {
      uiStore.toast(error instanceof Error ? error.message : '连接联机对局失败', 'error');
    });
  }
});

/**
 * 对局页内切房：全局等待浮框在 /game 页面进入房间时不重复导航（router.push 到当前路由
 * 不会触发重新挂载，onMounted 也就不会执行），改由这里监听 activeRoomId 变化后建连。
 * 与 onMounted 的重复调用由 store 的幂等判断兜住，无需额外标记。
 */
watch(
  () => online.activeRoomId,
  (id) => {
    if (id && gameStore.playMode === 'online') {
      online.connectFromSnapshot(id).catch((error) => {
        uiStore.toast(error instanceof Error ? error.message : '连接联机对局失败', 'error');
      });
    }
  },
);

// 离开页面时按阶段清理联机连接（覆盖浏览器返回等未走退出弹窗的路径）
onUnmounted(() => {
  // 非联机（含已 reset 的单机）无需处理
  if (gameStore.playMode !== 'online') return;
  // 等待中离开：只断连退订，保留房间，让全局等待浮框继续展示
  if (onlinePhase.value === 'waiting') {
    online.detach();
    return;
  }
  // 对局中/已终局：销毁连接并清理状态（playing 离开由服务端判负；
  // 终局阶段 store 的 destroy 不会再发送离房请求）
  online.destroy();
});
</script>

<template>
  <div class="flex flex-col min-h-screen">
    <!-- Top Bar -->
    <header class="bg-white shadow-sm border-b border-gray-200 px-4 py-3">
      <div class="flex items-center justify-between">
        <div class="flex items-center gap-3">
          <button
            class="text-sm text-gray-500 hover:text-gray-700 transition-colors font-medium"
            @click="handleExitClick"
          >
            ← 返回首页
          </button>
        </div>
        <div class="flex items-center gap-4">
          <BoardSizeSelector
            v-if="gameStore.playMode !== 'online'"
            :model-value="uiStore.selectedBoardSize"
            @change="handleBoardSizeChange"
          />
          <span
            v-if="
              gameStore.playMode === 'online' &&
              onlinePhase === 'playing' &&
              onlineConnection === 'open'
            "
            class="px-2 py-1 text-xs font-medium rounded bg-sky-100 text-sky-700"
          >
            {{ gameStore.isThinking ? '等待对手落子' : '轮到你落子' }}
          </span>
          <!-- 联机状态徽章：完全以服务端 phase 与连接状态为准 -->
          <span
            v-if="gameStore.playMode === 'online'"
            class="px-2 py-1 text-xs font-medium rounded"
            :class="
              onlinePhase === 'finished' || onlinePhase === 'aborted'
                ? 'bg-red-100 text-red-700'
                : 'bg-green-100 text-green-700'
            "
          >
            {{
              onlineConnection === 'connecting'
                ? '连接中…'
                : onlinePhase === 'waiting'
                  ? onlineHasGuest
                    ? '对手已加入，等待开始棋局'
                    : '等待对手加入'
                  : onlinePhase === 'finished' || onlinePhase === 'aborted'
                    ? '已结束'
                    : '进行中'
            }}
          </span>
          <span
            v-else
            class="px-2 py-1 text-xs font-medium rounded"
            :class="{
              'bg-violet-100 text-violet-700': gameStore.isReplayMode,
              'bg-green-100 text-green-700':
                !gameStore.isReplayMode &&
                !gameStore.gameState.isGameOver &&
                !gameStore.gameState.isSimulationMode,
              'bg-red-100 text-red-700': !gameStore.isReplayMode && gameStore.gameState.isGameOver,
              'bg-blue-100 text-blue-700':
                !gameStore.isReplayMode && gameStore.gameState.isSimulationMode,
            }"
          >
            {{
              gameStore.isReplayMode
                ? '复盘中'
                : gameStore.gameState.isGameOver
                  ? '已结束'
                  : gameStore.gameState.isSimulationMode
                    ? '模拟中'
                    : '进行中'
            }}
          </span>
          <button
            v-if="isMobile && !gameStore.isReplayMode"
            class="p-2 text-gray-600 transition-colors hover:text-gray-800"
            aria-label="打开操作菜单"
            @click="uiStore.showMobileControls = true"
          >
            <svg
              xmlns="http://www.w3.org/2000/svg"
              class="h-6 w-6"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              stroke-width="2"
            >
              <path stroke-linecap="round" stroke-linejoin="round" d="M4 6h16M4 12h16M4 18h16" />
            </svg>
          </button>
        </div>
      </div>
    </header>

    <!-- Main Content -->
    <main class="flex-1 w-full p-4">
      <div class="flex flex-col lg:flex-row gap-4">
        <!-- Board -->
        <div class="flex-1 min-w-0 flex flex-col items-center gap-3">
          <GoBoard
            :board-size="gameStore.gameState.boardSize"
            :board-state="displayBoard"
            :last-move="displayLastMove"
            :simulation-moves="simMoves"
            :dead-stones="deadStones"
            :disabled="
              (gameStore.gameState.isGameOver && !uiStore.showDeadStoneMarker) ||
              gameStore.isReplayMode ||
              (gameStore.playMode === 'online' && (!gameStore.isMyTurn || gameStore.isThinking)) ||
              (gameStore.playMode === 'online' && !canOperate)
            "
            :mark-mode="uiStore.showDeadStoneMarker"
            :current-player="gameStore.gameState.currentPlayer"
            @place-stone="handlePlaceStone"
            @mark-dead-stone="handleMarkDeadStone"
          />
          <ReplayControls
            v-if="gameStore.isReplayMode"
            :current="gameStore.replayIndex"
            :total="gameStore.replayMoves.length"
            :is-playing="isAutoPlaying"
            @step-change="gameStore.setReplayStep"
            @back="gameStore.replayStepBack"
            @forward="gameStore.replayStepForward"
            @play-pause="togglePlayPause"
            @exit="exitReplay"
          />
        </div>

        <!-- Sidebar -->
        <aside v-if="!gameStore.isReplayMode" class="w-full lg:w-[260px] shrink-0 space-y-4">
          <!-- 联机终局结果条：以服务端 result 文案展示，避免本地状态与实际不一致 -->
          <div
            v-if="
              gameStore.playMode === 'online' &&
              (onlinePhase === 'finished' || onlinePhase === 'aborted') &&
              onlineResultText
            "
            class="bg-white rounded-lg shadow px-4 py-3 text-sm font-medium text-gray-800"
          >
            对局结束：{{ onlineResultText }}
          </div>
          <div class="relative">
            <GameInfo
              :territory="gameStore.gameState.territory"
              :current-player="gameStore.gameState.currentPlayer"
              :step-count="gameStore.gameState.moveHistory.length"
              :is-game-over="gameStore.gameState.isGameOver"
              :is-simulation-mode="gameStore.gameState.isSimulationMode"
              :winner="gameStore.gameState.winner"
            />

            <button
              v-if="gameStore.gameState.isSimulationMode && simMoves.length > 0"
              class="icon-btn-round"
              title="模拟历史"
              @click="uiStore.showSimHistory = !uiStore.showSimHistory"
            >
              {{ uiStore.showSimHistory ? '✕' : '📜' }}
            </button>

            <div
              v-if="
                uiStore.showSimHistory &&
                gameStore.gameState.isSimulationMode &&
                simMoves.length > 0
              "
              class="absolute top-10 right-0 w-64 bg-white rounded-lg shadow-2xl border border-gray-200 p-4 z-50"
            >
              <div class="flex items-center justify-between mb-2">
                <h3 class="font-bold text-sm text-gray-800">模拟历史</h3>
                <button
                  class="text-gray-400 hover:text-gray-600 text-sm leading-none"
                  @click="uiStore.showSimHistory = false"
                >
                  ✕
                </button>
              </div>
              <div class="max-h-60 overflow-y-auto space-y-1">
                <div
                  v-for="move in simMoves"
                  :key="move.step"
                  class="text-xs text-gray-600 flex items-center gap-2 py-0.5"
                >
                  <span class="font-mono w-6 text-gray-400">#{{ move.step }}</span>
                  <span
                    class="w-2 h-2 rounded-full shrink-0"
                    :class="
                      move.step % 2 === 1
                        ? 'bg-stone-black'
                        : 'bg-stone-white border border-gray-300'
                    "
                  />
                  <span>({{ move.position.x }}, {{ move.position.y }})</span>
                </div>
              </div>
            </div>
          </div>
          <div v-if="uiStore.showDeadStoneMarker" class="bg-white rounded-lg shadow p-4 space-y-2">
            <h3 class="font-bold text-gray-800">标记死棋</h3>
            <p class="text-xs text-gray-500">点击棋盘上的棋子标记为死棋</p>
            <button class="btn-danger" @click="confirmDeadStones">确认标记，计算终局目数</button>
            <button
              class="btn-secondary"
              @click="
                uiStore.showDeadStoneMarker = false;
                deadStones = [];
              "
            >
              取消
            </button>
          </div>

          <GameControls
            v-if="!isMobile"
            :can-undo="gameStore.playMode !== 'online' && gameStore.canUndo()"
            :is-playing="isPlayingForControls"
            :online="gameStore.playMode === 'online'"
            :is-simulation="gameStore.gameState.isSimulationMode"
            :is-game-over="isGameOverForControls"
            @new-game="handleNewGame"
            @undo="handleUndo"
            @pass="handlePass"
            @resign="handleResign"
            @save="uiStore.showSaveModal = true"
            @load="uiStore.showLoadModal = true"
            @export="handleExport"
            @start-simulation="handleStartSimulation"
            @end-simulation="handleEndSimulation"
            @apply-simulation="handleApplySimulation"
          />
        </aside>
      </div>
    </main>

    <!-- Toast Notifications -->
    <div class="fixed inset-x-0 top-16 z-50 flex flex-col items-center gap-2">
      <div
        v-for="toast in uiStore.toasts"
        :key="toast.id"
        class="toast"
        :class="{
          'bg-green-500 text-white': toast.type === 'success',
          'bg-red-500 text-white': toast.type === 'error',
          'bg-yellow-500 text-white': toast.type === 'warning',
          'bg-blue-500 text-white': toast.type === 'info',
        }"
        @click="uiStore.dismissToast(toast.id)"
      >
        {{ toast.message }}
      </div>
    </div>

    <!-- Modals -->
    <SaveGameModal
      v-if="uiStore.showSaveModal"
      @close="uiStore.showSaveModal = false"
      @save="
        (name, note) => {
          storage.saveCurrentGame(name, note);
          uiStore.showSaveModal = false;
        }
      "
    />

    <LoadGameModal
      v-if="uiStore.showLoadModal"
      :storage="storage"
      @close="uiStore.showLoadModal = false"
    />

    <GameOverModal
      v-if="uiStore.showGameOverModal"
      :territory="gameStore.gameState.territory"
      :winner="gameStore.gameState.winner"
      @new-game="handleNewGameAfterOver"
      @replay="handleReplayAfterOver"
      @close="uiStore.showGameOverModal = false"
    />

    <NewGameConfirm
      v-if="uiStore.showNewGameConfirm"
      @confirm="confirmNewGame"
      @cancel="cancelNewGame"
    />

    <!-- 联机对局中退出会判负，使用专门的标题与说明；其他情况沿用组件默认文案 -->
    <ExitConfirmModal
      v-if="uiStore.showExitConfirm"
      :title="isOnlinePlaying ? '退出联机对局' : undefined"
      :message="
        isOnlinePlaying ? '当前正在联机对局中，退出将判负（对手获胜），确认退出？' : undefined
      "
      :confirm-text="isOnlinePlaying ? '确认退出' : undefined"
      @close="uiStore.showExitConfirm = false"
      @confirm="handleExitConfirm"
    />

    <MobileControlsSheet
      v-if="isMobile && !gameStore.isReplayMode"
      :open="uiStore.showMobileControls"
      :can-undo="gameStore.playMode !== 'online' && gameStore.canUndo()"
      :is-playing="isPlayingForControls"
      :online="gameStore.playMode === 'online'"
      :is-simulation="gameStore.gameState.isSimulationMode"
      :is-game-over="isGameOverForControls"
      @close="uiStore.showMobileControls = false"
      @new-game="handleMobileNewGame"
      @undo="handleUndo"
      @pass="handlePass"
      @resign="handleMobileResign"
      @save="handleMobileSave"
      @export="handleExport"
      @start-simulation="handleMobileStartSimulation"
      @end-simulation="handleMobileEndSimulation"
      @apply-simulation="handleMobileApplySimulation"
    />
  </div>
</template>

<style scoped>
.icon-btn-round {
  @apply absolute -top-1 -right-1 w-8 h-8 bg-purple-500 text-white rounded-full
    shadow-lg hover:bg-purple-600 transition-colors flex items-center
    justify-center text-sm font-bold z-40;
}
.btn-danger {
  @apply w-full px-4 py-2 bg-accent-red text-white rounded-md
    hover:opacity-90 transition-opacity text-sm font-medium;
}
.btn-secondary {
  @apply w-full px-4 py-2 bg-gray-200 text-gray-700 rounded-md
    hover:bg-gray-300 transition-colors text-sm;
}
.toast {
  @apply px-4 py-2 rounded-lg shadow-lg text-sm font-medium
    cursor-pointer transition-all;
}
</style>
