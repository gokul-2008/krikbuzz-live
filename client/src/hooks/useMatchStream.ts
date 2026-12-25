import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { getWebSocketBaseUrl } from '../config/env';
import { ApiClientError } from '../services/apiClient';
import { fetchChatHistory } from '../services/chatApi';
import {
  DEFAULT_RECENT_BALL_LIMIT,
  fetchDemoMatch,
  fetchRecentMatchBalls,
} from '../services/matchApi';
import type {
  BallEventData,
  CommentaryItem,
  MatchSummary,
  PublicChatMessage,
  ScoreboardSummary,
  WsIncomingMessage,
} from '../types/api';
import {
  applyBallToStream,
  applyChatMessageToStream,
  applyCommentaryToStream,
  createInitialStreamState,
  reconcileMatchSummary,
  seedChatHistory,
  seedStreamFromRest,
  type MatchStreamState,
} from './matchStreamReducer';
import {
  readOfflineScoreboardSnapshot,
  saveOfflineScoreboardSnapshot,
} from '../utils/offlineScoreboardCache';

export type StreamConnectionStatus = 'idle' | 'connecting' | 'live' | 'reconnecting' | 'offline';

const BASE_RECONNECT_DELAY_MS = 1000;
const MAX_RECONNECT_DELAY_MS = 15000;

type StreamAction =
  | { type: 'RESET' }
  | { type: 'SEED'; match: MatchSummary; balls: BallEventData[] }
  | { type: 'BALL'; ball: BallEventData; scoreboard?: ScoreboardSummary }
  | { type: 'RECONCILE'; match: MatchSummary }
  | { type: 'COMMENTARY'; commentary: CommentaryItem }
  | { type: 'CHAT_HISTORY'; messages: PublicChatMessage[]; hasMore: boolean; isRefresh?: boolean }
  | { type: 'CHAT_MESSAGE'; message: PublicChatMessage };

function streamReducer(state: MatchStreamState, action: StreamAction): MatchStreamState {
  switch (action.type) {
    case 'RESET':
      return createInitialStreamState();
    case 'SEED':
      return seedStreamFromRest(action.match, action.balls);
    case 'BALL':
      return applyBallToStream(state, action.ball, action.scoreboard);
    case 'RECONCILE':
      return reconcileMatchSummary(state, action.match);
    case 'COMMENTARY':
      return applyCommentaryToStream(state, action.commentary);
    case 'CHAT_HISTORY':
      return seedChatHistory(state, action.messages, action.hasMore, action.isRefresh);
    case 'CHAT_MESSAGE':
      return applyChatMessageToStream(state, action.message);
  }
}

export interface UseMatchStreamResult {
  match: MatchSummary | null;
  scoreboard: ScoreboardSummary | null;
  balls: BallEventData[];
  commentaryBySeq: Record<number, CommentaryItem>;
  chatMessages: PublicChatMessage[];
  chatHasMore: boolean;
  chatLoading: boolean;
  chatLoadingOlder: boolean;
  chatError: string | null;
  lastContiguousSeq: number;
  isLoading: boolean;
  isEmpty: boolean;
  isOfflineCache: boolean;
  cachedAt: string | null;
  error: string | null;
  connectionStatus: StreamConnectionStatus;
  retry: () => void;
  retryChat: () => void;
  loadOlderChat: () => Promise<void>;
  appendConfirmedChatMessage: (message: PublicChatMessage) => void;
}

