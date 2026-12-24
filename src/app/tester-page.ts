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
        Sign in to generate one-time guest arrival links. For security, Google sign-in is limited to
        <code>&#64;monsterrg.com</code> accounts—or use the reviewer email and password below.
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
      <div class="page-header">
        <h2>Create a magic link</h2>
        @if (now.step === 'ready') {
          <span class="notice ready-pill">Link ready</span>
        }
      </div>
      @if (now.step === 'ready') {
        <p class="lead">
          One-time guest link — valid until flight details are sent or check-in day ends.
        </p>
        <a class="button main" [href]="now.link" target="_blank" rel="noopener">
          <span>Open magic link</span>
          <svg viewBox="0 0 20 20" fill="currentColor" class="btn-icon" aria-hidden="true">
            <path
              fill-rule="evenodd"
              d="M4.25 5.5a.75.75 0 0 0-.75.75v8.5c0 .414.336.75.75.75h8.5a.75.75 0 0 0 .75-.75v-4a.75.75 0 0 1 1.5 0v4A2.25 2.25 0 0 1 12.75 17h-8.5A2.25 2.25 0 0 1 2 14.75v-8.5A2.25 2.25 0 0 1 4.25 4h5a.75.75 0 0 1 0 1.5h-5Zm7.25-1.5a.75.75 0 0 1 .75-.75h4a.75.75 0 0 1 .75.75v4a.75.75 0 0 1-1.5 0V6.31l-5.47 5.47a.75.75 0 0 1-1.06-1.06l5.47-5.47H12.25a.75.75 0 0 1-.75-.75Z"
              clip-rule="evenodd"
            />
          </svg>
        </a>
        <div class="actions pair">
          <button
            type="button"
            class="secondary"
            [class.copied]="now.copied === 'Copied'"
            (click)="copy(now.link, now.record)"
          >
            @if (now.copied === 'Copied') {
              <svg viewBox="0 0 20 20" fill="currentColor" class="btn-icon" aria-hidden="true">
                <path
                  fill-rule="evenodd"
                  d="M16.704 4.153a.75.75 0 0 1 .143 1.052l-8 10.5a.75.75 0 0 1-1.127.075l-4.5-4.5a.75.75 0 0 1 1.06-1.06l3.894 3.893 7.48-9.817a.75.75 0 0 1 1.05-.143Z"
                  clip-rule="evenodd"
                />
              </svg>
              <span>Copied</span>
            } @else {
              <svg viewBox="0 0 20 20" fill="currentColor" class="btn-icon" aria-hidden="true">
                <path
                  d="M7 3.5A1.5 1.5 0 0 1 8.5 2h3.879a1.5 1.5 0 0 1 1.06.44l3.122 3.12A1.5 1.5 0 0 1 17 6.622V12.5a1.5 1.5 0 0 1-1.5 1.5h-1v-3.379a3 3 0 0 0-.879-2.121L10.5 5.379A3 3 0 0 0 8.379 4.5H7v-1Z"
                />
                <path
                  d="M4.5 6A1.5 1.5 0 0 0 3 7.5v9A1.5 1.5 0 0 0 4.5 18h7a1.5 1.5 0 0 0 1.5-1.5v-5.879a1.5 1.5 0 0 0-.44-1.06L9.44 6.439A1.5 1.5 0 0 0 8.378 6H4.5Z"
                />
              </svg>
              <span>Copy link</span>
            }
          </button>
          <button type="button" class="secondary" (click)="create()">
            <svg viewBox="0 0 20 20" fill="currentColor" class="btn-icon" aria-hidden="true">
              <path
                fill-rule="evenodd"
                d="M15.312 11.424a5.5 5.5 0 0 1-9.201 2.466l-.312-.311h2.433a.75.75 0 0 0 0-1.5H3.989a.75.75 0 0 0-.75.75v4.242a.75.75 0 0 0 1.5 0v-2.43l.31.31a7 7 0 0 0 11.712-3.138.75.75 0 0 0-1.449-.39Zm1.23-3.723a.75.75 0 0 0 .219-.53V2.929a.75.75 0 0 0-1.5 0V5.36l-.31-.31A7 7 0 0 0 3.239 8.188a.75.75 0 1 0 1.448.389A5.5 5.5 0 0 1 13.89 6.11l.311.31h-2.432a.75.75 0 0 0 0 1.5h4.243a.75.75 0 0 0 .53-.219Z"
                clip-rule="evenodd"
              />
            </svg>
            <span>Create another</span>
          </button>
        </div>
        <p class="copy-status" role="status">{{ now.copied }}</p>
        <div class="link-box">
          <details class="link-preview">
            <summary>
              <span class="summary-label">
                <svg viewBox="0 0 20 20" fill="currentColor" class="chevron" aria-hidden="true">
                  <path
                    fill-rule="evenodd"
                    d="M7.21 14.77a.75.75 0 0 1 .02-1.06L11.168 10 7.23 6.29a.75.75 0 1 1 1.04-1.08l4.5 4.25a.75.75 0 0 1 0 1.08l-4.5 4.25a.75.75 0 0 1-1.06-.02Z"
                    clip-rule="evenodd"
                  />
                </svg>
                Show full link
              </span>
              <span class="short-link">{{ shortLink(now.link) }}</span>
            </summary>
            <code>{{ now.link }}</code>
          </details>
          <p class="tip">
            <svg viewBox="0 0 20 20" fill="currentColor" class="tip-icon" aria-hidden="true">
              <path
                fill-rule="evenodd"
                d="M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0Zm-7-4a1 1 0 1 1-2 0 1 1 0 0 1 2 0ZM9 9a.75.75 0 0 0 0 1.5h.253a.25.25 0 0 1 .244.304l-.459 2.066A1.75 1.75 0 0 0 10.747 15H11a.75.75 0 0 0 0-1.5h-.253a.25.25 0 0 1-.244-.304l.459-2.066A1.75 1.75 0 0 0 9.253 9H9Z"
                clip-rule="evenodd"
              />
            </svg>
            <span
              ><strong>Tip:</strong> After submitting the form, reopen this same link to verify
              one-time use.</span
            >
          </p>
        </div>
        @if (now.record; as record) {
          <div class="record-section">
            <div class="record-heading">
              <h3>Demo database record</h3>
              <span>Flight saves here</span>
            </div>
            <div class="summary record-card">
              <div class="guest-header">
                <div class="guest-identity">
                  <div class="guest-name">{{ record.name }}</div>
                  <div class="guest-email">{{ record.email }}</div>
                </div>
                <div class="checkin-badge">
                  <span class="badge-label">Check-in</span>
                  <span class="badge-date">{{ record.checkinDate | date: 'EEE, MMM d, y' }}</span>
                </div>
              </div>
              <dl class="id-strip">
                <div>
                  <dt>Customer ID</dt>
                  <dd>{{ record.customerId }}</dd>
                </div>
                <div>
                  <dt>Reservation ID</dt>
                  <dd>{{ record.reservationId }}</dd>
                </div>
              </dl>
              <div class="flight-pending">
                <div class="pending-header">
                  <span class="pending-title">Flight details</span>
                  <span class="pending-tag">Awaiting submission</span>
                </div>
                <dl class="pending-grid">
                  <div>
                    <dt>Airline</dt>
                    <dd class="null-chip">null</dd>
                  </div>
                  <div>
                    <dt>Flight number</dt>
                    <dd class="null-chip">null</dd>
                  </div>
                  <div>
                    <dt>Arrival date</dt>
                    <dd class="null-chip">null</dd>
                  </div>
                  <div>
                    <dt>Arrival time</dt>
                    <dd class="null-chip">null</dd>
                  </div>
                  <div>
                    <dt>Number of guests</dt>
                    <dd class="null-chip">null</dd>
                  </div>
                  <div>
                    <dt>Comments <span class="field-meta">(optional)</span></dt>
                    <dd class="null-chip">null</dd>
                  </div>
                  <div class="full-row">
                    <dt>Confirmation <span class="field-meta">(server-generated)</span></dt>
                    <dd class="null-chip">null</dd>
                  </div>
                </dl>
              </div>
            </div>
          </div>
        }
      } @else {
        <p class="lead">
          Generate the same one-time arrival link that would be emailed to a guest before their trip
          to collect flight details.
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
      <p class="account">
        <span class="signed-in"
          >Signed in as <strong>{{ email() }}</strong></span
        >
        <button type="button" (click)="signOut()">Sign out</button>
      </p>
    }
  `,
  styles: `
    .page-header,
    .record-heading,
    .account,
    .link-preview summary {
      display: flex;
      align-items: center;
      justify-content: space-between;
    }
    .page-header,
    .account {
      flex-wrap: wrap;
    }
    .page-header {
      gap: 0.5rem;
      margin-bottom: 0.4rem;
    }
    .page-header h2 {
      margin: 0;
      font-size: 1.875rem;
    }
    .ready-pill {
      display: inline-flex;
      align-items: center;
      gap: 0.4rem;
      padding: 0.25rem 0.65rem;
      border-radius: 999px;
      background: var(--green-tint);
      color: var(--green-deep);
      font-size: 0.75rem;
      font-weight: 700;
    }
    .ready-pill::before {
      content: '';
      width: 0.45rem;
      height: 0.45rem;
      border-radius: 50%;
      background: var(--green);
    }
    .lead {
      margin: 0 0 1.15rem;
      color: var(--muted);
      font-size: 0.9375rem;
    }
    .button.main,
    .secondary {
      gap: 0.45rem;
    }
    .btn-icon,
    .tip-icon {
      width: 1rem;
      height: 1rem;
      flex: none;
    }
    .actions {
      gap: 0.6rem;
      margin-top: 0.65rem;
    }
    .actions button {
      min-height: 2.75rem;
      margin-top: 0;
      font-size: 0.9375rem;
    }
    .actions .copied {
      background: var(--green-tint);
      border-color: var(--green);
      color: var(--green-deep);
    }
    .copy-status {
      margin: 0.45rem 0 0;
      color: var(--green-dark);
      font-size: 0.8125rem;
      font-weight: 700;
      text-align: center;
    }
    .copy-status:empty {
      display: none;
    }
    .link-box {
      margin-top: 0.9rem;
      border: 1px solid #dce4da;
      border-radius: 0.85rem;
      background: #f8faf7;
      font-size: 0.8125rem;
      overflow: hidden;
    }
    .link-preview {
      padding: 0.6rem 0.85rem;
    }
    .link-preview summary {
      gap: 0.75rem;
      color: var(--green-dark);
      font-weight: 700;
      cursor: pointer;
      list-style: none;
    }
    .link-preview summary::-webkit-details-marker {
      display: none;
    }
    .link-preview[open] .chevron {
      transform: rotate(90deg);
    }
    .summary-label {
      display: inline-flex;
      align-items: center;
      gap: 0.35rem;
      flex: none;
    }
    .chevron {
      width: 0.9rem;
      height: 0.9rem;
      transition: transform 0.15s;
    }
    .short-link,
    .link-preview code {
      font-family: ui-monospace, monospace;
    }
    .short-link {
      min-width: 0;
      overflow: hidden;
      color: var(--muted);
      font-weight: 400;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .link-preview code {
      display: block;
      margin-top: 0.6rem;
      padding: 0.55rem 0.7rem;
      border: 1px solid #d5dbd3;
      border-radius: 0.5rem;
      background: #fff;
      color: var(--strong);
      font-size: 0.78rem;
      overflow-wrap: anywhere;
      user-select: all;
    }
    .tip {
      display: flex;
      gap: 0.45rem;
      margin: 0;
      padding: 0.55rem 0.85rem;
      border-top: 1px solid #e4ebe2;
      color: var(--muted);
    }
    .tip-icon {
      margin-top: 0.1rem;
      color: var(--green);
    }
    .record-section {
      margin-top: 1.4rem;
    }
    .record-heading {
      align-items: baseline;
      margin-bottom: 0.55rem;
      color: var(--muted);
      font-size: 0.78rem;
    }
    .record-heading h3 {
      margin: 0;
      font-size: 0.75rem;
      font-weight: 700;
      letter-spacing: 0.05em;
      text-transform: uppercase;
    }
    .account {
      gap: 0.25rem 1rem;
      margin: 1.5rem 0 0;
      padding-top: 0.85rem;
      border-top: 1px solid #e2e7e1;
      color: var(--muted);
      font-size: 0.8125rem;
    }
    .signed-in strong {
      color: var(--strong);
    }
    .account button,
    .password button {
      width: auto;
      min-height: 2.25rem;
      margin: 0;
      padding: 0;
      border: 0;
      background: none;
      text-decoration: underline;
    }
    .account button {
      font-size: 0.8125rem;
    }
    @media (min-width: 40rem) {
      .page-header h2 {
        font-size: 2.25rem;
      }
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
        width: auto;
        min-height: 2.75rem;
        margin: 0;
        padding: 0 0.75rem;
        border: 0;
        background: none;
        text-decoration: underline;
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

  protected shortLink(link: string): string {
    const hash = link.indexOf('#');
    if (hash === -1) return link;
    const token = link.slice(hash + 1);
    return `/flight#${token.length > 12 ? `${token.slice(0, 12)}…` : token}`;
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
