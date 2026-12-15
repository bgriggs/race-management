import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';

import {
  CarInput,
  CarStrategy,
  Correction,
  FuelSourceConfig,
  Flag,
  FuelUsedChannel,
  FuelWindow,
  Instant,
  PitStop,
  ProjectedStop,
  RangeSource,
  Session,
  FlagPeriod,
} from './models';
import { calibrationFactors, driveTimes, flagPeriodsProblem } from './engine';
import { ChannelTable } from '../channels/channel-table';
import { ModalDirective } from './modal';
import { TimingFrame } from './timing-frame';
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
  /** The stop this bar starts at. Clicking the bar opens that stop for editing. */
  stop?: PitStop;
}

interface Row {
  input: CarInput;
  s: CarStrategy;
  driver: string;
  stintMinutes: number | null;
  stintBars: Bar[];
  fuelPast: Bar[];
  /** Stops that put no fuel in, which open no fuel window of their own. */
  noFuel: Bar[];
  fuelUsed: Bar;
  fuelLeft: Bar;
  fuelSpread: Bar;
  planned: Bar[];
  cautionWindow: Bar | null;
  pitBy: Bar | null;
  lastStop: string | null;
  corrections: { label: string; from: string; to: string; tip: string }[];
  /** The stop the car is in right now, with how long it has been in the box. */
  inPits: { stop: PitStop; timer: string } | null;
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

/** `stop` is set when the stop form is recording or correcting a stop that already exists. */
type Panel = { carId: string; kind: 'adjust' | 'log' | 'history' | 'calibrate'; stop?: PitStop };

const CHANNELS: readonly FuelUsedChannel[] = ['flowMeter', 'ecu'];

/** One line of a car's race log: the start, or a stop. */
interface LogRow {
  at: string;
  clock: string;
  /** Time on track since the start or the stop before. */
  ran: string;
  box: string;
  fuel: string;
  driver: string;
  note: string;
  stop?: PitStop;
  /** The crew corrected the times race data gave. */
  edited?: boolean;
}

const COLLAPSED_KEY = 'pit.collapsedCars';

/** The cars the crew left collapsed, kept in the browser so a reload does not undo it. */
function readCollapsed(): ReadonlySet<string> {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? '[]');
    return new Set(Array.isArray(ids) ? ids.filter((x) => typeof x === 'string') : []);
  } catch {
    return new Set();
  }
}

/** A flag period as the crew types it: times of day, with an empty end for a flag still out. */
interface FlagDraft {
  flag: FlagPeriod['flag'];
  start: string;
  end: string;
  /** The period this row started as. Null for one the crew added. */
  was: FlagPeriod | null;
}

