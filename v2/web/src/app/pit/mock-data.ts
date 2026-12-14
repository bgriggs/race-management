// Mock race used to iterate on the pit wall before there is a backend.
// Three cars that exercise the cases in v2/docs/pit-management.md:
//   #42  flow meter and ECU, both reporting
//   #7   ECU and level sender, but the car has gone quiet (comms lost)
//   #119 no fuel telemetry at all, time only

import { greenMinutes } from './engine';
import {
  Car,
  CarInput,
  Driver,
  FlagPeriod,
  FuelAdded,
  FuelTelemetry,
  Instant,
  PitStop,
  Race,
  RaceEvent,
  RedMistOrganization,
  Session,
  SessionKind,
  Stint,
} from './models';

const MIN = 60_000;
const START = new Date(2027, 0, 23, 9, 0, 0).getTime();
/** Race minute to instant. */
const at = (minute: number): Instant => START + minute * MIN;

export const JUG_SIZE_GAL = 6;
export const MOCK_NOW_MINUTE = 250;

export const MOCK_RACE: Race = {
  id: 'race-1',
  name: 'Mock 8 Hour',
  startsAt: START,
  durationMinutes: 480,
};

export const MOCK_FLAGS: FlagPeriod[] = [
  { flag: 'yellow', start: at(62), end: at(74), source: 'timing' },
  { flag: 'red', start: at(128), end: at(139), source: 'timing' },
  { flag: 'code', start: at(163), end: at(170), source: 'timing' },
];

// Every driver starts at 1.0. What they really burn is hidden in TRUE_DRIVER_FACTOR below,
// for the strategy calculation to learn from the fills.
export const MOCK_DRIVERS: Driver[] = [
  { id: 'd-brian', name: 'Brian', fuelFactor: 1 },
  { id: 'd-alex', name: 'Alex', fuelFactor: 1 },
  { id: 'd-sam', name: 'Sam', fuelFactor: 1 },
  { id: 'd-dana', name: 'Dana', fuelFactor: 1 },
  { id: 'd-lee', name: 'Lee', fuelFactor: 1 },
  { id: 'd-pat', name: 'Pat', fuelFactor: 1 },
  { id: 'd-kim', name: 'Kim', fuelFactor: 1 },
];

const CAUTION = { yellow: 1.5, code: 1.5 };

export const MOCK_CARS: Car[] = [
  {
    id: 'car-42',
    number: '42',
    name: 'Blue',
    driverIds: ['d-brian', 'd-alex', 'd-sam'],
    fuel: {
      tankCapacityGal: 15,
      baselineRangeMinutes: 105,
      reserveMinutes: 3,
      sources: [
        { kind: 'flowMeter', enabled: true, adjustmentFactor: 1 },
        { kind: 'ecu', enabled: true, adjustmentFactor: 0.95 },
        { kind: 'time', enabled: true, adjustmentFactor: 1 },
      ],
      cautionRangeFactor: CAUTION,
      telemetryStaleSeconds: 60,
      assumeDriverChangeAfterSeconds: 45,
    },
  },
  {
    id: 'car-7',
    number: '7',
    name: 'Red',
    driverIds: ['d-dana', 'd-lee'],
    fuel: {
      tankCapacityGal: 17,
      baselineRangeMinutes: 120,
      reserveMinutes: 3,
      sources: [
        { kind: 'ecu', enabled: true, adjustmentFactor: 0.92 },
        { kind: 'levelSender', enabled: true, adjustmentFactor: 1 },
        { kind: 'time', enabled: true, adjustmentFactor: 1 },
      ],
      cautionRangeFactor: CAUTION,
      telemetryStaleSeconds: 60,
      assumeDriverChangeAfterSeconds: 45,
    },
  },
  {
    id: 'car-119',
    number: '119',
    name: 'White',
    driverIds: ['d-pat', 'd-kim'],
    fuel: {
      tankCapacityGal: 13,
      baselineRangeMinutes: 90,
      reserveMinutes: 3,
      sources: [{ kind: 'time', enabled: true, adjustmentFactor: 1 }],
      cautionRangeFactor: CAUTION,
      telemetryStaleSeconds: 60,
      assumeDriverChangeAfterSeconds: null,
    },
  },
];

