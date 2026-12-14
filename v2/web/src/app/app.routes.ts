import { Routes } from '@angular/router';

export const routes: Routes = [
  { path: '', pathMatch: 'full', redirectTo: 'pit' },
  { path: 'pit', loadComponent: () => import('./pit/pit-wall').then((m) => m.PitWall) },
  {
    path: 'events',
    loadComponent: () => import('./pit/events').then((m) => m.Events),
  },
  {
    path: 'garage',
    loadComponent: () => import('./pit/garage').then((m) => m.Garage),
  },
  { path: '**', redirectTo: 'pit' },
];
