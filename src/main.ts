import { provideBrowserGlobalErrorListeners } from '@angular/core';
import { bootstrapApplication } from '@angular/platform-browser';
import { provideRouter, type Routes } from '@angular/router';
import { App } from './app/app';
import { InvitePage } from './app/invite-page';

const routes: Routes = [
  // Loaded only when opened, so /flight guests never download the Firebase sign-in code.
  {
    path: '',
    pathMatch: 'full',
    loadComponent: () => import('./app/tester-page').then((m) => m.TesterPage),
    title: 'Reservation Arrivals',
  },
  { path: 'flight', component: InvitePage, title: 'Your flight details' },
  { path: '**', redirectTo: '' },
];

bootstrapApplication(App, {
  providers: [provideBrowserGlobalErrorListeners(), provideRouter(routes)],
}).catch((err) => console.error(err));
