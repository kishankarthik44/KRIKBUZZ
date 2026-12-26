import type {
  BatterStats,
  BowlerStats,
  DeliveryOutcome,
  ExtraType,
  MatchEventStatus,
  RecentDeliveryChip,
  ScoreboardBatter,
  ScoreboardBowler,
  ScoreboardState,
  WicketType,
} from '../../../shared/src/types.js';
import type { TeamSquad } from './teams.js';

export interface DeliverySpec {
  outcome: DeliveryOutcome;
  runsOffBat: number;
  extras: number;
  isLegal: boolean;
  extraType: ExtraType | null;
  isWicket: boolean;
  wicketType: WicketType | null;
  label: string;
}

export interface InningsState {
  inningsNumber: number;
  battingTeam: string;
  battingTeamShort: string;
  bowlingTeam: string;
  bowlingTeamShort: string;
  runs: number;
  wickets: number;
  legalBalls: number;
  extras: number;
  wides: number;
  noBalls: number;
  fours: number;
  sixes: number;
  targetRuns: number | null;
  maxOvers: number;
  strikerName: string;
  nonStrikerName: string;
  currentBowlerName: string;
  lastBowlerName: string | null;
  nextBatterIndex: number;
  battersState: BatterStats[];
  bowlersState: BowlerStats[];
}

export interface FirstInningsSummaryRef {
  team: string;
  teamShort: string;
  runs: number;
  wickets: number;
  overs: string;
}

export interface ApplyDeliveryContext {
  matchId: string;
  cycleNumber: number;
  seq: number;
  previousRecentDeliveries: RecentDeliveryChip[];
  firstInningsScore: FirstInningsSummaryRef | null;
}

export interface ApplyDeliveryResult {
  nextState: InningsState;
  overNumber: number;
  ballInOver: number;
  overLabel: string;
  batsman: string;
  nonStriker: string;
  bowler: string;
  dismissedBatsman: string | null;
  totalRuns: number;
  commentary: string;
  scoreboard: ScoreboardState;
  inningsEnded: boolean;
  matchEnded: boolean;
  winnerTeam: string | null;
  resultText: string | null;
  matchStatus: MatchEventStatus;
}

export function createInitialInningsState(params: {
  inningsNumber: number;
  battingSquad: TeamSquad;
  bowlingSquad: TeamSquad;
  maxOvers: number;
  targetRuns: number | null;
}): InningsState {
  const { inningsNumber, battingSquad, bowlingSquad, maxOvers, targetRuns } = params;
  const battersState: BatterStats[] = battingSquad.players.map((name) => ({
    name,
    runs: 0,
    balls: 0,
    fours: 0,
    sixes: 0,
    isOut: false,
    wicketType: null,
  }));

  const bowlersState: BowlerStats[] = bowlingSquad.bowlers.map((name) => ({
    name,
    legalBalls: 0,
    runsConceded: 0,
    wickets: 0,
    wides: 0,
    noBalls: 0,
  }));

  const opener1 = battingSquad.players[0];
  const opener2 = battingSquad.players[1];
  const openingBowler = bowlingSquad.bowlers[0];

  if (!opener1 || !opener2 || !openingBowler) {
    throw new Error('Squads must have at least 2 batters and 1 bowler');
  }

  return {
    inningsNumber,
    battingTeam: battingSquad.name,
    battingTeamShort: battingSquad.shortName,
    bowlingTeam: bowlingSquad.name,
    bowlingTeamShort: bowlingSquad.shortName,
    runs: 0,
    wickets: 0,
    legalBalls: 0,
    extras: 0,
    wides: 0,
    noBalls: 0,
    fours: 0,
    sixes: 0,
    targetRuns,
    maxOvers,
    strikerName: opener1,
    nonStrikerName: opener2,
    currentBowlerName: openingBowler,
    lastBowlerName: null,
    nextBatterIndex: 2,
    battersState,
    bowlersState,
  };
}

export function formatOvers(legalBalls: number): string {
  const completedOvers = Math.floor(legalBalls / 6);
  const ballsInOver = legalBalls % 6;
  return `${completedOvers}.${ballsInOver}`;
}

export function calculateRunRate(runs: number, legalBalls: number): number {
  if (legalBalls <= 0) {
    return 0;
  }
  return Math.round(((runs / legalBalls) * 6) * 100) / 100;
}

