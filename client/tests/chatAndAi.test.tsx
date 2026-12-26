import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AskMatchPanel } from '../src/components/AskMatchPanel';
import { CommentaryFeed } from '../src/components/CommentaryFeed';
import { FanChatPanel } from '../src/components/FanChatPanel';
import { AuthContext, type AuthContextValue } from '../src/context/authContextObject';
import {
  applyChatMessageToStream,
  applyCommentaryToStream,
  seedChatHistory,
  seedStreamFromRest,
} from '../src/hooks/matchStreamReducer';
import { useMatchStream } from '../src/hooks/useMatchStream';
import { formatVoiceTranscript } from '../src/hooks/useSpeechControls';
import { ApiClientError } from '../src/services/apiClient';
import * as askApi from '../src/services/askApi';
import * as chatApi from '../src/services/chatApi';
import * as matchApi from '../src/services/matchApi';
import type { BallEventData, MatchSummary, PublicChatMessage } from '../src/types/api';

class MockWebSocket {
  static instances: MockWebSocket[] = [];
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;

  readonly url: string;
  readyState = MockWebSocket.CONNECTING;
  onopen: ((ev: Event) => void) | null = null;
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  onclose: ((ev: CloseEvent) => void) | null = null;

  constructor(url: string) {
    this.url = url;
    MockWebSocket.instances.push(this);
  }

  emitOpen() {
    this.readyState = MockWebSocket.OPEN;
    this.onopen?.(new Event('open'));
  }

  emitMessage(payload: unknown) {
    this.onmessage?.({ data: JSON.stringify(payload) } as MessageEvent);
  }

  emitClose(code = 1006, reason = '') {
    this.readyState = MockWebSocket.CLOSED;
    this.onclose?.({ code, reason } as CloseEvent);
  }

  close() {
    this.readyState = MockWebSocket.CLOSED;
  }
}

function makeMatch(lastSeq = 1): MatchSummary {
  return {
    matchId: 'demo',
    title: 'India vs Australia — Demo T20',
    format: 'T20',
    teams: {
      teamA: { name: 'India', shortName: 'IND' },
      teamB: { name: 'Australia', shortName: 'AUS' },
    },
    status: 'LIVE',
    isDemo: true,
    currentInnings: 1,
    maxOvers: 20,
    scoreboard: {
      matchId: 'demo',
      status: 'LIVE',
      currentInnings: 1,
      lastSeq,
      innings: [
        {
          inningsNumber: 1,
          battingTeam: 'IND',
          bowlingTeam: 'AUS',
          runs: 4,
          wickets: 0,
          legalBalls: 1,
          startedOver: 0,
          overs: '0.1',
          runRate: 24,
        },
      ],
    },
  };
}

function makeBall(seq: number): BallEventData {
  return {
    matchId: 'demo',
    seq,
    innings: 1,
    over: 0,
    ballNumber: seq,
    overLabel: `0.${seq}`,
    batter: 'V. Kohli',
    bowler: 'M. Starc',
    runs: { batter: 4, wide: 0, noBall: 0, bye: 0, legBye: 0, total: 4 },
    extraType: 'NONE',
    isLegal: true,
    wicket: { isWicket: false },
    summary: `FOUR! Ball ${seq}`,
    timestamp: '2026-12-22T02:00:00Z',
  };
}

function makeChatMsg(id: string, text: string, createdAt = '2026-12-22T02:00:00Z'): PublicChatMessage {
  return {
    id,
    matchId: 'demo',
    userId: 'u1',
    userName: 'Gokul',
    text,
    createdAt,
  };
}

function renderWithAuth(ui: React.ReactElement, authOverrides?: Partial<AuthContextValue>) {
  const logout = vi.fn();
  const value: AuthContextValue = {
    user: { id: 'u1', name: 'Gokul', email: 'gokul@example.com', role: 'FAN' },
    token: 'jwt-token',
    isAuthenticated: true,
    isLoading: false,
    login: vi.fn(),
    signup: vi.fn(),
    logout,
    ...authOverrides,
  };
  return {
    logout,
    ...render(<AuthContext.Provider value={value}>{ui}</AuthContext.Provider>),
  };
}

function StreamChatCommentaryHarness() {
  const {
    lastContiguousSeq,
    scoreboard,
    chatMessages,
    chatHasMore,
    commentaryBySeq,
    loadOlderChat,
  } = useMatchStream('demo');

  return (
    <div>
      <span data-testid="cursor">{lastContiguousSeq}</span>
      <span data-testid="runs">{scoreboard?.innings[0]?.runs ?? 0}</span>
      <span data-testid="chat-ids">{chatMessages.map((m) => m.id).join(',')}</span>
      <span data-testid="has-more">{String(chatHasMore)}</span>
      <span data-testid="comm-keys">{Object.keys(commentaryBySeq).join(',')}</span>
      <button type="button" onClick={() => void loadOlderChat()}>
        Load Older
      </button>
    </div>
  );
}

