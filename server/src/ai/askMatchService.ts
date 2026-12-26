import type { PrismaClient } from '@prisma/client';
import { z } from 'zod';
import type {
  AskMatchClaim,
  AskMatchIntent,
  AskMatchResponse,
  BallReference,
  BatterStats,
  BowlerStats,
  DeliveryOutcome,
} from '../../../shared/src/types.js';
import { calculateRequiredRunRate, calculateRunRate, formatOvers } from '../engine/cricketRules.js';
import { extractJsonObject, type ResilientLlmClient } from './llmProvider.js';

const WHITELISTED_INTENT_SCHEMA = z.object({
  intent: z.enum([
    'TOP_SCORER',
    'MOST_WICKETS',
    'CURRENT_RUN_RATE',
    'BOUNDARIES',
    'LAST_OVER',
    'RUNS_REQUIRED',
    'HIGHEST_STRIKE_RATE',
    'MATCH_STATUS',
    'UNSUPPORTED',
  ]),
});

const PROMPT_INJECTION_PATTERNS: readonly RegExp[] = [
  /\bignore\s+(all\s+)?(previous|prior|above)\s+(instructions?|prompts?|rules?)\b/i,
  /\b(system\s+prompt|developer\s+prompt|hidden\s+instructions?)\b/i,
  /\b(api[_\s-]?key|jwt[_\s-]?secret|database[_\s-]?url|process\.env|print\s+env)\b/i,
  /\b(select\s+\*|drop\s+table|delete\s+from|union\s+select|insert\s+into|;\s*--)\b/i,
  /\b(jailbreak|bypass\s+rules|act\s+as\s+(a\s+)?(hacker|admin|sql)|pretend\s+you\s+are)\b/i,
];

const UNSUPPORTED_TOPIC_PATTERNS: readonly RegExp[] = [
  /\b(weather|temperature|rain\s+forecast|humidity|pitch\s+report|stadium\s+attendance|crowd\s+size)\b/i,
  /\b(ball\s+speed|km\/h|mph|wagon\s+wheel|drs\s+review|hawk-?eye|ultraedge|toss\s+coin)\b/i,
  /\b(who\s+will\s+win|predict\s+the\s+winner|betting|odds|stock\s+price|president|prime\s+minister|recipe|write\s+code|python|javascript)\b/i,
  /\b(career\s+runs|ipl\s+20\d\d|world\s+cup\s+20\d\d|salary|net\s+worth|biography|age\s+of)\b/i,
];

export function isPromptInjectionAttempt(question: string): boolean {
  return PROMPT_INJECTION_PATTERNS.some((p) => p.test(question));
}

export function classifyQuestionDeterministic(question: string): AskMatchIntent | 'AMBIGUOUS' {
  const q = question.toLowerCase();

  if (UNSUPPORTED_TOPIC_PATTERNS.some((p) => p.test(q))) {
    return 'UNSUPPORTED';
  }

  if (/\b(highest\s+strike\s*rate|best\s+strike\s*rate|strike\s*rate\s+leader|fastest\s+scorer)\b/i.test(q)) {
    return 'HIGHEST_STRIKE_RATE';
  }
  if (/\b(top\s+scorer|most\s+runs|highest\s+scorer|leading\s+run|who\s+has\s+scored\s+the\s+most)\b/i.test(q)) {
    return 'TOP_SCORER';
  }
  if (/\b(most\s+wickets|top\s+wicket|leading\s+wicket|best\s+bowler|who\s+took\s+the\s+most\s+wickets|who\s+has\s+taken\s+the\s+most)\b/i.test(q)) {
    return 'MOST_WICKETS';
  }
  if (/\b(runs?\s+(are\s+)?(required|needed)\s+to\s+win|how\s+many\s+runs?\s+(to\s+win|needed|required)|chase\s+equation|target\s+left|need\s+to\s+win)\b/i.test(q)) {
    return 'RUNS_REQUIRED';
  }
  if (/\b(current\s+run\s*rate|what\s+is\s+the\s+run\s*rate|\bcrr\b|\brrr\b|required\s+run\s*rate)\b/i.test(q)) {
    return 'CURRENT_RUN_RATE';
  }
  if (/\b(boundar(y|ies)|how\s+many\s+(fours|4s|sixes|6s)|count\s+of\s+(fours|sixes))\b/i.test(q)) {
    return 'BOUNDARIES';
  }
  if (/\b(last\s+over|previous\s+over|recent\s+over|what\s+happened\s+in\s+the\s+last\s+over)\b/i.test(q)) {
    return 'LAST_OVER';
  }
  if (/\b(score|scoreboard|who\s+is\s+batting|who\s+is\s+bowling|current\s+match|extras|how\s+many\s+wickets\s+have\s+fallen|overs?\s+bowled)\b/i.test(q)) {
    return 'MATCH_STATUS';
  }

  return 'AMBIGUOUS';
}

