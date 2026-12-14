// Backing models for pit management. See v2/docs/pit-management.md for the feature definition.
//
// Everything a person or a feed tells us (stints, pit stops, flags, config, the crew's plan)
// is an input model. Everything the system works out from them (range, pit-by time,
// projected stops, the caution call) is a derived model, at the bottom of this file.

/** A point in time, as epoch milliseconds. */
export type Instant = number;

/** Where a recorded event came from. */
export type EventSource = 'manual' | 'timing' | 'geofence' | 'assumed';

// ---------------------------------------------------------------------------------------
// Race
// ---------------------------------------------------------------------------------------

export interface Race {
  id: string;
  name: string;
  startsAt: Instant;
  durationMinutes: number;
}

/** Practice and qualifying come before a race, and their fills can calibrate the cars. */
export type SessionKind = 'practice' | 'qualifying' | 'race';

/**
 * One on-track session of an event. An event can hold several races and any number of
 * sessions before them. The pit wall shows one session at a time.
 */
export interface Session extends Race {
  eventId: string;
  kind: SessionKind;
  /**
   * When the green flag really flew, set by the crew. `startsAt` is the scheduled start.
   * Once this is set, the session clock and its length run from here instead.
   */
  greenFlagAt?: Instant | null;
  /** Who is in each car when the session starts, by car id. Null when nobody has said. */
  startingDriverIds: Record<string, string | null>;
}

/**
 * How an event is tied to Red Mist timing. Either field can be set. The event id wins when
 * both are. With only the organization, its live event is followed, which covers the time
 * before the event id is known.
 */
export interface RedMistLink {
  eventId: number | null;
  organizationId: number | null;
  /** Only for private events. Up to 6 characters. */
  accessCode: string | null;
}

export interface RedMistOrganization {
  id: number;
  name: string;
}

/** A car taking part in an event, with the drivers sharing it there. */
export interface EventEntry {
  carId: string;
  driverIds: string[];
}

/** A race weekend: where the team is, which cars and drivers it brought, and the sessions. */
export interface RaceEvent {
  id: string;
  name: string;
  /** IANA zone the session times are in, such as "America/Chicago". */
  timeZone: string;
  notes: string;
  redMist: RedMistLink;
  entries: EventEntry[];
  sessions: Session[];
  /** The log behind the fuel the team has in the pits. Empty or missing until first counted. */
  pitFuel?: PitFuelEntry[];
}

/**
 * A change to the fuel the team has in the pits for an event, apart from what goes into the
 * cars: a count of what is there, or more arriving.
 */
export interface PitFuelEntry {
  id: string;
  at: Instant;
  /** `count` says what is on hand at that moment. `add` is more fuel arriving. */
  kind: 'count' | 'add';
  gallons: number;
  note?: string;
}

/** Fuel in the pits against what the cars still need in the session on screen. */
export interface PitFuelStatus {
  /** The latest count, or zero at the first entry when nothing was ever counted. */
  baseGal: number;
  baseAt: Instant;
  /** Fuel that arrived since then. */
  addedGal: number;
  /** Fuel that went into the cars since then. */
  usedGal: number;
  /** The part of `usedGal` estimated for stops that have no fuel recorded. */
  assumedGal: number;
  onHandGal: number;
  /** What each car is expected to take at its remaining stops in this session. */
  needs: { carId: string; gallons: number; stops: number }[];
  neededGal: number;
  /** On hand minus needed. Negative when the pits will run out before the finish. */
  spareGal: number;
}

/**
 * `code` is a code 35 or a code 60. They are one flag here because they stretch the fuel
 * the same way.
 */
export type Flag = 'green' | 'yellow' | 'code' | 'red';
/** Flags under which the car keeps moving but burns less fuel. */
export type CautionFlag = 'yellow' | 'code';

/** A period that was not green. Green is the absence of a period. */
export interface FlagPeriod {
  flag: Exclude<Flag, 'green'>;
  start: Instant;
  /** Null while the flag is still out. */
  end: Instant | null;
  source: EventSource;
}

// ---------------------------------------------------------------------------------------
// Team: cars and drivers
// ---------------------------------------------------------------------------------------

