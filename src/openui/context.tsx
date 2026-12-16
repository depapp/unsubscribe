import { createContext, useContext } from "react";

/** One Monid run behind a panel. */
export interface Source { provider: string; endpoint: string; cost: number; ms: number }

export interface BoardContext {
  sources: Record<string, Source>;
  /** Starts a follow-up request that changes the board. */
  ask: (prompt: string) => void;
  busy: boolean;
}

export const BoardCtx = createContext<BoardContext>({ sources: {}, ask: () => {}, busy: false });
export const useBoard = () => useContext(BoardCtx);