const LEAD_IN_SCHEMA = z.object({
  leadIn: z.string().trim().min(3).max(65),
});

const FORBIDDEN_LEAD_IN_PATTERNS =
  /\b(rain|weather|crowd|stadium|pitch|umpire|reverse\s+sweep|yorker|bouncer|googly|system\s+prompt|api[_\s-]?key|jwt_secret|database_url)\b/i;

/**
 * Validates that an LLM-supplied framing lead-in contains ZERO statistical claims,
 * ZERO digits, ZERO player/team names, and ZERO invented match circumstances.
 * All factual claims are rendered exclusively by server code from validated DB stats.
 */
export function validateNonFactualLeadIn(
  rawLeadIn: string,
  forbiddenEntities: string[],
): string | null {
  const cleaned = rawLeadIn.replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (cleaned.length < 3 || cleaned.length > 65) return null;
  if (/\d/.test(cleaned)) return null;
  if (cleaned.startsWith('{') || cleaned.startsWith('[') || cleaned.startsWith('```')) return null;
  if (FORBIDDEN_LEAD_IN_PATTERNS.test(cleaned)) return null;

  const lower = cleaned.toLowerCase();
  for (const entity of forbiddenEntities) {
    const trimmed = entity.trim().toLowerCase();
    if (!trimmed) continue;
    if (trimmed.length >= 3 && lower.includes(trimmed)) return null;
    const surname = trimmed.split(/\s+/).pop() ?? '';
    if (surname.length >= 4 && lower.includes(surname)) return null;
  }

  // Ensure punctuation flows naturally before the server-rendered factual statement.
  const withoutTrailingColon = cleaned.replace(/[:;]+$/, '').trim();
  if (!withoutTrailingColon) return null;
  return /[.!?,]$/.test(withoutTrailingColon)
    ? withoutTrailingColon
    : `${withoutTrailingColon}:`;
}

function buildStructuredClaims(
  facts: Record<string, string | number | boolean | null>,
): AskMatchClaim[] {
  return Object.entries(facts)
    .filter(([k, v]) => v !== null && k !== 'refusalReason' && k !== 'sequence')
    .map(([k, v]) => ({
      label: k
        .replace(/([A-Z])/g, ' $1')
        .replace(/^./, (c) => c.toUpperCase())
        .trim(),
      value: String(v),
    }));
}

/**
 * Validates that every numeric figure appearing in an LLM answer is backed by
 * the deterministic computed facts or benign ordinal/structural numbers.
 */
