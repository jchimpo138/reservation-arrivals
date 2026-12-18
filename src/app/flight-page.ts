import { Component, inject, input, output, signal } from '@angular/core';
import { NonNullableFormBuilder, ReactiveFormsModule } from '@angular/forms';
import {
  MAX_COMMENTS,
  MAX_GUESTS,
  validateFlight,
  type FlightErrors,
  type FlightInfoPayload,
} from '../../shared/flight';
import type { LinkState } from './invite-page';
import { postJson } from './post-json';

type Failure = 'not-accepted' | 'not-sent' | 'problem';

const FAILURE_TEXT: Record<Failure, string> = {
  'not-accepted':
    'Your flight details were not sent. They were not accepted, so please check them and try again.',
  'not-sent': 'Your flight details were not sent. Please try again.',
  problem:
    "There was a problem sending your flight details. You're not done yet. Please try again.",
};

@Component({
  selector: 'app-flight-page',
  imports: [ReactiveFormsModule],
  template: `
    @if (sent(); as flight) {
      <h2>Your flight details were sent</h2>
      <p class="notice success" role="status">You're all set. There's nothing more to do.</p>
      @if (linkLeftOpen()) {
        <p>
          Your link couldn't be closed, so it may still open this form. There's no need to send your
          details again.
        </p>
      }
      <dl class="summary">
        <dt>Airline</dt>
        <dd>{{ flight.airline }}</dd>
        <dt>Flight number</dt>
        <dd>{{ flight.flightNumber }}</dd>
        <dt>Arrival</dt>
        <dd>{{ flight.arrivalDate }} at {{ flight.arrivalTime }}</dd>
        <dt>Guests</dt>
        <dd>{{ flight.numOfGuests }}</dd>
        @if (flight.comments) {
          <dt>Comments</dt>
          <dd>{{ flight.comments }}</dd>
        }
      </dl>
    } @else {
      <p>Tell us when you land so your airport pickup can be arranged.</p>
      @if (failure(); as failure) {
        <p class="notice error" role="alert">{{ failureText[failure] }}</p>
      }
      <form [formGroup]="form" (ngSubmit)="submit()" novalidate>
        <label for="airline">Airline</label>
        <input
          id="airline"
          formControlName="airline"
          autocomplete="off"
          [attr.aria-invalid]="!!errors().airline"
          aria-describedby="airline-error"
        />
        <p class="field-error" id="airline-error">{{ errors().airline }}</p>

        <label for="flightNumber">Flight number</label>
        <input
          id="flightNumber"
          formControlName="flightNumber"
          autocomplete="off"
          placeholder="AA 1234"
          [attr.aria-invalid]="!!errors().flightNumber"
          aria-describedby="flightNumber-error"
        />
        <p class="field-error" id="flightNumber-error">{{ errors().flightNumber }}</p>

        <label for="arrivalDate">Arrival date</label>
        <input
          id="arrivalDate"
          type="date"
          formControlName="arrivalDate"
          [attr.aria-invalid]="!!errors().arrivalDate"
          aria-describedby="arrivalDate-error"
        />
        <p class="field-error" id="arrivalDate-error">{{ errors().arrivalDate }}</p>

        <label for="arrivalTime">Arrival time (local)</label>
        <input
          id="arrivalTime"
          type="time"
          formControlName="arrivalTime"
          [attr.aria-invalid]="!!errors().arrivalTime"
          aria-describedby="arrivalTime-error"
        />
        <p class="field-error" id="arrivalTime-error">{{ errors().arrivalTime }}</p>

        <label for="numOfGuests">Number of guests</label>
        <input
          id="numOfGuests"
          type="number"
          min="1"
          [max]="maxGuests"
          formControlName="numOfGuests"
          [attr.aria-invalid]="!!errors().numOfGuests"
          aria-describedby="numOfGuests-error"
        />
        <p class="field-error" id="numOfGuests-error">{{ errors().numOfGuests }}</p>

        <label for="comments">Comments (optional)</label>
        <textarea
          id="comments"
          rows="3"
          [maxlength]="maxComments"
          formControlName="comments"
          [attr.aria-invalid]="!!errors().comments"
          aria-describedby="comments-error"
        ></textarea>
        <p class="field-error" id="comments-error">{{ errors().comments }}</p>

        <button type="submit" [disabled]="sending()">
          {{ sending() ? 'Sending…' : 'Send flight details' }}
        </button>
      </form>
    }
  `,
})
export class FlightPage {
  /** The invitation token, sent with the details so the server can check the link again. */
  readonly token = input.required<string>();
  /** The link can no longer be used (for example it expired while the form was open). */
  readonly linkRejected = output<LinkState>();

  protected readonly maxGuests = MAX_GUESTS;
  protected readonly maxComments = MAX_COMMENTS;
  protected readonly failureText = FAILURE_TEXT;

  protected readonly form = inject(NonNullableFormBuilder).group({
    airline: '',
    flightNumber: '',
    arrivalDate: '',
    arrivalTime: '',
    numOfGuests: null as number | null,
    comments: '',
  });

  protected readonly errors = signal<FlightErrors>({});
  protected readonly failure = signal<Failure | null>(null);
  protected readonly sending = signal(false);
  protected readonly sent = signal<FlightInfoPayload | null>(null);
  /** MRG has the details, but the server couldn't mark the link used. */
  protected readonly linkLeftOpen = signal(false);

  protected async submit() {
    this.failure.set(null);
    // The same rules the server applies.
    const checked = validateFlight(this.form.getRawValue());
    if ('errors' in checked) {
      this.showErrors(checked.errors);
      return;
    }
    this.errors.set({});
    this.sending.set(true);
    try {
      const { status, data } = await postJson<{
        outcome?: string;
        errors?: FlightErrors;
        state?: LinkState;
        linkClosed?: boolean;
      }>('/api/flight', { token: this.token(), flight: checked.flight });
      if (status === 403 && data?.state) this.linkRejected.emit(data.state);
      else if (status === 400 && data?.errors) this.showErrors(data.errors);
      else if (status === 200 && data?.outcome === 'sent') {
        this.linkLeftOpen.set(data.linkClosed === false);
        this.sent.set(checked.flight);
      } else if (
        status === 200 &&
        (data?.outcome === 'not-accepted' || data?.outcome === 'not-sent')
      ) {
        this.failure.set(data.outcome);
      }
      // Anything else, including a lost connection, may or may not have reached MRG.
      else this.failure.set('problem');
    } catch {
      this.failure.set('problem');
    } finally {
      this.sending.set(false);
    }
  }

  private showErrors(errors: FlightErrors) {
    this.errors.set(errors);
    // Move focus to the first field with a problem once the page has updated.
    setTimeout(() => document.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus());
  }
}
