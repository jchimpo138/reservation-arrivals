import { Component } from '@angular/core';

const COUNT = 36;

/**
 * Bursts once from the bottom center of the box around it, when it appears. That box needs
 * `position: relative`. Skipped for people who prefer less motion.
 */
@Component({
  selector: 'app-confetti',
  host: { 'aria-hidden': 'true' },
  template: `
    @for (piece of pieces; track $index) {
      <i [style.--x]="piece.x" [style.--y]="piece.y"></i>
    }
  `,
  styles: `
    // Reaches a little past the box, but stays inside the page so it never adds a scrollbar.
    :host {
      position: absolute;
      inset: -3rem -1rem;
      z-index: 1;
      overflow: hidden;
      pointer-events: none;
      container-type: size;
    }

    // Steady movement sideways, plus a rise and fall, makes the arc.
    i {
      position: absolute;
      bottom: 4rem;
      left: 50%;
      width: 0.5rem;
      height: 0.8rem;
      border-radius: 2px;
      background: var(--green);
      animation:
        spread 1.8s linear both,
        rise-and-fall 1.8s both;

      &:nth-child(4n + 1) {
        background: #f2b53a;
      }
      &:nth-child(4n + 2) {
        background: #f0745a;
      }
      &:nth-child(4n + 3) {
        background: #9ccc8f;
      }
      &:nth-child(3n) {
        height: 0.5rem;
        animation-duration: 2.1s;
      }
    }

    @keyframes spread {
      to {
        translate: calc(var(--x) * 50cqw);
      }
    }

    @keyframes rise-and-fall {
      from {
        transform: scale(0.3);
        animation-timing-function: ease-out;
      }
      40% {
        opacity: 1;
        transform: translateY(calc(var(--y) * -75cqh)) rotate(calc(var(--x) * 500deg));
        animation-timing-function: ease-in;
      }
      to {
        opacity: 0;
        transform: translateY(3rem) rotate(calc(var(--x) * 1000deg));
      }
    }

    @media (min-width: 60rem) {
      :host {
        inset-inline: -12rem;
      }
    }

    @media (prefers-reduced-motion: reduce) {
      :host {
        display: none;
      }
    }
  `,
})
export class Confetti {
  /** Fanned out from far left to far right, with varied power. Steeper shots land closer. */
  protected readonly pieces = Array.from({ length: COUNT }, (_, index) => {
    const angle = (Math.PI * (index + 0.5)) / COUNT;
    const power = 0.5 + 0.5 * ((index * 0.6) % 1);
    return { x: Math.cos(angle) * power, y: Math.sin(angle) * power };
  });
}
