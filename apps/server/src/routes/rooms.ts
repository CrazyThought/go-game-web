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
 * - player_joined  有玩家加入/重连
 * - player_left    有玩家离开（断线超时后广播）
 * - game_end       对局结束（含 result / winner / reason）
 * - chat           预留类型，本轮不实现业务逻辑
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
  findConnection,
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
  /** 是否在对手加入后自动开始对局；false 表示等待房主手动调用 start 接口开局 */
  auto_start: boolean;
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
 * 断线宽限超时处理：期间若对局仍处于 playing，则置为 aborted 并广播 player_left / game_end。
 * 超时时需二次校验 status，避免「30 秒内对局正常结束」后误置 aborted。
 */
async function handleDisconnectTimeout(
  roomId: string,
  userId: string,
  color: string,
): Promise<void> {
  const admin = (await createAdminClient()) as SupabaseClient;
  const { data } = await admin.from('rooms').select('status').eq('id', roomId).single();
  if (!data || data.status !== 'playing') return;

  // 断线超时只置 aborted、不做胜负结算：断线可能是网络异常而非主观认输，
  // 无法确认玩家真实意图，若自动判负会产生非本人意愿的败绩，故仅广播中断供前端提示
  await admin.from('rooms').update({ status: 'aborted' }).eq('id', roomId);
  broadcast(roomId, { type: 'player_left', userId, color });
  broadcast(roomId, { type: 'game_end', winner: null, result: '对局中断', reason: 'disconnect' });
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
 * 创建房间：校验登录与棋盘大小，host 默认执黑。
 * 可选 auto_start 控制开局时机：true 表示对手加入即开局，缺省/false 表示等待房主手动开始。
 */
rooms.post('/', async (c) => {
  const userId = await requireUser(c);
  if (typeof userId !== 'string') return userId;

  const { board_size, auto_start } = await c.req.json();
  if (![9, 13, 19].includes(board_size)) {
    return c.json({ error: '棋盘大小仅支持 9 / 13 / 19' }, 400);
  }

  const supabase = await createClient(c);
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
    return c.json({ error: error.message }, 500);
  }
  return c.json({ room: data });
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
  // 按 auto_start 分流目标状态：开启自动开局的房间保持原有「加入即开局」体验；
  // 未开启时仅占位 guest_id、房间仍为 waiting，由房主调用 /start 决定真正开局时机，
  // 这样房主可以在对手加入后再选择开始，而不是被动被拉入对局。
  const nextStatus: RoomStatus = room.auto_start ? 'playing' : 'waiting';
  const admin = (await createAdminClient()) as SupabaseClient;
  const { data: updated, error: updateErr } = await admin
    .from('rooms')
    .update({ guest_id: userId, status: nextStatus })
    .eq('id', id)
    .eq('status', 'waiting')
    .is('guest_id', null)
    .select()
    .single();
  if (updateErr) {
    return c.json({ error: '加入失败，房间可能已被他人加入' }, 409);
  }

  // 广播附带房间最新状态与加入者：前端按 status 区分「对手已加入但待开局（waiting）」
  // 与「已自动开局（playing）」，无需额外再发 game_started
  broadcast(id, { type: 'player_joined', userId, guestId: userId, status: nextStatus });
  return c.json({ room: updated });
});

/**
 * 手动开局：仅房主可在已有对手的等待房间中触发对局开始。
 *
 * 之所以限定房主：开局时机属于房主的房间控制权，访客只能等待；
 * 且若允许访客开局，会出现「房主还没准备好就被拉入对局」的体验问题。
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
      const { error: delErr } = await supabase.from('rooms').delete().eq('id', id);
      if (delErr) {
        return c.json({ error: delErr.message }, 500);
      }
      return c.json({ success: true });
    }

    if (room.guest_id === userId) {
      // 清空 guest_id 是「把房间恢复为可加入」的管理性写入，用 service_role 避免
      // 依赖 RLS 对「访客自我移除」这类特殊更新的策略细节；状态保持 waiting
      const admin = (await createAdminClient()) as SupabaseClient;
      const { error: updateErr } = await admin
        .from('rooms')
        .update({ guest_id: null })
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

        ws.send(
          JSON.stringify({
            type: 'snapshot',
            room,
            moves: newMoves,
            myColor: conn.color,
            status: room.status,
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
        // 无法反映此后由 waiting 变为 playing 的情况，故不在本处做状态判断）；
        // 期间重连会由 onOpen 取消；超时由 handleDisconnectTimeout 查库二次校验状态
        if (!hasOtherConnection(roomId, userId)) {
          scheduleGrace(roomId, userId, () => {
            void handleDisconnectTimeout(roomId, userId, conn.color);
          });
        }
      },
    };
  }),
);

export default rooms;
