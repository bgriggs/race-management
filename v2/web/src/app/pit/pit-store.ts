import { computed, Injectable, signal } from '@angular/core';

import { computeStrategy, flagAt } from './engine';
import {
  JUG_SIZE_GAL,
  MOCK_CARS,
  MOCK_DRIVERS,
  MOCK_FLAGS,
  MOCK_LAP_SECONDS,
  MOCK_NOW_MINUTE,
  MOCK_RACE,
  MOCK_STINTS,
  MOCK_STOPS,
  mockTelemetry,
} from './mock-data';
import {
  Car,
  CarFuelConfig,
  CarInput,
  CarStrategy,
  CrewPlan,
  Flag,
  FlagPeriod,
  Driver,
  FuelAdded,
  Instant,
  PitStop,
  Stint,
} from './models';

const MIN = 60_000;
const NO_PLAN: CrewPlan = { plannedPitAt: null, rangeOverride: null };

/**
 * State behind the pit wall. Mock data for now, with a movable clock so the screen can be
 * checked at any point in the race. The public shape is what a live feed would provide.
 */
@Injectable({ providedIn: 'root' })
export class PitStore {
  readonly race = MOCK_RACE;
  readonly jugSizeGal = JUG_SIZE_GAL;
  readonly drivers: Driver[] = MOCK_DRIVERS;

  /** Mock clock, in minutes since the race start. */
  readonly nowMinute = signal(MOCK_NOW_MINUTE);
  readonly now = computed<Instant>(() => this.race.startsAt + this.nowMinute() * MIN);
  readonly raceEnd = this.race.startsAt + this.race.durationMinutes * MIN;

  readonly cars = signal<Car[]>(MOCK_CARS);
  private readonly allStints = signal<Stint[]>(MOCK_STINTS);
  private readonly allStops = signal<PitStop[]>(MOCK_STOPS);
  private readonly plans = signal<Record<string, CrewPlan>>({});

  // Only what has happened by the mock clock is visible, and anything still running is open.
  private readonly allFlags = signal<FlagPeriod[]>(MOCK_FLAGS);
  readonly flags = computed(() => {
    const now = this.now();
    return this.allFlags()
      .filter((f) => f.start <= now)
      .map((f) => ({ ...f, end: f.end !== null && f.end > now ? null : f.end }));
  });
  readonly flag = computed(() => flagAt(this.flags(), this.now()));

  readonly inputs = computed<CarInput[]>(() => {
    const now = this.now();
    const flags = this.flags();
    return this.cars().map((car) => {
      const base = {
        car,
        drivers: this.drivers,
        stints: this.allStints()
          .filter((s) => s.carId === car.id && s.start <= now)
          .map((s) => ({ ...s, end: s.end !== null && s.end > now ? null : s.end })),
        stops: this.allStops()
          .filter((s) => s.carId === car.id && s.pitIn <= now)
          .map((s) => ({ ...s, pitOut: s.pitOut !== null && s.pitOut > now ? null : s.pitOut })),
        timing: { avgLapSeconds: MOCK_LAP_SECONDS[car.id] ?? null },
        plan: this.plans()[car.id] ?? NO_PLAN,
      };
      return { ...base, telemetry: mockTelemetry(base, flags, now) };
    });
  });

  readonly strategies = computed<Record<string, CarStrategy>>(() => {
    const out: Record<string, CarStrategy> = {};
    for (const input of this.inputs()) {
      out[input.car.id] = computeStrategy(
        input,
        this.race,
        this.flags(),
        this.now(),
        this.jugSizeGal,
      );
    }
    return out;
  });

  /**
   * When the crew last changed the flag by hand, if that is the latest change. Null when
   * the current flag came from timing, which the crew does not correct.
   */
  readonly lastManualFlagChange = computed<Instant | null>(() => {
    const flags = this.flags();
    const open = flags.find((f) => f.end === null);
    if (open) return open.source === 'manual' ? open.start : null;
    const last = [...flags].sort((a, b) => (b.end ?? 0) - (a.end ?? 0))[0];
    return last && last.source === 'manual' ? last.end : null;
  });

