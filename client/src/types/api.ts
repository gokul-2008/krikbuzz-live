export type UserRole = 'FAN' | 'ADMIN';

export interface SafeUser {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  createdAt?: string;
}

export interface AuthResponse {
  token: string;
  user: SafeUser;
}

export interface SignupRequest {
  name: string;
  email: string;
  password: string;
}

export interface LoginRequest {
  email: string;
  password: string;
}

export type MatchFormat = 'T20' | 'ODI';
export type MatchStatus = 'UPCOMING' | 'LIVE' | 'INNINGS_BREAK' | 'COMPLETED';

export interface TeamInfo {
  name: string;
  shortName: string;
}

export interface InningsScore {
  inningsNumber: 1 | 2;
  battingTeam: string;
  bowlingTeam: string;
  runs: number;
  wickets: number;
  legalBalls: number;
  startedOver?: number;
  target?: number;
  overs: string;
  runRate: number;
}

export interface ScoreboardSummary {
  matchId: string;
  status: MatchStatus;
  currentInnings: 1 | 2;
  lastSeq: number;
  innings: InningsScore[];
}

export interface MatchSummary {
  matchId: string;
  title: string;
  format: MatchFormat;
  teams: {
    teamA: TeamInfo;
    teamB: TeamInfo;
  };
  status: MatchStatus;
  isDemo: boolean;
  currentInnings: 1 | 2;
  maxOvers: number;
  scoreboard: ScoreboardSummary;
}

export type ExtraType = 'NONE' | 'WIDE' | 'NO_BALL' | 'BYE' | 'LEG_BYE';
export type WicketKind = 'BOWLED' | 'CAUGHT' | 'LBW' | 'RUN_OUT' | 'STUMPED';

export interface BallRuns {
  batter: number;
  wide: number;
  noBall: number;
  bye: number;
  legBye: number;
  total: number;
}

export interface BallEventData {
  matchId: string;
  seq: number;
  innings: 1 | 2;
  over: number;
  ballNumber: number;
  overLabel: string;
  batter: string;
  bowler: string;
  runs: BallRuns;
  extraType: ExtraType;
  isLegal: boolean;
  wicket: {
    isWicket: boolean;
    kind?: WicketKind;
    playerOut?: string;
  };
  summary: string;
  timestamp: string;
}

export type PredictionBucket = '0-5' | '6-10' | '11+';
export type PredictionStatus = 'PENDING' | 'SCORED';

export interface PredictionSubmission {
  innings: 1 | 2;
  over: number;
  bucket: PredictionBucket;
}

export interface PublicPrediction {
  matchId: string;
  innings: 1 | 2;
  over: number;
  bucket: PredictionBucket;
  status: PredictionStatus;
  pointsAwarded: number;
  createdAt?: string;
}

export interface LeaderboardEntry {
  rank: number;
  userId: string;
  name: string;
  totalPoints: number;
  predictionsCount: number;
  exactCount: number;
  adjacentCount: number;
}

export interface PublicChatMessage {
  id: string;
  matchId: string;
  userId: string;
  userName: string;
  text: string;
  createdAt: string;
}

export interface CommentaryItem {
  matchId: string;
  seq: number;
  innings: 1 | 2;
  overLabel: string;
  text: string;
  source: 'GEMINI' | 'FALLBACK';
  createdAt: string;
}

export interface WsBallMessage {
  type: 'ball';
  seq: number;
  matchId: string;
  ball: BallEventData;
  scoreboard?: ScoreboardSummary;
}

export interface WsCommentaryMessage {
  type: 'commentary';
  seq: number;
  matchId: string;
  commentary: CommentaryItem;
}

export interface WsChatMessage {
  type: 'chat';
  matchId: string;
  message: PublicChatMessage;
}

export interface WsErrorMessage {
  type: 'error';
  error: string;
}

export type WsIncomingMessage =
  | WsBallMessage
  | WsCommentaryMessage
  | WsChatMessage
  | WsErrorMessage;

export interface AskMatchResponse {
  answer: string;
  matchId?: string;
  lastSeq?: number;
  currentInnings?: 1 | 2;
  scoreboard?: ScoreboardSummary;
}

export interface ApiErrorBody {
  error?: string;
  details?: Record<string, string[] | undefined>;
  retryAfterSeconds?: number;
}
