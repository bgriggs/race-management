import { computed, inject, Injectable, signal } from '@angular/core';

import { Instant } from '../pit/models';
import { PitStore } from '../pit/pit-store';
import { DEFAULT_COLUMNS, MOCK_CAR_CHANNELS, MOCK_CHANNELS, MOCK_PROFILE } from './mock-channels';
import {
  CarChannels,
  CarLink,
  ChannelChoice,
  ChannelColumn,
  ChannelDefinition,
  ChannelValue,
} from './models';

const MIN = 60_000;
const COLUMNS_KEY = 'pit.channelColumns';

/** A steady number between 0 and 1 from a string, so each car and channel differs. */
function unit(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return (h >>> 0) / 4294967295;
}

function readColumns(): ChannelColumn[] | null {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(COLUMNS_KEY) ?? 'null');
    if (!Array.isArray(saved)) return null;
    return saved
      .filter((c): c is ChannelColumn => typeof c?.channelId === 'string')
      .map((c) => ({
        channelId: c.channelId,
        nameOverride: typeof c.nameOverride === 'string' ? c.nameOverride : null,
      }));
  } catch {
    return null;
  }
}

/**
 * The channel framework behind the telemetry table: the channel definitions, which cars
 * send which channels, the latest values, and the columns the user chose. Mock data for
 * now. The public shape is what the car configurations and the live feed would provide.
 */
@Injectable({ providedIn: 'root' })
export class ChannelStore {
  private readonly pit = inject(PitStore);

  /** Every channel any of the team's cars is set up to send. */
  readonly definitions = signal<ChannelDefinition[]>(MOCK_CHANNELS);
  private readonly byId = computed(() => new Map(this.definitions().map((c) => [c.id, c])));
  /** The channels each car sends, by car id. */
  private readonly carChannels = signal<Record<string, string[]>>(MOCK_CAR_CHANNELS);

  /** The user's columns, left to right. Kept in the browser until there is a backend. */
  readonly columns = signal<ChannelColumn[]>(
    readColumns() ?? DEFAULT_COLUMNS.map((channelId) => ({ channelId, nameOverride: null })),
  );

  /**
   * Bumped about once a second by whoever is showing live values, so the mock numbers
   * flicker the way a live feed does. A real feed replaces this.
   */
  readonly pulse = signal(0);

  definition(channelId: string): ChannelDefinition | undefined {
    return this.byId().get(channelId);
  }

  /** The heading of a column: the user's own, else the channel's name. */
  label(column: ChannelColumn): string {
    return column.nameOverride ?? this.definition(column.channelId)?.name ?? column.channelId;
  }

  /** The cars entered in the active event, in entry order. */
  private readonly eventCars = computed(() => {
    const cars = this.pit.cars();
    return this.pit
      .event()
      .entries.map((e) => cars.find((c) => c.id === e.carId))
      .filter((c) => c !== undefined);
  });

  /** One line per car of the active event, with the latest value of every channel it sends. */
  readonly cars = computed<CarChannels[]>(() => {
    const now = this.pit.now();
    const pulse = this.pulse();
    const inputs = this.pit.inputs();
    const strategies = this.pit.strategies();
    const sent = this.carChannels();

    return this.eventCars().map((car) => {
      const ids = sent[car.id];
      if (!ids)
        return { carId: car.id, number: car.number, link: 'none', lastAt: null, values: {} };

      const input = inputs.find((i) => i.car.id === car.id);
      const heard = input?.telemetry.receivedAt ?? null;
      // The fuel telemetry is the one feed the mock scripts a loss of signal for.
      const lost = heard !== null && (now - heard) / 1000 > car.fuel.telemetryStaleSeconds;
      const link: CarLink = lost ? 'lost' : 'connected';
      const at = lost ? heard : now;
      const stint = input?.stints.find((s) => s.start <= at && (s.end === null || s.end > at));
      const fuel: Record<string, number | null | undefined> = {
        FuelLevel: input?.telemetry.levelGal ?? strategies[car.id]?.active.remainingGal,
        FuelUsed:
          input?.telemetry.usedSinceFillGal.ecu ?? input?.telemetry.usedSinceFillGal.flowMeter,
        FuelRangeMinutes: strategies[car.id]?.active.minutes.expected,
        CurrentStintMinutes: stint ? (at - stint.start) / MIN : null,
      };

      const values: Record<string, ChannelValue | undefined> = {};
      for (const id of ids) {
        const value = id in fuel ? fuel[id] : this.mockValue(car.id, id, at, lost ? 0 : pulse);
        if (value !== null && value !== undefined) values[id] = { value, at };
      }
      return { carId: car.id, number: car.number, link, lastAt: at, values };
    });
  });

