import type { Edge } from "./journal.js";
export declare function walk(roots: unknown[], opts?: {
    followSubs?: boolean;
    followDeps?: boolean;
    followOwners?: boolean;
    followPending?: boolean;
    followDevSignals?: boolean;
}): {
    edges: Edge[];
    nodes: unknown[];
};
