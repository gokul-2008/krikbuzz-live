import type {
  BallEventData,
  CommentaryItem,
  MatchSummary,
  PublicChatMessage,
  ScoreboardSummary,
} from '../types/api';

export const MAX_UI_BALLS = 80;
export const MAX_UI_CHAT_MESSAGES = 200;
const MAX_PENDING_HOLDBACK = 200;

export interface MatchStreamState {
  match: MatchSummary | null;
  scoreboard: ScoreboardSummary | null;
  balls: BallEventData[];
  lastContiguousSeq: number;
  pendingBySeq: Record<number, BallEventData>;
  commentaryBySeq: Record<number, CommentaryItem>;
  chatMessages: PublicChatMessage[];
  chatHasMore: boolean;
}

export function createInitialStreamState(): MatchStreamState {
  return {
    match: null,
    scoreboard: null,
    balls: [],
    lastContiguousSeq: 0,
    pendingBySeq: {},
    commentaryBySeq: {},
    chatMessages: [],
    chatHasMore: false,
  };
}

function mergeScoreboard(
  current: ScoreboardSummary | null,
  incoming?: ScoreboardSummary,
): ScoreboardSummary | null {
  if (!incoming) {
    return current;
  }
  if (!current) {
    return incoming;
  }
  return incoming.lastSeq >= current.lastSeq ? incoming : current;
}

function appendBoundedBall(balls: BallEventData[], ball: BallEventData): BallEventData[] {
  if (balls.some((existing) => existing.seq === ball.seq)) {
    return balls;
  }
  const next = [...balls, ball].sort((a, b) => a.seq - b.seq);
  return next.length > MAX_UI_BALLS ? next.slice(-MAX_UI_BALLS) : next;
}

export function seedStreamFromRest(
  match: MatchSummary,
  initialBalls: BallEventData[],
): MatchStreamState {
  const sorted = [...initialBalls].sort((a, b) => a.seq - b.seq);
  const bounded = sorted.length > MAX_UI_BALLS ? sorted.slice(-MAX_UI_BALLS) : sorted;

  // Compute the highest contiguous sequence present in the loaded slice.
  // If we sliced from lastSeq - 60, start contiguous tracking from the first ball's seq - 1.
  let lastContiguousSeq =
    bounded.length > 0 ? bounded[0]!.seq - 1 : match.scoreboard.lastSeq;

  const pendingBySeq: Record<number, BallEventData> = {};
  for (const ball of bounded) {
    if (ball.seq === lastContiguousSeq + 1) {
      lastContiguousSeq = ball.seq;
    } else if (ball.seq > lastContiguousSeq + 1) {
      pendingBySeq[ball.seq] = ball;
    }
  }

  return {
    match,
    scoreboard: match.scoreboard,
    balls: bounded,
    lastContiguousSeq,
    pendingBySeq,
    commentaryBySeq: {},
    chatMessages: [],
    chatHasMore: false,
  };
}

export function applyBallToStream(
  state: MatchStreamState,
  ball: BallEventData,
  scoreboard?: ScoreboardSummary,
): MatchStreamState {
  const nextScoreboard = mergeScoreboard(state.scoreboard, scoreboard);
  const nextMatch =
    state.match && nextScoreboard
      ? {
          ...state.match,
          status: nextScoreboard.status,
          currentInnings: nextScoreboard.currentInnings,
          scoreboard: nextScoreboard,
        }
      : state.match;

  // Ignore stale or already-delivered balls, but preserve any newer scoreboard.
  if (ball.seq <= state.lastContiguousSeq || state.balls.some((b) => b.seq === ball.seq)) {
    if (nextScoreboard === state.scoreboard && nextMatch === state.match) {
      return state;
    }
    return {
      ...state,
      match: nextMatch,
      scoreboard: nextScoreboard,
    };
  }

  if (ball.seq === state.lastContiguousSeq + 1) {
    let nextBalls = appendBoundedBall(state.balls, ball);
    let nextCursor = ball.seq;
    const nextPending = { ...state.pendingBySeq };

    while (nextPending[nextCursor + 1]) {
      const held = nextPending[nextCursor + 1]!;
      delete nextPending[nextCursor + 1];
      nextBalls = appendBoundedBall(nextBalls, held);
      nextCursor = held.seq;
    }

    return {
      ...state,
      match: nextMatch,
      scoreboard: nextScoreboard,
      balls: nextBalls,
      lastContiguousSeq: nextCursor,
      pendingBySeq: nextPending,
    };
  }

  // Out-of-order ball (seq > lastContiguousSeq + 1): hold without advancing cursor.
  const nextPending = { ...state.pendingBySeq };
  if (!nextPending[ball.seq]) {
    const keys = Object.keys(nextPending);
    if (keys.length >= MAX_PENDING_HOLDBACK) {
      const oldestKey = Number(keys[0]);
      delete nextPending[oldestKey];
    }
    nextPending[ball.seq] = ball;
  }

  return {
    ...state,
    match: nextMatch,
    scoreboard: nextScoreboard,
    pendingBySeq: nextPending,
  };
}

export function reconcileMatchSummary(
  state: MatchStreamState,
  freshMatch: MatchSummary,
): MatchStreamState {
  const nextScoreboard = mergeScoreboard(state.scoreboard, freshMatch.scoreboard);
  return {
    ...state,
    match: {
      ...freshMatch,
      status: nextScoreboard?.status ?? freshMatch.status,
      currentInnings: nextScoreboard?.currentInnings ?? freshMatch.currentInnings,
      scoreboard: nextScoreboard ?? freshMatch.scoreboard,
    },
    scoreboard: nextScoreboard,
  };
}

export function applyCommentaryToStream(
  state: MatchStreamState,
  commentary: CommentaryItem,
): MatchStreamState {
  if (state.commentaryBySeq[commentary.seq]) {
    return state;
  }

  return {
    ...state,
    commentaryBySeq: {
      ...state.commentaryBySeq,
      [commentary.seq]: commentary,
    },
  };
}

function mergeChatLists(
  existing: PublicChatMessage[],
  incoming: PublicChatMessage[],
): PublicChatMessage[] {
  const byId = new Map<string, PublicChatMessage>();
  for (const msg of existing) {
    byId.set(msg.id, msg);
  }
  for (const msg of incoming) {
    if (!byId.has(msg.id)) {
      byId.set(msg.id, msg);
    }
  }
  const merged = Array.from(byId.values()).sort((a, b) => {
    const timeDiff = Date.parse(a.createdAt) - Date.parse(b.createdAt);
    if (timeDiff !== 0 && !Number.isNaN(timeDiff)) {
      return timeDiff;
    }
    return a.id.localeCompare(b.id);
  });
  return merged.length > MAX_UI_CHAT_MESSAGES
    ? merged.slice(-MAX_UI_CHAT_MESSAGES)
    : merged;
}

export function seedChatHistory(
  state: MatchStreamState,
  messages: PublicChatMessage[],
  hasMore: boolean,
  isRefresh = false,
): MatchStreamState {
  const nextHasMore =
    isRefresh && state.chatMessages.length > 0 ? state.chatHasMore : hasMore;

  return {
    ...state,
    chatMessages: mergeChatLists(state.chatMessages, messages),
    chatHasMore: nextHasMore,
  };
}

export function applyChatMessageToStream(
  state: MatchStreamState,
  message: PublicChatMessage,
): MatchStreamState {
  if (state.chatMessages.some((m) => m.id === message.id)) {
    return state;
  }
  return {
    ...state,
    chatMessages: mergeChatLists(state.chatMessages, [message]),
  };
}
