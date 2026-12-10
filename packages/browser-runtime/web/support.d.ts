import type { SupportFeature, KarstboxDiagnostic } from "./codes.js";

export const FIRST_SESSION_BYTES: number;

export function isRecommendedBrowser(navigator: unknown): boolean;

export function isPhone(navigator: unknown): boolean;

export function probeSyncAccessHandle(options?: {
  Worker?: new (
    url: string,
    options: WorkerOptions,
  ) => {
    onmessage: ((event: { data: unknown }) => void) | null;
    onerror: ((event: unknown) => void) | null;
    terminate(): void;
  };
  url?: string;
  timeoutMs?: number;
}): Promise<boolean>;

export interface SupportEnvironment {
  readonly crossOriginIsolated: boolean | undefined;
  readonly SharedArrayBuffer: unknown;
  readonly navigator:
    | {
        readonly serviceWorker?: { register?: unknown };
        readonly storage: { estimate(): Promise<{ quota?: number; usage?: number }> };
        readonly userAgentData?: { readonly brands?: readonly { readonly brand: string }[] };
        readonly userAgent?: string;
      }
    | undefined;
  probeSyncAccessHandle(): Promise<boolean>;
  /** Whether a project is already stored; the storage-quota check applies only when not. */
  hasHistory(): Promise<boolean>;
}

export type SupportResult =
  | { readonly ok: true; readonly recommendedBrowser: boolean }
  | {
      readonly ok: false;
      readonly recommendedBrowser: boolean;
      readonly feature: SupportFeature;
      readonly diagnostic: KarstboxDiagnostic;
    };

export function checkSupport(env?: SupportEnvironment): Promise<SupportResult>;
