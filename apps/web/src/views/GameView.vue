<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted, watch } from 'vue';
import { storeToRefs } from 'pinia';
import { useRoute, useRouter } from 'vue-router';
import { GoBoard, GameInfo, BoardSizeSelector, GameControls, ReplayControls } from '@go-game/ui';
import { BoardSize, StoneColor } from '@go-game/core';
import { useGameStore } from '../stores/gameStore';
import { useUIStore } from '../stores/uiStore';
import { useOnlineGameStore } from '../stores/onlineGameStore';
import type { RoomInfo } from '../stores/onlineGameStore';
import { useAuthStore } from '../stores/authStore';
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
import MobileChatSheet from '../components/game/MobileChatSheet.vue';
import OnlineMembersCard from '../components/game/OnlineMembersCard.vue';
import ChatPanel from '../components/game/ChatPanel.vue';
import BaseModal from '../components/BaseModal.vue';

useKeyboard();

// 移动端 H5 判定：视口宽度 < 1024px（与 Tailwind lg 断点一致）
const isMobile = useMediaQuery('(max-width: 1023px)');

const gameStore = useGameStore();
const uiStore = useUIStore();
const authStore = useAuthStore();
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
  // 对局成员列表（由 onlineGameStore 根据快照/加入/离开事件维护）
  players: onlinePlayers,
  // 房主解散房间的提示文案（非空即渲染解散弹窗）
  roomClosedMessage: onlineRoomClosedMessage,
  // 当前用户是否为房主（决定退出策略与「再来一局/开始棋局」按钮可见性）
  isHost: onlineIsHost,
  // 访客是否已准备（房主「开始棋局」的可用条件；访客侧据此切换「准备/已准备」）
  isGuestReady: onlineIsGuestReady,
  // 再来一局邀请发起者 id（null 表示无待处理邀请，用于终局面板三态渲染）
  rematchRequestedBy: onlineRematchRequestedBy,
  // 当前房间行（终局「再来一局」按钮展示棋盘规格用）
  roomInfo: onlineRoomInfo,
  // 聊天流（用户消息 + 系统播报），由 store 按事件维护
  chatMessages: onlineChatMessages,
} = storeToRefs(online);

// 各请求独立的提交中标记：请求期间禁用对应按钮，防止重复提交
const readyLoading = ref(false);
const startLoading = ref(false);
const rematchLoading = ref(false);
const rematchAcceptLoading = ref(false);
const rematchDeclineLoading = ref(false);

// 当前用户 id：用于判定再来一局邀请归属（自己发起 / 对方发起）
const currentUserId = computed(() => authStore.user?.id);

// 邀请是否由自己发起：终局面板显示「已发送邀请，等待对方同意」
const isRematchSentByMe = computed(
  () =>
    onlineRematchRequestedBy.value !== null &&
    onlineRematchRequestedBy.value === currentUserId.value,
);

// 邀请是否来自对方：终局面板显示「对方邀请再来一局」+「同意/拒绝」
const isRematchSentByOpponent = computed(
  () =>
    onlineRematchRequestedBy.value !== null &&
    onlineRematchRequestedBy.value !== currentUserId.value,
);

// 对手成员（成员列表中排除自己）：用于判断对手是否已离线
const onlineOpponent = computed(() =>
  onlinePlayers.value.find((player) => player.id !== currentUserId.value),
);

// 对手是否已离线：仅当成员记录明确为 false 时视为离线，缺失记录不提前禁用按钮
const isOpponentOffline = computed(() => onlineOpponent.value?.online === false);

// 当前待处理的再来一局邀请是否要求黑白互换：决定邀请双方看到的文案与提示
const isRematchSwapRequested = computed(() => onlineRoomInfo.value?.rematch_swap_colors === true);

// 移动端聊天弹层是否展开（竖屏通过顶栏聊天图标唤起）
const chatSheetOpen = ref(false);
// 聊天未读红点：仅在弹层收起且收到「对方发言」时点亮，打开弹层即清除
const chatUnread = ref(false);

