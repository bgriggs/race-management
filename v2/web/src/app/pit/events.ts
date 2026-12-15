import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';

import { ModalDirective } from './modal';
import { Car, Driver, RaceEvent, Session, SessionKind } from './models';
import { PitStore } from './pit-store';

const MIN = 60_000;

/** US zones only for now, as in the old race setup. */
const TIME_ZONES: readonly { id: string; label: string }[] = [
  { id: 'America/New_York', label: 'Eastern (New York)' },
  { id: 'America/Chicago', label: 'Central (Chicago)' },
  { id: 'America/Denver', label: 'Mountain (Denver)' },
  { id: 'America/Phoenix', label: 'Mountain, Arizona (no DST)' },
  { id: 'America/Los_Angeles', label: 'Pacific (Los Angeles)' },
  { id: 'America/Anchorage', label: 'Alaska (Anchorage)' },
  { id: 'Pacific/Honolulu', label: 'Hawaii (Honolulu)' },
];

const KIND_LABEL: Record<SessionKind, string> = {
  practice: 'Practice',
  qualifying: 'Qualifying',
  race: 'Race',
};

/** The event dialog's working copy. Blank text fields stand for "not set". */
interface EventDraft {
  id: string | null;
  name: string;
  timeZone: string;
  notes: string;
  redMistEventId: number | null;
  redMistOrganizationId: string;
  redMistAccessCode: string;
  cars: { car: Car; on: boolean; drivers: { driver: Driver; on: boolean }[] }[];
}

/** The session dialog's working copy. */
interface SessionDraft {
  id: string | null;
  event: RaceEvent;
  kind: SessionKind;
  name: string;
  /** As a `datetime-local` input holds it. */
  start: string;
  hours: number | null;
  starting: { car: Car; drivers: Driver[]; driverId: string }[];
}

/** Sets up events: the Red Mist link, the cars and drivers, and the sessions. */
@Component({
  selector: 'app-events',
  imports: [FormsModule, ModalDirective],
  templateUrl: './events.html',
  styleUrls: ['./shared.css', './setup.css'],
})
export class Events {
  protected readonly store = inject(PitStore);
  private readonly router = inject(Router);
  protected readonly timeZones = TIME_ZONES;
  protected readonly kinds = Object.keys(KIND_LABEL) as SessionKind[];
  protected readonly kindLabel = KIND_LABEL;

  protected readonly eventDraft = signal<EventDraft | null>(null);
  protected readonly sessionDraft = signal<SessionDraft | null>(null);

  // ---- display ----

  protected zoneLabel(id: string): string {
    return TIME_ZONES.find((z) => z.id === id)?.label ?? id;
  }

  /** How the event is tied to Red Mist, in words. */
  protected redMistLabel(e: RaceEvent): string {
    const { eventId, organizationId, accessCode } = e.redMist;
    const org = this.store.organizations.find((o) => o.id === organizationId)?.name;
    const code = accessCode ? ' Private, with an access code.' : '';
    if (eventId !== null) return `Event ${eventId}${org ? `, ${org}` : ''}.${code}`;
    if (org) {
      return `${org}. The event ID is not known yet, so the organization's live event is used.${code}`;
    }
    return 'Not connected.';
  }

  protected entryLabel(e: RaceEvent): string[] {
    return e.entries.map((entry) => {
      const car = this.store.cars().find((c) => c.id === entry.carId);
      const names = entry.driverIds.map(
        (id) => this.store.drivers().find((d) => d.id === id)?.name ?? '?',
      );
      return `#${car?.number ?? '?'}: ${names.join(', ') || 'no drivers'}`;
    });
  }

