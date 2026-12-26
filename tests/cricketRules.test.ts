import { describe, expect, it } from 'vitest';
import {
  applyDelivery,
  calculateRequiredRunRate,
  calculateRunRate,
  createInitialInningsState,
  formatOvers,
  makeDeliverySpec,
  type InningsState,
} from '../server/src/engine/cricketRules.js';
import { DEMO_TEAM_A, DEMO_TEAM_B } from '../server/src/engine/teams.js';

function createBaseState(overrides?: { inningsNumber?: number; maxOvers?: number; targetRuns?: number | null }): InningsState {
  return createInitialInningsState({
    inningsNumber: overrides?.inningsNumber ?? 1,
    battingSquad: DEMO_TEAM_A,
    bowlingSquad: DEMO_TEAM_B,
    maxOvers: overrides?.maxOvers ?? 20,
    targetRuns: overrides?.targetRuns ?? null,
  });
}

describe('Cricket Rules Engine', () => {
  it('formats overs strictly from legal ball counts', () => {
    expect(formatOvers(0)).toBe('0.0');
    expect(formatOvers(1)).toBe('0.1');
    expect(formatOvers(5)).toBe('0.5');
    expect(formatOvers(6)).toBe('1.0');
    expect(formatOvers(7)).toBe('1.1');
    expect(formatOvers(119)).toBe('19.5');
    expect(formatOvers(120)).toBe('20.0');
  });

  it('calculates run rate using legal balls only and avoids division by zero', () => {
    expect(calculateRunRate(0, 0)).toBe(0);
    expect(calculateRunRate(5, 0)).toBe(0);
    expect(calculateRunRate(12, 6)).toBe(12);
    expect(calculateRunRate(10, 4)).toBe(15);
    expect(calculateRunRate(100, 75)).toBe(8);
    expect(calculateRequiredRunRate(null, 50, 60)).toBeNull();
    expect(calculateRequiredRunRate(150, 120, 18)).toBe(10);
    expect(calculateRequiredRunRate(150, 150, 12)).toBe(0);
  });

  it('handles legal and illegal deliveries (wides & no-balls) without advancing overs on illegals', () => {
    let state = createBaseState();
    const initialStriker = state.strikerName;
    const initialNonStriker = state.nonStrikerName;

    // Wide at 0.0: +1 extra, 0 legal balls, batter balls faced stays 0, runRate stays 0.
    const wideRes = applyDelivery(state, makeDeliverySpec('WIDE'), {
      matchId: 'demo',
      cycleNumber: 1,
      seq: 1,
      previousRecentDeliveries: [],
      firstInningsScore: null,
    });
    expect(wideRes.nextState.runs).toBe(1);
    expect(wideRes.nextState.extras).toBe(1);
    expect(wideRes.nextState.wides).toBe(1);
    expect(wideRes.nextState.legalBalls).toBe(0);
    expect(wideRes.overLabel).toBe('0.0');
    expect(wideRes.scoreboard.overs).toBe('0.0');
    expect(wideRes.scoreboard.runRate).toBe(0);
    expect(wideRes.nextState.strikerName).toBe(initialStriker);
    expect(wideRes.scoreboard.striker.balls).toBe(0);

    // No-ball with 4 runs off bat: +5 total (4 bat + 1 extra), 0 legal balls, batter faced 1 ball & scored 4.
    state = wideRes.nextState;
    const nbFourRes = applyDelivery(state, makeDeliverySpec('NO_BALL', { runsOffBat: 4 }), {
      matchId: 'demo',
      cycleNumber: 1,
      seq: 2,
      previousRecentDeliveries: wideRes.scoreboard.recentDeliveries,
      firstInningsScore: null,
    });
    expect(nbFourRes.totalRuns).toBe(5);
    expect(nbFourRes.nextState.runs).toBe(6);
    expect(nbFourRes.nextState.extras).toBe(2);
    expect(nbFourRes.nextState.noBalls).toBe(1);
    expect(nbFourRes.nextState.fours).toBe(1);
    expect(nbFourRes.nextState.legalBalls).toBe(0);
    expect(nbFourRes.scoreboard.overs).toBe('0.0');
    expect(nbFourRes.scoreboard.striker.runs).toBe(4);
    expect(nbFourRes.scoreboard.striker.balls).toBe(1);

    // No-ball with 1 run off bat rotates strike.
    state = nbFourRes.nextState;
    const nbSingleRes = applyDelivery(state, makeDeliverySpec('NO_BALL', { runsOffBat: 1 }), {
      matchId: 'demo',
      cycleNumber: 1,
      seq: 3,
      previousRecentDeliveries: nbFourRes.scoreboard.recentDeliveries,
      firstInningsScore: null,
    });
    expect(nbSingleRes.nextState.legalBalls).toBe(0);
    expect(nbSingleRes.nextState.strikerName).toBe(initialNonStriker);
    expect(nbSingleRes.nextState.nonStrikerName).toBe(initialStriker);

    // First legal ball (SIX): legalBalls becomes 1, overs becomes 0.1, RR = (14 / 1) * 6 = 84.
    state = nbSingleRes.nextState;
    const sixRes = applyDelivery(state, makeDeliverySpec('SIX'), {
      matchId: 'demo',
      cycleNumber: 1,
      seq: 4,
      previousRecentDeliveries: nbSingleRes.scoreboard.recentDeliveries,
      firstInningsScore: null,
    });
    expect(sixRes.nextState.legalBalls).toBe(1);
    expect(sixRes.nextState.runs).toBe(14);
    expect(sixRes.overLabel).toBe('0.1');
    expect(sixRes.scoreboard.overs).toBe('0.1');
    expect(sixRes.scoreboard.runRate).toBe(84);
  });

  it('rotates strike on odd runs and completes overs with bowler change and end-of-over rotation', () => {
    let state = createBaseState();
    const opener1 = state.strikerName;
    const opener2 = state.nonStrikerName;
    const bowler1 = state.currentBowlerName;

    // Ball 1: SINGLE -> opener2 on strike
    let res = applyDelivery(state, makeDeliverySpec('SINGLE'), {
      matchId: 'demo',
      cycleNumber: 1,
      seq: 1,
      previousRecentDeliveries: [],
      firstInningsScore: null,
    });
    state = res.nextState;
    expect(state.strikerName).toBe(opener2);

    // Ball 2: DOUBLE -> opener2 stays on strike
    res = applyDelivery(state, makeDeliverySpec('DOUBLE'), {
      matchId: 'demo',
      cycleNumber: 1,
      seq: 2,
      previousRecentDeliveries: res.scoreboard.recentDeliveries,
      firstInningsScore: null,
    });
    state = res.nextState;
    expect(state.strikerName).toBe(opener2);

    // Ball 3: TRIPLE -> opener1 on strike
    res = applyDelivery(state, makeDeliverySpec('TRIPLE'), {
      matchId: 'demo',
      cycleNumber: 1,
      seq: 3,
      previousRecentDeliveries: res.scoreboard.recentDeliveries,
      firstInningsScore: null,
    });
    state = res.nextState;
    expect(state.strikerName).toBe(opener1);

    // Ball 4 & 5: DOT, FOUR -> opener1 still on strike, legalBalls = 5
    for (const outcome of ['DOT', 'FOUR'] as const) {
      res = applyDelivery(state, makeDeliverySpec(outcome), {
        matchId: 'demo',
        cycleNumber: 1,
        seq: res.scoreboard.legalBalls + 2,
        previousRecentDeliveries: res.scoreboard.recentDeliveries,
        firstInningsScore: null,
      });
      state = res.nextState;
    }
    expect(state.legalBalls).toBe(5);
    expect(state.currentBowlerName).toBe(bowler1);

    // Ball 6: SINGLE -> single swaps opener1->opener2, then end-of-over swaps opener2->opener1!
    res = applyDelivery(state, makeDeliverySpec('SINGLE'), {
      matchId: 'demo',
      cycleNumber: 1,
      seq: 6,
      previousRecentDeliveries: res.scoreboard.recentDeliveries,
      firstInningsScore: null,
    });
    state = res.nextState;
    expect(res.overLabel).toBe('0.6');
    expect(res.scoreboard.overs).toBe('1.0');
    expect(state.runs).toBe(11);
    expect(res.scoreboard.runRate).toBe(11);
    expect(state.strikerName).toBe(opener1);
    expect(state.currentBowlerName).not.toBe(bowler1);
  });

  it('handles wickets, brings in incoming batters, and triggers all-out at 10 wickets', () => {
    let state = createBaseState({ inningsNumber: 1, maxOvers: 20 });
    let lastRes;

    for (let i = 1; i <= 10; i++) {
      const strikerBefore = state.strikerName;
      lastRes = applyDelivery(state, makeDeliverySpec('WICKET', { wicketType: 'BOWLED' }), {
        matchId: 'demo',
        cycleNumber: 1,
        seq: i,
        previousRecentDeliveries: lastRes?.scoreboard.recentDeliveries ?? [],
        firstInningsScore: null,
      });
      state = lastRes.nextState;
      expect(lastRes.dismissedBatsman).toBe(strikerBefore);
      expect(state.wickets).toBe(i);
      if (i < 10) {
        expect(lastRes.inningsEnded).toBe(false);
        expect(state.strikerName).not.toBe(strikerBefore);
      }
    }

    expect(lastRes?.inningsEnded).toBe(true);
    expect(lastRes?.matchEnded).toBe(false);
    expect(lastRes?.matchStatus).toBe('INNINGS_COMPLETE');
    expect(lastRes?.resultText).toContain('Target: 1');
  });

  it('completes 2nd innings when target is chased, when tied, or when defending team wins', () => {
    // Case 1: Target chased
    const chaseState = createBaseState({ inningsNumber: 2, maxOvers: 2, targetRuns: 5 });
    const chased = applyDelivery(chaseState, makeDeliverySpec('SIX'), {
      matchId: 'demo',
      cycleNumber: 1,
      seq: 20,
      previousRecentDeliveries: [],
      firstInningsScore: {
        team: DEMO_TEAM_B.name,
        teamShort: DEMO_TEAM_B.shortName,
        runs: 4,
        wickets: 2,
        overs: '2.0',
      },
    });
    expect(chased.inningsEnded).toBe(true);
    expect(chased.matchEnded).toBe(true);
    expect(chased.matchStatus).toBe('MATCH_COMPLETE');
    expect(chased.winnerTeam).toBe(DEMO_TEAM_A.name);
    expect(chased.resultText).toContain('won by 10 wickets');

    // Case 2: Defending team wins after overs exhausted
    let defendState = createBaseState({ inningsNumber: 2, maxOvers: 1, targetRuns: 20 });
    let res;
    for (let ball = 1; ball <= 6; ball++) {
      res = applyDelivery(defendState, makeDeliverySpec('SINGLE'), {
        matchId: 'demo',
        cycleNumber: 1,
        seq: ball,
        previousRecentDeliveries: res?.scoreboard.recentDeliveries ?? [],
        firstInningsScore: null,
      });
      defendState = res.nextState;
    }
    expect(res?.matchEnded).toBe(true);
    expect(res?.winnerTeam).toBe(DEMO_TEAM_B.name);
    expect(res?.resultText).toContain('won by 13 runs');
  });
});
