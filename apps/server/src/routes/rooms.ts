/**
 * 房间（联机对战）路由（挂载于 /api/rooms）。
 *
 * 由 Next.js 的 5 个 route.ts 迁移而来，并在此基础上实现联机对战能力：
 * - REST：房间列表 / 创建 / 详情 / 加入 / 离开 / 落子（含规则裁决与终局归档）；
 * - WS：GET /:id/ws 建立对局实时通道（快照同步、落子/进出/终局广播、心跳、断线宽限）。
 *
 * 服务端 → 客户端 WS 消息协议（type 字段取值）：
 * - snapshot       建连即发的全量/增量快照
 * - move_client    对手落子（含坐标、颜色、step）
 * - player_joined  有玩家加入/重连（重连时带 reconnect=true，仅用于刷新在线状态）
 * - player_left    有玩家离开（断线 5 秒后广播「未连接」；20 秒后判定踢出并收尾，期间重连不会误报）
 * - game_end       对局结束（含 result / winner / reason）
 * - room_closed    房间已解散（房主取消等待房间），随后连接被服务端关闭
 * - rematch        再来一局（清盘信号：同意邀请后置 playing，或对手离线时重新开放为 waiting）；
 *                  同意时会携带 hostColor（换边后的房主执子色，未换边时为原值），
 *                  对手离线重新开放为 waiting 的分支不携带该字段
 * - player_ready   访客已准备（房主据此解禁「开始棋局」）
 * - rematch_invited 对方发起再来一局邀请（含发起者 fromUserId、是否换边 swapColors）
 * - rematch_declined 再来一局邀请被拒绝（含拒绝者 byUserId）
 * - chat           聊天消息（由 POST /:id/chat 触发广播，含 userId / username / text / at）
 * - clock          预留类型，本轮不实现业务逻辑
 */
import { Hono } from 'hono';
import type { Context } from 'hono';
import { upgradeWebSocket } from '@hono/node-server';
import { isAuthRetryableFetchError } from '@supabase/supabase-js';
import type { SupabaseClient } from '@supabase/supabase-js';
import { DEFAULT_KOMI, GoGame, StoneColor, generateSGF } from '@go-game/core';
import type { BoardSize } from '@go-game/core';
import { createClient } from '../lib/supabase/server.js';
import { createAdminClient } from '../lib/supabase/admin.js';
import {
  addConnection,
  broadcast,
  cancelGrace,
  closeRoom,
  findConnection,
  getConnections,
  hasOtherConnection,
  removeConnection,
  scheduleGrace,
  touch,
} from '../lib/room-pool.js';
import type { RoomConnection } from '../lib/room-pool.js';

/** 房间状态（数据库枚举 room_status，取值由 BFF 管控） */
type RoomStatus = 'waiting' | 'playing' | 'finished' | 'aborted';

/**
 * games.result 枚举取值（数据库 public.game_result 的子集）。
 * 联机场景实际只会产生这四种：认输记 resign，数子按胜负记 black_win / white_win / draw。
 */
type GameResultCode = 'black_win' | 'white_win' | 'draw' | 'resign';

/**
 * 终局结果：把「入库枚举」「引擎/广播用的胜方颜色」「前端可读文案」三件事聚合在一起，
 * 避免和棋（无胜方）无法用单一 StoneColor 表达。
 */
interface GameOutcome {
  /** 写入 games.result 的枚举值 */
  result: GameResultCode;
  /** 胜方颜色；和棋为 null */
  winnerColor: StoneColor | null;
  /** 推送给前端的中文文案（不写入数据库） */
  text: string;
}

/** rooms 表行结构 */
interface RoomRow {
  id: string;
  host_id: string;
  guest_id: string | null;
  board_size: number;
  status: RoomStatus;
  host_color: 'black' | 'white';
  /** 是否在访客准备后自动开始对局；false 表示等待房主手动调用 start 接口开局 */
  auto_start: boolean;
  /** 访客是否已准备：访客显式点「准备」后置 true，房主才能开始对局 */
  guest_ready: boolean;
  /** 再来一局邀请的发起者 id；null 表示当前没有待处理的邀请 */
  rematch_requested_by: string | null;
  /** 本次再来一局邀请是否要求黑白互换：同意后据此翻转 host_color，处理后复位为 false */
  rematch_swap_colors: boolean;
  created_at: string;
  updated_at: string;
}

/** moves 表行结构 */
interface MoveRow {
  id: string;
  room_id: string;
  player_id: string;
  color: 'black' | 'white';
  x: number | null;
  y: number | null;
  step: number;
  is_pass: boolean;
  created_at: string;
}

/** WS 升级前鉴权通过的会话信息（前置中间件写入，upgradeWebSocket 回调读取） */
interface RoomSession {
  userId: string;
  roomId: string;
  myColor: StoneColor;
  room: RoomRow;
}

/**
 * 房间成员信息（snapshot.players 的元素），供前端成员卡片展示。
 * color 与 WS 协议保持一致使用字面量，避免前端引入引擎枚举。
 */
interface RoomPlayer {
  /** 用户 id */
  id: string;
  /** 昵称；profiles 缺失时回退为「匿名玩家」 */
  username: string;
  /** 执子颜色 */
  color: 'black' | 'white';
  /** 是否为房主 */
  isHost: boolean;
  /** 当前是否有 WebSocket 连接（以 BFF 连接池为准） */
  online: boolean;
}

/** 向 Hono 上下文注册 rooms 模块的会话变量，供类型安全的 set/get 使用 */
declare module 'hono' {
  interface ContextVariableMap {
    roomSession: RoomSession;
  }
}

/** 校验登录：成功返回用户 id；未登录返回 401，上游不可达返回 502 */
async function requireUser(c: Context): Promise<string | Response> {
  const supabase = await createClient(c);
  const {
    data: { user },
    error,
  } = await supabase.auth.getUser();
  if (error && isAuthRetryableFetchError(error)) {
    return c.json({ error: '认证服务暂时不可用，请稍后重试' }, 502);
  }
  if (!user) {
    return c.json({ error: 'Unauthorized' }, 401);
  }
  return user.id;
}

/** 根据请求者身份推导其在房间内的执子颜色；非参与者返回 null */
function colorOfUser(room: RoomRow, userId: string): StoneColor | null {
  const hostIsBlack = room.host_color === 'black';
  if (room.host_id === userId) {
    return hostIsBlack ? StoneColor.Black : StoneColor.White;
  }
  if (room.guest_id === userId) {
    return hostIsBlack ? StoneColor.White : StoneColor.Black;
  }
  return null;
}

/** 把引擎 StoneColor 归一为 WS 协议中的颜色字面量 */
function colorLiteral(color: StoneColor): 'black' | 'white' {
  return color === StoneColor.Black ? 'black' : 'white';
}

