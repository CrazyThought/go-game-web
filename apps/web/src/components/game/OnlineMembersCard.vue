<script setup lang="ts">
/**
 * OnlineMembersCard —— 联机对局成员列表（昵称 / 执子颜色 / 在线状态）
 *
 * readme：
 * - 定位：纯展示组件，数据全部来自 `onlineGameStore` 的 `players` 与 `phase`。
 * - 复用原因：宽屏（xl）时该卡片与聊天一起置于棋盘左侧栏，中等及以下屏仍在右侧栏，
 *   两处共用同一份实现，避免成员列表出现两套渲染逻辑。
 */
import type { PlayerInfo, RoomPhase } from '../../stores/onlineGameStore';

defineProps<{
  /** 成员列表（房主在前，含执子颜色与在线标记） */
  players: PlayerInfo[];
  /** 房间阶段：等待阶段用于判断是否需要「等待对手加入」占位 */
  phase: RoomPhase;
}>();
</script>

<template>
  <div class="bg-white rounded-lg shadow p-4">
    <h3 class="font-bold text-gray-800 text-sm mb-2">对局成员</h3>
    <ul class="space-y-2">
      <li
        v-for="player in players"
        :key="player.id"
        class="flex items-center justify-between gap-2 text-sm"
      >
        <span class="flex items-center gap-2 min-w-0">
          <span
            class="w-2.5 h-2.5 rounded-full shrink-0"
            :class="player.color === 'black' ? 'bg-stone-900' : 'bg-white border border-gray-300'"
          />
          <span class="truncate text-gray-800">{{ player.username }}</span>
          <span class="text-xs text-gray-400 shrink-0">
            {{ player.color === 'black' ? '执黑' : '执白' }}
          </span>
        </span>
        <span class="text-xs shrink-0" :class="player.online ? 'text-green-600' : 'text-gray-400'">
          {{ player.online ? '在线' : '未连接' }}
        </span>
      </li>
      <!-- 等待阶段未满员时给出占位提示 -->
      <li v-if="phase === 'waiting' && players.length < 2" class="text-xs text-gray-400 py-1">
        等待对手加入…
      </li>
    </ul>
  </div>
</template>
