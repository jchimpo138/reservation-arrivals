import { DatePipe, NgTemplateOutlet } from '@angular/common';
import { Component, effect, inject, Injector, input, output, signal } from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule } from '@angular/forms';
import {
  flightProblem,
  MAX_GUESTS,
  validateFlight,
  type FlightErrors,
  type FlightField,
  type FlightInfoPayload,
} from '../../shared/flight-validation';
import { AgentPhone } from './agent-phone';
import { AirlineField } from './airline-field';
import {
  airlineNamed,
  codeMismatch,
  codeOf,
  hasNoNumber,
  settleCode,
  shortName,
  type Airline,
} from './airlines';
import { Confetti } from './confetti';
import { focusOn } from './focus-on';
import type { LinkState } from './invite-page';
import { postJson } from './post-json';

type Failure = 'offline' | 'not-accepted' | 'not-sent' | 'sending' | 'limit' | 'problem';

const FAILURE_TEXT: Record<Failure, string> = {
  offline:
    'Your flight details were not sent. You’re not done yet. You’re offline. Please check your connection and try again.',
  'not-accepted':
    'Your flight details were not sent. You’re not done yet. These details weren’t accepted. Please change what’s wrong and send them again.',
  'not-sent':
    'Your flight details were not sent. You’re not done yet. Your resort doesn’t have these details. Please try again.',
  sending: 'Your flight details are already being sent. Please wait a minute, then try again.',
  limit: 'This link has been tried too many times.',
  problem:
    'There was a problem, and we can’t tell whether your flight details arrived. Please try again.',
};