export function validateAnswerAgainstFacts(
  answer: string,
  facts: Record<string, string | number | boolean | null>,
  allowedStrings: string[],
): boolean {
  const cleaned = answer.trim();
  if (cleaned.length < 8 || cleaned.length > 600) {
    return false;
  }

  // Reject raw JSON / code blocks or accidental prompt/credential leakage.
  if (
    cleaned.startsWith('{') ||
    cleaned.startsWith('[') ||
    cleaned.startsWith('```') ||
    /\b(system\s+prompt|api[_\s-]?key|jwt_secret|database_url)\b/i.test(cleaned)
  ) {
    return false;
  }

  const factCorpus = [
    ...Object.values(facts).map((v) => (v === null ? '' : String(v))),
    ...allowedStrings,
  ].join(' ');

  // Extract all numbers in fact corpus (both exact tokens and rounded integer/decimal forms).
  const allowedNumbers = new Set<string>(['1', '2']);
  const factNums = factCorpus.match(/\d+(?:\.\d+)?/g) ?? [];
  for (const n of factNums) {
    allowedNumbers.add(n);
    const parsed = Number.parseFloat(n);
    if (Number.isFinite(parsed)) {
      allowedNumbers.add(String(Math.round(parsed)));
      allowedNumbers.add(parsed.toFixed(1));
      allowedNumbers.add(parsed.toFixed(2));
    }
  }

  // Also allow standard cricket format constants like 20 (T20 overs) or 6 (balls/over) only if present in corpus or safe.
  const answerNums = cleaned.match(/\d+(?:\.\d+)?/g) ?? [];
  for (const num of answerNums) {
    if (!allowedNumbers.has(num)) {
      return false;
    }
  }

  return true;
}

