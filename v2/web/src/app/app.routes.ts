import { Routes } from '@angular/router';

export const routes: Routes = [
  { path: '', pathMatch: 'full', redirectTo: 'pit' },
  { path: 'pit', loadComponent: () => import('./pit/pit-wall').then((m) => m.PitWall) },
  {
    path: 'events',
    loadComponent: () => import('./pit/events').then((m) => m.Events),
  },
  { path: 'races', loadComponent: () => import('./pages/races/races').then((m) => m.Races) },
  { path: 'cars', loadComponent: () => import('./pages/cars/cars').then((m) => m.Cars) },
  { path: '**', redirectTo: 'pit' },
];
