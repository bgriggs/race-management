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

  it('moves a stop and the driver change made at it, but not across another stop', () => {
    const store = new PitStore();
    const MIN = 60_000;
    const start = store.race.startsAt;
    const car = () => store.inputs()[0];
    const stop = car().stops[0];
    const next = car().stops[1];
    const inAt = (stop.pitIn - start) / MIN;
    expect(car().stints[1].start).toBe(stop.pitIn);

    expect(store.moveStop(stop, start + (inAt - 3) * MIN, start + (inAt - 1) * MIN)).toBe(true);
    const moved = car().stops[0];
    expect(moved.pitIn).toBe(start + (inAt - 3) * MIN);
    expect(moved.pitOut).toBe(start + (inAt - 1) * MIN);
    expect(car().stints[0].end).toBe(moved.pitIn);
    expect(car().stints[1].start).toBe(moved.pitIn);

    expect(store.moveStop(moved, next.pitIn + MIN, next.pitIn + 2 * MIN)).toBe(false);
    expect(store.moveStop(moved, start, start + MIN)).toBe(false);
    expect(car().stops[0].pitIn).toBe(moved.pitIn);
  });

  it('keeps what race data said about an edited stop, and can go back to it', () => {
    const store = new PitStore();
    const MIN = 60_000;
    const car = () => store.inputs()[0];
    const stop = car().stops[0];
    expect(stop.source).toBe('geofence');
    expect(stop.reportedTimes).toBeUndefined();

    store.moveStop(stop, stop.pitIn - 3 * MIN, stop.pitIn - MIN);
    store.moveStop(car().stops[0], stop.pitIn - 2 * MIN, stop.pitIn);
    expect(car().stops[0].reportedTimes).toEqual({ pitIn: stop.pitIn, pitOut: stop.pitOut });

    expect(store.restoreStopTimes(car().stops[0])).toBe(true);
    expect(car().stops[0].pitIn).toBe(stop.pitIn);
    expect(car().stops[0].pitOut).toBe(stop.pitOut);
    expect(car().stops[0].reportedTimes).toBeUndefined();
    expect(car().stints[1].start).toBe(stop.pitIn);
  });

  it('does not mark a stop the crew logged as edited', () => {
    const store = new PitStore();
    store.selectSession('practice-1');
    store.nowMinute.set(30);
    store.logStop('car-42', { gallons: 3, filledToFull: true }, null);
    const stop = store.inputs()[0].stops[0];
    store.moveStop(stop, stop.pitIn - 5 * 60_000, stop.pitIn - 4 * 60_000);
    expect(store.inputs()[0].stops[0].reportedTimes).toBeUndefined();
  });

  it('sets aside a detection that was not a stop, and can bring it back', () => {
    const store = new PitStore();
    const car7 = () => store.inputs().find((i) => i.car.id === 'car-7')!;
    const before = car7().stops.length;
    // Car 7's last stop was detected, never recorded, and assumed to be a driver change.
    const glitch = car7().stops[before - 1];
    const stints = car7().stints.length;
    expect(glitch.fuel).toBeNull();
    expect(store.strategies()['car-7'].unrecordedStops).toHaveLength(1);

    store.dismissStop(glitch);
    expect(car7().stops).toHaveLength(before - 1);
    expect(car7().stints).toHaveLength(stints - 1);
    expect(store.strategies()['car-7'].unrecordedStops).toHaveLength(0);
    expect(store.dismissedStops('car-7').map((s) => s.id)).toEqual([glitch.id]);

    store.restoreStop(glitch.id);
    expect(car7().stops).toHaveLength(before);
    expect(store.dismissedStops('car-7')).toHaveLength(0);
  });

  describe('a stop reported by race data', () => {
    const MIN = 60_000;
    const practice = () => {
      const store = new PitStore();
      store.selectSession('practice-1');
      store.nowMinute.set(30);
      return store;
    };
    const detection = (store: PitStore, inMin: number, outMin: number) => ({
      id: 'rm-1',
      carId: 'car-42',
      pitIn: store.race.startsAt + inMin * MIN,
      pitOut: store.race.startsAt + outMin * MIN,
      source: 'timing' as const,
      reportedUsedGal: { ecu: 4 },
    });
    const stops = (store: PitStore) => store.inputs()[0].stops;

    it('becomes one stop with the one the crew just logged, on race data times', () => {
      const store = practice();
      store.logStop('car-42', { gallons: 4, filledToFull: true }, 'd-alex', 'Left front');
      store.detectStop(detection(store, 28, 29.5));

      expect(stops(store)).toHaveLength(1);
      const stop = stops(store)[0];
      expect(stop.id).toBe('rm-1');
      expect(stop.source).toBe('timing');
      expect(stop.fuel).toEqual({ gallons: 4, filledToFull: true });
      expect(stop.note).toBe('Left front');
      expect(stop.pitIn).toBe(store.race.startsAt + 28 * MIN);
      expect(stop.pitOut).toBe(store.race.startsAt + 29.5 * MIN);
      expect(stop.reportedTimes).toBeUndefined();
      expect(stop.reportedUsedGal).toEqual({ ecu: 4 });
      // The driver change moved with it.
      expect(store.inputs()[0].stints.map((s) => [s.driverId, s.start])).toEqual([
        ['d-brian', store.race.startsAt],
        ['d-alex', stop.pitIn],
      ]);
    });

    it('keeps times the crew typed, with race data beside them', () => {
      const store = practice();
      const typed = store.race.startsAt + 26 * MIN;
      store.logStop(
        'car-42',
        { gallons: 4, filledToFull: true },
        null,
        undefined,
        typed,
        typed + MIN,
      );
      const sent = detection(store, 27, 28.5);
      store.detectStop(sent);

      const stop = stops(store)[0];
      expect(stops(store)).toHaveLength(1);
      expect(stop.pitIn).toBe(typed);
      expect(stop.reportedTimes).toEqual({ pitIn: sent.pitIn, pitOut: sent.pitOut });
      expect(store.restoreStopTimes(stop)).toBe(true);
      expect(stops(store)[0].pitIn).toBe(sent.pitIn);
    });

    it('is a new stop with no fuel recorded when nothing was logged near it', () => {
      const store = practice();
      store.logStop(
        'car-42',
        { gallons: 4, filledToFull: true },
        null,
        undefined,
        store.race.startsAt + 10 * MIN,
      );
      store.detectStop(detection(store, 29, 30));
      expect(stops(store).map((s) => s.fuel?.gallons ?? null)).toEqual([4, null]);
    });

    it('sent again, follows race data but not over an edit or a set-aside', () => {
      const store = practice();
      store.detectStop(detection(store, 20, 21));
      store.detectStop(detection(store, 20, 22));
      expect(stops(store)[0].pitOut).toBe(store.race.startsAt + 22 * MIN);

      store.moveStop(
        stops(store)[0],
        store.race.startsAt + 19 * MIN,
        store.race.startsAt + 21 * MIN,
      );
      store.detectStop(detection(store, 20, 23));
      expect(stops(store)[0].pitIn).toBe(store.race.startsAt + 19 * MIN);
      expect(stops(store)[0].reportedTimes?.pitOut).toBe(store.race.startsAt + 23 * MIN);

      store.dismissStop(stops(store)[0]);
      store.detectStop(detection(store, 20, 23));
      expect(stops(store)).toHaveLength(0);
      expect(store.dismissedStops('car-42')).toHaveLength(1);
    });
  });

  it('tracks the fuel in the pits through arrivals, counts and stops', () => {
    const store = new PitStore();
    store.selectSession('practice-1');
    expect(store.pitFuel()).toBeNull();

    store.nowMinute.set(10);
    store.addPitFuel('count', 80, 'Drums');
    store.nowMinute.set(30);
    store.logStop('car-42', { gallons: 5, filledToFull: true }, null);
    store.addPitFuel('add', 20);
    expect(store.pitFuel()!.onHandGal).toBe(95);
    expect(store.pitFuelLog().map((e) => e.kind)).toEqual(['add', 'count']);

    store.deletePitFuel(store.pitFuelLog()[0].id);
    expect(store.pitFuel()!.onHandGal).toBe(75);
    // Before the count was made, nothing is tracked.
    store.nowMinute.set(5);
    expect(store.pitFuel()).toBeNull();
  });

  it('replaces the flag periods of the session with typed ones', () => {
    const store = new PitStore();
    const MIN = 60_000;
    const at = (m: number) => store.race.startsAt + m * MIN;
    const typed = [
      { flag: 'red' as const, start: at(200), end: null, source: 'manual' as const },
      { flag: 'yellow' as const, start: at(60), end: at(75), source: 'manual' as const },
    ];
    expect(store.setFlagPeriods(typed)).toBe(true);
    expect(store.flags().map((f) => [f.flag, f.start, f.end])).toEqual([
      ['yellow', at(60), at(75)],
      ['red', at(200), null],
    ]);
    expect(store.flag()).toBe('red');

    // One that runs past now is refused, and nothing changes.
    expect(
      store.setFlagPeriods([{ flag: 'code', start: at(240), end: at(300), source: 'manual' }]),
    ).toBe(false);
    expect(store.flags()).toHaveLength(2);
  });

  it('makes another event the active one', () => {
    const store = new PitStore();
    const first = store.event();
    const starts = Date.now() + 86_400_000;
    store.saveEvent({
      ...first,
      id: 'event-2',
      name: 'Second event',
      pitFuel: [],
      sessions: [
        { ...first.sessions[0], id: 'e2-practice', eventId: 'event-2', startsAt: starts },
        { ...first.sessions[0], id: 'e2-race', eventId: 'event-2', startsAt: starts + 3_600_000 },
      ],
    });
    expect(store.event().id).toBe(first.id);

    store.selectEvent('event-2');
    expect(store.event().name).toBe('Second event');
    // It opens on the next session to start.
    expect(store.session().id).toBe('e2-practice');

    store.selectEvent('nope');
    expect(store.event().id).toBe('event-2');
  });

  it('logs a stop at an earlier time than now', () => {
    const store = new PitStore();
    store.selectSession('practice-1');
    store.nowMinute.set(30);
    const at = store.race.startsAt + 22 * 60_000;
    store.logStop(
      'car-42',
      { gallons: 3, filledToFull: true },
      'd-sam',
      undefined,
      at,
      at + 90_000,
    );
    const input = store.inputs()[0];
    expect(input.stops[0].pitIn).toBe(at);
    expect(input.stops[0].pitOut).toBe(at + 90_000);
    expect(input.stints.map((s) => [s.driverId, s.start])).toEqual([
      ['d-brian', store.race.startsAt],
      ['d-sam', at],
    ]);
  });

  it('runs the session from the green flag once it is set, and keeps now where it was', () => {
    const store = new PitStore();
    const MIN = 60_000;
    const scheduled = store.race.startsAt;
    const now = store.now();
    expect(store.setGreenFlag(scheduled + 7 * MIN)).toBe(true);
    expect(store.race.startsAt).toBe(scheduled + 7 * MIN);
    expect(store.session().startsAt).toBe(scheduled);
    expect(store.raceEnd).toBe(scheduled + (480 + 7) * MIN);
    expect(store.now()).toBe(now);
    expect(store.inputs()[0].stints[0].start).toBe(scheduled + 7 * MIN);
    expect(store.inputs()[0].stops.length).toBeGreaterThan(0);

    // Car 119 made the first stop of the race. The green flag cannot be after it.
    const first = store.firstRecordedAt()!;
    expect(store.setGreenFlag(first + MIN)).toBe(false);
    expect(store.race.startsAt).toBe(scheduled + 7 * MIN);

    expect(store.setGreenFlag(null)).toBe(true);
    expect(store.race.startsAt).toBe(scheduled);
    expect(store.inputs()[0].stints[0].start).toBe(scheduled);
    expect(store.now()).toBe(now);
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

describe('PitStore garage', () => {
  const newCar = {
    id: 'car-new',
    number: '88',
    name: '',
    driverIds: ['d-kim'],
    fuel: {
      tankCapacityGal: 12,
      baselineRangeMinutes: 90,
      reserveMinutes: 3,
      sources: [
        { kind: 'ecu' as const, enabled: true, adjustmentFactor: 1 },
        { kind: 'time' as const, enabled: true, adjustmentFactor: 1 },
      ],
      cautionRangeFactor: { yellow: 1.5, code: 1.5 },
      telemetryStaleSeconds: 60,
      assumeDriverChangeAfterSeconds: null,
    },
  };

  it('adds a car that an event can enter, with no telemetry behind it', () => {
    const store = new PitStore();
    store.saveCar(newCar);
    const event = store.event();
    store.saveEvent({
      ...event,
      entries: [...event.entries, { carId: 'car-new', driverIds: ['d-kim'] }],
    });
    const input = store.inputs().find((i) => i.car.id === 'car-new')!;
    expect(input.telemetry.receivedAt).toBeNull();
    expect(store.strategies()['car-new'].active.source).toBe('time');
  });

  it('stamps a typed range and factor, and leaves the rest alone', () => {
    const store = new PitStore();
    const car = store.cars()[0];
    store.saveCar({
      ...car,
      fuel: {
        ...car.fuel,
        baselineRangeMinutes: 100,
        sources: car.fuel.sources.map((s) =>
          s.kind === 'ecu' ? { ...s, adjustmentFactor: 1.1 } : s,
        ),
      },
    });
    const saved = store.cars()[0].fuel;
    expect(saved.baselineSetAt).toBe(store.now());
    expect(saved.sources.find((s) => s.kind === 'ecu')!.factorSetAt).toBe(store.now());
    expect(saved.sources.find((s) => s.kind === 'flowMeter')!.factorSetAt).toBeUndefined();
  });

  it('keeps a car or driver that is entered in an event', () => {
    const store = new PitStore();
    store.deleteCar('car-42');
    store.deleteDriver('d-brian');
    expect(store.cars().some((c) => c.id === 'car-42')).toBe(true);
    expect(store.drivers().some((d) => d.id === 'd-brian')).toBe(true);
  });

  it('removes a free driver, also from the cars that usually carry them', () => {
    const store = new PitStore();
    store.saveDriver({ id: 'd-new', name: 'Robin', fuelFactor: 1 });
    store.saveCar({ ...newCar, driverIds: ['d-new'] });
    store.deleteDriver('d-new');
    expect(store.drivers().some((d) => d.id === 'd-new')).toBe(false);
    expect(store.cars().find((c) => c.id === 'car-new')!.driverIds).toEqual([]);
    store.deleteCar('car-new');
    expect(store.cars().some((c) => c.id === 'car-new')).toBe(false);
  });
});
