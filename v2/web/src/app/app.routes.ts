import { Routes } from '@angular/router';

export const routes: Routes = [
  { path: '', pathMatch: 'full', redirectTo: 'races' },
  { path: 'races', loadComponent: () => import('./pages/races/races').then((m) => m.Races) },
  { path: 'cars', loadComponent: () => import('./pages/cars/cars').then((m) => m.Cars) },
  { path: '**', redirectTo: 'races' },
];
