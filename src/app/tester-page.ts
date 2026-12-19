import { Component, inject, OnDestroy, signal } from '@angular/core';
import { NonNullableFormBuilder, ReactiveFormsModule } from '@angular/forms';
import { initializeApp } from 'firebase/app';
import {
  browserLocalPersistence,
  connectAuthEmulator,
  indexedDBLocalPersistence,
  initializeAuth,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signOut,
  type Auth,
} from 'firebase/auth';

let auth: Promise<Auth> | undefined;

/**
 * Firebase Auth, set up once. On this computer it uses the Auth emulator (port as in
 * firebase.json); on the live site, the project's settings, which Firebase Hosting serves at
 * /__/firebase/init.json, so no project settings are kept in the code.
 */
function testerAuth(): Promise<Auth> {
  return (auth ??= (async () => {
    const local = ['localhost', '127.0.0.1'].includes(location.hostname);
    const config = local
      ? { apiKey: 'demo-api-key', projectId: 'demo-reservation-arrivals' }
      : await (await fetch('/__/firebase/init.json')).json();
    // Not getAuth(), which also loads pop-up sign-in scripts that the site's security policy blocks.
    const testerAuth = initializeAuth(initializeApp(config), {
      persistence: [indexedDBLocalPersistence, browserLocalPersistence],
    });
    if (local) connectAuthEmulator(testerAuth, 'http://127.0.0.1:9399', { disableWarnings: true });
    return testerAuth;
  })());
}

// One message for a wrong email or password, so the page never says whether an account exists.
// Projects with email enumeration protection give invalid-credential; the emulator gives the others.
const SIGN_IN_FAILED: Record<string, string> = {
  'auth/invalid-credential': 'The email or password is incorrect.',
  'auth/wrong-password': 'The email or password is incorrect.',
  'auth/user-not-found': 'The email or password is incorrect.',
  'auth/invalid-email': 'The email or password is incorrect.',
  'auth/missing-password': 'The email or password is incorrect.',
  'auth/user-disabled': 'This account is disabled.',
  'auth/too-many-requests': 'Too many attempts. Please wait a few minutes and try again.',
};

/** What the server's reply means for the tester. */
const GENERATE_FAILED: Record<number, string> = {
  401: 'Your sign-in has expired. Please sign out and sign in again.',
  403: "This account isn't allowed to create magic links.",
};

@Component({
  selector: 'app-tester-page',
  imports: [ReactiveFormsModule],
  template: `
    <h2>Tester</h2>
    @switch (view()) {
      @case ('loading') {
        <p role="status">Loading…</p>
      }
      @case ('signed-out') {
        <p>Sign in with the tester account to create magic links.</p>
        @if (message()) {
          <p class="notice error" role="alert">{{ message() }}</p>
        }
        <form [formGroup]="form" (ngSubmit)="signIn()" novalidate>
          <label for="email">Email</label>
          <input id="email" type="email" formControlName="email" autocomplete="username" />
          <label for="password">Password</label>
          <input
            id="password"
            type="password"
            formControlName="password"
            autocomplete="current-password"
          />
          <button type="submit" [disabled]="busy()">
            {{ busy() ? 'Signing in…' : 'Sign in' }}
          </button>
        </form>
      }
      @case ('signed-in') {
        <p>Signed in as {{ email() }}.</p>
        <p>
          Each magic link is a real invitation for a random test reservation. Flight details sent
          with it go to MRG's flight-info API, so please don't enter personal information.
        </p>
        <button type="button" class="main" (click)="generate()" [disabled]="busy()">
          {{ busy() ? 'Generating…' : 'Generate Magic Link' }}
        </button>
        @if (message()) {
          <p class="notice error" role="alert">{{ message() }}</p>
        }
        @if (link(); as link) {
          <label for="link">Magic link</label>
          <input id="link" [value]="link" readonly />
          <p>It works for 7 days, until flight details are sent with it.</p>
          <button type="button" (click)="copy()">{{ copied() ? 'Copied' : 'Copy' }}</button>
          <button type="button" (click)="open()">Open</button>
        }
        <p><button type="button" (click)="signOut()">Sign out</button></p>
      }
    }
  `,
})
export class TesterPage implements OnDestroy {
  protected readonly form = inject(NonNullableFormBuilder).group({ email: '', password: '' });
  protected readonly view = signal<'loading' | 'signed-out' | 'signed-in'>('loading');
  protected readonly busy = signal(false);
  protected readonly message = signal('');
  protected readonly email = signal('');
  protected readonly link = signal('');
  protected readonly copied = signal(false);
  private stopWatching?: () => void;

  constructor() {
    void this.start();
  }

  ngOnDestroy() {
    this.stopWatching?.();
  }

  private async start() {
    try {
      this.stopWatching = onAuthStateChanged(await testerAuth(), (user) => {
        this.email.set(user?.email ?? '');
        this.link.set('');
        this.message.set('');
        this.view.set(user ? 'signed-in' : 'signed-out');
      });
    } catch {
      this.message.set('Sign-in is not available right now. Please try again later.');
      this.view.set('signed-out');
    }
  }

  protected async signIn() {
    const { email, password } = this.form.getRawValue();
    await this.run(async () => {
      try {
        await signInWithEmailAndPassword(await testerAuth(), email.trim(), password);
        this.form.reset();
      } catch (error) {
        const code = (error as { code?: string }).code ?? '';
        this.message.set(SIGN_IN_FAILED[code] ?? 'Sign-in failed. Please try again.');
      }
    });
  }

  /** Asks the server for a new link. The server checks the account and picks the reservation. */
  protected async generate() {
    await this.run(async () => {
      this.link.set('');
      this.copied.set(false);
      try {
        const user = (await testerAuth()).currentUser;
        const response = await fetch('/api/magic-link', {
          method: 'POST',
          headers: { Authorization: `Bearer ${await user?.getIdToken()}` },
        });
        const data: { link?: string; state?: string } | null = await response
          .json()
          .catch(() => null);
        if (response.ok && data?.link) this.link.set(data.link);
        else if (response.ok && data?.state === 'unavailable') {
          this.message.set('No test reservations are available right now.');
        } else {
          this.message.set(
            GENERATE_FAILED[response.status] ?? 'Something went wrong. Please try again.',
          );
        }
      } catch {
        this.message.set('Something went wrong. Please try again.');
      }
    });
  }

  protected async copy() {
    try {
      await navigator.clipboard.writeText(this.link());
      this.copied.set(true);
    } catch {
      this.message.set("Couldn't copy. Select the link and copy it instead.");
    }
  }

  protected open() {
    window.open(this.link(), '_blank', 'noopener');
  }

  protected async signOut() {
    await signOut(await testerAuth());
  }

  private async run(action: () => Promise<void>) {
    this.busy.set(true);
    this.message.set('');
    try {
      await action();
    } finally {
      this.busy.set(false);
    }
  }
}
