/**
 * 房间 WebSocket 连接池与断线宽限管理（进程内内存实现）。
 *
 * 本模块维护「房间 → 连接集合」的映射，统一提供联机对局的实时通道能力：
 * - 连接注册/注销与房间内广播；
 * - 断线宽限定时器（断线后 N 秒内同用户重连则取消，超时后回调断线处理）；
 * - 应用层心跳（定时发送 ping、检测 pong 超时后强制断开）。
 *
 * 约束假设：BFF 当前以单进程单实例运行，故连接池与定时器用进程内 Map 保存即可；
 * 若未来改为多实例部署，这些状态需迁移到 Redis 等共享存储（否则广播与宽限会失效）。
 */
import type { WSContext } from 'hono/ws';

/**
 * 断线后广播「未连接」的宽限时长（毫秒）。
 * 短暂抖动（刷新、切网）不应立刻告诉对端「对手掉线」，先给 5 秒自愈窗口。
 */
export const GRACE_OFFLINE_MS = 5_000;

/**
 * 断线后判定永久离开（踢出）的时长（毫秒），在未连接广播之后再等 15 秒。
 * 到期仍未重连时由调用方释放座位或中止对局，避免对手长期看着一个「未连接」的空位。
 */
export const GRACE_KICK_MS = 20_000;

/** 心跳发送间隔（每分钟一次，与任务约定一致） */
const HEARTBEAT_INTERVAL_MS = 60_000;
/** pong 超时阈值：超过该时长未收到 pong 即视为断线（容忍一次网络抖动丢包） */
const HEARTBEAT_TIMEOUT_MS = 90_000;

/** 房间内的单个 WebSocket 连接 */
export interface RoomConnection {
  /** Hono 封装的 WebSocket 上下文（send/close/raw 等） */
  ws: WSContext;
  /** 连接对应的用户 id */
  userId: string;
  /** 该用户在房间内执子颜色（用于快照与广播中的归属区分） */
  color: 'black' | 'white';
  /** 最近一次收到应用层 pong 的时间戳（毫秒），供心跳超时检测 */
  lastPongAt: number;
}

/** roomId -> 该房间当前的连接集合 */
const roomConnections = new Map<string, Set<RoomConnection>>();

/** 断线宽限的两段定时器：先广播未连接，再判定踢出 */
interface GraceTimers {
  /** 5 秒后触发：广播 player_left，仅把成员标为未连接 */
  offline: NodeJS.Timeout;
  /** 20 秒后触发：判定永久离开，释放座位或中止对局 */
  kick: NodeJS.Timeout;
}

/** 断线宽限定器：`${roomId}:${userId}` -> 两段定时器（同用户在房间内共享一个宽限槽） */
const graceTimers = new Map<string, GraceTimers>();

/** 构造断线宽限定时器的 key（保证同一用户重连时能命中并取消旧定时器） */
function graceKey(roomId: string, userId: string): string {
  return `${roomId}:${userId}`;
}

/** 注册一个连接进入房间连接池 */
export function addConnection(roomId: string, conn: RoomConnection): void {
  let set = roomConnections.get(roomId);
  if (!set) {
    set = new Set();
    roomConnections.set(roomId, set);
  }
  set.add(conn);
}

/** 从房间连接池注销一个连接；房间内无连接时清理房间键，避免内存泄漏 */
export function removeConnection(roomId: string, conn: RoomConnection): void {
  const set = roomConnections.get(roomId);
  if (!set) return;
  set.delete(conn);
  if (set.size === 0) roomConnections.delete(roomId);
}

/** 获取房间内当前所有连接（快照，供广播与断线判定使用） */
export function getConnections(roomId: string): RoomConnection[] {
  return [...(roomConnections.get(roomId) ?? [])];
}

/** 按 WebSocket 上下文查找房间内的连接（用于 onClose/onMessage 时反查连接元数据） */
export function findConnection(roomId: string, ws: WSContext): RoomConnection | undefined {
  for (const conn of roomConnections.get(roomId) ?? []) {
    if (conn.ws === ws) return conn;
  }
  return undefined;
}

/** 判断房间内某用户是否仍有其他在线连接（排除自身连接），供断线宽限判定 */
export function hasOtherConnection(
  roomId: string,
  userId: string,
  exclude?: RoomConnection,
): boolean {
  for (const conn of roomConnections.get(roomId) ?? []) {
    if (conn === exclude) continue;
    if (conn.userId === userId) return true;
  }
  return false;
}

/** 向房间内所有连接广播一条消息（消息体自动 JSON 序列化） */
export function broadcast(roomId: string, message: unknown): void {
  const text = JSON.stringify(message);
  for (const conn of roomConnections.get(roomId) ?? []) {
    try {
      conn.ws.send(text);
    } catch {
      // 连接恰好在广播瞬间关闭会抛错，忽略即可（close 事件会负责后续清理）
    }
  }
}

