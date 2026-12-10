export function previewRequestHeaders(
  request: { readonly method: string; readonly headers: Headers; readonly referrer?: string },
  url: URL,
  clientId: string,
  lookupClient: (id: string) => Promise<{ readonly url: string } | null | undefined>,
): Promise<Array<[string, string]>>;

/** A kept guest cookie: `expires` in milliseconds since the epoch, or null for none. */
export interface GuestCookie {
  readonly name: string;
  readonly value: string;
  readonly path: string;
  readonly expires: number | null;
}

/** Where a jar keeps its cookies that have an expiry. */
export interface GuestCookieStore {
  load(): Promise<readonly GuestCookie[]>;
  save(cookies: readonly GuestCookie[]): Promise<void>;
}

/** The guest's cookie jar for one origin. */
export interface CookieJar {
  /** Settles once the stored cookies are in; rejects when they cannot be read. */
  readonly ready: Promise<void>;
  /** `headers` with the jar's cookies for `path` in `Cookie`, replacing any of the same name. */
  apply(
    headers: ReadonlyArray<readonly [string, string]>,
    path: string,
    now?: number,
  ): ReadonlyArray<readonly [string, string]>;
  /** Takes an answer's `Set-Cookie` lines; settles once a changed cookie with an expiry is stored. */
  receive(headers: Iterable<readonly [string, string]>, path: string, now?: number): Promise<void>;
}

export function createCookieJar(store?: GuestCookieStore): CookieJar;
