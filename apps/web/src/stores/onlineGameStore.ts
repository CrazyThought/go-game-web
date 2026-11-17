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
 *   2. 将服务端 real-time 事件（落子/停手、加入、离开、终局、快照）桥接到 gameStore/uiStore；
 *   3. 动作上报（落子/停手/认输）委托网络层统一走 REST，WebSocket 仅做服务端 → 客户端推送。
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
import { ref } from 'vue';
import { NetworkEventType, WebSocketNetworkService } from '@go-game/network';
import type { MoveMadePayload, RoomSnapshot } from '@go-game/network';
import { useGameStore } from './gameStore';
import { useUIStore } from './uiStore';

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
}

/** 联机房间阶段（与 BFF RoomRow.status 一致）：以服务端为唯一权威 */
export type RoomPhase = 'waiting' | 'playing' | 'finished' | 'aborted';

/** 联机连接阶段：connecting 表示已发起建连但首帧快照尚未到达 */
export type OnlineConnectionState = 'connecting' | 'open' | 'closed';

// WebSocket 服务单例：整个应用复用同一底层连接与事件注册表（非响应式，放在 store 外）
let networkService: WebSocketNetworkService | null = null;

// 是否已订阅事件，避免重复 on 导致事件处理器被多次触发（与单例服务一一对应，放在 store 外）
let subscribed = false;

/** 获取（惰性创建）WS 服务单例 */
function getService(): WebSocketNetworkService {
  if (!networkService) networkService = new WebSocketNetworkService();
  return networkService;
}

export const useOnlineGameStore = defineStore('onlineGame', () => {
  const gameStore = useGameStore();
  const uiStore = useUIStore();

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
    hasGuest.value = true;
    if (payload?.status === 'playing') {
      phase.value = 'playing';
      gameStore.isThinking = false;
      uiStore.toast('对手已加入，对局开始', 'success');
    }
  };

  /**
   * 玩家离开：仅更新阶段与等待态。
   * 不再单独 toast「对手已离开」——服务端紧接着下发的 game_end 会带胜负与终局文案，
   * 若此处也提示会出现两条重复消息。
   */
  const onPlayerLeft = (): void => {
    // 开局前访客离开：房间仍是 waiting，仅清除对手标记，房主回到「等待对手加入」
    if (phase.value === 'waiting') {
      hasGuest.value = false;
      return;
    }
    phase.value = 'aborted';
    gameStore.isThinking = false;
  };

  /** 对局开始（房主点击「开始棋局」或自动开局）：服务端已切换为 playing，前端同步进入对局 */
  const onGameStarted = (): void => {
    phase.value = 'playing';
    gameStore.isThinking = false;
    uiStore.toast('对局开始', 'success');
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
  };

  /** 退订全部联机事件（destroy 与 detach 共用，保证处理器不重复注册、不泄漏） */
  function unsubscribeAll(): void {
    if (!subscribed) return;
    const service = getService();
    service.off(NetworkEventType.SnapshotReceived, onSnapshot);
    service.off(NetworkEventType.MoveMade, onMoveMade);
    service.off(NetworkEventType.PlayerJoined, onPlayerJoined);
    service.off(NetworkEventType.PlayerLeft, onPlayerLeft);
    service.off(NetworkEventType.GameStarted, onGameStarted);
    service.off(NetworkEventType.GameEnded, onGameEnded);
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
    const service = getService();
    // 建连期间重新进入 connecting，首帧快照的 onSnapshot 到达后才置 open
    connectionState.value = 'connecting';
    if (!subscribed) {
      service.on(NetworkEventType.SnapshotReceived, onSnapshot);
      service.on(NetworkEventType.MoveMade, onMoveMade);
      service.on(NetworkEventType.PlayerJoined, onPlayerJoined);
      service.on(NetworkEventType.PlayerLeft, onPlayerLeft);
      service.on(NetworkEventType.GameStarted, onGameStarted);
      service.on(NetworkEventType.GameEnded, onGameEnded);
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
    connectionState.value = 'closed';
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
    connectionState.value = 'closed';
    resultText.value = '';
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

  return {
    // 服务端权威状态：房间 id / 房间阶段 / 连接阶段 / 终局文案 / 是否已有对手
    activeRoomId,
    phase,
    connectionState,
    resultText,
    hasGuest,
    setRoomId,
    getRoomId,
    connectFromSnapshot,
    destroy,
    detach,
    sendMove,
    sendPass,
    sendResign,
  };
});