watch(
  () => onlineChatMessages.value.length,
  (length, previous) => {
    if (length <= (previous ?? 0)) return;
    const latest = onlineChatMessages.value[length - 1];
    // 系统播报与自己发出的消息不需要红点，只有对方发言才提示
    if (chatSheetOpen.value || !latest || latest.kind !== 'user') return;
    if (latest.userId === currentUserId.value) return;
    chatUnread.value = true;
  },
);

/** 打开移动端聊天弹层：进入即视为已读，清除红点 */
function openChatSheet() {
  chatSheetOpen.value = true;
  chatUnread.value = false;
}

// 房主已离线且当前用户是访客：无法发起邀请，只能返回大厅
const isHostGoneForGuest = computed(() => !onlineIsHost.value && isOpponentOffline.value);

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
const route = useRoute();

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

/**
 * 终局后发起再来一局邀请（房主/访客均可）。
 * @param swapColors 是否要求下一局黑白互换；随邀请一起上报，由对方同意后生效
 * 对手离线时房主该动作会退化为「重新开放房间」，此时换边无意义，固定传 false。
 */
async function handleRematch(swapColors = false) {
  if (rematchLoading.value) return;
  rematchLoading.value = true;
  try {
    await online.requestRematch(swapColors);
  } catch (error) {
    uiStore.toast(error instanceof Error ? error.message : '发起再来一局失败', 'error');
  } finally {
    rematchLoading.value = false;
  }
}

/** 访客点击「准备」：成功后由服务端 player_ready / game_started 事件驱动界面 */
async function handleReady() {
  if (readyLoading.value) return;
  readyLoading.value = true;
  try {
    await online.ready();
  } catch (error) {
    uiStore.toast(error instanceof Error ? error.message : '准备失败', 'error');
  } finally {
    readyLoading.value = false;
  }
}

/** 同意对方的再来一局邀请：成功后由服务端 rematch + game_started 事件清盘并进入新局 */
async function handleAcceptRematch() {
  if (rematchAcceptLoading.value) return;
  rematchAcceptLoading.value = true;
  try {
    await online.acceptRematch();
  } catch (error) {
    uiStore.toast(error instanceof Error ? error.message : '同意再来一局失败', 'error');
  } finally {
    rematchAcceptLoading.value = false;
  }
}

/** 拒绝对方的再来一局邀请：成功后双方停留在终局面板，可再次发起 */
async function handleDeclineRematch() {
  if (rematchDeclineLoading.value) return;
  rematchDeclineLoading.value = true;
  try {
    await online.declineRematch();
  } catch (error) {
    uiStore.toast(error instanceof Error ? error.message : '拒绝再来一局失败', 'error');
  } finally {
    rematchDeclineLoading.value = false;
  }
}

/**
 * 发送聊天消息：请求失败（429 节流 / 400 长度 / 403 非参与者）时以服务端文案提示。
 * 成功后不做本地回显，消息由服务端 chat 广播统一追加。
 */
async function handleSendChat(text: string) {
  try {
    await online.sendChat(text);
  } catch (error) {
    uiStore.toast(error instanceof Error ? error.message : '发送失败', 'error');
  }
}

/** 等待阶段房主开始棋局：成功后由服务端 game_started 驱动进入 playing */
async function handleStartGame() {
  if (startLoading.value) return;
  startLoading.value = true;
  try {
    await online.startGame();
  } catch (error) {
    uiStore.toast(error instanceof Error ? error.message : '开始棋局失败', 'error');
  } finally {
    startLoading.value = false;
  }
}

/** 房主解散房间弹窗「确定」：清空提示、退出联机态并回大厅 */
function handleRoomClosedConfirm() {
  online.dismissRoomClosed();
  gameStore.endOnlineGame();
  // 房间已被服务端删除，主动销毁连接以停止 WS 自动重连与事件订阅；
  // 此时 phase 为 aborted，destroy 不会再发送 /leave
  online.destroy();
  router.replace('/rooms');
}

/**
 * 数据库 board_size（9/13/19）转 core BoardSize 枚举。
 * 未知值（历史脏数据）按 19 路兜底，避免引擎拿到非法规格无法建盘。
 */
function toBoardSize(size: number): BoardSize {
  if (size === BoardSize.Small) return BoardSize.Small;
  if (size === BoardSize.Medium) return BoardSize.Medium;
  return BoardSize.Large;
}

