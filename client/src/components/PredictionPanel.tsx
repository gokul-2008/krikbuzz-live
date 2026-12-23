import { CheckCircle2, Lock, Target } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useAuth } from '../hooks/useAuth';
import { ApiClientError } from '../services/apiClient';
import { submitPrediction } from '../services/predictionApi';
import type {
  BallEventData,
  MatchSummary,
  PredictionBucket,
  ScoreboardSummary,
} from '../types/api';
import {
  evaluatePredictionOutcome,
  getNextPredictableOver,
  getPredictionKey,
  PREDICTION_BUCKETS,
  type SessionPrediction,
} from '../utils/predictionUtils';
import { Button } from './ui/Button';
import { Card } from './ui/Card';
import { ErrorMessage } from './ui/ErrorMessage';

export interface PredictionPanelProps {
  match: MatchSummary;
  scoreboard: ScoreboardSummary;
  balls: BallEventData[];
  onOpenAuth?: (mode: 'login' | 'signup') => void;
  onPredictionSubmitted?: () => void;
}

function getBucketLabel(bucket: PredictionBucket): string {
  if (bucket === '0-5') return '0–5 runs';
  if (bucket === '6-10') return '6–10 runs';
  return '11+ runs';
}

export function PredictionPanel({
  match,
  scoreboard,
  balls,
  onOpenAuth,
  onPredictionSubmitted,
}: PredictionPanelProps) {
  const { isAuthenticated, token, logout } = useAuth();
  const [selectedBucket, setSelectedBucket] = useState<PredictionBucket>('6-10');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submittedMap, setSubmittedMap] = useState<Record<string, SessionPrediction>>({});

  const nextOver = useMemo(
    () => getNextPredictableOver(match, scoreboard, balls),
    [match, scoreboard, balls],
  );

  const nextOverKey = nextOver ? getPredictionKey(nextOver.innings, nextOver.over) : null;
  const currentSubmission = nextOverKey ? submittedMap[nextOverKey] : undefined;

  const sessionHistory = useMemo(() => {
    const items = Object.values(submittedMap).map(
      (item) => evaluatePredictionOutcome(item, scoreboard, balls) ?? item,
    );
    return items.sort((a, b) => b.innings - a.innings || b.over - a.over);
  }, [submittedMap, scoreboard, balls]);

  const handleSubmit = async () => {
    if (!nextOver || !token || !nextOverKey) {
      return;
    }

    if (submittedMap[nextOverKey]) {
      setError('You already submitted a prediction for this over.');
      return;
    }

    setError(null);
    setSubmitting(true);
    try {
      const created = await submitPrediction(
        match.matchId,
        {
          innings: nextOver.innings,
          over: nextOver.over,
          bucket: selectedBucket,
        },
        token,
      );

      setSubmittedMap((prev) => ({
        ...prev,
        [getPredictionKey(created.innings, created.over)]: {
          matchId: created.matchId,
          innings: created.innings,
          over: created.over,
          bucket: created.bucket,
          status: created.status,
          pointsAwarded: created.pointsAwarded,
        },
      }));
      onPredictionSubmitted?.();
    } catch (err) {
      if (err instanceof ApiClientError) {
        if (err.status === 401) {
          logout();
          setError('Your session expired. Please log in again to predict.');
        } else if (err.status === 409) {
          setError('Prediction already recorded or over state changed. Please check the next over.');
        } else {
          setError(err.message);
        }
      } else {
        setError('Unable to submit prediction. Please try again.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Card>
      <div className="flex items-start justify-between gap-2">
        <div>
          <h2 className="flex items-center gap-2 text-base font-semibold text-white">
            <Target className="h-4 w-4 text-emerald-400" aria-hidden="true" />
            Next-Over Prediction
          </h2>
          <p className="mt-0.5 text-xs text-slate-400">
            Exact: 10 pts • Adjacent: 3 pts • Miss: 0 pts
          </p>
        </div>

        {nextOver ? (
          <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 text-[11px] font-semibold text-emerald-300">
            Inn {nextOver.innings} • Over {nextOver.over + 1}
          </span>
        ) : (
          <span className="inline-flex items-center gap-1 rounded-full bg-slate-800 px-2.5 py-1 text-[11px] font-semibold text-slate-300">
            <Lock className="h-3 w-3" aria-hidden="true" />
            Locked
          </span>
        )}
      </div>

      <div className="mt-4 space-y-3">
        {error && <ErrorMessage message={error} />}

        {!nextOver ? (
          <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3.5 text-xs text-slate-400">
            Predictions are currently closed because no upcoming over is available.
          </div>
        ) : !isAuthenticated ? (
          <div className="space-y-3 rounded-xl border border-slate-800 bg-slate-950/60 p-3.5">
            <p className="text-xs text-slate-300">
              Log in to predict total runs in Innings {nextOver.innings}, Over {nextOver.over + 1}.
            </p>
            {onOpenAuth && (
              <div className="flex gap-2">
                <Button size="sm" onClick={() => onOpenAuth('login')}>
                  Log in to Predict
                </Button>
                <Button size="sm" variant="secondary" onClick={() => onOpenAuth('signup')}>
                  Sign up
                </Button>
              </div>
            )}
          </div>
        ) : currentSubmission ? (
          <div className="rounded-xl border border-emerald-500/30 bg-emerald-950/20 p-3.5">
            <div className="flex items-center gap-2 text-xs font-semibold text-emerald-300">
              <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
              Prediction locked for Inn {currentSubmission.innings}, Over {currentSubmission.over + 1}
            </div>
            <p className="mt-1 text-xs text-slate-300">
              Your pick:{' '}
              <span className="font-bold text-white">
                {getBucketLabel(currentSubmission.bucket)}
              </span>{' '}
              ({currentSubmission.status})
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            <div
              className="grid grid-cols-3 gap-2"
              role="radiogroup"
              aria-label={`Run prediction buckets for Innings ${nextOver.innings} Over ${nextOver.over + 1}`}
            >
              {PREDICTION_BUCKETS.map((bucket) => {
                const active = selectedBucket === bucket;
                return (
                  <button
                    key={bucket}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    onClick={() => setSelectedBucket(bucket)}
                    className={`rounded-xl border px-2 py-2.5 text-center text-xs font-bold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 ${
                      active
                        ? 'border-emerald-400 bg-emerald-500/20 text-emerald-200'
                        : 'border-slate-700 bg-slate-950 text-slate-300 hover:border-slate-500'
                    }`}
                  >
                    {bucket}
                    <span className="mt-0.5 block text-[10px] font-normal text-slate-400">
                      runs
                    </span>
                  </button>
                );
              })}
            </div>

            <Button
              className="w-full"
              size="sm"
              disabled={submitting}
              onClick={() => void handleSubmit()}
            >
              {submitting
                ? 'Submitting...'
                : `Submit ${selectedBucket} for Over ${nextOver.over + 1}`}
            </Button>
          </div>
        )}

        {sessionHistory.length > 0 && (
          <div className="border-t border-slate-800/80 pt-3">
            <p className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              Your Session Predictions
            </p>
            <ul className="space-y-1.5">
              {sessionHistory.map((item) => (
                <li
                  key={getPredictionKey(item.innings, item.over)}
                  className="flex items-center justify-between rounded-lg border border-slate-800 bg-slate-950/60 px-3 py-2 text-xs"
                >
                  <div>
                    <span className="font-semibold text-slate-200">
                      Inn {item.innings} • Ov {item.over + 1}
                    </span>
                    <span className="ml-2 text-slate-400">Pick: {item.bucket}</span>
                    {item.status === 'SCORED' && item.actualRuns !== undefined && (
                      <span className="ml-2 text-slate-400">
                        (Actual: {item.actualRuns}r / {item.actualBucket})
                      </span>
                    )}
                  </div>
                  {item.status === 'SCORED' ? (
                    <span
                      className={`rounded px-2 py-0.5 font-bold ${
                        item.pointsAwarded === 10
                          ? 'bg-emerald-500/20 text-emerald-300'
                          : item.pointsAwarded === 3
                            ? 'bg-amber-500/20 text-amber-300'
                            : 'bg-slate-800 text-slate-400'
                      }`}
                    >
                      +{item.pointsAwarded} pts
                    </span>
                  ) : (
                    <span className="rounded bg-slate-800 px-2 py-0.5 text-[11px] text-slate-300">
                      Pending
                    </span>
                  )}
                </li>
              ))}
            </ul>
            <p className="mt-2 text-[11px] text-slate-500">
              Session predictions are stored in memory for this visit and are not restored after a
              page refresh.
            </p>
          </div>
        )}
      </div>
    </Card>
  );
}
