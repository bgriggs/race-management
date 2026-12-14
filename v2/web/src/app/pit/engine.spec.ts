import { describe, expect, it } from 'vitest';

import { computeStrategy, greenMinutes } from './engine';
import { Car, CarInput, FlagPeriod, Race } from './models';

const MIN = 60_000;
const race: Race = { id: 'r', name: 'Test', startsAt: 0, durationMinutes: 480 };
const car: Car = {
  id: 'c',
  number: '1',
  name: '',
  driverIds: [],
  fuel: {
    tankCapacityGal: 10,
    baselineRangeMinutes: 100,
    reserveMinutes: 0,
    sources: [{ kind: 'time', enabled: true, adjustmentFactor: 1 }],
    cautionRangeFactor: { yellow: 1.5, code35: 1.5, code60: 1.5 },
    telemetryStaleSeconds: 60,
    assumeDriverChangeAfterSeconds: null,
  },
};
const input = (over: Partial<CarInput> = {}): CarInput => ({
  car,
  drivers: [],
  stints: [],
  stops: [],
  telemetry: { receivedAt: null, usedSinceFillGal: {}, levelGal: null },
  timing: { avgLapSeconds: 120 },
  plan: { plannedPitAt: null, rangeOverride: null },
  ...over,
});

describe('greenMinutes', () => {
  it('ignores red and discounts caution', () => {
    const flags: FlagPeriod[] = [
      { flag: 'red', start: 10 * MIN, end: 20 * MIN, source: 'manual' },
      { flag: 'yellow', start: 30 * MIN, end: 45 * MIN, source: 'manual' },
    ];
    // 60 real minutes: 10 red count 0, 15 yellow count 10, 35 green count 35.
    expect(greenMinutes(0, 60 * MIN, flags, car.fuel)).toBeCloseTo(45);
  });
});

describe('computeStrategy', () => {
  it('projects range on time alone', () => {
    const s = computeStrategy(input(), race, [], 40 * MIN, 6);
    expect(s.active.source).toBe('time');
    expect(s.active.minutes.expected).toBeCloseTo(60);
    expect(s.active.laps?.expected).toBe(30);
    // Pit by the low estimate (54 min left, no reserve in this test car); stretch to the expected.
    expect(s.pitBy).toBe(94 * MIN);
    expect(s.stretchTo).toBe(100 * MIN);
    // 440 min left: stop at the low estimate (54 min), then every 100 min.
    expect(s.projectedStops.map((p) => p.at / MIN)).toEqual([94, 194, 294, 394]);
  });

  it('ends with a splash when a full tank is not needed', () => {
    const now = 400 * MIN;
    const plan = { plannedPitAt: null, rangeOverride: { minutes: 30, setAt: now } };
    const s = computeStrategy(input({ plan }), race, [], now, 6);
    // Stop at 428.5, 51.5 min to go: 5.15 gal, rounded up to 5.5, one jug.
    expect(s.projectedStops).toHaveLength(1);
    expect(s.projectedStops[0]).toMatchObject({ gallons: 5.5, toFull: false });
    expect(s.projectedStops[0].jugs).toBe(1);
  });

  it('counts a partial fill', () => {
    const stops = [
      {
        id: 'p',
        carId: 'c',
        pitIn: 80 * MIN,
        pitOut: 80 * MIN,
        fuel: { gallons: 3, filledToFull: false },
        source: 'manual' as const,
      },
    ];
    const s = computeStrategy(input({ stops }), race, [], 80 * MIN, 6);
    // 2 gal left at the stop, plus 3.
    expect(s.active.remainingGal).toBeCloseTo(5);
    expect(s.active.minutes.expected).toBeCloseTo(50);
  });

  it('takes a fill to full as the measured fuel used', () => {
    const stops = [
      {
        id: 'p',
        carId: 'c',
        pitIn: 80 * MIN,
        pitOut: 80 * MIN,
        fuel: { gallons: 8.6, filledToFull: true },
        source: 'manual' as const,
      },
    ];
    const s = computeStrategy(input({ stops }), race, [], 90 * MIN, 6);
    expect(s.windows[0].modelUsedGal).toBeCloseTo(8);
    expect(s.windows[0].measuredUsedGal).toBeCloseTo(8.6);
    // Full tank at the stop, then 10 minutes of running.
    expect(s.active.remainingGal).toBeCloseTo(9);
  });

  it('lets the crew override range and pit time', () => {
    const now = 40 * MIN;
    const plan = { plannedPitAt: 70 * MIN, rangeOverride: { minutes: 80, setAt: now } };
    const s = computeStrategy(input({ plan }), race, [], now, 6);
    expect(s.active.source).toBe('manual');
    expect(s.pitBy).toBe(70 * MIN);
    expect(s.pitByReason).toBe('planned');
    expect(s.warning).toBeNull();
  });

  it('calls a caution stop only when it does not add a stop', () => {
    // 100 min range, 3 stops planned. The caution window opens at 480 - 300 = 180 min.
    const withRange = (now: number, minutes: number) =>
      computeStrategy(
        input({ plan: { plannedPitAt: null, rangeOverride: { minutes, setAt: now } } }),
        race,
        [],
        now,
        6,
      );
    const early = withRange(130 * MIN, 80);
    expect(early.projectedStops.length).toBe(3);
    expect(early.caution.call).toBe('stay');
    expect(early.caution.windowOpensAt).toBe(180 * MIN);
    // 350 min to go: a fill now makes it 4 stops, and buys the 20 min the tank is short of full.
    expect(early.caution).toMatchObject({ stopsIfStay: 3, stopsIfPit: 4, minutesGained: 20 });
    const late = withRange(230 * MIN, 30);
    expect(late.projectedStops.length).toBe(3);
    expect(late.caution.call).toBe('pit');
  });
});