/**
 * 构造 WS 快照中的房间成员列表：房主恒有一项，已加入的访客存在时追加一项。
 *
 * @param room 房间行（host_color 决定房主执子，访客取其相反色）
 * @param usernameById profiles 一次 in() 查询得到的「用户 id → 昵称」映射
 * @param onlineUserIds 当前连接池中的在线用户 id 集合
 * @returns 供 snapshot.players 使用的成员列表
 */
function buildRoomPlayers(
  room: RoomRow,
  usernameById: Map<string, string>,
  onlineUserIds: Set<string>,
): RoomPlayer[] {
  const players: RoomPlayer[] = [
    {
      id: room.host_id,
      username: usernameById.get(room.host_id) ?? '匿名玩家',
      color: room.host_color,
      isHost: true,
      online: onlineUserIds.has(room.host_id),
    },
  ];

  if (room.guest_id) {
    // 访客颜色与落子/鉴权口径保持一致，统一复用 colorOfUser（此处 guest_id 必非空，返回值非 null）
    const guestColor = colorOfUser(room, room.guest_id) ?? StoneColor.White;
    players.push({
      id: room.guest_id,
      username: usernameById.get(room.guest_id) ?? '匿名玩家',
      color: colorLiteral(guestColor),
      isHost: false,
      online: onlineUserIds.has(room.guest_id),
    });
  }

  return players;
}

/** 从房间推导黑白双方的玩家 id（host_color 决定 host 执黑或执白，guest 恒为相反色） */
function playerIdsByColor(room: RoomRow): { blackId: string; whiteId: string } {
  const hostIsBlack = room.host_color === 'black';
  return {
    blackId: hostIsBlack ? room.host_id : (room.guest_id ?? ''),
    whiteId: hostIsBlack ? (room.guest_id ?? '') : room.host_id,
  };
}

/**
 * 依据房间与全部落子重建棋局：新建 GoGame 后按 step 顺序重放普通落子与停手。
 *
 * 两种场景复用同一套重放逻辑：落子接口据此裁决当前行棋方与 step；
 * 玩家中途主动退出时据此刻画退出瞬间的棋局，作为归档快照来源。
 * 传入的 moves 需已按 step 升序排列；落子写库前已通过合法性校验，重放结果可信。
 *
 * @param room 房间行（取其 board_size）
 * @param moves 该房间的全部落子（按 step 升序）
 * @returns 与库中落子序列一致的引擎实例
 */
function rebuildGame(room: RoomRow, moves: MoveRow[]): GoGame {
  const game = new GoGame(room.board_size as BoardSize);
  for (const m of moves) {
    // 停手与普通落子分别重放；历史落子已校验过，故忽略 placeStone 的返回值
    if (m.is_pass) {
      game.pass();
    } else {
      game.placeStone(m.x as number, m.y as number);
    }
  }
  return game;
}

/**
 * 数子终局结果：按黑白得分（白方得分已含贴目）判定胜方，平分判和棋。
 * @param blackScore 黑方得分（黑地 + 白提子）
 * @param whiteScore 白方得分（白地 + 黑提子 + 贴目）
 */
function buildScoringOutcome(blackScore: number, whiteScore: number): GameOutcome {
  const margin = Math.abs(blackScore - whiteScore).toFixed(1);
  if (blackScore > whiteScore) {
    return { result: 'black_win', winnerColor: StoneColor.Black, text: `黑方胜 ${margin} 目` };
  }
  if (blackScore < whiteScore) {
    return { result: 'white_win', winnerColor: StoneColor.White, text: `白方胜 ${margin} 目` };
  }
  // 贴目 6.5 下实际不会出现平分，仍显式处理以保证语义完整
  return { result: 'draw', winnerColor: null, text: '和棋' };
}

/**
 * 终局处理：将引擎状态标记为终局后归档到 games（service_role）、置 rooms.status='finished'，
 * 并向房间广播 game_end。
 *
 * 数据库 games.result 是枚举 public.game_result，只能写入 black_win / white_win / draw / resign；
 * 中文文案（outcome.text）仅用于 WebSocket 广播，不入库。
 */
async function finishGame(
  room: RoomRow,
  game: GoGame,
  outcome: GameOutcome,
  reason: 'pass' | 'resign' | 'leave',
): Promise<void> {
  // 数子终局：无死子标记流程，直接以引擎实时目数 + 贴目判定
  const territory = game.calculateTerritory();

  // 把终局结果回写进引擎状态，使 serialize() 输出终局快照（引擎本身无「设置比赛结果」的公开 API）；
  // 和棋时 winner 置 null
  game.deserialize(
    JSON.stringify({
      ...game.getState(),
      isGameOver: true,
      winner: outcome.winnerColor,
      territory,
    }),
  );

  const { blackId, whiteId } = playerIdsByColor(room);
  // 断言为默认泛型的 SupabaseClient，规避 createAdminClient 返回类型泛型未实例化导致的 insert/update 参数被推断为 never
  const admin = (await createAdminClient()) as SupabaseClient;

  // room_id / board_size / started_at / move_count 均为必填或需显式赋值，缺任意一项都会导致归档失败
  const { error: gameErr } = await admin.from('games').insert({
    room_id: room.id,
    black_id: blackId,
    white_id: whiteId,
    // 和棋无胜者
    winner_id:
      outcome.winnerColor === null
        ? null
        : outcome.winnerColor === StoneColor.Black
          ? blackId
          : whiteId,
    result: outcome.result,
    board_size: room.board_size,
    sgf_data: generateSGF(room.board_size, game.getState().moveHistory, DEFAULT_KOMI),
    game_data: game.serialize(),
    komi: DEFAULT_KOMI,
    // 对局起始时间取房间创建时间（库中无 joined_at，误差可接受且零额外查询）
    started_at: room.created_at,
    // 实际总手数，避免 move_count 恒为默认 0
    move_count: game.getState().moveHistory.length,
  });
  if (gameErr) {
    console.error('[rooms] 归档 games 失败:', gameErr);
  }

  const { error: roomErr } = await admin
    .from('rooms')
    .update({ status: 'finished' })
    .eq('id', room.id);
  if (roomErr) {
    console.error('[rooms] 更新房间状态失败:', roomErr);
  }

  // 广播保留中文文案（前端契约不变），并附带枚举值供将来做样式区分
  broadcast(room.id, {
    type: 'game_end',
    result: outcome.text,
    resultCode: outcome.result,
    winner: outcome.winnerColor,
    reason,
  });
}

/**
 * 断线「踢出」阶段（断线 20 秒后仍无连接）：按库中最新状态做不可逆收尾。
 *
 * 与「未连接」广播（断线 5 秒）分开执行，给对手留出 15 秒的恢复窗口：
 * - waiting：释放访客座位，房间回到「等待对手加入」；
 * - playing：置 aborted 并广播 game_end（断线不等于认输，不做胜负结算）；
 * - finished / aborted：不做状态变更（房间交给定时清理）。
 *
 * 用库中状态而非建连快照，避免 20 秒内房间已正常结束却被覆盖成中断。
 */