/** Where the guest is with sending their details. */
type Status =
  | { step: 'editing' }
  | { step: 'sending' }
  | { step: 'failed'; reason: Failure }
  // linkLeftOpen: the challenge endpoint has the details, but the server couldn't mark the link
  // used.
  | {
      step: 'sent';
      flight: FlightInfoPayload;
      reservationId?: string;
      confirmationNumber?: string;
      linkLeftOpen: boolean;
    };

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
  selector: 'app-flight-form',
  imports: [AgentPhone, AirlineField, Confetti, DatePipe, NgTemplateOutlet, ReactiveFormsModule],
  host: { '(window:beforeunload)': 'warnIfUnsent($event)' },
  template: `
    @let now = status();
    <!-- The same details, to check before sending and on the confirmation. -->
    <ng-template #details let-flight>
      <!-- UTC in and out, so the browser's own time zone never changes what the guest typed. -->
      @let arrival = flight.arrivalDate + 'T' + flight.arrivalTime + 'Z';
      <dt>Arrival date</dt>
      <dd>{{ arrival | date: 'EEE, MMM d, y' : 'UTC' }}</dd>
      <dt>Arrival time</dt>
      <dd>{{ arrival | date: 'shortTime' : 'UTC' }}</dd>
      <dt>Airline</dt>
      <dd>{{ flight.airline }}</dd>
      <dt>Flight number</dt>
      <dd>{{ flight.flightNumber }}</dd>
      <dt>Guests</dt>
      <dd>{{ flight.numOfGuests }}</dd>
      @if (flight.comments) {
        <dt>Comments</dt>
        <dd>{{ flight.comments }}</dd>
      }
    </ng-template>
    @if (now.step === 'sent') {
      <app-confetti />
      <div class="confirm-header">
        <h2>Flight details received</h2>
      </div>
      <p class="notice success" role="status">
        Thank you—we have your arrival details on file. Your getaway is right around the corner, and
        we look forward to welcoming you!
      </p>
      @if (now.linkLeftOpen) {
        <p>
          Your link couldn't be closed, so it may still open this form. There's no need to send your
          details again.
        </p>
      }
      <dl class="summary">
        @if (now.confirmationNumber) {
          <dt>Confirmation</dt>
          <dd>{{ now.confirmationNumber }}</dd>
        }
        <dt>Name</dt>
        <dd>{{ name() }}</dd>
        @if (now.reservationId) {
          <dt>Reservation ID</dt>
          <dd>{{ now.reservationId }}</dd>
        }
        <ng-container
          [ngTemplateOutlet]="details"
          [ngTemplateOutletContext]="{ $implicit: now.flight }"
        />
      </dl>
      <p class="after-summary fine-print">
        If your flight changes, please contact your reservation agent at <app-agent-phone />.
      </p>
      <button type="button" (click)="print()">Print page</button>
    } @else {
      <p>Please enter your upcoming flight details.</p>
      @if (now.step === 'failed') {
        <p class="notice error" role="alert">
          <span>
            {{ failureText[now.reason] }}
            @if (now.reason === 'limit') {
              Please contact your reservation agent at <app-agent-phone />.
            }
          </span>
        </p>
      }
      <form
        [formGroup]="form"
        (ngSubmit)="review(dialog)"
        (focusout)="settleFlightNumber()"
        novalidate
      >
        <label for="airline">Airline</label>
        <app-airline-field [control]="form.controls.airline" [invalid]="!!problem('airline')" />
        <div class="help">
          <p class="hint" id="airline-hint">Not in the list? Type the full name.</p>
          <p class="field-error" id="airline-error">{{ problem('airline') }}</p>
        </div>

        <label for="flightNumber">Flight number</label>
        <input
          #flightNumber
          id="flightNumber"
          (focus)="typeAfterCode(flightNumber)"
          formControlName="flightNumber"
          autocomplete="off"
          [attr.aria-invalid]="!!problem('flightNumber')"
          aria-describedby="flightNumber-hint flightNumber-error"
        />
        <div class="help flight-note">
          <p class="hint" id="flightNumber-hint">
            @if (airlineWithCode(); as airline) {
              {{ shortName(airline) }} usually uses {{ airline.iata }}. Edit if needed.
            } @else {
              For example, BA117, DL89 or DL2549
            }
          </p>
          <p class="heads-up" role="status">{{ mismatch() }}</p>
          <p class="field-error" id="flightNumber-error">{{ problem('flightNumber') }}</p>
        </div>

        <div class="pair">
          <div>
            <label for="arrivalDate">Arrival date</label>
            <!-- No min or max: Firefox would fill its calendar with gray blocks. Such dates get an error. -->
            <input
              id="arrivalDate"
              type="date"
              formControlName="arrivalDate"
              [attr.aria-invalid]="!!problem('arrivalDate')"
              aria-describedby="arrival-hint arrivalDate-error"
            />
            <p class="field-error" id="arrivalDate-error">{{ problem('arrivalDate') }}</p>
          </div>
          <div>
            <label for="arrivalTime">Arrival time</label>
            <input
              id="arrivalTime"
              type="time"
              formControlName="arrivalTime"
              [attr.aria-invalid]="!!problem('arrivalTime')"
              aria-describedby="arrival-hint arrivalTime-error"
            />
            <p class="field-error" id="arrivalTime-error">{{ problem('arrivalTime') }}</p>
          </div>
        </div>
        <div class="help">
          <p class="hint" id="arrival-hint">Use the local date and time when you land.</p>
          <p class="heads-up" role="status">{{ dateMismatch() }}</p>
        </div>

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
        <div class="help">
          <p class="hint" id="numOfGuests-hint">Include yourself</p>
          <p class="field-error" id="numOfGuests-error">{{ problem('numOfGuests') }}</p>
        </div>

        <label for="comments">Comments (optional)</label>
        <textarea
          id="comments"
          rows="3"
          formControlName="comments"
          [attr.aria-invalid]="!!problem('comments')"
          aria-describedby="comments-hint comments-error"
        ></textarea>
        <div class="help">
          <p class="hint" id="comments-hint">
            We’ll pass this along, but can’t guarantee special requests. Please don’t include
            personal information.
          </p>
          <p class="field-error" id="comments-error">{{ problem('comments') }}</p>
        </div>

        <!-- Looks disabled until every field is valid, but pressing it still shows what's missing. -->
        <button type="submit" [attr.aria-disabled]="now.step === 'sending' || form.invalid">
          {{ now.step === 'sending' ? 'Sending…' : 'Review details' }}
        </button>
      </form>

      <!-- Closing it, with Edit or the Esc key, goes back to the form as it was. -->
      <dialog #dialog aria-labelledby="review-title" (close)="reviewing.set(undefined)">
        <!-- Focus starts here, not on a button, so holding Enter can't press one. -->
        <h2 id="review-title" tabindex="-1" autofocus>Check your details</h2>
        @if (reviewing(); as flight) {
          <dl class="summary">
            <ng-container
              [ngTemplateOutlet]="details"
              [ngTemplateOutletContext]="{ $implicit: flight }"
            />
          </dl>
        }
        <div class="pair">
          <button type="button" (click)="dialog.close()">Edit</button>
          <button type="button" class="main" (click)="send(dialog)">Send flight details</button>
        </div>
      </dialog>
    }
  `,
})
export class FlightForm {
  /** The invitation token, sent with the details so the server can check the link again. */
  readonly token = input.required<string>();
  /** The guest's name from the reservation, shown on the confirmation. */
  readonly name = input.required<string>();
  /** The reservation's check-in date (YYYY-MM-DD), used to pre-fill arrivalDate. */
  readonly checkinDate = input('');
  /** The link can no longer be used (for example it expired while the form was open). */
  readonly linkRejected = output<LinkState>();
  /** The details were sent, and the confirmation is showing. */
  readonly sent = output();

  private readonly injector = inject(Injector);
  protected readonly maxGuests = MAX_GUESTS;
  protected readonly shortName = shortName;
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
  /** The checked details, while the guest looks them over before sending. */
  protected readonly reviewing = signal<FlightInfoPayload | undefined>(undefined);
  private reviewingSince = 0;

