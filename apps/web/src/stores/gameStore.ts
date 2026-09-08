import { defineStore } from 'pinia';
import { ref, computed } from 'vue';
import { GoGame, BoardSize, buildReplayState } from '@go-game/core';
import type { GameState, PlaceResult, Move, ReplayBoardState } from '@go-game/core';

export const useGameStore = defineStore('game', () => {
  const goGame = ref(new GoGame(BoardSize.Large));
  const gameState = computed<Readonly<GameState>>(() => goGame.value.getState());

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
