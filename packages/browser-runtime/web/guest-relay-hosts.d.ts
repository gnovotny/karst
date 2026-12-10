export declare const GUEST_RELAY_HOSTS: readonly string[];
export declare const PAGE_FETCHED_HOSTS: readonly string[];
export declare function relayAdmits(hostname: string): boolean;
export declare function relayRouted(
  hostname: string,
  options?: { readonly bearer?: string; readonly path?: string },
): boolean;
