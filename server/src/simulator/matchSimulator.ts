import {
  getMatchForSimulation,
  recordBall,
  resetCompletedDemoMatch,
} from '../services/matchService.js';
import type { DeliveryInput } from '../services/scoringService.js';

const DEFAULT_TICK_INTERVAL_MS = 2500;

const BATTERS = [
  'R. Sharma',
  'S. Gill',
  'V. Kohli',
  'S. Yadav',
  'H. Pandya',
  'R. Jadeja',
];

const BOWLERS = [
  'M. Starc',
  'P. Cummins',
  'J. Hazlewood',
  'A. Zampa',
  'M. Marsh',
];

export class NonDemoMatchError extends Error {
  constructor(matchId: string) {
    super(`Only demo matches can be simulated: ${matchId}`);
    this.name = 'NonDemoMatchError';
  }
}

export interface MatchSimulatorOptions {
  tickIntervalMs?: number;
}

function pickRandom<T>(items: readonly T[]): T {
  return items[Math.floor(Math.random() * items.length)]!;
}

export function generateDemoDelivery(): DeliveryInput {
  const batter = pickRandom(BATTERS);
  const bowler = pickRandom(BOWLERS);
  const roll = Math.random();

  if (roll < 0.28) {
    return {
      batter,
      bowler,
      extraType: 'NONE',
      batterRuns: 0,
      summary: `Dot ball, ${bowler} keeps it tight to ${batter}.`,
    };
  }
  if (roll < 0.56) {
    return {
      batter,
      bowler,
      extraType: 'NONE',
      batterRuns: 1,
      summary: `${batter} nudges it into the gap for a quick single.`,
    };
  }
  if (roll < 0.7) {
    return {
      batter,
      bowler,
      extraType: 'NONE',
      batterRuns: 2,
      summary: `Good running between the wickets! Two runs for ${batter}.`,
    };
  }
  if (roll < 0.84) {
    return {
      batter,
      bowler,
      extraType: 'NONE',
      batterRuns: 4,
      summary: `FOUR! ${batter} punches ${bowler} through the covers.`,
    };
  }
  if (roll < 0.91) {
    return {
      batter,
      bowler,
      extraType: 'NONE',
      batterRuns: 6,
      summary: `SIX! ${batter} launches ${bowler} high over long-on!`,
    };
  }
  if (roll < 0.94) {
    return {
      batter,
      bowler,
      extraType: 'WIDE',
      batterRuns: 0,
      extraRuns: 0,
      summary: `Wide ball signaled down the leg side by ${bowler}.`,
    };
  }
  if (roll < 0.96) {
    return {
      batter,
      bowler,
      extraType: 'NO_BALL',
      batterRuns: 1,
      summary: `No-ball! ${bowler} oversteps, ${batter} takes a single.`,
    };
  }
  if (roll < 0.975) {
    return {
      batter,
      bowler,
      extraType: 'LEG_BYE',
      batterRuns: 0,
      extraRuns: 1,
      summary: `Off the pads for a leg-bye.`,
    };
  }

  return {
    batter,
    bowler,
    extraType: 'NONE',
    batterRuns: 0,
    wicket: {
      isWicket: true,
      kind: pickRandom(['BOWLED', 'CAUGHT', 'LBW'] as const),
      playerOut: batter,
    },
    summary: `WICKET! ${bowler} removes ${batter}!`,
  };
}

export class MatchSimulator {
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private readonly inFlightPromises = new Map<string, Promise<void>>();
  private readonly tickIntervalMs: number;
  private shuttingDown = false;

  constructor(options: MatchSimulatorOptions = {}) {
    this.tickIntervalMs = options.tickIntervalMs ?? DEFAULT_TICK_INTERVAL_MS;
  }

  isRunning(matchId: string): boolean {
    return this.timers.has(matchId);
  }

  async start(matchId: string): Promise<'started' | 'already_running'> {
    if (this.shuttingDown) {
      throw new Error('Simulator is shutting down');
    }

    const match = await getMatchForSimulation(matchId);
    if (!match.isDemo) {
      throw new NonDemoMatchError(matchId);
    }

    if (this.timers.has(match.matchId)) {
      return 'already_running';
    }

    const timer = setInterval(() => {
      void this.runTick(match.matchId);
    }, this.tickIntervalMs);

    this.timers.set(match.matchId, timer);
    return 'started';
  }

  stop(matchId: string): boolean {
    const timer = this.timers.get(matchId);
    if (!timer) {
      return false;
    }
    clearInterval(timer);
    this.timers.delete(matchId);
    return true;
  }

  async stopAll(): Promise<void> {
    this.shuttingDown = true;

    for (const [matchId, timer] of this.timers.entries()) {
      clearInterval(timer);
      this.timers.delete(matchId);
    }

    await Promise.allSettled(Array.from(this.inFlightPromises.values()));
  }

  private async runTick(matchId: string): Promise<void> {
    if (this.shuttingDown || !this.timers.has(matchId) || this.inFlightPromises.has(matchId)) {
      return;
    }

    const tickPromise = (async () => {
      try {
        const match = await getMatchForSimulation(matchId);
        if (!match.isDemo) {
          this.stop(matchId);
          return;
        }

        if (this.shuttingDown || !this.timers.has(matchId)) {
          return;
        }

        if (match.status === 'COMPLETED') {
          await resetCompletedDemoMatch(matchId);
        }

        if (this.shuttingDown || !this.timers.has(matchId)) {
          return;
        }

        const delivery = generateDemoDelivery();
        await recordBall(matchId, delivery);
      } catch (error) {
        console.error(
          `Simulator tick failed for match ${matchId}:`,
          error instanceof Error ? error.message : 'Unknown error',
        );
      }
    })();

    this.inFlightPromises.set(matchId, tickPromise);
    try {
      await tickPromise;
    } finally {
      this.inFlightPromises.delete(matchId);
    }
  }
}

export const matchSimulator = new MatchSimulator();
