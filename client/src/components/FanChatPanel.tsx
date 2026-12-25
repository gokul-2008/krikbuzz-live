import { ArrowDown, Loader2, MessageSquare, Send, ShieldAlert } from 'lucide-react';
import { useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { useAuth } from '../hooks/useAuth';
import { ApiClientError } from '../services/apiClient';
import { postChatMessage } from '../services/chatApi';
import type { PublicChatMessage } from '../types/api';
import { Button } from './ui/Button';
import { Card } from './ui/Card';
import { EmptyState } from './ui/EmptyState';
import { ErrorMessage } from './ui/ErrorMessage';
import { LoadingState } from './ui/LoadingState';

export interface FanChatPanelProps {
  matchId: string;
  messages: PublicChatMessage[];
  hasMore: boolean;
  isLoading: boolean;
  isLoadingOlder: boolean;
  loadError: string | null;
  onRetryLoad: () => void;
  onLoadOlder: () => Promise<void>;
  onMessageConfirmed: (message: PublicChatMessage) => void;
  onOpenAuth?: (mode: 'login' | 'signup') => void;
}

function formatMessageTime(isoDate: string): string {
  const date = new Date(isoDate);
  if (Number.isNaN(date.getTime())) {
    return '';
  }
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export function FanChatPanel({
  matchId,
  messages,
  hasMore,
  isLoading,
  isLoadingOlder,
  loadError,
  onRetryLoad,
  onLoadOlder,
  onMessageConfirmed,
  onOpenAuth,
}: FanChatPanelProps) {
  const { isAuthenticated, user, token, logout } = useAuth();
  const [text, setText] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [isModerationError, setIsModerationError] = useState(false);

  const listRef = useRef<HTMLDivElement | null>(null);
  const prevFirstIdRef = useRef<string | null>(null);
  const prevLastIdRef = useRef<string | null>(null);
  const prevScrollHeightRef = useRef<number>(0);
  const isNearBottomRef = useRef<boolean>(true);

  const handleListScroll = () => {
    const el = listRef.current;
    if (!el) {
      return;
    }
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    isNearBottomRef.current = distanceFromBottom <= 48;
  };

  const scrollToLatest = () => {
    const el = listRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
      isNearBottomRef.current = true;
    }
  };

  useLayoutEffect(() => {
    const el = listRef.current;
    if (!el) {
      return;
    }

    const firstId = messages[0]?.id ?? null;
    const lastId = messages[messages.length - 1]?.id ?? null;
    const prevFirstId = prevFirstIdRef.current;
    const prevLastId = prevLastIdRef.current;

    if (prevLastId === null && lastId !== null) {
      // Initial load: scroll to latest
      el.scrollTop = el.scrollHeight;
      isNearBottomRef.current = true;
    } else if (
      prevFirstId !== null &&
      firstId !== null &&
      firstId !== prevFirstId &&
      lastId === prevLastId
    ) {
      // Older messages prepended: preserve visual scroll position
      const heightDelta = el.scrollHeight - prevScrollHeightRef.current;
      if (heightDelta > 0) {
        el.scrollTop += heightDelta;
      }
    } else if (lastId !== null && lastId !== prevLastId && isNearBottomRef.current) {
      // New message arrived while user was near the bottom
      el.scrollTop = el.scrollHeight;
    }

    prevFirstIdRef.current = firstId;
    prevLastIdRef.current = lastId;
    prevScrollHeightRef.current = el.scrollHeight;
  }, [messages]);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!token) {
      return;
    }

    const trimmed = text.trim();
    if (trimmed.length === 0) {
      setSubmitError('Message cannot be empty.');
      setIsModerationError(false);
      return;
    }
    if (trimmed.length > 300) {
      setSubmitError('Message must be at most 300 characters.');
      setIsModerationError(false);
      return;
    }

    setSubmitting(true);
    setSubmitError(null);
    setIsModerationError(false);

    try {
      const confirmed = await postChatMessage(matchId, trimmed, token);
      onMessageConfirmed(confirmed);
      setText('');
    } catch (err) {
      if (err instanceof ApiClientError) {
        if (err.status === 422) {
          setIsModerationError(true);
          setSubmitError(
            err.message || 'Your message was rejected by AI moderation and was not sent.',
          );
        } else if (err.status === 429) {
          const waitSeconds = err.retryAfterSeconds ?? 10;
          setSubmitError(
            `Rate limit reached (max 5 messages per 10s). Please wait ${waitSeconds}s before sending again.`,
          );
        } else if (err.status === 401) {
          logout();
          setSubmitError('Your session expired. Please log in again to chat.');
        } else if (err.status === 404) {
          setSubmitError('Match not found.');
        } else {
          setSubmitError(err.message);
        }
      } else {
        setSubmitError('Failed to send message. Please try again.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Card className="flex flex-col">
      <div className="mb-3 flex items-center justify-between gap-2">
        <div>
          <h2 className="flex items-center gap-2 text-base font-bold text-white">
            <MessageSquare className="h-4 w-4 text-[#F5B942]" aria-hidden="true" />
            Live Fan Chat
          </h2>
          <p className="text-xs text-slate-400">AI-moderated • 5 msgs / 10s</p>
        </div>

        {messages.length > 0 && (
          <Button
            variant="ghost"
            size="sm"
            onClick={scrollToLatest}
            aria-label="Scroll to latest chat message"
          >
            <ArrowDown className="h-3.5 w-3.5" aria-hidden="true" />
            <span className="text-[11px]">Latest</span>
          </Button>
        )}
      </div>

      {isLoading ? (
        <LoadingState label="Loading fan chat..." />
      ) : loadError && messages.length === 0 ? (
        <div className="space-y-3">
          <ErrorMessage message={loadError} />
          <Button variant="secondary" size="sm" onClick={onRetryLoad}>
            Retry
          </Button>
        </div>
      ) : (
        <div
          ref={listRef}
          onScroll={handleListScroll}
          className="max-h-72 min-h-[12rem] space-y-2 overflow-y-auto rounded-xl border border-slate-800/85 bg-[#050A17]/85 p-3"
          aria-label="Fan chat messages"
        >
          {hasMore && (
            <div className="pb-1 text-center">
              <Button
                variant="ghost"
                size="sm"
                disabled={isLoadingOlder}
                onClick={() => void onLoadOlder()}
              >
                {isLoadingOlder ? 'Loading older...' : 'Load older messages'}
              </Button>
            </div>
          )}

          {loadError && <ErrorMessage message={loadError} />}

          {messages.length === 0 ? (
            <EmptyState
              title="No fan messages yet"
              description="Be the first fan to cheer on the match!"
            />
          ) : (
            <ul className="space-y-2">
              {messages.map((msg, idx) => {
                const isOwn = Boolean(user && msg.userId === user.id);
                const prev = idx > 0 ? messages[idx - 1] : undefined;
                const prevMs = prev ? new Date(prev.createdAt).getTime() : NaN;
                const curMs = new Date(msg.createdAt).getTime();
                const isGrouped =
                  Boolean(prev) &&
                  prev!.userId === msg.userId &&
                  !Number.isNaN(prevMs) &&
                  !Number.isNaN(curMs) &&
                  Math.abs(curMs - prevMs) <= 120_000;
                const initial = (msg.userName.trim()[0] ?? 'F').toUpperCase();

                return (
                  <li
                    key={msg.id}
                    className={`flex gap-2 ${isOwn ? 'justify-end' : 'justify-start'} ${
                      isGrouped ? 'mt-0.5' : 'mt-2'
                    }`}
                  >
                    {!isOwn && (
                      <div className="w-7 shrink-0">
                        {!isGrouped && (
                          <span
                            aria-hidden="true"
                            className="flex h-7 w-7 items-center justify-center rounded-full bg-[#16233F] text-xs font-bold text-[#28B4FF]"
                          >
                            {initial}
                          </span>
                        )}
                      </div>
                    )}

                    <div
                      className={`max-w-[82%] rounded-2xl border px-3 py-2 ${
                        isOwn
                          ? 'border-[#28B4FF]/40 bg-[#16233F] text-slate-100'
                          : 'border-slate-800/80 bg-[#0B1428]/90 text-slate-200'
                      }`}
                    >
                      {!isGrouped && (
                        <div className="mb-0.5 flex items-baseline justify-between gap-3">
                          <span
                            className={`text-xs font-semibold ${
                              isOwn ? 'text-[#28B4FF]' : 'text-[#F5B942]'
                            }`}
                          >
                            {msg.userName}
                          </span>
                          <time
                            dateTime={msg.createdAt}
                            className="font-score text-[11px] text-slate-400"
                          >
                            {formatMessageTime(msg.createdAt)}
                          </time>
                        </div>
                      )}
                      <p className="break-words text-sm leading-snug text-slate-100">
                        {msg.text}
                      </p>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}

      <div className="mt-3 space-y-2.5">
        {submitError &&
          (isModerationError ? (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-200"
            >
              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" aria-hidden="true" />
              <span>{submitError}</span>
            </div>
          ) : (
            <ErrorMessage message={submitError} />
          ))}

        {!isAuthenticated ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800/90 bg-[#050A17]/80 p-3">
            <span className="text-xs text-slate-300">Log in to join the fan chat.</span>
            {onOpenAuth && (
              <Button size="sm" onClick={() => onOpenAuth('login')}>
                Log in to Chat
              </Button>
            )}
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-1.5" noValidate>
            <div className="flex gap-2">
              <label htmlFor="fan-chat-input" className="sr-only">
                Chat message
              </label>
              <input
                id="fan-chat-input"
                type="text"
                value={text}
                maxLength={300}
                disabled={submitting}
                onChange={(e) => setText(e.target.value)}
                placeholder="Cheer on the match..."
                className="min-h-[44px] min-w-0 flex-1 rounded-xl border border-slate-700/90 bg-[#050B18] px-3 py-2 text-sm text-white placeholder-slate-500 focus:border-[#28B4FF] focus:outline-none focus:ring-1 focus:ring-[#28B4FF]"
              />
              <Button
                type="submit"
                size="sm"
                disabled={submitting}
                aria-label="Send chat message"
                className="min-h-[44px]"
              >
                {submitting ? (
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                ) : (
                  <Send className="h-4 w-4" aria-hidden="true" />
                )}
                <span className="hidden sm:inline">Send</span>
              </Button>
            </div>
            {text.length >= 240 && (
              <p className="font-score text-right text-[11px] text-slate-400">
                {text.length}/300
              </p>
            )}
          </form>
        )}
      </div>
    </Card>
  );
}
