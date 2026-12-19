import { afterNextRender, type Injector } from '@angular/core';

/**
 * Moves focus to an element once the page has updated. This scrolls it into view, and screen
 * readers read it out.
 */
export function focusOn(selector: string, injector: Injector): void {
  afterNextRender(
    () => {
      const element = document.querySelector<HTMLElement>(selector);
      // Headings and messages can't take focus without a tabindex.
      if (element && element.tabIndex < 0) element.tabIndex = -1;
      element?.focus();
    },
    { injector },
  );
}
