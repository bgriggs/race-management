import { afterNextRender, Directive, ElementRef, inject, output } from '@angular/core';

/**
 * Opens a `<dialog>` as a modal as soon as it is rendered, and reports when it closes:
 * by Escape, by a click on the backdrop, or by its own buttons.
 */
@Directive({
  selector: 'dialog[appModal]',
  host: { '(close)': 'closed.emit()', '(click)': 'backdrop($event)' },
})
export class ModalDirective {
  readonly closed = output<void>();
  private readonly el = inject<ElementRef<HTMLDialogElement>>(ElementRef).nativeElement;

  constructor() {
    afterNextRender(() => this.el.showModal());
  }

  /** The dialog has no padding, so a click that lands on it directly is on the backdrop. */
  protected backdrop(event: MouseEvent): void {
    if (event.target === this.el) this.el.close();
  }
}