describe('Stage 6.5: Chat, Commentary & Ask-the-Match', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    MockWebSocket.instances = [];
    vi.stubGlobal('WebSocket', MockWebSocket as unknown as typeof WebSocket);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('prevents duplicate commentary and duplicate chat messages without altering ball cursor or scoreboard', () => {
    const base = seedStreamFromRest(makeMatch(1), [makeBall(1)]);

    const withComm1 = applyCommentaryToStream(base, {
      matchId: 'demo',
      seq: 99,
      innings: 1,
      overLabel: '0.1',
      text: 'Gemini line',
      source: 'GEMINI',
      createdAt: '2026-12-22T02:00:01Z',
    });
    const withDupComm = applyCommentaryToStream(withComm1, {
      matchId: 'demo',
      seq: 99,
      innings: 1,
      overLabel: '0.1',
      text: 'Different duplicate text',
      source: 'FALLBACK',
      createdAt: '2026-12-22T02:00:02Z',
    });

    expect(withDupComm.commentaryBySeq[99]?.text).toBe('Gemini line');
    expect(withDupComm.lastContiguousSeq).toBe(1);
    expect(withDupComm.scoreboard?.innings[0]?.runs).toBe(4);

    const withHist = seedChatHistory(withDupComm, [makeChatMsg('c1', 'Hello')], false);
    const withLive = applyChatMessageToStream(withHist, makeChatMsg('c2', 'World', '2026-12-22T02:00:05Z'));
    const withDupChat = applyChatMessageToStream(withLive, makeChatMsg('c2', 'World', '2026-12-22T02:00:05Z'));

    expect(withDupChat.chatMessages.map((m) => m.id)).toEqual(['c1', 'c2']);
    expect(withDupChat.lastContiguousSeq).toBe(1);
  });

  it('loads chat history, paginates older messages, receives realtime chat/commentary, and leaves ball cursor untouched', async () => {
    vi.spyOn(matchApi, 'fetchDemoMatch').mockResolvedValue(makeMatch(1));
    vi.spyOn(matchApi, 'fetchRecentMatchBalls').mockResolvedValue([makeBall(1)]);
    const chatSpy = vi
      .spyOn(chatApi, 'fetchChatHistory')
      .mockResolvedValueOnce({
        matchId: 'demo',
        messages: [makeChatMsg('c2', 'Second', '2026-12-22T02:00:02Z')],
        hasMore: true,
      })
      .mockResolvedValueOnce({
        matchId: 'demo',
        messages: [makeChatMsg('c1', 'First', '2026-12-22T02:00:01Z')],
        hasMore: false,
      });

    render(<StreamChatCommentaryHarness />);

    await waitFor(() => {
      expect(screen.getByTestId('chat-ids')).toHaveTextContent('c2');
      expect(screen.getByTestId('has-more')).toHaveTextContent('true');
    });

    // Receive realtime chat + commentary over WebSocket
    const ws = MockWebSocket.instances[0]!;
    act(() => {
      ws.emitOpen();
      ws.emitMessage({
        type: 'chat',
        matchId: 'demo',
        message: makeChatMsg('c3', 'Realtime', '2026-12-22T02:00:03Z'),
      });
      ws.emitMessage({
        type: 'commentary',
        seq: 1,
        matchId: 'demo',
        commentary: {
          matchId: 'demo',
          seq: 1,
          innings: 1,
          overLabel: '0.1',
          text: 'Cracking shot!',
          source: 'GEMINI',
          createdAt: '2026-12-22T02:00:03Z',
        },
      });
    });

    expect(screen.getByTestId('chat-ids')).toHaveTextContent('c2,c3');
    expect(screen.getByTestId('comm-keys')).toHaveTextContent('1');
    expect(screen.getByTestId('cursor')).toHaveTextContent('1');
    expect(screen.getByTestId('runs')).toHaveTextContent('4');

    // Load older page using before=c2
    fireEvent.click(screen.getByRole('button', { name: 'Load Older' }));
    await waitFor(() => {
      expect(chatSpy).toHaveBeenNthCalledWith(2, 'demo', { limit: 50, before: 'c2' });
      expect(screen.getByTestId('chat-ids')).toHaveTextContent('c1,c2,c3');
      expect(screen.getByTestId('has-more')).toHaveTextContent('false');
    });
  });

  it('renders GEMINI and FALLBACK commentary labels accurately without mislabeling fallback', () => {
    render(
      <CommentaryFeed
        balls={[makeBall(1), makeBall(2)]}
        commentaryBySeq={{
          1: {
            matchId: 'demo',
            seq: 1,
            innings: 1,
            overLabel: '0.1',
            text: 'Gemini boundary call',
            source: 'GEMINI',
            createdAt: '2026-12-22T02:00:01Z',
          },
          2: {
            matchId: 'demo',
            seq: 2,
            innings: 1,
            overLabel: '0.2',
            text: '0.2 M. Starc to V. Kohli: FOUR! Ball 2',
            source: 'FALLBACK',
            createdAt: '2026-12-22T02:00:04Z',
          },
        }}
      />,
    );

    expect(screen.getByText('Gemini boundary call')).toBeInTheDocument();
    expect(screen.getByText('AI-generated commentary')).toBeInTheDocument();
    expect(screen.getByText('Deterministic fallback commentary')).toBeInTheDocument();
  });

  it('handles FanChatPanel submission, 422 moderation, 429 Retry-After, and 401 session expiry', async () => {
    const postSpy = vi.spyOn(chatApi, 'postChatMessage');
    const onMessageConfirmed = vi.fn();

    const { logout } = renderWithAuth(
      <FanChatPanel
        matchId="demo"
        messages={[makeChatMsg('c0', 'Existing')]}
        hasMore={false}
        isLoading={false}
        isLoadingOlder={false}
        loadError={null}
        onRetryLoad={vi.fn()}
        onLoadOlder={vi.fn()}
        onMessageConfirmed={onMessageConfirmed}
      />,
    );

    const input = screen.getByLabelText('Chat message');
    const sendBtn = screen.getByRole('button', { name: 'Send chat message' });

    // 1. 422 Moderation rejection
    postSpy.mockRejectedValueOnce(new ApiClientError('Message rejected by AI moderation', 422));
    fireEvent.change(input, { target: { value: 'Abusive text' } });
    fireEvent.click(sendBtn);
    await waitFor(() => {
      expect(screen.getByText('Message rejected by AI moderation')).toBeInTheDocument();
    });
    expect(onMessageConfirmed).not.toHaveBeenCalled();

    // 2. 429 Rate limit with Retry-After
    postSpy.mockRejectedValueOnce(
      new ApiClientError('Rate limit exceeded', 429, { retryAfterSeconds: 8 }),
    );
    fireEvent.change(input, { target: { value: 'Fast msg' } });
    fireEvent.click(sendBtn);
    await waitFor(() => {
      expect(screen.getByText(/Please wait 8s/i)).toBeInTheDocument();
    });

    // 3. Successful submission
    const confirmed = makeChatMsg('c1', 'Go India!');
    postSpy.mockResolvedValueOnce(confirmed);
    fireEvent.change(input, { target: { value: 'Go India!' } });
    fireEvent.click(sendBtn);
    await waitFor(() => {
      expect(onMessageConfirmed).toHaveBeenCalledWith(confirmed);
    });

    // 4. 401 Session expiry
    postSpy.mockRejectedValueOnce(new ApiClientError('Invalid token', 401));
    fireEvent.change(input, { target: { value: 'Expired test' } });
    fireEvent.click(sendBtn);
    await waitFor(() => {
      expect(logout).toHaveBeenCalledTimes(1);
    });
  });

  it('handles AskMatchPanel answers, refusals, invalid question validation, and 429 rate limits', async () => {
    const askSpy = vi.spyOn(askApi, 'askMatchQuestion');

    renderWithAuth(<AskMatchPanel matchId="demo" />);

    const input = screen.getByLabelText('Ask a question about this match');
    const askBtn = screen.getByRole('button', { name: 'Submit match question' });

    // 1. Invalid short question
    fireEvent.change(input, { target: { value: 'Hi' } });
    fireEvent.click(askBtn);
    expect(screen.getByText(/between 3 and 300 characters/i)).toBeInTheDocument();
    expect(askSpy).not.toHaveBeenCalled();

    // 2. Valid grounded answer with score snapshot metadata
    askSpy.mockResolvedValueOnce({
      answer: 'India is 4/0 after 0.1 overs.',
      matchId: 'demo',
      lastSeq: 1,
      currentInnings: 1,
      scoreboard: {
        matchId: 'demo',
        status: 'LIVE',
        currentInnings: 1,
        lastSeq: 1,
        innings: [
          {
            inningsNumber: 1,
            battingTeam: 'IND',
            bowlingTeam: 'AUS',
            runs: 4,
            wickets: 0,
            legalBalls: 1,
            overs: '0.1',
            runRate: 24,
          },
        ],
      },
    });
    fireEvent.change(input, { target: { value: 'What is the score?' } });
    fireEvent.click(askBtn);
    await waitFor(() => {
      expect(screen.getByText('India is 4/0 after 0.1 overs.')).toBeInTheDocument();
      expect(
        screen.getByText(/Score at time of question: Innings 1 — IND 4\/0 \(0\.1 ov\) • Seq #1/i),
      ).toBeInTheDocument();
    });

    // 3. Refusal response
    askSpy.mockResolvedValueOnce({
      answer: 'I cannot answer that from the available match data.',
    });
    fireEvent.change(input, { target: { value: 'Who is on strike?' } });
    fireEvent.click(askBtn);
    await waitFor(() => {
      expect(screen.getByText('Insufficient stored match data')).toBeInTheDocument();
    });

    // 4. 429 Rate limit
    askSpy.mockRejectedValueOnce(
      new ApiClientError('Rate limit exceeded', 429, { retryAfterSeconds: 30 }),
    );
    fireEvent.change(input, { target: { value: 'Who is bowling?' } });
    fireEvent.click(askBtn);
    await waitFor(() => {
      expect(screen.getByText(/Please wait 30s/i)).toBeInTheDocument();
    });
  });

  it('retains both WS and REST chat messages when WS chat arrives while initial REST history is pending', async () => {
    vi.spyOn(matchApi, 'fetchDemoMatch').mockResolvedValue(makeMatch(1));
    vi.spyOn(matchApi, 'fetchRecentMatchBalls').mockResolvedValue([makeBall(1)]);

    let resolveHistory!: (value: chatApi.ChatHistoryResponse) => void;
    vi.spyOn(chatApi, 'fetchChatHistory').mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveHistory = resolve;
        }),
    );

    render(<StreamChatCommentaryHarness />);

    await waitFor(() => {
      expect(MockWebSocket.instances).toHaveLength(1);
    });

    const ws = MockWebSocket.instances[0]!;
    act(() => {
      ws.emitOpen();
      ws.emitMessage({
        type: 'chat',
        matchId: 'demo',
        message: makeChatMsg('c2', 'Live before REST', '2026-12-22T02:00:02Z'),
      });
    });

    expect(screen.getByTestId('chat-ids')).toHaveTextContent('c2');

    await act(async () => {
      resolveHistory({
        matchId: 'demo',
        messages: [
          makeChatMsg('c1', 'Older from REST', '2026-12-22T02:00:01Z'),
          makeChatMsg('c2', 'Live before REST', '2026-12-22T02:00:02Z'),
        ],
        hasMore: false,
      });
    });

    expect(screen.getByTestId('chat-ids')).toHaveTextContent('c1,c2');
  });

  it('recovers missed chat messages on WebSocket reconnect without duplicating existing ones', async () => {
    vi.useFakeTimers();
    try {
      vi.spyOn(matchApi, 'fetchDemoMatch').mockResolvedValue(makeMatch(1));
      vi.spyOn(matchApi, 'fetchRecentMatchBalls').mockResolvedValue([makeBall(1)]);

      const chatSpy = vi
        .spyOn(chatApi, 'fetchChatHistory')
        .mockResolvedValueOnce({
          matchId: 'demo',
          messages: [makeChatMsg('c1', 'Initial', '2026-12-22T02:00:01Z')],
          hasMore: false,
        })
        .mockResolvedValueOnce({
          matchId: 'demo',
          messages: [
            makeChatMsg('c1', 'Initial', '2026-12-22T02:00:01Z'),
            makeChatMsg('c2', 'Missed while offline', '2026-12-22T02:00:02Z'),
          ],
          hasMore: true,
        });

      render(<StreamChatCommentaryHarness />);

      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
      });

      const ws1 = MockWebSocket.instances[0]!;
      act(() => {
        ws1.emitOpen();
      });
      expect(screen.getByTestId('chat-ids')).toHaveTextContent('c1');

      // Disconnect, advance past 1000ms reconnect backoff, then open ws2
      act(() => {
        ws1.emitClose(1006);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000);
      });

      const ws2 = MockWebSocket.instances[1]!;
      await act(async () => {
        ws2.emitOpen();
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(chatSpy).toHaveBeenCalledTimes(2);
      expect(screen.getByTestId('chat-ids')).toHaveTextContent('c1,c2');
      // Refresh must preserve existing chatHasMore=false rather than resetting to true
      expect(screen.getByTestId('has-more')).toHaveTextContent('false');
    } finally {
      vi.useRealTimers();
    }
  });

  it('attaches commentary when commentary arrives before its corresponding ball', () => {
    const initial = seedStreamFromRest(makeMatch(1), [makeBall(1)]);
    const withEarlyCommentary = applyCommentaryToStream(initial, {
      matchId: 'demo',
      seq: 2,
      innings: 1,
      overLabel: '0.2',
      text: 'Early AI commentary for ball 2',
      source: 'GEMINI',
      createdAt: '2026-12-22T02:00:05Z',
    });

    render(
      <CommentaryFeed
        balls={[makeBall(1), makeBall(2)]}
        commentaryBySeq={withEarlyCommentary.commentaryBySeq}
      />,
    );

    expect(screen.getByText('Early AI commentary for ball 2')).toBeInTheDocument();
    expect(screen.getByText('AI-generated commentary')).toBeInTheDocument();
  });

  it('preserves chatHasMore on latest-50 refresh after older pages are loaded', () => {
    const base = seedStreamFromRest(makeMatch(1), [makeBall(1)]);
    const initial = seedChatHistory(
      base,
      [makeChatMsg('c2', 'Msg 2', '2026-12-22T02:00:02Z')],
      true,
    );
    expect(initial.chatHasMore).toBe(true);

    // User loads older page and reaches the beginning (hasMore = false)
    const afterOlder = seedChatHistory(
      initial,
      [makeChatMsg('c1', 'Msg 1', '2026-12-22T02:00:01Z')],
      false,
      false,
    );
    expect(afterOlder.chatHasMore).toBe(false);

    // Reconnect latest-50 refresh returns hasMore=true, which must NOT overwrite false
    const afterRefresh = seedChatHistory(
      afterOlder,
      [
        makeChatMsg('c2', 'Msg 2', '2026-12-22T02:00:02Z'),
        makeChatMsg('c3', 'Msg 3', '2026-12-22T02:00:03Z'),
      ],
      true,
      true,
    );
    expect(afterRefresh.chatHasMore).toBe(false);
    expect(afterRefresh.chatMessages.map((m) => m.id)).toEqual(['c1', 'c2', 'c3']);
  });

  it('preserves scroll position when prepending older messages and only auto-scrolls near bottom', () => {
    let mockScrollHeight = 200;
    const origScrollHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollHeight');
    const origClientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight');

    Object.defineProperty(HTMLElement.prototype, 'scrollHeight', {
      configurable: true,
      get: () => mockScrollHeight,
    });
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
      configurable: true,
      get: () => 100,
    });

    try {
      const initialMessages = [
        makeChatMsg('c2', 'Second', '2026-12-22T02:00:02Z'),
        makeChatMsg('c3', 'Third', '2026-12-22T02:00:03Z'),
      ];

      const { rerender } = renderWithAuth(
        <FanChatPanel
          matchId="demo"
          messages={initialMessages}
          hasMore={true}
          isLoading={false}
          isLoadingOlder={false}
          loadError={null}
          onRetryLoad={vi.fn()}
          onLoadOlder={vi.fn()}
          onMessageConfirmed={vi.fn()}
        />,
      );

      const listEl = screen.getByLabelText('Fan chat messages') as HTMLDivElement;

      // User scrolls up to read older messages (scrollTop=10, far from bottom)
      listEl.scrollTop = 10;
      fireEvent.scroll(listEl);

      // Prepend older message (scrollHeight grows by 60 -> 260)
      mockScrollHeight = 260;
      rerender(
        <AuthContext.Provider
          value={{
            user: { id: 'u1', name: 'Gokul', email: 'gokul@example.com', role: 'FAN' },
            token: 'jwt-token',
            isAuthenticated: true,
            isLoading: false,
            login: vi.fn(),
            signup: vi.fn(),
            logout: vi.fn(),
          }}
        >
          <FanChatPanel
            matchId="demo"
            messages={[makeChatMsg('c1', 'First', '2026-12-22T02:00:01Z'), ...initialMessages]}
            hasMore={false}
            isLoading={false}
            isLoadingOlder={false}
            loadError={null}
            onRetryLoad={vi.fn()}
            onLoadOlder={vi.fn()}
            onMessageConfirmed={vi.fn()}
          />
        </AuthContext.Provider>,
      );

      // scrollTop adjusts by +60 (10 -> 70) to preserve reading position
      expect(listEl.scrollTop).toBe(70);

      // New message arrives while user is still scrolled up -> must NOT pull to bottom
      mockScrollHeight = 320;
      rerender(
        <AuthContext.Provider
          value={{
            user: { id: 'u1', name: 'Gokul', email: 'gokul@example.com', role: 'FAN' },
            token: 'jwt-token',
            isAuthenticated: true,
            isLoading: false,
            login: vi.fn(),
            signup: vi.fn(),
            logout: vi.fn(),
          }}
        >
          <FanChatPanel
            matchId="demo"
            messages={[
              makeChatMsg('c1', 'First', '2026-12-22T02:00:01Z'),
              ...initialMessages,
              makeChatMsg('c4', 'Fourth', '2026-12-22T02:00:04Z'),
            ]}
            hasMore={false}
            isLoading={false}
            isLoadingOlder={false}
            loadError={null}
            onRetryLoad={vi.fn()}
            onLoadOlder={vi.fn()}
            onMessageConfirmed={vi.fn()}
          />
        </AuthContext.Provider>,
      );
      expect(listEl.scrollTop).toBe(70);

      // User scrolls to bottom, then a new message arrives -> auto-scrolls to 380
      listEl.scrollTop = 220;
      fireEvent.scroll(listEl);
      mockScrollHeight = 380;
      rerender(
        <AuthContext.Provider
          value={{
            user: { id: 'u1', name: 'Gokul', email: 'gokul@example.com', role: 'FAN' },
            token: 'jwt-token',
            isAuthenticated: true,
            isLoading: false,
            login: vi.fn(),
            signup: vi.fn(),
            logout: vi.fn(),
          }}
        >
          <FanChatPanel
            matchId="demo"
            messages={[
              makeChatMsg('c1', 'First', '2026-12-22T02:00:01Z'),
              ...initialMessages,
              makeChatMsg('c4', 'Fourth', '2026-12-22T02:00:04Z'),
              makeChatMsg('c5', 'Fifth', '2026-12-22T02:00:05Z'),
            ]}
            hasMore={false}
            isLoading={false}
            isLoadingOlder={false}
            loadError={null}
            onRetryLoad={vi.fn()}
            onLoadOlder={vi.fn()}
            onMessageConfirmed={vi.fn()}
          />
        </AuthContext.Provider>,
      );
      expect(listEl.scrollTop).toBe(380);
    } finally {
      if (origScrollHeight) {
        Object.defineProperty(HTMLElement.prototype, 'scrollHeight', origScrollHeight);
      }
      if (origClientHeight) {
        Object.defineProperty(HTMLElement.prototype, 'clientHeight', origClientHeight);
      }
    }
  });

  describe('Voice Ask the Match', () => {
    const winRecord = window as unknown as Record<string, unknown>;
    const origSpeechRecognition = winRecord.SpeechRecognition;
    const origWebkitSpeechRecognition = winRecord.webkitSpeechRecognition;
    const origSpeechSynthesis = winRecord.speechSynthesis;
    const origUtterance = (globalThis as Record<string, unknown>).SpeechSynthesisUtterance;

    afterEach(() => {
      winRecord.SpeechRecognition = origSpeechRecognition;
      winRecord.webkitSpeechRecognition = origWebkitSpeechRecognition;
      Object.defineProperty(window, 'speechSynthesis', {
        value: origSpeechSynthesis,
        configurable: true,
        writable: true,
      });
      (globalThis as Record<string, unknown>).SpeechSynthesisUtterance = origUtterance;
    });

    function installMockSpeechApis() {
      const instances: Array<{
        lang: string;
        continuous: boolean;
        interimResults: boolean;
        maxAlternatives: number;
        onresult: ((e: unknown) => void) | null;
        onerror: ((e: unknown) => void) | null;
        onend: (() => void) | null;
        start: ReturnType<typeof vi.fn>;
        stop: ReturnType<typeof vi.fn>;
        abort: ReturnType<typeof vi.fn>;
      }> = [];

      class MockSpeechRecognition {
        lang = '';
        continuous = true;
        interimResults = true;
        maxAlternatives = 0;
        onresult: ((e: unknown) => void) | null = null;
        onerror: ((e: unknown) => void) | null = null;
        onend: (() => void) | null = null;
        start = vi.fn();
        stop = vi.fn();
        abort = vi.fn();

        constructor() {
          instances.push(this);
        }
      }

      const speakSpy = vi.fn();
      const cancelSpy = vi.fn();

      class MockUtterance {
        text: string;
        lang = '';
        onend: (() => void) | null = null;
        onerror: (() => void) | null = null;
        constructor(text: string) {
          this.text = text;
        }
      }

      winRecord.webkitSpeechRecognition = MockSpeechRecognition;
      Object.defineProperty(window, 'speechSynthesis', {
        value: { speak: speakSpy, cancel: cancelSpy },
        configurable: true,
        writable: true,
      });
      (globalThis as Record<string, unknown>).SpeechSynthesisUtterance = MockUtterance;

      return { instances, speakSpy, cancelSpy };
    }

    it('gracefully hides voice controls when SpeechRecognition and speechSynthesis are unavailable while keeping text Ask working', async () => {
      delete winRecord.SpeechRecognition;
      delete winRecord.webkitSpeechRecognition;
      Object.defineProperty(window, 'speechSynthesis', {
        value: undefined,
        configurable: true,
        writable: true,
      });

      const askSpy = vi.spyOn(askApi, 'askMatchQuestion').mockResolvedValueOnce({
        answer: 'India is 120/2 after 14.0 overs.',
      });

      renderWithAuth(<AskMatchPanel matchId="demo" />);

      expect(screen.queryByRole('button', { name: /voice/i })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /read answers aloud/i })).not.toBeInTheDocument();

      fireEvent.change(screen.getByLabelText('Ask a question about this match'), {
        target: { value: 'What is the score?' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Submit match question' }));

      await waitFor(() => {
        expect(screen.getByText('India is 120/2 after 14.0 overs.')).toBeInTheDocument();
      });
      expect(askSpy).toHaveBeenCalledTimes(1);
    });

    it('starts one-shot en-IN recognition, populates input without auto-submitting, and submits once on user Ask', async () => {
      const { instances } = installMockSpeechApis();
      const askSpy = vi.spyOn(askApi, 'askMatchQuestion').mockResolvedValueOnce({
        answer: 'India is 95/1 after 10.2 overs.',
      });

      renderWithAuth(<AskMatchPanel matchId="demo" />);

      const micBtn = screen.getByRole('button', { name: 'Start voice question' });
      expect(micBtn).toHaveAttribute('aria-pressed', 'false');

      fireEvent.click(micBtn);

      expect(instances).toHaveLength(1);
      const rec = instances[0]!;
      expect(rec.lang).toBe('en-IN');
      expect(rec.continuous).toBe(false);
      expect(rec.interimResults).toBe(false);
      expect(rec.start).toHaveBeenCalledTimes(1);
      expect(screen.getByRole('status')).toHaveTextContent(/Listening/i);
      expect(screen.getByRole('button', { name: 'Stop voice input' })).toHaveAttribute(
        'aria-pressed',
        'true',
      );

      act(() => {
        rec.onresult?.({
          results: [{ isFinal: true, 0: { transcript: 'What is India score now' } }],
        });
        rec.onend?.();
      });

      const input = screen.getByLabelText('Ask a question about this match') as HTMLInputElement;
      expect(input.value).toBe('What is India score now?');
      // Must NOT auto-submit
      expect(askSpy).not.toHaveBeenCalled();

      // User can edit and submit once
      fireEvent.change(input, { target: { value: 'What is India score?' } });
      fireEvent.click(screen.getByRole('button', { name: 'Submit match question' }));

      await waitFor(() => {
        expect(screen.getByText('India is 95/1 after 10.2 overs.')).toBeInTheDocument();
      });
      expect(askSpy).toHaveBeenCalledTimes(1);
      expect(askSpy).toHaveBeenCalledWith('demo', 'What is India score?', 'jwt-token');
    });

    it('handles speech recognition errors gracefully without crashing or calling Ask API', () => {
      const { instances } = installMockSpeechApis();
      const askSpy = vi.spyOn(askApi, 'askMatchQuestion');

      renderWithAuth(<AskMatchPanel matchId="demo" />);
      fireEvent.click(screen.getByRole('button', { name: 'Start voice question' }));

      const rec = instances[0]!;
      act(() => {
        rec.onerror?.({ error: 'not-allowed' });
      });

      expect(screen.getByRole('alert')).toHaveTextContent(/Microphone permission denied/i);
      expect(screen.queryByRole('status')).not.toBeInTheDocument();
      expect(askSpy).not.toHaveBeenCalled();
    });

    it('speaks actual answer on Listen, cancels on Stop, and cleans up recognition and speech on unmount', async () => {
      const { instances, speakSpy, cancelSpy } = installMockSpeechApis();
      vi.spyOn(askApi, 'askMatchQuestion').mockResolvedValueOnce({
        answer: 'Australia needs 42 runs from 24 balls.',
      });

      const { unmount } = renderWithAuth(<AskMatchPanel matchId="demo" />);

      const toggleBtn = screen.getByRole('button', { name: 'Read answers aloud' });
      expect(toggleBtn).toHaveAttribute('aria-pressed', 'false');

      fireEvent.change(screen.getByLabelText('Ask a question about this match'), {
        target: { value: 'How many runs needed?' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Submit match question' }));

      await waitFor(() => {
        expect(screen.getByText('Australia needs 42 runs from 24 balls.')).toBeInTheDocument();
      });
      expect(speakSpy).not.toHaveBeenCalled();

      // Click Listen on the answer card
      fireEvent.click(screen.getByRole('button', { name: 'Listen to answer' }));
      expect(cancelSpy).toHaveBeenCalledTimes(1);
      expect(speakSpy).toHaveBeenCalledTimes(1);
      const spokenUtterance = speakSpy.mock.calls[0]![0] as { text: string; lang: string };
      expect(spokenUtterance.text).toBe('Australia needs 42 runs from 24 balls.');
      expect(spokenUtterance.lang).toBe('en-IN');

      // Click Stop
      fireEvent.click(screen.getByRole('button', { name: 'Stop reading answer' }));
      expect(cancelSpy).toHaveBeenCalledTimes(2);

      // Start listening then unmount -> must abort recognition and cancel speech
      fireEvent.click(screen.getByRole('button', { name: 'Start voice question' }));
      const rec = instances[0]!;
      unmount();
      expect(rec.abort).toHaveBeenCalled();
      expect(cancelSpy).toHaveBeenCalledTimes(3);
    });

    it('appends ? to recognized question-style speech without ending punctuation while preserving existing punctuation', () => {
      expect(formatVoiceTranscript('What is the current score')).toBe('What is the current score?');
      expect(formatVoiceTranscript('What is the current score?')).toBe('What is the current score?');
      expect(formatVoiceTranscript('Tell me the score.')).toBe('Tell me the score.');
      expect(formatVoiceTranscript('Show me the score!')).toBe('Show me the score!');

      const { instances } = installMockSpeechApis();
      const askSpy = vi.spyOn(askApi, 'askMatchQuestion');
      renderWithAuth(<AskMatchPanel matchId="demo" />);

      fireEvent.click(screen.getByRole('button', { name: 'Start voice question' }));
      act(() => {
        instances[0]!.onresult?.({
          results: [{ isFinal: true, 0: { transcript: 'What is the current score' } }],
        });
      });

      const input = screen.getByLabelText('Ask a question about this match') as HTMLInputElement;
      expect(input.value).toBe('What is the current score?');
      expect(askSpy).not.toHaveBeenCalled();
    });

    it('speaks existing latest answer when Read Aloud is enabled, stops on disable, and auto-reads future answers', async () => {
      const speakSpy = vi.fn();
      const cancelSpy = vi.fn();
      const resumeSpy = vi.fn();
      const synthMock = {
        speak: speakSpy,
        cancel: cancelSpy,
        resume: resumeSpy,
        speaking: false,
        pending: false,
        paused: false,
        getVoices: () => [
          { lang: 'en-US', name: 'English US', default: true } as SpeechSynthesisVoice,
        ],
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      };
      Object.defineProperty(window, 'speechSynthesis', {
        value: synthMock,
        configurable: true,
        writable: true,
      });
      class MockUtterance {
        text: string;
        lang = '';
        voice: SpeechSynthesisVoice | null = null;
        onend: (() => void) | null = null;
        onerror: ((event?: unknown) => void) | null = null;
        constructor(text: string) {
          this.text = text;
        }
      }
      (globalThis as Record<string, unknown>).SpeechSynthesisUtterance = MockUtterance;

      const askSpy = vi
        .spyOn(askApi, 'askMatchQuestion')
        .mockResolvedValueOnce({ answer: 'India is 100/2 after 12 overs.' })
        .mockResolvedValueOnce({ answer: 'Virat Kohli hit a six.' });

      renderWithAuth(<AskMatchPanel matchId="demo" />);

      // Ask first question with Read Aloud off
      fireEvent.change(screen.getByLabelText('Ask a question about this match'), {
        target: { value: 'What is the score?' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Submit match question' }));
      await waitFor(() => {
        expect(screen.getByText('India is 100/2 after 12 overs.')).toBeInTheDocument();
      });
      expect(speakSpy).not.toHaveBeenCalled();

      // Enable Read Aloud -> immediately speaks existing latest answer using English fallback voice
      const toggleBtn = screen.getByRole('button', { name: 'Read answers aloud' });
      fireEvent.click(toggleBtn);
      expect(toggleBtn).toHaveAttribute('aria-pressed', 'true');
      expect(speakSpy).toHaveBeenCalledTimes(1);
      const firstUtterance = speakSpy.mock.calls[0]![0] as MockUtterance;
      expect(firstUtterance.text).toBe('India is 100/2 after 12 overs.');
      expect(firstUtterance.lang).toBe('en-US');
      expect(cancelSpy).not.toHaveBeenCalled(); // avoided unnecessary cancel when idle

      // Disable Read Aloud while speaking -> cancels speech and resets button
      synthMock.speaking = true;
      fireEvent.click(toggleBtn);
      expect(toggleBtn).toHaveAttribute('aria-pressed', 'false');
      expect(cancelSpy).toHaveBeenCalledTimes(1);
      expect(screen.getByRole('button', { name: 'Listen to answer' })).toBeInTheDocument();

      // Re-enable Read Aloud and ask a second question -> future answer is spoken automatically
      synthMock.speaking = false;
      fireEvent.click(toggleBtn);
      expect(speakSpy).toHaveBeenCalledTimes(2);

      fireEvent.change(screen.getByLabelText('Ask a question about this match'), {
        target: { value: 'What happened last ball?' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Submit match question' }));
      await waitFor(() => {
        expect(screen.getByText('Virat Kohli hit a six.')).toBeInTheDocument();
      });
      expect(askSpy).toHaveBeenCalledTimes(2);
      expect(speakSpy).toHaveBeenCalledTimes(3);
      const futureUtterance = speakSpy.mock.calls[2]![0] as MockUtterance;
      expect(futureUtterance.text).toBe('Virat Kohli hit a six.');
    });

    it('surfaces user-visible feedback on speech synthesis errors while ignoring interrupted/canceled events', async () => {
      const speakSpy = vi.fn();
      Object.defineProperty(window, 'speechSynthesis', {
        value: {
          speak: speakSpy,
          cancel: vi.fn(),
          speaking: false,
          pending: false,
          paused: false,
          getVoices: () => [],
        },
        configurable: true,
        writable: true,
      });
      class MockUtterance {
        text: string;
        lang = '';
        onend: (() => void) | null = null;
        onerror: ((event?: unknown) => void) | null = null;
        constructor(text: string) {
          this.text = text;
        }
      }
      (globalThis as Record<string, unknown>).SpeechSynthesisUtterance = MockUtterance;

      vi.spyOn(askApi, 'askMatchQuestion').mockResolvedValueOnce({
        answer: 'India needs 12 runs.',
      });

      renderWithAuth(<AskMatchPanel matchId="demo" />);

      fireEvent.change(screen.getByLabelText('Ask a question about this match'), {
        target: { value: 'How many runs needed?' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Submit match question' }));
      await waitFor(() => {
        expect(screen.getByText('India needs 12 runs.')).toBeInTheDocument();
      });

      fireEvent.click(screen.getByRole('button', { name: 'Listen to answer' }));
      const utterance = speakSpy.mock.calls[0]![0] as MockUtterance;

      // Interrupted event is ignored without showing an error
      act(() => {
        utterance.onerror?.({ error: 'interrupted' });
      });
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();

      // Speak again and trigger an actual synthesis error
      fireEvent.click(screen.getByRole('button', { name: 'Listen to answer' }));
      const utterance2 = speakSpy.mock.calls[1]![0] as MockUtterance;
      act(() => {
        utterance2.onerror?.({ error: 'synthesis-failed' });
      });

      expect(screen.getByRole('alert')).toHaveTextContent(
        /Unable to read the answer aloud/i,
      );
      expect(screen.getByRole('button', { name: 'Listen to answer' })).toBeInTheDocument();
    });
  });
});
