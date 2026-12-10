/** Runtime-wide monotonic producer fence. */
export class ProducerGenerationClock {
  #last = 0;

  next(): number {
    this.#last += 1;
    return this.#last;
  }
}

/** Monotonic per-binding attachment fence. */
export class AttachmentFence {
  #current = 0;

  advance(): number {
    this.#current += 1;
    return this.#current;
  }

  isCurrent(value: number): boolean {
    return value === this.#current;
  }
}
