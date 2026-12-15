import { computed, Injectable, signal } from '@angular/core';

import {
  calibrationFactors,
  computeStrategy,
  flagAt,
  sameStop,
  assumedFillGal,
  pitFuelStatus,
  flagPeriodsProblem,
} from './engine';
import {
  JUG_SIZE_GAL,
  MOCK_CARS,
  MOCK_DRIVERS,
  MOCK_EVENTS,
  MOCK_FLAGS,
  MOCK_LAP_SECONDS,
  MOCK_NOW_MINUTE,
  MOCK_ORGANIZATIONS,
  MOCK_RACE,
  MOCK_STINTS,
  MOCK_STOPS,
  mockTelemetry,
} from './mock-data';
import {
  Car,
  DetectedStop,
  CarFuelConfig,
  CarInput,
  CarStrategy,
  CrewPlan,
  Flag,
  FlagPeriod,
  Driver,
  EventEntry,
  FuelAdded,
  FuelTelemetry,
  FuelUsedChannel,
  Instant,
  PitFuelEntry,
  PitFuelStatus,
  PitStop,
  PreRaceCalibration,
  RaceEvent,
  Session,
  Stint,
} from './models';

const MIN = 60_000;
const NO_PLAN: CrewPlan = { plannedPitAt: null, rangeOverride: null };
const NO_TELEMETRY: FuelTelemetry = { receivedAt: null, usedSinceFillGal: {}, levelGal: null };

/**
 * State behind the pit wall. Mock data for now, with a movable clock so the screen can be
 * checked at any point in the race. The public shape is what a live feed would provide.
 */
@Injectable({ providedIn: 'root' })
export class PitStore {
  readonly jugSizeGal = JUG_SIZE_GAL;
  /** The team's drivers. A driver's fuel factor follows them from event to event. */
  readonly drivers = signal<Driver[]>(MOCK_DRIVERS);
  readonly organizations = MOCK_ORGANIZATIONS;

  /** Every event the team has set up, each with its sessions. There is always at least one. */
  readonly events = signal<RaceEvent[]>(MOCK_EVENTS);
  private readonly sessionId = signal(MOCK_RACE.id);
  /** The session on the pit wall. */
  readonly session = computed<Session>(() => {
    const all = this.events().flatMap((e) => e.sessions);
    return all.find((s) => s.id === this.sessionId()) ?? all[0];
  });
  readonly event = computed<RaceEvent>(
    () => this.events().find((e) => e.id === this.session().eventId) ?? this.events()[0],
  );

  /** The session as the fuel math sees it: a start and a length. */
  get race(): Session {
    return this.running();
  }
  // The session with its real start: the green flag when the crew has set it.
  private readonly running = computed<Session>(() => {
    const s = this.session();
    return s.greenFlagAt ? { ...s, startsAt: s.greenFlagAt } : s;
  });
  get raceEnd(): Instant {
    return this.race.startsAt + this.race.durationMinutes * MIN;
  }

  /** Mock clock, in minutes since the session start. */
  readonly nowMinute = signal(MOCK_NOW_MINUTE);
  readonly now = computed<Instant>(() => this.race.startsAt + this.nowMinute() * MIN);

  /** The garage. A car's fuel settings live here and are reused at every event. */
  readonly cars = signal<Car[]>(MOCK_CARS);
  // Stints, stops and flags of every session. A session sees the ones inside its own time.
  private readonly allStints = signal<Stint[]>(MOCK_STINTS);
  private readonly allStops = signal<PitStop[]>(MOCK_STOPS);
  /** The stops that count: everything except detections the crew said were not stops. */
  private readonly liveStops = computed(() => this.allStops().filter((s) => !s.dismissed));
  private readonly plans = signal<Record<string, CrewPlan>>({});
  private readonly allFlags = signal<FlagPeriod[]>(MOCK_FLAGS);

  constructor() {
    for (const event of this.events()) {
      for (const s of event.sessions) this.syncStartStints(s, event.entries);
    }
  }

  private inSession(t: Instant): boolean {
    return t >= this.race.startsAt && t <= this.raceEnd;
  }

