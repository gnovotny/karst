import { describe, expect, it, vi } from "vitest";
import { createAuthoringGateway } from "./helpers/author-gateway.js";
import { ProjectShellAssets } from "@karst/browser-shell/project-shell-assets";
import { PROJECT_BROWSER_CLIENT_HEADER } from "@karst/browser-shell/project-browser-protocol";
import type { ProjectHistoryPortV1 } from "@karst/authoring-surface/project-history-contract";
import { parseBrowserHistoryEventV1 } from "@karst/authoring-surface/project-history-browser";
import {
  CONVERSATION_PATHS_V1,
  encodeHelmConversationSseFrameV1,
  type HelmConversationRecordV1,
} from "@karst/chat/protocol";
import { initialHelmState } from "@karst/chat/state";

import { createAuthoringEvents } from "../src/authoring-events.js";

const origin = "http://127.0.0.1:3000";
const clientId = `pbc1_${"a".repeat(32)}` as const;
const selector = {
  acceptedRevisionId: `apr2_b3:${"b".repeat(32)}` as const,
  acceptedRecordId: `aprr3_b3:${"c".repeat(32)}` as const,
};
const bytes = (value: string) => new TextEncoder().encode(value);
const shell = new ProjectShellAssets({
  javascript: bytes("shell js"),
  stylesheet: bytes("shell css"),
  uiStylesheet: bytes("panel css"),
  graphJavascript: bytes("export class Graph {}"),
  highlighterJavascript: bytes("highlight js"),
  sansFontLatin: new Uint8Array([1]),
  sansFontLatinExt: new Uint8Array([2]),
  programRuntimeJavascript: bytes("program runtime js"),
});

function fixture() {
  const events = createAuthoringEvents(() => undefined);
  let generation = 0;
  let agentEditing = false;
  let untouchedStarter: string | null = "empty";
  let starterContent = true;
  /** Runs during the next status read, once. */
  let duringRead: (() => void) | undefined;
  const history = vi.fn<ProjectHistoryPortV1>(async (request) =>
    request.kind === "read_history" && request.query.kind === "status"
      ? (duringRead?.(),
        (duringRead = undefined),
        {
          revision: 2,
          outcome: "served",
          value: {
            incarnation: "service-1",
            latest: { ...selector, head: { seq: 1 } },
            shortLength: 7,
            selection: { mode: "latest", generation },
            activation: null,
            project: { application: { kind: "none" }, promotion: { kind: "none" } },
          },
        })
      : {
          revision: 2,
          outcome: "served",
          value: { observationVersion: 2, changed: true, value: { defaultMilestoneId: null } },
        },
  );
  const snapshot: HelmConversationRecordV1 = {
    kind: "snapshot",
    incarnation: "inc-1",
    seq: 0,
    state: initialHelmState,
    conversationId: "conversation-1",
  };
  let helmUnsubscribed = 0;
  const unused = async (): Promise<never> => {
    throw new Error("unused");
  };
  const gateway = createAuthoringGateway({
    events,
    browserOrigin: `${origin}/`,
    shell,
    helm: {
      openStream: async (_clientId, _cursors, sink) => {
        sink(snapshot);
        return {
          close() {
            helmUnsubscribed += 1;
          },
        };
      },
      subscriptions: unused,
      list: unused,
      create: unused,
      command: unused,
    },
    mintClientId: () => clientId,
    history: () => ({
      history,
      agentEditing: () => agentEditing,
      untouchedStarter: () => untouchedStarter,
      starterContent: () => starterContent,
    }),
  });
  const request = (path: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    headers.set("host", "127.0.0.1:3000");
    headers.set(PROJECT_BROWSER_CLIENT_HEADER, clientId);
    return new Request(`${origin}${path}`, { ...init, headers });
  };
  return {
    gateway,
    history,
    duringNextRead(run: () => void) {
      duringRead = run;
    },
    request,
    snapshot,
    helmUnsubscribed: () => helmUnsubscribed,
    changed() {
      generation++;
      events.post({ kind: "history-changed" });
    },
    /** An accepted change after the opening: the project is no longer its starter. */
    accepted() {
      untouchedStarter = null;
      starterContent = false;
      this.changed();
    },
    /** A service conversation's turn begins or ends holding the writer, as the runtime reports it. */
    editing(editing: boolean) {
      agentEditing = editing;
      events.post({ kind: "activity", event: { kind: "agent-editing", editing } });
    },
  };
}

