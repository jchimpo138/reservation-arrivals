import { Component, inject, Injector, OnDestroy, signal } from '@angular/core';
import { NonNullableFormBuilder, ReactiveFormsModule } from '@angular/forms';
import { onAuthStateChanged, signInWithEmailAndPassword, signOut } from 'firebase/auth';
import { focusOn } from './focus-on';
import { testerAuth } from './tester-auth';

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
const CREATE_FAILED: Record<number, string> = {
  401: 'Your sign-in has expired. Please sign out and sign in again.',
  403: "This account isn't allowed to create magic links.",
};

/** Where the tester is with signing in, or with creating a link. */
type Status =
  | { step: 'idle' }
  | { step: 'busy' }
  | { step: 'failed'; message: string }
  // copied: what happened when the tester pressed Copy link.
  | { step: 'ready'; link: string; copied: string };

@Component({
  selector: 'app-tester-page',
  imports: [ReactiveFormsModule],
  template: `
    @let now = status();
    @if (email() === undefined) {
      <p role="status">Loading…</p>
    } @else if (email() === null) {
      <h2>Sign in</h2>
      <p>Use the demo account you were given.</p>
      @if (now.step === 'failed') {
        <p class="notice error" role="alert">{{ now.message }}</p>
      }
      <form [formGroup]="form" (ngSubmit)="signIn()" novalidate>
        <label for="email">Email</label>
        <input id="email" type="email" formControlName="email" autocomplete="username" />
        <label for="password">Password</label>
        <div class="password">
          <input
            id="password"
            [type]="passwordShown() ? 'text' : 'password'"
            formControlName="password"
            autocomplete="current-password"
            autocapitalize="off"
            spellcheck="false"
          />
          <button
            type="button"
            [attr.aria-label]="passwordShown() ? 'Hide password' : 'Show password'"
            (click)="passwordShown.set(!passwordShown())"
          >
            {{ passwordShown() ? 'Hide' : 'Show' }}
          </button>
        </div>
        <button type="submit" [attr.aria-disabled]="now.step === 'busy'">
          {{ now.step === 'busy' ? 'Signing in…' : 'Sign in' }}
        </button>
      </form>
    } @else {
      <h2>Create a magic link</h2>
      @if (now.step === 'ready') {
        <p class="notice success">
          Your link is ready. It works until the flight details are successfully sent or check-in
          day ends.
        </p>
        <a class="button main" [href]="now.link" target="_blank" rel="noopener">Open magic link</a>
        <p class="actions">
          <button type="button" (click)="copy(now.link)">Copy link</button>
          <button type="button" (click)="create()">Create another</button>
          <span role="status">{{ now.copied }}</span>
        </p>
      } @else {
        <p>
          The button below will create the same link that would be sent to a customer before their
          trip to obtain their flight details.
        </p>
        @if (now.step === 'failed') {
          <p class="notice error" role="alert">{{ now.message }}</p>
        }
        <button
          type="button"
          class="main"
          [attr.aria-disabled]="now.step === 'busy'"
          (click)="create()"
        >
          {{ now.step === 'busy' ? 'Creating…' : 'Create magic link' }}
        </button>
      }
      <p class="actions account">
        <span>Signed in as {{ email() }}</span>
        <button type="button" (click)="signOut()">Sign out</button>
      </p>
    }
  `,
  styles: `
    // These look like links, so they don't compete with the main button.
    .actions button,
    .password button {
      width: auto;
      min-height: 2.75rem;
      margin: 0;
      padding: 0;
      border: 0;
      background: none;
      text-decoration: underline;
    }
    .actions {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 0 1.5rem;
      margin: 0.5rem 0 0;
    }
    .password {
      position: relative;

      input {
        padding-right: 4.5rem;
      }
      button {
        position: absolute;
        inset: 0 0.25rem 0 auto;
        padding: 0 0.75rem;
      }
    }
    .account {
      margin-top: 1.5rem;
      border-top: 1px solid #d5dbd3;
      padding-top: 0.75rem;
    }
  `,
})
export class TesterPage implements OnDestroy {
  private readonly injector = inject(Injector);
  protected readonly form = inject(NonNullableFormBuilder).group({ email: '', password: '' });
  /** The signed-in account, null when signed out, or undefined until Firebase says which. */
  protected readonly email = signal<string | null | undefined>(undefined);
  protected readonly status = signal<Status>({ step: 'idle' });
  protected readonly passwordShown = signal(false);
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
        this.email.set(user ? (user.email ?? '') : null);
        this.status.set({ step: 'idle' });
      });
    } catch {
      this.email.set(null);
      this.fail('Sign-in is not available right now. Please try again later.');
    }
  }

  protected async signIn() {
    if (this.status().step === 'busy') return;
    this.status.set({ step: 'busy' });
    this.passwordShown.set(false);
    const { email, password } = this.form.getRawValue();
    try {
      // Once it works, onAuthStateChanged shows the next part of the page.
      await signInWithEmailAndPassword(await testerAuth(), email.trim(), password);
      this.form.reset();
    } catch (error) {
      const code = (error as { code?: string }).code ?? '';
      this.fail(SIGN_IN_FAILED[code] ?? 'Sign-in failed. Please try again.');
    }
  }

  /** Asks the server for a new link. The server checks the account and picks the reservation. */
  protected async create() {
    if (this.status().step === 'busy') return;
    this.status.set({ step: 'busy' });
    try {
      const user = (await testerAuth()).currentUser;
      const response = await fetch('/api/magic-link', {
        method: 'POST',
        headers: { Authorization: `Bearer ${await user?.getIdToken()}` },
      });
      const data: { link?: string; state?: string } | null = await response
        .json()
        .catch(() => null);
      if (response.ok && data?.link) {
        this.status.set({ step: 'ready', link: data.link, copied: '' });
      } else if (response.ok && data?.state === 'unavailable') {
        this.fail('No test reservations are available right now.');
      } else {
        this.fail(CREATE_FAILED[response.status] ?? 'Something went wrong. Please try again.');
      }
    } catch {
      this.fail('Something went wrong. Please try again.');
    }
    // The button that was pressed may be gone.
    focusOn('app-tester-page .notice', this.injector);
  }

  protected async copy(link: string) {
    const copied = await navigator.clipboard.writeText(link).then(
      () => 'Copied',
      () => "Couldn't copy. Right-click “Open magic link” to copy its link instead.",
    );
    this.status.set({ step: 'ready', link, copied });
  }

  protected async signOut() {
    await signOut(await testerAuth());
  }

  private fail(message: string) {
    this.status.set({ step: 'failed', message });
  }
}
