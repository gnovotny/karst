/** Minimal ambient types for the catalog jsdom devDependency (test helpers only). */
declare module "jsdom" {
  export class JSDOM {
    constructor(html?: string, options?: object);
    readonly window: Window &
      typeof globalThis & {
        CSSStyleSheet: typeof CSSStyleSheet;
        CSSStyleRule: typeof CSSStyleRule;
      };
  }
}
