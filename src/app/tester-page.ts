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
  // copied: what happened when the tester pressed Copy. error: why another link couldn't be made.
  | { step: 'ready'; link: string; record?: LinkRecord; copied: string; error?: string };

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
      <div class="signin-banner">
        <span class="banner-brand">
          <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            <path
              d="M21 16v-2l-8-5V3.5c0-.83-.67-1.5-1.5-1.5S10 2.67 10 3.5V9l-8 5v2l8-2.5V19l-2 1.5V22l3.5-1 3.5 1v-1.5L13 19v-5.5l8 2.5z"
            />
          </svg>
          <span>MRG Guest Arrivals</span>
        </span>
        <span class="banner-tag">Tester Portal</span>
      </div>
      <h2>Sign in</h2>
      <p class="signin-lead">Create and share one-time guest arrival links.</p>
      @if (now.step === 'failed') {
        <p class="notice error" role="alert">{{ now.message }}</p>
      }
      <button
        type="button"
        class="google-signin"
        [attr.aria-disabled]="now.step === 'busy'"
        (click)="signInWithGoogle()"
      >
        <span class="google-badge" aria-hidden="true">
          <svg viewBox="0 0 24 24">
            <path
              fill="#4285F4"
              d="M23.745 12.27c0-.79-.07-1.54-.19-2.27H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-8.97Z"
            />
            <path
              fill="#34A853"
              d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24Z"
            />
            <path
              fill="#FBBC05"
              d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14Z"
            />
            <path
              fill="#EA4335"
              d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96Z"
            />
          </svg>
        </span>
        <span class="google-label">{{
          now.step === 'busy' && now.action === 'google' ? 'Signing in…' : 'Sign in with Google'
        }}</span>
        <svg class="google-chevron" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
          <path
            fill-rule="evenodd"
            d="M7.293 14.707a1 1 0 0 1 0-1.414L10.586 10 7.293 6.707a1 1 0 0 1 1.414-1.414l4 4a1 1 0 0 1 0 1.414l-4 4a1 1 0 0 1-1.414 0Z"
            clip-rule="evenodd"
          />
        </svg>
      </button>
      <p class="domain-note">
        <svg viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
          <path
            fill-rule="evenodd"
            d="M2.166 4.999A11.954 11.954 0 0 0 10 1.944a11.954 11.954 0 0 0 7.834 3.055c.11.65.166 1.32.166 2.001 0 5.225-3.34 9.67-8 11.317C5.34 16.67 2 12.225 2 7c0-.682.057-1.35.166-2.001Zm11.541 3.708a1 1 0 0 0-1.414-1.414L9 10.586 7.707 9.293a1 1 0 0 0-1.414 1.414l2 2a1 1 0 0 0 1.414 0l4-4Z"
            clip-rule="evenodd"
          />
        </svg>
        <span>Requires a monsterrg.com Google account</span>
      </p>
      <div class="reviewer-drawer" [class.open]="reviewerOpen()">
        <button
          type="button"
          class="drawer-toggle"
          [attr.aria-expanded]="reviewerOpen()"
          aria-controls="reviewer-form"
          (click)="reviewerOpen.set(!reviewerOpen())"
        >
          <span>External reviewer? Sign in with email</span>
          <svg class="drawer-chevron" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
            <path
              fill-rule="evenodd"
              d="M5.293 7.293a1 1 0 0 1 1.414 0L10 10.586l3.293-3.293a1 1 0 1 1 1.414 1.414l-4 4a1 1 0 0 1-1.414 0l-4-4a1 1 0 0 1 0-1.414Z"
              clip-rule="evenodd"
            />
          </svg>
        </button>
        <div id="reviewer-form" class="drawer-panel">
          <div class="drawer-panel-inner">
            <form [formGroup]="form" (ngSubmit)="signIn()" novalidate>
              <label for="email">Reviewer email</label>
              <input
                id="email"
                type="email"
                formControlName="email"
                autocomplete="username"
                placeholder="reviewer@example.com"
              />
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
                {{
                  now.step === 'busy' && now.action === 'password'
                    ? 'Signing in…'
                    : 'Sign in with email'
                }}
              </button>
            </form>
          </div>
        </div>
      </div>
      <p class="guest-help">Looking to add your flight? <a href="/flight">Guest instructions</a></p>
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
      <div class="ready-workspace" [class.is-refreshing]="refreshing()">
        <div class="link-controls">
          @if (now.step === 'ready') {
            <p class="lead">
              One-time guest link — valid until flight details are sent or check-in day ends.
            </p>
            @if (now.error) {
              <p class="notice error" role="alert">{{ now.error }} The link below still works.</p>
            }
            <button
              type="button"
              class="secondary create-btn"
              [attr.aria-disabled]="refreshing()"
              (click)="create()"
            >
              <svg
                viewBox="0 0 20 20"
                fill="currentColor"
                class="btn-icon"
                [class.spinning]="refreshing()"
                aria-hidden="true"
              >
                <path
                  fill-rule="evenodd"
                  d="M15.312 11.424a5.5 5.5 0 0 1-9.201 2.466l-.312-.311h2.433a.75.75 0 0 0 0-1.5H3.989a.75.75 0 0 0-.75.75v4.242a.75.75 0 0 0 1.5 0v-2.43l.31.31a7 7 0 0 0 11.712-3.138.75.75 0 0 0-1.449-.39Zm1.23-3.723a.75.75 0 0 0 .219-.53V2.929a.75.75 0 0 0-1.5 0V5.36l-.31-.31A7 7 0 0 0 3.239 8.188a.75.75 0 1 0 1.448.389A5.5 5.5 0 0 1 13.89 6.11l.311.31h-2.432a.75.75 0 0 0 0 1.5h4.243a.75.75 0 0 0 .53-.219Z"
                  clip-rule="evenodd"
                />
              </svg>
              <span>{{ refreshing() ? 'Creating…' : 'Create another link' }}</span>
            </button>
            <a class="button main open-link" [href]="now.link" target="_blank" rel="noopener">
              <span>Open magic link</span>
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                class="btn-icon"
                aria-hidden="true"
              >
                <path
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  d="M15 4V2m0 14v-2M8 9h2m10 0h2M17.8 11.8L19 13M17.8 6.2L19 5M3 21l9-9M12.2 6.2L11 5"
                />
              </svg>
            </a>
            <p class="copy-status" role="status">{{ now.copied }}</p>
            <div class="link-box">
              <div class="link-preview">
                <div class="link-preview-header">
                  <span class="link-label">Magic link</span>
                  <button
                    type="button"
                    class="copy-btn"
                    [class.copied]="now.copied === 'Copied'"
                    (click)="copy(now.link, now.record)"
                  >
                    @if (now.copied === 'Copied') {
                      <svg viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
                        <path
                          fill-rule="evenodd"
                          d="M16.704 4.153a.75.75 0 0 1 .143 1.052l-8 10.5a.75.75 0 0 1-1.127.075l-4.5-4.5a.75.75 0 0 1 1.06-1.06l3.894 3.893 7.48-9.817a.75.75 0 0 1 1.05-.143Z"
                          clip-rule="evenodd"
                        />
                      </svg>
                      <span>Copied</span>
                    } @else {
                      <svg viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
                        <path
                          d="M7 3.5A1.5 1.5 0 0 1 8.5 2h3.879a1.5 1.5 0 0 1 1.06.44l3.122 3.12A1.5 1.5 0 0 1 17 6.622V12.5a1.5 1.5 0 0 1-1.5 1.5h-1v-3.379a3 3 0 0 0-.879-2.121L10.5 5.379A3 3 0 0 0 8.379 4.5H7v-1Z"
                        />
                        <path
                          d="M4.5 6A1.5 1.5 0 0 0 3 7.5v9A1.5 1.5 0 0 0 4.5 18h7a1.5 1.5 0 0 0 1.5-1.5v-5.879a1.5 1.5 0 0 0-.44-1.06L9.44 6.439A1.5 1.5 0 0 0 8.378 6H4.5Z"
                        />
                      </svg>
                      <span>Copy</span>
                    }
                  </button>
                </div>
                <code>{{ now.link }}</code>
              </div>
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
          } @else {
            <p class="lead">
              Generate the same one-time arrival link that would be emailed to a guest before their
              trip to collect flight details.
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
              <span>{{ now.step === 'busy' ? 'Creating…' : 'Create magic link' }}</span>
              <svg viewBox="0 0 20 20" fill="currentColor" class="btn-icon" aria-hidden="true">
                <path
                  d="M10.75 4.75a.75.75 0 0 0-1.5 0v4.5h-4.5a.75.75 0 0 0 0 1.5h4.5v4.5a.75.75 0 0 0 1.5 0v-4.5h4.5a.75.75 0 0 0 0-1.5h-4.5v-4.5Z"
                />
              </svg>
            </button>
            <button type="button" class="secondary open-link" disabled>
              <span>Open magic link</span>
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                class="btn-icon"
                aria-hidden="true"
              >
                <path
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  d="M15 4V2m0 14v-2M8 9h2m10 0h2M17.8 11.8L19 13M17.8 6.2L19 5M3 21l9-9M12.2 6.2L11 5"
                />
              </svg>
            </button>
            <p class="copy-status" role="status"></p>
            <div class="link-box">
              <div class="link-preview is-empty">
                <div class="link-preview-header">
                  <span class="link-label">Magic link</span>
                  <button type="button" class="copy-btn" disabled>
                    <svg viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
                      <path
                        d="M7 3.5A1.5 1.5 0 0 1 8.5 2h3.879a1.5 1.5 0 0 1 1.06.44l3.122 3.12A1.5 1.5 0 0 1 17 6.622V12.5a1.5 1.5 0 0 1-1.5 1.5h-1v-3.379a3 3 0 0 0-.879-2.121L10.5 5.379A3 3 0 0 0 8.379 4.5H7v-1Z"
                      />
                      <path
                        d="M4.5 6A1.5 1.5 0 0 0 3 7.5v9A1.5 1.5 0 0 0 4.5 18h7a1.5 1.5 0 0 0 1.5-1.5v-5.879a1.5 1.5 0 0 0-.44-1.06L9.44 6.439A1.5 1.5 0 0 0 8.378 6H4.5Z"
                      />
                    </svg>
                    <span>Copy</span>
                  </button>
                </div>
                <code>No link created yet</code>
              </div>
              <p class="tip">
                <svg viewBox="0 0 20 20" fill="currentColor" class="tip-icon" aria-hidden="true">
                  <path
                    fill-rule="evenodd"
                    d="M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0Zm-7-4a1 1 0 1 1-2 0 1 1 0 0 1 2 0ZM9 9a.75.75 0 0 0 0 1.5h.253a.25.25 0 0 1 .244.304l-.459 2.066A1.75 1.75 0 0 0 10.747 15H11a.75.75 0 0 0 0-1.5h-.253a.25.25 0 0 1-.244-.304l.459-2.066A1.75 1.75 0 0 0 9.253 9H9Z"
                    clip-rule="evenodd"
                  />
                </svg>
                <span
                  >Click <strong>Create magic link</strong> to generate a one-time guest URL.</span
                >
              </p>
            </div>
          }
        </div>
        @let record = now.step === 'ready' ? now.record : undefined;
        <div class="record-section">
          <div class="record-heading">
            <h3>Demo database record</h3>
            <span>Flight saves here</span>
          </div>
          <div class="record-card" [class.summary]="!!record" [class.is-empty]="!record">
            <div class="guest-header">
              <div class="guest-identity">
                <div class="guest-name">{{ record?.name ?? '—' }}</div>
                <div class="guest-email">
                  {{ record?.email ?? 'Create a magic link to load a guest' }}
                </div>
              </div>
              <div class="checkin-badge">
                <span class="badge-label">Check-in</span>
                <span class="badge-date">{{
                  record ? (record.checkinDate | date: 'EEE, MMM d, y') : '—'
                }}</span>
              </div>
            </div>
            <dl class="id-strip">
              <div>
                <dt>Customer ID</dt>
                <dd>{{ record?.customerId ?? '—' }}</dd>
              </div>
              <div>
                <dt>Reservation ID</dt>
                <dd>{{ record?.reservationId ?? '—' }}</dd>
              </div>
            </dl>
            <div class="flight-pending">
              <div class="pending-header">
                <span class="pending-title">Flight details</span>
                <span class="pending-tag">{{
                  record ? 'Awaiting submission' : 'Pending link'
                }}</span>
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
      </div>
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
    .account {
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
    .link-preview code {
      display: block;
      font-family: ui-monospace, monospace;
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
  protected readonly reviewerOpen = signal(false);
  protected readonly refreshing = signal(false);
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
    if (this.status().step === 'busy' || this.refreshing() || this.access() !== 'authorized') {
      return;
    }
    const checkId = this.authCheckId;
    const isStale = () =>
      this.destroyed || checkId !== this.authCheckId || this.access() !== 'authorized';
    const before = this.status();
    // The link on screen still works, so it stays if another can't be made.
    const fail = (message: string) =>
      before.step === 'ready'
        ? this.status.set({ ...before, copied: '', error: message })
        : this.fail(message);
    if (before.step === 'ready') {
      this.refreshing.set(true);
    } else {
      this.status.set({ step: 'busy' });
    }
    try {
      const user = (await testerAuth()).currentUser;
      const token = await this.readIdToken(user);
      if (isStale()) return;
      if (!token) {
        fail(CREATE_FAILED[401]);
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
        fail('No test reservations are available right now.');
      } else {
        fail(CREATE_FAILED[response.status] ?? 'Something went wrong. Please try again.');
      }
    } catch {
      if (isStale()) return;
      fail('Something went wrong. Please try again.');
    } finally {
      this.refreshing.set(false);
      // The button that was pressed may be gone. An error comes before the "Link ready" note.
      if (!isStale()) {
        const now = this.status();
        const failed = now.step === 'failed' || (now.step === 'ready' && now.error);
        focusOn(`app-tester-page .notice${failed ? '.error' : ''}`, this.injector);
      }
    }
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