async function handleKickTimeout(roomId: string, userId: string): Promise<void> {
  const admin = (await createAdminClient()) as SupabaseClient;
  const { data } = await admin.from('rooms').select('status, guest_id').eq('id', roomId).single();
  // 房间已被清理/解散时无需任何收尾
  if (!data) return;

  // 等待阶段：释放访客座位，避免房主对着空位开局（新访客可重新加入）
  if (data.status === 'waiting') {
    await releaseWaitingSeatIfGuest(roomId, userId);
    return;
  }

  // 断线超时只置 aborted、不做胜负结算：断线可能是网络异常而非主观认输，
  // 无法确认玩家真实意图，若自动判负会产生非本人意愿的败绩，故仅广播中断供前端提示
  if (data.status !== 'playing') return;

  await admin.from('rooms').update({ status: 'aborted' }).eq('id', roomId);
  broadcast(roomId, { type: 'game_end', winner: null, result: '对局中断', reason: 'disconnect' });
}

/**
 * 等待阶段访客断线时释放座位（清空 guest_id）。
 *
 * 与 REST 离房语义保持一致：访客关闭页面后房间应回到「等待对手加入」，
 * 否则房主可能对着已离线的空位直接开局。仅在房间仍为 waiting 且断线者正是
 * 当前 guest 时生效；异常只记录日志，不影响 WebSocket 关闭流程。
 *
 * @param roomId 房间 id
 * @param userId 断线的用户 id
 */
async function releaseWaitingSeatIfGuest(roomId: string, userId: string): Promise<void> {
  try {
    const admin = (await createAdminClient()) as SupabaseClient;
    // 以库中最新的 status / guest_id 判断，避免使用建连时的房间快照造成误释放
    const { data } = await admin.from('rooms').select('status, guest_id').eq('id', roomId).single();
    if (!data || data.status !== 'waiting' || data.guest_id !== userId) return;

    // 带上 guest_id 条件作为乐观锁，避免并发下清掉新加入者的座位；
    // 座位与准备状态一并清空，否则新访客加入前房间会残留「已准备」的假象
    const { error } = await admin
      .from('rooms')
      .update({ guest_id: null, guest_ready: false })
      .eq('id', roomId)
      .eq('guest_id', userId);
    if (error) {
      console.error('[rooms] 断线释放访客座位失败:', error);
    }
  } catch (err) {
    console.error('[rooms] 断线释放访客座位异常:', err);
  }
}

const rooms = new Hono();

/** 房间列表：仅返回 waiting 公开房间，并批量附带房主 username */
rooms.get('/', async (c) => {
  const supabase = await createClient(c);
  const { data: roomsData, error } = await supabase
    .from('rooms')
    .select('*')
    .eq('status', 'waiting')
    .order('created_at', { ascending: false });

  if (error) {
    return c.json({ error: error.message }, 500);
  }

  const roomsList = (roomsData ?? []) as RoomRow[];
  if (roomsList.length === 0) {
    return c.json({ rooms: [] });
  }

  // 批量查询房主 username，避免逐房间 N+1 查询
  const hostIds = roomsList.map((r) => r.host_id);
  const { data: profilesData } = await supabase
    .from('profiles')
    .select('id, username')
    .in('id', hostIds);

  const profiles = profilesData ?? [];
  const usernameById = new Map<string, string>();
  for (const p of profiles as { id: string; username: string }[]) {
    usernameById.set(p.id, p.username);
  }

  const result = roomsList.map((r) => ({
    ...r,
    host_username: usernameById.get(r.host_id) ?? null,
  }));
  return c.json({ rooms: result });
});

/**
 * 创建房间（幂等）：校验登录与棋盘大小，host 默认执黑。
 * 可选 auto_start 控制开局时机：true 表示对手加入即开局，缺省/false 表示等待房主手动开始。
 *
 * 同一房主最多保留一个 waiting 房间，采用「查 → 插 → 冲突回查」三段式：
 * 1. 先查该房主已有的 waiting 房间：重复点击/刷新等普通重复提交直接复用，避免大厅出现多个等待房间；
 * 2. 未命中才真正 insert；
 * 3. 若 insert 命中唯一索引（23505，说明并发请求已先插入），回查一次并返回该房间，
 *    让并发场景与普通重复点击的表现一致，同时兼容数据库层的唯一约束兜底。
 */
rooms.post('/', async (c) => {
  const userId = await requireUser(c);
  if (typeof userId !== 'string') return userId;

  const { board_size, auto_start } = await c.req.json();
  if (![9, 13, 19].includes(board_size)) {
    return c.json({ error: '棋盘大小仅支持 9 / 13 / 19' }, 400);
  }

  const supabase = await createClient(c);

  // 第一段：查已有 waiting 房间（按创建时间倒序，保证返回最新一条）
  const { data: existing, error: queryErr } = await supabase
    .from('rooms')
    .select('*')
    .eq('host_id', userId)
    .eq('status', 'waiting')
    .order('created_at', { ascending: false })
    .limit(1);

  if (queryErr) {
    return c.json({ error: queryErr.message }, 500);
  }
  if (existing && existing.length > 0) {
    return c.json({ room: existing[0], reused: true });
  }

  // 第二段：无等待房间才插入
  const { data, error } = await supabase
    .from('rooms')
    .insert({
      host_id: userId,
      board_size,
      status: 'waiting',
      host_color: 'black',
      // 仅显式 true 才开启自动开局，其余（undefined / 非布尔）一律按 false 处理
      auto_start: auto_start === true,
    })
    .select()
    .single();

  if (error) {
    // 第三段：唯一索引冲突（23505）代表并发请求已先插入，回查并复用，避免把并发暴露为用户错误
    if (error.code === '23505') {
      const { data: concurrent } = await supabase
        .from('rooms')
        .select('*')
        .eq('host_id', userId)
        .eq('status', 'waiting')
        .order('created_at', { ascending: false })
        .limit(1);
      if (concurrent && concurrent.length > 0) {
        return c.json({ room: concurrent[0], reused: true });
      }
    }
    return c.json({ error: error.message }, 500);
  }
  return c.json({ room: data, reused: false });
});

/** 房间详情：房间信息 + 按 step 升序的落子列表 */
rooms.get('/:id', async (c) => {
  const id = c.req.param('id');
  const supabase = await createClient(c);

  const { data: roomData, error: roomErr } = await supabase
    .from('rooms')
    .select('*')
    .eq('id', id)
    .single();
  if (roomErr || !roomData) {
    return c.json({ error: '房间不存在' }, 404);
  }

  const { data: movesData } = await supabase
    .from('moves')
    .select('*')
    .eq('room_id', id)
    .order('step', { ascending: true });

  return c.json({ room: roomData, moves: movesData ?? [] });
});

