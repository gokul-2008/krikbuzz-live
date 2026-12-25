import { AlertTriangle, Radio, RefreshCw, WifiOff } from 'lucide-react';
import { useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { AdminControls } from '../components/AdminControls';
import { AskMatchPanel } from '../components/AskMatchPanel';
import { CommentaryFeed } from '../components/CommentaryFeed';
import { FanChatPanel } from '../components/FanChatPanel';
import { LeaderboardCard } from '../components/LeaderboardCard';
import { PredictionPanel } from '../components/PredictionPanel';
import { ScoreboardCard } from '../components/ScoreboardCard';
import { WicketAlertsButton } from '../components/WicketAlertsButton';
import { Button } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { EmptyState } from '../components/ui/EmptyState';
import { ErrorMessage } from '../components/ui/ErrorMessage';
import { LoadingState } from '../components/ui/LoadingState';
import { useMatchStream } from '../hooks/useMatchStream';
import { getLatestCompletedOverKey } from '../utils/predictionUtils';

export interface MatchCentrePageProps {
  onOpenAuth?: (mode: 'login' | 'signup') => void;
}

type MobileTab = 'all' | 'feed' | 'predict' | 'chat' | 'ask';

const MOBILE_TABS: ReadonlyArray<{ id: MobileTab; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'feed', label: 'Feed' },
  { id: 'predict', label: 'Predict' },
  { id: 'chat', label: 'Chat' },
  { id: 'ask', label: 'Ask AI' },
];

