import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { ModalDirective } from './modal';
import { Car, Driver, FuelSourceConfig, FuelSourceKind } from './models';
import { PitStore } from './pit-store';

type Channel = Exclude<FuelSourceKind, 'time'>;

const CHANNEL_LABEL: Record<Channel, string> = {
  flowMeter: 'Flow meter',
  ecu: 'ECU',
  levelSender: 'Level sender',
};
const CHANNELS = Object.keys(CHANNEL_LABEL) as Channel[];

/** The car dialog's working copy. A blank number stands for "not typed yet". */
interface CarDraft {
  id: string | null;
  number: string;
  name: string;
  tank: number | null;
  range: number | null;
  reserve: number | null;
  /** `factor` is null for the level sender, which has none. */
  channels: { kind: Channel; label: string; on: boolean; factor: number | null }[];
  yellow: number | null;
  code: number | null;
  /** Blank means always ask who got in. */
  assumeChange: number | null;
  drivers: { driver: Driver; on: boolean }[];
  /** Events the car is entered in, which keep it from being deleted. */
  events: string[];
}

interface DriverDraft {
  id: string | null;
  name: string;
  fuelFactor: number | null;
  events: string[];
}

/** The team's cars and drivers, which every event picks from. */
@Component({
  selector: 'app-garage',
  imports: [FormsModule, ModalDirective],
  templateUrl: './garage.html',
  styleUrls: ['./shared.css', './setup.css'],
})
export class Garage {
  protected readonly store = inject(PitStore);

  protected readonly carDraft = signal<CarDraft | null>(null);
  protected readonly driverDraft = signal<DriverDraft | null>(null);

  // ---- display ----

  protected channelsLabel(car: Car): string {
    const parts = car.fuel.sources
      .filter((s) => s.kind !== 'time')
      .map((s) => {
        const label = CHANNEL_LABEL[s.kind as Channel];
        return s.kind === 'levelSender' ? label : `${label} ×${s.adjustmentFactor.toFixed(2)}`;
      });
    return parts.join(', ') || 'None, time only';
  }

  protected driverNames(ids: string[]): string {
    const names = ids.map((id) => this.store.drivers().find((d) => d.id === id)?.name ?? '?');
    return names.join(', ') || 'None';
  }

  /** The cars that usually carry a driver. */
  protected usualCars(driverId: string): string {
    const numbers = this.store
      .cars()
      .filter((c) => c.driverIds.includes(driverId))
      .map((c) => `#${c.number}`);
    return numbers.join(', ') || 'None';
  }

  // ---- car dialog ----

  protected editCar(car: Car | null): void {
    const source = (kind: Channel) => car?.fuel.sources.find((s) => s.kind === kind);
    this.carDraft.set({
      id: car?.id ?? null,
      number: car?.number ?? '',
      name: car?.name ?? '',
      tank: car?.fuel.tankCapacityGal ?? null,
      range: car ? Math.round(car.fuel.baselineRangeMinutes * 10) / 10 : null,
      reserve: car?.fuel.reserveMinutes ?? 3,
      channels: CHANNELS.map((kind) => ({
        kind,
        label: CHANNEL_LABEL[kind],
        on: !!source(kind),
        factor:
          kind === 'levelSender'
            ? null
            : Math.round((source(kind)?.adjustmentFactor ?? 1) * 1000) / 1000,
      })),
      yellow: car?.fuel.cautionRangeFactor.yellow ?? 1.5,
      code: car?.fuel.cautionRangeFactor.code ?? 1.5,
      assumeChange: car ? car.fuel.assumeDriverChangeAfterSeconds : 45,
      drivers: this.store
        .drivers()
        .map((driver) => ({ driver, on: !!car?.driverIds.includes(driver.id) })),
      events: car ? this.store.carEvents(car.id) : [],
    });
  }