export function calculateRequiredRunRate(
  targetRuns: number | null,
  currentRuns: number,
  remainingBalls: number,
): number | null {
  if (targetRuns === null) {
    return null;
  }
  const required = Math.max(0, targetRuns - currentRuns);
  if (required === 0) {
    return 0;
  }
  if (remainingBalls <= 0) {
    return null;
  }
  return Math.round(((required / remainingBalls) * 6) * 100) / 100;
}

export function makeDeliverySpec(
  outcome: DeliveryOutcome,
  options?: { runsOffBat?: number; wicketType?: WicketType },
): DeliverySpec {
  switch (outcome) {
    case 'DOT':
      return {
        outcome,
        runsOffBat: 0,
        extras: 0,
        isLegal: true,
        extraType: null,
        isWicket: false,
        wicketType: null,
        label: '0',
      };
    case 'SINGLE':
      return {
        outcome,
        runsOffBat: 1,
        extras: 0,
        isLegal: true,
        extraType: null,
        isWicket: false,
        wicketType: null,
        label: '1',
      };
    case 'DOUBLE':
      return {
        outcome,
        runsOffBat: 2,
        extras: 0,
        isLegal: true,
        extraType: null,
        isWicket: false,
        wicketType: null,
        label: '2',
      };
    case 'TRIPLE':
      return {
        outcome,
        runsOffBat: 3,
        extras: 0,
        isLegal: true,
        extraType: null,
        isWicket: false,
        wicketType: null,
        label: '3',
      };
    case 'FOUR':
      return {
        outcome,
        runsOffBat: 4,
        extras: 0,
        isLegal: true,
        extraType: null,
        isWicket: false,
        wicketType: null,
        label: '4',
      };
    case 'SIX':
      return {
        outcome,
        runsOffBat: 6,
        extras: 0,
        isLegal: true,
        extraType: null,
        isWicket: false,
        wicketType: null,
        label: '6',
      };
    case 'WICKET':
      return {
        outcome,
        runsOffBat: 0,
        extras: 0,
        isLegal: true,
        extraType: null,
        isWicket: true,
        wicketType: options?.wicketType ?? 'CAUGHT',
        label: 'W',
      };
    case 'WIDE':
      return {
        outcome,
        runsOffBat: 0,
        extras: 1,
        isLegal: false,
        extraType: 'WIDE',
        isWicket: false,
        wicketType: null,
        label: 'Wd',
      };
    case 'NO_BALL': {
      const batRuns = options?.runsOffBat ?? 0;
      return {
        outcome,
        runsOffBat: batRuns,
        extras: 1,
        isLegal: false,
        extraType: 'NO_BALL',
        isWicket: false,
        wicketType: null,
        label: batRuns > 0 ? `Nb+${batRuns}` : 'Nb',
      };
    }
  }
}

const WICKET_TYPES: readonly WicketType[] = ['CAUGHT', 'BOWLED', 'LBW', 'RUN_OUT', 'STUMPED'];

/**
 * Generates a realistic T20 delivery outcome using a pluggable RNG function.
 */
export function sampleT20Delivery(rng: () => number = Math.random): DeliverySpec {
  const roll = rng();

  if (roll < 0.32) return makeDeliverySpec('DOT');
  if (roll < 0.63) return makeDeliverySpec('SINGLE');
  if (roll < 0.705) return makeDeliverySpec('DOUBLE');
  if (roll < 0.72) return makeDeliverySpec('TRIPLE');
  if (roll < 0.835) return makeDeliverySpec('FOUR');
  if (roll < 0.89) return makeDeliverySpec('SIX');
  if (roll < 0.945) {
    const wtIndex = Math.min(WICKET_TYPES.length - 1, Math.floor(rng() * WICKET_TYPES.length));
    return makeDeliverySpec('WICKET', { wicketType: WICKET_TYPES[wtIndex] ?? 'CAUGHT' });
  }
  if (roll < 0.985) return makeDeliverySpec('WIDE');

  // No-ball with optional runs off the bat
  const nbRoll = rng();
  const runsOffBat = nbRoll < 0.45 ? 0 : nbRoll < 0.72 ? 1 : nbRoll < 0.84 ? 2 : nbRoll < 0.95 ? 4 : 6;
  return makeDeliverySpec('NO_BALL', { runsOffBat });
}

function selectNextBowler(
  bowlers: BowlerStats[],
  currentBowlerName: string,
  maxOvers: number,
): string {
  const maxBallsPerBowler = Math.max(1, Math.ceil(maxOvers / 5)) * 6;
  const eligible = bowlers.filter(
    (b) => b.name !== currentBowlerName && b.legalBalls < maxBallsPerBowler,
  );
  const candidates =
    eligible.length > 0
      ? eligible
      : bowlers.filter((b) => b.name !== currentBowlerName);

  if (candidates.length === 0) {
    return currentBowlerName;
  }

  candidates.sort((a, b) => a.legalBalls - b.legalBalls);
  return candidates[0]?.name ?? currentBowlerName;
}

