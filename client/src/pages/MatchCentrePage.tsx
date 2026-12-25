import { AlertTriangle, Radio, RefreshCw, WifiOff } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { AdminControls } from '../components/AdminControls';
import { AskMatchPanel } from '../components/AskMatchPanel';
import { CommentaryFeed } from '../components/CommentaryFeed';
import { FanChatPanel } from '../components/FanChatPanel';
import { InningsAnalysis } from '../components/InningsAnalysis';
import { LeaderboardCard } from '../components/LeaderboardCard';
import { PredictionPanel } from '../components/PredictionPanel';
import { ScoreboardCard } from '../components/ScoreboardCard';
import { Button } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { EmptyState } from '../components/ui/EmptyState';
import { ErrorMessage } from '../components/ui/ErrorMessage';
import { LoadingState } from '../components/ui/LoadingState';
import { useInningsBalls } from '../hooks/useInningsBalls';
import { useMatchStream } from '../hooks/useMatchStream';
import {
  getLatestCompletedOverKey,
  getNextPredictableOver,
} from '../utils/predictionUtils';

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
  const [selectedOverFocus, setSelectedOverFocus] = useState<{
    innings: 1 | 2;
    over: number;
  } | null>(null);
  const [isCompactViewport, setIsCompactViewport] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth < 1024 : false,
  );
  const tabRefs = useRef<Partial<Record<MobileTab, HTMLButtonElement | null>>>({});
  const predictionSectionRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onResize = () => setIsCompactViewport(window.innerWidth < 1024);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const { analytics } = useInningsBalls({
    matchId: match?.matchId ?? 'demo',
    scoreboard,
    liveBalls: balls,
    connectionStatus,
    isOfflineCache,
  });

  const nextPredictableOver = useMemo(
    () => (match && scoreboard ? getNextPredictableOver(match, scoreboard, balls) : null),
    [match, scoreboard, balls],
  );

  const displayBalls = analytics.cycleBalls.length > 0 ? analytics.cycleBalls : balls;

  const completedOversCount = useMemo(() => {
    const key = getLatestCompletedOverKey(scoreboard, balls);
    if (!key) return 0;
    const [inn, ov] = key.split(':').map(Number);
    return (inn ?? 1) * 100 + (ov ?? 0);
  }, [scoreboard, balls]);

  const handleSelectPlayedOver = (innings: 1 | 2, over: number) => {
    if (isCompactViewport) {
      setActiveTab('feed');
    }
    setSelectedOverFocus({ innings, over });
  };

  const handleSelectPredictOver = () => {
    if (isCompactViewport) {
      setActiveTab('predict');
    }
    requestAnimationFrame(() => {
      const target = predictionSectionRef.current;
      if (target) {
        target.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        const focusable = target.querySelector<HTMLElement>('button[role="radio"], button');
        focusable?.focus();
      }
    });
  };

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
        analytics={analytics}
        nextPredictableOver={nextPredictableOver}
        onSelectPlayedOver={handleSelectPlayedOver}
        onSelectPredictOver={handleSelectPredictOver}
        showWicketAlerts={!isOfflineCache}
        isOfflineCache={isOfflineCache}
      />

      {isOfflineCache ? (
        <div
          role="status"
          aria-live="polite"
          className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-[#F5B942]/45 bg-[#F5B942]/10 px-3.5 py-2.5 text-xs text-amber-100"
        >
          <div className="flex items-start gap-2.5">
            <WifiOff className="mt-0.5 h-4 w-4 shrink-0 text-[#F5B942]" aria-hidden="true" />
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
              className="flex items-center gap-2.5 rounded-xl border border-[#F5B942]/40 bg-[#F5B942]/10 px-3.5 py-2.5 text-xs text-amber-100"
            >
              <AlertTriangle className="h-4 w-4 shrink-0 text-[#F5B942]" aria-hidden="true" />
              <span>
                Live updates are reconnecting. Previously loaded match data remains visible.
              </span>
            </div>
          )}

          {connectionStatus === 'offline' && (
            <div
              role="status"
              aria-live="polite"
              className="flex items-center gap-2.5 rounded-xl border border-[#FF5A6E]/40 bg-[#FF5A6E]/10 px-3.5 py-2.5 text-xs text-rose-100"
            >
              <WifiOff className="h-4 w-4 shrink-0 text-[#FF5A6E]" aria-hidden="true" />
              <span>
                Live updates are temporarily unavailable. Previously loaded match data remains visible.
              </span>
            </div>
          )}
        </>
      )}

      {!isOfflineCache && <AdminControls match={match} />}

      <div
        role="tablist"
        aria-label="Match centre sections"
        className="sticky top-[61px] z-10 grid grid-cols-5 gap-1 rounded-xl border border-slate-800/90 bg-[#050B18]/95 p-1 backdrop-blur-md lg:hidden"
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
              className={`min-h-[44px] rounded-lg px-2 py-2 text-center text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#28B4FF] ${
                selected
                  ? 'bg-[#28B4FF] text-slate-950'
                  : 'text-slate-300 hover:bg-[#16233F] hover:text-white'
              }`}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      <div className="grid gap-6 lg:grid-cols-12 lg:items-start">
        <div className="min-w-0 space-y-6 lg:col-span-7">
          <div className={showFeed ? 'space-y-6' : 'hidden space-y-6 lg:block'}>
            <InningsAnalysis
              analytics={analytics}
              currentInnings={scoreboard.currentInnings}
              maxOvers={match.maxOvers}
            />
            <CommentaryFeed
              balls={displayBalls}
              commentaryBySeq={commentaryBySeq}
              analytics={analytics}
              initialOverLimit={isCompactViewport && activeTab === 'all' ? 2 : 4}
              selectedOverFocus={selectedOverFocus}
            />
          </div>
        </div>

        <div className="min-w-0 space-y-5 lg:col-span-5">
          <div
            ref={predictionSectionRef}
            className={showPredict ? 'block' : 'hidden lg:block'}
          >
            <PredictionPanel
              match={match}
              scoreboard={scoreboard}
              balls={balls}
              onOpenAuth={onOpenAuth}
            />
          </div>
          <div className={showAsk ? 'block' : 'hidden lg:block'}>
            <AskMatchPanel matchId={match.matchId} onOpenAuth={onOpenAuth} />
          </div>
          <div className={showPredict ? 'block' : 'hidden lg:block'}>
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
