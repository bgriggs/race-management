import { describe, expect, it } from 'vitest';

import {
  assumeDriverChanged,
  calibrationFactors,
  computeStrategy,
  driveTimes,
  greenMinutes,
  sameStop,
  pitFuelStatus,
  flagPeriodsProblem,
} from './engine';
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
    cautionRangeFactor: { yellow: 1.5, code: 1.5 },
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

describe('assumeDriverChanged', () => {
  const stop = (seconds: number | null) => ({
    id: 'p',
    carId: 'c',
    pitIn: 0,
    pitOut: seconds === null ? null : seconds * 1000,
    fuel: null,
    reportedUsedGal: {},
    source: 'geofence' as const,
  });

  it('goes by the time in the box against the car setting', () => {
    const cfg = { ...car.fuel, assumeDriverChangeAfterSeconds: 45 };
    expect(assumeDriverChanged(stop(30), cfg)).toBe(false);
    expect(assumeDriverChanged(stop(120), cfg)).toBe(true);
    expect(assumeDriverChanged(stop(null), cfg)).toBe(false);
    expect(assumeDriverChanged(stop(120), car.fuel)).toBe(false);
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
        reportedUsedGal: {},
        source: 'manual' as const,
      },
    ];
    const s = computeStrategy(input({ stops }), race, [], 80 * MIN, 6);
    // 2 gal left at the stop, plus 3.
    expect(s.active.remainingGal).toBeCloseTo(5);
    expect(s.active.minutes.expected).toBeCloseTo(50);
  });

  const fullFill = (reportedUsedGal: { flowMeter?: number } = {}) => [
    {
      id: 'p',
      carId: 'c',
      pitIn: 80 * MIN,
      pitOut: 80 * MIN,
      fuel: { gallons: 8.8, filledToFull: true },
      reportedUsedGal,
      source: 'manual' as const,
    },
  ];

  it('corrects the baseline range from a fill to full', () => {
    // 80 minutes should have used 8 gal, but 8.8 went in: a full tank lasts 90.9 min, not 100.
    const s = computeStrategy(input({ stops: fullFill() }), race, [], 90 * MIN, 6);
    expect(s.windows[0].measuredUsedGal).toBeCloseTo(8.8);
    const c = s.corrections.find((x) => x.target === 'baselineRangeMinutes')!;
    expect(c).toMatchObject({ configured: 100, fills: 1, lastFillAt: 80 * MIN });
    expect(c.inUse).toBeCloseTo(90.91);
    expect(c.estimatedGal).toBeCloseTo(8);
    // Full at the stop, then 10 minutes at the corrected rate of 0.11 gal/min.
    expect(s.active.remainingGal).toBeCloseTo(8.9);
  });

  it('corrects a sensor factor from a fill to full, unless the crew set it since', () => {
    const withMeter = (factorSetAt?: number): CarInput =>
      input({
        car: {
          ...car,
          fuel: {
            ...car.fuel,
            sources: [{ kind: 'flowMeter', enabled: true, adjustmentFactor: 1, factorSetAt }],
          },
        },
        stops: fullFill({ flowMeter: 8 }),
        telemetry: { receivedAt: 90 * MIN, usedSinceFillGal: { flowMeter: 1 }, levelGal: null },
      });
    // The meter counted 8 gal and 8.8 went in, so it reads low by a factor of 1.1.
    const s = computeStrategy(withMeter(), race, [], 90 * MIN, 6);
    expect(s.corrections.find((x) => x.target === 'flowMeter')?.inUse).toBeCloseTo(1.1);
    expect(s.active.source).toBe('flowMeter');
    expect(s.active.remainingGal).toBeCloseTo(8.9);

    const set = computeStrategy(withMeter(85 * MIN), race, [], 90 * MIN, 6);
    expect(set.corrections.find((x) => x.target === 'flowMeter')).toBeUndefined();
    expect(set.active.remainingGal).toBeCloseTo(9);
  });

  it('learns a driver factor from the tanks a driver ran alone', () => {
    const stint = (id: string, from: number, to: number | null) => ({
      id: `s-${id}-${from}`,
      carId: 'c',
      driverId: id,
      start: from * MIN,
      end: to === null ? null : to * MIN,
      source: 'manual' as const,
    });
    const fill = (atMin: number, gallons: number) => ({
      id: `p${atMin}`,
      carId: 'c',
      pitIn: atMin * MIN,
      pitOut: atMin * MIN,
      fuel: { gallons, filledToFull: true },
      reportedUsedGal: {},
      source: 'manual' as const,
    });
    // A burns 0.11 gal/min and B burns 0.09, so the car averages 0.10.
    const s = computeStrategy(
      input({
        drivers: [
          { id: 'a', name: 'A', fuelFactor: 1 },
          { id: 'b', name: 'B', fuelFactor: 1 },
        ],
        stints: [stint('a', 0, 80), stint('b', 80, 160), stint('a', 160, null)],
        stops: [fill(80, 8.8), fill(160, 7.2)],
      }),
      race,
      [],
      170 * MIN,
      6,
    );
    const factor = (id: string) =>
      s.corrections.find((c) => c.target === 'driverFuelFactor' && c.driverId === id)?.inUse;
    expect(factor('a')).toBeCloseTo(1.1);
    expect(factor('b')).toBeCloseTo(0.9);
    expect(s.corrections.find((c) => c.target === 'baselineRangeMinutes')?.inUse).toBeCloseTo(100);
    // A is back in for 10 minutes at 0.11 gal/min.
    expect(s.active.remainingGal).toBeCloseTo(8.9);
  });

  it('flags a stop the car has left with no fuel recorded, and assumes a full tank went in', () => {
    const detected = {
      id: 'p',
      carId: 'c',
      pitIn: 80 * MIN,
      pitOut: 82 * MIN,
      fuel: null,
      reportedUsedGal: {},
      source: 'geofence' as const,
    };
    const inBox = computeStrategy(input({ stops: [detected] }), race, [], 81 * MIN, 6);
    expect(inBox.unrecordedStops).toHaveLength(0);
    expect(inBox.fuelAssumed).toBe(false);
    expect(inBox.active.remainingGal).toBeCloseTo(1.9);

    const left = computeStrategy(input({ stops: [detected] }), race, [], 90 * MIN, 6);
    expect(left.unrecordedStops.map((p) => p.id)).toEqual(['p']);
    // A full tank from the time it left, then 8 minutes of running.
    expect(left.fuelAssumed).toBe(true);
    expect(left.active.remainingGal).toBeCloseTo(9.2);

    // Once the crew says it was filled, the flag clears. The later fill cannot correct
    // anything while the gallons at the first stop are unknown.
    const later = { ...detected, id: 'q', pitIn: 160 * MIN, pitOut: 162 * MIN };
    const full = { gallons: 8.8, filledToFull: true };
    const unknown = computeStrategy(
      input({ stops: [detected, { ...later, fuel: full }] }),
      race,
      [],
      170 * MIN,
      6,
    );
    expect(unknown.corrections).toHaveLength(0);
    expect(unknown.fuelAssumed).toBe(false);
    const known = computeStrategy(
      input({
        stops: [
          { ...detected, fuel: full },
          { ...later, fuel: full },
        ],
      }),
      race,
      [],
      170 * MIN,
      6,
    );
    expect(known.unrecordedStops).toHaveLength(0);
    expect(known.corrections.find((c) => c.target === 'baselineRangeMinutes')?.fills).toBe(2);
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

describe('calibrationFactors', () => {
  it('sets each channel to the gallons that went in over what it read', () => {
    const f = calibrationFactors(6, { ecu: 5, flowMeter: 5.5 });
    expect(f.ecu).toBeCloseTo(1.2);
    expect(f.flowMeter).toBeCloseTo(6 / 5.5);
  });

  it('leaves out a channel with no reading, and everything without gallons', () => {
    expect(calibrationFactors(6, { ecu: 5 })).toEqual({ ecu: 1.2 });
    expect(calibrationFactors(6, { ecu: 0 })).toEqual({});
    expect(calibrationFactors(0, { ecu: 5 })).toEqual({});
  });
});

describe('driveTimes', () => {
  const stint = (driverId: string | null, from: number, to: number | null) => ({
    id: `${from}`,
    carId: 'c',
    driverId,
    start: from * MIN,
    end: to === null ? null : to * MIN,
    source: 'manual' as const,
  });
  const stop = (from: number, to: number) => ({
    id: `p${from}`,
    carId: 'c',
    pitIn: from * MIN,
    pitOut: to * MIN,
    fuel: { gallons: 5, filledToFull: true },
    reportedUsedGal: {},
    source: 'manual' as const,
  });

  it('adds up time on track per driver, leaving out time in the box', () => {
    const input: CarInput = {
      car: { ...car, driverIds: ['a', 'b', 'never'] },
      drivers: [],
      // A drives 0 to 60, stays in through a stop at 30 to 32. B takes over at 60, with
      // the change taking until 63. A is back in at 100.
      stints: [stint('a', 0, 60), stint('b', 60, 100), stint('a', 100, null)],
      stops: [stop(30, 32), stop(60, 63), stop(100, 101)],
      telemetry: { receivedAt: null, usedSinceFillGal: {}, levelGal: null },
      timing: { avgLapSeconds: null },
      plan: { plannedPitAt: null, rangeOverride: null },
    };
    const [a, b, never] = driveTimes(input, 120 * MIN);
    expect(a).toEqual({
      driverId: 'a',
      onTrackMs: (58 + 19) * MIN,
      stints: 2,
      longestMs: 58 * MIN,
      inCar: true,
    });
    expect(b).toEqual({
      driverId: 'b',
      onTrackMs: 37 * MIN,
      stints: 1,
      longestMs: 37 * MIN,
      inCar: false,
    });
    expect(never.stints).toBe(0);
    expect(never.onTrackMs).toBe(0);
  });
});

describe('sameStop', () => {
  const logged = (
    id: string,
    from: number,
    to: number,
    source: 'manual' | 'geofence' = 'manual',
  ) => ({
    id,
    carId: 'c',
    pitIn: from * MIN,
    pitOut: to * MIN,
    fuel: { gallons: 5, filledToFull: true },
    reportedUsedGal: {},
    source,
  });

  it('matches a hand-logged stop within two minutes, and the nearest of several', () => {
    const stops = [logged('a', 50, 50), logged('b', 61, 61)];
    expect(sameStop(stops, { carId: 'c', pitIn: 60 * MIN, pitOut: 62 * MIN })?.id).toBe('b');
    expect(sameStop(stops, { carId: 'c', pitIn: 52 * MIN, pitOut: null })?.id).toBe('a');
  });

  it('leaves alone stops that are further away, detected, or on another car', () => {
    const stops = [logged('a', 50, 50), logged('g', 60, 62, 'geofence')];
    expect(sameStop(stops, { carId: 'c', pitIn: 53 * MIN, pitOut: 54 * MIN })).toBeNull();
    expect(sameStop(stops, { carId: 'c', pitIn: 60 * MIN, pitOut: 62 * MIN })).toBeNull();
    expect(sameStop(stops, { carId: 'other', pitIn: 50 * MIN, pitOut: 51 * MIN })).toBeNull();
  });
});

describe('pitFuelStatus', () => {
  const need = (carId: string, ...gallons: number[]) =>
    ({ carId, projectedStops: gallons.map((g) => ({ gallons: g })) }) as never;
  const entry = (id: string, at: number, kind: 'count' | 'add', gallons: number) => ({
    id,
    at: at * MIN,
    kind,
    gallons,
  });

  it('is null until the crew makes a first entry', () => {
    expect(pitFuelStatus([], [], [], 100 * MIN)).toBeNull();
    expect(pitFuelStatus([entry('a', 200, 'count', 50)], [], [], 100 * MIN)).toBeNull();
  });

  it('follows the latest count, what arrived and what went into the cars after it', () => {
    const entries = [
      entry('a', 0, 'count', 100),
      entry('b', 10, 'add', 20),
      entry('c', 50, 'count', 60),
      entry('d', 70, 'add', 25),
    ];
    const fills = [
      { at: 30 * MIN, gallons: 13 },
      { at: 60 * MIN, gallons: 12.5 },
      { at: 80 * MIN, gallons: 10, assumed: true },
      { at: 120 * MIN, gallons: 14 },
    ];
    const status = pitFuelStatus(entries, fills, [need('x', 15, 6), need('y')], 100 * MIN)!;
    expect(status.baseGal).toBe(60);
    expect(status.addedGal).toBe(25);
    expect(status.usedGal).toBe(22.5);
    expect(status.assumedGal).toBe(10);
    expect(status.onHandGal).toBe(62.5);
    expect(status.needs).toEqual([
      { carId: 'x', gallons: 21, stops: 2 },
      { carId: 'y', gallons: 0, stops: 0 },
    ]);
    expect(status.spareGal).toBe(41.5);
  });

  it('starts from nothing when fuel only ever arrived, and goes short', () => {
    const status = pitFuelStatus(
      [entry('a', 5, 'add', 30)],
      [{ at: 20 * MIN, gallons: 12 }],
      [need('x', 15, 9)],
      60 * MIN,
    )!;
    expect(status.onHandGal).toBe(18);
    expect(status.spareGal).toBe(-6);
  });
});

describe('flagPeriodsProblem', () => {
  const p = (flag: 'yellow' | 'code' | 'red', from: number, to: number | null) => ({
    flag,
    start: from * MIN,
    end: to === null ? null : to * MIN,
    source: 'manual' as const,
  });
  const check = (...periods: ReturnType<typeof p>[]) => flagPeriodsProblem(periods, 0, 100 * MIN);

  it('accepts periods in order, one handing over to the next, the last still out', () => {
    expect(check(p('yellow', 10, 20), p('code', 20, 30), p('red', 90, null))).toBeNull();
    expect(check()).toBeNull();
  });

  it('says which period is wrong and how', () => {
    expect(flagPeriodsProblem([p('yellow', 5, 20)], 10 * MIN, 100 * MIN)).toEqual({
      index: 0,
      kind: 'beforeStart',
    });
    expect(check(p('yellow', 10, 120))).toEqual({ index: 0, kind: 'afterNow' });
    expect(check(p('yellow', 30, 20))).toEqual({ index: 0, kind: 'endBeforeStart' });
    expect(check(p('yellow', 10, null), p('red', 50, 60))).toEqual({
      index: 0,
      kind: 'openNotLast',
    });
    expect(check(p('yellow', 10, 30), p('red', 25, 60))).toEqual({ index: 1, kind: 'overlap' });
  });
});