  protected startLabel(t: number): string {
    return new Date(t).toLocaleString([], {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
  }

  protected greenLabel(t: number): string {
    return new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  }

  protected lengthLabel(minutes: number): string {
    return minutes < 60 ? `${minutes} min` : `${Math.round((minutes / 60) * 100) / 100} h`;
  }

  protected openOnPitWall(s: Session): void {
    this.store.selectSession(s.id);
    void this.router.navigate(['/dashboard']);
  }

  // ---- event dialog ----

  protected editEvent(e: RaceEvent | null): void {
    this.eventDraft.set({
      id: e?.id ?? null,
      name: e?.name ?? '',
      timeZone: e?.timeZone ?? 'America/Chicago',
      notes: e?.notes ?? '',
      redMistEventId: e?.redMist.eventId ?? null,
      redMistOrganizationId: String(e?.redMist.organizationId ?? ''),
      redMistAccessCode: e?.redMist.accessCode ?? '',
      cars: this.store.cars().map((car) => {
        const entry = e?.entries.find((x) => x.carId === car.id);
        // A car that is not entered yet offers its usual drivers.
        const usual = entry?.driverIds ?? car.driverIds;
        return {
          car,
          on: !!entry,
          drivers: this.store
            .drivers()
            .map((driver) => ({ driver, on: usual.includes(driver.id) })),
        };
      }),
    });
  }

  protected eventValid(d: EventDraft): boolean {
    const id = d.redMistEventId;
    return (
      d.name.trim().length > 0 &&
      d.cars.some((c) => c.on) &&
      (id === null || (Number.isInteger(id) && id > 0)) &&
      d.redMistAccessCode.trim().length <= 6
    );
  }

  protected saveEvent(): void {
    const d = this.eventDraft();
    if (!d || !this.eventValid(d)) return;
    const existing = this.store.events().find((e) => e.id === d.id);
    const id = existing?.id ?? `event-${Date.now()}`;
    const entries = d.cars
      .filter((c) => c.on)
      .map((c) => ({
        carId: c.car.id,
        driverIds: c.drivers.filter((x) => x.on).map((x) => x.driver.id),
      }));
    this.store.saveEvent({
      id,
      name: d.name.trim(),
      timeZone: d.timeZone,
      notes: d.notes.trim(),
      redMist: {
        eventId: d.redMistEventId,
        organizationId: d.redMistOrganizationId === '' ? null : Number(d.redMistOrganizationId),
        accessCode: d.redMistAccessCode.trim() || null,
      },
      entries,
      pitFuel: existing?.pitFuel,
      // A new event starts with one race, tomorrow at 9, for the crew to adjust.
      sessions: existing?.sessions ?? [
        {
          id: `session-${Date.now()}`,
          eventId: id,
          kind: 'race',
          name: 'Race',
          startsAt: tomorrowAt9(),
          durationMinutes: 480,
          startingDriverIds: Object.fromEntries(
            entries.map((x) => [x.carId, x.driverIds[0] ?? null]),
          ),
        },
      ],
    });
    this.eventDraft.set(null);
  }

  protected deleteEvent(id: string): void {
    this.store.deleteEvent(id);
    this.eventDraft.set(null);
  }

  // ---- session dialog ----

  protected editSession(event: RaceEvent, s: Session | null): void {
    const last = event.sessions[event.sessions.length - 1];
    this.sessionDraft.set({
      id: s?.id ?? null,
      event,
      kind: s?.kind ?? 'practice',
      name: s?.name ?? KIND_LABEL.practice,
      // A new session defaults to an hour after the event's last one ends.
      start: toInput(s?.startsAt ?? last.startsAt + (last.durationMinutes + 60) * MIN),
      hours: s ? s.durationMinutes / 60 : 1,
      starting: event.entries.flatMap((entry) => {
        const car = this.store.cars().find((c) => c.id === entry.carId);
        if (!car) return [];
        return [
          {
            car,
            drivers: this.store.drivers().filter((d) => entry.driverIds.includes(d.id)),
            driverId: (s ? s.startingDriverIds[car.id] : entry.driverIds[0]) ?? '',
          },
        ];
      }),
    });
  }

  /** Follows the kind with the name, unless the crew has typed a name of their own. */
  protected setKind(d: SessionDraft, kind: SessionKind): void {
    if (Object.values(KIND_LABEL).includes(d.name.trim()) || d.name.trim() === '') {
      d.name = KIND_LABEL[kind];
    }
    d.kind = kind;
  }

  protected sessionValid(d: SessionDraft): boolean {
    return (
      d.name.trim().length > 0 &&
      !Number.isNaN(new Date(d.start).getTime()) &&
      d.hours !== null &&
      d.hours > 0
    );
  }

  protected saveSession(): void {
    const d = this.sessionDraft();
    if (!d || !this.sessionValid(d)) return;
    this.store.saveSession({
      id: d.id ?? `session-${Date.now()}`,
      eventId: d.event.id,
      kind: d.kind,
      name: d.name.trim(),
      startsAt: new Date(d.start).getTime(),
      durationMinutes: Math.round(d.hours! * 60),
      startingDriverIds: Object.fromEntries(d.starting.map((x) => [x.car.id, x.driverId || null])),
      greenFlagAt: d.event.sessions.find((x) => x.id === d.id)?.greenFlagAt,
    });
    this.sessionDraft.set(null);
  }

  protected deleteSession(d: SessionDraft): void {
    const s = d.event.sessions.find((x) => x.id === d.id);
    if (s) this.store.deleteSession(s);
    this.sessionDraft.set(null);
  }
}

/** An instant as a `datetime-local` input wants it, in the laptop's own time. */
function toInput(t: number): string {
  const d = new Date(t);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

function tomorrowAt9(): number {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  d.setHours(9, 0, 0, 0);
  return d.getTime();
}
