import { Loader2, Mic, MicOff, Send, Sparkles, Square, Volume2, VolumeX } from 'lucide-react';
import { useCallback, useState, type FormEvent } from 'react';
import { useAuth } from '../hooks/useAuth';
import { useSpeechControls } from '../hooks/useSpeechControls';
import { ApiClientError } from '../services/apiClient';
import { askMatchQuestion } from '../services/askApi';
import type { ScoreboardSummary } from '../types/api';
import { Button } from './ui/Button';
import { Card } from './ui/Card';
import { ErrorMessage } from './ui/ErrorMessage';

export interface AskMatchPanelProps {
  matchId: string;
  onOpenAuth?: (mode: 'login' | 'signup') => void;
}

interface QaItem {
  id: number;
  question: string;
  answer: string;
  isRefusal: boolean;
  snapshotInnings?: 1 | 2;
  snapshotLastSeq?: number;
  snapshotScoreboard?: ScoreboardSummary;
}

const QUICK_QUESTIONS = [
  'What is the current score?',
  'Who scored the most runs?',
  'What happened in the previous over?',
];

export function AskMatchPanel({ matchId, onOpenAuth }: AskMatchPanelProps) {
  const { isAuthenticated, token, logout } = useAuth();
  const [question, setQuestion] = useState('');
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastFailedQuestion, setLastFailedQuestion] = useState<string | null>(null);
  const [history, setHistory] = useState<QaItem[]>([]);
  const [autoSpeak, setAutoSpeak] = useState(false);

  const handleTranscript = useCallback((transcript: string) => {
    setQuestion(transcript.slice(0, 300));
    setError(null);
  }, []);

  const {
    recognitionSupported,
    synthesisSupported,
    isListening,
    voiceError,
    speakingItemId,
    startListening,
    stopListening,
    abortListening,
    clearVoiceError,
    speakText,
    stopSpeaking,
  } = useSpeechControls({ onTranscript: handleTranscript });

  const submitQuestion = async (rawQuestion: string) => {
    if (!token) {
      return;
    }

    abortListening();
    clearVoiceError();

    const trimmed = rawQuestion.trim();
    if (trimmed.length < 3 || trimmed.length > 300) {
      setError('Question must be between 3 and 300 characters.');
      setLastFailedQuestion(null);
      return;
    }

    setAsking(true);
    setError(null);
    setLastFailedQuestion(null);

    try {
      const res = await askMatchQuestion(matchId, trimmed, token);
      const isRefusal = res.answer.startsWith('I cannot answer that from the available match data');
      const itemId = Date.now() + history.length;
      setHistory((prev) => [
        {
          id: itemId,
          question: trimmed,
          answer: res.answer,
          isRefusal,
          snapshotInnings: res.currentInnings ?? res.scoreboard?.currentInnings,
          snapshotLastSeq: res.lastSeq ?? res.scoreboard?.lastSeq,
          snapshotScoreboard: res.scoreboard,
        },
        ...prev,
      ]);
      setQuestion('');
      if (autoSpeak && synthesisSupported) {
        speakText(res.answer, itemId);
      }
    } catch (err) {
      if (err instanceof ApiClientError) {
        if (err.status === 401) {
          logout();
          setError('Your session expired. Please log in again to ask the match AI.');
        } else if (err.status === 429) {
          const wait = err.retryAfterSeconds ?? 60;
          setError(`Ask-the-Match rate limit reached. Please wait ${wait}s before asking again.`);
        } else {
          setError(err.message);
          setLastFailedQuestion(trimmed);
        }
      } else {
        setError('Unable to reach Ask-the-Match right now. Please retry.');
        setLastFailedQuestion(trimmed);
      }
    } finally {
      setAsking(false);
    }
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void submitQuestion(question);
  };

  return (
    <Card>
      <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="flex items-center gap-2 text-base font-semibold text-white">
            <Sparkles className="h-4 w-4 text-rose-400" aria-hidden="true" />
            Ask the Match (Grounded AI)
          </h2>
          <p className="text-xs text-slate-400">
            Answers are grounded strictly in stored Match and Ball records.
          </p>
        </div>

        {isAuthenticated && synthesisSupported && (
          <button
            type="button"
            aria-label="Read answers aloud"
            aria-pressed={autoSpeak}
            onClick={() => {
              const next = !autoSpeak;
              setAutoSpeak(next);
              if (!next) {
                stopSpeaking();
              }
            }}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 ${
              autoSpeak
                ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                : 'border-slate-700 bg-slate-950 text-slate-300 hover:border-slate-500'
            }`}
          >
            {autoSpeak ? (
              <Volume2 className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <VolumeX className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            <span>Read aloud</span>
          </button>
        )}
      </div>

      {!isAuthenticated ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800 bg-slate-950/60 p-3">
          <span className="text-xs text-slate-300">Log in to ask the Match AI assistant.</span>
          {onOpenAuth && (
            <Button size="sm" onClick={() => onOpenAuth('login')}>
              Log in to Ask AI
            </Button>
          )}
        </div>
      ) : (
        <div className="space-y-3">
          <div className="flex flex-wrap gap-1.5">
            {QUICK_QUESTIONS.map((chip) => (
              <button
                key={chip}
                type="button"
                disabled={asking}
                onClick={() => {
                  setQuestion(chip);
                  void submitQuestion(chip);
                }}
                className="rounded-full border border-slate-700 bg-slate-950 px-2.5 py-1 text-[11px] text-slate-300 transition-colors hover:border-emerald-400 hover:text-emerald-200 disabled:opacity-50"
              >
                {chip}
              </button>
            ))}
          </div>

          {voiceError && <ErrorMessage message={voiceError} />}

          {isListening && (
            <p
              role="status"
              aria-live="polite"
              className="flex items-center gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs font-medium text-emerald-300"
            >
              <span className="h-2 w-2 animate-pulse rounded-full bg-emerald-400" aria-hidden="true" />
              Listening... speak your match question, then review or press Ask.
            </p>
          )}

          {error && (
            <div className="space-y-2">
              <ErrorMessage message={error} />
              {lastFailedQuestion && (
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={asking}
                  onClick={() => void submitQuestion(lastFailedQuestion)}
                >
                  Retry Question
                </Button>
              )}
            </div>
          )}

          <form onSubmit={handleSubmit} className="flex gap-2" noValidate>
            <label htmlFor="ask-match-input" className="sr-only">
              Ask a question about this match
            </label>
            <input
              id="ask-match-input"
              type="text"
              value={question}
              maxLength={300}
              disabled={asking}
              onChange={(e) => setQuestion(e.target.value)}
              placeholder="Ask about score, batters, overs..."
              className="min-w-0 flex-1 rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white placeholder-slate-500 focus:border-emerald-400 focus:outline-none focus:ring-1 focus:ring-emerald-400"
            />
            {recognitionSupported && (
              <Button
                type="button"
                size="sm"
                variant={isListening ? 'danger' : 'secondary'}
                disabled={asking}
                aria-label={isListening ? 'Stop voice input' : 'Start voice question'}
                aria-pressed={isListening}
                onClick={isListening ? stopListening : startListening}
              >
                {isListening ? (
                  <MicOff className="h-4 w-4" aria-hidden="true" />
                ) : (
                  <Mic className="h-4 w-4" aria-hidden="true" />
                )}
              </Button>
            )}
            <Button
              type="submit"
              size="sm"
              disabled={asking}
              aria-label="Submit match question"
            >
              {asking ? (
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              ) : (
                <Send className="h-4 w-4" aria-hidden="true" />
              )}
              <span className="hidden sm:inline">Ask</span>
            </Button>
          </form>

          {history.length > 0 && (
            <ul className="space-y-2 pt-1" aria-label="Ask-the-Match answers">
              {history.map((item) => (
                <li
                  key={item.id}
                  className={`rounded-xl border p-3 text-xs ${
                    item.isRefusal
                      ? 'border-amber-500/30 bg-amber-950/15'
                      : 'border-slate-800 bg-slate-950/70'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <p className="font-semibold text-slate-300">Q: {item.question}</p>
                    {synthesisSupported && (
                      <button
                        type="button"
                        aria-label={
                          speakingItemId === item.id
                            ? 'Stop reading answer'
                            : 'Listen to answer'
                        }
                        onClick={() =>
                          speakingItemId === item.id
                            ? stopSpeaking()
                            : speakText(item.answer, item.id)
                        }
                        className="inline-flex shrink-0 items-center gap-1 rounded-md border border-slate-700 bg-slate-900 px-2 py-0.5 text-[11px] font-medium text-slate-200 hover:border-emerald-400 hover:text-emerald-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
                      >
                        {speakingItemId === item.id ? (
                          <>
                            <Square className="h-3 w-3" aria-hidden="true" />
                            <span>Stop</span>
                          </>
                        ) : (
                          <>
                            <Volume2 className="h-3 w-3" aria-hidden="true" />
                            <span>Listen</span>
                          </>
                        )}
                      </button>
                    )}
                  </div>
                  <p className="mt-1.5 text-sm text-slate-100">{item.answer}</p>
                  {item.snapshotScoreboard && (() => {
                    const innNo = item.snapshotInnings ?? item.snapshotScoreboard.currentInnings;
                    const activeInn =
                      item.snapshotScoreboard.innings.find((inn) => inn.inningsNumber === innNo) ??
                      item.snapshotScoreboard.innings[0];
                    if (!activeInn) {
                      return null;
                    }
                    return (
                      <p className="mt-1.5 text-[11px] text-slate-400">
                        Score at time of question: Innings {activeInn.inningsNumber} —{' '}
                        {activeInn.battingTeam} {activeInn.runs}/{activeInn.wickets} ({activeInn.overs} ov)
                        {item.snapshotLastSeq !== undefined ? ` • Seq #${item.snapshotLastSeq}` : ''}
                      </p>
                    );
                  })()}
                  {item.isRefusal && (
                    <span className="mt-1.5 inline-block rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-amber-300">
                      Insufficient stored match data
                    </span>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </Card>
  );
}