export interface Driver {
  id: string;
  name: string;
  /**
   * Fuel use against the car's average: 0.95 means this driver burns 5% less. A starting
   * value, 1.0 unless known from earlier races. Once the driver has run a whole tank alone,
   * the factor in use is learned from the fill that followed (see `Correction`).
   */
  fuelFactor: number;
}

/** Where a range estimate can come from, besides the crew chief setting it by hand. */
export type FuelSourceKind = 'flowMeter' | 'ecu' | 'levelSender' | 'time';

/** The channels that count gallons used. A known amount of fuel going in calibrates them. */
export type FuelUsedChannel = 'flowMeter' | 'ecu';

/**
 * A calibration done by hand after a practice or qualifying session. The car started the
 * session full, so the gallons it took to fill it again are what it used. Each channel's
 * factor becomes those gallons over what the channel said was used.
 */
export interface PreRaceCalibration {
  carId: string;
  sessionId: string;
  at: Instant;
  gallonsAdded: number;
  /** What each channel read as fuel used, before any factor. Channels left blank are absent. */
  reportedUsedGal: Partial<Record<FuelUsedChannel, number>>;
  /** The factor each of those channels was given. */
  factors: Partial<Record<FuelUsedChannel, number>>;
}

export interface FuelSourceConfig {
  kind: FuelSourceKind;
  enabled: boolean;
  /**
   * Multiplier applied to what the sensor reports, learned from how much fuel actually
   * went in at a stop. 1.03 means the sensor reads 3% low. Unused for `time`.
   * This is the starting value: once a fill to full has been measured, the factor in use
   * is corrected automatically (see `Correction`).
   */
  adjustmentFactor: number;
  /** When the crew last typed the factor. Fills before this do not override it. */
  factorSetAt?: Instant;
}

export interface CarFuelConfig {
  tankCapacityGal: number;
  /**
   * Minutes a full tank lasts at green-flag pace with a baseline driver. A starting value,
   * corrected automatically from fills to full like the sensor factors.
   */
  baselineRangeMinutes: number;
  /** When the crew last typed the baseline. Fills before this do not override it. */
  baselineSetAt?: Instant;
  /** Margin kept in hand when recommending a pit time. */
  reserveMinutes: number;
  /** In priority order. The first enabled source with fresh data drives the range. */
  sources: FuelSourceConfig[];
  /** Range multiplier while each caution flag is out. 1.5 means fuel lasts 50% longer. */
  cautionRangeFactor: Record<CautionFlag, number>;
  /** Telemetry older than this is treated as lost and the next source takes over. */
  telemetryStaleSeconds: number;
  /**
   * When no driver name is available: assume the driver changed if the car sat in the pit
   * box longer than this. Null means always ask.
   */
  assumeDriverChangeAfterSeconds: number | null;
}

export interface Car {
  id: string;
  number: string;
  name: string;
  fuel: CarFuelConfig;
  /** Drivers assigned to this car, in rotation order. */
  driverIds: string[];
}

// ---------------------------------------------------------------------------------------
// What happened: stints and pit stops
// ---------------------------------------------------------------------------------------

/** One driver's continuous time in the car. A driver change ends it and starts the next. */
export interface Stint {
  id: string;
  carId: string;
  /** Null when we know the driver changed but not who got in. */
  driverId: string | null;
  start: Instant;
  /** Null while the stint is running. */
  end: Instant | null;
  source: EventSource;
}

/** Fuel put in the car at a stop, as the crew measured it. */
export interface FuelAdded {
  /** Gallons that went in. Zero for a stop with no fuel. */
  gallons: number;
  /**
   * True when that filled the tank. A fill to full pins the fuel on board to the tank
   * capacity and tells us how much the car really used since the last known level.
   */
  filledToFull: boolean;
}

/**
 * A visit to the pit box. A stop can add fuel, change the driver, both, or neither, so a
 * stint can span several fuel stops.
 */
