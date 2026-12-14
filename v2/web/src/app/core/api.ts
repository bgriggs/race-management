import { HttpClient } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import { Observable } from 'rxjs';

import { APP_CONFIG } from './app-config';

export type Role = 'admin' | 'member';

export interface TeamMembership {
  id: string;
  name: string;
  role: Role;
}

export interface Me {
  subject: string;
  email: string | null;
  displayName: string;
  teams: TeamMembership[];
}

export interface Car {
  id: string;
  number: string;
  name: string;
}

export interface Race {
  id: string;
  name: string;
  startsAt: string;
  durationMinutes: number;
}

export interface NewCar {
  number: string;
  name: string;
}

export interface NewRace {
  name: string;
  startsAt: string;
  durationMinutes: number;
}

/** Typed client for the v2 server API. */
@Injectable({ providedIn: 'root' })
export class Api {
  private readonly http = inject(HttpClient);
  private readonly base = inject(APP_CONFIG).api.baseUrl;

  me(): Observable<Me> {
    return this.http.get<Me>(`${this.base}/v1/me`);
  }

  cars(teamId: string): Observable<Car[]> {
    return this.http.get<Car[]>(`${this.base}/v1/teams/${teamId}/cars`);
  }

  createCar(teamId: string, car: NewCar): Observable<Car> {
    return this.http.post<Car>(`${this.base}/v1/teams/${teamId}/cars`, car);
  }

  races(teamId: string): Observable<Race[]> {
    return this.http.get<Race[]>(`${this.base}/v1/teams/${teamId}/races`);
  }

  createRace(teamId: string, race: NewRace): Observable<Race> {
    return this.http.post<Race>(`${this.base}/v1/teams/${teamId}/races`, race);
  }
}
