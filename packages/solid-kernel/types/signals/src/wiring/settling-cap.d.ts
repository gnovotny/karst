import type { JournalSettlingCapDiagnostic } from "./types.js";
export interface SettlingCapConfig {
    /** Rounds one public drain may run before it breaches (default: 100). */
    readonly settlingRounds: number;
    readonly emit: (diagnostic: JournalSettlingCapDiagnostic) => void;
}
export interface SettlingCapSession {
    dispose(): void;
}
/** Claims the wiring slot for the settling cap alone. `dispose` releases it for the journal. */
export declare function installSettlingCap(config: SettlingCapConfig): SettlingCapSession;
