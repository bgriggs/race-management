// Pure strategy calculation: inputs in, CarStrategy out. No Angular, no I/O.
//
// This runs in the browser for now so the models and screens can be iterated on with mock
// data. The same calculation is expected to move to the server later.

import {
  CarFuelConfig,
  CarInput,
  CarStrategy,
  CautionAdvice,
  Driver,
  Flag,
  FlagPeriod,
  FuelSourceKind,
  FuelWindow,
  Instant,
  ProjectedStop,
  Race,
  RangeEstimate,
  RangeSource,
  Span,
  Stint,
  TimingInfo,
} from './models';

const MIN = 60_000;

/**
 * Placeholder plus-or-minus spread per source, used for the min and max of a range.
 * To be replaced by spreads learned from real stops.
 */
export const SOURCE_UNCERTAINTY: Record<RangeSource, number> = {
  manual: 0.05,
  flowMeter: 0.03,
  ecu: 0.06,
  levelSender: 0.15,
  time: 0.1,
};

/** A sensor needs this much green-equivalent running before its own burn rate is trusted. */
const MIN_MINUTES_FOR_OBSERVED_RATE = 10;

export function flagAt(flags: FlagPeriod[], t: Instant): Flag {
  for (const f of flags) {
    if (f.start <= t && (f.end === null || t < f.end)) return f.flag;
  }
  return 'green';
}

/** Fuel burn relative to green: 1 under green, 0 under red, less than 1 under caution. */
export function burnWeight(flag: Flag, cfg: CarFuelConfig): number {
  if (flag === 'green') return 1;
  if (flag === 'red') return 0;
  return 1 / cfg.cautionRangeFactor[flag];
}

export function driverFactorAt(stints: Stint[], drivers: Driver[], t: Instant): number {
  const stint = stints.find((s) => s.start <= t && (s.end === null || t < s.end));
  return drivers.find((d) => d.id === stint?.driverId)?.fuelFactor ?? 1;
}

/**
 * Minutes of green-flag running that burn the same fuel as the real time from `from` to
 * `to`. Red-flag time counts for nothing and caution time counts for less. Pass `who` to
 * also weight by the driver in the car.
 */
export function greenMinutes(
  from: Instant,
  to: Instant,
  flags: FlagPeriod[],
  cfg: CarFuelConfig,
  who?: { stints: Stint[]; drivers: Driver[] },
): number {
  if (to <= from) return 0;
  const cuts = new Set<number>([from, to]);
  const add = (t: Instant | null) => {
    if (t !== null && t > from && t < to) cuts.add(t);
  };
  for (const f of flags) {
    add(f.start);
    add(f.end);
  }
  for (const s of who?.stints ?? []) add(s.start);

  const points = [...cuts].sort((a, b) => a - b);
  let total = 0;
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i];
    const b = points[i + 1];
    const mid = (a + b) / 2;
    const driver = who ? driverFactorAt(who.stints, who.drivers, mid) : 1;
    total += ((b - a) / MIN) * burnWeight(flagAt(flags, mid), cfg) * driver;
  }
  return total;
}

/** Splits the race so far into the periods between fuel stops, tracking fuel on board. */
export function fuelWindows(
  input: CarInput,
  race: Race,
  flags: FlagPeriod[],
  now: Instant,
): FuelWindow[] {
  const cfg = input.car.fuel;
  const baseRate = cfg.tankCapacityGal / cfg.baselineRangeMinutes;
  const fuelStops = input.stops
    .filter((s) => s.fuel.gallons > 0 && s.pitIn <= now)
    .sort((a, b) => a.pitIn - b.pitIn);

  const windows: FuelWindow[] = [
    {
      start: race.startsAt,
      end: null,
      startFuelGal: cfg.tankCapacityGal,
      fill: null,
      modelUsedGal: null,
      measuredUsedGal: null,
    },
  ];
  for (const stop of fuelStops) {
    const prev = windows[windows.length - 1];
    prev.end = stop.pitIn;
    const used = baseRate * greenMinutes(prev.start, stop.pitIn, flags, cfg, input);
    const before = Math.max(0, prev.startFuelGal - used);
    prev.modelUsedGal = Math.min(prev.startFuelGal, used);
    // A fill to full leaves no guesswork: the tank holds its capacity, and what went in is
    // what was missing. Anything less is added to the estimate of what was on board.
    const full = stop.fuel.filledToFull;
    if (full) prev.measuredUsedGal = prev.startFuelGal - (cfg.tankCapacityGal - stop.fuel.gallons);
    windows.push({
      start: stop.pitOut ?? stop.pitIn,
      end: null,
      startFuelGal: full
        ? cfg.tankCapacityGal
        : Math.min(cfg.tankCapacityGal, before + stop.fuel.gallons),
      fill: stop.fuel,
      modelUsedGal: null,
      measuredUsedGal: null,
    });
  }
  return windows;
}

