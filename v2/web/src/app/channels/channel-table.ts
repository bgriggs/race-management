import { Component, computed, DestroyRef, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { ModalDirective } from '../pit/modal';
import { PitStore } from '../pit/pit-store';
import { ChannelStore } from './channel-store';
import { CarChannels, ChannelChoice, ChannelColumn } from './models';

const FOLDED_KEY = 'pit.channelTableFolded';

function readFolded(): boolean {
  try {
    return localStorage.getItem(FOLDED_KEY) === '1';
  } catch {
    return false;
  }
}

/**
 * The telemetry table: one line per car of the active event, one column per channel the
 * user chose. The columns are picked from the channels the cars send, and can be renamed,
 * reordered and removed.
 */
@Component({
  selector: 'app-channel-table',
  imports: [FormsModule, ModalDirective],
  templateUrl: './channel-table.html',
  styleUrls: ['../pit/shared.css', './channel-table.css'],
})
export class ChannelTable {
  protected readonly store = inject(ChannelStore);
  private readonly pit = inject(PitStore);

  protected readonly folded = signal(readFolded());
  protected readonly pickerOpen = signal(false);
  protected readonly search = signal('');
  /** The column whose dialog is open. */
  protected readonly editing = signal<ChannelColumn | null>(null);
  protected editName = '';
  // Dragging a column heading to a new place:
  protected readonly dragging = signal<string | null>(null);
  protected readonly dropAt = signal<{ channelId: string; side: 'before' | 'after' } | null>(null);

  /** The picker's channels, filtered by the search box and grouped by category. */
  protected readonly groups = computed<{ category: string; choices: ChannelChoice[] }[]>(() => {
    const q = this.search().trim().toLowerCase();
    const groups = new Map<string, ChannelChoice[]>();
    for (const choice of this.store.choices()) {
      const c = choice.channel;
      const hit = [c.name, c.abbreviation, c.category].some((t) => t.toLowerCase().includes(q));
      if (q && !hit) continue;
      groups.set(c.category, [...(groups.get(c.category) ?? []), choice]);
    }
    return [...groups]
      .map(([category, choices]) => ({ category, choices }))
      .sort((a, b) => a.category.localeCompare(b.category));
  });

  constructor() {
    // The mock values flicker once a second, the way a live feed would move them.
    const tick = setInterval(() => this.store.pulse.update((n) => n + 1), 1000);
    inject(DestroyRef).onDestroy(() => clearInterval(tick));
  }

  protected toggleFolded(): void {
    this.folded.update((f) => !f);
    try {
      localStorage.setItem(FOLDED_KEY, this.folded() ? '1' : '0');
    } catch {
      // Without storage the choice lasts until the page is reloaded.
    }
  }

  protected openPicker(): void {
    this.search.set('');
    this.pickerOpen.set(true);
  }

  protected unit(column: ChannelColumn): string {
    return this.store.definition(column.channelId)?.unit ?? '';
  }

  protected linkTitle(car: CarChannels): string {
    if (car.link === 'connected') return 'Sending';
    if (car.link === 'none') return 'No telemetry set up for this car';
    const at = new Date(car.lastAt!).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    const ago = Math.round((this.pit.now() - car.lastAt!) / 60_000);
    return `Signal lost. Showing the last values, from ${at}, ${ago} min ago`;
  }

  protected openColumn(column: ChannelColumn): void {
    this.editName = column.nameOverride ?? '';
    this.editing.set(column);
  }

  protected saveColumn(): void {
    const column = this.editing();
    if (column) this.store.renameColumn(column.channelId, this.editName);
    this.editing.set(null);
  }

  protected removeColumn(): void {
    const column = this.editing();
    if (column) this.store.removeColumn(column.channelId);
    this.editing.set(null);
  }

  /** Moves the column in the dialog, and keeps the dialog on it. */
  protected nudge(by: -1 | 1): void {
    const column = this.editing();
    if (column) this.store.nudgeColumn(column.channelId, by);
  }

  protected position(column: ChannelColumn): { first: boolean; last: boolean } {
    const columns = this.store.columns();
    const at = columns.findIndex((c) => c.channelId === column.channelId);
    return { first: at <= 0, last: at === columns.length - 1 };
  }

  protected onDragStart(column: ChannelColumn, event: DragEvent): void {
    this.dragging.set(column.channelId);
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', column.channelId);
    }
  }

  protected onDragOver(column: ChannelColumn, event: DragEvent): void {
    if (this.dragging() === null) return;
    event.preventDefault();
    const box = (event.currentTarget as HTMLElement).getBoundingClientRect();
    const side = event.clientX > box.left + box.width / 2 ? 'after' : 'before';
    this.dropAt.set({ channelId: column.channelId, side });
  }

  protected onDrop(event: DragEvent): void {
    event.preventDefault();
    const from = this.dragging();
    const to = this.dropAt();
    this.onDragEnd();
    if (from && to) this.store.moveColumn(from, to.channelId, to.side);
  }

  protected onDragEnd(): void {
    this.dragging.set(null);
    this.dropAt.set(null);
  }
}