  /** Sets the flag from now on. For races where timing gives no flag data. */
  setFlag(flag: Flag): void {
    const now = this.now();
    if (flag === this.flag()) return;
    this.allFlags.update((flags) => {
      // Whatever was out ends now, and anything after now is replaced.
      const kept = flags
        .filter((f) => f.start < now)
        .map((f) =>
          f.end === null || f.end > now ? { ...f, end: now, source: 'manual' as const } : f,
        );
      return flag === 'green'
        ? kept
        : [...kept, { flag, start: now, end: null, source: 'manual' as const }];
    });
  }

  /** Moves the latest manual flag change earlier or later, for when the crew was late to it. */
  nudgeFlag(minutes: number): void {
    const at = this.lastManualFlagChange();
    if (at === null) return;
    const now = this.now();
    this.allFlags.update((flags) => {
      // The change cannot move before the start of whatever it ended, or past now.
      const ended = flags.find((f) => f.end === at);
      const floor = ended ? ended.start + MIN : this.race.startsAt;
      const to = Math.min(now, Math.max(floor, at + minutes * MIN));
      return flags.map((f) =>
        f.end === at
          ? { ...f, end: to }
          : f.start === at && f.end === null
            ? { ...f, start: to }
            : f,
      );
    });
  }

  planFor(carId: string): CrewPlan {
    return this.plans()[carId] ?? NO_PLAN;
  }

  setPlannedPit(carId: string, at: Instant | null): void {
    this.patchPlan(carId, { plannedPitAt: at });
  }

  setRangeOverride(carId: string, minutes: number | null): void {
    this.patchPlan(carId, {
      rangeOverride: minutes === null ? null : { minutes, setAt: this.now() },
    });
  }

  /** Moves a fuel source up or down the priority list. */
  moveSource(carId: string, index: number, delta: -1 | 1): void {
    this.patchSources(carId, (sources) => {
      const target = index + delta;
      if (target < 0 || target >= sources.length) return sources;
      const next = [...sources];
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });
  }

  toggleSource(carId: string, index: number): void {
    this.patchSources(carId, (sources) =>
      sources.map((s, i) => (i === index ? { ...s, enabled: !s.enabled } : s)),
    );
  }

  setAdjustment(carId: string, index: number, factor: number): void {
    if (!(factor > 0)) return;
    this.patchSources(carId, (sources) =>
      sources.map((s, i) =>
        i === index ? { ...s, adjustmentFactor: factor, factorSetAt: this.now() } : s,
      ),
    );
  }

  /** Records a pit stop at the current mock time. `driverId` null means the driver stayed in. */
  logStop(carId: string, fuel: FuelAdded, driverId: string | null, note?: string): void {
    const now = this.now();
    const id = `${carId}-${now}`;
    // Keep what the sensors had counted on the way in, if the car is still talking to us.
    const input = this.inputs().find((i) => i.car.id === carId);
    const tel = input?.telemetry;
    const fresh =
      !!input &&
      !!tel &&
      tel.receivedAt !== null &&
      (now - tel.receivedAt) / 1000 <= input.car.fuel.telemetryStaleSeconds;
    const reportedUsedGal = fresh ? { ...tel.usedSinceFillGal } : {};
    this.allStops.update((stops) => [
      ...stops,
      {
        id: `p-${id}`,
        carId,
        pitIn: now,
        pitOut: now,
        fuel,
        reportedUsedGal,
        source: 'manual',
        note,
      },
    ]);
    if (driverId !== null) {
      this.allStints.update((stints) => [
        ...stints.map((s) =>
          s.carId === carId && s.start <= now && (s.end === null || s.end > now)
            ? { ...s, end: now }
            : s,
        ),
        { id: `s-${id}`, carId, driverId, start: now, end: null, source: 'manual' as const },
      ]);
    }
    // A stop makes the earlier plan for this car moot.
    this.patchPlan(carId, { plannedPitAt: null, rangeOverride: null });
  }

  /** Records the fuel for a detected stop, or corrects the fuel on any stop. */
  recordFuel(stopId: string, fuel: FuelAdded, note?: string): void {
    this.allStops.update((stops) => stops.map((s) => (s.id === stopId ? { ...s, fuel, note } : s)));
  }

