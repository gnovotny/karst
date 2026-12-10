import type { Wiring } from "./types.js";
export declare let wiring: Wiring | null;
export declare function claimWiring(next: Wiring, token: object): void;
export declare function releaseWiring(token: object): void;