/** 加入房间：仅 waiting 且请求者非 host；写入 guest_id，并按房间 auto_start 配置决定是否立即开局 */
rooms.post('/:id/join', async (c) => {
  const userId = await requireUser(c);
  if (typeof userId !== 'string') return userId;

  const id = c.req.param('id');
  const supabase = await createClient(c);

  const { data: roomData, error: roomErr } = await supabase
    .from('rooms')
    .select('*')
    .eq('id', id)
    .single();
  if (roomErr || !roomData) {
    return c.json({ error: '房间不存在' }, 404);
  }
  const room = roomData as RoomRow;

  if (room.status !== 'waiting') {
    return c.json({ error: '该房间已开始或已结束' }, 409);
  }
  if (room.host_id === userId) {
    return c.json({ error: '不能加入自己的房间' }, 400);
  }

  // 加入者此刻还不是 guest，RLS 的 UPDATE 策略（uid = host_id 或 guest_id）会拒绝
  // 其写入，故此处使用 service_role 特权客户端；同时用「等待中且无客」作乐观锁防止并发加入
  //
  // auto_start 语义已调整为「访客准备后自动开局」：加入时统一保持 waiting 并标记未准备，
  // 真正开局由访客调用 /ready（自动开局房间在准备成功时置 playing）或房主调用 /start 触发，
  // 这样房主不会在对手刚进房、尚未准备时就被动进入对局。
  const admin = (await createAdminClient()) as SupabaseClient;
  const { data: updated, error: updateErr } = await admin
    .from('rooms')
    .update({ guest_id: userId, guest_ready: false, status: 'waiting' })
    .eq('id', id)
    .eq('status', 'waiting')
    .is('guest_id', null)
    .select()
    .single();
  if (updateErr) {
    return c.json({ error: '加入失败，房间可能已被他人加入' }, 409);
  }

  // 广播附带加入者昵称与执子颜色：前端成员卡片据此直接渲染，无需再额外请求 profile。
  // 昵称查询失败时降级为「匿名玩家」，不影响加入流程本身。
  const { data: profile } = await supabase
    .from('profiles')
    .select('username')
    .eq('id', userId)
    .maybeSingle();
  const username = (profile as { username?: string } | null)?.username ?? '匿名玩家';

  // 加入者此时已写入 guest_id，colorOfUser 必返回非空；?? 仅用于满足类型收窄
  const guestColor = colorOfUser(updated as RoomRow, userId) ?? StoneColor.White;

  // 广播附带房间最新状态与加入者：加入后恒为 waiting（访客尚未准备），
  // 前端据此展示「对手已加入，等待其准备」，开局通知由 /ready 或 /start 单独发出
  broadcast(id, {
    type: 'player_joined',
    userId,
    guestId: userId,
    status: 'waiting',
    username,
    color: colorLiteral(guestColor),
  });
  return c.json({ room: updated });
});

/**
 * 访客准备：等待阶段的访客显式声明「可以开局」，房主的「开始棋局」据此解禁。
 *
 * 仅对访客生效（D1）：房主通过「开始」表达就绪，无需再额外点一次准备。
 * auto_start 房间在准备成功后直接开局（auto_start 语义由「加入即开局」调整为「准备后自动开局」），
 * 其余房间保持 waiting，由房主稍后调用 /start 手动开局。
 */
rooms.post('/:id/ready', async (c) => {
  const userId = await requireUser(c);
  if (typeof userId !== 'string') return userId;

  const id = c.req.param('id');
  const supabase = await createClient(c);

  const { data: roomData, error: roomErr } = await supabase
    .from('rooms')
    .select('*')
    .eq('id', id)
    .single();
  if (roomErr || !roomData) {
    return c.json({ error: '房间不存在' }, 404);
  }
  const room = roomData as RoomRow;

  if (room.status !== 'waiting') {
    return c.json({ error: '对局已开始或已结束' }, 409);
  }
  // 只有已占座的访客才能准备；房主无需准备（其「开始」即就绪）
  if (room.guest_id !== userId) {
    return c.json({ error: '仅访客可准备' }, 403);
  }

  // 自动开局房间在准备的同时直接置为 playing，省去房主再点一次「开始」；
  // 访客已是房间参与者，UPDATE 策略允许其写入，故使用用户态客户端
  const patch: Partial<RoomRow> = { guest_ready: true };
  if (room.auto_start) {
    patch.status = 'playing';
  }

  const { data: updated, error: updateErr } = await supabase
    .from('rooms')
    .update(patch)
    .eq('id', id)
    .select()
    .single();
  if (updateErr) {
    return c.json({ error: updateErr.message }, 500);
  }

  // 先广播准备事件让房主解禁「开始棋局」；自动开局房间再补一条开局事件
  broadcast(id, { type: 'player_ready', userId });
  if (room.auto_start) {
    broadcast(id, { type: 'game_started', roomId: id });
  }
  return c.json({ room: updated });
});

/**
 * 手动开局：仅房主可在「访客已准备且在线」的等待房间中触发对局开始。
 *
 * 之所以限定房主：开局时机属于房主的房间控制权，访客只能准备与等待；
 * 且若允许访客开局，会出现「房主还没准备好就被拉入对局」的体验问题。
 * 三重校验（空位 / 未准备 / 已离线）分别给出不同文案，避免把「对手掉线」
 * 误提示为「尚未准备」，方便前端给出准确引导。
 */
rooms.post('/:id/start', async (c) => {
  const userId = await requireUser(c);
  if (typeof userId !== 'string') return userId;

  const id = c.req.param('id');
  const supabase = await createClient(c);

  const { data: roomData, error: roomErr } = await supabase
    .from('rooms')
    .select('*')
    .eq('id', id)
    .single();
  if (roomErr || !roomData) {
    return c.json({ error: '房间不存在' }, 404);
  }
  const room = roomData as RoomRow;

  if (room.host_id !== userId) {
    return c.json({ error: '仅房主可开始对局' }, 403);
  }
  if (room.status !== 'waiting') {
    return c.json({ error: '对局已开始或已结束' }, 409);
  }
  if (!room.guest_id) {
    return c.json({ error: '对手尚未加入' }, 409);
  }
  const guestId = room.guest_id;
  if (!room.guest_ready) {
    return c.json({ error: '对手尚未准备' }, 409);
  }
  // 在线判定一律以 WS 连接池为准（D5）：座位字段无法反映「关标签页」这类断线，
  // 只有持有实时连接的对手才能被拉入对局，避免对幽灵座位开局
  const guestOnline = getConnections(id).some((conn) => conn.userId === guestId);
  if (!guestOnline) {
    return c.json({ error: '对手已离线' }, 409);
  }

  // status 由 waiting → playing，房主是房间参与者，UPDATE 策略允许其写入，故用用户态客户端
  const { data: updated, error: updateErr } = await supabase
    .from('rooms')
    .update({ status: 'playing' })
    .eq('id', id)
    .select()
    .single();
  if (updateErr) {
    return c.json({ error: updateErr.message }, 500);
  }

  // 双方均需收到开局通知：房主据此结束等待态，访客据此离开「等待房主开始」页面
  broadcast(id, { type: 'game_started', roomId: id });
  return c.json({ room: updated });
});