  // Only what has happened by the mock clock is visible, and anything still running is open.
  readonly flags = computed(() => {
    const now = this.now();
    return this.allFlags()
      .filter((f) => this.inSession(f.start) && f.start <= now)
      .map((f) => ({ ...f, end: f.end !== null && f.end > now ? null : f.end }));
  });
  readonly flag = computed(() => flagAt(this.flags(), this.now()));

  readonly inputs = computed<CarInput[]>(() => {
    const now = this.now();
    const flags = this.flags();
    // Only the first mock race has a scripted car behind it to send telemetry.
    const scripted = this.race.id === MOCK_RACE.id;
    return this.event().entries.flatMap((entry) => {
      const garage = this.cars().find((c) => c.id === entry.carId);
      if (!garage) return [];
      const car = { ...garage, driverIds: entry.driverIds };
      const base = {
        car,
        drivers: this.drivers(),
        stints: this.allStints()
          .filter((s) => s.carId === car.id && this.inSession(s.start) && s.start <= now)
          .map((s) => ({ ...s, end: s.end !== null && s.end > now ? null : s.end })),
        stops: this.liveStops()
          .filter((s) => s.carId === car.id && this.inSession(s.pitIn) && s.pitIn <= now)
          .map((s) => ({ ...s, pitOut: s.pitOut !== null && s.pitOut > now ? null : s.pitOut })),
        timing: { avgLapSeconds: MOCK_LAP_SECONDS[car.id] ?? null },
        plan: this.plans()[car.id] ?? NO_PLAN,
      };
      return [{ ...base, telemetry: scripted ? mockTelemetry(base, flags, now) : NO_TELEMETRY }];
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
      const others = flags.filter((f) => !this.inSession(f.start));
      // Whatever was out ends now, and anything after now is replaced.
      const kept = flags
        .filter((f) => this.inSession(f.start) && f.start < now)
        .map((f) =>
          f.end === null || f.end > now ? { ...f, end: now, source: 'manual' as const } : f,
        );
      return flag === 'green'
        ? [...others, ...kept]
        : [...others, ...kept, { flag, start: now, end: null, source: 'manual' as const }];
    });
  }

  /**
   * Replaces the session's flag periods with the ones the crew typed. Returns false,
   * changing nothing, when they do not fit: see `flagPeriodsProblem`.
   */
  setFlagPeriods(periods: FlagPeriod[]): boolean {
    const sorted = [...periods].sort((a, b) => a.start - b.start);
    if (flagPeriodsProblem(sorted, this.race.startsAt, this.now()) !== null) return false;
    this.allFlags.update((flags) => [...flags.filter((f) => !this.inSession(f.start)), ...sorted]);
    return true;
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

  // ---- garage ----

  /** Names of the events a car is entered in. */
  carEvents(carId: string): string[] {
    return this.events()
      .filter((e) => e.entries.some((x) => x.carId === carId))
      .map((e) => e.name);
  }

  /** Names of the events a driver is entered in. */
  driverEvents(driverId: string): string[] {
    return this.events()
      .filter((e) => e.entries.some((x) => x.driverIds.includes(driverId)))
      .map((e) => e.name);
  }

  /**
   * Adds a car or replaces one. A typed range or channel factor counts as set now, so
   * earlier fills do not override it, the same as typing it under Adjust.
   */
  saveCar(car: Car): void {
    const now = this.now();
    const old = this.cars().find((c) => c.id === car.id);
    const fuel = {
      ...car.fuel,
      baselineSetAt:
        old && old.fuel.baselineRangeMinutes !== car.fuel.baselineRangeMinutes
          ? now
          : old?.fuel.baselineSetAt,
      sources: car.fuel.sources.map((s) => {
        const before = old?.fuel.sources.find((x) => x.kind === s.kind);
        return before && before.adjustmentFactor !== s.adjustmentFactor
          ? { ...s, factorSetAt: now }
          : { ...s, factorSetAt: before?.factorSetAt };
      }),
    };
    const next = { ...car, fuel };
    this.cars.update((cars) =>
      old ? cars.map((c) => (c.id === car.id ? next : c)) : [...cars, next],
    );
  }

  /** Removes a car. A car entered in an event stays. */
  deleteCar(id: string): void {
    if (this.carEvents(id).length > 0) return;
    this.cars.update((cars) => cars.filter((c) => c.id !== id));
  }

  saveDriver(driver: Driver): void {
    this.drivers.update((drivers) =>
      drivers.some((d) => d.id === driver.id)
        ? drivers.map((d) => (d.id === driver.id ? driver : d))
        : [...drivers, driver],
    );
  }

  /** Removes a driver, also as a usual driver of any car. A driver entered in an event stays. */
  deleteDriver(id: string): void {
    if (this.driverEvents(id).length > 0) return;
    this.drivers.update((drivers) => drivers.filter((d) => d.id !== id));
    this.cars.update((cars) =>
      cars.map((c) =>
        c.driverIds.includes(id) ? { ...c, driverIds: c.driverIds.filter((d) => d !== id) } : c,
      ),
    );
  }

  // ---- events and sessions ----

  /** Puts a session on the pit wall. */
  selectSession(id: string): void {
    if (id === this.session().id) return;
    this.sessionId.set(id);
    // The scripted race opens part way through, where there is something to see.
    this.nowMinute.set(id === MOCK_RACE.id ? MOCK_NOW_MINUTE : 0);
    this.plans.set({});
    this.savedToCar.set(new Set());
  }

  /**
   * The earliest thing recorded in the session on the pit wall: a stop, a flag or a driver
   * change. Null when nothing has happened yet. The start cannot move past it.
   */
  firstRecordedAt(): Instant | null {
    const start = this.race.startsAt;
    const times = [
      ...this.liveStops().map((s) => s.pitIn),
      ...this.allFlags().map((f) => f.start),
      ...this.allStints()
        .map((s) => s.start)
        .filter((t) => t > start),
    ].filter((t) => this.inSession(t));
    return times.length > 0 ? Math.min(...times) : null;
  }

  /**
   * Sets when the green flag flew, which is where the session clock and its length run
   * from. Null goes back to the scheduled start. Returns false, changing nothing, when a
   * stop, flag or driver change is already recorded before that time.
   */
  setGreenFlag(at: Instant | null): boolean {
    const session = this.session();
    const was = this.race.startsAt;
    const next = at ?? session.startsAt;
    const first = this.firstRecordedAt();
    if (first !== null && next > first) return false;
    const now = this.now();
    // Whoever started in each car started at the green flag.
    this.allStints.update((stints) =>
      stints.map((s) => (s.start === was && this.inSession(s.start) ? { ...s, start: next } : s)),
    );
    this.events.update((events) =>
      events.map((e) =>
        e.id !== session.eventId
          ? e
          : {
              ...e,
              sessions: e.sessions.map((x) =>
                x.id === session.id ? { ...x, greenFlagAt: at } : x,
              ),
            },
      ),
    );
    // The time it is now does not move with the start.
    const minute = Math.round((now - next) / MIN);
    this.nowMinute.set(Math.min(session.durationMinutes, Math.max(0, minute)));
    return true;
  }

  /** Adds an event or replaces one. A new event needs at least one session. */
  saveEvent(event: RaceEvent): void {
    this.events.update((events) =>
      events.some((e) => e.id === event.id)
        ? events.map((e) => (e.id === event.id ? event : e))
        : [...events, event],
    );
    for (const s of event.sessions) this.syncStartStints(s, event.entries);
  }

  /** Removes an event with its sessions. The last event stays. */
  deleteEvent(id: string): void {
    if (this.events().length <= 1) return;
    const showing = this.event().id === id;
    this.events.update((events) => events.filter((e) => e.id !== id));
    if (showing) this.selectSession(this.events()[0].sessions[0].id);
  }

  /** Adds a session to its event or replaces it. */
  saveSession(session: Session): void {
    const event = this.events().find((e) => e.id === session.eventId);
    if (!event) return;
    const sessions = event.sessions.some((s) => s.id === session.id)
      ? event.sessions.map((s) => (s.id === session.id ? session : s))
      : [...event.sessions, session];
    this.saveEvent({ ...event, sessions: sessions.sort((a, b) => a.startsAt - b.startsAt) });
  }

  /** Removes a session. The last session of an event stays. */
  deleteSession(session: Session): void {
    const event = this.events().find((e) => e.id === session.eventId);
    if (!event || event.sessions.length <= 1) return;
    const sessions = event.sessions.filter((s) => s.id !== session.id);
    const showing = this.session().id === session.id;
    this.events.update((events) =>
      events.map((e) => (e.id === event.id ? { ...event, sessions } : e)),
    );
    if (showing) this.selectSession(sessions[0].id);
  }

  /**
   * Makes sure every car in a session has the stint it starts on, with the driver the
   * session names. A stint that race data or the mock script put at the start is kept and
   * only its driver is set.
   */
  private syncStartStints(session: Session, entries: EventEntry[]): void {
    const startsAt = session.greenFlagAt ?? session.startsAt;
    this.allStints.update((stints) => {
      let out = stints;
      for (const { carId } of entries) {
        const id = `start-${session.id}-${carId}`;
        const driverId = session.startingDriverIds[carId] ?? null;
        const existing =
          out.find((s) => s.id === id) ??
          out.find((s) => s.carId === carId && s.start === startsAt);
        out = existing
          ? out.map((s) => (s === existing ? { ...s, start: startsAt, driverId } : s))
          : [
              ...out,
              {
                id,
                carId,
                driverId,
                start: startsAt,
                end: null,
                source: 'manual' as const,
              },
            ];
      }
      return out;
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
  logStop(
    carId: string,
    fuel: FuelAdded,
    driverId: string | null,
    note?: string,
    pitIn: Instant = this.now(),
    pitOut: Instant = pitIn,
  ): void {
    const now = this.now();
    const id = `${carId}-${pitIn}`;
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
        pitIn,
        pitOut,
        fuel,
        reportedUsedGal,
        source: 'manual',
        note,
        timesSetByCrew: pitIn !== now || pitOut !== pitIn,
      },
    ]);
    if (driverId !== null) {
      this.allStints.update((stints) => [
        ...stints.map((s) =>
          s.carId === carId &&
          this.inSession(s.start) &&
          s.start <= pitIn &&
          (s.end === null || s.end > pitIn)
            ? { ...s, end: pitIn }
            : s,
        ),
        { id: `s-${id}`, carId, driverId, start: pitIn, end: null, source: 'manual' as const },
      ]);
    }
    // A stop makes the earlier plan for this car moot.
    this.patchPlan(carId, { plannedPitAt: null, rangeOverride: null });
  }

  /**
   * Where a stop's times may sit: after the stop before it ended, or the session start, and
   * no later than the stop after it, or now. `stop` null asks for a new stop, which goes
   * after the car's last one.
   */
  stopBounds(
    carId: string,
    stop: PitStop | null,
  ): { earliest: Instant; latest: Instant; previous: PitStop | null; next: PitStop | null } {
    const now = this.now();
    const others = this.liveStops()
      .filter(
        (s) => s.carId === carId && s.id !== stop?.id && this.inSession(s.pitIn) && s.pitIn <= now,
      )
      .sort((a, b) => a.pitIn - b.pitIn);
    const at = stop?.pitIn ?? Infinity;
    const before = others.filter((s) => s.pitIn < at);
    const previous = before[before.length - 1] ?? null;
    const next = others.find((s) => s.pitIn > at) ?? null;
    return {
      earliest: previous ? (previous.pitOut ?? previous.pitIn) : this.race.startsAt,
      latest: next ? next.pitIn : now,
      previous,
      next,
    };
  }

  /**
   * Moves a stop to the times it really happened. The driver change made at the stop moves
   * with it. `pitOut` null leaves the time out alone, for a car still in the box. Returns
   * false, changing nothing, when the times do not fit between the stops around it.
   */
  moveStop(stop: PitStop, pitIn: Instant, pitOut: Instant | null): boolean {
    const stored = this.allStops().find((s) => s.id === stop.id);
    if (!stored) return false;
    const { earliest, latest } = this.stopBounds(stop.carId, stored);
    if (!(pitIn > earliest && pitIn <= latest)) return false;
    if (pitOut !== null && !(pitOut >= pitIn && pitOut <= latest)) return false;
    const was = stored.pitIn;
    // A car still in the box keeps its time out, unless the new time in passes it.
    const out = pitOut ?? (stored.pitOut !== null && stored.pitOut < pitIn ? pitIn : stored.pitOut);
    // The first correction of a detected stop keeps what race data said.
    const manual = stored.source === 'manual';
    const reportedTimes =
      stored.reportedTimes ?? (manual ? undefined : { pitIn: stored.pitIn, pitOut: stored.pitOut });
    this.allStops.update((stops) =>
      stops.map((s) =>
        s.id === stop.id
          ? { ...s, pitIn, pitOut: out, reportedTimes, timesSetByCrew: manual || undefined }
          : s,
      ),
    );
    this.moveStintEdge(stop.carId, was, pitIn);
    return true;
  }

  /** The driver change made at a stop follows the stop to its new time in. */
  private moveStintEdge(carId: string, was: Instant, to: Instant): void {
    if (was === to) return;
    this.allStints.update((stints) =>
      stints.map((s) =>
        s.carId !== carId
          ? s
          : s.start === was
            ? { ...s, start: to }
            : s.end === was
              ? { ...s, end: to }
              : s,
      ),
    );
  }

  /**
   * The fuel in the pits for the event, against what the cars need to finish the session on
   * screen. Fuel recorded at stops in any session of the event comes off it. A stop with no
   * fuel recorded comes off as the fill to full the estimates assume.
   */
  readonly pitFuel = computed<PitFuelStatus | null>(() => {
    const event = this.event();
    const now = this.now();
    const inEvent = (t: Instant) =>
      event.sessions.some((s) => {
        const start = s.greenFlagAt ?? s.startsAt;
        return t >= start && t <= start + s.durationMinutes * MIN;
      });
    const strategies = Object.values(this.strategies());
    const fills: { at: Instant; gallons: number; assumed?: boolean }[] = this.liveStops()
      .filter((s) => s.fuel !== null && s.pitIn <= now && inEvent(s.pitIn))
      .map((s) => ({ at: s.pitIn, gallons: s.fuel!.gallons }));
    for (const s of strategies) {
      s.windows.forEach((w, i) => {
        if (w.assumed) {
          fills.push({ at: w.start, gallons: assumedFillGal(s.windows, i), assumed: true });
        }
      });
    }
    return pitFuelStatus(event.pitFuel ?? [], fills, strategies, now);
  });

  /** The pit fuel entries so far by the clock, newest first. */
  readonly pitFuelLog = computed<PitFuelEntry[]>(() => {
    const now = this.now();
    return (this.event().pitFuel ?? []).filter((e) => e.at <= now).sort((a, b) => b.at - a.at);
  });

  /** Records fuel arriving in the pits, or a count of what is there now. */
  addPitFuel(kind: PitFuelEntry['kind'], gallons: number, note?: string): void {
    const at = this.now();
    this.updatePitFuel((log) => [
      ...log,
      { id: `pf-${at}-${log.length}`, at, kind, gallons, note: note?.trim() || undefined },
    ]);
  }

  deletePitFuel(id: string): void {
    this.updatePitFuel((log) => log.filter((e) => e.id !== id));
  }

  private updatePitFuel(change: (log: PitFuelEntry[]) => PitFuelEntry[]): void {
    const id = this.event().id;
    this.events.update((events) =>
      events.map((e) => (e.id === id ? { ...e, pitFuel: change(e.pitFuel ?? []) } : e)),
    );
  }

  /**
   * Takes a stop from race data: timing or the geofence. This is where the rules about who
   * wins live.
   * - Sent again for a stop already known: the times follow race data, unless the crew has
   *   corrected them, and a detection that was set aside stays set aside.
   * - For a visit the crew already logged by hand: the two become one stop. The crew's
   *   fuel, driver and note are kept. Race data's times are used unless the crew typed
   *   theirs, and then race data's are kept beside them as on any edited stop.
   * - Otherwise it is a new stop, waiting for the crew to say what fuel went in.
   */
  detectStop(detected: DetectedStop): void {
    const times = { pitIn: detected.pitIn, pitOut: detected.pitOut };
    const known = this.allStops().find((s) => s.id === detected.id);
    const logged = known ? null : sameStop(this.liveStops(), detected);
    const target = known ?? logged;
    if (!target) {
      this.allStops.update((stops) => [...stops, { ...detected, fuel: null }]);
      return;
    }
    const crewTimes = !!target.reportedTimes || !!target.timesSetByCrew;
    this.allStops.update((stops) =>
      stops.map((s) =>
        s.id !== target.id
          ? s
          : {
              ...s,
              id: detected.id,
              source: detected.source,
              timesSetByCrew: undefined,
              ...(crewTimes ? { reportedTimes: times } : times),
              // What the sensors had counted is taken from whoever saw the car come in.
              reportedUsedGal:
                Object.keys(s.reportedUsedGal).length > 0
                  ? s.reportedUsedGal
                  : detected.reportedUsedGal,
            },
      ),
    );
    if (!crewTimes) this.moveStintEdge(target.carId, target.pitIn, detected.pitIn);
  }

  /**
   * Puts an edited stop back on the times race data gave it. Returns false, changing
   * nothing, when those times no longer fit between the stops around it.
   */
  restoreStopTimes(stop: PitStop): boolean {
    const reported = this.allStops().find((s) => s.id === stop.id)?.reportedTimes;
    if (!reported || !this.moveStop(stop, reported.pitIn, reported.pitOut)) return false;
    this.allStops.update((stops) =>
      stops.map((s) => (s.id === stop.id ? { ...s, reportedTimes: undefined } : s)),
    );
    return true;
  }

  /** Records the fuel for a detected stop, or corrects the fuel on any stop. */
  recordFuel(stopId: string, fuel: FuelAdded, note?: string): void {
    this.allStops.update((stops) => stops.map((s) => (s.id === stopId ? { ...s, fuel, note } : s)));
  }

  /**
   * Sets aside a detection that was not a stop, along with the driver change assumed at it.
   * It stays set aside if race data sends it again.
   */
  dismissStop(stop: PitStop): void {
    this.setDriverAtStop(stop, null);
    this.allStops.update((stops) =>
      stops.map((s) => (s.id === stop.id ? { ...s, dismissed: true } : s)),
    );
  }

  /** The detections of a car the crew set aside in this session, oldest first. */
  dismissedStops(carId: string): PitStop[] {
    const now = this.now();
    return this.allStops()
      .filter((s) => s.dismissed && s.carId === carId && this.inSession(s.pitIn) && s.pitIn <= now)
      .sort((a, b) => a.pitIn - b.pitIn);
  }

  /** Brings back a detection that was set aside. Who got in at it has to be said again. */
  restoreStop(stopId: string): void {
    this.allStops.update((stops) =>
      stops.map((s) => (s.id === stopId ? { ...s, dismissed: undefined } : s)),
    );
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
      const mine = stints.filter((s) => s.carId === stop.carId && this.inSession(s.start));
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

  /** Every pre-race calibration done by hand, oldest first. */
  readonly calibrations = signal<PreRaceCalibration[]>([]);

  /** The latest calibration of a car in the session on the pit wall. */
  calibrationFor(carId: string): PreRaceCalibration | undefined {
    const mine = this.calibrations().filter(
      (c) => c.carId === carId && c.sessionId === this.session().id,
    );
    return mine[mine.length - 1];
  }

  /**
   * Calibrates a car's fuel channels after a pre-race session. The car started full and
   * took `gallonsAdded` to fill again. The factors go straight onto the car, so the race
   * starts from them. Later fills in a race can still correct them.
   */
  calibrate(
    carId: string,
    gallonsAdded: number,
    reportedUsedGal: Partial<Record<FuelUsedChannel, number>>,
  ): void {
    const factors = calibrationFactors(gallonsAdded, reportedUsedGal);
    if (Object.keys(factors).length === 0) return;
    const now = this.now();
    this.patchSources(carId, (sources) =>
      sources.map((s) => {
        const factor = factors[s.kind as FuelUsedChannel];
        return factor === undefined ? s : { ...s, adjustmentFactor: factor, factorSetAt: now };
      }),
    );
    this.calibrations.update((all) => [
      ...all,
      { carId, sessionId: this.session().id, at: now, gallonsAdded, reportedUsedGal, factors },
    ]);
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
