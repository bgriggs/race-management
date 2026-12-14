import { describe, expect, it } from 'vitest';

import { PitStore } from './pit-store';

describe('PitStore sessions', () => {
  it('opens on the scripted race with every entered car', () => {
    const store = new PitStore();
    expect(store.session().name).toBe('Race 1');
    expect(store.inputs().map((i) => i.car.id)).toEqual(['car-42', 'car-7', 'car-119']);
    expect(store.inputs()[0].stops.length).toBeGreaterThan(0);
  });

  it('gives another session its own empty history and a starting driver', () => {
    const store = new PitStore();
    store.selectSession('practice-1');
    expect(store.session().kind).toBe('practice');
    expect(store.nowMinute()).toBe(0);
    for (const input of store.inputs()) {
      expect(input.stops).toHaveLength(0);
      expect(input.stints).toHaveLength(1);
      expect(input.stints[0].driverId).toBe(input.car.driverIds[0]);
    }
    expect(store.flags()).toHaveLength(0);
  });

  it('keeps a stop logged in practice out of the race', () => {
    const store = new PitStore();
    store.selectSession('practice-1');
    store.nowMinute.set(30);
    store.logStop('car-42', { gallons: 4, filledToFull: true }, 'd-alex');
    expect(store.inputs()[0].stops).toHaveLength(1);
    expect(store.inputs()[0].stints.map((s) => s.driverId)).toEqual(['d-brian', 'd-alex']);
    // A full fill after 30 minutes of practice corrects the full-tank range.
    expect(
      store.strategies()['car-42'].corrections.some((c) => c.target === 'baselineRangeMinutes'),
    ).toBe(true);

    store.selectSession('race-1');
    const race = store.inputs()[0];
    expect(race.stops.every((s) => s.id.startsWith('p'))).toBe(true);
    expect(race.stints[0].driverId).toBe('d-brian');
    expect(race.stints.some((s) => s.id.startsWith('s-car-42'))).toBe(false);
  });

  it('adds a session, changes its starting driver and removes it again', () => {
    const store = new PitStore();
    const event = store.event();
    const warmUp = {
      id: 'warm-up',
      eventId: event.id,
      kind: 'practice' as const,
      name: 'Warm up',
      startsAt: store.race.startsAt - 120 * 60_000,
      durationMinutes: 30,
      startingDriverIds: { 'car-42': 'd-sam' },
    };
    store.saveSession(warmUp);
    expect(store.event().sessions.map((s) => s.name)).toEqual([
      'Practice',
      'Qualifying',
      'Warm up',
      'Race 1',
      'Race 2',
    ]);
    store.selectSession('warm-up');
    expect(store.inputs()[0].stints[0].driverId).toBe('d-sam');
    expect(store.inputs()[1].stints[0].driverId).toBeNull();

    store.deleteSession(store.session());
    expect(store.event().sessions).toHaveLength(4);
    expect(store.session().id).not.toBe('warm-up');
  });

  it('puts a pre-race calibration on the car, where the race picks it up', () => {
    const store = new PitStore();
    store.selectSession('practice-1');
    store.nowMinute.set(60);
    store.calibrate('car-42', 6, { ecu: 5, flowMeter: 5.5 });

    const factor = (kind: string) =>
      store
        .cars()
        .find((c) => c.id === 'car-42')!
        .fuel.sources.find((s) => s.kind === kind)!.adjustmentFactor;
    expect(factor('ecu')).toBeCloseTo(1.2);
    expect(factor('flowMeter')).toBeCloseTo(6 / 5.5);
    expect(factor('time')).toBe(1);
    expect(store.calibrationFor('car-42')?.gallonsAdded).toBe(6);

    store.selectSession('race-2');
    const ecu = store.inputs()[0].car.fuel.sources.find((s) => s.kind === 'ecu')!;
    expect(ecu.adjustmentFactor).toBeCloseTo(1.2);
    expect(store.calibrationFor('car-42')).toBeUndefined();
  });
});
