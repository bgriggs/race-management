import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { CarInput, CarStrategy, FuelAdded, FuelWindow, Instant, RangeSource } from './models';
import { PitStore } from './pit-store';
import { TipDirective, TipService } from './tip';

const MIN = 60_000;

/** Categorical colors for drivers, in fixed order (validated for the dark surface). */
const DRIVER_COLORS = ['#338ced', '#e76624', '#00a888', '#d28e05'];
const OTHER_DRIVER_COLOR = '#6b6b6b';

const SOURCE_LABEL: Record<RangeSource, string> = {
  manual: 'Set by crew',
  flowMeter: 'Flow meter',
  ecu: 'ECU',
  levelSender: 'Level sender',
  time: 'Time',
};

const FLAG_SHORT = { yellow: 'Y', code35: 'C35', code60: 'C60', red: 'Red' } as const;
const FLAG_LABEL = {
  green: 'Green',
  yellow: 'Yellow',
  code35: 'Code 35',
  code60: 'Code 60',
  red: 'Red',
} as const;

interface Bar {
  left: number;
  width: number;
  label: string;
  tip: string;
  color?: string;
}

interface Row {
  input: CarInput;
  s: CarStrategy;
  driver: string;
  stintMinutes: number | null;
  stintBars: Bar[];
  fuelPast: Bar[];
  fuelUsed: Bar;
  fuelLeft: Bar;
  fuelSpread: Bar;
  planned: Bar[];
  cautionWindow: Bar | null;
  pitBy: Bar | null;
  lastStop: string | null;
}

type Panel = { carId: string; kind: 'adjust' | 'log' };

@Component({
  selector: 'app-pit-wall',
  imports: [FormsModule, TipDirective],
  templateUrl: './pit-wall.html',
  styleUrl: './pit-wall.css',
})
export class PitWall {
  protected readonly store = inject(PitStore);
  protected readonly tip = inject(TipService).tip;
  protected readonly sourceLabel = SOURCE_LABEL;
  protected readonly flagLabel = FLAG_LABEL;

  protected readonly panel = signal<Panel | null>(null);
  // Form fields for the open panel.
  protected pitInMinutes: number | null = null;
  protected rangeMinutes: number | null = null;
  protected logFuel: 'none' | 'full' | 'partial' = 'full';
  protected logGallons = 6;
  protected logDriver = '';

  protected readonly hours = Array.from(
    { length: Math.floor(this.store.race.durationMinutes / 60) + 1 },
    (_, h) => ({
      left: (h * 60 * 100) / this.store.race.durationMinutes,
      label: `${h}:00`,
    }),
  );

  protected readonly nowLeft = computed(() => this.pct(this.store.now()));
  protected readonly remainingMinutes = computed(() =>
    Math.max(0, (this.store.raceEnd - this.store.now()) / MIN),
  );

  protected readonly flagBars = computed<(Bar & { flag: string; short: string })[]>(() =>
    this.store.flags().map((f) => {
      const end = f.end ?? this.store.now();
      return {
        ...this.bar(
          f.start,
          end,
          FLAG_LABEL[f.flag],
          `${FLAG_LABEL[f.flag]} ${this.elapsed(f.start)} to ${f.end === null ? 'now' : this.elapsed(end)} (${this.mins((end - f.start) / MIN)})`,
        ),
        flag: f.flag,
        short: FLAG_SHORT[f.flag],
      };
    }),
  );

