// Node-semantics fetch classes (`fetch-classes.js`): native subclasses whose headers keep every
// name, as undici's do. Typed as the DOM classes they stand in for.

export declare const Request: typeof globalThis.Request;
export declare const Response: typeof globalThis.Response;
export declare const Headers: typeof globalThis.Headers;

/** Makes these classes `target`'s `Request`, `Response` and `Headers` (default: this realm's global). */
export function installFetchClasses(target?: object): void;
