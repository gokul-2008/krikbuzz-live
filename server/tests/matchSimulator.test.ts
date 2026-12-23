import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Match } from '../src/models/Match.js';
import * as matchService from '../src/services/matchService.js';
import { deliveryInputSchema } from '../src/services/scoringService.js';
import {
  generateDemoDelivery,
  MatchSimulator,
  NonDemoMatchError,
} from '../src/simulator/matchSimulator.js';

function createDemoMatchInfo(overrides?: Partial<matchService.SimulationMatchInfo>): matchService.SimulationMatchInfo {
  return {
    matchId: 'demo',
    isDemo: true,
    status: 'LIVE',
    teams: {
      teamA: { name: 'India', shortName: 'IND' },
      teamB: { name: 'Australia', shortName: 'AUS' },
    },
    ...overrides,
  };
}

describe('MatchSimulator and demo match initialization', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('ensureDemoMatch uses atomic $setOnInsert upsert without overwriting existing data', async () => {
    const leanMock = vi.fn().mockResolvedValue({ matchId: 'demo', lastSeq: 42 });
    const findOneAndUpdateSpy = vi
      .spyOn(Match, 'findOneAndUpdate')
      .mockReturnValue({ lean: leanMock } as never);

    await matchService.ensureDemoMatch();
    await matchService.ensureDemoMatch();

    expect(findOneAndUpdateSpy).toHaveBeenCalledTimes(2);
    const [filter, update, options] = findOneAndUpdateSpy.mock.calls[0]!;
    expect(filter).toEqual({ matchId: 'demo' });
    expect(update).toHaveProperty('$setOnInsert');
    expect((update as { $setOnInsert: { isDemo: boolean; lastSeq: number } }).$setOnInsert.isDemo).toBe(true);
    expect((update as { $setOnInsert: { lastSeq: number } }).$setOnInsert.lastSeq).toBe(0);
    expect(options).toEqual({ upsert: true, returnDocument: 'after' });
  });

  it('generates valid cricket deliveries accepted by deliveryInputSchema', () => {
    for (let i = 0; i < 50; i++) {
      const delivery = generateDemoDelivery();
      expect(() => deliveryInputSchema.parse(delivery)).not.toThrow();
    }
  });

  it('prevents duplicate simulator starts and triggers at least one tick within 3 seconds', async () => {
    vi.spyOn(matchService, 'getMatchForSimulation').mockResolvedValue(createDemoMatchInfo());
    const recordBallSpy = vi.spyOn(matchService, 'recordBall').mockResolvedValue({} as never);

    const sim = new MatchSimulator({ tickIntervalMs: 2500 });
    expect(await sim.start('demo')).toBe('started');
    expect(await sim.start('demo')).toBe('already_running');
    expect(sim.isRunning('demo')).toBe(true);

    await vi.advanceTimersByTimeAsync(2500);
    expect(recordBallSpy).toHaveBeenCalledTimes(1);
    expect(recordBallSpy).toHaveBeenCalledWith('demo', expect.any(Object));

    await sim.stopAll();
  });

  it('rejects starting simulator for non-demo matches', async () => {
    vi.spyOn(matchService, 'getMatchForSimulation').mockResolvedValue(
      createDemoMatchInfo({ matchId: 'real-1', isDemo: false }),
    );

    const sim = new MatchSimulator();
    await expect(sim.start('real-1')).rejects.toBeInstanceOf(NonDemoMatchError);
    expect(sim.isRunning('real-1')).toBe(false);
  });

  it('prevents overlapping ticks when recordBall is still in flight', async () => {
    vi.spyOn(matchService, 'getMatchForSimulation').mockResolvedValue(createDemoMatchInfo());

    let releaseFirstBall!: () => void;
    const firstBallGate = new Promise<void>((resolve) => {
      releaseFirstBall = resolve;
    });

    const recordBallSpy = vi
      .spyOn(matchService, 'recordBall')
      .mockImplementationOnce(async () => {
        await firstBallGate;
        return {} as never;
      })
      .mockResolvedValue({} as never);

    const sim = new MatchSimulator({ tickIntervalMs: 2500 });
    await sim.start('demo');

    // First tick starts at 2500ms and blocks
    await vi.advanceTimersByTimeAsync(2500);
    expect(recordBallSpy).toHaveBeenCalledTimes(1);

    // Second interval at 5000ms must skip because first tick is still in flight
    await vi.advanceTimersByTimeAsync(2500);
    expect(recordBallSpy).toHaveBeenCalledTimes(1);

    releaseFirstBall();
    await vi.advanceTimersByTimeAsync(2500);
    expect(recordBallSpy).toHaveBeenCalledTimes(2);

    await sim.stopAll();
  });

  it('rolls over COMPLETED demo match while preserving lastSeq and continues recording', async () => {
    vi.spyOn(Match, 'findOne').mockReturnValue({
      select: () => ({
        lean: async () => createDemoMatchInfo({ status: 'COMPLETED' }),
      }),
    } as never);

    const findOneAndUpdateSpy = vi
      .spyOn(Match, 'findOneAndUpdate')
      .mockReturnValue({ lean: vi.fn().mockResolvedValue({ matchId: 'demo', lastSeq: 120 }) } as never);
    const recordBallSpy = vi.spyOn(matchService, 'recordBall').mockResolvedValue({} as never);

    const sim = new MatchSimulator({ tickIntervalMs: 2500 });
    await sim.start('demo');

    await vi.advanceTimersByTimeAsync(2500);

    expect(findOneAndUpdateSpy).toHaveBeenCalledTimes(1);
    const [, update] = findOneAndUpdateSpy.mock.calls[0]!;
    const setPayload = (update as { $set: Record<string, unknown> }).$set;
    expect(setPayload.status).toBe('LIVE');
    expect(setPayload.currentInnings).toBe(1);
    expect(setPayload.lastSeq).toBeUndefined(); // lastSeq is never reset
    expect(recordBallSpy).toHaveBeenCalledTimes(1);

    await sim.stopAll();
  });

  it('survives transient tick errors without stopping the simulator loop', async () => {
    vi.spyOn(matchService, 'getMatchForSimulation').mockResolvedValue(createDemoMatchInfo());
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const recordBallSpy = vi
      .spyOn(matchService, 'recordBall')
      .mockRejectedValueOnce(new Error('Transient transaction conflict'))
      .mockResolvedValue({} as never);

    const sim = new MatchSimulator({ tickIntervalMs: 2500 });
    await sim.start('demo');

    await vi.advanceTimersByTimeAsync(2500);
    expect(recordBallSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy).toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(2500);
    expect(recordBallSpy).toHaveBeenCalledTimes(2);

    await sim.stopAll();
  });

  it('waits for in-flight ticks on stopAll and performs no new DB work after shutdown', async () => {
    const getMatchSpy = vi
      .spyOn(matchService, 'getMatchForSimulation')
      .mockResolvedValue(createDemoMatchInfo());

    let releaseTick!: () => void;
    const tickGate = new Promise<void>((resolve) => {
      releaseTick = resolve;
    });
    const recordBallSpy = vi.spyOn(matchService, 'recordBall').mockImplementationOnce(async () => {
      await tickGate;
      return {} as never;
    });

    const sim = new MatchSimulator({ tickIntervalMs: 2500 });
    await sim.start('demo');
    await vi.advanceTimersByTimeAsync(2500);
    expect(recordBallSpy).toHaveBeenCalledTimes(1);

    let stopCompleted = false;
    const stopPromise = sim.stopAll().then(() => {
      stopCompleted = true;
    });

    await Promise.resolve();
    expect(stopCompleted).toBe(false);

    releaseTick();
    await stopPromise;
    expect(stopCompleted).toBe(true);
    expect(sim.isRunning('demo')).toBe(false);

    const callsBefore = getMatchSpy.mock.calls.length;
    await vi.advanceTimersByTimeAsync(10000);
    expect(getMatchSpy.mock.calls.length).toBe(callsBefore);
    expect(recordBallSpy).toHaveBeenCalledTimes(1);
  });
});