  protected readonly rows = computed<Row[]>(() => {
    const now = this.store.now();
    const strategies = this.store.strategies();
    return this.store.inputs().map((input) => {
      const s = strategies[input.car.id];
      const name = (id: string | null) =>
        this.store.drivers.find((d) => d.id === id)?.name ?? 'Unknown driver';
      const open = input.stints.find((st) => st.end === null);
      const current = s.windows[s.windows.length - 1];
      const a = s.active;

      const stintBars = input.stints.map((st) => {
        const end = st.end ?? now;
        const slot = input.car.driverIds.indexOf(st.driverId ?? '');
        return {
          ...this.bar(
            st.start,
            end,
            name(st.driverId),
            `${name(st.driverId)}: ${this.elapsed(st.start)} to ${st.end === null ? 'now' : this.elapsed(end)} (${this.mins((end - st.start) / MIN)}), from ${st.source}`,
          ),
          color: DRIVER_COLORS[slot] ?? OTHER_DRIVER_COLOR,
        };
      });

      const fuelPast = s.windows
        .slice(0, -1)
        .map((w) =>
          this.bar(
            w.start,
            w.end!,
            this.fillLabel(w),
            `${this.fillLabel(w)} at ${this.elapsed(w.start)}, ran ${this.mins((w.end! - w.start) / MIN)}`,
          ),
        );

      const first = s.projectedStops[0];
      const opens = s.caution.windowOpensAt;
      const cautionFrom = opens === null ? null : Math.max(opens, now);

      return {
        input,
        s,
        driver: open ? name(open.driverId) : 'No driver',
        stintMinutes: open ? (now - open.start) / MIN : null,
        stintBars,
        fuelPast,
        fuelUsed: this.bar(
          current.start,
          now,
          this.fillLabel(current),
          `${this.fillLabel(current)} at ${this.elapsed(current.start)}, ${this.mins((now - current.start) / MIN)} ago`,
        ),
        fuelLeft: this.bar(
          now,
          a.emptyAt.expected,
          `${this.mins(a.minutes.expected)} left`,
          `Expected to run dry at ${this.elapsed(a.emptyAt.expected)} if it stays green`,
        ),
        fuelSpread: this.bar(
          a.emptyAt.min,
          a.emptyAt.max,
          '',
          `Could run dry between ${this.elapsed(a.emptyAt.min)} and ${this.elapsed(a.emptyAt.max)}`,
        ),
        planned: s.projectedStops.map((p) =>
          this.bar(
            p.at,
            p.coversUntil,
            this.fuelLabel(p.fuel),
            `Stop at ${this.elapsed(p.at)} (${this.clock(p.at)}): ${this.fuelLabel(p.fuel)}, about ${p.jugs} ${p.jugs === 1 ? 'jug' : 'jugs'}`,
          ),
        ),
        cautionWindow:
          cautionFrom !== null && s.pitBy !== null && cautionFrom < s.pitBy
            ? this.bar(
                cautionFrom,
                s.pitBy,
                'Caution stop is free',
                `From ${this.elapsed(cautionFrom)} a stop under caution does not add a stop`,
              )
            : null,
        pitBy: s.pitBy === null ? null : this.bar(s.pitBy, s.pitBy, '', ''),
        lastStop: first ? this.fuelLabel(s.projectedStops[s.projectedStops.length - 1].fuel) : null,
      };
    });
  });

  // ---- formatting ----

  private pct(t: Instant): number {
    const x = ((t - this.store.race.startsAt) / (this.store.race.durationMinutes * MIN)) * 100;
    return Math.min(100, Math.max(0, x));
  }

  private bar(from: Instant, to: Instant, label: string, tip: string): Bar {
    const left = this.pct(from);
    return { left, width: Math.max(0, this.pct(to) - left), label, tip };
  }

  /** Race time, as hours:minutes since the start. */
  protected elapsed(t: Instant): string {
    const m = Math.max(0, Math.round((t - this.store.race.startsAt) / MIN));
    return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;
  }

  protected clock(t: Instant): string {
    return new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  }

  protected mins(minutes: number): string {
    const m = Math.max(0, Math.round(minutes));
    return m < 60 ? `${m} min` : `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
  }

  protected minutesUntil(t: Instant): number {
    return (t - this.store.now()) / MIN;
  }

  protected round(n: number): number {
    return Math.round(n);
  }

  protected fuelLabel(fuel: FuelAdded): string {
    if (fuel.kind === 'full') return 'Full';
    if (fuel.kind === 'partial') return `+${fuel.gallons} gal`;
    return 'No fuel';
  }

  private fillLabel(w: FuelWindow): string {
    return w.fill.kind === 'raceStart' ? 'Start, full' : this.fuelLabel(w.fill);
  }

  // ---- actions ----

  protected setClock(event: Event): void {
    this.store.nowMinute.set(Number((event.target as HTMLInputElement).value));
  }

  protected toggle(carId: string, kind: Panel['kind']): void {
    const open = this.panel();
    if (open?.carId === carId && open.kind === kind) {
      this.panel.set(null);
      return;
    }
    this.pitInMinutes = null;
    this.rangeMinutes = null;
    this.logFuel = 'full';
    this.logGallons = this.store.jugSizeGal;
    this.logDriver = '';
    this.panel.set({ carId, kind });
  }

  protected isOpen(carId: string, kind: Panel['kind']): boolean {
    const open = this.panel();
    return open?.carId === carId && open.kind === kind;
  }

  protected setPlannedPit(carId: string): void {
    if (this.pitInMinutes !== null && this.pitInMinutes > 0) {
      this.store.setPlannedPit(carId, this.store.now() + this.pitInMinutes * MIN);
    }
  }

  protected setRange(carId: string): void {
    if (this.rangeMinutes !== null && this.rangeMinutes > 0)
      this.store.setRangeOverride(carId, this.rangeMinutes);
  }

  protected setAdjustment(carId: string, index: number, event: Event): void {
    this.store.setAdjustment(carId, index, Number((event.target as HTMLInputElement).value));
  }

  protected jugs(n: number): void {
    this.logFuel = 'partial';
    this.logGallons = n * this.store.jugSizeGal;
  }

  protected saveStop(carId: string): void {
    const fuel: FuelAdded =
      this.logFuel === 'partial'
        ? { kind: 'partial', gallons: this.logGallons }
        : { kind: this.logFuel };
    this.store.logStop(carId, fuel, this.logDriver || null);
    this.panel.set(null);
  }
}