  private mockValue(carId: string, channelId: string, at: Instant, pulse: number): number | null {
    const p = MOCK_PROFILE[channelId];
    if (!p) return null;
    const seed = unit(`${carId}/${channelId}`);
    const phase = seed * Math.PI * 2;
    const slow = Math.sin(at / MIN / p.minutes + phase);
    const live = Math.sin(pulse * 1.7 + phase * 3);
    return Math.max(0, p.base * (0.97 + seed * 0.06) + p.swing * slow + p.live * live);
  }

  /** A value as the table shows it, to the channel's decimal places. */
  format(channelId: string, value: ChannelValue | undefined): string {
    if (!value) return '—';
    return value.value.toFixed(this.definition(channelId)?.decimals ?? 0);
  }

  /** Every channel the cars of the active event send, standard ones first, then by name. */
  readonly choices = computed<ChannelChoice[]>(() => {
    const sent = this.carChannels();
    return this.definitions()
      .map((channel) => ({
        channel,
        carNumbers: this.eventCars()
          .filter((car) => sent[car.id]?.includes(channel.id))
          .map((car) => car.number),
      }))
      .filter((c) => c.carNumbers.length > 0)
      .sort(
        (a, b) =>
          Number(b.channel.isReserved) - Number(a.channel.isReserved) ||
          a.channel.name.localeCompare(b.channel.name),
      );
  });

  isShown(channelId: string): boolean {
    return this.columns().some((c) => c.channelId === channelId);
  }

  /** Shows a channel as the last column, or takes its column away. */
  toggleColumn(channelId: string): void {
    this.setColumns(
      this.isShown(channelId)
        ? this.columns().filter((c) => c.channelId !== channelId)
        : [...this.columns(), { channelId, nameOverride: null }],
    );
  }

  removeColumn(channelId: string): void {
    this.setColumns(this.columns().filter((c) => c.channelId !== channelId));
  }

  /** Sets the user's own heading. Blank goes back to the channel's name. */
  renameColumn(channelId: string, name: string): void {
    const nameOverride = name.trim() || null;
    this.setColumns(
      this.columns().map((c) => (c.channelId === channelId ? { ...c, nameOverride } : c)),
    );
  }

  /** Moves a column to sit just before or just after another one. */
  moveColumn(channelId: string, targetId: string, side: 'before' | 'after'): void {
    if (channelId === targetId) return;
    const moved = this.columns().find((c) => c.channelId === channelId);
    const rest = this.columns().filter((c) => c.channelId !== channelId);
    const at = rest.findIndex((c) => c.channelId === targetId);
    if (!moved || at < 0) return;
    rest.splice(side === 'after' ? at + 1 : at, 0, moved);
    this.setColumns(rest);
  }

  /** Moves a column one place left or right. */
  nudgeColumn(channelId: string, by: -1 | 1): void {
    const columns = [...this.columns()];
    const from = columns.findIndex((c) => c.channelId === channelId);
    const to = from + by;
    if (from < 0 || to < 0 || to >= columns.length) return;
    [columns[from], columns[to]] = [columns[to], columns[from]];
    this.setColumns(columns);
  }

  private setColumns(columns: ChannelColumn[]): void {
    this.columns.set(columns);
    try {
      localStorage.setItem(COLUMNS_KEY, JSON.stringify(columns));
    } catch {
      // Without storage the columns last until the page is reloaded.
    }
  }
}
