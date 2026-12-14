import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';

import {
  CarInput,
  CarStrategy,
  Correction,
  FuelSourceConfig,
  Flag,
  FuelWindow,
  Instant,
  PitStop,
  ProjectedStop,
  RangeSource,
} from './models';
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

const FLAG_SHORT = { yellow: 'Y', code: 'Code', red: 'Red' } as const;
const FLAG_LABEL = {
  green: 'Green',
  yellow: 'Yellow',
  code: 'Code 35/60',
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
  corrections: { label: string; from: string; to: string; tip: string }[];
  /** Stops the car has left with no fuel recorded, each with its place on the timeline. */
  unrecorded: {
    stop: PitStop;
    at: string;
    left: number;
    tip: string;
    /** A driver change was assumed from the time in the box, and nobody has said who got in. */
    driverUnknown: boolean;
    /** Who was driving on the way in. */
    driverBefore: string;
  }[];
}

/** `stop` is set when the log form is recording fuel for a stop that was detected earlier. */
type Panel = { carId: string; kind: 'adjust' | 'log'; stop?: PitStop };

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
  protected readonly flagChoices: Flag[] = ['green', 'yellow', 'code', 'red'];

  protected readonly panel = signal<Panel | null>(null);
  // Form fields for the open panel.
  protected pitInMinutes: number | null = null;
  protected rangeMinutes: number | null = null;
  protected logGallons: number | null = null;
  protected logFull = false;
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
            `${this.fillLabel(w)} at ${this.elapsed(w.start)}, ran ${this.mins((w.end! - w.start) / MIN)}. ${this.usedLabel(w)}`,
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
            this.stopLabel(p),
            `Stop at ${this.elapsed(p.at)} (${this.clock(p.at)}): ${p.toFull ? 'fill it, about' : 'splash of'} ${this.gal(p.gallons)} gal, ${p.jugs} ${p.jugs === 1 ? 'jug' : 'jugs'}`,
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
        corrections: s.corrections.map((c) => this.correctionRow(c)),
        unrecorded: s.unrecordedStops.map((stop) => {
          const started = input.stints.find((st) => st.start === stop.pitIn);
          const before = input.stints.find(
            (st) => st.start < stop.pitIn && (st.end === null || st.end >= stop.pitIn),
          );
          return {
            stop,
            at: this.elapsed(stop.pitIn),
            left: this.pct(stop.pitIn),
            tip: `Pitted ${this.elapsed(stop.pitIn)} to ${this.elapsed(stop.pitOut ?? stop.pitIn)} (from ${stop.source}). Fuel not recorded.`,
            driverUnknown: !!started && started.driverId === null,
            driverBefore: before ? name(before.driverId) : 'unknown',
          };
        }),
        lastStop: first ? this.stopLabel(s.projectedStops[s.projectedStops.length - 1]) : null,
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

  /** Gallons to one decimal, without a trailing zero. */
  protected gal(gallons: number): string {
    return String(Math.round(gallons * 10) / 10);
  }

  private stopLabel(p: ProjectedStop): string {
    return p.toFull ? 'Full' : `+${this.gal(p.gallons)} gal`;
  }

  private fillLabel(w: FuelWindow): string {
    if (w.fill === null) return 'Start, full';
    if (w.assumed) return 'Assumed full';
    return `+${this.gal(w.fill.gallons)} gal${w.fill.filledToFull ? ', full' : ''}`;
  }

  /** What a finished fuel window used: measured when it ended with a fill to full. */
  private usedLabel(w: FuelWindow): string {
    if (w.modelUsedGal === null) return '';
    return w.measuredUsedGal === null
      ? `Used about ${this.gal(w.modelUsedGal)} gal (estimated, not measured).`
      : `Used ${this.gal(w.measuredUsedGal)} gal, measured by the fill that followed.`;
  }

  /** One automatic correction, as a before and after with the evidence in the hover text. */
  private correctionRow(c: Correction): Row['corrections'][number] {
    const range = c.target === 'baselineRangeMinutes';
    const fmt = (x: number) => (range ? `${Math.round(x)} min` : `×${x.toFixed(2)}`);
    const driver = this.store.drivers.find((d) => d.id === c.driverId)?.name ?? 'Driver';
    const label =
      c.target === 'baselineRangeMinutes'
        ? 'Full tank range'
        : c.target === 'driverFuelFactor'
          ? `${driver} fuel use`
          : `${SOURCE_LABEL[c.target]} factor`;
    const said =
      c.target === 'baselineRangeMinutes'
        ? 'The time model'
        : c.target === 'driverFuelFactor'
          ? 'The car average'
          : 'The sensor';
    const fills = c.fills === 1 ? 'the fill' : `${c.fills} fills`;
    return {
      label,
      from: fmt(c.configured),
      to: fmt(c.inUse),
      tip: `${this.gal(c.measuredGal)} gal went in over ${fills} to full, last at ${this.elapsed(c.lastFillAt)}. ${said} said ${this.gal(c.estimatedGal)} gal for the same running.`,
    };
  }

  /** The adjustment factor the estimates are using, which a fill may have corrected. */
  protected factorInUse(s: CarStrategy, src: FuelSourceConfig): string {
    const corrected = s.corrections.find((c) => c.target === src.kind)?.inUse;
    return (corrected ?? src.adjustmentFactor).toFixed(3);
  }

  /** The numbers behind the caution call: what a fill takes, what it buys and what it costs. */
  protected cautionText(s: CarStrategy): string {
    const c = s.caution;
    const fill = `A fill takes about ${this.gal(c.gallons)} gal and adds ${this.mins(c.minutesGained)} of range.`;
    if (c.call === 'notNeeded') return `The car can finish on what it has. ${fill}`;
    if (c.stopsIfPit <= c.stopsIfStay) {
      return `${fill} Stop count stays at ${c.stopsIfStay}.`;
    }
    const free = c.windowOpensAt === null ? '' : ` Free from ${this.elapsed(c.windowOpensAt)}.`;
    return `${fill} Adds a stop: ${c.stopsIfPit} instead of ${c.stopsIfStay}.${free}`;
  }

  // ---- actions ----

  protected setClock(event: Event): void {
    this.store.nowMinute.set(Number((event.target as HTMLInputElement).value));
  }

  protected toggle(carId: string, kind: Panel['kind'], stop?: PitStop): void {
    const open = this.panel();
    if (open?.carId === carId && open.kind === kind && open.stop?.id === stop?.id) {
      this.panel.set(null);
      return;
    }
    this.pitInMinutes = null;
    this.rangeMinutes = null;
    this.logDriver = '';
    this.panel.set({ carId, kind, stop });
    this.fullTank(carId);
  }

  /** The flagged stop the open form is recording, if it belongs to this row. */
  protected stopInForm(row: Row): Row['unrecorded'][number] | undefined {
    const id = this.panel()?.stop?.id;
    return row.unrecorded.find((u) => u.stop.id === id);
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

  /** One of the car's fuel settings, typed under Adjust. Blank or nonsense is ignored. */
  protected setFuel(
    carId: string,
    key: 'tankCapacityGal' | 'baselineRangeMinutes' | 'reserveMinutes',
    event: Event,
  ): void {
    const value = Number((event.target as HTMLInputElement).value);
    if (value > 0 || (key === 'reserveMinutes' && value === 0)) {
      this.store.patchFuel(carId, { [key]: value });
    }
  }

  protected setCautionFactor(car: CarInput['car'], flag: 'yellow' | 'code', event: Event): void {
    const value = Number((event.target as HTMLInputElement).value);
    if (value >= 1) {
      this.store.patchFuel(car.id, {
        cautionRangeFactor: { ...car.fuel.cautionRangeFactor, [flag]: value },
      });
    }
  }

  /** Blank means never assume a driver change from the time in the box. */
  protected setAssumeChange(carId: string, event: Event): void {
    const text = (event.target as HTMLInputElement).value.trim();
    const value = Number(text);
    if (text === '') this.store.patchFuel(carId, { assumeDriverChangeAfterSeconds: null });
    else if (value > 0) this.store.patchFuel(carId, { assumeDriverChangeAfterSeconds: value });
  }

  /** The full-tank range the estimates are using, which a fill may have corrected. */
  protected rangeInUse(s: CarStrategy, car: CarInput['car']): string {
    const corrected = s.corrections.find((c) => c.target === 'baselineRangeMinutes')?.inUse;
    return (corrected ?? car.fuel.baselineRangeMinutes).toFixed(0);
  }

  /** After the flag: whether this car learned something worth keeping for next race. */
  protected canSaveToCar(s: CarStrategy): boolean {
    return (
      this.store.now() >= this.store.raceEnd &&
      s.corrections.some((c) => c.target !== 'driverFuelFactor')
    );
  }

  /** The default for a stop: the gallons a fill to full should take, marked as full. */
  protected fullTank(carId: string): void {
    const stop = this.panel()?.stop;
    this.logGallons = stop
      ? this.store.gallonsToFullAt(stop)
      : this.store.strategies()[carId].gallonsToFull;
    this.logFull = true;
  }

  /** The switch on the stop form: on is a fill to full, off is a splash of one jug to start. */
  protected setFull(carId: string, full: boolean): void {
    if (full) this.fullTank(carId);
    else this.jugs(1);
  }

  /** A splash of whole jugs, which does not fill the tank. */
  protected jugs(n: number): void {
    this.logGallons = n * this.store.jugSizeGal;
    this.logFull = false;
  }

  protected noFuel(): void {
    this.logGallons = 0;
    this.logFull = false;
  }

  protected saveStop(carId: string): void {
    const gallons = this.logGallons;
    if (gallons === null || !(gallons >= 0)) return;
    const fuel = { gallons, filledToFull: gallons > 0 && this.logFull };
    const stop = this.panel()?.stop;
    if (stop) {
      this.store.recordFuel(stop.id, fuel);
      // '' leaves the driver as race data has it, 'same' undoes an assumed change.
      if (this.logDriver === 'same') this.store.setDriverAtStop(stop, null);
      else if (this.logDriver) this.store.setDriverAtStop(stop, this.logDriver);
    } else {
      this.store.logStop(carId, fuel, this.logDriver || null);
    }
    this.panel.set(null);
  }
}
