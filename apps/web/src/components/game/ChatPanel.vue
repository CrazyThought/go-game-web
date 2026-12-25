<script setup lang="ts">
/**
 * ChatPanel —— 联机对局聊天面板（用户消息 + 彩色系统消息）
 *
 * readme：
 * - 定位：只负责渲染与交互，消息数据与发送动作全部来自 `onlineGameStore`（单一数据源），
 *   组件本身不持有业务状态，便于单机/联机模式切换时复用。
 * - 消息来源：用户消息由服务端 `chat` 广播产生；系统消息由前端按既有 WS 事件派生，
 *   两者共用同一数组，靠 `kind` 区分渲染样式。
 * - 颜色约定：system 消息按 `level` 取色（success 绿 / info 蓝 / warning 橙 / danger 红），
 *   与普通用户气泡在视觉上明确区分。
 * - 不做本地回显：发送后等待服务端广播，避免两条重复消息与顺序错乱。
 */
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import type { ChatItem } from '../../stores/onlineGameStore';

const props = withDefaults(
  defineProps<{
    /** 聊天流（用户消息与系统消息按到达顺序排列） */
    messages: ChatItem[];
    /** 当前登录用户 id：用于把自己的发言渲染在右侧 */
    myUserId?: string;
    /** 是否禁用输入（连接未就绪时禁用；终局后仍可发言） */
    disabled?: boolean;
    /** 消息列表高度类名：固定高度而非 max-height，保证没消息时也不坍缩
     *  侧栏用默认值，移动端底部弹层传更大的值 */
    listClass?: string;
    /** 是否显示内部标题：移动端弹层自带标题栏，传入 false 避免出现两个标题 */
    showTitle?: boolean;
  }>(),
  { myUserId: '', disabled: false, listClass: 'h-56', showTitle: true },
);

const emit = defineEmits<{
  send: [text: string];
}>();

/** 输入框内容 */
const draft = ref('');
/** 消息列表容器：新消息到达时滚动到底部 */
const listRef = ref<HTMLElement | null>(null);
/** 本地节流时间戳：与服务端 300ms 窗口保持一致，避免频繁请求被 429 */
let lastSentAt = 0;

/** 内容为空（trim 后）时不允许发送 */
const canSend = computed(() => draft.value.trim().length > 0 && !props.disabled);

/** 系统消息按级别取色：与用户气泡形成对比，便于一眼区分事件与发言 */
const systemLevelClass: Record<string, string> = {
  success: 'text-green-600',
  info: 'text-sky-600',
  warning: 'text-amber-600',
  danger: 'text-red-600',
};

/** 判断是否为本人发言：决定气泡左右与配色 */
function isSelf(item: ChatItem): boolean {
  return Boolean(props.myUserId) && item.userId === props.myUserId;
}

/** 时间显示为 HH:mm（服务端时间为 ISO，系统消息为本地时间） */
function formatTime(at: string): string {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** 发送：节流 + 清空输入；实际请求由父组件转交 store */
function handleSend(): void {
  if (!canSend.value) return;
  const now = Date.now();
  if (now - lastSentAt < 300) return;
  lastSentAt = now;
  emit('send', draft.value.trim());
  draft.value = '';
}

/**
 * 回车发送：中文输入法候选框确认时也会触发 keydown.enter，
 * 必须用 isComposing 排除这种「选词回车」，否则会把半成品拼音发出去。
 */
function handleEnter(event: KeyboardEvent): void {
  if (event.isComposing) return;
  handleSend();
}

// 新消息到达后滚到底部，保证用户始终看到最新一条（含自己刚发出的）
watch(
  () => props.messages.length,
  async () => {
    await nextTick();
    const el = listRef.value;
    if (el) el.scrollTop = el.scrollHeight;
  },
);

// 挂载即滚到底部：移动端弹层每次打开都会重新挂载本组件，
// 若不主动滚底会从最早的一条开始显示，用户看不到最新对话
onMounted(async () => {
  await nextTick();
  const el = listRef.value;
  if (el) el.scrollTop = el.scrollHeight;
});
</script>

<template>
  <div class="bg-white rounded-lg shadow p-4 space-y-2">
    <h3 v-if="showTitle" class="font-bold text-gray-800 text-sm">对局聊天</h3>

    <div ref="listRef" class="overflow-y-auto overscroll-contain space-y-2 pr-1" :class="listClass">
      <div v-if="messages.length === 0" class="flex h-full items-center justify-center px-2">
        <p class="text-center text-xs text-gray-400">暂无消息，仅本次对局可见，刷新后清空</p>
      </div>

      <template v-for="item in messages" :key="item.id">
        <!-- 系统消息：居中彩色小字，不带气泡 -->
        <p
          v-if="item.kind === 'system'"
          class="text-xs text-center"
          :class="systemLevelClass[item.level ?? 'info']"
        >
          {{ item.text }}
        </p>

        <!-- 用户消息：自己靠右（天蓝），对方靠左（灰），含昵称与时间 -->
        <div v-else class="flex flex-col" :class="isSelf(item) ? 'items-end' : 'items-start'">
          <span class="text-xs text-gray-400 mb-0.5">
            {{ isSelf(item) ? '我' : item.username || '匿名玩家' }} · {{ formatTime(item.at) }}
          </span>
          <p
            class="max-w-[85%] rounded-lg px-2.5 py-1.5 text-sm break-words whitespace-pre-wrap"
            :class="isSelf(item) ? 'bg-sky-100 text-gray-800' : 'bg-gray-100 text-gray-800'"
          >
            {{ item.text }}
          </p>
        </div>
      </template>
    </div>

    <div class="flex items-center gap-2">
      <input
        v-model="draft"
        type="text"
        maxlength="200"
        placeholder="说点什么…"
        class="flex-1 min-w-0 px-2.5 py-1.5 text-sm border border-gray-300 rounded-md focus:outline-none focus:ring-1 focus:ring-sky-500"
        :disabled="disabled"
        @keydown.enter="handleEnter"
      />
      <button class="btn-send" :disabled="!canSend" @click="handleSend">发送</button>
    </div>
  </div>
</template>

<style scoped>
.btn-send {
  @apply px-3 py-1.5 bg-sky-600 text-white rounded-md text-sm font-medium
    hover:bg-sky-700 transition-colors disabled:opacity-50 disabled:cursor-not-allowed;
}
</style>
