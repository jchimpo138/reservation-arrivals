import { TestBed } from '@angular/core/testing';
import { FormControl } from '@angular/forms';
import { AirlineField } from './airline-field';

describe('AirlineField', () => {
  async function open() {
    const control = new FormControl('', { nonNullable: true });
    const fixture = TestBed.createComponent(AirlineField);
    fixture.componentRef.setInput('control', control);
    await fixture.whenStable();
    const page: HTMLElement = fixture.nativeElement;
    const box = page.querySelector('input')!;
    const type = async (text: string) => {
      box.value = text;
      box.dispatchEvent(new Event('input'));
      await fixture.whenStable();
    };
    /** Presses a key, and says whether the form would still act on it. */
    const press = async (key: string, shiftKey = false) => {
      const goesOn = box.dispatchEvent(
        new KeyboardEvent('keydown', { key, shiftKey, cancelable: true }),
      );
      await fixture.whenStable();
      return goesOn;
    };
    const names = () =>
      [...page.querySelectorAll('li')].map((li) => li.firstChild!.textContent!.trim());
    const active = () => {
      const id = box.getAttribute('aria-activedescendant');
      return id && page.querySelector(`#${id}`)!.firstChild!.textContent!.trim();
    };
    return { control, fixture, page, box, type, press, names, active };
  }

  beforeEach(() => {
    // Not in the test browser.
    Element.prototype.scrollIntoView = vi.fn();
  });

  it('suggests as the guest types, and closes when nothing matches', async () => {
    const { box, type, names } = await open();
    expect(names()).toEqual([]);
    await type('de');
    expect(names()).toEqual(['Delta Air Lines']);
    expect(box.getAttribute('aria-expanded')).toBe('true');
    await type('dex');
    expect(names()).toEqual([]);
    expect(box.getAttribute('aria-expanded')).toBe('false');
  });

  it('fills in the full name when a suggestion is clicked', async () => {
    const { control, fixture, page, type, names } = await open();
    await type('dl');
    page.querySelector('li')!.click();
    await fixture.whenStable();
    expect(control.value).toBe('Delta Air Lines');
    expect(names()).toEqual([]);
  });

  it('highlights the top suggestion, and Tab fills it in and moves on', async () => {
    const { control, type, press, names, active } = await open();
    await type('air');
    expect(names()).toEqual(['Air Canada', 'Air France']);
    expect(active()).toBe('Air Canada');
    expect(await press('Tab'), 'moves to the next box').toBe(true);
    expect(control.value).toBe('Air Canada');
    expect(names()).toEqual([]);

    await type('air');
    await press('ArrowDown');
    await press('Tab');
    expect(control.value).toBe('Air France');
  });

  it('keeps what the guest typed when they pick nothing', async () => {
    const { control, box, type, press } = await open();
    await type('Banana Air');
    await press('ArrowDown');
    await press('Tab');
    expect(await press('Enter'), 'Enter sends the form').toBe(true);
    expect(control.value).toBe('Banana Air');

    await type('Air');
    await press('Tab', true);
    expect(control.value, 'going back').toBe('Air');
    await press('Escape');
    await press('Tab');
    expect(control.value, 'list closed').toBe('Air');
    await type('Air');
    box.dispatchEvent(new Event('blur'));
    expect(control.value, 'clicked away').toBe('Air');
  });

  it('works with only a keyboard', async () => {
    const { control, type, press, names, active } = await open();
    await type('al');
    expect(names()).toEqual(['Alaska Airlines', 'Allegiant Air', 'All Nippon Airways']);
    expect(active()).toBe('Alaska Airlines');
    await press('ArrowDown');
    expect(active()).toBe('Allegiant Air');
    await press('ArrowUp');
    await press('ArrowUp');
    expect(active(), 'wraps around').toBe('All Nippon Airways');
    expect(await press('Enter'), 'picks instead of sending').toBe(false);
    expect(control.value).toBe('All Nippon Airways');
  });

  it('opens the whole list with the down arrow, and closes with Escape or on leaving', async () => {
    const { box, fixture, press, names, active } = await open();
    await press('ArrowDown');
    expect(names()).toHaveLength(35);
    expect(active()).toBe('American Airlines');
    await press('Escape');
    expect(names()).toEqual([]);
    await press('ArrowDown');
    box.dispatchEvent(new Event('blur'));
    await fixture.whenStable();
    expect(names()).toEqual([]);
  });
});
