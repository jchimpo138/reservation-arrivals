import { Component, inject, Injector, input, output, signal } from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule } from '@angular/forms';
import {
  arrivalDates,
  flightProblem,
  MAX_GUESTS,
  validateFlight,
  type FlightErrors,
  type FlightField,
  type FlightInfoPayload,
} from '../../shared/flight-validation';
import { AirlineField } from './airline-field';
import { codeMismatch } from './airlines';
import { Confetti } from './confetti';
import { focusOn } from './focus-on';
import type { LinkState } from './invite-page';
import { postJson } from './post-json';

type Failure = 'not-accepted' | 'not-sent' | 'sending' | 'limit' | 'problem';

const FAILURE_TEXT: Record<Failure, string> = {
  'not-accepted':
    'Your flight details were not sent. You’re not done yet. These details weren’t accepted. Please change what’s wrong and send them again.',
  'not-sent':
    'Your flight details were not sent. You’re not done yet. Your resort doesn’t have these details. Please try again.',
  sending: 'Your flight details are already being sent. Please wait a minute, then try again.',
  limit:
    'Your flight details were not sent, because this link has been tried too many times. Please contact your reservation agent for a new link.',
  problem:
    'There was a problem sending your flight details. You’re not done yet. Please try again.',
};

/** Where the guest is with sending their details. */
type Status =
  | { step: 'editing' }
  | { step: 'sending' }
  | { step: 'failed'; reason: Failure }
  // linkLeftOpen: MRG has the details, but the server couldn't mark the link used.
  | { step: 'sent'; flight: FlightInfoPayload; linkLeftOpen: boolean };

/** A form field checked by the shared rules as the guest types. Its error is `{ message }`. */
const control = <T>(field: FlightField, value: T) =>
  new FormControl(value, {
    nonNullable: true,
    validators: ({ value }) => {
      const message = flightProblem(field, value);
      return message ? { message } : null;
    },
  });