@Component({
  selector: 'app-pit-wall',
  imports: [FormsModule, RouterLink, ModalDirective, TipDirective, ChannelTable, TimingFrame],
  templateUrl: './pit-wall.html',
  styleUrls: ['./shared.css', './pit-wall.css'],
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
  protected logNote = '';
  // When the stop happened: time of day as a time input holds it (HH:mm or HH:mm:ss), and
  // how long the car sat.
  protected logAt = '';
  protected logBoxMin: number | null = 0;
  protected logBoxSec: number | null = 0;
  /** The time fields as the dialog opened, so an untouched stop is never refused. */
  private logTimeWas = '';
  /** Cars shown in the short form: the head line, when to pit, and the timeline lanes. */
  protected readonly collapsed = signal<ReadonlySet<string>>(readCollapsed());
  // The flag times dialog:
  protected readonly flagsOpen = signal(false);
  protected flagDrafts: FlagDraft[] = [];
  protected readonly cautionChoices: FlagPeriod['flag'][] = ['yellow', 'code', 'red'];
  // The pit fuel dialog:
  protected readonly pitFuelOpen = signal(false);
  protected pitFuelKind: 'count' | 'add' = 'add';
  protected pitFuelGallons: number | null = null;
  protected pitFuelNote = '';
  /** Why an edited stop could not go back to the times race data gave it. */
  protected restoreProblem = '';
  // The green flag dialog: the time of day, as a time input holds it.
  protected readonly greenOpen = signal(false);
  protected greenAt = '';
  // The pre-race calibration form.
  protected calGallons: number | null = null;
  protected calReadings: Record<FuelUsedChannel, number | null> = { flowMeter: null, ecu: null };

  /**
   * Marks along the time axis, on round clock times: every hour for a long session, down
   * to every 5 minutes for a short one.
   */
  protected readonly ticks = computed(() => {
    const { startsAt, durationMinutes } = this.store.race;
    const step = (durationMinutes <= 45 ? 5 : durationMinutes <= 180 ? 15 : 60) * MIN;
    const end = startsAt + durationMinutes * MIN;
    // Round up from local midnight, so the marks sit on the clock and not on the start.
    const midnight = new Date(startsAt).setHours(0, 0, 0, 0);
    const first = midnight + Math.ceil((startsAt - midnight) / step) * step;
    const out: { left: number; label: string }[] = [];
    for (let t = first; t <= end; t += step) {
      const onTheHour = new Date(t).getMinutes() === 0;
      out.push({
        left: this.pct(t),
        label: new Date(t).toLocaleTimeString(
          [],
          onTheHour ? { hour: 'numeric' } : { hour: 'numeric', minute: '2-digit' },
        ),
      });
    }
    return out;
  });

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
          `${FLAG_LABEL[f.flag]} ${this.clock(f.start)} to ${f.end === null ? 'now' : this.clock(end)} (${this.mins((end - f.start) / MIN)})`,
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
        this.store.drivers().find((d) => d.id === id)?.name ?? 'Unknown driver';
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
            `${name(st.driverId)}: ${this.clock(st.start)} to ${st.end === null ? 'now' : this.clock(end)} (${this.mins((end - st.start) / MIN)}), from ${st.source}`,
          ),
          color: DRIVER_COLORS[slot] ?? OTHER_DRIVER_COLOR,
        };
      });

      const fuelBar = (w: FuelWindow, end: Instant, tip: string): Bar => {
        const stop = input.stops.find((st) => st.id === w.stopId);
        const note =
          (stop?.reportedTimes
            ? ` Time edited by the crew, ${this.sourceName(stop)} had ${this.clock(stop.reportedTimes.pitIn)}.`
            : '') + (stop?.note ? ` Note: ${stop.note}.` : '');
        return {
          ...this.bar(
            w.start,
            end,
            this.fillLabel(w) + (stop?.note ? ' ✎' : ''),
            stop ? `${tip}${note} Click to edit.` : tip,
          ),
          stop,
        };
      };
      const fuelPast = s.windows
        .slice(0, -1)
        .map((w) =>
          fuelBar(
            w,
            w.end!,
            `${this.fillLabel(w)} at ${this.clock(w.start)}, ran ${this.mins((w.end! - w.start) / MIN)}. ${this.usedLabel(w)}`,
          ),
        );
      const noFuel = input.stops
        .filter((st) => st.fuel?.gallons === 0 && st.pitIn <= now)
        .map((stop) => ({
          ...this.bar(
            stop.pitIn,
            stop.pitIn,
            stop.note ? 'No fuel ✎' : 'No fuel',
            `Stop at ${this.clock(stop.pitIn)} with no fuel.${stop.note ? ` Note: ${stop.note}.` : ''} Click to edit.`,
          ),
          stop,
        }));

      const pitting = input.stops.find((st) => st.pitOut === null);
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
        noFuel,
        fuelUsed: fuelBar(
          current,
          now,
          `${this.fillLabel(current)} at ${this.clock(current.start)}, ${this.mins((now - current.start) / MIN)} ago`,
        ),
        fuelLeft: this.bar(
          now,
          a.emptyAt.expected,
          `${this.mins(a.minutes.expected)} left`,
          `Expected to run dry ${this.when(a.emptyAt.expected)} if it stays green`,
        ),
        fuelSpread: this.bar(
          a.emptyAt.min,
          a.emptyAt.max,
          '',
          `Could run dry ${this.countdown(a.emptyAt.min)} at the earliest and ${this.countdown(a.emptyAt.max)} at the latest (${this.clock(a.emptyAt.min)} to ${this.clock(a.emptyAt.max)})`,
        ),
        planned: s.projectedStops.map((p) =>
          this.bar(
            p.at,
            p.coversUntil,
            this.stopLabel(p),
            `Stop ${this.when(p.at)}: ${p.toFull ? 'fill it, about' : 'splash of'} ${this.gal(p.gallons)} gal, ${p.jugs} ${p.jugs === 1 ? 'jug' : 'jugs'}`,
          ),
        ),
        cautionWindow:
          cautionFrom !== null && s.pitBy !== null && cautionFrom < s.pitBy
            ? this.bar(
                cautionFrom,
                s.pitBy,
                'Caution stop is free',
                `A stop under caution does not add a stop, starting ${cautionFrom <= now ? 'now' : this.when(cautionFrom)}`,
              )
            : null,
        pitBy: s.pitBy === null ? null : this.bar(s.pitBy, s.pitBy, '', ''),
        corrections: s.corrections.map((c) => this.correctionRow(c)),
        inPits: pitting ? { stop: pitting, timer: this.timer(now - pitting.pitIn) } : null,
        unrecorded: s.unrecordedStops.map((stop) => {
          const started = input.stints.find((st) => st.start === stop.pitIn);
          const before = input.stints.find(
            (st) => st.start < stop.pitIn && (st.end === null || st.end >= stop.pitIn),
          );
          return {
            stop,
            at: this.clock(stop.pitIn),
            left: this.pct(stop.pitIn),
            tip: `Pitted ${this.clock(stop.pitIn)} to ${this.clock(stop.pitOut ?? stop.pitIn)} (from ${stop.source}). Fuel not recorded.`,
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

  /** Race time to the second, for typing: 1:38, or 1:38:20 when it is not on the minute. */
  private raceTime(t: Instant): string {
    const sec = Math.max(0, Math.round((t - this.store.race.startsAt) / 1000));
    const hm = `${Math.floor(sec / 3600)}:${String(Math.floor(sec / 60) % 60).padStart(2, '0')}`;
    return sec % 60 === 0 ? hm : `${hm}:${String(sec % 60).padStart(2, '0')}`;
  }

  private timeKey(): string {
    return `${this.logAt.trim()}|${this.logBoxMin ?? 0}|${this.logBoxSec ?? 0}`;
  }

  /** Where a detected stop's times came from, for a sentence. */
  protected sourceName(stop: PitStop): string {
    return stop.source === 'geofence' ? 'the geofence' : 'timing';
  }

  /** What race data said about a stop the crew has since corrected. */
  protected reportedLabel(stop: PitStop): string {
    const r = stop.reportedTimes!;
    const box = r.pitOut === null ? '' : `, ${this.timer(r.pitOut - r.pitIn)} in the box`;
    const name = this.sourceName(stop);
    return `${name[0].toUpperCase()}${name.slice(1)} had ${this.clockExact(r.pitIn)}${box}.`;
  }

  /** Puts the stop in the dialog back on the times race data gave it. */
  protected useReportedTimes(carId: string, stop: PitStop): void {
    if (!this.store.restoreStopTimes(stop)) {
      this.restoreProblem = 'Those times no longer fit between the stops around it.';
      return;
    }
    const fresh = this.store
      .inputs()
      .find((i) => i.car.id === carId)
      ?.stops.find((st) => st.id === stop.id);
    if (fresh) this.open(carId, 'log', fresh);
  }

  protected toggleCollapsed(carId: string): void {
    const next = new Set(this.collapsed());
    if (!next.delete(carId)) next.add(carId);
    this.collapsed.set(next);
    try {
      localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...next]));
    } catch {
      // Without storage the choice lasts until the page is reloaded.
    }
  }

  protected openFlags(): void {
    this.flagDrafts = [...this.store.flags()]
      .sort((a, b) => a.start - b.start)
      .map((f) => ({
        flag: f.flag,
        start: this.timeInput(f.start),
        end: f.end === null ? '' : this.timeInput(f.end),
        was: f,
      }));
    this.flagsOpen.set(true);
  }

  protected addFlagDraft(): void {
    this.flagDrafts = [...this.flagDrafts, { flag: 'yellow', start: '', end: '', was: null }];
  }

  protected removeFlagDraft(draft: FlagDraft): void {
    this.flagDrafts = this.flagDrafts.filter((d) => d !== draft);
  }

  /**
   * The flag times form as periods, with how long each lasted and why it cannot be saved.
   * A row the crew did not touch keeps where it came from. A changed one is the crew's.
   */
  protected flagTimes(): { periods: FlagPeriod[]; lengths: string[]; problem: string | null } {
    const start = this.store.race.startsAt;
    const now = this.store.now();
    const lengths: string[] = [];
    const periods: FlagPeriod[] = [];
    let problem: string | null = null;
    for (const d of this.flagDrafts) {
      const from = this.onDayNear(d.start, d.was?.start ?? now, [start, now]);
      const to =
        d.end.trim() === '' || from === null
          ? null
          : this.onDayNear(d.end, d.was?.end ?? from, [from, now]);
      if (from === null || (d.end.trim() !== '' && to === null)) {
        problem ??= 'Enter a start time for every flag.';
        lengths.push('');
        continue;
      }
      lengths.push(to === null ? 'still out' : to > from ? this.mins((to - from) / MIN) : '');
      const same = d.was && d.was.flag === d.flag && d.was.start === from && d.was.end === to;
      periods.push({ flag: d.flag, start: from, end: to, source: same ? d.was!.source : 'manual' });
    }
    if (problem) return { periods, lengths, problem };
    periods.sort((a, b) => a.start - b.start);
    const bad = flagPeriodsProblem(periods, start, now);
    if (bad) {
      const p = periods[bad.index];
      const name = `The ${FLAG_LABEL[p.flag]} at ${this.clockExact(p.start)}`;
      problem = {
        beforeStart: `${name} is before the green flag at ${this.clockExact(start)}.`,
        afterNow: `${name} runs past now, ${this.clockExact(now)}.`,
        endBeforeStart: `${name} ends before it starts.`,
        openNotLast: `${name} needs an end time. Only the last flag can still be out.`,
        overlap: `${name} starts before the flag ahead of it ends.`,
      }[bad.kind];
    }
    return { periods, lengths, problem };
  }

  protected saveFlags(): void {
    const times = this.flagTimes();
    if (!times.problem && this.store.setFlagPeriods(times.periods)) this.flagsOpen.set(false);
  }

  protected openPitFuel(): void {
    // The first entry is a count of what is there. After that, fuel mostly arrives.
    this.pitFuelKind = this.store.pitFuel() ? 'add' : 'count';
    this.pitFuelGallons = null;
    this.pitFuelNote = '';
    this.pitFuelOpen.set(true);
  }

  protected canSavePitFuel(): boolean {
    const g = this.pitFuelGallons;
    return g !== null && (this.pitFuelKind === 'count' ? g >= 0 : g > 0);
  }

  protected savePitFuel(): void {
    if (!this.canSavePitFuel()) return;
    this.store.addPitFuel(this.pitFuelKind, this.pitFuelGallons!, this.pitFuelNote);
    this.pitFuelKind = 'add';
    this.pitFuelGallons = null;
    this.pitFuelNote = '';
  }

  /** A time for the pit fuel log, with the day when it was not today by the session clock. */
  protected dayClock(t: Instant): string {
    const zone = this.store.event().timeZone;
    const day = (x: Instant) => new Date(x).toLocaleDateString('en-US', { timeZone: zone });
    if (day(t) === day(this.store.now())) return this.clock(t);
    const weekday = new Date(t).toLocaleDateString('en-US', { timeZone: zone, weekday: 'short' });
    return `${weekday} ${this.clock(t)}`;
  }

  protected carNumber(carId: string): string {
    return this.store.cars().find((c) => c.id === carId)?.number ?? carId;
  }

  protected openGreen(): void {
    this.greenAt = this.timeInput(this.store.race.startsAt);
    this.greenOpen.set(true);
  }

  /** The green flag form's time as an instant, or why it cannot be saved. */
  protected greenTime(): { at: Instant; problem: string | null } {
    const at = this.onDayNear(this.greenAt, this.store.race.startsAt);
    if (at === null) return { at: 0, problem: 'Set the time the green flag flew.' };
    const first = this.store.firstRecordedAt();
    return first !== null && at > first
      ? {
          at,
          problem: `Something is already recorded at ${this.clockExact(first)}. The green flag has to be before that.`,
        }
      : { at, problem: null };
  }

  protected saveGreen(): void {
    const time = this.greenTime();
    if (!time.problem && this.store.setGreenFlag(time.at)) this.greenOpen.set(false);
  }

  /** Goes back to the scheduled start. */
  protected clearGreen(): void {
    if (this.store.setGreenFlag(null)) this.greenOpen.set(false);
  }

  /**
   * A typed time of day (HH:mm or HH:mm:ss) as an instant, on the day that puts it nearest
   * `near`. A session can run past midnight, so that is not always the day it started.
   * `within`, when given, limits the choice to days that land inside it.
   */
  private onDayNear(text: string, near: Instant, within?: [Instant, Instant]): Instant | null {
    const m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(text.trim());
    if (!m) return null;
    const day = new Date(near);
    day.setHours(Number(m[1]), Number(m[2]), Number(m[3] ?? 0), 0);
    const DAY = 24 * 60 * MIN;
    const days = [day.getTime() - DAY, day.getTime(), day.getTime() + DAY];
    const inside = within ? days.filter((t) => t >= within[0] && t <= within[1]) : days;
    return (inside.length > 0 ? inside : [day.getTime()]).reduce((a, t) =>
      Math.abs(t - near) < Math.abs(a - near) ? t : a,
    );
  }

  /** A time of day as a time input wants it, with seconds only when they are not zero. */
  private timeInput(t: Instant): string {
    const d = new Date(t);
    const p = (n: number) => String(n).padStart(2, '0');
    const hm = `${p(d.getHours())}:${p(d.getMinutes())}`;
    return d.getSeconds() === 0 ? hm : `${hm}:${p(d.getSeconds())}`;
  }

  /** Time of day for a message, with seconds only when they are not zero. */
  private clockExact(t: Instant): string {
    const second = new Date(t).getSeconds() === 0 ? undefined : ('2-digit' as const);
    return new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second });
  }

  /** The stop form asks for seconds only when the stop's time has them. */
  protected get logAtSeconds(): boolean {
    return this.logAt.length > 5;
  }

  /**
   * The stop form's times, checked against the stops around it. `pitOut` is null for a car
   * still in the box. `problem` says why the times cannot be saved.
   */
  protected stopTime(
    carId: string,
    stop: PitStop | undefined,
  ): {
    pitIn: Instant;
    pitOut: Instant | null;
    /** The same moment as race time, to show beside the time of day. */
    race: string;
    changed: boolean;
    problem: string | null;
  } {
    const changed = this.timeKey() !== this.logTimeWas;
    const inBox = !!stop && stop.pitOut === null;
    const now = this.store.now();
    const start = this.store.race.startsAt;
    // The typed time is on the day that puts it nearest the stop, or now for a new stop.
    const pitIn = this.onDayNear(this.logAt, stop?.pitIn ?? now, [start, now]);
    if (pitIn === null) {
      return {
        pitIn: 0,
        pitOut: null,
        race: '',
        changed,
        problem: 'Set the time the car came in.',
      };
    }
    const box = ((this.logBoxMin ?? 0) * 60 + (this.logBoxSec ?? 0)) * 1000;
    const pitOut = inBox ? null : pitIn + box;
    const ok = { pitIn, pitOut, race: this.raceTime(pitIn), changed, problem: null };
    // A stop nobody touched is saved as it is.
    if (stop && !changed) return ok;
    if (!(box >= 0)) return { ...ok, problem: 'Time in the box cannot be negative.' };
    const { earliest, latest, previous, next } = this.store.stopBounds(carId, stop ?? null);
    if (pitIn > now) return { ...ok, race: '', problem: 'That time is still ahead.' };
    if (pitIn <= earliest) {
      return {
        ...ok,
        race: previous ? ok.race : '',
        problem: previous
          ? `The stop before this one ended at ${this.clockExact(earliest)}.`
          : `A stop has to be after the start, at ${this.clockExact(start)}.`,
      };
    }
    if ((pitOut ?? pitIn) > latest) {
      return {
        ...ok,
        problem: next
          ? `That runs into the next stop, at ${this.clockExact(next.pitIn)}.`
          : 'That has the car leaving after now.',
      };
    }
    return ok;
  }

  /** A running time in the box, as minutes:seconds. */
  private timer(ms: number): string {
    const sec = Math.max(0, Math.round(ms / 1000));
    return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
  }

  protected clock(t: Instant): string {
    return new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  }

  protected mins(minutes: number): string {
    const m = Math.max(0, Math.round(minutes));
    return m < 60 ? `${m} min` : `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
  }

  /** How far off a time is, which is the number the crew acts on. */
  protected countdown(t: Instant): string {
    const m = this.minutesUntil(t);
    return m >= 0.5 ? `in ${this.mins(m)}` : m > -0.5 ? 'now' : `${this.mins(-m)} ago`;
  }

  /** A time ahead: the countdown first, then the time of day. */
  protected when(t: Instant): string {
    return `${this.countdown(t)} (${this.clock(t)})`;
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
    const driver = this.store.drivers().find((d) => d.id === c.driverId)?.name ?? 'Driver';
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
      tip: `${this.gal(c.measuredGal)} gal went in over ${fills} to full, last at ${this.clock(c.lastFillAt)}. ${said} said ${this.gal(c.estimatedGal)} gal for the same running.`,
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
    const free = c.windowOpensAt === null ? '' : ` Free ${this.when(c.windowOpensAt)}.`;
    return `${fill} Adds a stop: ${c.stopsIfPit} instead of ${c.stopsIfStay}.${free}`;
  }

  // ---- actions ----

  /** A session in the picker, as its name and when it starts. */
  protected sessionLabel(s: Session): string {
    const starts = new Date(s.startsAt).toLocaleString([], {
      weekday: 'short',
      hour: 'numeric',
      minute: '2-digit',
    });
    return `${s.name} · ${starts}`;
  }

  protected selectSession(event: Event): void {
    this.store.selectSession((event.target as HTMLSelectElement).value);
  }

  protected setClock(event: Event): void {
    this.store.nowMinute.set(Number((event.target as HTMLInputElement).value));
  }

  /** Opens the dialog for a new stop, an existing stop, or the car's adjustments. */
  protected open(carId: string, kind: Panel['kind'], stop?: PitStop): void {
    this.pitInMinutes = null;
    this.rangeMinutes = null;
    this.panel.set({ carId, kind, stop });
    if (kind === 'calibrate') {
      // Start from the last calibration of this session, or from what the car is reporting.
      const last = this.store.calibrationFor(carId);
      const telemetry = this.store.inputs().find((i) => i.car.id === carId)?.telemetry;
      const live = telemetry?.receivedAt ? telemetry.usedSinceFillGal : {};
      const round = (v: number | undefined) => (v === undefined ? null : Math.round(v * 10) / 10);
      this.calGallons = last?.gallonsAdded ?? null;
      this.calReadings = {
        flowMeter: last ? (last.reportedUsedGal.flowMeter ?? null) : round(live.flowMeter),
        ecu: last ? (last.reportedUsedGal.ecu ?? null) : round(live.ecu),
      };
      return;
    }
    if (stop?.fuel) {
      this.logGallons = stop.fuel.gallons;
      this.logFull = stop.fuel.filledToFull;
    } else {
      this.fullTank(carId);
    }
    this.logNote = stop?.note ?? '';
    this.restoreProblem = '';
    this.logAt = this.timeInput(stop?.pitIn ?? this.store.now());
    const boxSec = stop?.pitOut ? Math.round((stop.pitOut - stop.pitIn) / 1000) : 0;
    this.logBoxMin = Math.floor(boxSec / 60);
    this.logBoxSec = boxSec % 60;
    this.logTimeWas = this.timeKey();
    // '' is "same driver" for a new stop, and "nobody has said who" for an existing one.
    const started = this.stintFrom(carId, stop);
    this.logDriver = !stop ? '' : !started ? 'same' : (started.driverId ?? '');
  }

  protected openStop(carId: string, stop: PitStop | undefined): void {
    if (stop) this.open(carId, 'log', stop);
  }

  protected close(): void {
    this.panel.set(null);
  }

  private stintFrom(carId: string, stop: PitStop | undefined) {
    const stints = this.store.inputs().find((i) => i.car.id === carId)?.stints ?? [];
    return stop ? stints.find((st) => st.start === stop.pitIn) : undefined;
  }

  /** Everything the open dialog shows, for the car and stop it belongs to. */
  protected readonly dialog = computed(() => {
    const p = this.panel();
    const row = this.rows().find((r) => r.input.car.id === p?.carId);
    if (!p || !row) return null;
    const stop = row.input.stops.find((st) => st.id === p.stop?.id);
    const mode =
      p.kind === 'adjust' || p.kind === 'calibrate'
        ? p.kind
        : p.kind === 'history'
          ? 'history'
          : !stop
            ? 'new'
            : stop.fuel === null
              ? 'record'
              : 'edit';
    const at = this.clock(stop?.pitIn ?? this.store.now());
    const before = stop
      ? row.input.stints.find(
          (st) => st.start < stop.pitIn && (st.end === null || st.end >= stop.pitIn),
        )
      : undefined;
    const name = (id: string | null | undefined) =>
      this.store.drivers().find((d) => d.id === id)?.name ?? 'unknown';
    return {
      row,
      stop,
      mode,
      title: {
        adjust: 'Adjust',
        calibrate: 'Pre-race calibration',
        history: 'Race log',
        new: `Log stop at ${at}`,
        record: `Record fuel for the ${at} stop`,
        edit: `Edit the ${at} stop`,
      }[mode],
      save: {
        adjust: '',
        calibrate: 'Save to car',
        history: '',
        new: 'Save stop',
        record: 'Save fuel',
        edit: 'Save changes',
      }[mode],
      log: mode === 'history' ? this.raceLog(row.input) : null,
      driverUnknown: this.stintFrom(row.input.car.id, stop)?.driverId === null,
      driverBefore: name(before?.driverId),
    };
  });

  /**
   * The car's channels that count fuel used, each with what the form would set its factor
   * to. `to` is null until both the gallons and that channel's reading are typed.
   */
  protected calRows(car: CarInput['car']) {
    const readings: Partial<Record<FuelUsedChannel, number>> = {};
    for (const k of CHANNELS) {
      const v = this.calReadings[k];
      if (v !== null && v > 0) readings[k] = v;
    }
    const factors = calibrationFactors(this.calGallons ?? 0, readings);
    return car.fuel.sources
      .filter((s) => CHANNELS.includes(s.kind as FuelUsedChannel))
      .map((s) => {
        const kind = s.kind as FuelUsedChannel;
        const to = factors[kind] ?? null;
        return {
          kind,
          label: SOURCE_LABEL[kind],
          from: s.adjustmentFactor,
          to,
          // Sensors are rarely this far out, so a typo is more likely.
          suspect: to !== null && (to < 0.7 || to > 1.4),
        };
      });
  }

  protected canCalibrate(car: CarInput['car']): boolean {
    return this.calRows(car).some((r) => r.to !== null);
  }

  protected saveCalibration(car: CarInput['car']): void {
    const rows = this.calRows(car).filter((r) => r.to !== null);
    if (rows.length === 0 || this.calGallons === null) return;
    this.store.calibrate(
      car.id,
      this.calGallons,
      Object.fromEntries(rows.map((r) => [r.kind, this.calReadings[r.kind]!])),
    );
    this.close();
  }

  /** The car's last calibration in this session, in words. */
  protected calibrationLabel(carId: string): string | null {
    const c = this.store.calibrationFor(carId);
    if (!c) return null;
    const parts = CHANNELS.filter((k) => c.factors[k] !== undefined).map(
      (k) => `${SOURCE_LABEL[k]} ×${c.factors[k]!.toFixed(2)}`,
    );
    return `Calibrated from ${c.gallonsAdded} gal: ${parts.join(', ')}`;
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

  /** The car settings that are changed in the Garage, shown for reference under Adjust. */
  protected carSettings(s: CarStrategy, car: CarInput['car']): string {
    const f = car.fuel;
    // The full-tank range the estimates are using, which a fill may have corrected.
    const corrected = s.corrections.find((c) => c.target === 'baselineRangeMinutes')?.inUse;
    const range = (corrected ?? f.baselineRangeMinutes).toFixed(0);
    const change =
      f.assumeDriverChangeAfterSeconds === null
        ? 'no driver change assumed'
        : `driver change assumed after ${f.assumeDriverChangeAfterSeconds} s in the box`;
    return (
      `Tank ${f.tankCapacityGal} gal, full tank range ${range} min, ` +
      `yellow ×${f.cautionRangeFactor.yellow}, Code 35/60 ×${f.cautionRangeFactor.code}, ${change}.`
    );
  }

  /** After the flag: whether this car learned something worth keeping for next race. */
  protected canSaveToCar(s: CarStrategy): boolean {
    return (
      this.store.race.kind === 'race' &&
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
    const note = this.logNote.trim() || undefined;
    const time = this.stopTime(carId, stop);
    if (time.problem) return;
    if (stop) {
      this.store.recordFuel(stop.id, fuel, note);
      // '' leaves an unknown driver unknown, 'same' undoes a driver change.
      if (this.logDriver === 'same') this.store.setDriverAtStop(stop, null);
      else if (this.logDriver) this.store.setDriverAtStop(stop, this.logDriver);
      // Last, so the driver change above is found at the old time and moves with the stop.
      if (time.changed) this.store.moveStop(stop, time.pitIn, time.pitOut);
    } else {
      this.store.logStop(
        carId,
        fuel,
        this.logDriver || null,
        note,
        time.pitIn,
        time.pitOut ?? time.pitIn,
      );
    }
    this.panel.set(null);
  }

  /** Every stop the car has made, in order, after a line for the start. */
  private raceLog(input: CarInput): {
    rows: LogRow[];
    summary: string;
    drivers: { name: string; onTrack: string; stints: number; longest: string; inCar: boolean }[];
    /** Detections the crew said were not stops. */
    dismissed: { id: string; label: string }[];
  } {
    const name = (id: string | null | undefined) =>
      this.store.drivers().find((d) => d.id === id)?.name ?? 'Unknown';
    const start = this.store.race.startsAt;
    const stints = [...input.stints].sort((a, b) => a.start - b.start);
    const stops = [...input.stops].sort((a, b) => a.pitIn - b.pitIn);
    const rows: LogRow[] = [
      {
        at: this.elapsed(start),
        clock: this.clock(start),
        ran: '',
        box: '',
        fuel: 'Start, full',
        driver: name(stints[0]?.driverId),
        note: '',
      },
    ];
    let onTrackFrom = start;
    let gallons = 0;
    let boxMs = 0;
    for (const stop of stops) {
      const before = stints.find(
        (st) => st.start < stop.pitIn && (st.end === null || st.end >= stop.pitIn),
      );
      const started = stints.find((st) => st.start === stop.pitIn);
      rows.push({
        at: this.elapsed(stop.pitIn),
        clock: this.clock(stop.pitIn),
        ran: this.mins((stop.pitIn - onTrackFrom) / MIN),
        box: stop.pitOut === null ? 'In pits' : this.timer(stop.pitOut - stop.pitIn),
        fuel:
          stop.fuel === null
            ? 'Not recorded'
            : stop.fuel.gallons === 0
              ? 'None'
              : `${this.gal(stop.fuel.gallons)} gal, ${stop.fuel.filledToFull ? 'full' : 'splash'}`,
        driver: started
          ? `${name(before?.driverId)} to ${name(started.driverId)}`
          : `${name(before?.driverId)} stays in`,
        note: stop.note ?? '',
        stop,
        edited: !!stop.reportedTimes,
      });
      onTrackFrom = stop.pitOut ?? stop.pitIn;
      gallons += stop.fuel?.gallons ?? 0;
      boxMs += (stop.pitOut ?? stop.pitIn) - stop.pitIn;
    }
    const n = stops.length;
    return {
      rows,
      dismissed: this.store.dismissedStops(input.car.id).map((st) => ({
        id: st.id,
        label: `${this.clock(st.pitIn)}, from ${this.sourceName(st)}`,
      })),
      drivers: driveTimes(input, this.store.now()).map((d) => ({
        name: d.driverId === null ? 'Unknown driver' : name(d.driverId),
        onTrack: d.stints === 0 ? 'Not yet' : this.mins(d.onTrackMs / MIN),
        stints: d.stints,
        longest: d.stints === 0 ? '' : this.mins(d.longestMs / MIN),
        inCar: d.inCar,
      })),
      summary: `${n} ${n === 1 ? 'stop' : 'stops'}, ${this.gal(gallons)} gal recorded, ${this.timer(boxMs)} in the box`,
    };
  }

  /** A detection that was not a stop: a geofence glitch, say. */
  protected dismissStop(stop: PitStop): void {
    this.store.dismissStop(stop);
    this.panel.set(null);
  }

  protected deleteStop(stop: PitStop): void {
    this.store.deleteStop(stop);
    this.panel.set(null);
  }
}