  /** Removes a stop the crew logged by mistake, along with the driver change it made. */
  deleteStop(stop: PitStop): void {
    this.setDriverAtStop(stop, null);
    this.allStops.update((stops) => stops.filter((s) => s.id !== stop.id));
  }

  /**
   * Says who got in at a stop that race data detected: a driver, or null for the same
   * driver as before, which also undoes an assumed change.
   */
  setDriverAtStop(stop: PitStop, driverId: string | null): void {
    this.allStints.update((stints) => {
      const mine = stints.filter((s) => s.carId === stop.carId);
      const started = mine.find((s) => s.start === stop.pitIn);
      const before = mine.find(
        (s) => s.start < stop.pitIn && (s.end === null || s.end >= stop.pitIn),
      );
      if (driverId === null) {
        if (!started || !before) return stints;
        return stints
          .filter((s) => s !== started)
          .map((s) => (s === before ? { ...s, end: started.end } : s));
      }
      if (started) {
        return stints.map((s) =>
          s === started ? { ...s, driverId, source: 'manual' as const } : s,
        );
      }
      if (!before) return stints;
      return [
        ...stints.map((s) => (s === before ? { ...s, end: stop.pitIn } : s)),
        {
          id: `s-${stop.id}`,
          carId: stop.carId,
          driverId,
          start: stop.pitIn,
          end: before.end,
          source: 'manual' as const,
        },
      ];
    });
  }

  /** The gallons a fill to full should have taken at a past stop: the default for recording it. */
  gallonsToFullAt(stop: PitStop): number {
    const input = this.inputs().find((i) => i.car.id === stop.carId);
    if (!input) return 0;
    // Go back to what was known as the car came in.
    const hasReadings = Object.keys(stop.reportedUsedGal).length > 0;
    const telemetry = {
      receivedAt: hasReadings ? stop.pitIn : null,
      usedSinceFillGal: stop.reportedUsedGal,
      levelGal: null,
    };
    return computeStrategy(
      { ...input, telemetry, plan: NO_PLAN },
      this.race,
      this.flags(),
      stop.pitIn,
      this.jugSizeGal,
    ).gallonsToFull;
  }

  private patchPlan(carId: string, patch: Partial<CrewPlan>): void {
    this.plans.update((plans) => ({
      ...plans,
      [carId]: { ...(plans[carId] ?? NO_PLAN), ...patch },
    }));
  }

  /**
   * Changes a car's fuel settings. They live on the car and are reused every race. A
   * full-tank range typed here wins until the next fill to full.
   */
  patchFuel(carId: string, patch: Partial<CarFuelConfig>): void {
    const stamp = patch.baselineRangeMinutes === undefined ? {} : { baselineSetAt: this.now() };
    this.cars.update((cars) =>
      cars.map((c) => (c.id === carId ? { ...c, fuel: { ...c.fuel, ...patch, ...stamp } } : c)),
    );
  }

  /** Cars whose corrected values from this race have been saved as their starting values. */
  readonly savedToCar = signal<ReadonlySet<string>>(new Set());

  /**
   * After the race: keeps what the fills taught as the car's starting values, so the next
   * race begins from what the car actually did.
   */
  saveCorrectionsToCar(carId: string): void {
    const corrections = this.strategies()[carId]?.corrections ?? [];
    const value = (target: string) => corrections.find((c) => c.target === target)?.inUse;
    this.cars.update((cars) =>
      cars.map((c) =>
        c.id !== carId
          ? c
          : {
              ...c,
              fuel: {
                ...c.fuel,
                baselineRangeMinutes: value('baselineRangeMinutes') ?? c.fuel.baselineRangeMinutes,
                baselineSetAt: undefined,
                sources: c.fuel.sources.map((s) => ({
                  ...s,
                  adjustmentFactor: value(s.kind) ?? s.adjustmentFactor,
                  factorSetAt: undefined,
                })),
              },
            },
      ),
    );
    this.savedToCar.update((saved) => new Set([...saved, carId]));
  }

  private patchSources(
    carId: string,
    f: (sources: Car['fuel']['sources']) => Car['fuel']['sources'],
  ): void {
    this.cars.update((cars) =>
      cars.map((c) =>
        c.id === carId ? { ...c, fuel: { ...c.fuel, sources: f(c.fuel.sources) } } : c,
      ),
    );
  }
}