function span(expected: number, spread: number): Span {
  return { min: expected * (1 - spread), expected, max: expected * (1 + spread) };
}

function mapSpan(s: Span, f: (x: number) => number): Span {
  return { min: f(s.min), expected: f(s.expected), max: f(s.max) };
}

function available(
  source: RangeSource,
  remainingGal: number | null,
  minutes: number,
  now: Instant,
  timing: TimingInfo,
): RangeEstimate {
  const m = span(Math.max(0, minutes), SOURCE_UNCERTAINTY[source]);
  const lap = timing.avgLapSeconds;
  return {
    source,
    available: true,
    unavailableReason: null,
    remainingGal,
    minutes: m,
    laps: lap ? mapSpan(m, (x) => Math.floor((x * 60) / lap)) : null,
    emptyAt: mapSpan(m, (x) => now + x * MIN),
  };
}

function unavailable(source: RangeSource, reason: string): RangeEstimate {
  const zero = { min: 0, expected: 0, max: 0 };
  return {
    source,
    available: false,
    unavailableReason: reason,
    remainingGal: null,
    minutes: zero,
    laps: null,
    emptyAt: zero,
  };
}

function estimateFromSource(
  kind: FuelSourceKind,
  input: CarInput,
  window: FuelWindow,
  flags: FlagPeriod[],
  now: Instant,
): RangeEstimate {
  const cfg = input.car.fuel;
  const config = cfg.sources.find((s) => s.kind === kind);
  // Time needs no data, so it cannot be turned off: it is the fallback of last resort.
  if (kind !== 'time' && config && !config.enabled) return unavailable(kind, 'Turned off');

  const baseRate = cfg.tankCapacityGal / cfg.baselineRangeMinutes;
  const driverRate = baseRate * driverFactorAt(input.stints, input.drivers, now);

  if (kind === 'time') {
    const used = baseRate * greenMinutes(window.start, now, flags, cfg, input);
    const remaining = Math.max(0, window.startFuelGal - used);
    return available(kind, remaining, remaining / driverRate, now, input.timing);
  }

  const tel = input.telemetry;
  if (tel.receivedAt === null) return unavailable(kind, 'No data');
  const ageSeconds = (now - tel.receivedAt) / 1000;
  if (ageSeconds > cfg.telemetryStaleSeconds) {
    return unavailable(kind, `No data for ${Math.round(ageSeconds / 60)} min`);
  }

  if (kind === 'levelSender') {
    if (tel.levelGal === null) return unavailable(kind, 'No data');
    const remaining = Math.max(0, tel.levelGal);
    return available(kind, remaining, remaining / driverRate, now, input.timing);
  }

  const reported = tel.usedSinceFillGal[kind];
  if (reported === undefined) return unavailable(kind, 'No data');
  const used = reported * (config?.adjustmentFactor ?? 1);
  const remaining = Math.max(0, window.startFuelGal - used);
  // Once there is enough running in this window, project with the burn rate the sensor has
  // actually seen. That picks up the driver and the conditions without being told.
  const greenSoFar = greenMinutes(window.start, tel.receivedAt, flags, cfg);
  const rate =
    greenSoFar >= MIN_MINUTES_FOR_OBSERVED_RATE && used > 0 ? used / greenSoFar : driverRate;
  return available(kind, remaining, remaining / rate, now, input.timing);
}

function cautionAdvice(
  stopCount: number,
  fullRange: number,
  raceEnd: Instant,
  now: Instant,
): CautionAdvice {
  if (stopCount === 0) {
    return {
      call: 'notNeeded',
      reason: 'No stop needed. The car can finish on what it has.',
      windowOpensAt: null,
    };
  }
  // A stop under caution is "free" once a full tank taken now still gets to the finish in
  // the same number of stops as the current plan.
  const windowOpensAt = raceEnd - stopCount * fullRange * MIN;
  const ifPitNow = Math.max(1, Math.ceil((raceEnd - now) / MIN / fullRange));
  const plural = stopCount === 1 ? 'stop' : 'stops';
  if (now >= windowOpensAt) {
    return {
      call: 'pit',
      reason: `Pit. It is still ${stopCount} ${plural} to the finish, and this one would be under caution.`,
      windowOpensAt,
    };
  }
  return {
    call: 'stay',
    reason: `Stay out. Pitting now makes it ${ifPitNow} stops instead of ${stopCount}.`,
    windowOpensAt,
  };
}