/**
 * 刷新后按 URL 中的房间 id 恢复联机对局：
 * 拉取房间行 → 校验是否可恢复 → 推导执子颜色并重置棋盘 → 建连（快照重放）。
 * 房间不存在/已终局时提示并退回大厅，避免停留在无法操作的棋盘上。
 */
async function restoreOnlineRoom(roomId: string): Promise<void> {
  // 刷新后内存中的用户信息为空，需先拉取登录态才能判定房主身份与执子颜色
  if (!authStore.user) await authStore.fetchMe();
  // 未登录时无法确定房主身份与执子颜色，直接回大厅避免以错误颜色进入对局
  if (!authStore.user) {
    uiStore.toast('请先登录后再进入对局', 'warning');
    router.replace('/rooms');
    return;
  }
  try {
    const res = await fetch(`/api/rooms/${roomId}`, { credentials: 'include' });
    if (!res.ok) {
      uiStore.toast('房间不存在或已解散', 'warning');
      router.replace('/rooms');
      return;
    }
    const body = (await res.json().catch(() => ({}))) as { room?: RoomInfo };
    const room = body.room;
    if (!room) {
      uiStore.toast('房间不存在或已解散', 'warning');
      router.replace('/rooms');
      return;
    }
    // 已终局的房间无法继续对局：直接回大厅，不恢复棋盘
    if (room.status === 'finished' || room.status === 'aborted') {
      uiStore.toast('对局已结束', 'info');
      router.replace('/rooms');
      return;
    }
    // 推导本方执子颜色：房主沿用 host_color，访客取相反色
    const hostColor = room.host_color === 'white' ? StoneColor.White : StoneColor.Black;
    const myColor =
      room.host_id === authStore.user?.id
        ? hostColor
        : hostColor === StoneColor.Black
          ? StoneColor.White
          : StoneColor.Black;
    gameStore.startOnlineGame({ color: myColor, boardSize: toBoardSize(room.board_size) });
    online.setRoomId(room.id);
    await online.connectFromSnapshot(room.id);
  } catch (error) {
    // 恢复失败只做本地清理（detach 不发离房请求，避免把房主仍在等待的房间误删除），
    // 否则卸载时按 waiting 分支处理可能向服务端误发 /leave
    online.detach();
    uiStore.toast(error instanceof Error ? error.message : '恢复联机对局失败', 'error');
    router.replace('/rooms');
  }
}

// 进入联机对局页：已有房间 id 时直接建连；刷新场景则按 URL 上的房间 id 恢复
onMounted(async () => {
  if (gameStore.playMode === 'online' && online.activeRoomId) {
    online.connectFromSnapshot(online.activeRoomId).catch((error) => {
      uiStore.toast(error instanceof Error ? error.message : '连接联机对局失败', 'error');
    });
    return;
  }
  // 刷新后 store 状态丢失，仅剩 URL 查询参数：无房间 id 时按单机页面处理
  const queryRoom = route.query.room;
  const roomId = typeof queryRoom === 'string' ? queryRoom : '';
  if (!roomId) return;
  await restoreOnlineRoom(roomId);
});

/**
 * 对局页内切房：全局等待浮框在 /game 页面进入房间时不重复导航（router.push 到当前路由
 * 不会触发重新挂载，onMounted 也就不会执行），改由这里监听 activeRoomId 变化后建连。
 * 与 onMounted 的重复调用由 store 的幂等判断兜住，无需额外标记。
 */
watch(
  () => online.activeRoomId,
  (id) => {
    if (!id || gameStore.playMode !== 'online') return;
    // 刷新恢复路径会先显式建连，随后 activeRoomId 变化再触发本监听：
    // 连接中/已连接时跳过，避免对同一房间重复 connect 并重置连接状态
    if (online.connectionState === 'connecting' || online.connectionState === 'open') return;
    online.connectFromSnapshot(id).catch((error) => {
      uiStore.toast(error instanceof Error ? error.message : '连接联机对局失败', 'error');
    });
  },
);

