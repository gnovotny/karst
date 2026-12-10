/**
 * The promotion latency an attached entry adds. Accepted source delivery
 * awaits the attachment coordinator's successor (requalification, program verdicts and the facts
 * write) before gateway promotion (`project-delivery-adapter.ts`). This measures accepted source
 * edits on one real project runtime (accepted history, gate, program store, coordinator, host child,
 * gateway) with the reference program attached against the same edits with it detached. Every
 * source edit, save, declaration, attach and detach goes through the product agent's MCP tools.
 *
 * Measurement only; skipped unless `KARST_MEASURE_ATTACHMENT_COST=1`. The record goes to
 * `KARST_ATTACHMENT_COST_OUTPUT/promotion.json`. Pairs: `ATTACHMENT_COST_PROMOTION_PAIRS`
 * (default 10) after `ATTACHMENT_COST_PROMOTION_WARMUP` (default 1), ABBA by pair. No threshold
 * applies to this quantity; it is reported.
 *
 * Times are host monotonic: the accepted-progress `acceptance` event, and the in-process
 * `karst.installed.measurement.v1` edit stages (`promotion-candidate` follows the await;
 * `browser-reopened` ends promotion).
 *
 * Browser and host code come from the generated runtime fixture; test global setup rebuilds it
 * when its sources changed.
 */
