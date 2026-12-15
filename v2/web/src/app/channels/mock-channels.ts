import { ChannelDefinition } from './models';

const reserved = (
  name: string,
  abbreviation: string,
  category: string,
  dataType: string,
  unit: string,
  decimals = 0,
): ChannelDefinition => ({
  id: name,
  name,
  abbreviation,
  category,
  isReserved: true,
  dataType,
  unit,
  decimals,
  timeoutMs: 3000,
});

/** A cut of the standard channel list from the old system, with the same names. */
export const MOCK_CHANNELS: ChannelDefinition[] = [
  reserved('CoolantTemp', 'COOLNT', 'Car Temps', 'Temperature', '°F'),
  reserved('OilTemp', 'OILT', 'Car Temps', 'Temperature', '°F'),
  reserved('TransTemp', 'TRANST', 'Car Temps', 'Temperature', '°F'),
  reserved('DiffTemp', 'DIFFT', 'Car Temps', 'Temperature', '°F'),
  reserved('AirTemp', 'AIRTMP', 'Car Temps', 'Temperature', '°F'),
  reserved('OilPress', 'OILP', 'Car Pressures', 'Pressure', 'psi'),
  reserved('FuelPress', 'FUELP', 'Car Pressures', 'Pressure', 'psi'),
  reserved('TireFLPress', 'TIREFL', 'Car Pressures', 'Pressure', 'psi', 1),
  reserved('TireFRPress', 'TIREFR', 'Car Pressures', 'Pressure', 'psi', 1),
  reserved('TireRLPress', 'TIRERL', 'Car Pressures', 'Pressure', 'psi', 1),
  reserved('TireRRPress', 'TIRERR', 'Car Pressures', 'Pressure', 'psi', 1),
  reserved('FuelLevel', 'FL', 'Fuel', 'Volume', 'gal', 1),
  reserved('FuelUsed', 'FLUSED', 'Fuel', 'Volume', 'gal', 1),
  reserved('FuelConsumption', 'FLCONS', 'Fuel', 'VolumeFlow', 'gal/min', 3),
  reserved('FuelRangeMinutes', 'FLRMIN', 'Fuel', 'Duration', 'min'),
  reserved('BrakePress', 'BRKPRS', 'Brakes', 'Pressure', 'psi'),
  reserved('TotalPowerCurrent', 'TOTPOW', 'PDM', 'ElectricCurrent', 'A', 1),
  reserved('FuelPumpCurrent', 'FULPMP', 'PDM', 'ElectricCurrent', 'A', 1),
  reserved('RadiatorFanCurrent', 'RADFAN', 'PDM', 'ElectricCurrent', 'A', 1),
  reserved('CoolshirtCurrent', 'COOLSH', 'PDM', 'ElectricCurrent', 'A', 1),
  reserved('GPSSpeed', 'GPSSP', 'Speed', 'Speed', 'mph'),
  reserved('WheelSpeed', 'WHLSP', 'Speed', 'Speed', 'mph'),
  reserved('ThrottlePosition', 'THROT', 'Engine', 'Ratio', '%'),
  reserved('CurrentStintMinutes', 'STMIN', 'Race', 'Duration', 'min'),
  // Channels a team defined for itself.
  {
    id: 'BatteryVolts',
    name: 'BatteryVolts',
    abbreviation: 'BATT',
    category: 'Electrical',
    isReserved: false,
    dataType: 'ElectricPotential',
    unit: 'V',
    decimals: 1,
    timeoutMs: 3000,
  },
  {
    id: 'BoostPress',
    name: 'BoostPress',
    abbreviation: 'BOOST',
    category: 'Engine',
    isReserved: false,
    dataType: 'Pressure',
    unit: 'psi',
    decimals: 1,
    timeoutMs: 3000,
  },
];

const ALL = MOCK_CHANNELS.map((c) => c.id);
const without = (...ids: string[]) => ALL.filter((id) => !ids.includes(id));

/**
 * The channels each mock car sends, standing in for its car configuration. A car that is
 * not listed has no telemetry.
 */
export const MOCK_CAR_CHANNELS: Record<string, string[]> = {
  'car-42': without('BoostPress'),
  'car-7': without('TransTemp', 'DiffTemp', 'CoolshirtCurrent', 'BoostPress'),
  'car-119': without(
    'TireFLPress',
    'TireFRPress',
    'TireRLPress',
    'TireRRPress',
    'FuelLevel',
    'FuelUsed',
    'FuelConsumption',
    'WheelSpeed',
  ),
};

/** The columns a user starts with. */
export const DEFAULT_COLUMNS = [
  'CoolantTemp',
  'OilTemp',
  'OilPress',
  'FuelPress',
  'FuelLevel',
  'FuelUsed',
];

/**
 * A plausible running value for each mock channel: where it sits, how far it wanders with
 * the session clock, how long a swing takes in minutes, and how much it flickers live.
 */
export const MOCK_PROFILE: Record<
  string,
  { base: number; swing: number; minutes: number; live: number }
> = {
  CoolantTemp: { base: 198, swing: 8, minutes: 11, live: 0.6 },
  OilTemp: { base: 232, swing: 10, minutes: 17, live: 0.6 },
  TransTemp: { base: 205, swing: 9, minutes: 23, live: 0.5 },
  DiffTemp: { base: 215, swing: 12, minutes: 29, live: 0.5 },
  AirTemp: { base: 84, swing: 4, minutes: 60, live: 0.2 },
  OilPress: { base: 62, swing: 6, minutes: 3, live: 2.5 },
  FuelPress: { base: 58, swing: 1.5, minutes: 5, live: 0.6 },
  TireFLPress: { base: 31.5, swing: 1.2, minutes: 19, live: 0.1 },
  TireFRPress: { base: 31.9, swing: 1.2, minutes: 21, live: 0.1 },
  TireRLPress: { base: 30.4, swing: 1.0, minutes: 23, live: 0.1 },
  TireRRPress: { base: 30.8, swing: 1.0, minutes: 25, live: 0.1 },
  FuelConsumption: { base: 0.135, swing: 0.01, minutes: 7, live: 0.004 },
  BrakePress: { base: 420, swing: 380, minutes: 0.4, live: 120 },
  TotalPowerCurrent: { base: 38, swing: 5, minutes: 9, live: 1.5 },
  FuelPumpCurrent: { base: 8.4, swing: 0.4, minutes: 13, live: 0.2 },
  RadiatorFanCurrent: { base: 11, swing: 3, minutes: 6, live: 0.4 },
  CoolshirtCurrent: { base: 4.2, swing: 0.3, minutes: 15, live: 0.1 },
  GPSSpeed: { base: 88, swing: 34, minutes: 0.55, live: 9 },
  WheelSpeed: { base: 89, swing: 34, minutes: 0.55, live: 9 },
  ThrottlePosition: { base: 62, swing: 36, minutes: 0.35, live: 14 },
  BatteryVolts: { base: 13.8, swing: 0.2, minutes: 14, live: 0.05 },
  BoostPress: { base: 14, swing: 5, minutes: 0.45, live: 2 },
};
