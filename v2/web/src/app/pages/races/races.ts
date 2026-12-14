import { DatePipe } from '@angular/common';
import { Component, inject, signal } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';

import { Api } from '../../core/api';
import { Session } from '../../core/session';
import { errorMessage } from '../../core/errors';

@Component({
  selector: 'app-races',
  imports: [FormsModule, DatePipe],
  templateUrl: './races.html',
})
export class Races {
  private readonly api = inject(Api);
  private readonly session = inject(Session);

  protected readonly races = rxResource({
    params: () => this.session.team()?.id,
    stream: ({ params: teamId }) => this.api.races(teamId),
  });

  protected name = '';
  /** Local date-time from the datetime-local input. */
  protected startsAt = '';
  protected durationHours = 24;
  protected readonly error = signal<string | null>(null);

  protected add(): void {
    const teamId = this.session.team()?.id;
    if (!teamId) return;
    this.error.set(null);
    const race = {
      name: this.name,
      startsAt: new Date(this.startsAt).toISOString(),
      durationMinutes: Math.round(this.durationHours * 60),
    };
    this.api.createRace(teamId, race).subscribe({
      next: () => {
        this.name = '';
        this.startsAt = '';
        this.races.reload();
      },
      error: (err) => this.error.set(errorMessage(err)),
    });
  }
}