describe("browser history gateway", () => {
  it("serves bounded typed commands without an active application and refuses foreign or non-allowlisted requests", async () => {
    const f = fixture();
    await f.gateway.handle(f.request("/"));
    const post = (value: unknown, headers: Record<string, string> = {}) =>
      f.gateway.handle(
        f.request("/__karst/history/commands", {
          method: "POST",
          headers: { origin, "content-type": "application/json", ...headers },
          body: JSON.stringify(value),
        }),
      );
    const status = await post({ kind: "read_history", query: { kind: "status" } });
    expect(status.status).toBe(200);
    expect(await status.json()).toMatchObject({
      outcome: "served",
      value: {
        kind: "status",
        status: {
          latest: selector,
          selection: { mode: "latest", generation: 0 },
          incarnation: "service-1",
          agentEditing: false,
          untouchedStarter: "empty",
          starterContent: true,
        },
      },
    });
    expect(
      (
        await post({
          kind: "read_history",
          query: { kind: "source", selector, path: "src/App.tsx", limit: 1 },
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await post({
          kind: "update_history",
          operationId: "set",
          operation: { kind: "set-default-milestone", milestoneId: null },
          extra: true,
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await f.gateway.handle(
          f.request("/__karst/history/commands", {
            method: "POST",
            headers: { origin: "http://evil.test", "content-type": "application/json" },
            body: JSON.stringify({ kind: "read_history", query: { kind: "status" } }),
          }),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await f.gateway.handle(
          new Request(`${origin}/__karst/history/commands`, {
            method: "POST",
            headers: {
              host: "127.0.0.1:3000",
              origin,
              "content-type": "application/json",
            },
            body: JSON.stringify({ kind: "read_history", query: { kind: "status" } }),
          }),
        )
      ).status,
    ).toBe(403);
    expect(f.history).toHaveBeenCalledTimes(1);
    f.history.mockResolvedValueOnce({
      revision: 2,
      outcome: "served",
      value: { observationVersion: 2, changed: true, value: { defaultMilestoneId: "invalid id" } },
    });
    const postDispatch = await post({
      kind: "update_history",
      operationId: "committed",
      operation: {
        kind: "set-default-milestone",
        milestoneId: null,
      },
    });
    expect(postDispatch.status).toBe(500);
    expect(await postDispatch.json()).toMatchObject({
      outcome: "refused",
      diagnostics: [{ code: "KST_RUNTIME_OPERATION_FAILED" }],
    });
    expect(f.history).toHaveBeenCalledTimes(2);
  });

  it("carries id-less history status frames on the conversations events stream, subscribed before the first read; an agent-editing change sends one", async () => {
    const f = fixture();
    await f.gateway.handle(f.request("/"));
    let listeningAtFirstRead: number | undefined;
    f.duringNextRead(() => {
      listeningAtFirstRead = f.gateway.listeners("history-changed");
      f.changed();
    });
    const response = await f.gateway.handle(
      f.request(CONVERSATION_PATHS_V1.events, { headers: { accept: "text/event-stream" } }),
    );
    expect(response.status).toBe(200);
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let buffered = "";
    const nextFrame = async (): Promise<string> => {
      while (!buffered.includes("\n\n"))
        buffered += decoder.decode((await reader.read()).value, { stream: true });
      const end = buffered.indexOf("\n\n");
      const frame = buffered.slice(0, end);
      buffered = buffered.slice(end + 2);
      return frame;
    };
    expect(await nextFrame()).toBe(encodeHelmConversationSseFrameV1(f.snapshot).slice(0, -2));
    const historyFrame = (frame: string) => {
      const [event, data, ...rest] = frame.split("\n");
      expect(event).toBe("event: history");
      expect(rest).toEqual([]);
      return parseBrowserHistoryEventV1(JSON.parse(data!.slice("data: ".length)) as unknown);
    };
    expect(historyFrame(await nextFrame()).status.selection.generation).toBe(1);
    // The feed listens before it reads, so the change made during the first read was heard.
    expect(listeningAtFirstRead).toBe(1);
    expect(historyFrame(await nextFrame()).status).toMatchObject({
      selection: { generation: 1 },
      untouchedStarter: "empty",
    });
    f.accepted();
    expect(historyFrame(await nextFrame()).status).toMatchObject({
      selection: { generation: 2 },
      untouchedStarter: null,
      starterContent: false,
    });
    f.editing(true);
    expect(historyFrame(await nextFrame()).status).toMatchObject({
      agentEditing: true,
      selection: { generation: 2 },
    });
    f.editing(false);
    expect(historyFrame(await nextFrame()).status.agentEditing).toBe(false);
    await reader.cancel();
    expect(f.gateway.listeners("history-changed")).toBe(0);
    expect(f.gateway.listeners("activity")).toBe(0);
    expect(f.helmUnsubscribed()).toBe(1);
  });
});
