import { StoneColor } from './types.js';
import type { BoardSize, Move, Position } from './types.js';
import { createEmptyBoard, opponentColor } from './board.js';

/**
 * 复盘模式下某一步的棋盘快照状态
 */
export interface ReplayBoardState {
  /** 第 step 手结束后的棋盘二维数组 */
  board: StoneColor[][];
  /** 第 step 手的落点（第 step 手为停手时保持上一手落点，无落子时为 null） */
  lastMove: Position | null;
  /** 第 step 手后的下一手轮到方 */
  currentPlayer: StoneColor;
  /** 黑方累计被提的子数 */
  capturedBlack: number;
  /** 白方累计被提的子数 */
  capturedWhite: number;
}

/**
 * 从空棋盘按步序号精确复原棋盘（含提子、停手、轮到方）
 * @param boardSize 棋盘大小
 * @param moves 完整落子历史
 * @param step 目标步序号，内部钳制到 [0, moves.length]
 */
export function buildReplayState(
  boardSize: BoardSize,
  moves: Move[],
  step: number,
): ReplayBoardState {
  const board = createEmptyBoard(boardSize as number);
  let lastMove: Position | null = null;
  let currentPlayer = StoneColor.Black;
  let capturedBlack = 0;
  let capturedWhite = 0;

  const end = Math.max(0, Math.min(moves.length, step));
  for (let i = 0; i < end; i++) {
    const move = moves[i];

    if (move.position) {
      // 落子
      board[move.position.y][move.position.x] = move.color;
      // 移除该手产生的提子
      for (const pos of move.capturedStones) {
        board[pos.y][pos.x] = StoneColor.Empty;
      }
      if (move.color === StoneColor.Black) {
        capturedWhite += move.capturedStones.length;
      } else {
        capturedBlack += move.capturedStones.length;
      }
      lastMove = move.position;
    }

    // 停手（position 为 null）不改变棋盘，但同样切换轮到方
    currentPlayer = opponentColor(move.color);
  }

  return { board, lastMove, currentPlayer, capturedBlack, capturedWhite };
}
