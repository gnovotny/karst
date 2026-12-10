import type { ReactiveIdentity } from "../core/instrument.js";
import type { WiringHeap, WiringNode } from "./types.js";
export declare const TERMINAL_BREACH_SITE_LIMITS: Readonly<{
    count: 256;
    utf8Bytes: number;
}>;
export declare function utf8Bytes(value: string): number;
export declare function collectTerminalBreachSites(dirtyHeap: WiringHeap, identityFor: (n: WiringNode) => ReactiveIdentity | undefined): Readonly<{
    sites: readonly ReactiveIdentity[];
    sitesComplete: boolean;
}>;
