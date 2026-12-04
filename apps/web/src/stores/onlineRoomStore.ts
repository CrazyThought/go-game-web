/**
 * onlineRoomStore —— 全局联机等待房间状态
 *
 * readme：
 * - 背景：等待房间原先只存在于 RoomsView 组件内部，离开大厅（切路由/刷新）即丢失，
 *   无法支撑「全局可见的等待浮框」；本 store 把等待房间与轮询上移为应用级状态。
 * - 职责：
 *   1. 维护 `waitingRoom`（当前用户自己创建、仍处于 waiting 的房间行）；
 *   2. 以 2.5s 间隔轮询 `GET /api/rooms/:id` 感知对手加入 / 房间失效；
 *   3. 对手加入时写入一次性事件 `joinedRoom`，由全局浮框消费后跳转对局页；
 *   4. `hydrate()` 从 `GET /api/rooms` 重新识别自己的等待房间，保证刷新或切路由后状态可恢复。
 * - 约束：store 内不引入 vue-router（Pinia store 无组件上下文），页面跳转一律由组件负责；
 *   轮询期间可能发生切换/取消，所有异步回调都要校验房间 id 未被替换，避免过期响应回写。
 */
import { defineStore } from 'pinia';
import { ref } from 'vue';
import { useAuthStore } from './authStore';
import { useUIStore } from './uiStore';

/** BFF REST 返回的房间行结构（与 RoomSnapshot.room 的数据库形态一致） */
export interface RoomRow {
  id: string;
  host_id: string;
  guest_id: string | null;
  board_size: number;
  status: string;
  host_color: 'black' | 'white';
  host_username?: string | null;
  /** 是否在对手加入后自动开始对局（false/缺省表示需房主手动开始） */
  auto_start?: boolean;
  /** 访客是否已点击准备（服务端 room 行字段；未准备时房主不能开始） */
  guest_ready?: boolean;
}

/** 等待房间状态轮询间隔（毫秒），与大厅原有语义保持一致 */
const POLL_INTERVAL_MS = 2500;

