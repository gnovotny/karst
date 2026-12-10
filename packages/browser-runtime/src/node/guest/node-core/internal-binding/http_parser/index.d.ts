export class ConnectionsList {
  all(): never[];
  idle(): never[];
  active(): never[];
  expired(): never[];
}

export class HTTPParser {
  initialize(
    type: number,
    resource: unknown,
    maxHeaderSize: number,
    lenient: number,
    connections?: ConnectionsList,
  ): void;
  execute(data: Uint8Array): Error;
  finish(): undefined;
  getCurrentBuffer(): Uint8Array;
  close(): void;
  free(): void;
  remove(): void;
  pause(): void;
  resume(): void;
  consume(handle: unknown): void;
  unconsume(): void;
  static BOTH: number;
  static REQUEST: number;
  static RESPONSE: number;
  static kOnMessageBegin: number;
  static kOnHeaders: number;
  static kOnHeadersComplete: number;
  static kOnBody: number;
  static kOnMessageComplete: number;
  static kOnExecute: number;
  static kOnTimeout: number;
  static kLenientNone: number;
  static kLenientHeaders: number;
  static kLenientChunkedLength: number;
  static kLenientKeepAlive: number;
  static kLenientTransferEncoding: number;
  static kLenientVersion: number;
  static kLenientDataAfterClose: number;
  static kLenientOptionalLFAfterCR: number;
  static kLenientOptionalCRLFAfterChunk: number;
  static kLenientOptionalCRBeforeLF: number;
  static kLenientSpacesAfterChunkSize: number;
  static kLenientAll: number;
}

export const methods: readonly string[];
export const allMethods: readonly string[];

declare const binding: {
  ConnectionsList: typeof ConnectionsList;
  HTTPParser: typeof HTTPParser;
  methods: typeof methods;
  allMethods: typeof allMethods;
};

export default binding;
