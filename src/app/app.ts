import { Component } from '@angular/core';
import { RouterOutlet } from '@angular/router';

@Component({
  imports: [RouterOutlet],
  selector: 'app-root',
  template: `
    <header class="site-header">
      <h1>
        <a href="/"><img src="/favicon.svg" alt="" width="36" height="36" />Reservation Arrivals</a>
      </h1>
    </header>
    <main>
      <div class="card">
        <router-outlet />
      </div>
    </main>
    <footer>This is a demo, not a real travel or booking site.</footer>
  `,
})
export class App {}
