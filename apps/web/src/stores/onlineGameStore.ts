/**
 * onlineGameStore —— 联机对战生命周期的唯一状态源
 *
 * readme：
 * - 背景：原 `composables/useOnlineGame.ts` 是普通函数，每次调用都会新建一套
 *   `phase` / `connectionState` / `resultText` / `hasGuest` 的 ref（只有房间 id 是模块级共享），
 *   导致全局等待浮框与对局页各持一份状态：浮框完成「进入房间」后，对局页读到的仍是初始
 *   `connecting`，界面卡在「连接中…」。因此把联机状态上移为 Pinia store，做到全局唯一。
 * - 职责：
 *   1. 持有 WebSocketNetworkService 单例，负责建连（拉取房间快照并重放历史）与销毁；
 *   2. 将服务端 real-time 事件（落子/停手、加入、离开、准备、终局、快照、解散、
 *      再来一局达成/邀请/拒绝）桥接到 gameStore/uiStore；
 *   3. 动作上报（落子/停手/认输/开始棋局/访客准备/再来一局邀请与应答）委托网络层统一走 REST，
 *      WebSocket 仅做服务端 → 客户端推送。
 * - 与旧组合函数的差异：
 *   1. 状态（activeRoomId/phase/connectionState/resultText/hasGuest）由 store 单例持有，所有组件共享；
 *   2. `connectFromSnapshot` 增加幂等判断：同一房间且连接已就绪时直接复用，避免 onMounted 与
 *      对局页 watch 重复建连；
 *   3. `destroy` 收敛离房请求：仅当房间处于 waiting/playing 时发送 `POST /leave`，
 *      终局后（finished/aborted）服务端会返回 403/409，直接跳过并静默忽略。
 * - 设计取舍：
 *   - 联机对局状态以服务端为准：房间阶段（phase）、连接状态（connectionState）与终局文案（resultText）
 *     全部由服务端快照/事件驱动，UI 不再用本地引擎的 isGameOver 判断「进行中/已结束」；
 *   - 快照（首次与重连）统一经 SnapshotReceived 事件重放，靠 onlineLastStep 单调过滤防重，
 *     保证断线期间对手落子不丢失、不重复；
 *   - 本地棋子状态始终是权威的来源，联机仅把「对手动作」通过 applyExternalMove/Pass 叠加到本地，
 *     并以 onlineLastStep 作为重连续传游标。
 */
import { defineStore } from 'pinia';
import { computed, ref } from 'vue';
import { NetworkEventType, WebSocketNetworkService } from '@go-game/network';
import type { ChatMessagePayload, MoveMadePayload, RoomSnapshot } from '@go-game/network';
import { StoneColor } from '@go-game/core';
import type { BoardSize } from '@go-game/core';
import { useGameStore } from './gameStore';
import { useUIStore } from './uiStore';
import { useAuthStore } from './authStore';

/**
 * 服务端 WS 快照中每条落子的实际 wire 形态。
 * 注意：BFF 下发的 moves 是数据库 MoveRow（含 x/y/is_pass），
 * 与 @go-game/network 中 RoomSnapshot.moves 声明的 Move[]（position/capturedStones）不同，
 * 因此此处以 BFF 真实字段为准。
 */
interface SnapshotMoveRow {
  x: number | null;
  y: number | null;
  step: number;
  is_pass?: boolean;
}

/** 服务端 game_end 事件负载（result 为可读文案，如「黑方中盘胜」） */
interface GameEndedPayload {
  result: string;
  winner: string | null;
  reason: string;
}

/** 服务端 player_joined 事件负载（status 用于区分自动开局/手动开局，缺省按旧行为视为已开局） */
interface PlayerJoinedPayload {
  userId?: string;
  status?: string;
  /** 访客昵称（BFF 扩展字段，缺省时前端以「匿名玩家」兜底） */
  username?: string;
  /** 访客执子颜色（BFF 扩展字段） */
  color?: 'black' | 'white';
  /** 该成员是否为房主（重连广播携带，用于成员缺失时按正确角色补齐） */
  isHost?: boolean;
  /**
   * 是否为「连接恢复」而非首次加入。
   * 断线宽限期内重连会收到此标记，前端只刷新在线状态，
   * 不重置准备状态、不切阶段、不重复播报「加入房间」。
   */
  reconnect?: boolean;
}

/** 服务端 player_left 事件负载（userId 用于定位离开的成员） */
interface PlayerLeftPayload {
  userId?: string;
}

/** 服务端 player_ready 事件负载：访客点击「准备」后广播（userId 为准备的一方） */
interface PlayerReadyPayload {
  userId?: string;
}