/**
 * 发起再来一局邀请（终局后房主与访客均可发起）。
 *
 * 双方合意模型：本接口只负责「邀请」，真正重开发生在对方 /accept，
 * 因此单方点击不会再强制把离线对手拉进新局。
 *
 * - 对手在线：把发起者写入 rematch_requested_by（落库以便刷新后恢复，D2），
 *   广播 rematch_invited，等待对方同意或拒绝；
 * - 对手离线：房主侧把房间重新开放（清空落子与访客座位，回到 waiting），
 *   访客侧由于房间归属无法转移（D4），直接 409 引导返回大厅。
 */
rooms.post('/:id/rematch/request', async (c) => {
  const userId = await requireUser(c);
  if (typeof userId !== 'string') return userId;

  const id = c.req.param('id');
  const supabase = await createClient(c);

  const { data: roomData, error: roomErr } = await supabase
    .from('rooms')
    .select('*')
    .eq('id', id)
    .single();
  if (roomErr || !roomData) {
    return c.json({ error: '房间不存在' }, 404);
  }
  const room = roomData as RoomRow;

  // 仅房间参与者（房主或访客）可发起
  if (!colorOfUser(room, userId)) {
    return c.json({ error: '非本房间参与者' }, 403);
  }
  // 仅终局（finished / aborted）可邀请，进行中或等待中的房间不允许清盘
  if (room.status !== 'finished' && room.status !== 'aborted') {
    return c.json({ error: '对局尚未结束' }, 409);
  }

  const isHost = room.host_id === userId;
  // 房主与访客互为对手；房主发起时对手可能已离席（guest_id 为 null）
  const opponentId = isHost ? room.guest_id : room.host_id;
  // 在线判定一律以 WS 连接池为准（D5）：座位字段无法反映「关标签页」这类断线
  const opponentOnline =
    opponentId !== null && getConnections(id).some((conn) => conn.userId === opponentId);

  // 邀请方可选择「下一局黑白互换」：缺失 / 非 true 一律按不换边处理，与请求体解析失败同义
  const body = (await c.req.json().catch(() => ({}))) as { swapColors?: boolean };
  const swapColors = body.swapColors === true;

  // 邀请与重开属于房间管理动作，用 service_role 避免依赖 RLS 对房间更新的策略细节
  const admin = (await createAdminClient()) as SupabaseClient;

  if (opponentId && opponentOnline) {
    const { error: updateErr } = await admin
      .from('rooms')
      .update({ rematch_requested_by: userId, rematch_swap_colors: swapColors })
      .eq('id', id);
    if (updateErr) {
      return c.json({ error: updateErr.message }, 500);
    }
    // 由对方界面弹出「同意 / 拒绝」，fromUserId 供其区分是房主还是访客发起，
    // swapColors 让被邀请方在同意前就知道这一局是否交换黑白
    broadcast(id, { type: 'rematch_invited', fromUserId: userId, swapColors });
    return c.json({ success: true });
  }

  // 对手已离线：访客没有可重开的房间（host_id 不可转移），只能返回大厅
  if (!isHost) {
    return c.json({ error: '房主已离开，请返回大厅' }, 409);
  }

  // 房主重开：删除落子让新一局从空盘开始，并清空访客座位与准备状态，避免把离线幽灵带回新局。
  // 该分支不换边：换边需要对手同意，而此刻对手已离线，故 rematch_swap_colors 一并复位
  const { error: delErr } = await admin.from('moves').delete().eq('room_id', id);
  if (delErr) {
    return c.json({ error: delErr.message }, 500);
  }

  const { data: updated, error: updateErr } = await admin
    .from('rooms')
    .update({
      guest_id: null,
      guest_ready: false,
      rematch_requested_by: null,
      rematch_swap_colors: false,
      status: 'waiting',
    })
    .eq('id', id)
    .select()
    .single();
  if (updateErr) {
    return c.json({ error: updateErr.message }, 500);
  }

  // reopened 标记让前端区分「清空座位重新开放」与普通重开；房间随后重新出现在大厅供新对手加入
  broadcast(id, { type: 'rematch', status: 'waiting', reopened: true });
  return c.json({ room: updated, reopened: true });
});

/**
 * 同意再来一局邀请：仅被邀请方可调用。
 *
 * 同意即视为双方愿开始新对局（D3），不再要求二次准备：
 * 复核发起者仍在线后删除落子、撤销邀请并直接置 playing，广播清盘与开局事件。
 */
rooms.post('/:id/rematch/accept', async (c) => {
  const userId = await requireUser(c);
  if (typeof userId !== 'string') return userId;

  const id = c.req.param('id');
  const supabase = await createClient(c);

  const { data: roomData, error: roomErr } = await supabase
    .from('rooms')
    .select('*')
    .eq('id', id)
    .single();
  if (roomErr || !roomData) {
    return c.json({ error: '房间不存在' }, 404);
  }
  const room = roomData as RoomRow;

  if (!colorOfUser(room, userId)) {
    return c.json({ error: '非本房间参与者' }, 403);
  }

  const inviterId = room.rematch_requested_by;
  // 邀请必须存在且不能由发起者自己同意（否则等于单方强制重开）
  if (!inviterId || inviterId === userId) {
    return c.json({ error: '没有待处理的邀请' }, 409);
  }

  const admin = (await createAdminClient()) as SupabaseClient;

  // 复核发起者仍在连接池中：对方可能已关闭页面，不能把离线玩家拉进新局
  const inviterOnline = getConnections(id).some((conn) => conn.userId === inviterId);
  if (!inviterOnline) {
    // 撤销失效邀请，避免双方界面一直停留在「等待对方同意」
    const { error: clearErr } = await admin
      .from('rooms')
      .update({ rematch_requested_by: null })
      .eq('id', id);
    if (clearErr) {
      console.error('[rooms] 撤销失效再来一局邀请失败:', clearErr);
    }
    return c.json({ error: '对方已离开' }, 409);
  }

  // 清空落子让棋盘归零；rematch 广播作为前端清盘信号
  const { error: delErr } = await admin.from('moves').delete().eq('room_id', id);
  if (delErr) {
    return c.json({ error: delErr.message }, 500);
  }

  // 邀请方在发起时选定了「是否换边」，同意即视为对该选择背书：为 true 时翻转 host_color，
  // 访客颜色恒为相反色会随之互换；未选则保持原色
  const swapColors = room.rematch_swap_colors === true;
  const nextHostColor: 'black' | 'white' = swapColors
    ? room.host_color === 'black'
      ? 'white'
      : 'black'
    : room.host_color;

  const { data: updated, error: updateErr } = await admin
    .from('rooms')
    .update({
      rematch_requested_by: null,
      rematch_swap_colors: false,
      status: 'playing',
      host_color: nextHostColor,
    })
    .eq('id', id)
    .select()
    .single();
  if (updateErr) {
    return c.json({ error: updateErr.message }, 500);
  }

  // 始终下发当前的房主执子色：前端据此（叠加 isHost）推导本方颜色，未换边时写回原值等价无操作
  broadcast(id, { type: 'rematch', status: 'playing', hostColor: nextHostColor });
  broadcast(id, { type: 'game_started', roomId: id });
  return c.json({ room: updated });
});