/** [car, driver or null for unknown, from minute, to minute] for the whole race. */
const STINT_SCRIPT: [string, string | null, number, number | null][] = [
  ['car-42', 'd-brian', 0, 98],
  ['car-42', 'd-alex', 98, 205],
  ['car-42', 'd-sam', 205, 305],
  ['car-42', 'd-brian', 305, null],
  ['car-7', 'd-dana', 0, 158],
  ['car-7', 'd-lee', 158, 228],
  // Timing gave no name here. The car sat two minutes, so a driver change is assumed.
  // It was Dana, who burns at the car's own rate.
  ['car-7', null, 228, 340],
  ['car-7', 'd-lee', 340, null],
  ['car-119', 'd-pat', 0, 84],
  ['car-119', 'd-kim', 84, 215],
  ['car-119', 'd-pat', 215, 300],
  ['car-119', 'd-kim', 300, 390],
  ['car-119', 'd-pat', 390, null],
];

export const MOCK_STINTS: Stint[] = STINT_SCRIPT.map(([carId, driverId, from, to], i) => ({
  id: `s${i + 1}`,
  carId,
  driverId,
  start: at(from),
  end: to === null ? null : at(to),
  source: driverId === null ? 'assumed' : carId === 'car-42' ? 'timing' : 'manual',
}));

export const MOCK_LAP_SECONDS: Record<string, number | null> = {
  'car-42': 128,
  'car-7': 131,
  'car-119': 134,
};

/** What each mock car really does, hidden from the strategy calculation. */
interface Truth {
  /** Real fuel burn against the configured baseline. */
  burnFactor: number;
  commsLostAt: Instant | null;
  /** What each sensor reports for one real gallon used. */
  sensorBias: { flowMeter?: number; ecu?: number };
}

const TRUTH: Record<string, Truth> = {
  'car-42': { burnFactor: 0.97, commsLostAt: null, sensorBias: { flowMeter: 0.97, ecu: 1.08 } },
  'car-7': { burnFactor: 1.04, commsLostAt: at(172), sensorBias: { ecu: 1.1 } },
  'car-119': { burnFactor: 0.95, commsLostAt: null, sensorBias: {} },
};

/** What each driver really burns against the car's own rate. Unlisted drivers are 1.0. */
const TRUE_DRIVER_FACTOR: Record<string, number> = {
  'd-alex': 0.94,
  'd-sam': 1.05,
  'd-lee': 1.04,
  'd-kim': 0.95,
};
const TRUE_DRIVERS: Driver[] = MOCK_DRIVERS.map((d) => ({
  ...d,
  fuelFactor: TRUE_DRIVER_FACTOR[d.id] ?? 1,
}));

type History = Pick<CarInput, 'car' | 'drivers' | 'stints' | 'stops'>;

/** The real fuel for stops the mock crew has not recorded, so the truth can still add it. */
const HIDDEN_FUEL: Record<string, FuelAdded> = {};

/**
 * The fuel really on board at `t`, and what the fuel-used sensors have really seen go by
 * since the last fuel stop the system knows about.
 */
function trueFuel(h: History, flags: FlagPeriod[], t: Instant): { used: number; level: number } {
  const cfg = h.car.fuel;
  const rate = (cfg.tankCapacityGal / cfg.baselineRangeMinutes) * TRUTH[h.car.id].burnFactor;
  const who = { stints: h.stints, drivers: TRUE_DRIVERS };
  const burned = (from: Instant, to: Instant) => rate * greenMinutes(from, to, flags, cfg, who);
  let level = cfg.tankCapacityGal;
  let used = 0;
  let from = MOCK_RACE.startsAt;
  for (const stop of [...h.stops].sort((a, b) => a.pitIn - b.pitIn)) {
    if (stop.pitIn > t) continue;
    const burn = burned(from, stop.pitIn);
    level = Math.max(0, level - burn);
    used += burn;
    const fuel = stop.fuel ?? HIDDEN_FUEL[stop.id];
    if (fuel && fuel.gallons > 0) {
      level = fuel.filledToFull
        ? cfg.tankCapacityGal
        : Math.min(cfg.tankCapacityGal, level + fuel.gallons);
    }
    // The counters start again at every stop the system takes as a fuel stop, which
    // includes one with no fuel recorded.
    if (stop.fuel === null || stop.fuel.gallons > 0) used = 0;
    from = stop.pitOut ?? stop.pitIn;
  }
  const burn = burned(from, t);
  return { used: used + burn, level: Math.max(0, level - burn) };
}

