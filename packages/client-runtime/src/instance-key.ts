/**
 * Instance identity for the invocation runtime. The compiled `For`-item link
 * spelling lives in `@karst/atlas`'s site table (`forItemLink`).
 */
/** Instance path of a component occurrence; `scope` disambiguates re-mounts. */
export interface InstanceKey {
  readonly chain: ReadonlyArray<string>;
  readonly scope?: object;
}

/** `<definition>#<decl>@<chain>` — the per-instance node id used by the invocation runtime. */
export const instanceScopedId = (definition: string, decl: string, key: InstanceKey): string =>
  `${definition}#${decl}@${key.chain.join("/")}`;
