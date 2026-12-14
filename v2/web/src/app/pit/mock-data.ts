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
  FuelTelemetry,
  Instant,
  PitStop,
  Race,
  Stint,
} from './models';

const MIN = 60_000;
const START = new Date(2027, 0, 23, 9, 0, 0).getTime();
/** Race minute to instant. */
const at = (minute: number): Instant => START + minute * MIN;

export const JUG_SIZE_GAL = 6;
export const MOCK_NOW_MINUTE = 190;

export const MOCK_RACE: Race = {
  id: 'race-1',
  name: 'Mock 8 Hour',
  startsAt: START,
  durationMinutes: 480,
};

export const MOCK_FLAGS: FlagPeriod[] = [
  { flag: 'yellow', start: at(62), end: at(74), source: 'timing' },
  { flag: 'red', start: at(128), end: at(139), source: 'timing' },
  { flag: 'code60', start: at(163), end: at(170), source: 'timing' },
];

export const MOCK_DRIVERS: Driver[] = [
  { id: 'd-brian', name: 'Brian', fuelFactor: 1.0 },
  { id: 'd-alex', name: 'Alex', fuelFactor: 0.94 },
  { id: 'd-sam', name: 'Sam', fuelFactor: 1.05 },
  { id: 'd-dana', name: 'Dana', fuelFactor: 1.0 },
  { id: 'd-lee', name: 'Lee', fuelFactor: 1.04 },
  { id: 'd-pat', name: 'Pat', fuelFactor: 1.0 },
  { id: 'd-kim', name: 'Kim', fuelFactor: 0.95 },
];

const CAUTION = { yellow: 1.5, code35: 1.5, code60: 1.5 };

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

export const MOCK_STINTS: Stint[] = [
  { id: 's1', carId: 'car-42', driverId: 'd-brian', start: at(0), end: at(98), source: 'timing' },
  { id: 's2', carId: 'car-42', driverId: 'd-alex', start: at(98), end: null, source: 'timing' },
  { id: 's3', carId: 'car-7', driverId: 'd-dana', start: at(0), end: at(158), source: 'timing' },
  { id: 's4', carId: 'car-7', driverId: 'd-lee', start: at(158), end: null, source: 'manual' },
  { id: 's5', carId: 'car-119', driverId: 'd-pat', start: at(0), end: at(84), source: 'manual' },
  { id: 's6', carId: 'car-119', driverId: 'd-kim', start: at(84), end: null, source: 'assumed' },
];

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

type History = Pick<CarInput, 'car' | 'drivers' | 'stints' | 'stops'>;

/** The fuel really on board at `t`, and what was really used since the last fuel stop. */
function trueFuel(h: History, flags: FlagPeriod[], t: Instant): { used: number; level: number } {
  const cfg = h.car.fuel;
  const rate = (cfg.tankCapacityGal / cfg.baselineRangeMinutes) * TRUTH[h.car.id].burnFactor;
  const burned = (from: Instant, to: Instant) => rate * greenMinutes(from, to, flags, cfg, h);
  let level = cfg.tankCapacityGal;
  let from = MOCK_RACE.startsAt;
  const fuelStops = h.stops
    .filter((s) => s.fuel.gallons > 0 && s.pitIn <= t)
    .sort((a, b) => a.pitIn - b.pitIn);
  for (const stop of fuelStops) {
    level = Math.max(0, level - burned(from, stop.pitIn));
    level = stop.fuel.filledToFull
      ? cfg.tankCapacityGal
      : Math.min(cfg.tankCapacityGal, level + stop.fuel.gallons);
    from = stop.pitOut ?? stop.pitIn;
  }
  const used = burned(from, t);
  return { used, level: Math.max(0, level - used) };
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
  if (!hasSensors) return { receivedAt: null, usedSinceFillGal: {}, levelGal: null };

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
}

const SCRIPT: ScriptedStop[] = [
  // #42: one full stop with a driver change.
  { id: 'p1', carId: 'car-42', pitIn: at(98), pitOut: at(100), fill: 'full', source: 'geofence' },
  // #7: a stop-and-go for fuel in the middle of Dana's stint, then a driver change with no fuel.
  { id: 'p2', carId: 'car-7', pitIn: at(112), pitOut: at(113.5), fill: 'full', source: 'geofence' },
  { id: 'p3', carId: 'car-7', pitIn: at(158), pitOut: at(160), fill: 0, source: 'geofence' },
  // #119: full stop with a driver change, then a splash taken under the code 60.
  { id: 'p4', carId: 'car-119', pitIn: at(84), pitOut: at(86), fill: 'full', source: 'manual' },
  { id: 'p5', carId: 'car-119', pitIn: at(166), pitOut: at(167), fill: 6, source: 'manual' },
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
    stops.push({
      id: s.id,
      carId: s.carId,
      pitIn: s.pitIn,
      pitOut: s.pitOut,
      fuel: { gallons, filledToFull: s.fill === 'full' },
      reportedUsedGal: lostAt !== null && s.pitIn > lostAt ? {} : sensorReadings(car, fuel.used),
      source: s.source,
    });
  }
  return stops;
}

export const MOCK_STOPS: PitStop[] = buildStops();
