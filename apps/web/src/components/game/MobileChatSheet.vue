<script setup lang="ts">
/**
 * MobileChatSheet —— 移动端聊天底部弹层
 *
 * readme：
 * - 定位：竖屏时由顶栏聊天图标唤起的底部面板，内部复用 ChatPanel，避免聊天 UI 出现两套实现。
 * - 键盘适配：监听 visualViewport，把面板底部抬到软键盘上沿，
 *   使输入时消息列表仍在可见区域（而不是被键盘整块遮住）。
 * - 关闭方式：点击遮罩或右上角 ✕；未读数由父组件在打开时清除。
 */
import { onMounted, onUnmounted, ref, watch } from 'vue';
import ChatPanel from './ChatPanel.vue';
import type { ChatItem } from '../../stores/onlineGameStore';

const props = defineProps<{
  /** 是否展开弹层 */
  open: boolean;
  /** 聊天流（用户消息 + 系统播报） */
  messages: ChatItem[];
  /** 当前登录用户 id：用于区分自己/对方气泡 */
  myUserId?: string;
  /** 连接未就绪时禁用输入 */
  disabled?: boolean;
}>();

const emit = defineEmits<{
  close: [];
  send: [text: string];
}>();

/** 软键盘遮挡高度：面板 bottom 上移同样距离，保证输入框与消息都在键盘上方 */
const keyboardInset = ref(0);

/**
 * 计算键盘遮挡高度。
 * 公式：布局视口高度 - 可视视口高度 - 可视视口顶部偏移。
 * visualViewport 缺失（老浏览器）时保持 0，退化为普通贴底弹层。
 */
function syncInset(): void {
  const viewport = window.visualViewport;
  if (!viewport) return;
  keyboardInset.value = Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop);
}

let viewport: VisualViewport | null = null;
/** 打开前的 body 溢出样式：关闭时原样恢复，避免影响其他页面的滚动 */
let bodyOverflowBeforeOpen = '';

/**
 * 锁定 / 恢复背景页面滚动。
 * 成因：弹层内的列表滑到顶部后继续滑动会触发滚动链（scroll chaining），
 * 手势被背景棋盘页面接管；仅靠列表的 overscroll-behavior 在旧内核上不生效，
 * 因此弹层打开期间直接禁掉 body 滚动，双保险。
 */
function setBackgroundScrollLocked(locked: boolean): void {
  if (locked) {
    bodyOverflowBeforeOpen = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
  } else {
    document.body.style.overflow = bodyOverflowBeforeOpen;
  }
}

watch(
  () => props.open,
  (open) => setBackgroundScrollLocked(open),
);

onMounted(() => {
  viewport = window.visualViewport;
  viewport?.addEventListener('resize', syncInset);
  viewport?.addEventListener('scroll', syncInset);
  syncInset();
});

onUnmounted(() => {
  viewport?.removeEventListener('resize', syncInset);
  viewport?.removeEventListener('scroll', syncInset);
  // 组件被销毁时确保解锁，防止 body 永远停在 overflow: hidden
  setBackgroundScrollLocked(false);
});
</script>

<template>
  <Teleport to="body">
    <!-- 遮罩：点击空白处收起聊天 -->
    <Transition name="chat-fade">
      <div v-if="open" class="fixed inset-0 z-40 bg-black/40" @click="emit('close')" />
    </Transition>

    <!-- 底部弹层：bottom 随软键盘高度上移 -->
    <Transition name="chat-slide">
      <div
        v-if="open"
        class="fixed inset-x-0 z-50 overscroll-contain"
        :style="{ bottom: `${keyboardInset}px` }"
      >
        <div class="mx-2 mb-2 overflow-hidden rounded-xl bg-white shadow-2xl">
          <!-- 弹层自带标题栏（含关闭按钮），因此内嵌 ChatPanel 不再重复渲染标题 -->
          <div class="flex items-center justify-between px-3 pt-2">
            <span class="text-sm font-bold text-gray-800">对局聊天</span>
            <button
              class="text-lg leading-none text-gray-400 transition-colors hover:text-gray-600"
              aria-label="关闭聊天"
              @click="emit('close')"
            >
              ✕
            </button>
          </div>
          <ChatPanel
            :messages="messages"
            :my-user-id="myUserId"
            :disabled="disabled"
            :show-title="false"
            list-class="h-[38vh]"
            @send="emit('send', $event)"
          />
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.chat-fade-enter-active,
.chat-fade-leave-active {
  transition: opacity 0.2s ease;
}
.chat-fade-enter-from,
.chat-fade-leave-to {
  opacity: 0;
}

.chat-slide-enter-active,
.chat-slide-leave-active {
  transition: transform 0.25s ease;
}
.chat-slide-enter-from,
.chat-slide-leave-to {
  transform: translateY(100%);
}
</style>