function toScoreboardBatter(batters: BatterStats[], name: string): ScoreboardBatter {
  const found = batters.find((b) => b.name === name) ?? {
    name,
    runs: 0,
    balls: 0,
    fours: 0,
    sixes: 0,
    isOut: false,
    wicketType: null,
  };
  const strikeRate =
    found.balls > 0 ? Math.round(((found.runs / found.balls) * 100) * 100) / 100 : 0;
  return {
    name: found.name,
    runs: found.runs,
    balls: found.balls,
    fours: found.fours,
    sixes: found.sixes,
    strikeRate,
  };
}

function toScoreboardBowler(bowlers: BowlerStats[], name: string): ScoreboardBowler {
  const found = bowlers.find((b) => b.name === name) ?? {
    name,
    legalBalls: 0,
    runsConceded: 0,
    wickets: 0,
    wides: 0,
    noBalls: 0,
  };
  return {
    name: found.name,
    overs: formatOvers(found.legalBalls),
    runsConceded: found.runsConceded,
    wickets: found.wickets,
    economy: calculateRunRate(found.runsConceded, found.legalBalls),
  };
}

function buildCommentary(params: {
  bowler: string;
  batsman: string;
  spec: DeliverySpec;
  resultText: string | null;
}): string {
  const { bowler, batsman, spec, resultText } = params;
  let line: string;

  switch (spec.outcome) {
    case 'DOT':
      line = `${bowler} to ${batsman}, no run. Good length delivery defended solidly.`;
      break;
    case 'SINGLE':
      line = `${bowler} to ${batsman}, 1 run. Tapped into the gap for a brisk single.`;
      break;
    case 'DOUBLE':
      line = `${bowler} to ${batsman}, 2 runs. Driven through the outfield, comfortable couple.`;
      break;
    case 'TRIPLE':
      line = `${bowler} to ${batsman}, 3 runs! Timed nicely into the deep, superb running.`;
      break;
    case 'FOUR':
      line = `${bowler} to ${batsman}, FOUR! Pierces the infield and races to the boundary.`;
      break;
    case 'SIX':
      line = `${bowler} to ${batsman}, SIX! Clean strike launched deep into the stands!`;
      break;
    case 'WICKET': {
      const dismissal = (spec.wicketType ?? 'CAUGHT').replace('_', ' ').toLowerCase();
      line = `${bowler} to ${batsman}, OUT! Dismissed (${dismissal}) — huge breakthrough!`;
      break;
    }
    case 'WIDE':
      line = `${bowler} to ${batsman}, WIDE! Strays down leg, 1 extra run and ball to be re-bowled.`;
      break;
    case 'NO_BALL':
      line =
        spec.runsOffBat > 0
          ? `${bowler} to ${batsman}, NO BALL! Overstepped and hit for ${spec.runsOffBat} off the bat (${spec.runsOffBat + spec.extras} total).`
          : `${bowler} to ${batsman}, NO BALL! Front foot over the line, 1 extra run.`;
      break;
  }

  return resultText ? `${line} ${resultText}` : line;
}

export function buildScoreboardState(params: {
  state: InningsState;
  matchId: string;
  cycleNumber: number;
  recentDeliveries: RecentDeliveryChip[];
  firstInningsScore: FirstInningsSummaryRef | null;
  matchStatus: MatchEventStatus;
  resultText: string | null;
}): ScoreboardState {
  const {
    state,
    matchId,
    cycleNumber,
    recentDeliveries,
    firstInningsScore,
    matchStatus,
    resultText,
  } = params;
  const maxLegalBalls = state.maxOvers * 6;
  const remainingBalls = Math.max(0, maxLegalBalls - state.legalBalls);
  const requiredRuns =
    state.targetRuns !== null ? Math.max(0, state.targetRuns - state.runs) : null;

  return {
    matchId,
    cycleNumber,
    innings: state.inningsNumber,
    battingTeam: state.battingTeam,
    battingTeamShort: state.battingTeamShort,
    bowlingTeam: state.bowlingTeam,
    bowlingTeamShort: state.bowlingTeamShort,
    runs: state.runs,
    wickets: state.wickets,
    legalBalls: state.legalBalls,
    overs: formatOvers(state.legalBalls),
    maxOvers: state.maxOvers,
    runRate: calculateRunRate(state.runs, state.legalBalls),
    extras: state.extras,
    fours: state.fours,
    sixes: state.sixes,
    target: state.targetRuns,
    requiredRuns,
    remainingBalls,
    requiredRunRate: calculateRequiredRunRate(state.targetRuns, state.runs, remainingBalls),
    firstInningsScore,
    striker: toScoreboardBatter(state.battersState, state.strikerName),
    nonStriker: toScoreboardBatter(state.battersState, state.nonStrikerName),
    bowler: toScoreboardBowler(state.bowlersState, state.currentBowlerName),
    matchStatus,
    resultText,
    recentDeliveries,
  };
}

