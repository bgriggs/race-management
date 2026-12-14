import { Component, inject, signal } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';

import { Api } from '../../core/api';
import { Session } from '../../core/session';
import { errorMessage } from '../../core/errors';

@Component({
  selector: 'app-cars',
  imports: [FormsModule],
  templateUrl: './cars.html',
})
export class Cars {
  private readonly api = inject(Api);
  private readonly session = inject(Session);

  protected readonly cars = rxResource({
    params: () => this.session.team()?.id,
    stream: ({ params: teamId }) => this.api.cars(teamId),
  });

  protected number = '';
  protected name = '';
  protected readonly error = signal<string | null>(null);

  protected add(): void {
    const teamId = this.session.team()?.id;
    if (!teamId) return;
    this.error.set(null);
    this.api.createCar(teamId, { number: this.number, name: this.name }).subscribe({
      next: () => {
        this.number = '';
        this.name = '';
        this.cars.reload();
      },
      error: (err) => this.error.set(errorMessage(err)),
    });
  }
}