// 离开页面时按阶段清理联机连接（覆盖浏览器返回等未走退出弹窗的路径）
onUnmounted(() => {
  // 非联机（含已 reset 的单机）无需处理
  if (gameStore.playMode !== 'online') return;
  // 等待中离开：房主只断连退订、保留房间（全局等待浮框继续展示）；
  // 访客必须真正离房（destroy→POST /leave），释放座位，否则房主会残留一个幽灵对手
  if (onlinePhase.value === 'waiting') {
    if (onlineIsHost.value) online.detach();
    else online.destroy();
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
          <!-- 聊天入口（竖屏）：位于操作菜单按钮左侧；有对方发言且未查看时右上角显示红点 -->
          <button
            v-if="isMobile && gameStore.playMode === 'online' && !gameStore.isReplayMode"
            class="relative p-2 text-gray-600 transition-colors hover:text-gray-800"
            aria-label="打开对局聊天"
            @click="openChatSheet"
          >
            <svg
              xmlns="http://www.w3.org/2000/svg"
              class="h-6 w-6"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              stroke-width="2"
            >
              <path
                stroke-linecap="round"
                stroke-linejoin="round"
                d="M8 10h8M8 14h5m-9 6V6a2 2 0 012-2h12a2 2 0 012 2v9a2 2 0 01-2 2H8l-4 4z"
              />
            </svg>
            <span
              v-if="chatUnread"
              class="absolute top-1 right-1 h-2 w-2 rounded-full bg-red-500"
            />
          </button>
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
        <!-- 宽屏左侧栏：利用棋盘左侧空白，承载成员列表与聊天（xl 以下不渲染） -->
        <aside
          v-if="gameStore.playMode === 'online' && !gameStore.isReplayMode"
          class="hidden xl:flex w-[280px] shrink-0 flex-col gap-4"
        >
          <OnlineMembersCard :players="onlinePlayers" :phase="onlinePhase" />
          <ChatPanel
            :messages="onlineChatMessages"
            :my-user-id="currentUserId"
            :disabled="onlineConnection !== 'open'"
            @send="handleSendChat"
          />
        </aside>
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
          <!-- 终局操作：双向再来一局邀请；房间已解散时不展示 -->
          <div
            v-if="
              gameStore.playMode === 'online' &&
              (onlinePhase === 'finished' || onlinePhase === 'aborted') &&
              !onlineRoomClosedMessage
            "
            class="bg-white rounded-lg shadow px-4 py-3 text-sm space-y-2"
          >
            <!-- 有邀请待处理：按邀请归属展示 -->
            <template v-if="onlineRematchRequestedBy !== null">
              <!-- 自己发起：等待对方同意，不可重复提交 -->
              <button v-if="isRematchSentByMe" class="btn-primary" disabled>
                {{
                  isRematchSwapRequested
                    ? '已发送邀请（下一局黑白互换），等待对方同意'
                    : '已发送邀请，等待对方同意'
                }}
              </button>
              <!-- 对方发起：内联「同意 / 拒绝」，换边诉求需在同意前让用户看到 -->
              <template v-else-if="isRematchSentByOpponent">
                <p class="text-center text-gray-700 font-medium">
                  {{ isRematchSwapRequested ? '对方邀请再来一局（黑白互换）' : '对方邀请再来一局' }}
                </p>
                <div class="flex gap-2">
                  <button
                    class="btn-primary flex-1"
                    :disabled="rematchAcceptLoading || rematchDeclineLoading"
                    @click="handleAcceptRematch"
                  >
                    {{ rematchAcceptLoading ? '同意中…' : '同意' }}
                  </button>
                  <button
                    class="btn-secondary flex-1"
                    :disabled="rematchAcceptLoading || rematchDeclineLoading"
                    @click="handleDeclineRematch"
                  >
                    {{ rematchDeclineLoading ? '拒绝中…' : '拒绝' }}
                  </button>
                </div>
              </template>
            </template>
            <!-- 无邀请：房主与访客均可发起 -->
            <template v-else>
              <!-- 房主已离开：访客无法邀请，只能返回大厅 -->
              <template v-if="isHostGoneForGuest">
                <button class="btn-primary" disabled>再来一局</button>
                <p class="text-center text-xs text-gray-400">房主已离开，请返回大厅</p>
              </template>
              <!-- 对手离线时房主动作退化为「重新开放房间」；此刻没有对手可同意，故不提供换边 -->
              <button
                v-else-if="onlineIsHost && isOpponentOffline"
                class="btn-primary"
                :disabled="rematchLoading"
                @click="handleRematch(false)"
              >
                {{ rematchLoading ? '发起中…' : '重新开放房间（等待新对手）' }}
              </button>
              <!-- 双方在线：可选本局是否交换黑白，选择结果随邀请发给对方，同意后生效 -->
              <template v-else>
                <button
                  class="btn-primary"
                  :disabled="rematchLoading"
                  @click="handleRematch(false)"
                >
                  {{ rematchLoading ? '发起中…' : '再来一局' }}
                </button>
                <button
                  class="btn-secondary"
                  :disabled="rematchLoading"
                  @click="handleRematch(true)"
                >
                  再来一局（黑白互换）
                </button>
              </template>
            </template>
          </div>
          <!-- 等待阶段操作：访客准备、房主开始（双方合意后才开局） -->
          <div
            v-if="gameStore.playMode === 'online' && onlinePhase === 'waiting' && onlineHasGuest"
            class="bg-white rounded-lg shadow px-4 py-3 text-sm"
          >
            <!-- 访客：未准备显示「准备」，准备后等待房主开始 -->
            <template v-if="!onlineIsHost">
              <button
                v-if="!onlineIsGuestReady"
                class="btn-primary"
                :disabled="readyLoading"
                @click="handleReady"
              >
                {{ readyLoading ? '准备中…' : '准备' }}
              </button>
              <p v-else class="text-center text-green-600">已准备，等待房主开始</p>
            </template>
            <!-- 房主：访客准备后才能开始 -->
            <template v-else>
              <button
                class="btn-primary"
                :title="`开始 ${onlineRoomInfo?.board_size ?? 19} 路对局`"
                :disabled="!onlineIsGuestReady || startLoading"
                @click="handleStartGame"
              >
                {{ startLoading ? '开始中…' : '开始棋局' }}
              </button>
              <p v-if="!onlineIsGuestReady" class="mt-2 text-center text-xs text-gray-400">
                等待对手准备
              </p>
            </template>
          </div>
          <!-- 对局成员：xl 以上已移至棋盘左侧栏，此处仅中等及以下屏展示 -->
          <OnlineMembersCard
            v-if="gameStore.playMode === 'online'"
            class="xl:hidden"
            :players="onlinePlayers"
            :phase="onlinePhase"
          />
          <!-- 对局聊天：xl 以上移至棋盘左侧栏；此处仅中等屏（lg）显示，竖屏走顶栏图标 + 底部弹层 -->
          <ChatPanel
            v-if="gameStore.playMode === 'online'"
            class="hidden lg:block xl:hidden"
            :messages="onlineChatMessages"
            :my-user-id="currentUserId"
            :disabled="onlineConnection !== 'open'"
            @send="handleSendChat"
          />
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

    <!-- 房主解散房间提示：不可通过遮罩关闭，只能点「确定」返回大厅 -->
    <BaseModal v-if="onlineRoomClosedMessage" max-width="sm" overlay-close="none">
      <div class="text-center">
        <h3 class="text-lg font-bold text-gray-800 mb-2">房间已解散</h3>
        <p class="text-sm text-gray-600 mb-4">{{ onlineRoomClosedMessage }}</p>
        <button class="btn-primary" @click="handleRoomClosedConfirm">确定</button>
      </div>
    </BaseModal>

    <!-- 竖屏聊天弹层：顶栏图标唤起，输入时面板跟随软键盘上移 -->
    <MobileChatSheet
      v-if="isMobile && gameStore.playMode === 'online' && !gameStore.isReplayMode"
      :open="chatSheetOpen"
      :messages="onlineChatMessages"
      :my-user-id="currentUserId"
      :disabled="onlineConnection !== 'open'"
      @close="chatSheetOpen = false"
      @send="handleSendChat"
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
.btn-primary {
  @apply w-full px-4 py-2 bg-sky-600 text-white rounded-md text-sm font-medium
    hover:bg-sky-700 transition-colors disabled:opacity-50 disabled:cursor-not-allowed;
}
.toast {
  @apply px-4 py-2 rounded-lg shadow-lg text-sm font-medium
    cursor-pointer transition-all;
}
</style>
