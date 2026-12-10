export type ProcessSignal = "SIGHUP" | "SIGINT" | "SIGKILL" | "SIGTERM";
export const SIGNAL_NUMBERS: Readonly<Record<ProcessSignal, number>>;
export function deliverableSignal(raw: unknown): ProcessSignal | 0 | undefined;

export type PidCounter = SharedArrayBuffer;
export function createPidCounter(): PidCounter;
export function allocatePid(counter: PidCounter): number;
export function createStartTime(): string;

export const INITIATOR_SIDE: 0;
export const ACCEPTOR_SIDE: 1;
export type LinkSide = typeof INITIATOR_SIDE | typeof ACCEPTOR_SIDE;
export function createLinkCounts(): SharedArrayBuffer;
export function postCounted(
  port: MessagePort,
  counts: SharedArrayBuffer,
  side: LinkSide,
  message: unknown,
  transfer?: Transferable[],
): void;

export interface CountedPort {
  post(message: unknown, transfer?: Transferable[]): void;
  peerGone(): void;
  close(): void;
}

export function openLink(
  port: MessagePort,
  counts: SharedArrayBuffer,
  side: LinkSide,
  handlers: {
    readonly message: (message: unknown) => void;
    readonly messageError: () => void;
    readonly drained: () => void;
  },
): CountedPort;