/** 服务端 rematch_invited 事件负载：再来一局邀请的发起者 */
interface RematchInvitedPayload {
  /** 发起邀请的用户 id（用于区分「自己发起」与「对方发起」） */
  fromUserId?: string;
  /** 发起方选择的「下一局是否黑白互换」 */
  swapColors?: boolean;
}

/** 服务端 rematch_declined 事件负载：拒绝邀请的一方 */
interface RematchDeclinedPayload {
  /** 拒绝邀请的用户 id */
  byUserId?: string;
}

/**
 * 后端房间行（WS snapshot.room 与 GET /api/rooms/:id 的数据库形态）。
 * 仅保留对局页需要的字段：房主判定、棋盘规格、房间状态与房主执子颜色。
 */
export interface RoomInfo {
  /** 房间 id */
  id: string;
  /** 房主用户 id（用于判定当前用户是否为房主） */
  host_id: string;
  /** 访客用户 id；为空表示还没有对手 */
  guest_id: string | null;
  /** 棋盘规格（9/13/19） */
  board_size: number;
  /** 房间状态（waiting/playing/finished/aborted，以服务端为准） */
  status: string;
  /** 房主执子颜色（访客取反） */
  host_color: 'black' | 'white';
  /** 访客是否已准备：房主只有在其为 true 时才能开始对局 */
  guest_ready: boolean;
  /** 再来一局邀请的发起者用户 id；null 表示当前没有待处理邀请 */
  rematch_requested_by: string | null;
  /** 本次邀请是否要求黑白互换（同意后由服务端翻转 host_color） */
  rematch_swap_colors: boolean;
}

/** 服务端 rematch 事件负载：重开后房间所处的阶段 */
interface RematchPayload {
  status?: string;
  /** 是否为「对手离线后房主重新开放房间」：为 true 时需清空访客座位与准备状态 */
  reopened?: boolean;
  /** 换边后的房主执子色；对手离线重新开放房间的分支不携带该字段 */
  hostColor?: 'black' | 'white';
}

/**
 * 对局成员信息（BFF snapshot.players 的元素形态）。
 * 由服务端在 WS 建连时一并下发，前端仅做展示，不作为权威状态改写来源。
 */
export interface PlayerInfo {
  /** 成员用户 id */
  id: string;
  /** 昵称；服务端缺省时前端显示「匿名玩家」 */
  username: string;
  /** 执子颜色 */
  color: 'black' | 'white';
  /** 是否为房主 */
  isHost: boolean;
  /** 当前是否在线（等待阶段离开会直接移除，对局中离开仅置为 false） */
  online: boolean;
}

/** 联机房间阶段（与 BFF RoomRow.status 一致）：以服务端为唯一权威 */
export type RoomPhase = 'waiting' | 'playing' | 'finished' | 'aborted';

/** 系统消息的颜色级别：界面据此用不同颜色与普通聊天消息区分 */
export type ChatLevel = 'info' | 'success' | 'warning' | 'danger';

/**
 * 聊天流中的一条消息。
 * 用户消息来自服务端 chat 广播；系统消息由前端根据既有 WS 事件派生（不额外落库/广播）。
 */
export interface ChatItem {
  /** 本地生成的唯一 id（自增序号 + 时间戳），供 v-for key 使用 */
  id: string;
  /** user = 用户发言；system = 系统事件播报 */
  kind: 'user' | 'system';
  /** 仅 system 使用：决定展示颜色 */
  level?: ChatLevel;
  /** 发言人 id（system 可空） */
  userId?: string;
  /** 发言人昵称（system 可空） */
  username?: string;
  /** 消息正文（系统消息为已拼好的中文文案） */
  text: string;
  /** 时间戳（用户消息为服务端 ISO 时间，系统消息为本地时间） */
  at: string;
}

/** 联机连接阶段：connecting 表示已发起建连但首帧快照尚未到达 */
export type OnlineConnectionState = 'connecting' | 'open' | 'closed';

// WebSocket 服务单例：整个应用复用同一底层连接与事件注册表（非响应式，放在 store 外）
let networkService: WebSocketNetworkService | null = null;

// 是否已订阅事件，避免重复 on 导致事件处理器被多次触发（与单例服务一一对应，放在 store 外）
let subscribed = false;

/** 聊天流最多保留的消息条数，超出丢弃最旧记录，避免长时间对局内存无限增长 */
const CHAT_MAX_MESSAGES = 100;

/** 聊天消息本地自增序号，与时间戳拼成稳定 id（同一毫秒内连发也不会冲突） */
let chatSeq = 0;

/** 获取（惰性创建）WS 服务单例 */
function getService(): WebSocketNetworkService {
  if (!networkService) networkService = new WebSocketNetworkService();
  return networkService;
}