/**
 * 关闭房间内的全部连接，并清理该房间的连接池与断线宽限状态。
 *
 * 用于房间被解散 / 删除的场景：先让每个客户端收到带关闭码的关闭帧，
 * 再主动清空连接集合，使后续 onClose 中的 findConnection 返回 undefined 而提前返回，
 * 避免重复广播；同时清理该房间遗留的宽限定器，防止房间已不存在时仍触发超时处理。
 *
 * @param roomId 房间 id
 * @param code WebSocket 关闭码，默认 4001（房间已解散）
 * @param reason 关闭原因文案，默认 'room closed'
 */
export function closeRoom(roomId: string, code = 4001, reason = 'room closed'): void {
  const set = roomConnections.get(roomId);
  if (set) {
    for (const conn of set) {
      try {
        conn.ws.close(code, reason);
      } catch {
        // 连接可能已处于关闭流程中，忽略异常，统一由下方清理兜底
      }
    }
    set.clear();
    roomConnections.delete(roomId);
  }

  // 宽限定器的 key 形如 `${roomId}:${userId}`，按前缀遍历清理该房间的全部定时器
  const prefix = `${roomId}:`;
  for (const [key, timers] of graceTimers) {
    if (key.startsWith(prefix)) {
      clearTimeout(timers.offline);
      clearTimeout(timers.kick);
      graceTimers.delete(key);
    }
  }
}

/** 更新连接的心跳时间戳（收到 pong 时调用） */
export function touch(conn: RoomConnection): void {
  conn.lastPongAt = Date.now();
}

/**
 * 注册两段式断线宽限：同一用户重复注册会先取消旧定时器（即重连即取消宽限）。
 *
 * 为什么分两段：socket 关闭可能只是刷新/切网，立即广播会把「马上回来」误报成永久离开；
 * 但也不能一直不告知对端，否则对手会对着一个看似在线的空位操作。
 * 因此 5 秒后先广播「未连接」（可重连恢复），再等 15 秒仍无连接才执行踢出逻辑（不可逆）。
 *
 * @param roomId 房间 id
 * @param userId 断线用户 id
 * @param handlers 两段回调：onOffline 广播未连接，onKick 释放座位/中止对局
 */
export function scheduleGrace(
  roomId: string,
  userId: string,
  handlers: { onOffline: () => void; onKick: () => void | Promise<void> },
): void {
  cancelGrace(roomId, userId);
  const key = graceKey(roomId, userId);

  const offline = setTimeout(() => {
    // 只触发未连接广播：踢出定时器继续保留，期间重连会由 cancelGrace 一并清掉
    handlers.onOffline();
  }, GRACE_OFFLINE_MS);

  const kick = setTimeout(() => {
    graceTimers.delete(key);
    void handlers.onKick();
  }, GRACE_KICK_MS);

  graceTimers.set(key, { offline, kick });
}

/** 取消该用户的两段断线宽限定时器（用户成功重连时调用） */
export function cancelGrace(roomId: string, userId: string): void {
  const key = graceKey(roomId, userId);
  const timers = graceTimers.get(key);
  if (timers) {
    clearTimeout(timers.offline);
    clearTimeout(timers.kick);
    graceTimers.delete(key);
  }
}

/**
 * 启动心跳：定时向所有连接发送 `{ type: 'ping' }` 应用层消息，并关闭超时未回
 * `{ type: 'pong' }` 的连接。
 *
 * 选型说明（应用层 ping/pong vs ws 协议层 ping/pong 帧）：
 * - 协议层 ping 帧会被浏览器自动回 pong，无法区分「前端存活」与「浏览器自动应答」，
 *   且需要直接操作 Hono 抽象之外的 ws.raw（isAlive 维护），侵入性更强；
 * - 应用层 ping/pong 与 Hono upgradeWebSocket 的 onMessage 抽象一致，前端只需
 *   在收到 { type:'ping' } 时回 { type:'pong' }，实现简单、跨运行环境语义一致。
 * 故此处选择应用层心跳；前端已约定回 pong 配合。
 */
export function startHeartbeat(): NodeJS.Timeout {
  return setInterval(() => {
    const now = Date.now();
    for (const set of roomConnections.values()) {
      for (const conn of set) {
        if (now - conn.lastPongAt > HEARTBEAT_TIMEOUT_MS) {
          conn.ws.close(4000, 'heartbeat timeout');
        } else {
          try {
            conn.ws.send(JSON.stringify({ type: 'ping' }));
          } catch {
            // 连接异常时忽略，交由 close 事件统一清理
          }
        }
      }
    }
  }, HEARTBEAT_INTERVAL_MS);
}
