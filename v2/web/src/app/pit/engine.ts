// Pure strategy calculation: inputs in, CarStrategy out. No Angular, no I/O.
//
// This runs in the browser for now so the models and screens can be iterated on with mock
// data. The same calculation is expected to move to the server later.

import {
  CarFuelConfig,
  CarInput,
  CarStrategy,
  CautionAdvice,
  Correction,
  DriveTime,
  Driver,
  Flag,
  FlagPeriod,
  FuelSourceKind,
  FuelUsedChannel,
  FuelWindow,
  Instant,
  PitStop,
  ProjectedStop,
  Race,
  RangeEstimate,
  RangeSource,
  Span,
  Stint,
  TimingInfo,
  PitFuelEntry,
  PitFuelStatus,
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

/**
 * With no driver name from timing, a stop is taken as a driver change when the car sat in
 * the box longer than the car's configured time. The new driver is unknown until the crew
 * says who got in.
 */
export function assumeDriverChanged(stop: PitStop, cfg: CarFuelConfig): boolean {
  const limit = cfg.assumeDriverChangeAfterSeconds;
  return limit !== null && stop.pitOut !== null && (stop.pitOut - stop.pitIn) / 1000 > limit;
}

/**
 * Splits the race so far into the periods between fuel stops, tracking fuel on board. A
 * stop the car has left with no fuel recorded is taken as a fill to full until the crew
 * says otherwise.
 */
export function fuelWindows(
  input: CarInput,
  race: Race,
  flags: FlagPeriod[],
  now: Instant,
): FuelWindow[] {
  const cfg = input.car.fuel;
  const baseRate = cfg.tankCapacityGal / cfg.baselineRangeMinutes;
  const left = (s: PitStop) => s.pitOut !== null && s.pitOut <= now;
  const fuelStops = input.stops
    .filter((s) => s.pitIn <= now && (s.fuel === null ? left(s) : s.fuel.gallons > 0))
    .sort((a, b) => a.pitIn - b.pitIn);

  const windows: FuelWindow[] = [
    {
      start: race.startsAt,
      end: null,
      startFuelGal: cfg.tankCapacityGal,
      fill: null,
      stopId: null,
      assumed: false,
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
    const toFull = cfg.tankCapacityGal - before;
    const fuel = stop.fuel ?? { gallons: Math.round(toFull * 10) / 10, filledToFull: true };
    // A recorded fill to full leaves no guesswork: the tank holds its capacity, and what
    // went in is what was missing. Anything less is added to the estimate of what was on board.
    if (stop.fuel?.filledToFull) {
      prev.measuredUsedGal = prev.startFuelGal - (cfg.tankCapacityGal - stop.fuel.gallons);
    }
    windows.push({
      start: stop.pitOut ?? stop.pitIn,
      end: null,
      startFuelGal: fuel.filledToFull
        ? cfg.tankCapacityGal
        : Math.min(cfg.tankCapacityGal, before + fuel.gallons),
      fill: fuel,
      stopId: stop.id,
      assumed: stop.fuel === null,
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
  gallons: number,
  minutesGained: number,
): CautionAdvice {
  // The stops it takes to finish if the car fills up right now, counting this one.
  const stopsIfPit = Math.max(1, Math.ceil((raceEnd - now) / MIN / fullRange));
  const numbers = { stopsIfStay: stopCount, stopsIfPit, gallons, minutesGained };
  if (stopCount === 0) return { call: 'notNeeded', ...numbers, windowOpensAt: null };
  // A stop under caution is "free" once a full tank taken now still gets to the finish in
  // the same number of stops as the current plan.
  const windowOpensAt = raceEnd - stopCount * fullRange * MIN;
  return { call: now >= windowOpensAt ? 'pit' : 'stay', ...numbers, windowOpensAt };
}

/** A fill needs at least this much running behind it before it corrects anything. */
const MIN_MINUTES_FOR_CORRECTION = 5;

/**
 * Works out what the fills to full so far say the full-tank range, the sensor factors and
 * the drivers' fuel factors should have been. Between two full tanks, the gallons added are
 * exactly what was used.
 */
/** What is wrong with a list of flag periods the crew typed, and which one. */
export interface FlagPeriodProblem {
  index: number;
  kind: 'beforeStart' | 'afterNow' | 'endBeforeStart' | 'openNotLast' | 'overlap';
}

/**
 * Checks flag periods typed by the crew, in order of start time: each inside the session so
 * far, ending after it starts, not running into the next one, and only the last one still
 * out. One flag can hand over to the next at the same moment. Null when they are fine.
 */
export function flagPeriodsProblem(
  periods: FlagPeriod[],
  sessionStart: Instant,
  now: Instant,
): FlagPeriodProblem | null {
  for (let index = 0; index < periods.length; index++) {
    const p = periods[index];
    const before = periods[index - 1];
    if (p.start < sessionStart) return { index, kind: 'beforeStart' };
    if (p.start > now || (p.end !== null && p.end > now)) return { index, kind: 'afterNow' };
    if (p.end !== null && p.end <= p.start) return { index, kind: 'endBeforeStart' };
    if (p.end === null && index < periods.length - 1) return { index, kind: 'openNotLast' };
    if (before && before.end !== null && p.start < before.end) return { index, kind: 'overlap' };
  }
  return null;
}

/**
 * The gallons a stop is taken to have added when nobody recorded its fuel and a fill to full
 * was assumed: what the time model says the tank was short of full on the way in.
 */
export function assumedFillGal(windows: FuelWindow[], index: number): number {
  const w = windows[index];
  const before = windows[index - 1];
  if (!w?.assumed || !before) return 0;
  return Math.max(0, w.startFuelGal - (before.startFuelGal - (before.modelUsedGal ?? 0)));
}

/**
 * The fuel in the pits at `now`, against what the cars still need to finish the session.
 * It starts from the latest count and follows what arrived and what went into the cars
 * after it. Null until the crew has made a first entry.
 */
export function pitFuelStatus(
  entries: PitFuelEntry[],
  fills: { at: Instant; gallons: number; assumed?: boolean }[],
  strategies: CarStrategy[],
  now: Instant,
): PitFuelStatus | null {
  const past = entries.filter((e) => e.at <= now).sort((a, b) => a.at - b.at);
  if (past.length === 0) return null;
  let baseIndex = -1;
  past.forEach((e, i) => {
    if (e.kind === 'count') baseIndex = i;
  });
  const baseAt = past[Math.max(0, baseIndex)].at;
  const baseGal = baseIndex < 0 ? 0 : past[baseIndex].gallons;
  const tenth = (n: number) => Math.round(n * 10) / 10;
  const sum = (ns: number[]) => ns.reduce((a, n) => a + n, 0);

  const addedGal = sum(
    past.filter((e, i) => e.kind === 'add' && i > baseIndex).map((e) => e.gallons),
  );
  const since = fills.filter((f) => f.at > baseAt && f.at <= now);
  const usedGal = sum(since.map((f) => f.gallons));
  const assumedGal = sum(since.filter((f) => f.assumed).map((f) => f.gallons));
  const needs = strategies.map((s) => ({
    carId: s.carId,
    gallons: tenth(sum(s.projectedStops.map((p) => p.gallons))),
    stops: s.projectedStops.length,
  }));
  const onHandGal = tenth(baseGal + addedGal - usedGal);
  const neededGal = tenth(sum(needs.map((n) => n.gallons)));
  return {
    baseGal,
    baseAt,
    addedGal: tenth(addedGal),
    usedGal: tenth(usedGal),
    assumedGal: tenth(assumedGal),
    onHandGal,
    needs,
    neededGal,
    spareGal: tenth(onHandGal - neededGal),
  };
}

/** How far apart a hand-logged stop and a detected one can be and still be one visit. */
export const SAME_STOP_WINDOW_MS = 2 * 60_000;

/**
 * The stop the crew logged by hand that a detection from race data is really about, or null
 * when there is none. They are one visit when their times in the pits come within two
 * minutes of each other. With more than one candidate the nearest by time in wins.
 */
export function sameStop(
  stops: PitStop[],
  detected: { carId: string; pitIn: Instant; pitOut: Instant | null },
): PitStop | null {
  const out = detected.pitOut ?? detected.pitIn;
  const near = stops.filter(
    (s) =>
      s.source === 'manual' &&
      !s.dismissed &&
      s.carId === detected.carId &&
      s.pitIn <= out + SAME_STOP_WINDOW_MS &&
      (s.pitOut ?? s.pitIn) >= detected.pitIn - SAME_STOP_WINDOW_MS,
  );
  const gap = (s: PitStop) => Math.abs(s.pitIn - detected.pitIn);
  return near.reduce<PitStop | null>((a, s) => (a === null || gap(s) < gap(a) ? s : a), null);
}

/**
 * Time on track for each driver of a car so far, in the order the car lists its drivers.
 * Drivers who have not driven yet are included with zero, so it shows who is short of
 * seat time. Time in the pit box is not counted for anyone.
 */
export function driveTimes(input: CarInput, now: Instant): DriveTime[] {
  const stops = input.stops.filter((s) => s.pitIn <= now);
  const totals = new Map<string | null, DriveTime>();
  const row = (driverId: string | null) => {
    let r = totals.get(driverId);
    if (!r) {
      r = { driverId, onTrackMs: 0, stints: 0, longestMs: 0, inCar: false };
      totals.set(driverId, r);
    }
    return r;
  };
  for (const id of input.car.driverIds) row(id);
  for (const stint of input.stints) {
    if (stint.start > now) continue;
    const end = Math.min(stint.end ?? now, now);
    let ms = end - stint.start;
    for (const stop of stops) {
      const from = Math.max(stop.pitIn, stint.start);
      const to = Math.min(stop.pitOut ?? now, end);
      if (to > from) ms -= to - from;
    }
    const r = row(stint.driverId);
    r.onTrackMs += Math.max(0, ms);
    r.stints += 1;
    r.longestMs = Math.max(r.longestMs, ms);
    if (stint.end === null || stint.end > now) r.inCar = true;
  }
  return [...totals.values()];
}

/**
 * Channel factors from a known fill: the car used `gallonsAdded`, and each channel said it
 * used something else. 6 gallons in against an ECU reading of 5 gives the ECU 1.2.
 */
export function calibrationFactors(
  gallonsAdded: number,
  reportedUsedGal: Partial<Record<FuelUsedChannel, number>>,
): Partial<Record<FuelUsedChannel, number>> {
  const factors: Partial<Record<FuelUsedChannel, number>> = {};
  if (!(gallonsAdded > 0)) return factors;
  for (const kind of ['flowMeter', 'ecu'] as const) {
    const reading = reportedUsedGal[kind];
    if (reading !== undefined && reading > 0) factors[kind] = gallonsAdded / reading;
  }
  return factors;
}

export function calibrate(
  input: CarInput,
  race: Race,
  flags: FlagPeriod[],
  now: Instant,
): Correction[] {
  const cfg = input.car.fuel;
  const sensors = ['flowMeter', 'ecu'] as const;
  type Raw = Record<(typeof sensors)[number], number | null>;
  const stops = input.stops.filter((s) => s.pitIn <= now).sort((a, b) => a.pitIn - b.pitIn);

  // One span per pair of full tanks, starting with the full tank at the race start.
  const spans: {
    closedAt: Instant;
    measured: number;
    /** Green-equivalent minutes of running, not weighted by driver. */
    green: number;
    raw: Raw;
    /** Everyone who drove in the span. Null stands for a driver we could not name. */
    drivers: Set<string | null>;
  }[] = [];
  let from = race.startsAt;
  let measured = 0;
  let green = 0;
  let raw: Raw = { flowMeter: 0, ecu: 0 };
  let drivers = new Set<string | null>();
  // A stop with no fuel recorded leaves the gallons unknown until the next full tank.
  let unknown = false;
  for (const stop of stops) {
    if (stop.fuel === null) {
      unknown = true;
      continue;
    }
    if (stop.fuel.gallons <= 0) continue;
    green += greenMinutes(from, stop.pitIn, flags, cfg);
    measured += stop.fuel.gallons;
    for (const k of sensors) {
      const reading = stop.reportedUsedGal[k];
      // One stop without a reading leaves a hole, so the span cannot correct that sensor.
      const sum = raw[k];
      raw[k] = sum === null || reading === undefined ? null : sum + reading;
    }
    for (const st of input.stints) {
      if (st.start < stop.pitIn && (st.end ?? Infinity) > from) drivers.add(st.driverId);
    }
    from = stop.pitOut ?? stop.pitIn;
    if (stop.fuel.filledToFull) {
      if (!unknown && green >= MIN_MINUTES_FOR_CORRECTION) {
        spans.push({ closedAt: stop.pitIn, measured, green, raw, drivers });
      }
      unknown = false;
      measured = 0;
      green = 0;
      raw = { flowMeter: 0, ecu: 0 };
      drivers = new Set();
    }
  }

  const corrections: Correction[] = [];
  const sum = <T>(items: T[], f: (x: T) => number) => items.reduce((a, x) => a + f(x), 0);
  const last = <T>(items: T[]) => items[items.length - 1];

  // The car's average burn, over everyone who has driven it.
  const forBaseline = spans.filter((s) => s.closedAt > (cfg.baselineSetAt ?? -Infinity));
  if (forBaseline.length > 0) {
    const gallons = sum(forBaseline, (s) => s.measured);
    const minutes = sum(forBaseline, (s) => s.green);
    corrections.push({
      target: 'baselineRangeMinutes',
      configured: cfg.baselineRangeMinutes,
      inUse: (cfg.tankCapacityGal * minutes) / gallons,
      measuredGal: gallons,
      estimatedGal: (minutes * cfg.tankCapacityGal) / cfg.baselineRangeMinutes,
      fills: forBaseline.length,
      lastFillAt: last(forBaseline).closedAt,
    });

    // A driver's factor is their own burn against that average, from the tanks they ran
    // alone. A tank shared between drivers cannot be split, so it teaches nothing here.
    const averageRate = gallons / minutes;
    for (const driver of input.drivers) {
      const alone = forBaseline.filter((s) => s.drivers.size === 1 && s.drivers.has(driver.id));
      if (alone.length === 0) continue;
      const used = sum(alone, (s) => s.measured);
      const ran = sum(alone, (s) => s.green);
      corrections.push({
        target: 'driverFuelFactor',
        driverId: driver.id,
        configured: driver.fuelFactor,
        inUse: used / ran / averageRate,
        measuredGal: used,
        estimatedGal: ran * averageRate,
        fills: alone.length,
        lastFillAt: last(alone).closedAt,
      });
    }
  }

  for (const k of sensors) {
    const config = cfg.sources.find((s) => s.kind === k);
    if (!config) continue;
    const usable = spans.filter(
      (s) => s.closedAt > (config.factorSetAt ?? -Infinity) && (s.raw[k] ?? 0) > 0,
    );
    if (usable.length === 0) continue;
    const gallons = sum(usable, (s) => s.measured);
    const reported = sum(usable, (s) => s.raw[k]!);
    corrections.push({
      target: k,
      configured: config.adjustmentFactor,
      inUse: gallons / reported,
      measuredGal: gallons,
      estimatedGal: reported * config.adjustmentFactor,
      fills: usable.length,
      lastFillAt: last(usable).closedAt,
    });
  }
  return corrections;
}

/** The fuel config with the corrected values in place of the configured ones. */
export function applyCorrections(cfg: CarFuelConfig, corrections: Correction[]): CarFuelConfig {
  const value = (target: Correction['target']) =>
    corrections.find((c) => c.target === target)?.inUse;
  return {
    ...cfg,
    baselineRangeMinutes: value('baselineRangeMinutes') ?? cfg.baselineRangeMinutes,
    sources: cfg.sources.map((s) =>
      s.kind === 'flowMeter' || s.kind === 'ecu'
        ? { ...s, adjustmentFactor: value(s.kind) ?? s.adjustmentFactor }
        : s,
    ),
  };
}

export function computeStrategy(
  configured: CarInput,
  race: Race,
  flags: FlagPeriod[],
  now: Instant,
  jugSizeGal: number,
): CarStrategy {
  // Everything below runs on the corrected values, not the configured ones.
  const corrections = calibrate(configured, race, flags, now);
  const cfg = applyCorrections(configured.car.fuel, corrections);
  const learned = (driverId: string) =>
    corrections.find((c) => c.target === 'driverFuelFactor' && c.driverId === driverId)?.inUse;
  const input: CarInput = {
    ...configured,
    car: { ...configured.car, fuel: cfg },
    drivers: configured.drivers.map((d) => ({ ...d, fuelFactor: learned(d.id) ?? d.fuelFactor })),
  };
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
    // The level is known again at the first recorded fill to full after an assumed one.
    fuelAssumed: windows.reduce(
      (assumed, w) => (w.assumed ? true : w.fill?.filledToFull ? false : assumed),
      false,
    ),
    unrecordedStops: input.stops.filter(
      (p) => p.fuel === null && p.pitOut !== null && p.pitOut <= now,
    ),
    corrections,
    gallonsToFull,
    projectedStops,
    minutesShortOfSavingAStop,
    caution: cautionAdvice(
      stopCount,
      fullRange,
      raceEnd,
      now,
      gallonsToFull,
      Math.max(0, cfg.baselineRangeMinutes - active.minutes.expected),
    ),
  };
}