export function computeStrategy(
  input: CarInput,
  race: Race,
  flags: FlagPeriod[],
  now: Instant,
  jugSizeGal: number,
): CarStrategy {
  const cfg = input.car.fuel;
  const raceEnd = race.startsAt + race.durationMinutes * MIN;
  const baseRate = cfg.tankCapacityGal / cfg.baselineRangeMinutes;
  const fullRange = cfg.baselineRangeMinutes - cfg.reserveMinutes;

  const windows = fuelWindows(input, race, flags, now);
  const current = windows[windows.length - 1];

  const estimates: RangeEstimate[] = [];
  const override = input.plan.rangeOverride;
  if (override && override.setAt <= now) {
    const left = override.minutes - greenMinutes(override.setAt, now, flags, cfg);
    estimates.push(available('manual', null, left, now, input.timing));
  }
  const kinds = cfg.sources.map((s) => s.kind);
  if (!kinds.includes('time')) kinds.push('time');
  for (const kind of kinds) estimates.push(estimateFromSource(kind, input, current, flags, now));
  // Time is always available, so there is always an active estimate.
  const active = estimates.find((e) => e.available)!;

  // When to pit next.
  const fuelPitBy = Math.max(now, active.emptyAt.min - cfg.reserveMinutes * MIN);
  const planned = input.plan.plannedPitAt;
  let pitBy: Instant | null = fuelPitBy;
  let pitByReason: CarStrategy['pitByReason'] = 'fuel';
  let warning: string | null = null;
  if (planned !== null && planned > now && planned < raceEnd) {
    pitBy = planned;
    pitByReason = 'planned';
    if (planned > active.emptyAt.expected) {
      warning = `Planned stop is ${Math.round((planned - active.emptyAt.expected) / MIN)} min after the fuel is expected to run out.`;
    } else if (planned > active.emptyAt.min) {
      warning = `Planned stop is ${Math.round((planned - active.emptyAt.min) / MIN)} min past the low estimate.`;
    }
  } else if (fuelPitBy >= raceEnd) {
    pitBy = null;
  }

  // Stops from there to the finish: full tanks, then only what is needed to get home.
  const projectedStops: ProjectedStop[] = [];
  let t = pitBy;
  while (t !== null && t < raceEnd && projectedStops.length < 40) {
    const need = (raceEnd - t) / MIN;
    if (need > fullRange) {
      projectedStops.push({
        at: t,
        gallons: cfg.tankCapacityGal,
        toFull: true,
        jugs: Math.ceil(cfg.tankCapacityGal / jugSizeGal),
        coversUntil: t + fullRange * MIN,
      });
      t += fullRange * MIN;
    } else {
      const gallons = Math.ceil((need + cfg.reserveMinutes) * baseRate * 2) / 2;
      const full = gallons >= cfg.tankCapacityGal * 0.9;
      projectedStops.push({
        at: t,
        gallons: full ? cfg.tankCapacityGal : gallons,
        toFull: full,
        jugs: Math.ceil((full ? cfg.tankCapacityGal : gallons) / jugSizeGal),
        coversUntil: raceEnd,
      });
      break;
    }
  }

  // Manual range has no gallons behind it, so take the best estimate that does.
  const onBoard = estimates.find((e) => e.available && e.remainingGal !== null)?.remainingGal ?? 0;
  const gallonsToFull = Math.round(Math.max(0, cfg.tankCapacityGal - onBoard) * 10) / 10;

  const stopCount = projectedStops.length;
  const minutesShortOfSavingAStop =
    stopCount === 0
      ? null
      : (raceEnd - now) / MIN -
        (active.minutes.expected + (stopCount - 1) * cfg.baselineRangeMinutes);

  return {
    carId: input.car.id,
    estimates,
    active,
    windows,
    pitBy,
    pitByReason,
    stretchTo: pitBy === null ? null : active.emptyAt.expected,
    warning,
    gallonsToFull,
    projectedStops,
    minutesShortOfSavingAStop,
    caution: cautionAdvice(stopCount, fullRange, raceEnd, now),
  };
}
