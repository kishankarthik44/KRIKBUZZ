export type DeliveryOutcome =
  | 'DOT'
  | 'SINGLE'
  | 'DOUBLE'
  | 'TRIPLE'
  | 'FOUR'
  | 'SIX'
  | 'WICKET'
  | 'WIDE'
  | 'NO_BALL';

export type ExtraType = 'WIDE' | 'NO_BALL';

export type WicketType = 'BOWLED' | 'CAUGHT' | 'LBW' | 'RUN_OUT' | 'STUMPED';

export type MatchEventStatus = 'LIVE' | 'INNINGS_COMPLETE' | 'MATCH_COMPLETE';

export type UserRole = 'fan' | 'admin';

export type PredictionBucket = '0-5' | '6-10' | '11+';

export type PredictionStatus = 'PENDING' | 'WON' | 'PARTIAL' | 'LOST' | 'VOID';

export type AiCommentaryStatus = 'PENDING' | 'COMPLETED' | 'FALLBACK' | 'FAILED';

export type AskMatchIntent =
  | 'TOP_SCORER'
  | 'MOST_WICKETS'
  | 'CURRENT_RUN_RATE'
  | 'BOUNDARIES'
  | 'LAST_OVER'
  | 'RUNS_REQUIRED'
  | 'HIGHEST_STRIKE_RATE'
  | 'MATCH_STATUS'
  | 'UNSUPPORTED';

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  createdAt: string;
}

export interface AuthResponse {
  token: string;
  user: AuthUser;
}

export interface BatterStats {
  name: string;
  runs: number;
  balls: number;
  fours: number;
  sixes: number;
  isOut: boolean;
  wicketType: WicketType | null;
}

export interface BowlerStats {
  name: string;
  legalBalls: number;
  runsConceded: number;
  wickets: number;
  wides: number;
  noBalls: number;
}

export interface ScoreboardBatter {
  name: string;
  runs: number;
  balls: number;
  fours: number;
  sixes: number;
  strikeRate: number;
}

export interface ScoreboardBowler {
  name: string;
  overs: string;
  runsConceded: number;
  wickets: number;
  economy: number;
}

export interface RecentDeliveryChip {
  seq: number;
  over: string;
  label: string;
  outcome: DeliveryOutcome;
  isLegal: boolean;
  isWicket: boolean;
  totalRuns: number;
}

export interface ScoreboardState {
  matchId: string;
  cycleNumber: number;
  innings: number;
  battingTeam: string;
  battingTeamShort: string;
  bowlingTeam: string;
  bowlingTeamShort: string;
  runs: number;
  wickets: number;
  legalBalls: number;
  overs: string;
  maxOvers: number;
  runRate: number;
  extras: number;
  fours: number;
  sixes: number;
  target: number | null;
  requiredRuns: number | null;
  remainingBalls: number;
  requiredRunRate: number | null;
  firstInningsScore: {
    team: string;
    teamShort: string;
    runs: number;
    wickets: number;
    overs: string;
  } | null;
  striker: ScoreboardBatter;
  nonStriker: ScoreboardBatter;
  bowler: ScoreboardBowler;
  matchStatus: MatchEventStatus;
  resultText: string | null;
  recentDeliveries: RecentDeliveryChip[];
}

export interface AiCommentaryPayload {
  seq: number;
  ballId: string;
  content: string;
  status: AiCommentaryStatus;
  isFallback: boolean;
  cacheHit: boolean;
  provider: string | null;
  model: string | null;
  latencyMs: number | null;
  errorReason?: string | null;
  createdAt: string;
}

export interface BallEvent {
  type: 'ball';
  seq: number;
  ballId?: string;
  matchId: string;
  cycleNumber: number;
  innings: number;
  over: string;
  overNumber: number;
  ballInOver: number;
  isLegal: boolean;
  outcome: DeliveryOutcome;
  label: string;
  runsOffBat: number;
  extras: number;
  totalRuns: number;
  extraType: ExtraType | null;
  isWicket: boolean;
  wicketType: WicketType | null;
  dismissedBatsman: string | null;
  batsman: string;
  nonStriker: string;
  bowler: string;
  commentary: string;
  aiCommentary?: AiCommentaryPayload | null;
  scoreboard: ScoreboardState;
  timestamp: string;
  serverSentAtMs: number;
}