/** What the fuel-used sensors would have counted for `used` real gallons. */
function sensorReadings(car: Car, used: number): { flowMeter?: number; ecu?: number } {
  const out: { flowMeter?: number; ecu?: number } = {};
  for (const source of car.fuel.sources) {
    if (source.kind === 'flowMeter' || source.kind === 'ecu') {
      out[source.kind] = used * (TRUTH[car.id].sensorBias[source.kind] ?? 1);
    }
  }
  return out;
}

/** Fakes the fuel readings a car would be sending at `now`. */
export function mockTelemetry(h: History, flags: FlagPeriod[], now: Instant): FuelTelemetry {
  const hasSensors = h.car.fuel.sources.some((s) => s.kind !== 'time');
  // A car added in the garage has no script behind it, so it sends nothing.
  if (!hasSensors || !TRUTH[h.car.id]) {
    return { receivedAt: null, usedSinceFillGal: {}, levelGal: null };
  }

  const lostAt = TRUTH[h.car.id].commsLostAt;
  const sampleAt = lostAt !== null && now > lostAt ? lostAt : now;
  const fuel = trueFuel(h, flags, sampleAt);
  const hasLevel = h.car.fuel.sources.some((s) => s.kind === 'levelSender');
  return {
    receivedAt: sampleAt,
    usedSinceFillGal: sensorReadings(h.car, fuel.used),
    // A level sender sloshes around the real level.
    levelGal: hasLevel ? Math.max(0, fuel.level + 0.8 * Math.sin(sampleAt / 97_000)) : null,
  };
}

/** A stop as scripted for the mock race. `fill` is 'full', or the gallons of a splash. */
interface ScriptedStop {
  id: string;
  carId: string;
  pitIn: Instant;
  pitOut: Instant;
  fill: 'full' | number;
  source: PitStop['source'];
  /** False for a stop the geofence saw but the crew never entered fuel for. */
  recorded?: boolean;
  note?: string;
}

const SCRIPT: ScriptedStop[] = [
  // #42: a full tank and a new driver at every stop, then two jugs to get home.
  { id: 'p1', carId: 'car-42', pitIn: at(98), pitOut: at(100), fill: 'full', source: 'geofence' },
  {
    id: 'p2',
    carId: 'car-42',
    pitIn: at(205),
    pitOut: at(207),
    fill: 'full',
    source: 'geofence',
    note: 'Left front tire',
  },
  { id: 'p3', carId: 'car-42', pitIn: at(305), pitOut: at(307), fill: 'full', source: 'geofence' },
  { id: 'p4', carId: 'car-42', pitIn: at(405), pitOut: at(406), fill: 12, source: 'geofence' },
  // #7: a stop-and-go for fuel in the middle of Dana's stint, a driver change with no
  // fuel, so that tank is shared between two drivers, and a jug at the end.
  { id: 'p5', carId: 'car-7', pitIn: at(112), pitOut: at(113.5), fill: 'full', source: 'geofence' },
  { id: 'p6', carId: 'car-7', pitIn: at(158), pitOut: at(160), fill: 0, source: 'geofence' },
  // The crew filled it here but nobody logged the fuel, so the car is flagged.
  {
    id: 'p7',
    carId: 'car-7',
    pitIn: at(228),
    pitOut: at(230),
    fill: 'full',
    source: 'geofence',
    recorded: false,
  },
  { id: 'p8', carId: 'car-7', pitIn: at(340), pitOut: at(342), fill: 'full', source: 'geofence' },
  { id: 'p9', carId: 'car-7', pitIn: at(445), pitOut: at(446), fill: 6, source: 'geofence' },
  // #119: a splash under the code 60 in the middle of Kim's stint.
  { id: 'p10', carId: 'car-119', pitIn: at(84), pitOut: at(86), fill: 'full', source: 'manual' },
  { id: 'p11', carId: 'car-119', pitIn: at(166), pitOut: at(167), fill: 6, source: 'manual' },
  { id: 'p12', carId: 'car-119', pitIn: at(215), pitOut: at(217), fill: 'full', source: 'manual' },
  { id: 'p13', carId: 'car-119', pitIn: at(300), pitOut: at(302), fill: 'full', source: 'manual' },
  { id: 'p14', carId: 'car-119', pitIn: at(390), pitOut: at(392), fill: 'full', source: 'manual' },
];

