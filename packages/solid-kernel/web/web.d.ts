// packages/solid-kernel/web/web.d.ts — Karst-authored. Types for the copied dist/web.js artifact.
export function render(code: () => unknown, element: Node): () => void;
export function template(html: string, flag?: number): () => Node;
export function addEvent(
  node: Node,
  name: string,
  handler: unknown,
  delegate?: boolean,
): void;
export function delegateEvents(eventNames: string[]): void;
export function runHydrationEvents(): void;
export function Portal(props: { mount?: Element; children?: unknown }): Element;
