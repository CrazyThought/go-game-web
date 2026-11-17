import { defineStore } from 'pinia';
import { ref, computed } from 'vue';
import { GoGame, BoardSize, StoneColor, buildReplayState } from '@go-game/core';
import type { GameState, PlaceResult, Move, ReplayBoardState } from '@go-game/core';

export const useGameStore = defineStore('game', () => {
  const goGame = ref(new GoGame(BoardSize.Large));
  const gameState = computed<Readonly<GameState>>(() => goGame.value.getState());

  // 联机模式状态：playMode 区分单机/人机/联机；联机下用 myColor 标记本方执子颜色
  const playMode = ref<'single' | 'ai' | 'online'>('single');
  const myColor = ref<StoneColor>(StoneColor.Black);
  // 是否等待远端落子（联机场景提示“思考中”）
  const isThinking = ref(false);
  // 联机下已消费的最大步序号，用于断线重连时向上游提供续传游标
  const onlineLastStep = ref(0);
  // 联机对局是否已结束（服务端判定终局后置 true，锁定棋盘防止继续落子与远端分叉）
  const onlineEnded = ref(false);

  // 是否轮到本方落子：单机恒为 true（双方共用同一终端）；联机按 currentPlayer 判断，
  // 且服务端已判定终局时恒为 false（落子/停手/认输入口均会锁定）
  const isMyTurn = computed(() => {
    if (playMode.value === 'single') return true;
    if (onlineEnded.value) return false;
    return gameState.value.currentPlayer === myColor.value;
  });

  // 复盘模式状态：非破坏式，仅快照历史落子并按步序号复原棋盘
  const isReplayMode = ref(false);
  const replayMoves = ref<Move[]>([]);
  const replayIndex = ref(0);

  const replayBoardState = computed<ReplayBoardState>(() =>
    buildReplayState(goGame.value.getState().boardSize, replayMoves.value, replayIndex.value),
  );

  function placeStone(x: number, y: number): PlaceResult {
    return goGame.value.placeStone(x, y);
  }

  function undo(): boolean {
    return goGame.value.undoMove();
  }

  function pass(): void {
    goGame.value.pass();
  }

  function resign(): void {
    goGame.value.resign();
  }

  // 联机：应用远端落子（落子合法性由引擎裁决），返回与单机落子相同的结果
  function applyExternalMove(x: number, y: number): PlaceResult {
    return goGame.value.placeStone(x, y);
  }

  // 联机：应用远端停手
  function applyExternalPass(): void {
    goGame.value.pass();
  }

  // 联机：开始一局在线对局，重置棋盘/退出复盘并按指定颜色与棋盘规格初始化
  function startOnlineGame(opts: { color: StoneColor; boardSize: BoardSize }): void {
    reset(opts.boardSize);
    myColor.value = opts.color;
    playMode.value = 'online';
    onlineEnded.value = false;
  }

  // 联机：结束在线对局，恢复默认单机模式并复位联机相关状态
  function endOnlineGame(): void {
    playMode.value = 'single';
    onlineLastStep.value = 0;
    isThinking.value = false;
    onlineEnded.value = false;
  }

  function reset(boardSize?: BoardSize): void {
    exitReplay();
    if (boardSize !== undefined) {
      goGame.value.setBoardSize(boardSize);
    } else {
      goGame.value.reset();
    }
  }

  function startSimulation(): boolean {
    return goGame.value.startSimulation();
  }

  function endSimulation(): void {
    goGame.value.endSimulation();
  }

  function applySimulation(): boolean {
    return goGame.value.applySimulation();
  }

  function loadGame(data: string): boolean {
    return goGame.value.deserialize(data);
  }

  function setBoardSize(size: BoardSize): void {
    goGame.value.setBoardSize(size);
  }

  function exportToSGF(): string {
    return goGame.value.exportToSGF();
  }

  function importFromSGF(sgf: string): boolean {
    return goGame.value.importFromSGF(sgf);
  }

  function markDeadStones(deadStones: { x: number; y: number }[]): void {
    goGame.value.markDeadStones(deadStones);
  }

  function canUndo(): boolean {
    return goGame.value.canUndo();
  }

  function calculateTerritory(deadStones: { x: number; y: number }[] = []) {
    return goGame.value.calculateTerritory(deadStones);
  }

  function startReplay(): void {
    const state = goGame.value.getState();
    // 快照当前落子历史（逐手深拷贝 capturedStones，避免与引擎内部数组共享引用）
    replayMoves.value = state.moveHistory.map((m) => ({
      ...m,
      capturedStones: [...m.capturedStones],
    }));
    replayIndex.value = 0;
    isReplayMode.value = true;
  }

  function exitReplay(): void {
    isReplayMode.value = false;
    replayMoves.value = [];
    replayIndex.value = 0;
  }

  function setReplayStep(index: number): void {
    const max = replayMoves.value.length;
    replayIndex.value = Math.max(0, Math.min(max, index));
  }

  function replayStepForward(): void {
    setReplayStep(replayIndex.value + 1);
  }

  function replayStepBack(): void {
    setReplayStep(replayIndex.value - 1);
  }

  return {
    goGame,
    gameState,
    playMode,
    myColor,
    isThinking,
    onlineLastStep,
    onlineEnded,
    isMyTurn,
    isReplayMode,
    replayMoves,
    replayIndex,
    replayBoardState,
    startReplay,
    exitReplay,
    setReplayStep,
    replayStepForward,
    replayStepBack,
    placeStone,
    applyExternalMove,
    applyExternalPass,
    startOnlineGame,
    endOnlineGame,
    undo,
    pass,
    resign,
    reset,
    startSimulation,
    endSimulation,
    applySimulation,
    loadGame,
    setBoardSize,
    exportToSGF,
    importFromSGF,
    markDeadStones,
    canUndo,
    calculateTerritory,
  };
});
