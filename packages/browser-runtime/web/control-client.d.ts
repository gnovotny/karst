import type { Link } from "./protocol.js";

export const CONTROL_PROTOCOL: "project-control";
export const CONTROL_REVISION: number;

export type ControlRefusal = {
  readonly ok: false;
  readonly code: string;
  readonly message: string;
  /** The connection ended before the reply did (the service process's Worker ended, or it reset the connection). */
  readonly interrupted?: true;
};

export function sha256Hex(bytes: Uint8Array): Promise<string>;

export function exchangeOverLink(
  link: Link,
  request: Record<string, unknown>,
): Promise<{ readonly bytes: Uint8Array; readonly ended: boolean }>;

export function inspectOverLink(link: Link): Promise<
  | { readonly ok: true; readonly service: "running"; readonly status: Record<string, unknown> }
  /** The service process published its control channel; its service has not started yet. */
  | { readonly ok: true; readonly service: "starting" }
  | ControlRefusal
>;

export function exportOverLink(
  link: Link,
  request: {
    readonly name: string;
    /** The exported app's database; absent, the project's default. */
    readonly database?: "sqlite" | "postgres";
    readonly runtimeUrl?: string;
    readonly selector?: { readonly acceptedRevisionId: string; readonly acceptedRecordId: string };
  },
  options?: { readonly digest?: (bytes: Uint8Array) => Promise<string> },
): Promise<
  | {
      readonly ok: true;
      readonly files: ReadonlyMap<string, Uint8Array>;
      readonly acceptedRevisionId: string;
      readonly acceptedRecordId: string;
    }
  | ControlRefusal
>;