export interface MatchSummary {
  id: string;
  title: string;
  format: string;
  teamAName: string;
  teamAShort: string;
  teamBName: string;
  teamBShort: string;
  oversPerInnings: number;
  status: string;
  currentCycleNumber: number;
  currentSeq: number;
  scoreboard: ScoreboardState;
  recentBalls: BallEvent[];
}

export interface PredictionRecord {
  id: string;
  matchId: string;
  matchCycleId: string;
  cycleNumber: number;
  userId: string;
  userName?: string;
  innings: number;
  /** 1-indexed over number (1..oversPerInnings) */
  over: number;
  bucket: PredictionBucket;
  actualRuns: number | null;
  actualBucket: PredictionBucket | null;
  status: PredictionStatus;
  pointsAwarded: number;
  createdAt: string;
  resolvedAt: string | null;
}

export interface LeaderboardEntry {
  rank: number;
  userId: string;
  name: string;
  totalPoints: number;
  predictionCount: number;
  correctPredictions: number;
  adjacentPredictions: number;
  accuracy: number;
}

export interface ChatMessageRecord {
  id: string;
  matchId: string;
  cycleNumber: number | null;
  userId: string;
  userName: string;
  userRole: UserRole;
  text: string;
  createdAt: string;
}

export interface BallReference {
  seq: number;
  over: string;
  label: string;
  outcome: DeliveryOutcome;
  summary: string;
}

export interface AskMatchClaim {
  label: string;
  value: string;
}

export interface AskMatchResponse {
  answer: string;
  supported: boolean;
  intent: AskMatchIntent;
  grounded: boolean;
  groundingMode?: 'server-rendered-facts' | 'guardrail';
  isFallback: boolean;
  provider: string;
  model: string | null;
  context: {
    matchId: string;
    cycleNumber: number;
    innings: number;
    battingTeam: string;
    bowlingTeam: string;
    score: string;
    overs: string;
    runRate: number;
  };
  facts: Record<string, string | number | boolean | null>;
  claims?: AskMatchClaim[];
  ballRefs: BallReference[];
}

export interface InningsSummaryRecord {
  id: string;
  matchId: string;
  matchCycleId: string;
  cycleNumber: number;
  inningsId: string;
  inningsNumber: number;
  battingTeam: string;
  bowlingTeam: string;
  totalRuns: number;
  totalWickets: number;
  legalBalls: number;
  overs: string;
  runRate: number;
  fours: number;
  sixes: number;
  extras: number;
  topScorer: string | null;
  topScorerRuns: number | null;
  bestBowler: string | null;
  bestBowlerFigures: string | null;
  highlights: string[];
  aiSummary: string | null;
  aiStatus: 'PENDING' | 'COMPLETED' | 'FALLBACK';
  aiProvider: string | null;
  aiModel: string | null;
  isFallback: boolean;
  createdAt: string;
}

export interface WsSnapshotMessage {
  type: 'snapshot';
  matchId: string;
  currentSeq: number;
  match: MatchSummary;
  timestamp: string;
}

export interface WsCommentaryMessage {
  type: 'commentary';
  matchId: string;
  seq: number;
  ballId: string;
  commentary: AiCommentaryPayload;
  timestamp: string;
}

export interface WsInningsSummaryMessage {
  type: 'innings_summary';
  matchId: string;
  summary: InningsSummaryRecord;
  timestamp: string;
}

export interface WsPredictionSettledMessage {
  type: 'prediction_settled';
  matchId: string;
  cycleNumber: number;
  innings: number;
  /** 1-indexed over number */
  over: number;
  actualRuns: number | null;
  actualBucket: PredictionBucket | null;
  settlements: PredictionRecord[];
  timestamp: string;
}

export interface WsLeaderboardUpdateMessage {
  type: 'leaderboard_update';
  matchId: string;
  scope: 'all_cycles';
  leaderboard: LeaderboardEntry[];
  timestamp: string;
}

export interface WsChatMessage {
  type: 'chat';
  matchId: string;
  message: ChatMessageRecord;
}

export interface WsErrorMessage {
  type: 'error';
  code: string;
  message: string;
}

export type WsServerMessage =
  | BallEvent
  | WsSnapshotMessage
  | WsCommentaryMessage
  | WsInningsSummaryMessage
  | WsPredictionSettledMessage
  | WsLeaderboardUpdateMessage
  | WsChatMessage
  | WsErrorMessage;
