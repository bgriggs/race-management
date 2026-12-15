import { Component, computed, inject, signal } from '@angular/core';
import { DomSanitizer, SafeResourceUrl } from '@angular/platform-browser';
import { RouterLink } from '@angular/router';

import { PitStore } from './pit-store';

const FOLDED_KEY = 'pit.timingFolded';

function readFolded(): boolean {
  try {
    return localStorage.getItem(FOLDED_KEY) === '1';
  } catch {
    return false;
  }
}

/**
 * Red Mist live timing for the active event, embedded the way the old site did it. It needs
 * the event's Red Mist event ID. An event linked by organization only has no ID until the
 * backend is connected to Red Mist and finds the live event.
 */
@Component({
  selector: 'app-timing-frame',
  imports: [RouterLink],
  styleUrls: ['./shared.css'],
  styles: `
    section {
      margin: 0.75rem 0;
      background: var(--surface);
      border-radius: 6px;
    }
    header {
      display: flex;
      align-items: center;
      gap: 0.5rem;
      padding: 0.4rem 0.75rem;
    }
    h2 {
      margin: 0;
      font-size: 0.9rem;
      font-weight: 600;
    }
    .sub {
      color: var(--ink-2);
      font-size: 0.75rem;
    }
    .fold {
      padding: 0.1rem 0.35rem;
      background: none;
      color: var(--ink-2);
      font-size: 0.9rem;
    }
    .fold:hover {
      color: var(--ink);
    }
    header a {
      margin-left: auto;
      color: var(--ink-2);
      font-size: 0.8rem;
    }
    /* Drag the bottom edge to make the timing taller or shorter. */
    .frame {
      height: 24rem;
      min-height: 8rem;
      margin: 0 0.75rem;
      padding-bottom: 0.75rem;
      overflow: hidden;
      resize: vertical;
    }
    iframe {
      display: block;
      width: 100%;
      height: 100%;
      border: 0;
      border-radius: 4px;
      background: #fff;
    }
    .empty {
      margin: 0;
      padding: 0.2rem 0.75rem 0.75rem;
      color: var(--ink-2);
      font-size: 0.85rem;
    }
    .empty a {
      color: var(--ink);
    }
  `,
  template: `
    <section aria-labelledby="timing-title">
      <header>
        <button
          type="button"
          class="fold"
          [attr.aria-expanded]="!folded()"
          [attr.aria-label]="folded() ? 'Expand timing' : 'Collapse timing'"
          (click)="toggleFolded()"
        >
          {{ folded() ? '▸' : '▾' }}
        </button>
        <h2 id="timing-title">Timing</h2>
        <span class="sub">Red Mist</span>
        @if (pageUrl(); as page) {
          <a [href]="page" target="_blank" rel="noopener">Open in a new tab ↗</a>
        }
      </header>
      @if (!folded()) {
        @if (frameUrl(); as url) {
          <div class="frame">
            <iframe [src]="url" title="Red Mist timing" loading="lazy"></iframe>
          </div>
        } @else {
          <p class="empty">
            This event has no Red Mist event ID.
            <a routerLink="/events">Set it on the Events page</a> to show live timing here.
          </p>
        }
      }
    </section>
  `,
})
export class TimingFrame {
  private readonly pit = inject(PitStore);
  private readonly sanitizer = inject(DomSanitizer);

  protected readonly folded = signal(readFolded());

  // Reduced to plain values, so the frame reloads only when the link itself changes and
  // not every time the event object is replaced.
  private readonly eventId = computed(() => this.pit.event().redMist.eventId);
  private readonly accessCode = computed(() => this.pit.event().redMist.accessCode);

  private readonly url = computed<string | null>(() => {
    const id = this.eventId();
    if (id === null) return null;
    const code = this.accessCode();
    return (
      `https://redmist.racing/timing/${id}` +
      (code ? `?accessCode=${encodeURIComponent(code)}` : '')
    );
  });

  protected readonly pageUrl = this.url;

  protected readonly frameUrl = computed<SafeResourceUrl | null>(() => {
    const url = this.url();
    if (url === null) return null;
    const embed = 'embed=1&hideHeader=1&groupClass=1&fontSize=1';
    // The address is built here from a number and an encoded code, never from free text.
    return this.sanitizer.bypassSecurityTrustResourceUrl(
      url + (url.includes('?') ? '&' : '?') + embed,
    );
  });

  protected toggleFolded(): void {
    this.folded.update((f) => !f);
    try {
      localStorage.setItem(FOLDED_KEY, this.folded() ? '1' : '0');
    } catch {
      // Without storage the choice lasts until the page is reloaded.
    }
  }
}