  constructor() {
    const { airline, flightNumber, arrivalDate } = this.form.controls;
    // Fills in the airline's code, but never touches a flight number that has its digits.
    airline.valueChanges.subscribe((name) => {
      if (hasNoNumber(flightNumber.value)) flightNumber.setValue(codeOf(name));
    });
    // Pre-fills arrivalDate with the reservation's check-in date unless the guest already edited it.
    effect(() => {
      const day = this.checkinDate();
      if (day && !arrivalDate.dirty) {
        arrivalDate.setValue(day, { emitEvent: false });
        arrivalDate.updateValueAndValidity({ emitEvent: false });
      }
    });
  }

  /** The airline, if it's a listed one and the flight number starts with its usual code. */
  protected airlineWithCode(): Airline | undefined {
    const airline = airlineNamed(this.form.controls.airline.value);
    const flightNumber = this.form.controls.flightNumber.value.toUpperCase();
    return airline && flightNumber.startsWith(airline.iata) ? airline : undefined;
  }

  /** Puts the cursor after a filled-in code. Arriving with Tab would select it, to be typed over. */
  protected typeAfterCode(box: HTMLInputElement) {
    if (!box.value || !hasNoNumber(box.value)) return;
    const toEnd = () => box.setSelectionRange(box.value.length, box.value.length);
    toEnd(); // At once, for the next key pressed after Tab.
    setTimeout(toEnd); // Again once the browser has placed the cursor, as it does after a click.
  }

  /** Once the guest leaves any field, sorts out a number typed without its code, or with two. */
  protected settleFlightNumber() {
    const { airline, flightNumber } = this.form.controls;
    const settled = settleCode(flightNumber.value, codeOf(airline.value));
    if (settled !== flightNumber.value) flightNumber.setValue(settled);
  }

  /**
   * Has the browser ask before leaving, because typed details would be lost. Not once the link is out
   * of tries: they can't be sent, and browsers would also ask when the guest taps the agent's number.
   */
  protected warnIfUnsent(event: Event) {
    const now = this.status();
    const done = now.step === 'sent' || (now.step === 'failed' && now.reason === 'limit');
    if (this.form.dirty && !done) event.preventDefault();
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

  /** Asks when the guest picks an arrival date other than their check-in day. */
  protected dateMismatch(): string {
    const checkin = this.checkinDate();
    const { arrivalDate } = this.form.controls;
    if (!checkin || !arrivalDate.valid || arrivalDate.value === checkin) return '';
    return 'Please confirm: resort pickup is typically on your check-in date.';
  }

  /** Shows the details to look over, once they pass the checks. Nothing is sent yet. */
  protected review(dialog: HTMLDialogElement) {
    // The button still works while it looks disabled, so a second press can arrive.
    if (this.status().step === 'sending') return;
    this.settleFlightNumber(); // Enter submits without leaving the field.
    // The same rules the server applies, checked again in case the day has changed since.
    const checked = validateFlight(this.form.getRawValue());
    if ('errors' in checked) {
      this.showErrors(checked.errors);
      return;
    }
    this.reviewing.set(checked.flight);
    this.reviewingSince = performance.now();
    dialog.showModal();
  }

  /** Sends exactly what the guest just looked over. */
  protected async send(dialog: HTMLDialogElement) {
    const flight = this.reviewing();
    if (!flight) return; // A second press, when it's already on its way.
    // Send can open right under a double-click on Review, before the guest has seen the details.
    if (performance.now() - this.reviewingSince < 500) return;
    this.reviewing.set(undefined);
    dialog.close();
    // Only "offline" can be trusted: a browser that says it's online may still have no connection,
    // which ends as "problem" below.
    if (!navigator.onLine) {
      this.showFailure('offline');
      return;
    }
    this.status.set({ step: 'sending' });
    try {
      const { status: code, data } = await postJson<{
        outcome?: string;
        errors?: FlightErrors;
        state?: LinkState;
        reservationId?: string;
        confirmationNumber?: string;
        linkClosed?: boolean;
      }>('/api/flight', { token: this.token(), flight });
      if (code === 403 && data?.state) {
        this.status.set({ step: 'editing' });
        this.linkRejected.emit(data.state);
      } else if (code === 400 && data?.errors) {
        if (Object.keys(data.errors).length) this.showErrors(data.errors);
        else this.showFailure('not-accepted');
      } else if (code === 200 && data?.outcome === 'sent') {
        this.status.set({
          step: 'sent',
          flight,
          reservationId: data.reservationId,
          confirmationNumber: data.confirmationNumber,
          linkLeftOpen: data.linkClosed === false,
        });
        this.sent.emit();
        focusOn('app-flight-form h2', this.injector);
      } else if (data?.outcome && Object.hasOwn(FAILURE_TEXT, data.outcome)) {
        this.showFailure(data.outcome as Failure);
      }
      // Anything else, including a lost connection, may or may not have reached the challenge
      // endpoint.
      else this.showFailure('problem');
    } catch {
      this.showFailure('problem');
    }
  }

  protected print() {
    window.print();
  }

  private showFailure(reason: Failure) {
    this.status.set({ step: 'failed', reason });
    // The message is above the form, which on a phone is off screen from the button.
    focusOn('app-flight-form .notice.error', this.injector);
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