export const useOnlineRoomStore = defineStore('onlineRoom', () => {
  const authStore = useAuthStore();
  const uiStore = useUIStore();

  /** 当前用户自己的等待房间；为 null 表示没有等待中的房间 */
  const waitingRoom = ref<RoomRow | null>(null);
  /**
   * 一次性事件：轮询到对手加入（房间变为 playing）时写入房间行，
   * 由 GlobalWaitingBadge 消费（跳转对局）后立即清空，避免重复导航。
   */
  const joinedRoom = ref<RoomRow | null>(null);

  /** 轮询定时器（非响应式，仅用于清除；null 表示未在轮询） */
  let pollTimer: ReturnType<typeof setInterval> | null = null;

  /** 停止轮询（幂等）：无论是否在轮询都可安全调用 */
  function stopPolling(): void {
    if (pollTimer !== null) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  /**
   * 启动轮询（幂等）：已有定时器时直接复用，避免重复定时器叠加请求。
   * 回调每次执行时重新读取 `waitingRoom`，因此切换房间无需重启定时器。
   */
  function startPolling(): void {
    if (pollTimer !== null) return;
    pollTimer = setInterval(() => {
      void pollWaitingRoom();
    }, POLL_INTERVAL_MS);
  }

  /** 清空等待房间并停止轮询（内部复用，避免遗漏定时器清理） */
  function clearWaitingRoom(): void {
    waitingRoom.value = null;
    stopPolling();
  }

  /**
   * 单次轮询：查询等待房间的最新状态。
   * - waiting：继续保留等待房间（含 guest_id 变化），不触发进入事件——手动开局模式下
   *   对手加入后房间仍是 waiting，浮框需要继续展示并等待房主点击「开始棋局」；
   * - playing：对局已开始 → 写入 `joinedRoom` 一次性事件并停止轮询；
   * - finished / aborted：等待房间已失效 → 清空并停止；
   * - 404：房间已被删除 → 清空并停止；
   * - 网络异常：静默忽略，等待下一轮重试（避免网络抖动反复弹错）。
   */
  async function pollWaitingRoom(): Promise<void> {
    const target = waitingRoom.value;
    if (!target) {
      stopPolling();
      return;
    }
    const roomId = target.id;
    try {
      const res = await fetch(`/api/rooms/${roomId}`, { credentials: 'include' });
      if (!res.ok) {
        // 404 表示房间已不存在（被取消或清理）：仅在仍是同一房间时清空，避免过期响应误伤新房间
        if (res.status === 404 && waitingRoom.value?.id === roomId) {
          // 先提示再清空：全局浮框会随房间状态一起消失，需要让用户知道是房间过期而非误操作
          uiStore.toast('等待房间已过期，请重新创建', 'info');
          clearWaitingRoom();
        }
        return;
      }
      const body = await res.json().catch(() => ({}));
      const room = (body as { room?: RoomRow }).room;
      if (!room) return;
      // 轮询期间用户可能已取消/切换房间：过期响应直接丢弃
      if (waitingRoom.value?.id !== roomId) return;

      if (room.status === 'playing') {
        // 注意：GET /api/rooms/:id 的行不含 host_username，合并保留列表页带来的房主名
        joinedRoom.value = { ...target, ...room };
        clearWaitingRoom();
        return;
      }
      if (room.status === 'finished' || room.status === 'aborted') {
        clearWaitingRoom();
        return;
      }
      // 仍在等待：刷新房间行（含 guest_id / auto_start 变化），保持状态与服务端一致
      waitingRoom.value = { ...target, ...room };
    } catch {
      // 网络异常静默处理，交由下一轮轮询重试
    }
  }

  /** 写入等待房间并启动轮询（创建房间成功、或外部已知房间时调用） */
  function setWaitingRoom(room: RoomRow): void {
    waitingRoom.value = room;
    startPolling();
  }

  /**
   * 从服务端房间列表重新识别自己的等待房间（用于刷新/切路由/列表刷新）。
   * 找到 `host_id === 当前用户` 且 `status === 'waiting'` 的房间则接管并轮询，否则清空。
   */
  async function hydrate(): Promise<void> {
    const myId = authStore.user?.id;
    if (!myId) {
      clearWaitingRoom();
      return;
    }
    try {
      const res = await fetch('/api/rooms', { credentials: 'include' });
      // 未登录/服务异常时不改写现有状态，避免网络抖动误清掉仍在等待的房间
      if (!res.ok) return;
      const body = await res.json().catch(() => ({}));
      const list = (body as { rooms?: RoomRow[] }).rooms ?? [];
      const mine = list.find((room) => room.host_id === myId && room.status === 'waiting');
      if (mine) {
        waitingRoom.value = mine;
        startPolling();
      } else {
        clearWaitingRoom();
      }
    } catch {
      // 网络异常静默忽略，保留既有等待状态
    }
  }

  /**
   * 取消自己的等待房间：调用离房接口删除房间，成功后清空状态并停止轮询。
   * 失败时抛出错误，由调用方决定提示与后续动作。
   */
  async function cancelWaitingRoom(): Promise<void> {
    const target = waitingRoom.value;
    if (!target) {
      stopPolling();
      return;
    }
    const res = await fetch(`/api/rooms/${target.id}/leave`, {
      method: 'POST',
      credentials: 'include',
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      throw new Error((body as { error?: string }).error || '退出房间失败');
    }
    // 仅在仍是同一房间时清空，防止取消过程中已被切换为其他房间
    if (waitingRoom.value?.id === target.id) {
      clearWaitingRoom();
    }
  }

  /**
   * 手动开始对局（仅房主、且已有对手时可用）。
   *
   * 调用 `POST /api/rooms/:id/start` 后按服务端返回的房间行更新 `waitingRoom`，
   * 继续保留轮询——下一轮轮询感知到 playing 时会写入 `joinedRoom` 一次性事件，
   * 由全局浮框统一完成进入对局页的跳转。失败时抛出错误，由调用方提示。
   */
  async function startGame(): Promise<void> {
    const target = waitingRoom.value;
    if (!target) return;
    const res = await fetch(`/api/rooms/${target.id}/start`, {
      method: 'POST',
      credentials: 'include',
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error((body as { error?: string }).error || '开始对局失败');
    }
    const room = (body as { room?: RoomRow }).room;
    if (!room) {
      // 接口未返回房间行时重新拉取一次，保证状态与服务端一致
      await hydrate();
      return;
    }
    // 仅在仍是同一房间时回写，防止开局过程中已被切换为其他房间
    if (waitingRoom.value?.id === target.id) {
      waitingRoom.value = { ...target, ...room };
    }
  }

  /** 读取并清空一次性「对手已加入」事件：调用方完成跳转后调用，避免重复导航 */
  function consumeJoinedRoom(): RoomRow | null {
    const room = joinedRoom.value;
    joinedRoom.value = null;
    return room;
  }

  /** 清空所有状态与定时器（登出等场景下的兜底复位） */
  function clear(): void {
    clearWaitingRoom();
    joinedRoom.value = null;
  }

  return {
    waitingRoom,
    joinedRoom,
    hydrate,
    setWaitingRoom,
    startPolling,
    stopPolling,
    cancelWaitingRoom,
    startGame,
    consumeJoinedRoom,
    clear,
  };
});
