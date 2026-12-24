import { DatePipe } from '@angular/common';
import { Component, inject, Injector, OnDestroy, signal } from '@angular/core';
import { NonNullableFormBuilder, ReactiveFormsModule } from '@angular/forms';
import {
  browserPopupRedirectResolver,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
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

const GOOGLE_SIGN_IN_FAILED: Record<string, string> = {
  'auth/popup-blocked': 'Allow pop-ups for this site and try again.',
  'auth/account-exists-with-different-credential':
    'Sign-in failed. Use your existing sign-in method instead.',
  'auth/user-disabled': 'This account is disabled.',
  'auth/too-many-requests': 'Too many attempts. Please wait a few minutes and try again.',
};

const POPUP_CANCELLED = new Set(['auth/popup-closed-by-user', 'auth/cancelled-popup-request']);

/** What the server's reply means for the tester. */
const CREATE_FAILED: Record<number, string> = {
  401: 'Your sign-in has expired. Please sign out and sign in again.',
  403: "This account isn't allowed to create magic links.",
};

/** What the demo user database holds for a link, as the server read it. */
interface LinkRecord {
  reservationId: string;
  checkinDate: string;
  customerId: string;
  name?: string;
  email?: string;
}

/** Where the tester is with authentication and backend authorization. */
type AccessState = 'loading' | 'signed-out' | 'checking' | 'authorized' | 'denied';
type SignInMethod = 'google' | 'password';

/** Where the tester is with signing in, or with creating a link. */
type Status =
  | { step: 'idle' }
  | { step: 'busy'; action?: SignInMethod }
  | { step: 'failed'; message: string }
  // copied: what happened when the tester pressed Copy link.
  | { step: 'ready'; link: string; record?: LinkRecord; copied: string };

function isAuthorizedBody(data: unknown): boolean {
  return (
    data !== null &&
    typeof data === 'object' &&
    !Array.isArray(data) &&
    Object.keys(data).length === 1 &&
    (data as { authorized?: unknown }).authorized === true
  );
}

function isGoogleUser(user: User, method: SignInMethod | null): boolean {
  return (
    method === 'google' ||
    Boolean(user.providerData?.some((provider) => provider?.providerId === 'google.com'))
  );
}

@Component({
  selector: 'app-tester-page',
  imports: [DatePipe, ReactiveFormsModule],
  template: `
    @let now = status();
    @let state = access();
    @if (state === 'loading') {
      <p role="status">Loading…</p>
    } @else if (state === 'checking') {
      <p role="status">Checking access…</p>
    } @else if (state === 'signed-out') {
      <h2>Sign in</h2>
      <p>
        Sign in with an authorized Google account or reviewer credentials to generate one-time guest
        arrival links.
      </p>
      @if (now.step === 'failed') {
        <p class="notice error" role="alert">{{ now.message }}</p>
      }
      <button
        type="button"
        class="google-signin"
        [attr.aria-disabled]="now.step === 'busy'"
        (click)="signInWithGoogle()"
      >
        {{ now.step === 'busy' && now.action === 'google' ? 'Signing in…' : 'Sign in with Google' }}
      </button>
      <p class="divider" aria-hidden="true"><span>or</span></p>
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
          {{ now.step === 'busy' && now.action === 'password' ? 'Signing in…' : 'Sign in' }}
        </button>
      </form>
    } @else if (state === 'denied') {
      <h2>Tester access</h2>
      @if (now.step === 'failed') {
        <p class="notice error" role="alert">{{ now.message }}</p>
      }
      @if (retryable()) {
        <button type="button" (click)="retryAccess()">Try again</button>
      }
      <p class="actions account">
        <button type="button" (click)="signOut()">Sign out</button>
      </p>
    } @else {
      <h2>Create a magic link</h2>
      @if (now.step === 'ready') {
        <p class="notice success">
          Your link is ready. It works until the flight details are successfully sent or check-in
          day ends.
        </p>
        <a class="button main" [href]="now.link" target="_blank" rel="noopener">Open magic link</a>
        <p class="actions">
          <button type="button" (click)="copy(now.link, now.record)">Copy link</button>
          <button type="button" (click)="create()">Create another</button>
          <span role="status">{{ now.copied }}</span>
        </p>
        <details class="link-preview">
          <summary>Show full link</summary>
          <code>{{ now.link }}</code>
        </details>
        <p class="fine-print">
          Tip: after submitting the form, reopen this same link to verify one-time use.
        </p>
        @if (now.record; as record) {
          <h3>Who this link is for</h3>
          <p>This is the record in the demo user database. The guest’s flight is saved to it.</p>
          <dl class="summary">
            <dt>Name</dt>
            <dd>{{ record.name }}</dd>
            <dt>Email</dt>
            <dd>{{ record.email }}</dd>
            <dt>Customer ID</dt>
            <dd>{{ record.customerId }}</dd>
            <dt>Reservation ID</dt>
            <dd>{{ record.reservationId }}</dd>
            <dt>Check-in</dt>
            <dd>{{ record.checkinDate | date: 'EEE, MMM d, y' }}</dd>
            <dt>Airline</dt>
            <dd class="blank">null</dd>
            <dt>Flight number</dt>
            <dd class="blank">null</dd>
            <dt>Arrival date</dt>
            <dd class="blank">null</dd>
            <dt>Arrival time</dt>
            <dd class="blank">null</dd>
            <dt>Number of guests</dt>
            <dd class="blank">null</dd>
            <dt>Comments</dt>
            <dd class="blank">null (optional)</dd>
            <dt>Confirmation</dt>
            <dd class="blank">null (server-generated)</dd>
          </dl>
        }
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
    .divider {
      display: flex;
      align-items: center;
      gap: 0.75rem;
      margin: 1rem 0 0.25rem;
      color: var(--muted);
      font-size: 0.875rem;

      &::before,
      &::after {
        content: '';
        flex: 1;
        height: 1px;
        background: #d5dbd3;
      }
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
    h3 {
      margin: 1.25rem 0 0.25rem;
      color: var(--strong);
      font-size: 1.0625rem;
    }
    .account {
      margin-top: 1.5rem;
      border-top: 1px solid #d5dbd3;
      padding-top: 0.75rem;
    }
    .blank {
      color: var(--muted);
      font-family: ui-monospace, monospace;
      font-size: 0.875rem;
    }
    .link-preview {
      margin-top: 0.75rem;
      font-size: 0.875rem;

      summary {
        color: var(--green-dark);
        font-weight: 700;
        cursor: pointer;
      }
      code {
        display: block;
        margin-top: 0.5rem;
        padding: 0.65rem 0.85rem;
        border: 1px solid #d5dbd3;
        border-radius: 0.75rem;
        background: var(--page);
        font-family: ui-monospace, monospace;
        font-size: 0.8125rem;
        overflow-wrap: anywhere;
      }
    }
  `,
})
export class TesterPage implements OnDestroy {
  private readonly injector = inject(Injector);
  protected readonly form = inject(NonNullableFormBuilder).group({ email: '', password: '' });
  protected readonly access = signal<AccessState>('loading');
  /** The signed-in account's email, or null when signed out. */
  protected readonly email = signal<string | null>(null);
  protected readonly status = signal<Status>({ step: 'idle' });
  protected readonly passwordShown = signal(false);
  protected readonly retryable = signal(false);
  private stopWatching?: () => void;
  private currentUser: User | null = null;
  private lastSignInMethod: SignInMethod | null = null;
  private authCheckId = 0;
  private destroyed = false;

  constructor() {
    void this.start();
  }

  ngOnDestroy() {
    this.destroyed = true;
    this.authCheckId += 1;
    this.stopWatching?.();
  }

  private async start() {
    try {
      const auth = await testerAuth();
      if (this.destroyed) return;
      this.stopWatching = onAuthStateChanged(auth, (user) => {
        if (this.destroyed) return;
        if (!user) {
          this.authCheckId += 1;
          this.currentUser = null;
          this.lastSignInMethod = null;
          this.retryable.set(false);
          this.email.set(null);
          if (this.access() !== 'signed-out') {
            this.access.set('signed-out');
            this.status.set({ step: 'idle' });
          }
          return;
        }
        if (this.currentUser === user) return;
        void this.verifyAccess(user, this.lastSignInMethod);
      });
    } catch {
      if (this.destroyed) return;
      this.access.set('signed-out');
      this.fail('Sign-in is not available right now. Please try again later.');
    }
  }

  protected async signIn() {
    if (this.status().step === 'busy' || this.access() === 'checking') return;
    this.status.set({ step: 'busy', action: 'password' });
    this.passwordShown.set(false);
    this.lastSignInMethod = 'password';
    const { email, password } = this.form.getRawValue();
    try {
      const credential = await signInWithEmailAndPassword(
        await testerAuth(),
        email.trim(),
        password,
      );
      this.form.reset();
      if (credential?.user && this.currentUser !== credential.user) {
        void this.verifyAccess(credential.user, 'password');
      }
    } catch (error) {
      this.lastSignInMethod = null;
      const code = (error as { code?: string }).code ?? '';
      this.fail(SIGN_IN_FAILED[code] ?? 'Sign-in failed. Please try again.');
    }
  }

  protected async signInWithGoogle() {
    if (this.status().step === 'busy' || this.access() === 'checking') return;
    this.status.set({ step: 'busy', action: 'google' });
    this.passwordShown.set(false);
    this.lastSignInMethod = 'google';
    try {
      const provider = new GoogleAuthProvider();
      provider.setCustomParameters({ prompt: 'select_account' });
      const credential = await signInWithPopup(
        await testerAuth(),
        provider,
        browserPopupRedirectResolver,
      );
      if (credential?.user && this.currentUser !== credential.user) {
        void this.verifyAccess(credential.user, 'google');
      }
    } catch (error) {
      this.lastSignInMethod = null;
      const code = (error as { code?: string }).code ?? '';
      if (POPUP_CANCELLED.has(code)) {
        this.status.set({ step: 'idle' });
        return;
      }
      this.fail(GOOGLE_SIGN_IN_FAILED[code] ?? 'Sign-in failed. Please try again.');
    }
  }

  protected async retryAccess() {
    if (this.access() !== 'denied' || !this.retryable() || !this.currentUser) return;
    await this.verifyAccess(this.currentUser, this.lastSignInMethod);
  }

  private async verifyAccess(user: User, method: SignInMethod | null) {
    const checkId = ++this.authCheckId;
    this.currentUser = user;
    this.lastSignInMethod = method;
    this.email.set(user.email ?? '');
    this.retryable.set(false);
    this.access.set('checking');
    this.status.set({ step: 'idle' });

    const token = await this.readIdToken(user);
    if (this.destroyed || checkId !== this.authCheckId) return;
    if (!token) {
      this.deny('Unable to verify tester access. Please sign out and sign in again.', false);
      return;
    }

    let response: Response;
    try {
      response = await fetch('/api/tester-auth', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
    } catch {
      if (this.destroyed || checkId !== this.authCheckId) return;
      this.deny('Unable to verify tester access. Please try again.', true);
      return;
    }
    if (this.destroyed || checkId !== this.authCheckId) return;

    if (response.status === 401) {
      await this.signOutWithError('Your sign-in is no longer valid. Please sign in again.');
      return;
    }

    if (response.status === 403) {
      if (isGoogleUser(user, method)) {
        await this.signOutWithError(
          'For security, only @monsterrg.com email addresses are allowed access via Google sign-in.',
        );
      } else {
        this.deny('This account is not authorized for tester access.', false);
      }
      return;
    }

    if (response.status !== 200) {
      this.deny('Unable to verify tester access. Please try again.', true);
      return;
    }

    const data: unknown = await response.json().catch(() => null);
    if (this.destroyed || checkId !== this.authCheckId) return;
    if (!isAuthorizedBody(data)) {
      this.deny('Unable to verify tester access. Please try again.', true);
      return;
    }

    this.access.set('authorized');
    this.status.set({ step: 'idle' });
  }

  private async readIdToken(user: User | null | undefined): Promise<string> {
    if (!user || typeof user.getIdToken !== 'function') return '';
    try {
      const token = await user.getIdToken();
      return typeof token === 'string' ? token.trim() : '';
    } catch {
      return '';
    }
  }

  /** Asks the server for a new link. The server checks the account and picks the reservation. */
  protected async create() {
    if (this.status().step === 'busy' || this.access() !== 'authorized') return;
    const checkId = this.authCheckId;
    const isStale = () =>
      this.destroyed || checkId !== this.authCheckId || this.access() !== 'authorized';
    this.status.set({ step: 'busy' });
    try {
      const user = (await testerAuth()).currentUser;
      const token = await this.readIdToken(user);
      if (isStale()) return;
      if (!token) {
        this.fail(CREATE_FAILED[401]);
        focusOn('app-tester-page .notice', this.injector);
        return;
      }
      const response = await fetch('/api/magic-link', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      if (isStale()) return;
      const data: { link?: string; record?: LinkRecord; state?: string } | null = await response
        .json()
        .catch(() => null);
      if (isStale()) return;
      if (response.ok && data?.link) {
        this.status.set({ step: 'ready', link: data.link, record: data.record, copied: '' });
      } else if (response.ok && data?.state === 'unavailable') {
        this.fail('No test reservations are available right now.');
      } else {
        this.fail(CREATE_FAILED[response.status] ?? 'Something went wrong. Please try again.');
      }
    } catch {
      if (isStale()) return;
      this.fail('Something went wrong. Please try again.');
    }
    // The button that was pressed may be gone.
    focusOn('app-tester-page .notice', this.injector);
  }

  protected async copy(link: string, record?: LinkRecord) {
    const copied = await navigator.clipboard.writeText(link).then(
      () => 'Copied',
      () => "Couldn't copy. Right-click “Open magic link” to copy its link instead.",
    );
    this.status.set({ step: 'ready', link, record, copied });
  }

  protected async signOut() {
    this.authCheckId += 1;
    this.currentUser = null;
    this.lastSignInMethod = null;
    this.retryable.set(false);
    this.email.set(null);
    this.access.set('signed-out');
    this.status.set({ step: 'idle' });
    try {
      await signOut(await testerAuth());
    } catch {
      // Already returned to the signed-out state locally.
    }
  }

  private async signOutWithError(message: string) {
    this.authCheckId += 1;
    this.currentUser = null;
    this.lastSignInMethod = null;
    this.retryable.set(false);
    this.email.set(null);
    this.access.set('signed-out');
    this.fail(message);
    try {
      await signOut(await testerAuth());
    } catch {
      // Already returned to the signed-out state locally.
    }
  }

  private deny(message: string, retryable: boolean) {
    this.retryable.set(retryable);
    this.access.set('denied');
    this.fail(message);
  }

  private fail(message: string) {
    this.status.set({ step: 'failed', message });
  }
}
