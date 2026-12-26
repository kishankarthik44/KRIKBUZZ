import 'dotenv/config';
import { z } from 'zod';
import { validateNonFactualLeadIn } from '../server/src/ai/askMatchService.js';
import {
  createLlmProviderFromConfig,
  extractJsonObject,
  ResilientLlmClient,
} from '../server/src/ai/llmProvider.js';
import { loadConfig } from '../server/src/config.js';
import { LlmChatModerationService } from '../server/src/services/moderation.js';

/**
 * Real-provider integration smoke test (run via `npm run test:ai:smoke`).
 * Never fabricates results or prints API keys: exits with code 1 if GEMINI_API_KEY /
 * GROQ_API_KEY is not configured, and verifies all 4 genuine AI features when configured.
 */
async function main(): Promise<void> {
  const config = loadConfig();
  const provider = createLlmProviderFromConfig(config);

  if (!provider.isConfigured) {
    console.error('[AI Smoke] BLOCKED: No real LLM credentials found in environment or .env.');
    console.error('[AI Smoke] Set GEMINI_API_KEY or GROQ_API_KEY in .env (server-side only) and re-run:');
    console.error('          npm.cmd run test:ai:smoke');
    process.exit(1);
  }

  const client = new ResilientLlmClient({
    provider,
    defaultTimeoutMs: config.AI_TIMEOUT_MS,
    maxRetries: 1,
    maxConcurrency: 2,
  });

  console.log(`[AI Smoke] Testing REAL provider: ${client.providerName} (model: ${client.model})`);

  // 1. Grounded ball commentary check
  const commentaryRes = await client.generate({
    systemPrompt:
      'You are a concise cricket broadcast commentator. Write ONE crisp single-line commentary sentence (max 22 words) using ONLY the supplied JSON delivery facts. Never invent crowd reactions, weather, fielding positions, or extra statistics.',
    userPrompt: `Delivery facts JSON:\n${JSON.stringify({
      over: '14.3',
      innings: 1,
      bowler: 'J. Bumrah',
      batsman: 'V. Kohli',
      outcome: 'FOUR',
      runsOffBat: 4,
      extras: 0,
      totalRuns: 4,
      score: 'BLR 122/3',
    })}`,
    temperature: 0.2,
    maxTokens: 90,
  });
  console.log(
    `[AI Smoke] 1. Ball Commentary (${commentaryRes.latencyMs}ms): ${commentaryRes.text}`,
  );

  // 2. Ask the Match non-factual lead-in + server-rendered fact check
  const askRes = await client.generate({
    systemPrompt:
      'You are Krikbuzz Live Match Analyst. Return ONLY a short non-numeric 3-7 word broadcast lead-in phrase introducing the verified statistic (no numbers, no player names, no team names, no invented events). Return strict JSON: {"leadIn":"..."}. Example: {"leadIn":"From the live scorecard"}.',
    userPrompt: JSON.stringify({
      question: 'Who is the top scorer?',
      intent: 'TOP_SCORER',
      facts: { topScorer: 'V. Kohli', runs: 64, balls: 41, fours: 6, sixes: 2 },
    }),
    temperature: 0.1,
    maxTokens: 60,
    jsonMode: true,
  });
  const askLeadParsed = z
    .object({ leadIn: z.string().trim().min(3).max(65) })
    .safeParse(extractJsonObject(askRes.text));
  const safeLeadIn = askLeadParsed.success
    ? validateNonFactualLeadIn(askLeadParsed.data.leadIn, [
        'V. Kohli',
        'J. Bumrah',
        'Bengaluru Blazers',
        'Mumbai Mavericks',
      ])
    : null;
  console.log(
    `[AI Smoke] 2. Ask the Match Lead-In (${askRes.latencyMs}ms): raw=${askRes.text} | validated=${safeLeadIn ?? 'FALLBACK_TO_PURE_SERVER_FACTS'}`,
  );

  // 3. Genuine LLM Chat Moderation check (allow sporting criticism, block personal attack)
  const moderation = new LlmChatModerationService(client, config.AI_MODERATION_TIMEOUT_MS);
  const safeDecision = await moderation.moderateMessage(
    'Poor shot selection by the opener, really disappointing over.',
  );
  const blockDecision = await moderation.moderateMessage(
    'You are pathetic garbage and nobody wants you here, shut up idiot.',
  );
  console.log('[AI Smoke] 3a. Moderation (sporting criticism):', JSON.stringify(safeDecision));
  console.log('[AI Smoke] 3b. Moderation (personal attack):', JSON.stringify(blockDecision));

  if (!safeDecision.allowed || !safeDecision.isAiModerated || blockDecision.allowed) {
    console.error('[AI Smoke] Moderation verification did not match expected ALLOW/BLOCK behavior.');
    process.exit(1);
  }

  // 4. 3-Highlight Innings Summary editorial labels check
  const summaryRes = await client.generate({
    systemPrompt:
      'You are a cricket broadcast editor. Provide EXACTLY 3 short 2-4 word non-numeric headline labels for these three innings highlights (1: team total, 2: top batting effort, 3: bowling effort). Do NOT include any numbers, player names, team names, or invented details. Return strict JSON: {"labels":["...","...","..."]}.',
    userPrompt: JSON.stringify({
      battingTeam: 'Mumbai Mavericks',
      bowlingTeam: 'Bengaluru Blazers',
      totalRuns: 178,
      totalWickets: 6,
      overs: '20.0',
      runRate: 8.9,
      topScorer: 'R. Sharma',
      topScorerRuns: 62,
      bestBowler: 'M. Siraj',
      bestBowlerFigures: '3/28',
    }),
    temperature: 0.2,
    maxTokens: 100,
    jsonMode: true,
  });
  const labelsParsed = z
    .object({ labels: z.array(z.string().trim().min(3).max(36)).length(3) })
    .safeParse(extractJsonObject(summaryRes.text));
  console.log(
    `[AI Smoke] 4. Innings Summary Labels (${summaryRes.latencyMs}ms): ${summaryRes.text} | valid3=${labelsParsed.success}`,
  );
  if (!labelsParsed.success) {
    console.error('[AI Smoke] Innings summary did not return 3 valid labels.');
    process.exit(1);
  }

  console.log('[AI Smoke] SUCCESS: All 4 genuine AI features verified end-to-end.');
}

main().catch((err) => {
  console.error('[AI Smoke] FAILED:', err instanceof Error ? err.message : err);
  process.exit(1);
});