export const useOnlineGameStore = defineStore('onlineGame', () => {
  const gameStore = useGameStore();
  const uiStore = useUIStore();
  const authStore = useAuthStore();

  // 当前对局房间 id：RoomsView/GlobalWaitingBadge 写入，GameView 读取并据此建连
  const activeRoomId = ref('');
  // 当前房间阶段（由服务端快照与实时事件共同维护，是 UI 展示/可操作性的唯一依据）
  const phase = ref<RoomPhase>('waiting');
  // 连接阶段：首帧快照到达前为 connecting，收到快照后为 open，建连失败/销毁后为 closed
  const connectionState = ref<OnlineConnectionState>('connecting');
  // 服务端下发的终局结果文案（如「黑方中盘胜」），仅在 finished/aborted 时展示
  const resultText = ref('');
  // 房间里是否已有对手（访客）：waiting 阶段用于区分「等待对手加入」与「等待房主开始」
  const hasGuest = ref(false);
  // 对局成员列表（快照下发 + 加入/离开事件增量维护），供对局页成员卡片展示
  const players = ref<PlayerInfo[]>([]);
  // 当前房间行（快照下发）：用于判定房主身份、读取棋盘规格与房间状态
  const roomInfo = ref<RoomInfo | null>(null);
  // 房主身份：房间 host_id 与当前登录用户 id 一致；无房间行时恒为 false，
  // 避免 roomInfo 与用户都为空时被误判为房主
  const isHost = computed(
    () => roomInfo.value !== null && roomInfo.value.host_id === authStore.user?.id,
  );
  // 房间被房主解散时的提示文案；非空即表示需要弹窗告知用户并引导回大厅
  const roomClosedMessage = ref<string | null>(null);
  // 访客是否已准备：房主「开始棋局」的可用条件（快照/player_ready 事件共同维护）
  const isGuestReady = computed(() => roomInfo.value?.guest_ready === true);
  // 再来一局邀请的发起者 id；null 表示当前没有待处理邀请
  const rematchRequestedBy = computed(() => roomInfo.value?.rematch_requested_by ?? null);
  // 当前用户是否正被对方邀请再来一局：有邀请且发起者不是自己
  const isRematchInvited = computed(() => {
    const requester = rematchRequestedBy.value;
    return requester !== null && requester !== authStore.user?.id;
  });
  // 聊天流：用户发言与系统播报共用一个数组，按到达顺序展示
  const chatMessages = ref<ChatItem[]>([]);

  /** 追加一条聊天流消息并裁剪到上限（超出丢最旧，界面不再回看更早内容） */
  function pushChat(item: Omit<ChatItem, 'id'>): void {
    chatMessages.value.push({ ...item, id: `${Date.now()}-${chatSeq++}` });
    if (chatMessages.value.length > CHAT_MAX_MESSAGES) {
      chatMessages.value.splice(0, chatMessages.value.length - CHAT_MAX_MESSAGES);
    }
  }

  /** 追加系统消息：level 决定界面颜色（success 绿 / info 蓝 / warning 橙 / danger 红） */
  function pushSystemMessage(text: string, level: ChatLevel): void {
    pushChat({ kind: 'system', level, text, at: new Date().toISOString() });
  }

  /** 按用户 id 取昵称用于系统播报；成员列表缺失时回退「匿名玩家」 */
  function usernameOf(userId?: string): string {
    if (!userId) return '匿名玩家';
    return players.value.find((player) => player.id === userId)?.username ?? '匿名玩家';
  }

  /** 同步本地已消费游标：联机棋盘 moveHistory 长度即全局 step（引擎 step 自 1 连续编号） */
  function syncLastStep(): void {
    gameStore.onlineLastStep = gameStore.gameState.moveHistory.length;
  }

  /**
   * 解析房间快照并重放历史：按 step 顺序应用远端落子/停手，保持 onlineLastStep 单调不回落。
   * 服务端已按 lastStep 过滤增量；此处再做 step 单调过滤，使首次与重连快照可安全重复消费。
   */
  function applySnapshot(snapshot: RoomSnapshot): void {
    const moves = snapshot.moves as unknown as SnapshotMoveRow[];
    for (const move of moves) {
      // 只应用比本地游标更新的手数，防止重复重放（首次快照与重连快照共用此路径）
      if (move.step <= gameStore.onlineLastStep) continue;
      if (move.is_pass) {
        gameStore.applyExternalPass();
      } else {
        gameStore.applyExternalMove(move.x ?? 0, move.y ?? 0);
      }
      gameStore.onlineLastStep = move.step;
    }
  }

  // —— 事件处理器（局部常量引用，供 connect 订阅 / destroy 精确注销） ——

  /** 快照事件：首次建连与断线重连补拉统一经此路径重放；权威执子颜色与房间状态同步 */
  const onSnapshot = (snapshot: RoomSnapshot): void => {
    gameStore.myColor = snapshot.myColor;
    applySnapshot(snapshot);
    // 首帧快照到达即视为连接就绪，随后才允许操作
    connectionState.value = 'open';
    phase.value = snapshot.status as RoomPhase;
    // 快照中的 room 是 BFF 的 RoomRow（含 guest_id），而 @go-game/network 的 Room 类型未声明该字段，
    // 故在此做最小断言读取，用于区分「等待对手加入」与「等待房主开始」
    const roomWithGuest = snapshot.room as RoomSnapshot['room'] & { guest_id?: string | null };
    hasGuest.value = Boolean(roomWithGuest?.guest_id);
    // 快照携带成员列表（BFF 扩展字段）：@go-game/network 的 RoomSnapshot 尚未声明 players，
    // 此处做最小断言读取；缺省时置空，避免残留上一房间的成员
    players.value = (snapshot as { players?: PlayerInfo[] }).players ?? [];
    // snapshot.room 实际是 BFF 的 RoomRow（含 host_id/guest_id/board_size 等），
    // @go-game/network 的 Room 类型未声明这些字段，此处做最小断言后记录房间行，
    // 供 isHost 判定与「再来一局」读取棋盘规格使用
    roomInfo.value = (snapshot.room as unknown as RoomInfo) ?? null;
    // waiting：房主等待对手加入；否则按「是否轮到本方」决定等待态
    gameStore.isThinking = snapshot.status === 'waiting' ? true : !gameStore.isMyTurn;
  };

  /** 落子/停手事件：对手动作应用到本地棋盘；自己动作的回显已在本地应用，靠 step 去重跳过 */
  const onMoveMade = (payload: MoveMadePayload): void => {
    if (payload.step <= gameStore.onlineLastStep) return;
    if (payload.isPass) {
      gameStore.applyExternalPass();
    } else {
      gameStore.applyExternalMove(payload.x, payload.y);
    }
    gameStore.onlineLastStep = payload.step;
    // 对手已行动，解除「等待中」状态
    gameStore.isThinking = false;
  };

  /**
   * 玩家加入：只标记「已有对手」，真正的开局由 game_started 驱动。
   * 自动开局模式下服务端会在 player_joined 中带 status='playing'（保持旧行为）；
   * 手动开局模式下房间仍为 waiting，由房主点击「开始棋局」后下发的 game_started 置为 playing。
   */
  const onPlayerJoined = (payload?: PlayerJoinedPayload): void => {
    const joinedId = payload?.userId;
    // 连接恢复（断线宽限内重连）与首次加入走不同分支：重连只修正在线状态
    const isReconnect = payload?.reconnect === true;

    // 成员列表是两端在线状态的唯一来源：首次加入与重连都要刷新，
    // 否则对端此前收到的 player_left 会让「已重连的玩家」永远显示为离线
    if (joinedId) {
      const existing = players.value.find((player) => player.id === joinedId);
      if (existing) {
        existing.username = payload?.username || existing.username;
        if (payload?.color) existing.color = payload.color;
        existing.online = true;
      } else {
        players.value.push({
          id: joinedId,
          username: payload?.username || '匿名玩家',
          // 服务端未带颜色时按访客默认执白（房主默认执黑）
          color: payload?.color ?? 'white',
          // 重连广播会携带 isHost，避免在成员缺失时把房主误建成访客
          isHost: payload?.isHost ?? false,
          online: true,
        });
      }
    }

    // 重连仅刷新在线状态：不重置准备状态、不切阶段、不重复播报「加入房间」，
    // 否则每次刷新页面都会把房主的「开始棋局」重新禁用一遍，并在聊天流里刷屏
    if (isReconnect) return;

    hasGuest.value = true;
    // 新访客加入后服务端会把 guest_ready 重置为 false（必须重新准备），
    // 前端同步本地房间行，避免沿用旧访客的就绪状态让房主提前开局
    if (roomInfo.value) roomInfo.value.guest_ready = false;
    if (payload?.status === 'playing') {
      phase.value = 'playing';
      gameStore.isThinking = false;
      uiStore.toast('对手已加入，对局开始', 'success');
    }
    // 系统播报：让聊天流里留下进程痕迹（颜色与普通消息区分）
    pushSystemMessage(`${payload?.username || usernameOf(joinedId)} 加入了房间`, 'success');
  };

  /**
   * 玩家离开：仅更新阶段与等待态。
   * 不再单独 toast「对手已离开」——服务端紧接着下发的 game_end 会带胜负与终局文案，
   * 若此处也提示会出现两条重复消息。
   */
  const onPlayerLeft = (payload?: PlayerLeftPayload): void => {
    const leftId = payload?.userId;
    // 昵称必须在移除成员前取，否则等待阶段离开的成员被过滤后只能拿到「匿名玩家」
    const leftName = usernameOf(leftId);
    // 开局前访客离开：房间仍是 waiting，仅清除对手标记，房主回到「等待对手加入」
    if (phase.value === 'waiting') {
      hasGuest.value = false;
      // 访客离场时服务端同时清空座位与准备状态，本地同步复位，避免房主对着空位开局
      if (roomInfo.value) {
        roomInfo.value.guest_id = null;
        roomInfo.value.guest_ready = false;
        roomInfo.value.rematch_requested_by = null;
      }
      // 等待阶段离开的成员直接移出列表，避免成员卡片残留已离开的访客
      if (leftId) {
        players.value = players.value.filter((player) => player.id !== leftId);
      }
      pushSystemMessage(`${leftName} 离开了房间`, 'warning');
      return;
    }
    // 对局中离开：只把成员标记为未连接，**不改阶段**。
    // 服务端分两段处理：断线 5 秒只广播 player_left，20 秒后才判定踢出并广播 game_end；
    // 期间对手可能重连。若在此处就置 aborted，会提前弹终局面板并让棋盘不可用
    const left = leftId ? players.value.find((player) => player.id === leftId) : undefined;
    if (left) left.online = false;
    // 播报文案区分「断开连接」：宽限期内的重连会收到 reconnect 广播，成员标记自愈
    pushSystemMessage(`${leftName} 断开连接`, 'warning');
  };

  /**
   * 访客准备完成：同步房间行的准备标记，房主的「开始棋局」随之可用。
   * 自动开局房间会紧接着收到 game_started，本处理器只负责更新准备态。
   */
  const onPlayerReady = (payload?: PlayerReadyPayload): void => {
    if (roomInfo.value) roomInfo.value.guest_ready = true;
    pushSystemMessage(`${usernameOf(payload?.userId)} 已准备`, 'info');
  };

  /** 收到再来一局邀请：记录发起者与是否换边；若发起者是对方则提示（自己发起时已有本地按钮反馈） */
  const onRematchInvited = (payload?: RematchInvitedPayload): void => {
    const fromUserId = payload?.fromUserId;
    if (!fromUserId) return;
    const swapColors = payload?.swapColors === true;
    if (roomInfo.value) {
      roomInfo.value.rematch_requested_by = fromUserId;
      roomInfo.value.rematch_swap_colors = swapColors;
    }
    if (fromUserId !== authStore.user?.id) {
      const inviteText = swapColors ? '对方邀请再来一局（黑白互换）' : '对方邀请再来一局';
      uiStore.toast(inviteText, 'info');
      pushSystemMessage(inviteText, 'info');
    }
  };

  /** 对方拒绝再来一局：清除邀请标记并提示；自己拒绝时不重复提示（按钮处已反馈） */
  const onRematchDeclined = (payload?: RematchDeclinedPayload): void => {
    if (roomInfo.value) roomInfo.value.rematch_requested_by = null;
    if (payload?.byUserId !== authStore.user?.id) {
      uiStore.toast('对方拒绝了再来一局', 'info');
      pushSystemMessage('对方拒绝了再来一局', 'warning');
    }
  };

  /** 对局开始（房主点击「开始棋局」或自动开局）：服务端已切换为 playing，前端同步进入对局 */
  const onGameStarted = (): void => {
    phase.value = 'playing';
    gameStore.isThinking = false;
    uiStore.toast('对局开始', 'success');
    pushSystemMessage('对局开始', 'success');
  };

  /** 对局结束：按 reason 与胜负关系生成终局文案（联机终局不做单机死棋标记流程）*/
  const onGameEnded = (payload: GameEndedPayload): void => {
    // 断线/离开导致的结束属于「中止」，正常完赛（认输、和棋、超时等）属于「已结束」
    const isAborted = payload.reason === 'disconnect' || payload.reason === 'leave';
    phase.value = isAborted ? 'aborted' : 'finished';
    // 主动退出（reason=leave）时服务端只描述客观结果，需按「本方是否获胜」区分视角：
    // 对手退出 → 本方获胜；本方退出 → 明确告知已退出对局
    const isWin = payload.winner === gameStore.myColor;
    const text =
      payload.reason === 'leave'
        ? isWin
          ? '对手退出了战斗，你获胜'
          : '你已退出对局'
        : payload.result || '无结果';
    // 结果条与 toast 使用同一文案，避免出现两种口径
    resultText.value = text;
    gameStore.isThinking = false;
    // 服务端终局裁决生效后锁定棋盘，防止继续落子与远端分叉
    gameStore.onlineEnded = true;
    uiStore.toast(text, 'info');
    // 中止类结束（断线/离开）用橙色提醒，正常完赛用蓝色信息
    pushSystemMessage(`对局结束：${text}`, isAborted ? 'warning' : 'info');
  };

  /**
   * 房主解散房间：锁定棋盘并写入提示文案。
   * 房间已被服务端删除，不能再做任何操作；由对局页弹窗引导用户返回大厅。
   */
  const onRoomClosed = (): void => {
    gameStore.isThinking = false;
    gameStore.onlineEnded = true;
    // 房主自己点「取消房间」时服务端同样广播 room_closed，
    // 此时无需给房主本人弹「房主已解散房间」，只做对局收尾
    if (isHost.value) return;
    roomClosedMessage.value = '房主已解散房间';
    phase.value = 'aborted';
    pushSystemMessage('房主已解散房间', 'danger');
  };

  /** 聊天广播：只做追加展示，不做任何状态联动（消息不参与对局裁决） */
  const onChat = (payload: ChatMessagePayload): void => {
    if (!payload.text) return;
    pushChat({
      kind: 'user',
      userId: payload.userId,
      username: payload.username,
      text: payload.text,
      at: payload.at,
    });
  };

  /**
   * 再来一局达成：按服务端下发的房主执子色重置棋盘，并回到等待/对局阶段。
   * 由「对方同意邀请」或「对手离线后房主重新开放房间」触发；
   * 服务端已清空该房间历史落子，本地消费游标必须同步归零，
   * 否则新对局的首批落子会被 step 单调过滤误判为「已消费」而丢失。
   * 不再在此提示「新对局」——同意路径随后会收到 game_started 统一提示，避免双提示。
   */
  const onRematch = (payload?: RematchPayload): void => {
    // 换边时服务端已翻转 host_color，本方颜色必须按其重新推导（isHost 决定谁是 host）；
    // 未携带 hostColor（对手离线重新开放房间）时沿用旧颜色
    const nextHostColor = payload?.hostColor;
    // 与旧 host_color 对比判断本局是否真的发生了换边（供系统消息播报）
    const isSwapped = nextHostColor !== undefined && nextHostColor !== roomInfo.value?.host_color;
    const color =
      nextHostColor === undefined
        ? gameStore.myColor
        : (nextHostColor === 'black') === isHost.value
          ? StoneColor.Black
          : StoneColor.White;
    const size = (roomInfo.value?.board_size ?? 19) as BoardSize;
    gameStore.startOnlineGame({ color, boardSize: size });
    gameStore.onlineLastStep = 0;
    phase.value = (payload?.status as RoomPhase) ?? 'waiting';
    // 重开时连接未断，保持 open 以允许房主直接开始/落子
    connectionState.value = 'open';
    resultText.value = '';
    gameStore.onlineEnded = false;
    // 邀请已被服务端消费（同意/重开），本地同步清除，避免终局面板残留邀请态
    if (roomInfo.value) {
      roomInfo.value.rematch_requested_by = null;
      roomInfo.value.rematch_swap_colors = false;
      // 成员卡片颜色以 host_color 推导，换边后必须同步重算，否则卡片仍显示旧颜色
      if (nextHostColor !== undefined) {
        roomInfo.value.host_color = nextHostColor;
        const guestColor = nextHostColor === 'black' ? 'white' : 'black';
        players.value = players.value.map((player) => ({
          ...player,
          color: player.isHost ? nextHostColor : guestColor,
        }));
      }
    }
    // 对手离线时房主触发的重开：服务端已清空访客座位与准备状态，房间回到等待新对手
    if (payload?.reopened === true) {
      players.value = players.value.filter((player) => player.isHost);
      hasGuest.value = false;
      if (roomInfo.value) {
        roomInfo.value.guest_id = null;
        roomInfo.value.guest_ready = false;
      }
      uiStore.toast('对手已离开，房间已重新开放', 'info');
      pushSystemMessage('对手已离开，房间已重新开放', 'warning');
      return;
    }
    // 未重新开放（同一对手开新局）：仅换边时补充播报，开局提示由 game_started 统一给出
    if (isSwapped) pushSystemMessage('本局双方交换黑白', 'info');
  };

  /** 退订全部联机事件（destroy 与 detach 共用，保证处理器不重复注册、不泄漏） */
  function unsubscribeAll(): void {
    if (!subscribed) return;
    const service = getService();
    service.off(NetworkEventType.SnapshotReceived, onSnapshot);
    service.off(NetworkEventType.MoveMade, onMoveMade);
    service.off(NetworkEventType.PlayerJoined, onPlayerJoined);
    service.off(NetworkEventType.PlayerLeft, onPlayerLeft);
    service.off(NetworkEventType.PlayerReady, onPlayerReady);
    service.off(NetworkEventType.GameStarted, onGameStarted);
    service.off(NetworkEventType.GameEnded, onGameEnded);
    service.off(NetworkEventType.RoomClosed, onRoomClosed);
    service.off(NetworkEventType.Rematch, onRematch);
    service.off(NetworkEventType.RematchInvited, onRematchInvited);
    service.off(NetworkEventType.RematchDeclined, onRematchDeclined);
    service.off(NetworkEventType.ChatMessage, onChat);
    subscribed = false;
  }

  /** 记录当前联机房间 id（RoomsView/GlobalWaitingBadge 进入房间时写入） */
  function setRoomId(id: string): void {
    activeRoomId.value = id;
  }

  /** 读取当前联机房间 id（空串表示当前没有进行中的联机房间） */
  function getRoomId(): string {
    return activeRoomId.value;
  }

  /**
   * 建立联机连接：订阅事件 → 建连拉取快照 → 重放历史 → 初始化轮次状态。
   * 幂等：同一房间且连接已就绪（open）时直接返回，避免 onMounted 与对局页 watch 重复建连。
   * @param id 房间 id
   */
  async function connectFromSnapshot(id: string): Promise<void> {
    // 已连上同一房间：无需重复订阅/建连（重复建连会重置连接阶段并可能丢事件）
    if (activeRoomId.value === id && connectionState.value === 'open') return;
    activeRoomId.value = id;
    // 换房或重新建连：清空上一房间残留的聊天流，避免消息串台
    chatMessages.value = [];
    const service = getService();
    // 建连期间重新进入 connecting，首帧快照的 onSnapshot 到达后才置 open
    connectionState.value = 'connecting';
    if (!subscribed) {
      service.on(NetworkEventType.SnapshotReceived, onSnapshot);
      service.on(NetworkEventType.MoveMade, onMoveMade);
      service.on(NetworkEventType.PlayerJoined, onPlayerJoined);
      service.on(NetworkEventType.PlayerLeft, onPlayerLeft);
      service.on(NetworkEventType.PlayerReady, onPlayerReady);
      service.on(NetworkEventType.GameStarted, onGameStarted);
      service.on(NetworkEventType.GameEnded, onGameEnded);
      service.on(NetworkEventType.RoomClosed, onRoomClosed);
      service.on(NetworkEventType.Rematch, onRematch);
      service.on(NetworkEventType.RematchInvited, onRematchInvited);
      service.on(NetworkEventType.RematchDeclined, onRematchDeclined);
      service.on(NetworkEventType.ChatMessage, onChat);
      subscribed = true;
    }

    try {
      // 建连并等待首帧快照：快照解析/重放/颜色与状态初始化统一由 onSnapshot 处理器完成
      await service.connect(id, gameStore.onlineLastStep);
    } catch (error) {
      // 建连失败：标记连接已关闭并继续抛出，由调用方（GameView）toast 提示
      connectionState.value = 'closed';
      throw error;
    }
  }

  /** 断开并复位联机状态；best-effort 通知服务端释放房间（不阻塞本地清理） */
  function destroy(): void {
    const service = getService();
    unsubscribeAll();
    // 仅 waiting/playing 阶段请求离房：服务端对 finished/aborted 房间返回 403/409，
    // 属于预期内的状态竞争，直接跳过（既避免无意义的控制台报错，也不影响本地清理）
    if (activeRoomId.value && (phase.value === 'waiting' || phase.value === 'playing')) {
      // 主动离开房间：失败不阻塞（服务端亦有断线宽限兜底）；非 2xx 响应静默忽略、不 toast
      void fetch(`/api/rooms/${activeRoomId.value}/leave`, {
        method: 'POST',
        credentials: 'include',
      }).catch(() => {
        // 忽略网络异常，交由服务端断线宽限处理
      });
    }
    service.disconnect();
    gameStore.endOnlineGame();
    activeRoomId.value = '';
    // 复位联机状态，避免下一次进入对局页时残留上一局的阶段/结果文案
    phase.value = 'waiting';
    resultText.value = '';
    hasGuest.value = false;
    players.value = [];
    roomInfo.value = null;
    roomClosedMessage.value = null;
    connectionState.value = 'closed';
    chatMessages.value = [];
  }

  /**
   * 仅断开连接并复位本地联机状态，但**保留服务端房间**（不调用 POST /leave）。
   *
   * 使用场景：`waiting` 阶段离开对局页。此时房间仍需存在于服务端，
   * 以便全局等待浮框继续展示、用户稍后重新进入房间。
   *
   * 与 destroy() 的区别：destroy 会 best-effort 请求离房（对局中由服务端据此判负、
   * 等待中会删除房间）；detach 只做本地退订与断连，不产生任何服务端副作用。
   */
  function detach(): void {
    unsubscribeAll();
    getService().disconnect();
    gameStore.endOnlineGame();
    activeRoomId.value = '';
    phase.value = 'waiting';
    hasGuest.value = false;
    players.value = [];
    roomInfo.value = null;
    roomClosedMessage.value = null;
    connectionState.value = 'closed';
    resultText.value = '';
    chatMessages.value = [];
  }

  /** 上报落子（调用方已先完成本地落子；上报走 REST，成功后推进消费游标滤掉自己的回显） */
  async function sendMove(x: number, y: number): Promise<void> {
    await getService().sendMove(x, y);
    syncLastStep();
  }

  /** 上报停手 */
  async function sendPass(): Promise<void> {
    await getService().sendPass();
    syncLastStep();
  }

  /** 上报认输（不写本地棋盘，由服务端 game_end 统一提示终局） */
  async function sendResign(): Promise<void> {
    await getService().sendResign();
  }

  /**
   * 发送聊天消息（REST 上报，服务端校验后经 WebSocket 广播回房间）。
   * 不做本地回显：以广播为准，保证两端消息顺序一致且不重复。
   * @param text 消息正文；空白内容直接忽略，不发起请求
   */
  async function sendChat(text: string): Promise<void> {
    const content = text.trim();
    if (!content) return;
    // 连接未就绪时不发起请求：服务端按 URL 里的房间 id 处理，空 id 会产生无意义的 404
    if (!activeRoomId.value || connectionState.value !== 'open') return;
    await getService().sendChat(content);
  }

  /** 关闭解散提示（对局页点击「确定」返回大厅前调用） */
  function dismissRoomClosed(): void {
    roomClosedMessage.value = null;
  }

  /**
   * 统一提交房间动作（准备 / 开始 / 再来一局邀请 / 同意 / 拒绝）。
   * 成功后不本地改状态，统一等待服务端事件驱动；非 2xx 解析服务端 { error }
   * 作为用户可见文案抛出，由调用方 toast。
   * @param path 动作子路径（如 '/ready'、'/rematch/accept'）
   * @param fallbackMessage 服务端未返回 error 时的兜底文案
   * @param body 可选 JSON 请求体（如再来一局邀请的 { swapColors }）
   */
  async function postRoomAction(
    path: string,
    fallbackMessage: string,
    body?: unknown,
  ): Promise<void> {
    const id = activeRoomId.value;
    if (!id) return;
    const res = await fetch(`/api/rooms/${id}${path}`, {
      method: 'POST',
      credentials: 'include',
      ...(body === undefined
        ? {}
        : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    });
    if (!res.ok) {
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(data.error || fallbackMessage);
    }
  }

  /**
   * 房主手动开始棋局（POST /api/rooms/:id/start）。
   * 服务端会校验访客是否已准备且在线，未满足时返回 409，由调用方 toast。
   */
  async function startGame(): Promise<void> {
    await postRoomAction('/start', '开始棋局失败');
  }

  /**
   * 访客准备（POST /api/rooms/:id/ready）。
   * 成功后由服务端 player_ready（自动开局房间还会补发 game_started）驱动界面。
   */
  async function ready(): Promise<void> {
    await postRoomAction('/ready', '准备失败');
  }

  /**
   * 发起再来一局邀请（POST /api/rooms/:id/rematch/request），房主与访客均可调用。
   * 对方同意后服务端广播 rematch + game_started；对手离线时房主侧会直接重开房间。
   * @param swapColors 是否要求下一局黑白互换（随邀请一起落库，被邀请方同意后生效）
   */
  async function requestRematch(swapColors = false): Promise<void> {
    await postRoomAction('/rematch/request', '发起再来一局失败', { swapColors });
  }

  /** 同意对方的再来一局邀请（POST /api/rooms/:id/rematch/accept） */
  async function acceptRematch(): Promise<void> {
    await postRoomAction('/rematch/accept', '同意再来一局失败');
  }

  /** 拒绝对方的再来一局邀请（POST /api/rooms/:id/rematch/decline） */
  async function declineRematch(): Promise<void> {
    await postRoomAction('/rematch/decline', '拒绝再来一局失败');
  }

  return {
    // 服务端权威状态：房间 id / 房间阶段 / 连接阶段 / 终局文案 / 是否已有对手
    activeRoomId,
    phase,
    connectionState,
    resultText,
    hasGuest,
    // 对局成员列表（成员卡片数据源）
    players,
    // 房间行与房主身份（终局「再来一局」/等待「开始棋局」按钮用）
    roomInfo,
    isHost,
    // 准备与再来一局邀请状态（等待态按钮与终局面板据此渲染）
    isGuestReady,
    rematchRequestedBy,
    isRematchInvited,
    // 房主解散房间提示
    roomClosedMessage,
    // 聊天流（用户消息 + 系统播报）与发送动作
    chatMessages,
    setRoomId,
    getRoomId,
    connectFromSnapshot,
    destroy,
    detach,
    sendMove,
    sendPass,
    sendResign,
    dismissRoomClosed,
    startGame,
    ready,
    requestRematch,
    acceptRematch,
    declineRematch,
    sendChat,
  };
});
