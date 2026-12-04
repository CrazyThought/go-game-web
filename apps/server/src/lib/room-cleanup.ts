/**
 * 房间定时清理（readme）。
 *
 * 目的：回收两类无人收尾的僵尸房间——「房主创建后关闭页面」的等待房间，
 * 以及「对局结束后双方都不再回来」的历史房间，避免大厅展示无法推进的房间、
 * 也避免历史房间无限堆积。
 *
 * 策略：
 * - 每 60 秒扫描一次，删除 status ∈ (waiting, finished, aborted) 且
 *   created_at 早于「当前时间 - 30 分钟」的房间；
 * - 30 分钟阈值远大于正常等待、终局复盘与商量再来一局的耗时，不会误删仍活跃的房间；
 * - 绝不触碰 playing，避免误删进行中的对局。
 *
 * 部署假设：与 lib/room-pool.ts 的进程内心跳一致，假定 BFF 单实例运行；
 * 多实例部署时各实例都会执行清理，但 delete 条件幂等（同条件重复删除无副作用），
 * 如需严格「仅一个实例执行」可改用分布式锁或外部调度。
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { createAdminClient } from './supabase/admin.js';

/** 清理扫描间隔（毫秒）：60 秒 */
const CLEANUP_INTERVAL_MS = 60_000;

/** 房间存活上限（毫秒）：30 分钟 */
const ROOM_TTL_MS = 30 * 60 * 1000;

/**
 * 启动房间清理定时器。
 *
 * @returns 定时器句柄，便于测试或优雅退出时 clearInterval
 */
export function startWaitingRoomCleanup(): NodeJS.Timeout {
  return setInterval(() => {
    void cleanOnce();
  }, CLEANUP_INTERVAL_MS);
}

/**
 * 执行一次清理：删除创建超过 TTL 的 waiting / finished / aborted 房间。
 *
 * 用 service_role 客户端绕过 RLS（清理动作不绑定具体登录用户）；异常只记录日志，
 * 不向外抛出，避免单个定时任务失败导致进程级未捕获异常。
 */
async function cleanOnce(): Promise<void> {
  try {
    const admin = (await createAdminClient()) as SupabaseClient;
    const cutoff = new Date(Date.now() - ROOM_TTL_MS).toISOString();
    const { data, error } = await admin
      .from('rooms')
      .delete()
      .in('status', ['waiting', 'finished', 'aborted'])
      .lt('created_at', cutoff)
      .select('id');

    if (error) {
      console.error('[cleanup] 清理超时房间失败:', error);
      return;
    }

    const count = data?.length ?? 0;
    if (count > 0) {
      console.log(`[cleanup] 清理超时房间 ${count} 个`);
    }
  } catch (err) {
    console.error('[cleanup] 清理超时房间异常:', err);
  }
}