/**
 * Turns the script into stops the way the crew would have logged them: the gallons a full
 * fill really took, and what the sensors had counted on the way in.
 */
function buildStops(): PitStop[] {
  const stops: PitStop[] = [];
  for (const s of [...SCRIPT].sort((a, b) => a.pitIn - b.pitIn)) {
    const car = MOCK_CARS.find((c) => c.id === s.carId)!;
    const history: History = {
      car,
      drivers: MOCK_DRIVERS,
      stints: MOCK_STINTS.filter((st) => st.carId === s.carId),
      stops: stops.filter((p) => p.carId === s.carId),
    };
    const fuel = trueFuel(history, MOCK_FLAGS, s.pitIn);
    const lostAt = TRUTH[s.carId].commsLostAt;
    const gallons =
      s.fill === 'full' ? Math.round((car.fuel.tankCapacityGal - fuel.level) * 10) / 10 : s.fill;
    const added: FuelAdded = { gallons, filledToFull: s.fill === 'full' };
    if (s.recorded === false) HIDDEN_FUEL[s.id] = added;
    stops.push({
      id: s.id,
      carId: s.carId,
      pitIn: s.pitIn,
      pitOut: s.pitOut,
      fuel: s.recorded === false ? null : added,
      reportedUsedGal: lostAt !== null && s.pitIn > lostAt ? {} : sensorReadings(car, fuel.used),
      source: s.source,
      note: s.note,
    });
  }
  return stops;
}

export const MOCK_STOPS: PitStop[] = buildStops();

// ---------------------------------------------------------------------------------------
// Events and sessions
// ---------------------------------------------------------------------------------------

/** Stand-ins for the organizations Red Mist would list. */
export const MOCK_ORGANIZATIONS: RedMistOrganization[] = [
  { id: 1, name: 'Example Endurance Series' },
  { id: 2, name: 'Sample Racing League' },
  { id: 3, name: 'Demo Club Racing' },
];

const FIRST_DRIVERS: Record<string, string | null> = Object.fromEntries(
  MOCK_CARS.map((c) => [c.id, c.driverIds[0] ?? null]),
);

function session(
  id: string,
  kind: SessionKind,
  name: string,
  startMinute: number,
  durationMinutes: number,
): Session {
  return {
    id,
    eventId: 'event-1',
    kind,
    name,
    startsAt: at(startMinute),
    durationMinutes,
    startingDriverIds: { ...FIRST_DRIVERS },
  };
}

/**
 * One weekend with a practice and qualifying on Friday and an 8 hour race on each of the
 * next two days. Only the first race is scripted. The others start empty. The event id is
 * not known yet, so the event is tied to Red Mist by its organization.
 */
export const MOCK_EVENTS: RaceEvent[] = [
  {
    id: 'event-1',
    name: 'Mock 8 Hour Weekend',
    timeZone: 'America/Chicago',
    notes: '',
    redMist: { eventId: null, organizationId: 1, accessCode: null },
    entries: MOCK_CARS.map((c) => ({ carId: c.id, driverIds: [...c.driverIds] })),
    sessions: [
      session('practice-1', 'practice', 'Practice', -18 * 60, 60),
      session('qualifying-1', 'qualifying', 'Qualifying', -16 * 60, 20),
      session(MOCK_RACE.id, 'race', 'Race 1', 0, MOCK_RACE.durationMinutes),
      session('race-2', 'race', 'Race 2', 24 * 60, 480),
    ],
    // Counted before the race. Not enough for the day, so the board shows a shortfall
    // until someone records a fuel run.
    pitFuel: [{ id: 'pf-1', at: at(-45), kind: 'count', gallons: 140, note: 'Drums and jugs' }],
  },
];
