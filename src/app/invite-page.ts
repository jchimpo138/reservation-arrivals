import { Component, inject, Injector, signal } from '@angular/core';
import { FlightPage } from './flight-page';
import { focusOn } from './focus-on';
import { postJson } from './post-json';

/** Why a link can't be used, as the server reports it (see invitationState). */
export type LinkState = 'invalid' | 'used' | 'expired' | 'replaced' | 'closed';
type View = 'no-link' | 'checking' | 'failed' | 'ok' | LinkState;

/** Reads the token after the # once, then removes it from the address bar and history. */
function takeTokenFromAddress(): string {
  const token = location.hash.slice(1);
  if (token) history.replaceState(null, '', location.pathname);
  return token;
}

@Component({
  selector: 'app-invite-page',
  imports: [FlightPage],
  // Another link opened in this tab changes only the part after #, which doesn't load the page again.
  host: { '(window:hashchange)': 'onHashChange()' },
  template: `
    @switch (view()) {
      @case ('no-link') {
        <h2>Open your invitation link</h2>
        <p>To add your flight details, open the link in the invitation email we sent you.</p>
      }
      @case ('checking') {
        <p role="status">Checking your link…</p>
      }
      @case ('failed') {
        <h2>We couldn’t load your flight</h2>
        <p class="notice error" role="alert">Something went wrong. Please try again.</p>
        <button type="button" class="main" (click)="check()">Try again</button>
      }
      @case ('ok') {
        <h2>Welcome, {{ name() }}</h2>
        <app-flight-page [token]="token" (linkRejected)="show($event)" />
      }
      @case ('used') {
        <h2>Your flight details were already sent</h2>
        <p>This link has been used, so there's nothing more to do.</p>
      }
      @case ('expired') {
        <h2>This link has expired</h2>
        <p>Please contact your reservation agent for a new link.</p>
      }
      @case ('replaced') {
        <h2>A newer link was sent</h2>
        <p>Please open the most recent invitation link in your email.</p>
      }
      @case ('closed') {
        <h2>Flight details can't be added for this reservation</h2>
        <p>Please contact your reservation agent.</p>
      }
      @case ('invalid') {
        <h2>That link didn’t work</h2>
        <p>Please open the link exactly as it appears in your invitation email.</p>
      }
    }
  `,
})
export class InvitePage {
  private readonly injector = inject(Injector);

  /** Kept only in memory: a page refresh needs the link from the email again. */
  protected readonly token = takeTokenFromAddress();

  protected readonly view = signal<View>(this.token ? 'checking' : 'no-link');
  protected readonly name = signal('');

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
      const { status, data } = await postJson<{ state: 'ok' | LinkState; name?: string }>(
        '/api/invitation',
        { token: this.token },
      );
      if (status !== 200 || !data?.state) throw new Error(`invitation ${status}`);
      this.name.set(data.name ?? '');
      this.show(data.state);
      // With no flight, this only wakes up the server and MRG while the guest fills in the form.
      if (data.state === 'ok') postJson('/api/flight', { token: this.token }).catch(() => null);
    } catch {
      this.show('failed');
    }
  }

  /** Changes what the page shows, and moves focus to its heading. */
  protected show(view: View) {
    this.view.set(view);
    focusOn('app-invite-page > h2', this.injector);
  }
}
