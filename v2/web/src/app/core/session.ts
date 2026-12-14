import { computed, inject, Injectable, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import Keycloak from 'keycloak-js';
import { catchError, of } from 'rxjs';

import { Api, Me, TeamMembership } from './api';

const TEAM_KEY = 'race.selectedTeamId';

/** The signed-in user and the team they are working in. */
@Injectable({ providedIn: 'root' })
export class Session {
  /** Absent when sign-in is disabled. */
  private readonly keycloak = inject(Keycloak, { optional: true });
  private readonly api = inject(Api);

  /** `undefined` while loading, `null` when the call failed. */
  readonly me = toSignal<Me | null | undefined>(
    this.api.me().pipe(catchError(() => of(null))),
    { initialValue: undefined },
  );

  private readonly selectedId = signal<string | null>(localStorage.getItem(TEAM_KEY));

  readonly teams = computed<TeamMembership[]>(() => this.me()?.teams ?? []);

  /** The selected team, falling back to the first team the user belongs to. */
  readonly team = computed<TeamMembership | null>(() => {
    const teams = this.teams();
    return teams.find((t) => t.id === this.selectedId()) ?? teams[0] ?? null;
  });

  selectTeam(id: string): void {
    localStorage.setItem(TEAM_KEY, id);
    this.selectedId.set(id);
  }

  readonly canSignOut = this.keycloak !== null;

  logout(): Promise<void> {
    return this.keycloak?.logout({ redirectUri: window.location.origin }) ?? Promise.resolve();
  }
}
