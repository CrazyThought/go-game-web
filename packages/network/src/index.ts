/**
 * @go-game/network —— 联机基础层（BFF WebSocket 客户端）
 *
 * 本模块将前端与后端 for frontend（BFF）之间的实时通信抽象为 INetworkService。
 * WebSocketNetworkService 通过同域 WebSocket（开发环境经 Vite 代理转发到 BFF）收发消息，
 * 对外只暴露「语义事件」，隐藏底层 wire 消息格式的重连、ping/pong 等细节。
 * 当前 Task 6-8 阶段仅覆盖落子 / 停手 / 认输通道；聊天与倒计时为预留分支。
 */
import { StoneColor, BoardSize } from '@go-game/core';
import type { Move } from '@go-game/core';

/**
 * 服务端 → 客户端推送的语义事件枚举。
 * 值为稳定字符串，供 on/off 订阅及上层分发使用。
 */
export enum NetworkEventType {
  /** 落子事件（或远端落子被同步） */
  MoveMade = 'move_made',
  /** 房间快照到达（首次建连与断线重连补拉均会触发，负载为 RoomSnapshot） */
  SnapshotReceived = 'snapshot_received',
  /** 有玩家加入房间 */
  PlayerJoined = 'player_joined',
  /** 有玩家离开房间 */
  PlayerLeft = 'player_left',
  /** 对局开始 */
  GameStarted = 'game_started',
  /** 对局结束 */
  GameEnded = 'game_ended',
  /** 房间已解散（房主取消等待中的房间，连接随后被服务端关闭） */
  RoomClosed = 'room_closed',
  /** 再来一局状态变更（负载含重置后的房间状态 status，作为清盘信号） */
  Rematch = 'rematch',
  /** 访客已准备（负载含 userId） */
  PlayerReady = 'player_ready',
  /** 对方发起再来一局邀请（负载含发起者 fromUserId） */
  RematchInvited = 'rematch_invited',
  /** 再来一局邀请被拒绝（负载含拒绝者 byUserId） */
  RematchDeclined = 'rematch_declined',
  /** 聊天消息（本轮预留） */
  ChatMessage = 'chat_message',
  /** 倒计时 tick（本轮预留） */
  ClockTick = 'clock_tick',
}

/** 登录用户（联机身份，最小字段集合） */
export interface User {
  id: string;
  email: string;
  username: string;
  avatar?: string;
}

/** 房间信息 */
export interface Room {
  id: string;
  name: string;
  host: User;
  guest?: User;
  boardSize: BoardSize;
  /** 房主执子颜色：黑棋或白棋 */
  hostColor: 'black' | 'white';
  status: 'waiting' | 'playing' | 'finished';
  createdAt: string;
}

/**
 * 连接成功后的房间快照：房间元数据 + 历史落子 + 我的执子颜色 + 当前状态。
 * 由服务端在连接建立时的首帧（snapshot）返回。
 */
export interface RoomSnapshot {
  room: Room;
  moves: Move[];
  myColor: StoneColor;
  status: Room['status'];
}

/** MoveMade 事件负载：坐标 / 颜色 / 全局步序号 */
export interface MoveMadePayload {
  x: number;
  y: number;
  color: StoneColor;
  step: number;
  /** 是否为停手：服务端停手也走 move_client（x/y 为 0 占位），据此区分落子与停手 */
  isPass?: boolean;
}

/** 聊天消息负载（服务端广播体，at 为服务端 ISO 时间戳） */
export interface ChatMessagePayload {
  /** 发言人用户 id */
  userId: string;
  /** 发言人昵称；profiles 缺失时服务端回退「匿名玩家」 */
  username: string;
  /** 消息正文（已由服务端 trim，长度 1–200） */
  text: string;
  /** 服务端接收时间（ISO 8601） */
  at: string;
}

export type NetworkEventHandler<T = unknown> = (data: T) => void;

/**
 * 联机服务统一接口。实现方负责：
 * connection 建立与握手、sendMove/sendPass/sendResign 的动作上报，
 * 以及服务端语义事件的订阅分发。
 */