/**
 * Pure deterministic T20 ball state transition.
 * Never mutates the input state; returns a fresh nextState + full ball metadata.
 */
export function applyDelivery(
  current: InningsState,
  spec: DeliverySpec,
  ctx: ApplyDeliveryContext,
): ApplyDeliveryResult {
  const battersState: BatterStats[] = current.battersState.map((b) => ({ ...b }));
  const bowlersState: BowlerStats[] = current.bowlersState.map((b) => ({ ...b }));

  const facingBatsman = current.strikerName;
  const facingNonStriker = current.nonStrikerName;
  const activeBowler = current.currentBowlerName;

  const overNumber = Math.floor(current.legalBalls / 6);
  const ballInOver = spec.isLegal ? (current.legalBalls % 6) + 1 : current.legalBalls % 6;
  const overLabel = `${overNumber}.${ballInOver}`;

  const totalRuns = spec.runsOffBat + spec.extras;
  const nextRuns = current.runs + totalRuns;
  const nextLegalBalls = current.legalBalls + (spec.isLegal ? 1 : 0);
  const nextExtras = current.extras + spec.extras;
  const nextWides = current.wides + (spec.extraType === 'WIDE' ? 1 : 0);
  const nextNoBalls = current.noBalls + (spec.extraType === 'NO_BALL' ? 1 : 0);
  const nextFours = current.fours + (spec.runsOffBat === 4 ? 1 : 0);
  const nextSixes = current.sixes + (spec.runsOffBat === 6 ? 1 : 0);
  const nextWickets = current.wickets + (spec.isWicket ? 1 : 0);

  // Update striker batting stats (wides do not count as a ball faced; no-balls & legal balls do).
  const batterRecord = battersState.find((b) => b.name === facingBatsman);
  if (batterRecord) {
    if (spec.extraType !== 'WIDE') {
      batterRecord.balls += 1;
    }
    batterRecord.runs += spec.runsOffBat;
    if (spec.runsOffBat === 4) batterRecord.fours += 1;
    if (spec.runsOffBat === 6) batterRecord.sixes += 1;
    if (spec.isWicket) {
      batterRecord.isOut = true;
      batterRecord.wicketType = spec.wicketType;
    }
  }

  // Update bowler stats.
  const bowlerRecord = bowlersState.find((b) => b.name === activeBowler);
  if (bowlerRecord) {
    if (spec.isLegal) bowlerRecord.legalBalls += 1;
    bowlerRecord.runsConceded += totalRuns;
    if (spec.extraType === 'WIDE') bowlerRecord.wides += 1;
    if (spec.extraType === 'NO_BALL') bowlerRecord.noBalls += 1;
    if (spec.isWicket && spec.wicketType !== 'RUN_OUT') {
      bowlerRecord.wickets += 1;
    }
  }

  let strikerName = facingBatsman;
  let nonStrikerName = facingNonStriker;
  let nextBatterIndex = current.nextBatterIndex;
  let dismissedBatsman: string | null = null;

  // Handle dismissal and incoming batter.
  if (spec.isWicket) {
    dismissedBatsman = facingBatsman;
    if (nextWickets < 10) {
      const incoming = battersState[nextBatterIndex];
      if (incoming) {
        strikerName = incoming.name;
        nextBatterIndex += 1;
      }
    }
  } else if (spec.runsOffBat % 2 === 1) {
    // Rotate strike on odd runs off the bat (1 or 3).
    [strikerName, nonStrikerName] = [nonStrikerName, strikerName];
  }

  // Evaluate innings/match completion conditions.
  const maxLegalBalls = current.maxOvers * 6;
  const targetChased =
    current.inningsNumber === 2 &&
    current.targetRuns !== null &&
    nextRuns >= current.targetRuns;
  const allOut = nextWickets >= 10;
  const oversFinished = nextLegalBalls >= maxLegalBalls;
  const inningsEnded = targetChased || allOut || oversFinished;

  let currentBowlerName = activeBowler;
  let lastBowlerName = current.lastBowlerName;

  // Over completion: rotate strike & switch bowler when a legal ball completes an over.
  if (spec.isLegal && nextLegalBalls % 6 === 0 && !inningsEnded) {
    [strikerName, nonStrikerName] = [nonStrikerName, strikerName];
    lastBowlerName = activeBowler;
    currentBowlerName = selectNextBowler(bowlersState, activeBowler, current.maxOvers);
  }

  let matchEnded = false;
  let winnerTeam: string | null = null;
  let resultText: string | null = null;
  let matchStatus: MatchEventStatus = 'LIVE';

  if (inningsEnded) {
    if (current.inningsNumber === 1) {
      matchStatus = 'INNINGS_COMPLETE';
      resultText = `${current.battingTeamShort} posted ${nextRuns}/${nextWickets} (${formatOvers(nextLegalBalls)} ov). Target: ${nextRuns + 1}.`;
    } else {
      matchEnded = true;
      matchStatus = 'MATCH_COMPLETE';
      const target = current.targetRuns ?? 1;
      if (nextRuns >= target) {
        const wicketsLeft = Math.max(0, 10 - nextWickets);
        winnerTeam = current.battingTeam;
        resultText = `${current.battingTeam} won by ${wicketsLeft} wicket${wicketsLeft === 1 ? '' : 's'}.`;
      } else if (nextRuns === target - 1) {
        winnerTeam = 'TIE';
        resultText = 'Match Tied!';
      } else {
        const margin = target - 1 - nextRuns;
        winnerTeam = current.bowlingTeam;
        resultText = `${current.bowlingTeam} won by ${margin} run${margin === 1 ? '' : 's'}.`;
      }
    }
  }

  const nextState: InningsState = {
    ...current,
    runs: nextRuns,
    wickets: nextWickets,
    legalBalls: nextLegalBalls,
    extras: nextExtras,
    wides: nextWides,
    noBalls: nextNoBalls,
    fours: nextFours,
    sixes: nextSixes,
    strikerName,
    nonStrikerName,
    currentBowlerName,
    lastBowlerName,
    nextBatterIndex,
    battersState,
    bowlersState,
  };

  const newChip: RecentDeliveryChip = {
    seq: ctx.seq,
    over: overLabel,
    label: spec.label,
    outcome: spec.outcome,
    isLegal: spec.isLegal,
    isWicket: spec.isWicket,
    totalRuns,
  };
  const recentDeliveries = [...ctx.previousRecentDeliveries.slice(-11), newChip];

  const scoreboard = buildScoreboardState({
    state: nextState,
    matchId: ctx.matchId,
    cycleNumber: ctx.cycleNumber,
    recentDeliveries,
    firstInningsScore: ctx.firstInningsScore,
    matchStatus,
    resultText,
  });

  const commentary = buildCommentary({
    bowler: activeBowler,
    batsman: facingBatsman,
    spec,
    resultText,
  });

  return {
    nextState,
    overNumber,
    ballInOver,
    overLabel,
    batsman: facingBatsman,
    nonStriker: facingNonStriker,
    bowler: activeBowler,
    dismissedBatsman,
    totalRuns,
    commentary,
    scoreboard,
    inningsEnded,
    matchEnded,
    winnerTeam,
    resultText,
    matchStatus,
  };
}

export function extractInningsLeaders(state: InningsState): {
  topScorer: string | null;
  topScorerRuns: number | null;
  bestBowler: string | null;
  bestBowlerFigures: string | null;
} {
  const sortedBatters = [...state.battersState]
    .filter((b) => b.balls > 0 || b.runs > 0)
    .sort((a, b) => b.runs - a.runs || a.balls - b.balls);
  const topBatter = sortedBatters[0];

  const sortedBowlers = [...state.bowlersState]
    .filter((b) => b.legalBalls > 0 || b.runsConceded > 0)
    .sort((a, b) => b.wickets - a.wickets || a.runsConceded - b.runsConceded);
  const topBowler = sortedBowlers[0];

  return {
    topScorer: topBatter ? topBatter.name : null,
    topScorerRuns: topBatter ? topBatter.runs : null,
    bestBowler: topBowler ? topBowler.name : null,
    bestBowlerFigures: topBowler ? `${topBowler.wickets}/${topBowler.runsConceded}` : null,
  };
}
