import { Directive, HostListener, Injectable, input, inject, signal } from '@angular/core';

export interface Tip {
  x: number;
  y: number;
  text: string;
}

@Injectable({ providedIn: 'root' })
export class TipService {
  readonly tip = signal<Tip | null>(null);
}

/** Shows a hover tooltip that follows the pointer. The page renders `TipService.tip`. */
@Directive({ selector: '[appTip]' })
export class TipDirective {
  readonly appTip = input.required<string>();
  private readonly tips = inject(TipService);

  @HostListener('mousemove', ['$event'])
  protected move(e: MouseEvent): void {
    this.tips.tip.set({ x: e.clientX, y: e.clientY, text: this.appTip() });
  }

  @HostListener('mouseleave')
  protected leave(): void {
    this.tips.tip.set(null);
  }
}
