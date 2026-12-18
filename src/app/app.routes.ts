import { Routes } from '@angular/router';
import { InvitePage } from './invite-page';

export const routes: Routes = [
  { path: 'invite', component: InvitePage, title: 'Your invitation' },
  // Loaded only when opened, so guests never download the Firebase sign-in code.
  {
    path: 'tester',
    loadComponent: () => import('./tester-page').then((m) => m.TesterPage),
    title: 'Tester',
  },
  { path: '**', redirectTo: 'invite' },
];
