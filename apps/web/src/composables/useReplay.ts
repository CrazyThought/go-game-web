import { ref, onUnmounted } from 'vue';
import { useGameStore } from '../stores/gameStore';

/**
 * 复盘自动播放控制：提供播放/暂停切换，播放时每 1 秒前进一步
 */
export function useReplay() {
  const gameStore = useGameStore();
  const isAutoPlaying = ref(false);
  let timer: number | null = null;

  function stopAutoPlay() {
    if (timer !== null) {
      clearInterval(timer);
      timer = null;
    }
    isAutoPlaying.value = false;
  }

  function togglePlayPause() {
    if (isAutoPlaying.value) {
      stopAutoPlay();
      return;
    }
    // 已在末手时，重新播放从第 0 手开始
    if (gameStore.replayIndex >= gameStore.replayMoves.length) {
      gameStore.setReplayStep(0);
    }
    isAutoPlaying.value = true;
    timer = window.setInterval(() => {
      // 到达末手自动暂停
      if (gameStore.replayIndex >= gameStore.replayMoves.length) {
        stopAutoPlay();
        return;
      }
      gameStore.replayStepForward();
    }, 1000);
  }

  onUnmounted(() => {
    stopAutoPlay();
  });

  return { isAutoPlaying, togglePlayPause, stopAutoPlay };
}