export interface PitStop {
  id: string;
  carId: string;
  pitIn: Instant;
  /** Null while the car is still in the box. */
  pitOut: Instant | null;
  /**
   * Null when timing or the geofence saw the stop but the crew has not said what fuel went
   * in. Until they do, the estimates assume a full tank did, and the car is flagged.
   */
  fuel: FuelAdded | null;
  /**
   * What each fuel-used sensor had counted since the previous fuel stop, captured at pit
   * in. Empty when there was no fresh data. Compared with the gallons that went in, this is
   * what corrects the sensor's adjustment factor.
   */
  reportedUsedGal: { flowMeter?: number; ecu?: number };
  source: EventSource;
  /**
   * Set once the crew has corrected the times of a stop that race data detected: the times
   * race data gave. The crew's times win and stay, whatever race data sends afterward.
   * These are kept so the crew can go back to them.
   */
  reportedTimes?: { pitIn: Instant; pitOut: Instant | null };
  /**
   * On a stop the crew logged: they typed when it happened, where otherwise it is stamped
   * with the moment they saved it. Typed times are not replaced when race data later
   * reports the same stop.
   */
  timesSetByCrew?: boolean;
  /**
   * The crew said this detection was not a stop, such as a geofence glitch. It is left out
   * of everything, and kept only so the same detection does not come back from race data.
   */
  dismissed?: boolean;
  /** Anything else the crew wants on record for the stop, such as a tire or oil. */
  note?: string;
}

// ---------------------------------------------------------------------------------------
// Live inputs
// ---------------------------------------------------------------------------------------

/** Latest fuel readings received from the car. */
export interface FuelTelemetry {
  /** When the last sample arrived. Null if nothing has ever arrived. */
  receivedAt: Instant | null;
  /** Fuel used since the last fuel stop, as reported, before the adjustment factor. */
  usedSinceFillGal: { flowMeter?: number; ecu?: number };
  /** Fuel level sender reading. */
  levelGal: number | null;
}

export interface TimingInfo {
  /** Recent average green-flag lap. Null when there is no timing feed. */
  avgLapSeconds: number | null;
}

/** What the crew chief has decided for a car. Both are optional. */
export interface CrewPlan {
  /** "Pit this car at this time", overriding the fuel-based recommendation. */
  plannedPitAt: Instant | null;
  /** "This car has N minutes of green-flag range as of this moment." */
  rangeOverride: { minutes: number; setAt: Instant } | null;
}

/** Everything known about one car, as fed to the strategy calculation. */
export interface CarInput {
  car: Car;
  drivers: Driver[];
  stints: Stint[];
  stops: PitStop[];
  telemetry: FuelTelemetry;
  timing: TimingInfo;
  plan: CrewPlan;
}

// ---------------------------------------------------------------------------------------
// Derived
// ---------------------------------------------------------------------------------------

/** A low, most likely and high value. */
export interface Span {
  min: number;
  expected: number;
  max: number;
}

export type RangeSource = FuelSourceKind | 'manual';

export interface RangeEstimate {
  source: RangeSource;
  available: boolean;
  /** Why it is not available, for example "No data for 18 min". */
  unavailableReason: string | null;
  /** Null for sources that do not know gallons (manual range). */
  remainingGal: number | null;
  /** Minutes of green-flag running left. */
  minutes: Span;
  /** Estimated laps left. Null without timing. */
  laps: Span | null;
  /** When the tank runs dry if it stays green from now. */
  emptyAt: Span;
}

/** The time between two fuel stops (or the race start and the first one). */
export type CorrectionTarget = 'baselineRangeMinutes' | 'flowMeter' | 'ecu' | 'driverFuelFactor';

/**
 * An automatic correction learned from fills to full. Between two full tanks the gallons
 * that went in are exactly what the car used, so comparing that with what a source said
 * over the same running gives the value the source should have had.
 */
export interface Correction {
  target: CorrectionTarget;
  /** The driver, when the target is `driverFuelFactor`. */
  driverId?: string;
  /** The value the crew configured. */
  configured: number;
  /** The corrected value the estimates now use. */
  inUse: number;
  /** Gallons measured going in over the fills this is based on. */
  measuredGal: number;
  /** What the source said was used over the same running, with the configured value. */
  estimatedGal: number;
  /** How many fills to full this is based on. */
  fills: number;
  lastFillAt: Instant;
}

