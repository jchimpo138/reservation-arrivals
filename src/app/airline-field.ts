import { Component, ElementRef, input, signal, viewChild } from '@angular/core';
import { FormControl, ReactiveFormsModule } from '@angular/forms';
import { airlinesMatching, COMMON_AIRLINES, type Airline } from './airlines';

const isForwardTab = ({ key, shiftKey }: KeyboardEvent) => key === 'Tab' && !shiftKey;

/**
 * The airline box, with suggestions under it. The top one is highlighted, and Tab or Enter picks the
 * highlighted one. Guests can enter any other airline: what they typed stays when nothing matches,
 * or when they close the list with Escape or click away. Our own list, because browsers draw a
 * `<datalist>` their own way.
 */
@Component({
  selector: 'app-airline-field',
  imports: [ReactiveFormsModule],
  template: `
    <input
      #box
      id="airline"
      [formControl]="control()"
      autocomplete="off"
      role="combobox"
      aria-autocomplete="list"
      [attr.aria-expanded]="matches().length > 0"
      [attr.aria-controls]="matches().length ? 'airline-list' : null"
      [attr.aria-activedescendant]="active() >= 0 ? 'airline-' + active() : null"
      [attr.aria-invalid]="invalid()"
      aria-describedby="airline-hint airline-error"
      (input)="show(airlinesMatching(box.value))"
      (keydown)="onKey($event)"
      (blur)="show([])"
    />
    @if (matches().length) {
      <!-- Pressing the list, or its scrollbar, must not take focus from the box and close it. -->
      <ul
        #list
        id="airline-list"
        role="listbox"
        aria-label="Airlines"
        (mousedown)="$event.preventDefault()"
      >
        @for (airline of matches(); track airline.iata) {
          <li
            role="option"
            [id]="'airline-' + $index"
            [attr.aria-selected]="$index === active()"
            (click)="pick(airline)"
          >
            {{ airline.name }} <span>{{ airline.iata }}</span>
          </li>
        }
      </ul>
    }
  `,
  styles: `
    :host {
      display: block;
      position: relative;
    }
    ul {
      position: absolute;
      inset: calc(100% + 0.35rem) 0 auto;
      z-index: 1;
      max-height: 15.5rem;
      overflow-y: auto;
      margin: 0;
      padding: 0.35rem;
      border: 1px solid var(--field);
      border-radius: 0.75rem;
      background: #fff;
      box-shadow: 0 0.5rem 1.25rem rgb(0 0 0 / 15%);
      list-style: none;
    }
    li {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 1rem;
      min-height: 2.75rem;
      padding: 0.35rem 0.6rem;
      border-radius: 0.5rem;
      cursor: pointer;

      &:hover {
        background: var(--green-tint);
      }
      &[aria-selected='true'] {
        background: var(--green-dark);
        color: #fff;
      }
    }
  `,
})
export class AirlineField {
  readonly control = input.required<FormControl<string>>();
  readonly invalid = input(false);

  protected readonly airlinesMatching = airlinesMatching;
  /** The suggestions shown. The list is closed when there are none. */
  protected readonly matches = signal<readonly Airline[]>([]);
  /** The highlighted suggestion, or -1 when there are none. */
  protected readonly active = signal(-1);
  private readonly list = viewChild<ElementRef<HTMLElement>>('list');

  protected show(matches: readonly Airline[]) {
    this.matches.set(matches);
    this.active.set(matches.length ? 0 : -1);
  }

  protected pick(airline: Airline) {
    this.control().setValue(airline.name);
    this.show([]);
  }

  protected onKey(event: KeyboardEvent) {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      this.move(event.key === 'ArrowDown' ? 1 : -1);
    } else if (event.key === 'Escape') {
      this.show([]);
    } else if (this.active() >= 0 && (event.key === 'Enter' || isForwardTab(event))) {
      // Enter picks the suggestion instead of sending the form. Tab also moves to the next box.
      if (event.key === 'Enter') event.preventDefault();
      this.pick(this.matches()[this.active()]);
    }
  }

  /** Moves through the suggestions, or opens them. */
  private move(step: 1 | -1) {
    if (!this.matches().length) {
      const typed = this.control().value.trim();
      this.show(typed ? airlinesMatching(typed) : COMMON_AIRLINES);
      return;
    }
    const count = this.matches().length;
    this.active.set((this.active() + step + count) % count);
    this.list()?.nativeElement.children[this.active()]?.scrollIntoView({ block: 'nearest' });
  }
}
