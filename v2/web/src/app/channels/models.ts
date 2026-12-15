import { Instant } from '../pit/models';

/**
 * What a telemetry channel is: its name, what it measures and how to show it. A car's
 * configuration lists the channels that car sends. The same channel on two cars shares one
 * definition, so a table column lines up across cars.
 */
export interface ChannelDefinition {
  /** Stable across cars and tiers. A GUID in the real configuration. */
  id: string;
  name: string;
  /** Short name for tight spaces, six characters at most. */
  abbreviation: string;
  category: string;
  /** True for a standard channel the system defines, false for one the team made. */
  isReserved: boolean;
  /** What is measured, such as Temperature, Pressure or Speed. */
  dataType: string;
  /** The unit values are shown in, as a short label. Empty for a unitless channel. */
  unit: string;
  decimals: number;
  /** How long a value stays good without an update. */
  timeoutMs: number;
}

/** The latest value of one channel on one car. */
export interface ChannelValue {
  value: number;
  at: Instant;
}

/** One column of the telemetry table, as the user set it up. */
export interface ChannelColumn {
  channelId: string;
  /** The user's own heading. Null shows the channel's name. */
  nameOverride: string | null;
}

/**
 * Whether a car is sending. `lost` is a car that was sending and stopped, so its values are
 * the last ones heard. `none` is a car with no telemetry set up.
 */
export type CarLink = 'connected' | 'lost' | 'none';

/** A car's line in the telemetry table. */
export interface CarChannels {
  carId: string;
  number: string;
  link: CarLink;
  /** When the car was last heard from. Null when it never was. */
  lastAt: Instant | null;
  /** By channel id. A channel the car does not send has no entry. */
  values: Record<string, ChannelValue | undefined>;
}

/** A channel in the picker, with the cars that send it. */
export interface ChannelChoice {
  channel: ChannelDefinition;
  carNumbers: string[];
}
