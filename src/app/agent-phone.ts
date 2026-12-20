import { Component } from '@angular/core';

/**
 * The reservation agent's number, to tap and call. It's made up. The link dials a number used in
 * films and TV, because 1-800-TEST-NUM spelled out on a keypad could be somebody's real one.
 */
@Component({
  selector: 'app-agent-phone',
  template: `<a href="tel:+18005550199">1-800-TEST-NUM</a>`,
  styles: `
    a {
      // Easier to tap, without moving the lines around it.
      padding-block: 0.6rem;
      color: inherit;
      white-space: nowrap;
    }
  `,
})
export class AgentPhone {}
