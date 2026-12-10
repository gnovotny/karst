/**
 * Shared by the ephemeral program real-runtime tests: the
 * product agent's MCP tools as one attached development agent on the project's agent socket, and a
 * scan of the project root for files that name a program or revision. The streamed-preview
 * journeys also open a Helm conversation on the gateway, which an agent's calls claim as theirs.
 */
import { once } from "node:events";
import { readdir, readFile } from "node:fs/promises";
import { createConnection, type Socket } from "node:net";
import { join, relative } from "node:path";
import type { JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";
import type { HelmCommandV1, HelmPreviewQuestion } from "@karst/chat/protocol";
import { nodeDuplexChannel } from "@karst/os/node";
import { attachAgentControl } from "../../../cli/src/project/control-client.js";
import { verifyAttachedAgentGrant } from "../../../cli/src/project/agent-system-prompt.js";
import {
  decodeProjectAgentHandshakeReply,
  encodeProjectAgentHandshake,
} from "../../src/control-protocol.js";
import { SOURCE_TARGET_PREVIEW_NOTIFICATION_V1 } from "../../src/source-target-previews.js";
import { encodeProjectMcpSocketFrame, ProjectMcpFrameDecoder } from "../../src/mcp-framing.js";
import { gatewayPort, openConversationTab } from "./conversation-tab.js";

type Json = Record<string, any>;
type LocatedProject = Parameters<typeof attachAgentControl>[0];
/** The attachment a call claims: `pi` with a conversation's id is that conversation's Pi. */
interface ClaimedAttachment {
  readonly client: "pi" | "other";
  readonly key: string;
}

/**
 * The product agent's MCP tools on the project's agent socket, as one attached development agent.
 * Its calls claim `attachment` (an `other` client keyed `ephemeral-t05` by default); a `pi` claim
 * also sends each preview notification's `io.karst/tool-call-id`, as the Pi bridge does. With
 * `credential`, it connects on that grant (a Helm launch's) instead of attaching as a terminal.
 */
export async function openAgent(
  project: LocatedProject,
  attachment: ClaimedAttachment = { client: "other", key: "ephemeral-t05" },
  credential?: string,
) {
  const granted =
    credential ??
    verifyAttachedAgentGrant((await attachAgentControl(project, nodeDuplexChannel)).attachment)
      .credential;
  const socket: Socket = createConnection(join(project.socketsDirectory, "agent.sock"));
  await once(socket, "connect");
  socket.write(encodeProjectAgentHandshake(granted));
  const [reply] = (await once(socket, "data")) as [Buffer];
  if (!decodeProjectAgentHandshakeReply(reply).ok) throw new Error("agent attachment refused");
  const decoder = new ProjectMcpFrameDecoder();
  const waiters = new Map<number, (message: JSONRPCMessage) => void>();
  socket.on("data", (chunk: Buffer) => {
    for (const frame of decoder.push(chunk)) {
      const id = "id" in frame.message ? frame.message.id : undefined;
      if (typeof id === "number") {
        waiters.get(id)?.(frame.message);
        waiters.delete(id);
      }
    }
  });
  let next = 0;
  const request = (method: string, params: Json): Promise<JSONRPCMessage> => {
    const id = ++next;
    const answer = new Promise<JSONRPCMessage>((resolve) => {
      waiters.set(id, resolve);
    });
    socket.write(
      encodeProjectMcpSocketFrame({
        revision: 1,
        kind: "jsonrpc",
        message: { jsonrpc: "2.0", id, method, params } as JSONRPCMessage,
      }),
    );
    return answer;
  };
  await request("initialize", {
    protocolVersion: "2024-11-05",
    capabilities: {},
    clientInfo: { name: "ephemeral-t05", version: "0" },
  });
  socket.write(
    encodeProjectMcpSocketFrame({
      revision: 1,
      kind: "jsonrpc",
      message: { jsonrpc: "2.0", method: "notifications/initialized" } as JSONRPCMessage,
    }),
  );
  /** A tool call with an explicit invocation ID, so a test can retry the exact invocation. */
  const call = async (
    name: string,
    args: Json,
    invocation: number,
    key = attachment.key,
  ): Promise<Json> => {
    const message = await request("tools/call", {
      name,
      arguments: args,
      _meta: {
        "io.karst/invocation": {
          revision: 1,
          id: `ati1_b3:${invocation.toString(16).padStart(32, "0")}`,
        },
        "io.karst/attachment": { revision: 1, client: attachment.client, key },
      },
    });
    // A domain result's whole value, bases included, is its structured content (the model's
    // `content` text omits the bases); a host fault is one JSON text block.
    const result =
      "result" in message
        ? (message.result as { structuredContent?: Json; content?: { text?: string }[] })
        : undefined;
    if (result?.structuredContent !== undefined) return result.structuredContent;
    const text = result?.content?.length === 1 ? result.content[0]?.text : undefined;
    if (typeof text !== "string") throw new Error(`${name}: ${JSON.stringify(message)}`);
    return JSON.parse(text) as Json;
  };
  /** A source-preview notification of an in-flight turn's tool call. */
  const notify = (event: Json, invocation: number, key = attachment.key): void => {
    socket.write(
      encodeProjectMcpSocketFrame({
        revision: 1,
        kind: "jsonrpc",
        message: {
          jsonrpc: "2.0",
          method: SOURCE_TARGET_PREVIEW_NOTIFICATION_V1,
          params: {
            event,
            _meta: {
              "io.karst/invocation": {
                revision: 1,
                id: `ati1_b3:${invocation.toString(16).padStart(32, "0")}`,
              },
              "io.karst/attachment": { revision: 1, client: attachment.client, key },
              ...(attachment.client === "pi"
                ? { "io.karst/tool-call-id": `call-${invocation.toString(16)}` }
                : {}),
            },
          },
        } as JSONRPCMessage,
      }),
    );
  };
  return { call, notify, close: () => socket.destroy() };
}

/**
 * A Helm conversation on the runtime's browser gateway as a page holds it: a minted `helm` chat
 * without a Pi child (its idle view), subscribed on one browser client's events stream. Its id is
 * the Pi session id an agent claims with `openAgent(project, {client: "pi", key: id})`, so that
 * agent's streamed calls are the conversation's: their preview questions open here, and `answer`
 * sends `answer_preview` on the conversation's command route, as the panel does.
 */
export async function openHelmConversation(browserUrl: string) {
  const port = gatewayPort(browserUrl);
  const tab = await openConversationTab(port, await browserClientId(browserUrl));
  const created = await port.create(tab.clientId, { id: "create-helm", kind: "helm" });
  if (!created.ok) throw new Error(JSON.stringify(created.error));
  const id = created.conversationId;
  for (const deadline = Date.now() + 30_000; !tab.has(id); await sleep(50))
    if (Date.now() > deadline) throw new Error("the Helm conversation's snapshot never arrived");
  let commands = 0;
  return {
    id,
    tab,
    /** The preview questions the conversation shows now. */
    previewQuestions: (): readonly HelmPreviewQuestion[] =>
      tab
        .state(id)
        .openQuestions.filter(
          (question): question is HelmPreviewQuestion => question.kind === "preview",
        ),
    /** The person's answer to a preview question, through the conversation's command route. */
    answer: (
      questionId: string,
      answer: Omit<Extract<HelmCommandV1, { type: "answer_preview" }>, "type" | "questionId">,
    ) =>
      port.command(tab.clientId, id, {
        id: `answer-preview-${String(++commands)}`,
        command: { type: "answer_preview", questionId, ...answer },
      }),
    close: () => tab.close(),
  };
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** A browser client id the page's bootstrap mints, which the gateway's conversation routes require. */
async function browserClientId(browserUrl: string): Promise<string> {
  const html = await (await fetch(browserUrl)).text();
  const payload = /data-project-bootstrap>([^<]+)<\/script>/u.exec(html)?.[1];
  if (payload === undefined) throw new Error("the page carries no project bootstrap");
  return (JSON.parse(payload) as { readonly browserClientId: string }).browserClientId;
}

/**
 * Every file under the project root (but node_modules) whose name or bytes name any of `needles`,
 * as paths relative to the root.
 */
export async function filesNaming(root: string, needles: readonly string[]): Promise<string[]> {
  const found: string[] = [];
  async function walk(directory: string): Promise<void> {
    for (const entry of await readdir(directory, { withFileTypes: true }).catch(() => [])) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== "node_modules") await walk(path);
        continue;
      }
      if (!entry.isFile()) continue;
      const bytes = await readFile(path).catch(() => Buffer.alloc(0));
      if (needles.some((needle) => entry.name.includes(needle) || bytes.includes(needle)))
        found.push(relative(root, path));
    }
  }
  await walk(root);
  return found.sort();
}
