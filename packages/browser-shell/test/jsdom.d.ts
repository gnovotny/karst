/** Minimal ambient types for the browser-shell jsdom devDependency (test files only). */
declare module "jsdom" {
  export class JSDOM {
    constructor(html?: string, options?: object);
    readonly window: Window & typeof globalThis;
  }
}
