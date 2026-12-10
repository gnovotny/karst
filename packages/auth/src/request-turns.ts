// How requests share the library's request state. Natively every request runs at once: Node's
// `AsyncLocalStorage` follows each across its awaits. The browser release swaps this module for
// `request-turns-browser.ts` (`browserAuthPlugin` in `assemble-release.mjs`), because browser-node's
// storage does not cross an `await`.
export { AsyncLocalStorage } from "node:async_hooks";

/** Runs one request's work against the library and the store. */
export const requestTurn = <T>(work: () => Promise<T>): Promise<T> => work();
