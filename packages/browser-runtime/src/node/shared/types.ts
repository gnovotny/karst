import type { ProcessSignal } from "./shared.js";

export type ModuleKind = "cjs" | "esm";

export interface RuntimeIdentity {
  readonly pid: number;
  readonly ppid: number;
  readonly startTime: string;
  readonly endpointId: number;
  readonly kind: "process" | "thread";
  readonly pidCounter: SharedArrayBuffer;
}

export interface RuntimeContext {
  readonly identity: RuntimeIdentity;
  readonly data?: unknown;
}

export interface ThreadInit {
  readonly portChannel: string;
  readonly counts: SharedArrayBuffer;
  readonly peer: number;
  readonly threadId: number;
  readonly workerData?: unknown;
}

export interface RunOptions {
  argv?: string[];
  env?: Record<string, string>;
  runtime?: RuntimeContext;
  thread?: ThreadInit;
  initializer?: { readonly target: string; readonly module: ModuleKind };
}

export interface InitializerContext extends RuntimeContext {
  readonly target: string;
  readonly module: ModuleKind;
}

export type Entry = { readonly target: string; readonly module: ModuleKind };

export interface ExitError {
  readonly code: string;
  readonly message: string;
  readonly metadata?: unknown;
}

export interface ExitState {
  readonly code: number | null;
  readonly signal: ProcessSignal | null;
  readonly error?: ExitError;
}

/** `browser-node:runtime` event to the endpoint that launched `pid`, once it ended. */
export type ExitEvent = { readonly t: "exit"; readonly pid: number } & ExitState;