export interface INetworkService {
  /** 连接房间，lastStep 表示本地已消费的最大步序号（用于断线续传），返回房间快照 */
  connect(roomId: string, lastStep?: number): Promise<RoomSnapshot>;
  /** 断开连接并停止自动重连 */
  disconnect(): void;
  /** 上报落子 */
  sendMove(x: number, y: number): Promise<void>;
  /** 上报停手 */
  sendPass(): Promise<void>;
  /** 上报认输 */
  sendResign(): Promise<void>;
  /** 发送聊天消息（REST 上报，服务端校验后经 WebSocket 广播回房间） */
  sendChat(message: string): Promise<void>;
  /** 订阅语义事件 */
  on<T>(event: NetworkEventType, handler: NetworkEventHandler<T>): void;
  /** 取消订阅语义事件 */
  off<T>(event: NetworkEventType, handler: NetworkEventHandler<T>): void;
}

/** 自动重连最大次数 */
const MAX_RECONNECT_ATTEMPTS = 5;
/** 指数退避基础延时（ms）：delay = BASE * 2 ^ attempts */
const RECONNECT_BASE_DELAY = 500;

/**
 * 基于浏览器 WebSocket 的联机实现。
 * 连接 URL 与页面同源：`/api/rooms/:roomId/ws?lastStep=`，
 * 开发环境下由 Vite 代理（ws: true）转发到 BFF，生产环境直接同域。
 */
export class WebSocketNetworkService implements INetworkService {
  private socket: WebSocket | null = null;
  private roomId = '';
  /** 已消费（含 snapshot 历史）的最大步序号，用于断线重连时请求增量续传 */
  private lastStep = 0;
  /** 是否允许自动重连；disconnect() 后置 false 以彻底停止 */
  private shouldReconnect = false;
  private reconnectAttempts = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private eventHandlers = new Map<string, Set<NetworkEventHandler>>();
  /** connect() 尚未 resolve 时的挂起回调，用于在 snapshot 首帧到达时完成握手 */
  private pendingConnect: {
    resolve: (snapshot: RoomSnapshot) => void;
    reject: (error: Error) => void;
  } | null = null;

  connect(roomId: string, lastStep = 0): Promise<RoomSnapshot> {
    this.roomId = roomId;
    this.lastStep = lastStep;
    this.shouldReconnect = true;
    this.reconnectAttempts = 0;
    this.clearReconnectTimer();
    this.closeSocket();

    return new Promise<RoomSnapshot>((resolve, reject) => {
      this.pendingConnect = { resolve, reject };
      this.openSocket();
    });
  }

  disconnect(): void {
    this.shouldReconnect = false;
    this.clearReconnectTimer();
    this.pendingConnect?.reject(new Error('已主动断开连接'));
    this.pendingConnect = null;
    this.closeSocket();
  }

  async sendMove(x: number, y: number): Promise<void> {
    await this.postAction('move', { x, y });
  }

  async sendPass(): Promise<void> {
    await this.postAction('pass');
  }

  async sendResign(): Promise<void> {
    await this.postAction('resign');
  }