@Component({
  selector: 'app-flight-page',
  imports: [AirlineField, Confetti, ReactiveFormsModule],
  host: { '(window:beforeunload)': 'warnIfUnsent($event)' },
  template: `
    @let now = status();
    @if (now.step === 'sent') {
      @let flight = now.flight;
      <app-confetti />
      <h2>Congratulations! You’re all set!</h2>
      <p class="notice success" role="status">
        We have your flight details. All that’s left is to pack and enjoy your trip!
      </p>
      @if (now.linkLeftOpen) {
        <p>
          Your link couldn't be closed, so it may still open this form. There's no need to send your
          details again.
        </p>
      }
      <dl class="summary">
        <dt>Arrival date</dt>
        <dd>{{ flight.arrivalDate }}</dd>
        <dt>Arrival time</dt>
        <dd>{{ flight.arrivalTime }}</dd>
        <dt>Airline</dt>
        <dd>{{ flight.airline }}</dd>
        <dt>Flight number</dt>
        <dd>{{ flight.flightNumber }}</dd>
        <dt>Number of guests</dt>
        <dd>{{ flight.numOfGuests }}</dd>
        @if (flight.comments) {
          <dt>Comments</dt>
          <dd>{{ flight.comments }}</dd>
        }
      </dl>
    } @else {
      <p>Tell us about your flight so your resort can get ready to welcome you.</p>
      @if (now.step === 'failed') {
        <p class="notice error" role="alert">{{ failureText[now.reason] }}</p>
      }
      <form [formGroup]="form" (ngSubmit)="submit()" novalidate>
        <label for="airline">Airline</label>
        <app-airline-field [control]="form.controls.airline" [invalid]="!!problem('airline')" />
        <p class="field-error" id="airline-error">{{ problem('airline') }}</p>

        <label for="flightNumber">Flight number</label>
        <input
          id="flightNumber"
          formControlName="flightNumber"
          autocomplete="off"
          [attr.aria-invalid]="!!problem('flightNumber')"
          aria-describedby="flightNumber-hint flightNumber-error"
        />
        <p class="hint" id="flightNumber-hint">For example, BA117, DL89 or DL2549</p>
        <p class="hint" role="status">
          <strong>{{ mismatch() }}</strong>
        </p>
        <p class="field-error" id="flightNumber-error">{{ problem('flightNumber') }}</p>

        <label for="arrivalDate">Arrival date</label>
        <!-- No min: Firefox would fill its calendar with gray blocks. Past dates get an error. -->
        <input
          id="arrivalDate"
          type="date"
          [max]="lastDate"
          formControlName="arrivalDate"
          [attr.aria-invalid]="!!problem('arrivalDate')"
          aria-describedby="arrival-hint arrivalDate-error"
        />
        <p class="field-error" id="arrivalDate-error">{{ problem('arrivalDate') }}</p>

        <label for="arrivalTime">Arrival time</label>
        <input
          id="arrivalTime"
          type="time"
          formControlName="arrivalTime"
          [attr.aria-invalid]="!!problem('arrivalTime')"
          aria-describedby="arrival-hint arrivalTime-error"
        />
        <p class="hint" id="arrival-hint">
          Enter the local arrival date and time printed on your itinerary—not your departure time.
          For an overnight flight, use the day you land.
        </p>
        <p class="field-error" id="arrivalTime-error">{{ problem('arrivalTime') }}</p>

        <label for="numOfGuests">Number of guests</label>
        <input
          id="numOfGuests"
          type="number"
          min="1"
          [max]="maxGuests"
          formControlName="numOfGuests"
          [attr.aria-invalid]="!!problem('numOfGuests')"
          aria-describedby="numOfGuests-hint numOfGuests-error"
        />
        <p class="hint" id="numOfGuests-hint">Include yourself</p>
        <p class="field-error" id="numOfGuests-error">{{ problem('numOfGuests') }}</p>

        <label for="comments">Comments (optional)</label>
        <textarea
          id="comments"
          rows="3"
          formControlName="comments"
          [attr.aria-invalid]="!!problem('comments')"
          aria-describedby="comments-hint comments-error"
        ></textarea>
        <p class="hint" id="comments-hint">
          We’ll pass this along, but can’t guarantee special requests. Please don’t include personal
          information.
        </p>
        <p class="field-error" id="comments-error">{{ problem('comments') }}</p>

        <!-- Looks disabled until every field is valid, but pressing it still shows what's missing. -->
        <button type="submit" [attr.aria-disabled]="now.step === 'sending' || form.invalid">
          {{ now.step === 'sending' ? 'Sending…' : 'Send flight details' }}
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

  private readonly injector = inject(Injector);
  protected readonly maxGuests = MAX_GUESTS;
  protected readonly lastDate = arrivalDates().max;
  protected readonly failureText = FAILURE_TEXT;

  protected readonly form = new FormGroup({
    airline: control('airline', ''),
    flightNumber: control('flightNumber', ''),
    arrivalDate: control('arrivalDate', ''),
    arrivalTime: control('arrivalTime', ''),
    numOfGuests: control('numOfGuests', null as number | null),
    comments: control('comments', ''),
  });

  protected readonly status = signal<Status>({ step: 'editing' });

  /** Has the browser ask before leaving, because typed details and the link would both be lost. */
  protected warnIfUnsent(event: Event) {
    const typed = Object.values(this.form.getRawValue()).some((value) => value);
    if (typed && this.status().step !== 'sent') event.preventDefault();
  }

  /** What to say under a field: nothing until the guest has left it, or tried to send. */
  protected problem(field: FlightField): string {
    const { touched, errors } = this.form.controls[field];
    return touched ? (errors?.['message'] ?? '') : '';
  }

  /** Asks about an unlikely flight number once the guest has left it. It can still be sent. */
  protected mismatch(): string {
    const { airline, flightNumber } = this.form.controls;
    return flightNumber.touched && flightNumber.valid
      ? codeMismatch(airline.value, flightNumber.value)
      : '';
  }

  protected async submit() {
    // The button still works while it looks disabled, so a second press can arrive.
    if (this.status().step === 'sending') return;
    // The same rules the server applies, checked again in case the day has changed since.
    const checked = validateFlight(this.form.getRawValue());
    if ('errors' in checked) {
      this.showErrors(checked.errors);
      return;
    }
    this.status.set({ step: 'sending' });
    try {
      const { status: code, data } = await postJson<{
        outcome?: string;
        errors?: FlightErrors;
        state?: LinkState;
        linkClosed?: boolean;
      }>('/api/flight', { token: this.token(), flight: checked.flight });
      if (code === 403 && data?.state) {
        this.status.set({ step: 'editing' });
        this.linkRejected.emit(data.state);
      } else if (code === 400 && data?.errors) {
        if (Object.keys(data.errors).length) this.showErrors(data.errors);
        else this.showFailure('not-accepted');
      } else if (code === 200 && data?.outcome === 'sent') {
        this.status.set({
          step: 'sent',
          flight: checked.flight,
          linkLeftOpen: data.linkClosed === false,
        });
        focusOn('app-flight-page h2', this.injector);
      } else if (data?.outcome && Object.hasOwn(FAILURE_TEXT, data.outcome)) {
        this.showFailure(data.outcome as Failure);
      }
      // Anything else, including a lost connection, may or may not have reached MRG.
      else this.showFailure('problem');
    } catch {
      this.showFailure('problem');
    }
  }

  private showFailure(reason: Failure) {
    this.status.set({ step: 'failed', reason });
    // The message is above the form, which on a phone is off screen from the button.
    focusOn('app-flight-page .notice.error', this.injector);
  }

  private showErrors(errors: FlightErrors) {
    for (const [field, message] of Object.entries(errors)) {
      this.form.controls[field as FlightField].setErrors({ message });
    }
    // Also shows what is wrong with fields the guest hasn't reached.
    this.form.markAllAsTouched();
    this.status.set({ step: 'editing' });
    focusOn('[aria-invalid="true"]', this.injector);
  }
}
