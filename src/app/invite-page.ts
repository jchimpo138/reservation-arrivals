import { DatePipe } from '@angular/common';
import { Component, inject, Injector, signal } from '@angular/core';
import { AgentPhone } from './agent-phone';
import { FlightForm } from './flight-form';
import { focusOn } from './focus-on';
import { postJson } from './post-json';

/** Why a link can't be used, as the server reports it (see invitationState). */
export type LinkState = 'invalid' | 'used' | 'expired' | 'closed';
type View = 'no-link' | 'checking' | 'failed' | 'ok' | LinkState;

const SAVED_TOKEN = 'invitation-token';

function clearSavedToken(): void {
  try {
    sessionStorage.removeItem(SAVED_TOKEN);
  } catch {
    // Storage unavailable or blocked; nothing to clear.
  }
}

/**
 * Takes the token after the # out of the address bar (browser history keeps it) and saves it for
 * this tab, so the page can be reloaded. Without one in the address, uses the saved one.
 */
function takeToken(): string {
  const token = location.hash.slice(1);
  if (token) history.replaceState(null, '', location.pathname);
  try {
    if (token) sessionStorage.setItem(SAVED_TOKEN, token);
    return token || (sessionStorage.getItem(SAVED_TOKEN) ?? '');
  } catch {
    return token; // The browser blocks storage: a reload needs the link again.
  }
}

@Component({
  selector: 'app-invite-page',
  imports: [AgentPhone, DatePipe, FlightForm],
  // Another link opened in this tab changes only the part after #, which doesn't load the page again.
  host: {
    '(window:hashchange)': 'onHashChange()',
    '[class.message]': "view() !== 'ok' && view() !== 'checking'",
    '[attr.data-view]': 'view()',
  },
  template: `
    @switch (view()) {
      @case ('no-link') {
        <h2>Open your personal link</h2>
        <p>To add your flight details, open the link in the email we sent you.</p>
      }
      @case ('checking') {
        <p role="status">Checking your link…</p>
      }
      @case ('failed') {
        <h2>We couldn’t load your flight</h2>
        <p role="alert">Something went wrong. Please try again.</p>
        <button type="button" class="main" (click)="check()">Try again</button>
      }
      @case ('ok') {
        @if (!sent()) {
          <h2>Welcome, {{ name() }}</h2>
          <p>
            You check in on <strong>{{ checkinDate() | date: 'EEE, MMM d, y' }}</strong>.
          </p>
        }
        <app-flight-form
          [token]="token"
          [name]="name()"
          [checkinDate]="checkinDate()"
          (linkRejected)="show($event)"
          (sent)="onSent()"
        />
      }
      @case ('used') {
        <h2>This link has already been used to submit flight details</h2>
        <p class="fine-print">
          If this wasn’t you, or your flight has changed, please contact your reservation agent at
          <app-agent-phone />.
        </p>
      }
      @case ('expired') {
        <h2>This link has expired</h2>
        <p class="fine-print">
          For a new link, please contact your reservation agent at <app-agent-phone />.
        </p>
      }
      @case ('closed') {
        <h2>Flight details can't be added for this reservation</h2>
        <p class="fine-print">Please contact your reservation agent at <app-agent-phone />.</p>
      }
      @case ('invalid') {
        <h2>That link didn’t work</h2>
        <p>Please open the link exactly as it appears in our email.</p>
        <p class="fine-print">
          If it still doesn’t work, please contact your reservation agent at <app-agent-phone />.
        </p>
      }
    }
    <!-- Only without a working link. Anyone else already has one. -->
    @if (view() === 'no-link' || view() === 'invalid') {
      <div class="tester-callout">
        <span class="tester-callout-label">Tester Access</span>
        <a class="button main" href="/">
          <span>Tester sign in</span>
          <svg viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
            <path
              fill-rule="evenodd"
              d="M3 10a.75.75 0 0 1 .75-.75h10.638L10.23 5.29a.75.75 0 1 1 1.04-1.08l5.5 5.25a.75.75 0 0 1 0 1.08l-5.5 5.25a.75.75 0 1 1-1.04-1.08l4.158-3.96H3.75A.75.75 0 0 1 3 10Z"
              clip-rule="evenodd"
            />
          </svg>
        </a>
      </div>
    }
  `,
})
export class InvitePage {
  private readonly injector = inject(Injector);

  protected readonly token = takeToken();

  protected readonly view = signal<View>(this.token ? 'checking' : 'no-link');
  protected readonly name = signal('');
  protected readonly checkinDate = signal('');
  /** The form shows its own heading once the details are sent. */
  protected readonly sent = signal(false);

  constructor() {
    if (this.token) void this.check();
  }

  /** Starts over with the new link, so it is read and removed like the first one. */
  protected onHashChange() {
    if (location.hash.slice(1)) this.reload();
  }

  protected reload() {
    location.reload();
  }

  /** Asks the server what the link can do. This never uses up the link. */
  protected async check() {
    this.view.set('checking');
    try {
      const { status, data } = await postJson<{
        state: 'ok' | LinkState;
        name?: string;
        checkinDate?: string;
      }>('/api/invitation', { token: this.token });
      if (status !== 200 || !data?.state) throw new Error(`invitation ${status}`);
      this.name.set(data.name ?? '');
      this.checkinDate.set(data.checkinDate ?? '');
      this.show(data.state);
      // With no flight, this only wakes up the server and the challenge endpoint while the guest
      // fills in the form.
      if (data.state === 'ok') postJson('/api/flight', { token: this.token }).catch(() => null);
    } catch {
      this.show('failed');
    }
  }

  /** Marks the submission complete and forgets the link, so a reload asks for one. */
  protected onSent() {
    clearSavedToken();
    this.sent.set(true);
  }

  /** Changes what the page shows, and moves focus to its heading. */
  protected show(view: View) {
    if (view === 'used' || view === 'expired' || view === 'closed' || view === 'invalid') {
      clearSavedToken();
    }
    this.view.set(view);
    focusOn('app-invite-page > h2', this.injector);
  }
}
