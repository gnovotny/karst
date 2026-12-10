import { wrapTextWithAnsi } from "@earendil-works/pi-tui";

export class PiStaticTextComponent {
  constructor(private readonly value: string) {}

  render(width: number): string[] {
    return width <= 0 ? [] : wrapTextWithAnsi(this.value, width);
  }

  invalidate(): void {}
}