  /** What is wrong with the car form, or null when it can be saved. */
  protected carProblem(d: CarDraft): string | null {
    const number = d.number.trim();
    if (!number) return 'Give the car a number.';
    if (this.store.cars().some((c) => c.id !== d.id && c.number === number)) {
      return `There is already a car #${number}.`;
    }
    if (!(d.tank !== null && d.tank > 0)) return 'Tank size must be above 0.';
    if (!(d.range !== null && d.range > 0)) return 'Full-tank range must be above 0.';
    if (!(d.reserve !== null && d.reserve >= 0)) return 'Reserve cannot be negative.';
    if (d.channels.some((c) => c.on && c.kind !== 'levelSender' && !(c.factor! > 0))) {
      return 'A channel factor must be above 0.';
    }
    if (!(d.yellow! >= 1 && d.code! >= 1)) return 'Caution range factors must be 1 or more.';
    if (d.assumeChange !== null && !(d.assumeChange > 0)) {
      return 'Leave the driver change time blank, or make it above 0.';
    }
    return null;
  }

  protected saveCar(): void {
    const d = this.carDraft();
    if (!d || this.carProblem(d)) return;
    const old = this.store.cars().find((c) => c.id === d.id);
    const wanted = (kind: FuelSourceKind) => d.channels.find((c) => c.kind === kind);
    // Channels keep the priority order set under Adjust. New ones go ahead of Time.
    const kept: FuelSourceConfig[] = (old?.fuel.sources ?? [])
      .filter((s) => s.kind === 'time' || wanted(s.kind)?.on)
      .map((s) => ({ ...s, adjustmentFactor: wanted(s.kind)?.factor ?? s.adjustmentFactor }));
    const added: FuelSourceConfig[] = d.channels
      .filter((c) => c.on && !kept.some((s) => s.kind === c.kind))
      .map((c) => ({ kind: c.kind, enabled: true, adjustmentFactor: c.factor ?? 1 }));
    const time = kept.find((s) => s.kind === 'time') ?? {
      kind: 'time' as const,
      enabled: true,
      adjustmentFactor: 1,
    };
    this.store.saveCar({
      id: old?.id ?? `car-${Date.now()}`,
      number: d.number.trim(),
      name: d.name.trim(),
      driverIds: d.drivers.filter((x) => x.on).map((x) => x.driver.id),
      fuel: {
        ...old?.fuel,
        tankCapacityGal: d.tank!,
        baselineRangeMinutes: d.range!,
        reserveMinutes: d.reserve!,
        sources: [...kept.filter((s) => s.kind !== 'time'), ...added, time],
        cautionRangeFactor: { yellow: d.yellow!, code: d.code! },
        telemetryStaleSeconds: old?.fuel.telemetryStaleSeconds ?? 60,
        assumeDriverChangeAfterSeconds: d.assumeChange,
      },
    });
    this.carDraft.set(null);
  }

  protected deleteCar(id: string): void {
    this.store.deleteCar(id);
    this.carDraft.set(null);
  }

  // ---- driver dialog ----

  protected editDriver(driver: Driver | null): void {
    this.driverDraft.set({
      id: driver?.id ?? null,
      name: driver?.name ?? '',
      fuelFactor: driver?.fuelFactor ?? 1,
      events: driver ? this.store.driverEvents(driver.id) : [],
    });
  }

  protected driverValid(d: DriverDraft): boolean {
    return d.name.trim().length > 0 && d.fuelFactor !== null && d.fuelFactor > 0;
  }

  protected saveDriver(): void {
    const d = this.driverDraft();
    if (!d || !this.driverValid(d)) return;
    this.store.saveDriver({
      id: d.id ?? `d-${Date.now()}`,
      name: d.name.trim(),
      fuelFactor: d.fuelFactor!,
    });
    this.driverDraft.set(null);
  }

  protected deleteDriver(id: string): void {
    this.store.deleteDriver(id);
    this.driverDraft.set(null);
  }
}
