// Mock race used to iterate on the pit wall before there is a backend.
// Three cars that exercise the cases in v2/docs/pit-management.md:
//   #42  flow meter and ECU, both reporting
//   #7   ECU and level sender, but the car has gone quiet (comms lost)
//   #119 no fuel telemetry at all, time only

import { fuelWindows, greenMinutes } from './engine';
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
        { kind: 'flowMeter', enabled: true, adjustmentFactor: 1.03 },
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

export const MOCK_STOPS: PitStop[] = [
  // #42: one full stop with a driver change.
  {
    id: 'p1',
    carId: 'car-42',
    pitIn: at(98),
    pitOut: at(100),
    fuel: { gallons: 13, filledToFull: true },
    source: 'geofence',
  },
  // #7: a stop-and-go for fuel in the middle of Dana's stint, then a driver change with no fuel.
  {
    id: 'p2',
    carId: 'car-7',
    pitIn: at(112),
    pitOut: at(113.5),
    fuel: { gallons: 15.9, filledToFull: true },
    source: 'geofence',
  },
  {
    id: 'p3',
    carId: 'car-7',
    pitIn: at(158),
    pitOut: at(160),
    fuel: { gallons: 0, filledToFull: false },
    source: 'geofence',
  },
  // #119: full stop with a driver change, then a splash taken under the code 60.
  {
    id: 'p4',
    carId: 'car-119',
    pitIn: at(84),
    pitOut: at(86),
    fuel: { gallons: 11.5, filledToFull: true },
    source: 'manual',
  },
  {
    id: 'p5',
    carId: 'car-119',
    pitIn: at(166),
    pitOut: at(167),
    fuel: { gallons: 6, filledToFull: false },
    source: 'manual',
  },
];

export const MOCK_LAP_SECONDS: Record<string, number | null> = {
  'car-42': 128,
  'car-7': 131,
  'car-119': 134,
};

/** What each mock car really does, hidden from the strategy calculation. */
const TRUTH: Record<string, { burnFactor: number; commsLostAt: Instant | null }> = {
  'car-42': { burnFactor: 0.97, commsLostAt: null },
  'car-7': { burnFactor: 1.04, commsLostAt: at(172) },
  'car-119': { burnFactor: 1.0, commsLostAt: null },
};

/** Fakes the fuel readings a car would be sending at `now`. */
export function mockTelemetry(
  input: Omit<CarInput, 'telemetry'>,
  flags: FlagPeriod[],
  now: Instant,
): FuelTelemetry {
  const cfg = input.car.fuel;
  const kinds = cfg.sources.map((s) => s.kind);
  const hasSensors = kinds.some((k) => k !== 'time');
  if (!hasSensors) return { receivedAt: null, usedSinceFillGal: {}, levelGal: null };

  const truth = TRUTH[input.car.id];
  const sampleAt = truth.commsLostAt !== null && now > truth.commsLostAt ? truth.commsLostAt : now;
  const empty: FuelTelemetry = { receivedAt: null, usedSinceFillGal: {}, levelGal: null };
  const window = fuelWindows({ ...input, telemetry: empty }, MOCK_RACE, flags, sampleAt).at(-1)!;
  const baseRate = cfg.tankCapacityGal / cfg.baselineRangeMinutes;
  const usedTrue =
    baseRate * truth.burnFactor * greenMinutes(window.start, sampleAt, flags, cfg, input);

  const telemetry: FuelTelemetry = { receivedAt: sampleAt, usedSinceFillGal: {}, levelGal: null };
  for (const source of cfg.sources) {
    if (source.kind === 'flowMeter' || source.kind === 'ecu') {
      // Report so that applying the adjustment factor lands back on the truth.
      telemetry.usedSinceFillGal[source.kind] = usedTrue / source.adjustmentFactor;
    }
    if (source.kind === 'levelSender') {
      const slosh = 0.8 * Math.sin(sampleAt / 97_000);
      telemetry.levelGal = Math.max(0, window.startFuelGal - usedTrue + slosh);
    }
  }
  return telemetry;
}