export function MatchCentrePage({ onOpenAuth }: MatchCentrePageProps) {
  const {
    match,
    scoreboard,
    balls,
    commentaryBySeq,
    chatMessages,
    chatHasMore,
    chatLoading,
    chatLoadingOlder,
    chatError,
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
  } = useMatchStream('demo');

  const [activeTab, setActiveTab] = useState<MobileTab>('all');
  const tabRefs = useRef<Partial<Record<MobileTab, HTMLButtonElement | null>>>({});

  const completedOversCount = useMemo(() => {
    const key = getLatestCompletedOverKey(scoreboard, balls);
    if (!key) return 0;
    const [inn, ov] = key.split(':').map(Number);
    return (inn ?? 1) * 100 + (ov ?? 0);
  }, [scoreboard, balls]);

  const handleTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, currentIndex: number) => {
    let nextIndex: number | null = null;
    if (event.key === 'ArrowRight') {
      nextIndex = (currentIndex + 1) % MOBILE_TABS.length;
    } else if (event.key === 'ArrowLeft') {
      nextIndex = (currentIndex - 1 + MOBILE_TABS.length) % MOBILE_TABS.length;
    } else if (event.key === 'Home') {
      nextIndex = 0;
    } else if (event.key === 'End') {
      nextIndex = MOBILE_TABS.length - 1;
    }

    if (nextIndex !== null) {
      event.preventDefault();
      const targetTab = MOBILE_TABS[nextIndex]!;
      setActiveTab(targetTab.id);
      tabRefs.current[targetTab.id]?.focus();
    }
  };

  if (isLoading) {
    return (
      <Card>
        <LoadingState label="Loading live match centre..." />
      </Card>
    );
  }

  if (error) {
    return (
      <Card className="space-y-4">
        <ErrorMessage message={error} />
        <div>
          <Button variant="secondary" size="sm" onClick={retry}>
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            Retry
          </Button>
        </div>
      </Card>
    );
  }

  if (isEmpty || !match || !scoreboard) {
    return (
      <Card className="space-y-4">
        <EmptyState
          icon={<Radio className="h-8 w-8 text-slate-500" aria-hidden="true" />}
          title="Demo match is not available yet"
          description="Start the backend server to initialize the live demo match, then retry."
        />
        <div className="flex justify-center">
          <Button variant="secondary" size="sm" onClick={retry}>
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            Refresh
          </Button>
        </div>
      </Card>
    );
  }

  const showFeed = activeTab === 'all' || activeTab === 'feed';
  const showPredict = activeTab === 'all' || activeTab === 'predict';
  const showChat = activeTab === 'all' || activeTab === 'chat';
  const showAsk = activeTab === 'all' || activeTab === 'ask';

  return (
    <div className="space-y-5">
      <ScoreboardCard
        match={match}
        scoreboard={scoreboard}
        recentBalls={balls}
        connectionStatus={connectionStatus}
      />

      {isOfflineCache ? (
        <div
          role="status"
          aria-live="polite"
          className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-200"
        >
          <div className="flex items-start gap-2.5">
            <WifiOff className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" aria-hidden="true" />
            <span>
              Offline cached scoreboard (stale — last updated{' '}
              {cachedAt ? new Date(cachedAt).toLocaleString() : 'recently'}). Live updates are
              paused.
            </span>
          </div>
          <Button variant="secondary" size="sm" onClick={retry}>
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            Retry
          </Button>
        </div>
      ) : (
        <>
          {connectionStatus === 'reconnecting' && (
            <div
              role="status"
              aria-live="polite"
              className="flex items-center gap-2.5 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-200"
            >
              <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" aria-hidden="true" />
              <span>
                Live updates are reconnecting. Previously loaded match data remains visible.
              </span>
            </div>
          )}

          {connectionStatus === 'offline' && (
            <div
              role="status"
              aria-live="polite"
              className="flex items-center gap-2.5 rounded-xl border border-rose-500/40 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200"
            >
              <WifiOff className="h-4 w-4 shrink-0 text-rose-400" aria-hidden="true" />
              <span>
                Live updates are temporarily unavailable. Previously loaded match data remains visible.
              </span>
            </div>
          )}
        </>
      )}

      <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:gap-4">
        {!isOfflineCache && (
          <div className="flex-1 empty:hidden">
            <AdminControls match={match} />
          </div>
        )}
        <div className="flex-1 empty:hidden">
          <WicketAlertsButton matchId={match.matchId} isOfflineCache={isOfflineCache} />
        </div>
      </div>

      <div
        role="tablist"
        aria-label="Match centre sections"
        className="grid grid-cols-5 gap-1 rounded-xl border border-slate-800 bg-slate-900/90 p-1 lg:hidden"
      >
        {MOBILE_TABS.map((tab, index) => {
          const selected = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              ref={(el) => {
                tabRefs.current[tab.id] = el;
              }}
              type="button"
              role="tab"
              aria-selected={selected}
              tabIndex={selected ? 0 : -1}
              onClick={() => setActiveTab(tab.id)}
              onKeyDown={(e) => handleTabKeyDown(e, index)}
              className={`rounded-lg px-2 py-2 text-center text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 ${
                selected
                  ? 'bg-emerald-500 text-slate-950'
                  : 'text-slate-300 hover:bg-slate-800 hover:text-white'
              }`}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      <div className="grid gap-5 lg:grid-cols-12">
        <div className="flex flex-col gap-5 lg:col-span-7 xl:col-span-4">
          <div className={`order-1 xl:order-2 ${showAsk ? 'block' : 'hidden lg:block'}`}>
            <AskMatchPanel matchId={match.matchId} onOpenAuth={onOpenAuth} />
          </div>
          <div className={`order-2 xl:order-1 ${showFeed ? 'block' : 'hidden lg:block'}`}>
            <CommentaryFeed balls={balls} commentaryBySeq={commentaryBySeq} />
          </div>
        </div>

        <div className="space-y-5 lg:col-span-5 xl:col-span-8 xl:grid xl:grid-cols-2 xl:items-start xl:gap-5 xl:space-y-0">
          <div className={showPredict ? 'space-y-5' : 'hidden space-y-5 lg:block'}>
            <PredictionPanel
              match={match}
              scoreboard={scoreboard}
              balls={balls}
              onOpenAuth={onOpenAuth}
            />
            <LeaderboardCard
              matchId={match.matchId}
              refreshTrigger={completedOversCount}
            />
          </div>
          <div className={showChat ? 'block' : 'hidden lg:block'}>
            <FanChatPanel
              matchId={match.matchId}
              messages={chatMessages}
              hasMore={chatHasMore}
              isLoading={chatLoading}
              isLoadingOlder={chatLoadingOlder}
              loadError={chatError}
              onRetryLoad={retryChat}
              onLoadOlder={loadOlderChat}
              onMessageConfirmed={appendConfirmedChatMessage}
              onOpenAuth={onOpenAuth}
            />
          </div>
        </div>
      </div>
    </div>
  );
}