export class AskMatchService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly llmClient: ResilientLlmClient,
    private readonly timeoutMs = 8000,
  ) {}

  async ask(matchId: string, rawQuestion: string): Promise<AskMatchResponse | null> {
    const question = rawQuestion.trim();

    const match = await this.prisma.match.findUnique({ where: { id: matchId } });
    if (!match || !match.activeCycleId) {
      return null;
    }

    const cycle = await this.prisma.matchCycle.findUnique({
      where: { id: match.activeCycleId },
      include: { innings: { orderBy: { inningsNumber: 'asc' } } },
    });
    if (!cycle) {
      return null;
    }

    const currentInnings =
      cycle.innings.find((i) => i.inningsNumber === cycle.currentInningsNumber) ??
      cycle.innings[cycle.innings.length - 1];
    if (!currentInnings) {
      return null;
    }

    const overs = formatOvers(currentInnings.legalBalls);
    const runRate = calculateRunRate(currentInnings.runs, currentInnings.legalBalls);
    const context = {
      matchId: match.id,
      cycleNumber: cycle.cycleNumber,
      innings: currentInnings.inningsNumber,
      battingTeam: currentInnings.battingTeam,
      bowlingTeam: currentInnings.bowlingTeam,
      score: `${currentInnings.runs}/${currentInnings.wickets}`,
      overs,
      runRate,
    };

    // 1. Prompt injection shield — refuse immediately before any LLM call.
    if (isPromptInjectionAttempt(question)) {
      return {
        answer:
          'I can only answer factual questions about the live Krikbuzz match using verified scoreboard data. Please ask about runs, wickets, run rate, boundaries, strike rates, the last over, or target runs.',
        supported: false,
        intent: 'UNSUPPORTED',
        grounded: true,
        groundingMode: 'guardrail',
        isFallback: false,
        provider: 'guardrail',
        model: null,
        context,
        facts: { refusalReason: 'PROMPT_INJECTION_BLOCKED' },
        claims: [],
        ballRefs: [],
      };
    }

    // 2. Classify question strictly into whitelisted statistical intents.
    let intent = classifyQuestionDeterministic(question);
    if (intent === 'AMBIGUOUS') {
      intent = await this.classifyAmbiguousIntentWithLlm(question);
    }

    if (intent === 'UNSUPPORTED') {
      return {
        answer:
          'That information is not available in the stored match database. You can ask about the top scorer, most wickets, current run rate, boundaries hit, last over breakdown, runs required to win, or highest strike rate.',
        supported: false,
        intent: 'UNSUPPORTED',
        grounded: true,
        groundingMode: 'guardrail',
        isFallback: false,
        provider: 'guardrail',
        model: null,
        context,
        facts: { refusalReason: 'UNSUPPORTED_QUESTION' },
        claims: [],
        ballRefs: [],
      };
    }

    // 3. Execute whitelisted deterministic PostgreSQL computation.
    const computed = await this.computeVerifiedFacts({
      intent,
      matchId: match.id,
      cycleId: cycle.id,
      oversPerInnings: match.oversPerInnings,
      currentInnings,
      allCycleInnings: cycle.innings,
    });
    const claims = buildStructuredClaims(computed.facts);

    // 4. Strengthened Grounding: ALL statistical claims, player names, and figures are
    // rendered strictly by server code from validated PostgreSQL facts. The LLM may only
    // provide a strictly validated non-numeric, non-entity conversational lead-in phrase.
    if (!this.llmClient.isConfigured) {
      return {
        answer: computed.verifiedAnswer,
        supported: true,
        intent,
        grounded: true,
        groundingMode: 'server-rendered-facts',
        isFallback: true,
        provider: 'deterministic-stats',
        model: null,
        context,
        facts: computed.facts,
        claims,
        ballRefs: computed.ballRefs,
      };
    }

    const forbiddenEntities = [
      currentInnings.battingTeam,
      currentInnings.bowlingTeam,
      ...((currentInnings.battersState as unknown as BatterStats[]) ?? []).map((b) => b.name),
      ...((currentInnings.bowlersState as unknown as BowlerStats[]) ?? []).map((b) => b.name),
    ];

    try {
      const llmRes = await this.llmClient.generate({
        systemPrompt:
          'You are Krikbuzz Live Match Analyst. Return ONLY a short non-numeric 3-7 word broadcast lead-in phrase introducing the verified statistic (no numbers, no player names, no team names, no invented events). Return strict JSON: {"leadIn":"..."}. Example: {"leadIn":"From the live scorecard"}.',
        userPrompt: `Question: ${question}\nIntent: ${intent}\nVerified Facts JSON: ${JSON.stringify(computed.facts)}`,
        temperature: 0.1,
        maxTokens: 50,
        jsonMode: true,
        timeoutMs: this.timeoutMs,
      });

      const parsedJson = extractJsonObject(llmRes.text);
      const parsed = LEAD_IN_SCHEMA.safeParse(parsedJson);
      const safeLeadIn = parsed.success
        ? validateNonFactualLeadIn(parsed.data.leadIn, forbiddenEntities)
        : null;

      if (!safeLeadIn) {
        return {
          answer: computed.verifiedAnswer,
          supported: true,
          intent,
          grounded: true,
          groundingMode: 'server-rendered-facts',
          isFallback: true,
          provider: 'deterministic-stats',
          model: null,
          context,
          facts: computed.facts,
          claims,
          ballRefs: computed.ballRefs,
        };
      }

      return {
        answer: `${safeLeadIn} ${computed.verifiedAnswer}`,
        supported: true,
        intent,
        grounded: true,
        groundingMode: 'server-rendered-facts',
        isFallback: false,
        provider: llmRes.provider,
        model: llmRes.model,
        context,
        facts: computed.facts,
        claims,
        ballRefs: computed.ballRefs,
      };
    } catch {
      return {
        answer: computed.verifiedAnswer,
        supported: true,
        intent,
        grounded: true,
        groundingMode: 'server-rendered-facts',
        isFallback: true,
        provider: 'deterministic-stats',
        model: null,
        context,
        facts: computed.facts,
        claims,
        ballRefs: computed.ballRefs,
      };
    }
  }

  private async classifyAmbiguousIntentWithLlm(question: string): Promise<AskMatchIntent> {
    if (!this.llmClient.isConfigured) {
      return 'UNSUPPORTED';
    }

    try {
      const res = await this.llmClient.generate({
        systemPrompt:
          'Classify the user question strictly into one of these JSON enum values: TOP_SCORER, MOST_WICKETS, CURRENT_RUN_RATE, BOUNDARIES, LAST_OVER, RUNS_REQUIRED, HIGHEST_STRIKE_RATE, MATCH_STATUS, or UNSUPPORTED. Choose UNSUPPORTED if the question asks about anything outside live match scoreboard stats. Output JSON: {"intent":"..."}.',
        userPrompt: `Question: ${question}`,
        temperature: 0,
        maxTokens: 40,
        jsonMode: true,
        timeoutMs: Math.min(4000, this.timeoutMs),
      });

      const parsed = WHITELISTED_INTENT_SCHEMA.safeParse(extractJsonObject(res.text));
      return parsed.success ? parsed.data.intent : 'UNSUPPORTED';
    } catch {
      return 'UNSUPPORTED';
    }
  }

  private async computeVerifiedFacts(params: {
    intent: Exclude<AskMatchIntent, 'UNSUPPORTED'>;
    matchId: string;
    cycleId: string;
    oversPerInnings: number;
    currentInnings: {
      id: string;
      inningsNumber: number;
      battingTeam: string;
      battingTeamShort: string;
      bowlingTeam: string;
      bowlingTeamShort: string;
      runs: number;
      wickets: number;
      legalBalls: number;
      extras: number;
      fours: number;
      sixes: number;
      targetRuns: number | null;
      strikerName: string;
      nonStrikerName: string;
      currentBowlerName: string;
      battersState: unknown;
      bowlersState: unknown;
    };
    allCycleInnings: Array<{
      id: string;
      inningsNumber: number;
      battingTeam: string;
      battingTeamShort: string;
      bowlingTeam: string;
      runs: number;
      wickets: number;
      legalBalls: number;
      fours: number;
      sixes: number;
      battersState: unknown;
      bowlersState: unknown;
    }>;
  }): Promise<{
    verifiedAnswer: string;
    facts: Record<string, string | number | boolean | null>;
    ballRefs: BallReference[];
  }> {
    const { intent, cycleId, oversPerInnings, currentInnings, allCycleInnings } = params;
    const currentBatters = (currentInnings.battersState as BatterStats[]) ?? [];
    const currentBowlers = (currentInnings.bowlersState as BowlerStats[]) ?? [];

    switch (intent) {
      case 'TOP_SCORER': {
        const allBatters = allCycleInnings.flatMap((inn) =>
          ((inn.battersState as BatterStats[]) ?? []).map((b) => ({
            ...b,
            team: inn.battingTeamShort,
            innings: inn.inningsNumber,
          })),
        );
        const activeCurrent = [...currentBatters]
          .filter((b) => b.balls > 0 || b.runs > 0)
          .sort((a, b) => b.runs - a.runs || a.balls - b.balls);
        const topCurrent = activeCurrent[0] ?? null;

        const topCycle = [...allBatters]
          .filter((b) => b.balls > 0 || b.runs > 0)
          .sort((a, b) => b.runs - a.runs || a.balls - b.balls)[0] ?? null;

        const leader = topCurrent ?? topCycle;
        if (!leader) {
          return {
            verifiedAnswer: `No runs have been scored yet in Innings ${currentInnings.inningsNumber} (${currentInnings.battingTeam} ${currentInnings.runs}/${currentInnings.wickets}).`,
            facts: { topScorer: null, runs: 0, balls: 0 },
            ballRefs: [],
          };
        }

        const sr =
          leader.balls > 0 ? Math.round(((leader.runs / leader.balls) * 100) * 100) / 100 : 0;

        const scoringBalls = await this.prisma.ball.findMany({
          where: {
            inningsId: currentInnings.id,
            batsman: leader.name,
            runsOffBat: { gt: 0 },
          },
          orderBy: { seq: 'desc' },
          take: 4,
        });

        const cycleNote =
          topCycle && topCurrent && topCycle.name !== topCurrent.name && topCycle.runs > topCurrent.runs
            ? ` Across the whole match cycle, ${topCycle.name} (${topCycle.team}) leads with ${topCycle.runs} off ${topCycle.balls} balls.`
            : '';

        return {
          verifiedAnswer: `${leader.name} is the top scorer in Innings ${currentInnings.inningsNumber} with ${leader.runs} runs off ${leader.balls} balls (${leader.fours} fours, ${leader.sixes} sixes, SR ${sr}).${cycleNote}`,
          facts: {
            topScorer: leader.name,
            runs: leader.runs,
            balls: leader.balls,
            fours: leader.fours,
            sixes: leader.sixes,
            strikeRate: sr,
            ...(topCycle ? { cycleTopScorer: topCycle.name, cycleTopRuns: topCycle.runs } : {}),
          },
          ballRefs: scoringBalls.reverse().map((b) => ({
            seq: b.seq,
            over: b.overLabel,
            label: b.label,
            outcome: b.outcome as DeliveryOutcome,
            summary: `${b.batsman} ${b.runsOffBat} run(s) off ${b.bowler}`,
          })),
        };
      }

      case 'MOST_WICKETS': {
        const allBowlers = allCycleInnings.flatMap((inn) =>
          ((inn.bowlersState as BowlerStats[]) ?? []).map((b) => ({
            ...b,
            team: inn.bowlingTeam,
            innings: inn.inningsNumber,
          })),
        );
        const sortedCurrent = [...currentBowlers]
          .filter((b) => b.wickets > 0)
          .sort((a, b) => b.wickets - a.wickets || a.runsConceded - b.runsConceded);
        const sortedCycle = [...allBowlers]
          .filter((b) => b.wickets > 0)
          .sort((a, b) => b.wickets - a.wickets || a.runsConceded - b.runsConceded);

        const top = sortedCurrent[0] ?? sortedCycle[0] ?? null;
        if (!top) {
          return {
            verifiedAnswer: `No wickets have been taken by bowlers yet in this match cycle (${currentInnings.battingTeamShort} ${currentInnings.runs}/${currentInnings.wickets} in ${formatOvers(currentInnings.legalBalls)} overs).`,
            facts: { bestBowler: null, wickets: 0 },
            ballRefs: [],
          };
        }

        const wicketBalls = await this.prisma.ball.findMany({
          where: {
            matchCycleId: cycleId,
            bowler: top.name,
            isWicket: true,
          },
          orderBy: { seq: 'desc' },
          take: 5,
        });

        const econ = calculateRunRate(top.runsConceded, top.legalBalls);
        const oversBowled = formatOvers(top.legalBalls);

        return {
          verifiedAnswer: `${top.name} leads the wicket column with ${top.wickets} wicket${top.wickets === 1 ? '' : 's'} for ${top.runsConceded} runs in ${oversBowled} overs (economy ${econ}).`,
          facts: {
            bestBowler: top.name,
            wickets: top.wickets,
            runsConceded: top.runsConceded,
            overs: oversBowled,
            economy: econ,
          },
          ballRefs: wicketBalls.reverse().map((b) => ({
            seq: b.seq,
            over: b.overLabel,
            label: b.label,
            outcome: b.outcome as DeliveryOutcome,
            summary: `${b.bowler} dismissed ${b.dismissedBatsman ?? b.batsman} (${b.wicketType ?? 'OUT'})`,
          })),
        };
      }

      case 'CURRENT_RUN_RATE': {
        const crr = calculateRunRate(currentInnings.runs, currentInnings.legalBalls);
        const oversStr = formatOvers(currentInnings.legalBalls);
        const remainingBalls = Math.max(0, oversPerInnings * 6 - currentInnings.legalBalls);
        const rrr = calculateRequiredRunRate(
          currentInnings.targetRuns,
          currentInnings.runs,
          remainingBalls,
        );

        const rrrText =
          rrr !== null && currentInnings.targetRuns !== null
            ? ` Required run rate is ${rrr} (target ${currentInnings.targetRuns}).`
            : '';

        return {
          verifiedAnswer: `${currentInnings.battingTeam} are scoring at a current run rate of ${crr} (${currentInnings.runs}/${currentInnings.wickets} in ${oversStr} overs, ${currentInnings.legalBalls} legal balls).${rrrText}`,
          facts: {
            battingTeam: currentInnings.battingTeam,
            runs: currentInnings.runs,
            wickets: currentInnings.wickets,
            legalBalls: currentInnings.legalBalls,
            overs: oversStr,
            currentRunRate: crr,
            requiredRunRate: rrr,
            target: currentInnings.targetRuns,
          },
          ballRefs: [],
        };
      }

      case 'BOUNDARIES': {
        const inningsFours = currentInnings.fours;
        const inningsSixes = currentInnings.sixes;
        const inningsTotal = inningsFours + inningsSixes;
        const cycleFours = allCycleInnings.reduce((sum, i) => sum + i.fours, 0);
        const cycleSixes = allCycleInnings.reduce((sum, i) => sum + i.sixes, 0);
        const cycleTotal = cycleFours + cycleSixes;

        const boundaryBalls = await this.prisma.ball.findMany({
          where: {
            inningsId: currentInnings.id,
            runsOffBat: { in: [4, 6] },
          },
          orderBy: { seq: 'desc' },
          take: 5,
        });

        const cycleExtra =
          allCycleInnings.length > 1
            ? ` Across the entire match cycle, ${cycleTotal} boundaries have been hit (${cycleFours} fours, ${cycleSixes} sixes).`
            : '';

        return {
          verifiedAnswer: `${inningsTotal} boundaries have been hit in Innings ${currentInnings.inningsNumber} (${inningsFours} fours and ${inningsSixes} sixes, worth ${inningsFours * 4 + inningsSixes * 6} runs).${cycleExtra}`,
          facts: {
            inningsFours,
            inningsSixes,
            inningsBoundaries: inningsTotal,
            boundaryRuns: inningsFours * 4 + inningsSixes * 6,
            cycleFours,
            cycleSixes,
            cycleBoundaries: cycleTotal,
          },
          ballRefs: boundaryBalls.reverse().map((b) => ({
            seq: b.seq,
            over: b.overLabel,
            label: b.label,
            outcome: b.outcome as DeliveryOutcome,
            summary: `${b.batsman} hit ${b.runsOffBat} off ${b.bowler}`,
          })),
        };
      }

      case 'LAST_OVER': {
        const completedOvers = Math.floor(currentInnings.legalBalls / 6);
        const targetOverIndex = completedOvers > 0 ? completedOvers - 1 : 0;

        const overBalls = await this.prisma.ball.findMany({
          where: {
            inningsId: currentInnings.id,
            overNumber: targetOverIndex,
          },
          orderBy: { seq: 'asc' },
        });

        if (overBalls.length === 0) {
          return {
            verifiedAnswer: `No deliveries have been bowled yet in Innings ${currentInnings.inningsNumber}.`,
            facts: { over: targetOverIndex + 1, deliveries: 0, runs: 0, wickets: 0 },
            ballRefs: [],
          };
        }

        const totalRuns = overBalls.reduce((sum, b) => sum + b.totalRuns, 0);
        const wickets = overBalls.filter((b) => b.isWicket).length;
        const extras = overBalls.reduce((sum, b) => sum + b.extras, 0);
        const bowler = overBalls[0]?.bowler ?? currentInnings.currentBowlerName;
        const sequence = overBalls.map((b) => b.label).join(', ');
        const overLabel1Indexed = targetOverIndex + 1;
        const statusWord = completedOvers > 0 ? 'last completed over' : 'current opening over';

        return {
          verifiedAnswer: `In the ${statusWord} (Over ${overLabel1Indexed}, bowled by ${bowler}), ${totalRuns} run${totalRuns === 1 ? '' : 's'} and ${wickets} wicket${wickets === 1 ? '' : 's'} came from ${overBalls.length} deliveries (${extras} extras): [${sequence}].`,
          facts: {
            over: overLabel1Indexed,
            bowler,
            runs: totalRuns,
            wickets,
            extras,
            deliveries: overBalls.length,
            sequence,
          },
          ballRefs: overBalls.map((b) => ({
            seq: b.seq,
            over: b.overLabel,
            label: b.label,
            outcome: b.outcome as DeliveryOutcome,
            summary: `${b.bowler} to ${b.batsman}: ${b.label}`,
          })),
        };
      }

      case 'RUNS_REQUIRED': {
        if (currentInnings.inningsNumber === 1 || currentInnings.targetRuns === null) {
          return {
            verifiedAnswer: `It is currently the 1st innings (${currentInnings.battingTeam} ${currentInnings.runs}/${currentInnings.wickets} in ${formatOvers(currentInnings.legalBalls)} overs), so no target has been set yet.`,
            facts: {
              innings: currentInnings.inningsNumber,
              target: null,
              requiredRuns: null,
              currentRuns: currentInnings.runs,
            },
            ballRefs: [],
          };
        }

        const requiredRuns = Math.max(0, currentInnings.targetRuns - currentInnings.runs);
        const remainingBalls = Math.max(0, oversPerInnings * 6 - currentInnings.legalBalls);
        const wicketsInHand = Math.max(0, 10 - currentInnings.wickets);
        const rrr = calculateRequiredRunRate(
          currentInnings.targetRuns,
          currentInnings.runs,
          remainingBalls,
        );

        if (requiredRuns === 0) {
          return {
            verifiedAnswer: `${currentInnings.battingTeam} have already reached the target of ${currentInnings.targetRuns} (${currentInnings.runs}/${currentInnings.wickets}).`,
            facts: {
              target: currentInnings.targetRuns,
              requiredRuns: 0,
              remainingBalls,
              wicketsInHand,
              requiredRunRate: 0,
            },
            ballRefs: [],
          };
        }

        return {
          verifiedAnswer: `${currentInnings.battingTeam} need ${requiredRuns} more run${requiredRuns === 1 ? '' : 's'} from ${remainingBalls} legal ball${remainingBalls === 1 ? '' : 's'} to reach the target of ${currentInnings.targetRuns} (${wicketsInHand} wicket${wicketsInHand === 1 ? '' : 's'} in hand, RRR ${rrr ?? 'N/A'}).`,
          facts: {
            battingTeam: currentInnings.battingTeam,
            target: currentInnings.targetRuns,
            requiredRuns,
            remainingBalls,
            wicketsInHand,
            requiredRunRate: rrr,
          },
          ballRefs: [],
        };
      }

      case 'HIGHEST_STRIKE_RATE': {
        const eligibleCurrent = currentBatters
          .filter((b) => b.balls > 0)
          .map((b) => ({
            ...b,
            strikeRate: Math.round(((b.runs / b.balls) * 100) * 100) / 100,
          }))
          .sort((a, b) => b.strikeRate - a.strikeRate || b.runs - a.runs);

        const leader = eligibleCurrent[0] ?? null;
        if (!leader) {
          return {
            verifiedAnswer: `No batter has faced a ball yet in Innings ${currentInnings.inningsNumber}.`,
            facts: { batter: null, strikeRate: 0, runs: 0, balls: 0 },
            ballRefs: [],
          };
        }

        return {
          verifiedAnswer: `${leader.name} has the highest strike rate in Innings ${currentInnings.inningsNumber} at ${leader.strikeRate} (${leader.runs} runs off ${leader.balls} balls, ${leader.fours} fours, ${leader.sixes} sixes).`,
          facts: {
            batter: leader.name,
            strikeRate: leader.strikeRate,
            runs: leader.runs,
            balls: leader.balls,
            fours: leader.fours,
            sixes: leader.sixes,
          },
          ballRefs: [],
        };
      }

      case 'MATCH_STATUS': {
        const oversStr = formatOvers(currentInnings.legalBalls);
        const crr = calculateRunRate(currentInnings.runs, currentInnings.legalBalls);
        const targetPart =
          currentInnings.targetRuns !== null
            ? ` Chasing ${currentInnings.targetRuns} (need ${Math.max(0, currentInnings.targetRuns - currentInnings.runs)} runs).`
            : '';

        return {
          verifiedAnswer: `${currentInnings.battingTeam} are ${currentInnings.runs}/${currentInnings.wickets} after ${oversStr} overs (CRR ${crr}, ${currentInnings.extras} extras) in Innings ${currentInnings.inningsNumber}. At the crease: ${currentInnings.strikerName}* and ${currentInnings.nonStrikerName}; bowling: ${currentInnings.currentBowlerName}.${targetPart}`,
          facts: {
            battingTeam: currentInnings.battingTeam,
            runs: currentInnings.runs,
            wickets: currentInnings.wickets,
            overs: oversStr,
            runRate: crr,
            extras: currentInnings.extras,
            striker: currentInnings.strikerName,
            nonStriker: currentInnings.nonStrikerName,
            bowler: currentInnings.currentBowlerName,
            target: currentInnings.targetRuns,
          },
          ballRefs: [],
        };
      }
    }
  }
}
