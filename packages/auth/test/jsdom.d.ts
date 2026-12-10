// What the page tests use of `jsdom`, which ships no types.
declare module "jsdom" {
  export interface PageElement {
    value: string;
    textContent: string | null;
    hidden: boolean;
    disabled: boolean;
    readonly elements: Record<string, PageElement>;
    click(): void;
    requestSubmit(): void;
    getAttribute(name: string): string | null;
  }

  export interface PageWindow {
    fetch: (input: string, init?: RequestInit) => Promise<Response>;
    readonly location: { readonly hash: string; readonly href: string };
    readonly document: {
      getElementById(id: string): PageElement | null;
      querySelector(selector: string): PageElement | null;
    };
    close(): void;
  }

  export class VirtualConsole {
    on(event: "jsdomError", listener: (error: Error) => void): this;
  }

  export class JSDOM {
    constructor(
      html: string,
      options: {
        url: string;
        runScripts: "dangerously";
        virtualConsole: VirtualConsole;
        beforeParse(window: PageWindow): void;
      },
    );
    readonly window: PageWindow;
  }
}