import { subscribe, unsubscribe } from "node:diagnostics_channel";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createConnection, type Socket } from "node:net";
import { cpus, loadavg, tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ENABLED = process.env.KARST_MEASURE_ATTACHMENT_COST === "1";
const PAIRS = Number(process.env.ATTACHMENT_COST_PROMOTION_PAIRS ?? 10);
const WARMUP = Number(process.env.ATTACHMENT_COST_PROMOTION_WARMUP ?? 1);

type Json = Record<string, any>;

const APP = `import { OrdersTable } from "./OrdersTable";
export default function App() { return <main><OrdersTable rows={["Lamp", "Desk", "Chair"]} /></main>; }
`;
const ORDERS = `import { createSignal, For } from "solid-js";
function OrderRow(props: { row: string }) {
  const [editing, setEditing] = createSignal(false);
  const verb = "Delete";
  return <li data-row={props.row}><em class="state">{editing() ? "editing" : "idle"}</em><button class="edit" onClick={() => setEditing(!editing())}>Edit</button></li>;
}
export function OrdersTable(props: { rows: string[] }) {
  return <section><h1>Orders 0</h1><ul id="orders"><For each={props.rows}>{(row) => <OrderRow row={row} />}</For></ul></section>;
}
`;
const PROGRAM = "row-delete";
const PROGRAM_PATH = `karst-programs/${PROGRAM}/RowDelete.tsx`;
/** The reference program: a per-row Delete placement with confirm state, a server entry, and an Edit replacement. */
const PROGRAM_SOURCE = `import { createSignal } from "solid-js";
const [confirming, setConfirming] = createSignal(false);
const [answer, setAnswer] = createSignal("");
export async function removeRow(row: string) { "use server"; return "removed " + row; }
export function DeleteRow(scope: { props: { row: string }; verb: string; editing: () => boolean }) {
  return <button class="delete" onClick={() => {
    if (!confirming()) { setConfirming(true); return; }
    void removeRow(scope.props.row).then((value) => setAnswer(value));
  }}>{(confirming() ? "Confirm " : "") + scope.verb + " " + scope.props.row + (scope.editing() ? " editing" : "") + answer()}</button>;
}
export function edit(scope: { editing: () => boolean; setEditing: (value: boolean) => void }, event: MouseEvent) {
  scope.setEditing(!scope.editing());
}
`;

describe.skipIf(!ENABLED)("attachment promotion latency (reported row)", () => {
  it("measures accepted edits to promotion with the program attached and detached", async () => {
    const { nodeDuplexChannel } = await import("@karst/os/node");
    const { attachAgentControl, confirmProjectControl } =
      await import("../../cli/src/project/control-client.js");
    const { verifyAttachedAgentGrant } =
      await import("../../cli/src/project/agent-system-prompt.js");
    const { decodeProjectAgentHandshakeReply, encodeProjectAgentHandshake } =
      await import("../src/control-protocol.js");
    const { encodeProjectMcpSocketFrame, ProjectMcpFrameDecoder } =
      await import("../src/mcp-framing.js");
    const { INSTALLED_MEASUREMENT_CHANNEL_NAME } = await import("../src/installed-measurement.js");
    const { cleanupLifecycle, lifecycleFixture, startRuntime } =
      await import("./helpers/program-lifecycle.js");
    const stats = await import("../../client-compiler/test/attachment-cost/stats.js");

    // ---- in-process timing ----
    const stages: { readonly phase: string; readonly atNs: bigint }[] = [];
    const onStage = (message: unknown) => {
      const event = message as { kind?: string; phase?: string; observedAtNs?: string };
      if (
        event.kind === "edit-stage" &&
        typeof event.phase === "string" &&
        event.observedAtNs !== undefined
      ) {
        stages.push({ phase: event.phase, atNs: BigInt(event.observedAtNs) });
      }
    };
    subscribe(INSTALLED_MEASUREMENT_CHANNEL_NAME, onStage);
    const acceptances: { readonly seq: number; readonly atNs: bigint }[] = [];

    const fixture = await lifecycleFixture(
      { "src/app.tsx": APP, "src/OrdersTable.tsx": ORDERS },
      {
        agent: { protocols: ["source-edit"] },
        execution: { attachmentHooks: true },
      },
    );
    let socket: Socket | undefined;
    try {
      const lane = await startRuntime(fixture);
      lane.session.observeAcceptedProgress((event) => {
        if (event.kind === "acceptance")
          acceptances.push({ seq: event.accepted.head.seq, atNs: process.hrtime.bigint() });
      });
      const until = async <T>(
        what: string,
        probe: () => Promise<T | undefined>,
        timeoutMs = 120_000,
      ): Promise<T> => {
        const deadline = Date.now() + timeoutMs;
        for (;;) {
          const value = await probe().catch(() => undefined);
          if (value !== undefined) return value;
          if (Date.now() > deadline) throw new Error(`${what} did not settle`);
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
      };
      const served = (seq: number) =>
        until(`delivery of ${seq}`, async () => {
          const delivery = (await lane.runtime.status()).delivery as Json;
          return delivery.kind === "served" && delivery.acceptedHead.seq === seq
            ? delivery
            : undefined;
        });
      await served(0);

      // ---- the product agent's MCP tools on the project's agent socket ----
      const project = fixture.project;
      const grant = verifyAttachedAgentGrant(
        (await attachAgentControl(project, nodeDuplexChannel)).attachment,
      );
      socket = createConnection(join(project.socketsDirectory, "agent.sock"));
      socket.setNoDelay(true);
      await once(socket, "connect");
      socket.write(encodeProjectAgentHandshake(grant.credential));
      const [reply] = (await once(socket, "data")) as [Buffer];
      if (!decodeProjectAgentHandshakeReply(reply).ok) throw new Error("agent attachment refused");
      const decoder = new ProjectMcpFrameDecoder();
      const waiters = new Map<number, (message: Json) => void>();
      socket.on("data", (chunk: Buffer) => {
        for (const frame of decoder.push(chunk)) {
          const id = "id" in frame.message ? frame.message.id : undefined;
          if (typeof id === "number") {
            waiters.get(id)?.(frame.message as Json);
            waiters.delete(id);
          }
        }
      });
      let next = 0;
      const request = (method: string, params: Json): Promise<Json> => {
        const id = ++next;
        const answer = new Promise<Json>((resolve) => {
          waiters.set(id, resolve);
        });
        socket!.write(
          encodeProjectMcpSocketFrame({
            revision: 1,
            kind: "jsonrpc",
            message: { jsonrpc: "2.0", id, method, params } as never,
          }),
        );
        return answer;
      };
      await request("initialize", {
        protocolVersion: "2024-11-05",
        capabilities: {},
        clientInfo: { name: "t12-promotion", version: "0" },
      });
      socket.write(
        encodeProjectMcpSocketFrame({
          revision: 1,
          kind: "jsonrpc",
          message: { jsonrpc: "2.0", method: "notifications/initialized" } as never,
        }),
      );
      let invocation = 0;
      const call = async (name: string, args: Json, invocationId = ++invocation): Promise<Json> => {
        const message = await request("tools/call", {
          name,
          arguments: args,
          _meta: {
            "io.karst/invocation": {
              revision: 1,
              id: `ati1_b3:${invocationId.toString(16).padStart(32, "0")}`,
            },
            "io.karst/attachment": { revision: 1, client: "other", key: "t12-promotion" },
          },
        });
        const text = message.result?.content?.[0]?.text;
        if (typeof text !== "string" || message.result?.isError === true)
          throw new Error(`${name}: ${JSON.stringify(message)}`);
        // The whole result: the model text prints an attachments read's anchors outside its JSON.
        return (message.result.structuredContent ?? JSON.parse(text)) as Json;
      };
      const save = async (name: string, args: Json): Promise<Json> => {
        const id = ++invocation;
        let result = await call(name, args, id);
        if (result.status === "confirmation-required") {
          expect(
            (
              await confirmProjectControl(
                project,
                nodeDuplexChannel,
                result.confirmation.operationId,
              )
            ).outcome,
          ).toBe("accepted");
          result = (await call("recover_write", { target: args.target }, id)).result as Json;
        }
        expect(result.status, `${name}: ${JSON.stringify(result)}`).toBe("saved");
        return result;
      };
      const selection = async () =>
        (await call("read_programs", { query: { kind: "list" } })).value.attachments
          .selectionId as string;
      const PROGRAM_TARGET = { kind: "program", programId: PROGRAM } as const;

      // ---- the reference program, saved and declared once ----
      await save("source_edit", {
        target: PROGRAM_TARGET,
        basis: { kind: "program", intent: "create", head: null },
        files: [{ kind: "write", path: PROGRAM_PATH, source: PROGRAM_SOURCE }],
      });
      const facts = await call("application_read", {
        node: "decl:OrdersTable#OrderRow",
        attachments: true,
      });
      const anchor = facts.declarations
        .flatMap((declaration: Json) => declaration.anchors)
        .find((row: Json) =>
          row.operations.some(
            (op: Json) => op.kind === "replace-handler" && op.event === "onClick" && op.supported,
          ),
        ).address as string;
      await save("set_program_attachment", {
        target: PROGRAM_TARGET,
        attachment: {
          operations: [
            {
              operationId: "delete-row",
              kind: "insert-after",
              anchor,
              entry: { modulePath: PROGRAM_PATH, exportName: "DeleteRow" },
            },
            {
              operationId: "edit-row",
              kind: "replace-handler",
              event: "onClick",
              anchor,
              entry: { modulePath: PROGRAM_PATH, exportName: "edit" },
            },
          ],
        },
      });

      let attached = false;
      const setAttached = async (want: boolean) => {
        if (attached === want) return;
        const answer = await call("attach_program", {
          action: want ? "attach" : "detach",
          programId: PROGRAM,
          expectedSelectionId: await selection(),
        });
        if (answer.value.outcome !== "admitted")
          throw new Error(`attach_program ${want}: ${JSON.stringify(answer)}`);
        attached = want;
        const read = (
          await call("read_programs", { query: { kind: "program", programId: PROGRAM } })
        ).value.attachment as Json;
        if (want !== (read.attached?.state === "running"))
          throw new Error(`attachment state ${JSON.stringify(read)}`);
      };

      let seq = lane.history.accepted()?.head.seq ?? 0;
      let heading = 0;
      const samples: Json[] = [];
      for (let pair = -WARMUP; pair < PAIRS; pair++) {
        for (const arm of pair % 2 === 0 ? ["detached", "attached"] : ["attached", "detached"]) {
          await setAttached(arm === "attached");
          seq = lane.history.accepted()?.head.seq ?? seq;
          const stageFrom = stages.length;
          const load1 = loadavg()[0]!;
          const startedNs = process.hrtime.bigint();
          await save("source_edit", {
            target: { kind: "project" },
            files: [
              {
                kind: "replace",
                path: "src/OrdersTable.tsx",
                replacements: [
                  {
                    oldText: `<h1>Orders ${heading}</h1>`,
                    newText: `<h1>Orders ${heading + 1}</h1>`,
                  },
                ],
              },
            ],
          });
          heading += 1;
          const savedNs = process.hrtime.bigint();
          seq += 1;
          await served(seq);
          const reopened = await until("browser-reopened", async () =>
            stages.slice(stageFrom).find((row) => row.phase === "browser-reopened"),
          );
          const window = stages.slice(stageFrom);
          const acceptance = acceptances.find((row) => row.seq === seq);
          const candidate = window.find((row) => row.phase === "promotion-candidate");
          if (acceptance === undefined || candidate === undefined)
            throw new Error(
              `missing timing for ${seq}: ${JSON.stringify(window.map((row) => row.phase))}`,
            );
          const before = window.filter((row) => row.atNs < candidate.atNs).at(-1);
          const ms = (from: bigint, to: bigint) => Number(to - from) / 1e6;
          const sample = {
            pair,
            arm,
            seq,
            load1,
            loadAfter: loadavg()[0]!,
            acceptToCandidateMs: ms(acceptance.atNs, candidate.atNs),
            acceptToReopenedMs: ms(acceptance.atNs, reopened.atNs),
            submitToSavedMs: ms(startedNs, savedNs),
            stageBeforeCandidate: before?.phase ?? null,
            gapBeforeCandidateMs: before === undefined ? null : ms(before.atNs, candidate.atNs),
            stages: window.map((row) => ({ phase: row.phase, ms: ms(acceptance.atNs, row.atNs) })),
          };
          if (pair >= 0) samples.push(sample);
          console.log(
            `promotion ${arm} pair ${pair}: accept->candidate ${sample.acceptToCandidateMs.toFixed(1)} ms, ->reopened ${sample.acceptToReopenedMs.toFixed(1)} ms`,
          );
        }
      }
      await setAttached(false);

      const pairsOf = (key: string) => {
        const pairs = [...new Set(samples.map((row) => row.pair as number))];
        const of = (arm: string) =>
          pairs.map((pair) => [
            samples.find((row) => row.pair === pair && row.arm === arm)![key] as number,
          ]);
        return stats.pairedBootstrap(of("detached"), of("attached"), stats.median);
      };
      const results = [
        {
          row: "Promotion latency added by an attached entry: acceptance -> promotion-candidate (paired median)",
          unit: "ms",
          ...pairsOf("acceptToCandidateMs"),
          budget: "reported (no threshold)",
          verdict: "REPORTED",
        },
        {
          row: "Acceptance -> browser reopened (promotion end), paired median",
          unit: "ms",
          ...pairsOf("acceptToReopenedMs"),
          budget: "reported",
          verdict: "REPORTED",
        },
        {
          row: "Gap from the last edit stage before promotion-candidate (covers the await), paired median",
          unit: "ms",
          ...pairsOf("gapBeforeCandidateMs"),
          budget: "reported",
          verdict: "REPORTED",
        },
      ];
      const outputDir =
        process.env.KARST_ATTACHMENT_COST_OUTPUT ??
        mkdtempSync(join(tmpdir(), "attachment-promotion-cost-"));
      mkdirSync(outputDir, { recursive: true });
      writeFileSync(
        join(outputDir, "promotion.json"),
        `${JSON.stringify(
          {
            schema: "karst.attachment-promotion-cost.v1",
            date: new Date().toISOString(),
            environment: {
              cpu: cpus()[0]?.model,
              logicalCpus: cpus().length,
              node: process.version,
            },
            method: {
              pairs: PAIRS,
              warmup: WARMUP,
              order:
                "ABBA by pair (detached, attached); one runtime; attach/detach through attach_program between edits",
              edit: "source_edit on src/OrdersTable.tsx (heading text); OrderRow's Edit anchor unchanged, so the attached entry requalifies and stays running",
              ci: "percentile bootstrap over paired edits, 10,000 resamples, seed 1",
            },
            results,
            samples,
          },
          null,
          2,
        )}\n`,
      );
      console.log(`attachment promotion cost: ${join(outputDir, "promotion.json")}`);
    } finally {
      unsubscribe(INSTALLED_MEASUREMENT_CHANNEL_NAME, onStage);
      socket?.destroy();
      await cleanupLifecycle();
    }
  }, 3_600_000);
});
