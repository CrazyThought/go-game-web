import { useGameStore } from '../stores/gameStore';
import { useUIStore } from '../stores/uiStore';
import type { BoardSize } from '@go-game/core';

export function useGame() {
  const gameStore = useGameStore();
  const uiStore = useUIStore();

  // 落子：返回是否成功（联机桥接层据此判断是否上报服务器；单机调用方可忽略返回值）
  function handlePlaceStone(pos: { x: number; y: number }): boolean {
    if (!gameStore.isMyTurn) {
      uiStore.toast('当前不是你的回合', 'info');
      return false;
    }
    if (gameStore.gameState.isGameOver) return false;

    const result = gameStore.placeStone(pos.x, pos.y);
    if (!result.success) {
      uiStore.toast(result.error || '落子失败', 'error');
      return false;
    }

    // 联机停手终局由服务端裁决并推送 game_end，此处不触发单机死棋标记流程
    if (gameStore.playMode !== 'online' && gameStore.gameState.consecutivePasses >= 2) {
      uiStore.showDeadStoneMarker = true;
      uiStore.toast('双方连续停手，请标记死棋以计算最终目数', 'info');
    }
    return true;
  }

  function handleUndo() {
    // 联机对局不支持悔棋：直接回滚会导致与远端棋盘状态分叉
    if (gameStore.playMode === 'online') {
      uiStore.toast('联机对局暂不支持悔棋', 'info');
      return;
    }
    const success = gameStore.undo();
    if (!success) {
      uiStore.toast('无法悔棋', 'warning');
    }
  }

  // 停手：返回是否成功
  function handlePass(): boolean {
    if (!gameStore.isMyTurn) {
      uiStore.toast('当前不是你的回合', 'info');
      return false;
    }
    gameStore.pass();
    if (gameStore.playMode !== 'online' && gameStore.gameState.consecutivePasses >= 2) {
      uiStore.showDeadStoneMarker = true;
      uiStore.toast('双方连续停手，请标记死棋以计算最终目数', 'info');
    }
    return true;
  }

  // 认输：返回是否成功。认输不受轮次限制（任何时刻均可认输），
  // 但联机对局已被服务端判定终局时入口锁定
  function handleResign(): boolean {
    if (gameStore.playMode !== 'single' && gameStore.onlineEnded) {
      uiStore.toast('对局已结束', 'info');
      return false;
    }
    gameStore.resign();
    uiStore.showGameOverModal = true;
    return true;
  }

  function handleNewGame() {
    // 联机对局中新建棋盘会导致与远端状态分叉，禁止入口
    if (gameStore.playMode === 'online') {
      uiStore.toast('联机对局中无法新建棋盘', 'info');
      return;
    }
    uiStore.showNewGameConfirm = true;
  }

  function handleBoardSizeChange(size: BoardSize) {
    // 联机对局棋盘规格由房间决定，不提供本局内切换
    if (gameStore.playMode === 'online') {
      uiStore.toast('联机对局中无法切换棋盘规格', 'info');
      return;
    }
    uiStore.pendingBoardSize = size;
    uiStore.showNewGameConfirm = true;
  }

  function confirmNewGame() {
    if (uiStore.pendingBoardSize !== null) {
      gameStore.reset(uiStore.pendingBoardSize);
      uiStore.selectedBoardSize = uiStore.pendingBoardSize;
      uiStore.pendingBoardSize = null;
    } else {
      gameStore.reset();
    }
    uiStore.showNewGameConfirm = false;
  }

  function cancelNewGame() {
    uiStore.pendingBoardSize = null;
    uiStore.showNewGameConfirm = false;
  }

  function handleStartSimulation() {
    // 联机对局中模拟会绕过服务端裁决，禁止入口
    if (gameStore.playMode === 'online') {
      uiStore.toast('联机对局中无法开启模拟', 'info');
      return;
    }
    const success = gameStore.startSimulation();
    if (!success) {
      uiStore.toast('无法开启模拟模式', 'warning');
    }
  }

  function handleEndSimulation() {
    gameStore.endSimulation();
    uiStore.toast('已关闭模拟模式', 'info');
  }

  function handleApplySimulation() {
    const success = gameStore.applySimulation();
    if (success) {
      uiStore.toast('模拟步骤已应用', 'success');
    }
  }

  return {
    handlePlaceStone,
    handleUndo,
    handlePass,
    handleResign,
    handleNewGame,
    handleBoardSizeChange,
    confirmNewGame,
    cancelNewGame,
    handleStartSimulation,
    handleEndSimulation,
    handleApplySimulation,
  };
}