/**
 * 拒绝再来一局邀请：仅被邀请方可调用。
 *
 * 撤销邀请并广播 rematch_declined，双方留在终局面板，可再次发起邀请。
 */
rooms.post('/:id/rematch/decline', async (c) => {
  const userId = await requireUser(c);
  if (typeof userId !== 'string') return userId;

  const id = c.req.param('id');
  const supabase = await createClient(c);

  const { data: roomData, error: roomErr } = await supabase
    .from('rooms')
    .select('*')
    .eq('id', id)
    .single();
  if (roomErr || !roomData) {
    return c.json({ error: '房间不存在' }, 404);
  }
  const room = roomData as RoomRow;

  if (!colorOfUser(room, userId)) {
    return c.json({ error: '非本房间参与者' }, 403);
  }

  const inviterId = room.rematch_requested_by;
  // 只有被邀请方可以拒绝；无邀请或邀请由自己发起时视为无效操作
  if (!inviterId || inviterId === userId) {
    return c.json({ error: '没有待处理的邀请' }, 409);
  }

  const admin = (await createAdminClient()) as SupabaseClient;
  const { error: updateErr } = await admin
    .from('rooms')
    .update({ rematch_requested_by: null, rematch_swap_colors: false })
    .eq('id', id);
  if (updateErr) {
    return c.json({ error: updateErr.message }, 500);
  }

  broadcast(id, { type: 'rematch_declined', byUserId: userId });
  return c.json({ success: true });
});

/**
 * 离开房间：
 * - waiting 时房主离开 → 删除房间；访客离开 → 清空 guest_id 回到「等待对手加入」；
 * - playing 时任一参与者主动退出即判负结算（result=resign）；其余 403。
 * 注意与断线超时区分：断线超时仅置 aborted，不做胜负结算。
 */
rooms.post('/:id/leave', async (c) => {
  const userId = await requireUser(c);
  if (typeof userId !== 'string') return userId;

  const id = c.req.param('id');
  const supabase = await createClient(c);

  const { data: roomData, error: roomErr } = await supabase
    .from('rooms')
    .select('*')
    .eq('id', id)
    .single();
  if (roomErr || !roomData) {
    return c.json({ error: '房间不存在' }, 404);
  }
  const room = roomData as RoomRow;

  // waiting：房主离开删除房间（DELETE 策略仅 host 可用）；
  // 访客离开只清空 guest_id 并保持 waiting，让房主回到「等待对手加入」、房间继续对大厅可见
  if (room.status === 'waiting') {
    if (room.host_id === userId) {
      // 先删除、成功后再广播解散：避免删除失败却已经通知对方「房间已解散」，
      // 造成访客收到解散弹窗但房间其实还挂在大厅的状态错乱
      const { error: delErr } = await supabase.from('rooms').delete().eq('id', id);
      if (delErr) {
        // 23503 = 外键冲突：该房间已被 games.room_id 归档引用
        //（对局结束后「再来一局」重新开放为 waiting 的房间会命中）。
        // 历史战绩必须保留，故不物理删除，改为把房间关闭（status=finished）：
        // 大厅只展示 waiting，房间随即从列表消失，交由定时清理按 TTL 处理
        if (delErr.code === '23503') {
          const admin = (await createAdminClient()) as SupabaseClient;
          const { error: closeErr } = await admin
            .from('rooms')
            .update({
              status: 'finished',
              guest_id: null,
              guest_ready: false,
              rematch_requested_by: null,
              rematch_swap_colors: false,
            })
            .eq('id', id);
          if (closeErr) {
            return c.json({ error: closeErr.message }, 500);
          }
        } else {
          return c.json({ error: delErr.message }, 500);
        }
      }
      // 先广播解散通知，让仍在等待页的对方能收到提示；随后关闭该房间所有连接
      broadcast(id, { type: 'room_closed', reason: 'host_cancelled' });
      closeRoom(id);
      return c.json({ success: true });
    }

    if (room.guest_id === userId) {
      // 清空 guest_id 是「把房间恢复为可加入」的管理性写入，用 service_role 避免
      // 依赖 RLS 对「访客自我移除」这类特殊更新的策略细节；状态保持 waiting。
      // guest_ready 必须一并清空，否则新访客加入前房间会残留「已准备」状态
      const admin = (await createAdminClient()) as SupabaseClient;
      const { error: updateErr } = await admin
        .from('rooms')
        .update({ guest_id: null, guest_ready: false })
        .eq('id', id);
      if (updateErr) {
        return c.json({ error: updateErr.message }, 500);
      }
      // 房主据此撤下「对手已加入」并恢复等待态
      broadcast(id, { type: 'player_left', userId });
      return c.json({ success: true });
    }

    return c.json({ error: '仅房主可取消等待中的房间' }, 403);
  }

  // playing：任一参与者主动退出即判负结算（退出等同认输），而非只把对局置为中断
  if (room.status === 'playing' && (room.host_id === userId || room.guest_id === userId)) {
    const myColor = colorOfUser(room, userId);
    // 上面的判断已锁定参与者，colorOfUser 理论上必非空；此处仅作防御
    if (!myColor) {
      return c.json({ error: '非本房间参与者' }, 403);
    }

    // 读取该房间全部落子并按 step 升序重放，还原退出瞬间的权威棋局，作为归档快照
    const { data: movesData } = await supabase
      .from('moves')
      .select('*')
      .eq('room_id', id)
      .order('step', { ascending: true });
    const game = rebuildGame(room, (movesData ?? []) as MoveRow[]);

    // 退出方判负、对手获胜；text 只写客观结果（「黑方/白方中盘胜」），
    // 视角化提示（如「对手退出对局」）由前端依据 reason='leave' 定制，避免服务端预设立场
    const opponentColor = myColor === StoneColor.Black ? StoneColor.White : StoneColor.Black;
    const opponentName = opponentColor === StoneColor.Black ? '黑方' : '白方';

    // 先广播 player_left 让前端更新在线状态，再走统一终局流程：
    // finishGame 会写入 games（result=resign）、置 rooms.status='finished' 并广播 game_end{reason:'leave'}。
    // 之所以必须结算而非置 aborted：主动退出是明确的认输行为，战绩应正常落库，
    // 否则对局会变成无胜负的「中断」，对手无法获得应得的胜利记录。
    broadcast(id, { type: 'player_left', userId });
    await finishGame(
      room,
      game,
      { result: 'resign', winnerColor: opponentColor, text: `${opponentName}中盘胜` },
      'leave',
    );

    // 结算完成（rooms.status 已为 finished）后再清空离席者座位，避免终局面板或下一局出现幽灵座位。
    // 房主离席保留 host_id：房间归属始终跟随房主、不因离席转移（避免引入房间过户）；
    // 仅访客离席时清空 guest_id 与准备状态。此处不再广播额外事件，player_left 已在结算前发出。
    if (room.guest_id === userId) {
      const admin = (await createAdminClient()) as SupabaseClient;
      const { error: clearErr } = await admin
        .from('rooms')
        .update({ guest_id: null, guest_ready: false })
        .eq('id', id);
      if (clearErr) {
        console.error('[rooms] 清理离席访客座位失败:', clearErr);
      }
    }
    return c.json({ success: true });
  }

  return c.json({ error: '当前状态无法离开房间' }, 403);
});