  /**
   * 发送聊天消息：与落子一致走 REST（POST /api/rooms/:id/chat），
   * 由服务端校验长度/频率后广播，前端不做本地回显（避免与广播重复）。
   */
  async sendChat(message: string): Promise<void> {
    const res = await fetch(`/api/rooms/${this.roomId}/chat`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: message }),
    });
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(body.error || `发送失败(${res.status})`);
    }
  }

  /**
   * 向 BFF 上报落子/停手/认输。
   * 按服务端合同动作上报走 REST（POST /api/rooms/:id/moves，含规则裁决），
   * WebSocket 仅承担服务端 → 客户端的推送，因此这里直接 fetch 而非 socket.send。
   */
  private async postAction(
    action: 'move' | 'pass' | 'resign',
    pos?: { x: number; y: number },
  ): Promise<void> {
    const res = await fetch(`/api/rooms/${this.roomId}/moves`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(action === 'move' ? { action, x: pos!.x, y: pos!.y } : { action }),
    });
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(body.error || `请求失败(${res.status})`);
    }
  }

  on<T>(event: NetworkEventType, handler: NetworkEventHandler<T>): void {
    if (!this.eventHandlers.has(event)) {
      this.eventHandlers.set(event, new Set());
    }
    this.eventHandlers.get(event)!.add(handler as NetworkEventHandler);
  }

  off<T>(event: NetworkEventType, handler: NetworkEventHandler<T>): void {
    this.eventHandlers.get(event)?.delete(handler as NetworkEventHandler);
  }

  /** 建立（或重建）WebSocket 连接并绑定消息 / 关闭回调 */
  private openSocket(): void {
    this.closeSocket();
    const protocol = location.protocol === 'https:' ? 'wss' : 'ws';
    const url = `${protocol}://${location.host}/api/rooms/${this.roomId}/ws?lastStep=${this.lastStep}`;

    const socket = new WebSocket(url);
    this.socket = socket;
    socket.onmessage = (event: MessageEvent) => this.handleMessage(event);
    socket.onclose = () => this.handleClose();
    socket.onerror = () => {
      // 连接错误后最终会触发 onclose，重连逻辑统一放在 handleClose 中处理
    };
  }

  /** 关闭当前 socket，并解除事件回调避免触发重连逻辑 */
  private closeSocket(): void {
    const socket = this.socket;
    if (!socket) return;
    socket.onmessage = null;
    socket.onclose = null;
    socket.onerror = null;
    this.socket = null;
    try {
      socket.close();
    } catch {
      // 忽略重复关闭等异常
    }
  }

  /** 处理服务端推送的 wire 消息，转换为语义事件分发 */
  private handleMessage(event: MessageEvent): void {
    let data: Record<string, unknown>;
    try {
      data = JSON.parse(String(event.data));
    } catch {
      return;
    }
    if (!data || typeof data !== 'object') return;

    const rawType = data.type ?? data.action;
    const type = typeof rawType === 'string' ? rawType : String(rawType ?? '');
    switch (type) {
      case 'snapshot': {
        const snapshot = data as unknown as RoomSnapshot;
        // 同步历史落子的最大步序号，作为后续重连 / 续传的依据
        const maxStep = snapshot.moves.reduce((max, move) => Math.max(max, move.step), 0);
        this.lastStep = Math.max(this.lastStep, maxStep);
        // 首次建连：resolve connect() 的挂起 Promise；重连：pendingConnect 为空仅走事件分发，
        // 由上层按 SnapshotReceived 统一重放增量（保证断线期间的落子不丢失）
        if (this.pendingConnect) {
          this.pendingConnect.resolve(snapshot);
          this.pendingConnect = null;
        }
        this.emit<RoomSnapshot>(NetworkEventType.SnapshotReceived, snapshot);
        break;
      }
      case 'move_client': {
        const x = typeof data.x === 'number' ? data.x : 0;
        const y = typeof data.y === 'number' ? data.y : 0;
        const step = typeof data.step === 'number' ? data.step : 0;
        const color = data.color === StoneColor.White ? StoneColor.White : StoneColor.Black;
        const isPass = data.isPass === true;
        this.lastStep = Math.max(this.lastStep, step);
        this.emit<MoveMadePayload>(NetworkEventType.MoveMade, { x, y, color, step, isPass });
        break;
      }
      case 'player_joined':
        this.emit(NetworkEventType.PlayerJoined, data);
        break;
      case 'player_left':
        this.emit(NetworkEventType.PlayerLeft, data);
        break;
      case 'game_started':
        this.emit(NetworkEventType.GameStarted, data);
        break;
      // 服务端（apps/server/src/routes/rooms.ts）实际广播的终局消息类型为 game_end，
      // 此处同时兼容历史消息名 game_ended，避免终局消息落入 default 被丢弃
      case 'game_end':
      case 'game_ended':
        this.emit(NetworkEventType.GameEnded, data);
        break;
      case 'room_closed':
        this.emit(NetworkEventType.RoomClosed, data);
        break;
      case 'rematch':
        this.emit(NetworkEventType.Rematch, data);
        break;
      case 'player_ready':
        this.emit(NetworkEventType.PlayerReady, data);
        break;
      case 'rematch_invited':
        this.emit(NetworkEventType.RematchInvited, data);
        break;
      case 'rematch_declined':
        this.emit(NetworkEventType.RematchDeclined, data);
        break;
      case 'chat': {
        // 聊天广播：字段缺失时给出安全默认值，避免上层渲染出错
        const payload: ChatMessagePayload = {
          userId: typeof data.userId === 'string' ? data.userId : '',
          username: typeof data.username === 'string' ? data.username : '匿名玩家',
          text: typeof data.text === 'string' ? data.text : '',
          at: typeof data.at === 'string' ? data.at : new Date().toISOString(),
        };
        this.emit<ChatMessagePayload>(NetworkEventType.ChatMessage, payload);
        break;
      }
      case 'ping':
        this.socket?.send(JSON.stringify({ type: 'pong' }));
        break;
      case 'clock':
        // 本轮预留：倒计时事件后续接入
        break;
      default:
        break;
    }
  }

  /** 指数退避自动重连，携带当前 lastStep 请求增量续传 */
  private handleClose(): void {
    this.socket = null;
    if (!this.shouldReconnect) return;
    if (this.reconnectAttempts >= MAX_RECONNECT_ATTEMPTS) {
      // 重连次数耗尽，通知调用方连接建立失败，避免 connect() 悬而未决
      this.pendingConnect?.reject(new Error('连接失败：重连次数已达上限'));
      this.pendingConnect = null;
      return;
    }

    const delay = RECONNECT_BASE_DELAY * 2 ** this.reconnectAttempts;
    this.reconnectAttempts++;
    this.reconnectTimer = setTimeout(() => {
      this.openSocket();
    }, delay);
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  /** 将语义事件分发给订阅的 handler */
  private emit<T>(event: NetworkEventType, data: T): void {
    const handlers = this.eventHandlers.get(event);
    if (!handlers) return;
    for (const handler of handlers) {
      (handler as NetworkEventHandler<T>)(data);
    }
  }
}