export function useMatchStream(matchId = 'demo'): UseMatchStreamResult {
  const [state, dispatch] = useReducer(streamReducer, undefined, createInitialStreamState);
  const [isLoading, setIsLoading] = useState(true);
  const [isEmpty, setIsEmpty] = useState(false);
  const [isOfflineCache, setIsOfflineCache] = useState(false);
  const [cachedAt, setCachedAt] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [connectionStatus, setConnectionStatus] = useState<StreamConnectionStatus>('idle');
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [chatLoading, setChatLoading] = useState(false);
  const [chatLoadingOlder, setChatLoadingOlder] = useState(false);
  const [chatError, setChatError] = useState<string | null>(null);

  const cursorRef = useRef(0);
  const wsRef = useRef<WebSocket | null>(null);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reconnectAttemptRef = useRef(0);
  const reconcilingRef = useRef(false);
  const chatReconcilingRef = useRef(false);
  const unmountedRef = useRef(false);
  const initializedRef = useRef(false);
  const permanentErrorRef = useRef(false);
  const offlineCacheRef = useRef(false);
  const lastWsErrorRef = useRef<string | null>(null);
  const connectFnRef = useRef<(isReconnect: boolean) => void>(() => undefined);

  useEffect(() => {
    cursorRef.current = state.lastContiguousSeq;
  }, [state.lastContiguousSeq]);

  useEffect(() => {
    offlineCacheRef.current = isOfflineCache;
  }, [isOfflineCache]);

  useEffect(() => {
    if (isOfflineCache || !state.match || !state.scoreboard) {
      return;
    }
    saveOfflineScoreboardSnapshot(matchId, {
      match: state.match,
      scoreboard: state.scoreboard,
      balls: state.balls,
    });
  }, [matchId, isOfflineCache, state.match, state.scoreboard, state.balls]);

  const cleanupSocketAndTimers = useCallback(() => {
    if (reconnectTimerRef.current !== null) {
      clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    if (wsRef.current) {
      wsRef.current.onopen = null;
      wsRef.current.onmessage = null;
      wsRef.current.onerror = null;
      wsRef.current.onclose = null;
      if (
        wsRef.current.readyState === WebSocket.OPEN ||
        wsRef.current.readyState === WebSocket.CONNECTING
      ) {
        wsRef.current.close(1000, 'Client cleanup');
      }
      wsRef.current = null;
    }
  }, []);

  const reconcileScoreboard = useCallback(async () => {
    if (reconcilingRef.current || unmountedRef.current) {
      return;
    }
    reconcilingRef.current = true;
    try {
      const freshMatch = await fetchDemoMatch();
      if (freshMatch && !unmountedRef.current) {
        dispatch({ type: 'RECONCILE', match: freshMatch });
      }
    } catch {
      // Background reconciliation errors are non-fatal; live events continue
    } finally {
      reconcilingRef.current = false;
    }
  }, []);

  const reconcileChat = useCallback(async () => {
    if (chatReconcilingRef.current || unmountedRef.current) {
      return;
    }
    chatReconcilingRef.current = true;
    try {
      const history = await fetchChatHistory(matchId, { limit: 50 });
      if (!unmountedRef.current) {
        dispatch({
          type: 'CHAT_HISTORY',
          messages: history.messages,
          hasMore: history.hasMore,
          isRefresh: true,
        });
      }
    } catch {
      // Background chat recovery errors are non-fatal; live events continue
    } finally {
      chatReconcilingRef.current = false;
    }
  }, [matchId]);

  const connectWebSocket = useCallback(
    (isReconnect: boolean) => {
      if (unmountedRef.current) {
        return;
      }

      const existing = wsRef.current;
      if (
        existing &&
        (existing.readyState === WebSocket.OPEN || existing.readyState === WebSocket.CONNECTING)
      ) {
        return;
      }

      setConnectionStatus(isReconnect ? 'reconnecting' : 'connecting');
      lastWsErrorRef.current = null;

      const params = new URLSearchParams({
        matchId,
        since: String(cursorRef.current),
      });
      const ws = new WebSocket(`${getWebSocketBaseUrl()}/ws?${params.toString()}`);
      wsRef.current = ws;

      ws.onopen = () => {
        if (unmountedRef.current || wsRef.current !== ws) {
          ws.close(1000, 'Stale connection');
          return;
        }
        reconnectAttemptRef.current = 0;
        lastWsErrorRef.current = null;
        setConnectionStatus('live');
        if (isReconnect) {
          void reconcileScoreboard();
          void reconcileChat();
        }
      };

      ws.onmessage = (event: MessageEvent) => {
        if (unmountedRef.current || wsRef.current !== ws) {
          return;
        }

        let parsed: WsIncomingMessage;
        try {
          parsed = JSON.parse(String(event.data)) as WsIncomingMessage;
        } catch {
          return;
        }

        if (parsed.type === 'error') {
          lastWsErrorRef.current = parsed.error;
          return;
        }

        if (parsed.type === 'ball') {
          dispatch({
            type: 'BALL',
            ball: parsed.ball,
            scoreboard: parsed.scoreboard,
          });
          if (!parsed.scoreboard) {
            void reconcileScoreboard();
          }
          return;
        }

        if (parsed.type === 'commentary') {
          dispatch({
            type: 'COMMENTARY',
            commentary: parsed.commentary,
          });
          return;
        }

        if (parsed.type === 'chat') {
          dispatch({
            type: 'CHAT_MESSAGE',
            message: parsed.message,
          });
        }
      };

      ws.onerror = () => {
        // Let onclose handle reconnection and status transition.
      };

      ws.onclose = (event: CloseEvent) => {
        if (wsRef.current === ws) {
          wsRef.current = null;
        }
        if (unmountedRef.current) {
          return;
        }

        // Permanent policy/validation rejection (1008): stop reconnecting and surface error.
        if (event.code === 1008) {
          permanentErrorRef.current = true;
          setConnectionStatus('offline');
          setError(
            lastWsErrorRef.current ??
              (event.reason || 'Live stream connection was rejected by the server.'),
          );
          return;
        }

        const attempt = reconnectAttemptRef.current;
        reconnectAttemptRef.current += 1;
        const delay = Math.min(
          BASE_RECONNECT_DELAY_MS * Math.pow(2, attempt),
          MAX_RECONNECT_DELAY_MS,
        );

        setConnectionStatus('reconnecting');
        reconnectTimerRef.current = setTimeout(() => {
          reconnectTimerRef.current = null;
          connectFnRef.current(true);
        }, delay);
      };
    },
    [matchId, reconcileScoreboard, reconcileChat],
  );

  useEffect(() => {
    connectFnRef.current = connectWebSocket;
  }, [connectWebSocket]);

  useEffect(() => {
    const handleOffline = () => {
      if (unmountedRef.current || !initializedRef.current || permanentErrorRef.current) {
        return;
      }
      cleanupSocketAndTimers();
      setConnectionStatus('reconnecting');
    };

    const handleOnline = () => {
      if (unmountedRef.current || permanentErrorRef.current) {
        return;
      }
      if (offlineCacheRef.current) {
        setLoadAttempt((n) => n + 1);
        return;
      }
      if (!initializedRef.current) {
        return;
      }
      cleanupSocketAndTimers();
      reconnectAttemptRef.current = 0;
      connectFnRef.current(true);
    };

    window.addEventListener('offline', handleOffline);
    window.addEventListener('online', handleOnline);

    return () => {
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('online', handleOnline);
    };
  }, [cleanupSocketAndTimers]);

  const loadInitialChat = useCallback(
    async (targetMatchId: string, signal?: AbortSignal) => {
      setChatLoading(true);
      setChatError(null);
      try {
        const history = await fetchChatHistory(targetMatchId, { limit: 50, signal });
        if (!signal?.aborted && !unmountedRef.current) {
          dispatch({
            type: 'CHAT_HISTORY',
            messages: history.messages,
            hasMore: history.hasMore,
          });
          setChatLoading(false);
        }
      } catch (err) {
        if (signal?.aborted || unmountedRef.current) {
          return;
        }
        setChatError(err instanceof ApiClientError ? err.message : 'Unable to load fan chat.');
        setChatLoading(false);
      }
    },
    [],
  );

  const loadOlderChat = useCallback(async () => {
    const oldest = state.chatMessages[0];
    if (!oldest || !state.chatHasMore || chatLoadingOlder || unmountedRef.current) {
      return;
    }
    setChatLoadingOlder(true);
    setChatError(null);
    try {
      const older = await fetchChatHistory(matchId, { limit: 50, before: oldest.id });
      if (!unmountedRef.current) {
        dispatch({
          type: 'CHAT_HISTORY',
          messages: older.messages,
          hasMore: older.hasMore,
        });
      }
    } catch (err) {
      if (!unmountedRef.current) {
        setChatError(
          err instanceof ApiClientError ? err.message : 'Unable to load older messages.',
        );
      }
    } finally {
      if (!unmountedRef.current) {
        setChatLoadingOlder(false);
      }
    }
  }, [matchId, state.chatMessages, state.chatHasMore, chatLoadingOlder]);

  const retryChat = useCallback(() => {
    void loadInitialChat(matchId);
  }, [matchId, loadInitialChat]);

  const appendConfirmedChatMessage = useCallback((message: PublicChatMessage) => {
    dispatch({ type: 'CHAT_MESSAGE', message });
  }, []);

  useEffect(() => {
    unmountedRef.current = false;
    const abortController = new AbortController();

    async function loadInitial() {
      initializedRef.current = false;
      permanentErrorRef.current = false;
      cleanupSocketAndTimers();
      dispatch({ type: 'RESET' });
      setIsLoading(true);
      setIsEmpty(false);
      setIsOfflineCache(false);
      setCachedAt(null);
      setError(null);
      setConnectionStatus('idle');
      reconnectAttemptRef.current = 0;

      try {
        const demoMatch = await fetchDemoMatch(abortController.signal);
        if (abortController.signal.aborted || unmountedRef.current) {
          return;
        }

        if (!demoMatch) {
          setIsEmpty(true);
          setIsLoading(false);
          setConnectionStatus('offline');
          return;
        }

        const initialBalls = await fetchRecentMatchBalls(
          demoMatch.matchId,
          demoMatch.scoreboard.lastSeq,
          DEFAULT_RECENT_BALL_LIMIT,
          abortController.signal,
        );
        if (abortController.signal.aborted || unmountedRef.current) {
          return;
        }

        const seeded = seedStreamFromRest(demoMatch, initialBalls);
        cursorRef.current = seeded.lastContiguousSeq;
        dispatch({ type: 'SEED', match: demoMatch, balls: initialBalls });
        setIsLoading(false);

        if (seeded.lastContiguousSeq > demoMatch.scoreboard.lastSeq) {
          void reconcileScoreboard();
        }

        void loadInitialChat(demoMatch.matchId, abortController.signal);
        initializedRef.current = true;
        connectWebSocket(false);
      } catch (err) {
        if (abortController.signal.aborted || unmountedRef.current) {
          return;
        }
        const cached = readOfflineScoreboardSnapshot(matchId);
        if (cached) {
          const seeded = seedStreamFromRest(cached.match, cached.balls);
          cursorRef.current = seeded.lastContiguousSeq;
          dispatch({ type: 'SEED', match: cached.match, balls: cached.balls });
          dispatch({
            type: 'RECONCILE',
            match: { ...cached.match, scoreboard: cached.scoreboard },
          });
          setIsOfflineCache(true);
          setCachedAt(cached.cachedAt);
          setError(null);
          setIsLoading(false);
          setConnectionStatus('offline');
          return;
        }
        setError(
          err instanceof ApiClientError
            ? err.message
            : 'Unable to load match data. Please try again.',
        );
        setIsLoading(false);
        setConnectionStatus('offline');
      }
    }

    void loadInitial();

    return () => {
      unmountedRef.current = true;
      initializedRef.current = false;
      abortController.abort();
      cleanupSocketAndTimers();
    };
  }, [matchId, loadAttempt, cleanupSocketAndTimers, connectWebSocket, reconcileScoreboard, loadInitialChat]);

  const retry = useCallback(() => {
    setLoadAttempt((n) => n + 1);
  }, []);

  return {
    match: state.match,
    scoreboard: state.scoreboard,
    balls: state.balls,
    commentaryBySeq: state.commentaryBySeq,
    chatMessages: state.chatMessages,
    chatHasMore: state.chatHasMore,
    chatLoading,
    chatLoadingOlder,
    chatError,
    lastContiguousSeq: state.lastContiguousSeq,
    isLoading,
    isEmpty,
    isOfflineCache,
    cachedAt,
    error,
    connectionStatus,
    retry,
    retryChat,
    loadOlderChat,
    appendConfirmedChatMessage,
  };
}