/** 落子/停手/认输：鉴权、重建棋局、规则裁决、写库、广播与终局归档 */
rooms.post('/:id/moves', async (c) => {
  const userId = await requireUser(c);
  if (typeof userId !== 'string') return userId;

  const id = c.req.param('id');
  const { action, x, y } = await c.req.json();

  const supabase = await createClient(c);
  const { data: roomData, error: roomErr } = await supabase
    .from('rooms')
    .select('*')
    .eq('id', id)
    .single();
  if (roomErr || !roomData) {
    return c.json({ error: '房间不存在' }, 404);
  }
  const room = roomData as RoomRow;

  if (room.status !== 'playing') {
    return c.json({ error: '对局未在进行中' }, 409);
  }

  const myColor = colorOfUser(room, userId);
  if (!myColor) {
    return c.json({ error: '非本房间参与者' }, 403);
  }

  // 读取全部落子并重建棋局，以引擎权威状态裁决当前行棋方与 step
  const { data: movesData } = await supabase
    .from('moves')
    .select('*')
    .eq('room_id', id)
    .order('step', { ascending: true });
  const moves = (movesData ?? []) as MoveRow[];

  const game = rebuildGame(room, moves);

  const currentColor = game.getCurrentPlayer();
  // 终局结果与结束方式：仅当本请求触发终局时被赋值
  let outcome: GameOutcome | null = null;
  let finishReason: 'pass' | 'resign' | null = null;

  if (action === 'move') {
    // 行棋方校验：仅轮到请求者时允许落子
    if (currentColor !== myColor) {
      return c.json({ error: '还没轮到你落子' }, 403);
    }
    if (!Number.isInteger(x) || !Number.isInteger(y)) {
      return c.json({ error: '缺少合法坐标' }, 400);
    }

    const placeResult = game.placeStone(x as number, y as number);
    if (!placeResult.success) {
      return c.json({ error: placeResult.error ?? '非法落子' }, 409);
    }

    // step = 落子后的 moveHistory.length（等价于重放长度 + 1）
    const step = game.getState().moveHistory.length;
    const { error: insertErr } = await supabase.from('moves').insert({
      room_id: id,
      player_id: userId,
      color: currentColor,
      x,
      y,
      step,
      is_pass: false,
    });
    if (insertErr) {
      if (insertErr.code === '23505' || insertErr.code === 'PGRST116') {
        return c.json({ error: '落子冲突，请重试' }, 409);
      }
      return c.json({ error: insertErr.message }, 500);
    }

    broadcast(id, { type: 'move_client', x, y, color: currentColor, step });
  } else if (action === 'pass') {
    if (currentColor !== myColor) {
      return c.json({ error: '还没轮到你停手' }, 403);
    }

    game.pass();
    const step = game.getState().moveHistory.length;
    const { error: insertErr } = await supabase.from('moves').insert({
      room_id: id,
      player_id: userId,
      color: currentColor,
      x: null,
      y: null,
      step,
      is_pass: true,
    });
    if (insertErr) {
      if (insertErr.code === '23505' || insertErr.code === 'PGRST116') {
        return c.json({ error: '落子冲突，请重试' }, 409);
      }
      return c.json({ error: insertErr.message }, 500);
    }

    broadcast(id, {
      type: 'move_client',
      x: null,
      y: null,
      color: currentColor,
      step,
      isPass: true,
    });

    // 连续两次停手触发数子终局
    if (game.getState().consecutivePasses >= 2) {
      const territory = game.calculateTerritory();
      // 黑方得分 = 黑地 + 白提子；白方得分 = 白地 + 黑提子 + 贴目（口径与 territory.ts 一致）
      outcome = buildScoringOutcome(territory.blackTotal, territory.whiteTotal + DEFAULT_KOMI);
      finishReason = 'pass';
    }
  } else if (action === 'resign') {
    // 认输：请求者判负，对手胜（不落子、不写 moves）
    const opponent = myColor === StoneColor.Black ? StoneColor.White : StoneColor.Black;
    const opponentName = opponent === StoneColor.Black ? '黑方' : '白方';
    outcome = { result: 'resign', winnerColor: opponent, text: `${opponentName}中盘胜` };
    finishReason = 'resign';
  } else {
    return c.json({ error: '未知操作类型' }, 400);
  }

  if (outcome && finishReason) {
    await finishGame(room, game, outcome, finishReason);
  }

  return c.json({ success: true });
});

/** 聊天节流窗口（毫秒）：同一用户在同一房间的最短发车间隔，防止刷屏 */
const CHAT_MIN_INTERVAL_MS = 300;
/** 聊天内容长度上限（字符数，trim 后计） */
const CHAT_MAX_LENGTH = 200;
/** 聊天节流时间戳：`${roomId}:${userId}` -> 上次成功发言时间（进程内，与 room-pool 同一单实例假设） */
const chatLastSentAt = new Map<string, number>();

/**
 * 发送聊天消息：REST 上报 + WS 广播。
 *
 * 选型说明：上行统一走 REST（与落子同口径），可直接复用 requireUser 的 401 语义与
 * `{ error }` 错误契约；WebSocket 只承担服务端 → 客户端推送，避免在 onMessage 里
 * 重复实现鉴权与错误处理。
 *
 * 不校验房间状态：终局（finished / aborted）后仍允许继续交流，仅要求房间存在且调用者是参与者。
 */
