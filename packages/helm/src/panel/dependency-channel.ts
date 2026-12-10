/**
 * Browser dependency transport. Commands post to their own route; there is no stream of their own
 * (Chrome allows six HTTP/1.1 connections per host). A held change is announced through the history
 * status frames on the conversations stream, so `subscribe` rides that source and callers re-read.
 */
import {
  ownDependencyChangeResultV2,
  ownDependencyChangeStatusV2,
  type DependencyChangeDiagnosticV1,
  type DependencyChangeResultV2,
  type DependencyChangeStatusV2,
  type DependencyOperationV1,
} from "@karst/authoring-surface/dependency-change-contract";

import { HELM_CLIENT_HEADER, readHelmClientId } from "@karst/chat/binding";
import { helmHistoryStatusSource, type HistoryStatusSource } from "./history-channel";
import { errorText, requestFailureText } from "./request-failure";

const DEPENDENCY_COMMANDS_PATH = "/__karst/dependencies/commands";

type DependencyCommand =
  | DependencyOperationV1
  | { readonly kind: "confirm" | "decline"; readonly changeId: string }
  | { readonly kind: "status" };

export type DependencyReply<T> =
  | { readonly kind: "served"; readonly value: T }
  | { readonly kind: "refused"; readonly diagnostics: readonly DependencyChangeDiagnosticV1[] }
  | { readonly kind: "unavailable" }
  | { readonly kind: "unknown"; readonly message: string };

export interface DependencyChannel {
  run(operation: DependencyOperationV1): Promise<DependencyReply<DependencyChangeResultV2>>;
  resolve(changeId: string, accept: boolean): Promise<DependencyReply<DependencyChangeResultV2>>;
  status(): Promise<DependencyReply<DependencyChangeStatusV2>>;
  /** Fires when the service reports activity that may have changed the held change. */
  subscribe(listener: () => void): () => void;
}

export interface DependencyChannelOptions {
  readonly fetch: (url: string, init: RequestInit) => Promise<Response>;
  readonly clientId: () => string | null;
  readonly changes?: HistoryStatusSource;
}

function refusalDiagnostics(body: unknown): readonly DependencyChangeDiagnosticV1[] {
  const rows = (body as { diagnostics?: unknown } | null)?.diagnostics;
  if (!Array.isArray(rows)) throw new TypeError("refusal carries no diagnostics");
  return rows.map((row) => {
    const { code, fault, message: text } = row as Record<string, unknown>;
    if (
      typeof code !== "string" ||
      (fault !== "user" && fault !== "system") ||
      typeof text !== "string"
    ) {
      throw new TypeError("refusal diagnostic is invalid");
    }
    return { code, fault, message: text };
  });
}

export function createDependencyChannel(options: DependencyChannelOptions): DependencyChannel {
  const send = async <T>(
    command: DependencyCommand,
    own: (value: unknown) => T,
  ): Promise<DependencyReply<T>> => {
    const clientId = options.clientId();
    if (clientId === null)
      return { kind: "unknown", message: "This page has no project client identity." };
    const effect = command.kind === "status" ? "read" : "write";
    let answered = false;
    try {
      const response = await options.fetch(DEPENDENCY_COMMANDS_PATH, {
        method: "POST",
        headers: { "content-type": "application/json", [HELM_CLIENT_HEADER]: clientId },
        body: JSON.stringify(command),
        cache: "no-store",
      });
      answered = true;
      if (response.status === 404) return { kind: "unavailable" };
      const body = await response.text();
      if (body.length > 1024 * 1024) throw new TypeError("Dependency response is too large.");
      const parsed = JSON.parse(body) as unknown;
      if (response.status === 200) return { kind: "served", value: own(parsed) };
      if (response.status >= 400 && response.status < 500)
        return { kind: "refused", diagnostics: refusalDiagnostics(parsed) };
      throw new Error(`dependency service failed: HTTP ${String(response.status)}`);
    } catch (error) {
      return { kind: "unknown", message: requestFailureText(effect, answered, errorText(error)) };
    }
  };
  return {
    run: (operation) => send(operation, ownDependencyChangeResultV2),
    resolve: (changeId, accept) =>
      send({ kind: accept ? "confirm" : "decline", changeId }, ownDependencyChangeResultV2),
    status: () => send({ kind: "status" }, ownDependencyChangeStatusV2),
    subscribe: (listener) =>
      options.changes?.subscribe(() => {
        listener();
      }) ?? (() => {}),
  };
}

/** The current shell's channel; held-change notices ride the conversations page channel. */
export function dependencyPageChannel(): DependencyChannel {
  return createDependencyChannel({
    fetch: (url, init) => globalThis.fetch(url, init),
    clientId: () => (typeof document === "undefined" ? null : readHelmClientId(document)),
    changes: helmHistoryStatusSource(),
  });
}