export interface FuelWindow {
  start: Instant;
  /** Null for the window the car is in now. */
  end: Instant | null;
  startFuelGal: number;
  /** The fuel stop that opened this window. Null for the race start, on a full tank. */
  fill: FuelAdded | null;
  /** The stop that opened this window. Null for the race start. */
  stopId: string | null;
  /** True when that stop had no fuel recorded and a fill to full was assumed. */
  assumed: boolean;
  /** For a finished window: what the time model says the car used in it. */
  modelUsedGal: number | null;
  /** For a window that ended with a fill to full: what the car really used in it. */
  measuredUsedGal: number | null;
}

export interface ProjectedStop {
  at: Instant;
  /** Gallons expected to go in. */
  gallons: number;
  /** True for a full tank, false for a splash of only what is needed to finish. */
  toFull: boolean;
  jugs: number;
  /** How far the fuel added at this stop is expected to take the car. */
  coversUntil: Instant;
}

export type CautionCall = 'pit' | 'stay' | 'notNeeded';

/** The answer to "a full course yellow or code 35/60 just came out, do we pit?". */
/**
 * What a stop would mean if a caution came out right now. The call follows one rule, pit
 * when it does not add a stop, and the numbers are there so the crew can overrule it.
 */
export interface CautionAdvice {
  call: CautionCall;
  /** Stops to the finish on the current plan. */
  stopsIfStay: number;
  /** Stops to the finish if the car fills up now, counting this one. */
  stopsIfPit: number;
  /** Gallons a fill to full would take now. */
  gallons: number;
  /** Minutes of range a fill adds over what is in the tank. */
  minutesGained: number;
  /** From this time until `pitBy`, a caution stop does not add a stop. Null if no stop is needed. */
  windowOpensAt: Instant | null;
}

export interface CarStrategy {
  carId: string;
  /** One per configured source plus manual if set, in priority order. */
  estimates: RangeEstimate[];
  /** The estimate driving everything else. */
  active: RangeEstimate;
  windows: FuelWindow[];
  /** When to pit next. Null if the car can finish on what it has. */
  pitBy: Instant | null;
  pitByReason: 'planned' | 'fuel';
  /**
   * The latest the car could stay out: when the fuel is expected to run dry, with no
   * reserve. `pitBy` from fuel is the low estimate minus the reserve, so the gap between
   * the two is the risk the crew takes by stretching. Null when no stop is needed.
   */
  stretchTo: Instant | null;
  /** Set when the crew's planned pit time is later than the fuel is likely to last. */
  warning: string | null;
  /**
   * Stops the car has left with no fuel recorded. The one thing that flags a car for
   * attention: the estimates after such a stop assume it left with a full tank.
   */
  unrecordedStops: PitStop[];
  /** True while the fuel on board rests on that assumption, not on a recorded fill. */
  fuelAssumed: boolean;
  /** What fills to full have corrected so far in this race. Empty until the first one. */
  corrections: Correction[];
  /** Gallons a fill to full would take right now. The default amount when logging a stop. */
  gallonsToFull: number;
  projectedStops: ProjectedStop[];
  /**
   * How many more minutes of range would let the car drop one of the projected stops.
   * Zero or less means it is already possible with no margin. Null if no stops remain.
   */
  minutesShortOfSavingAStop: number | null;
  caution: CautionAdvice;
}

/** How much one driver has driven a car in a session. */
export interface DriveTime {
  /** Null for stints where nobody has said who was driving. */
  driverId: string | null;
  /** Time on track, which leaves out time the car sat in the pit box. */
  onTrackMs: number;
  /** Times the driver got in. Staying in through a fuel stop is still one stint. */
  stints: number;
  /** On-track time of the driver's longest stint. */
  longestMs: number;
  inCar: boolean;
}

/** A pit stop as timing or the geofence reports it, before the crew has said anything. */
export interface DetectedStop {
  id: string;
  carId: string;
  pitIn: Instant;
  pitOut: Instant | null;
  source: Exclude<EventSource, 'manual'>;
  reportedUsedGal: PitStop['reportedUsedGal'];
}