rooms.post('/:id/chat', async (c) => {
  const userId = await requireUser(c);
  if (typeof userId !== 'string') return userId;

  const id = c.req.param('id');
  const supabase = await createClient(c);

  const { data: roomData, error: roomErr } = await supabase
    .from('rooms')
    .select('*')
    .eq('id', id)
    .single();
  if (roomErr || !roomData) {
    return c.json({ error: '房间不存在' }, 404);
  }
  const room = roomData as RoomRow;
  // 仅房主/访客可以发言，非参与者既不能读也不能写该房间消息
  if (!colorOfUser(room, userId)) {
    return c.json({ error: '非本房间参与者' }, 403);
  }

  const body = (await c.req.json().catch(() => ({}))) as { text?: unknown };
  const text = typeof body.text === 'string' ? body.text.trim() : '';
  if (!text || text.length > CHAT_MAX_LENGTH) {
    return c.json({ error: '消息内容不合法' }, 400);
  }

  const throttleKey = `${id}:${userId}`;
  const now = Date.now();
  if (now - (chatLastSentAt.get(throttleKey) ?? 0) < CHAT_MIN_INTERVAL_MS) {
    return c.json({ error: '发言过于频繁' }, 429);
  }
  chatLastSentAt.set(throttleKey, now);
  // 房间随心跳/清理任务不断开关，map 需要自我回收：超过阈值时丢弃 1 分钟前的旧记录
  if (chatLastSentAt.size > 500) {
    for (const [key, at] of chatLastSentAt) {
      if (now - at > 60_000) chatLastSentAt.delete(key);
    }
  }

  // 昵称用于前端区分发言人；聊天频率低，直接单条查询，失败时回退「匿名玩家」不阻断发送
  let username = '匿名玩家';
  try {
    const { data: profile } = await supabase
      .from('profiles')
      .select('username')
      .eq('id', userId)
      .maybeSingle();
    if (typeof profile?.username === 'string' && profile.username) {
      username = profile.username;
    }
  } catch {
    // profiles 查询失败时保持默认昵称
  }

  broadcast(id, { type: 'chat', userId, username, text, at: new Date().toISOString() });
  return c.json({ success: true });
});

/** WebSocket 通道：前置中间件鉴权，upgradeWebSocket 建立连接并维护连接池 */
rooms.get(
  '/:id/ws',
  async (c, next) => {
    const userId = await requireUser(c);
    if (typeof userId !== 'string') return userId;

    const id = c.req.param('id');
    const supabase = await createClient(c);
    const { data: roomData, error } = await supabase
      .from('rooms')
      .select('*')
      .eq('id', id)
      .single();
    if (error || !roomData) {
      return c.json({ error: '房间不存在' }, 404);
    }
    const room = roomData as RoomRow;

    const myColor = colorOfUser(room, userId);
    if (!myColor) {
      return c.json({ error: '非本房间参与者' }, 403);
    }

    c.set('roomSession', { userId, roomId: id, myColor, room });
    await next();
  },
  upgradeWebSocket(async (c) => {
    const session = c.get('roomSession');
    const { userId, roomId, myColor, room } = session;

    // 读取增量落子（lastStep 来自 query，缺省 0），用于 snapshot 快速追平
    const lastStep = Number(c.req.query('lastStep') ?? '0') || 0;
    let newMoves: MoveRow[] = [];
    if (room.status !== 'waiting') {
      try {
        const supabase = await createClient(c);
        const { data } = await supabase
          .from('moves')
          .select('*')
          .eq('room_id', roomId)
          .gt('step', lastStep)
          .order('step', { ascending: true });
        newMoves = (data ?? []) as MoveRow[];
      } catch {
        newMoves = [];
      }
    }

    // 成员昵称：与大厅列表同口径，一次 in() 查询房主与访客的 profiles，避免 N+1。
    // 查询失败不阻断建连，username 缺失时由 buildRoomPlayers 回退为「匿名玩家」。
    const usernameById = new Map<string, string>();
    const memberIds = [room.host_id, room.guest_id].filter((id): id is string => Boolean(id));
    try {
      const supabase = await createClient(c);
      const { data: profilesData } = await supabase
        .from('profiles')
        .select('id, username')
        .in('id', memberIds);
      for (const p of (profilesData ?? []) as { id: string; username: string }[]) {
        usernameById.set(p.id, p.username);
      }
    } catch {
      // profiles 查询失败时保持空映射，成员昵称统一降级为「匿名玩家」
    }

    return {
      onOpen(_evt, ws) {
        const conn: RoomConnection = {
          ws,
          userId,
          color: myColor === StoneColor.Black ? 'black' : 'white',
          lastPongAt: Date.now(),
        };
        // 重连：取消该用户的断线宽限并重新注册连接（player_joined 已在 REST join 时广播，
        // 此处仅向连接者本人推送快照，避免与「加入对局」语义混淆）
        cancelGrace(roomId, userId);
        addConnection(roomId, conn);

        // 重连通知：断线广播在 5 秒后才发出，这里补一条「连接已恢复」，
        // 让对端把成员卡片的在线标记刷回 true（前端按 reconnect=true 只更新在线状态，
        // 不重置准备状态、不重复播报「加入房间」）。首次建连时该广播是幂等的，无副作用
        broadcast(roomId, {
          type: 'player_joined',
          userId,
          username: usernameById.get(userId) ?? '匿名玩家',
          color: conn.color,
          isHost: room.host_id === userId,
          reconnect: true,
        });

        // online 必须在注册当前连接后再计算，否则首个建连的玩家会被误判为「未连接」
        const onlineUserIds = new Set(getConnections(roomId).map((item) => item.userId));
        const players = buildRoomPlayers(room, usernameById, onlineUserIds);

        ws.send(
          JSON.stringify({
            type: 'snapshot',
            room,
            moves: newMoves,
            myColor: conn.color,
            status: room.status,
            players,
          }),
        );
      },
      onMessage(evt, ws) {
        // 仅处理 pong（心跳应答）；chat / clock 为预留类型，本轮不实现业务逻辑
        let msg: { type?: string };
        try {
          msg = JSON.parse(String(evt.data));
        } catch {
          return;
        }
        if (msg.type === 'pong') {
          const conn = findConnection(roomId, ws);
          if (conn) touch(conn);
        }
      },
      onClose(_evt, ws) {
        const conn = findConnection(roomId, ws);
        if (!conn) return;
        removeConnection(roomId, conn);

        // 断线宽限：仅当该用户已无其他在线连接时启动（这里 room.status 是建连时的快照，
        // 无法反映此后由 waiting 变为 playing 的情况，故不在本处做状态判断）。
        // 两段式：5 秒后先广播「未连接」（期间重连会取消定时器），再过 15 秒仍无连接才收尾，
        // 避免「刷新一下就显示对手已离开」，也不再让「未连接」与「踢出」同时发生
        if (!hasOtherConnection(roomId, userId)) {
          scheduleGrace(roomId, userId, {
            onOffline: () => {
              broadcast(roomId, { type: 'player_left', userId, color: conn.color });
            },
            onKick: () => handleKickTimeout(roomId, userId),
          });
        }
      },
    };
  }),
);

export default rooms;
