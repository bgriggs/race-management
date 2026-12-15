import { Component, inject, signal } from '@angular/core';
import { RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';

import { Session } from './core/session';
import { ModalDirective } from './pit/modal';
import { RaceEvent } from './pit/models';
import { PitStore } from './pit/pit-store';

@Component({
  selector: 'app-root',
  imports: [RouterOutlet, RouterLink, RouterLinkActive, ModalDirective],
  templateUrl: './app.html',
  styleUrls: ['./pit/shared.css', './app.css'],
})
export class App {
  protected readonly session = inject(Session);
  protected readonly pit = inject(PitStore);
  protected readonly eventsOpen = signal(false);

  protected pickEvent(event: RaceEvent): void {
    this.pit.selectEvent(event.id);
    this.eventsOpen.set(false);
  }

  /** The days an event runs, from its first session to its last, in the event's time zone. */
  protected eventDates(event: RaceEvent): string {
    if (event.sessions.length === 0) return 'No sessions yet';
    const day = (t: number) =>
      new Date(t).toLocaleDateString('en-US', {
        timeZone: event.timeZone,
        weekday: 'short',
        month: 'short',
        day: 'numeric',
        year: 'numeric',
      });
    const starts = event.sessions.map((s) => s.startsAt);
    const first = day(Math.min(...starts));
    const last = day(Math.max(...starts));
    return first === last ? first : `${first} to ${last}`;
  }

  protected eventSize(event: RaceEvent): string {
    const n = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;
    return `${n(event.sessions.length, 'session')}, ${n(event.entries.length, 'car')}`;
  }

  protected onTeamChange(event: Event): void {
    this.session.selectTeam((event.target as HTMLSelectElement).value);
  }
}