/**
 * 内存版联机服务（供演示 / 单测），与 WebSocketNetworkService 保持同一接口。
 * 不产生真实网络交互，connect 直接返回一份静态房间快照。
 */
export class MockNetworkService implements INetworkService {
  private eventHandlers = new Map<string, Set<NetworkEventHandler>>();

  async connect(roomId: string, _lastStep = 0): Promise<RoomSnapshot> {
    const room: Room = {
      id: roomId,
      name: '本地测试房间',
      host: { id: 'mock-host', email: 'host@example.com', username: 'host' },
      boardSize: BoardSize.Small,
      hostColor: 'black',
      status: 'playing',
      createdAt: new Date().toISOString(),
    };
    return { room, moves: [], myColor: StoneColor.Black, status: 'playing' };
  }

  disconnect(): void {
    this.eventHandlers.clear();
  }

  async sendMove(_x: number, _y: number): Promise<void> {}

  async sendPass(): Promise<void> {}

  async sendResign(): Promise<void> {}

  sendChat(_message: string): Promise<void> {
    // 内存版无服务端，聊天不产生任何副作用
    return Promise.resolve();
  }

  on<T>(event: NetworkEventType, handler: NetworkEventHandler<T>): void {
    if (!this.eventHandlers.has(event)) {
      this.eventHandlers.set(event, new Set());
    }
    this.eventHandlers.get(event)!.add(handler as NetworkEventHandler);
  }

  off<T>(event: NetworkEventType, handler: NetworkEventHandler<T>): void {
    this.eventHandlers.get(event)?.delete(handler as NetworkEventHandler);
  }
}
