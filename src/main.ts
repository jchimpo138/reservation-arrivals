import { provideBrowserGlobalErrorListeners } from '@angular/core';
import { bootstrapApplication } from '@angular/platform-browser';
import { provideRouter, type Routes } from '@angular/router';
import { App } from './app/app';
import { InvitePage } from './app/invite-page';

const routes: Routes = [
  { path: 'invite', component: InvitePage, title: 'Your invitation' },
  // Loaded only when opened, so guests never download the Firebase sign-in code.
  {
    path: 'tester',
    loadComponent: () => import('./app/tester-page').then((m) => m.TesterPage),
    title: 'Vacation Arrival Info',
  },
  { path: '**', redirectTo: 'invite' },
];

bootstrapApplication(App, {
  providers: [provideBrowserGlobalErrorListeners(), provideRouter(routes)],
}).catch((err) => console.error(err));
