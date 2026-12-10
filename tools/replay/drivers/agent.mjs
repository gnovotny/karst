/**
 * The `agent` driver: a terminal agent attachment (`attachAgent`, no Pi, no page) sends the
 * scenario's calls in order against a fresh project. README.md in this folder, "Run", states what
 * it sends and what each row holds.
 */
import * as fs from "node:fs/promises";
import { join } from "node:path";

import { SOURCE_PREVIEW_TOOL_NAMES_V1 } from "../../../packages/project-service/src/source-preview-tools.ts";
import { pause } from "../../work-counters/live-common.mjs";
import { NODE_LISTS, blocksOf, countsOf } from "../bytes.mjs";
import { journalCounts, readJournal } from "../finished-run.mjs";
import { startService, writeProject } from "../project.mjs";
import { differences, outcomeOf, replayNote } from "../../../packages/chat/src/replay.ts";
import {
  deltasOf,
  paceOf,
  PHOTO_TOOLS,
  resolveReferences,
  translatedArguments,
  unreplayable,
} from "../../../packages/project-service/src/replay-responses.ts";
import { callsOf, comparedScenario } from "../scenario.mjs";
import { appRows } from "./helm-report.mjs";
import { BLOCK_SEPARATOR, within } from "./common.mjs";

const START_DEADLINE_MS = 900_000;
const CALL_DEADLINE_MS = 300_000;
/**
 * Pi's own tools, which only the Pi bridge registers: `UPDATE_PLAN_TOOL_NAME`
 * (`packages/authoring-surface/src/plan-tool.ts`) and `LOAD_TOOLS_TOOL_NAME` (`tool-groups.ts`
 * there). An attachment that lacks one of these is no divergence; one that lacks any other tool is.
 */
const PI_TOOLS = new Set(["update_plan", "load_tools"]);

const textOf = (result) => (result.content ?? []).map((block) => block.text).join("\n");

/**
 * Whether the attachment answered that it does not serve the tool: an agent attachment refuses a
 * name outside its grant KST_TOOL_OUTSIDE_CONVERSATION_GRANT with repair `use-conversation-tools` (`agent-server.ts`), and an
 * MCP surface with no grant answers the uncoded `unknown-tool` (`mcp-server-for-surface.ts`).
 */
export function isUnknownTool(result) {
  if (result?.isError !== true || result.content?.length !== 1) return false;
  try {
    const refusal = JSON.parse(result.content[0].text);
    return refusal?.reason === "unknown-tool" || refusal?.repair?.id === "use-conversation-tools";
  } catch {
    return false;
  }
}

/**
 * Streams one call's previews as the Pi bridge streams them (`live-edit.mjs` `streamCall`):
 * source-preview `start`, the argument JSON text in `delta` events, `arguments-end`, all under the
 * invocation id `id`. Each delta waits `waitMs(delta)` after the one before (the first after
 * `start`), on a schedule that starts at `due`; returns the schedule's next `due`.
 */
async function streamPreviews(agent, call, text, id, { chunkBytes, waitMs, due }) {
  agent.preview({ phase: "start", toolName: call.tool }, id, toolCallIdOf(call));
  let next = Math.max(due, Date.now());
  for (const delta of deltasOf(text, chunkBytes)) {
    next += waitMs(delta);
    if (next > Date.now()) await pause(next - Date.now());
    agent.preview({ phase: "delta", delta }, id, toolCallIdOf(call));
  }
  agent.preview({ phase: "arguments-end" }, id, toolCallIdOf(call));
  return next;
}

/**
 * A photo call's answer from its recorded `result`, as Pi's replay path builds it
 * (`replay-tools.ts`): the model text `modelToolContentV1` gives, and the result itself.
 */
let modelText;
async function recordedPhotoAnswer(result) {
  modelText ??= import("tsx/esm/api").then(({ tsImport }) =>
    tsImport("../../../packages/authoring-surface/src/model-tool-text.ts", import.meta.url),
  );
  const { modelToolContentV1 } = await modelText;
  return { content: [...modelToolContentV1(result)], structuredContent: result };
}

/** Pi's provider tool-call id of a call; the host takes any 1-256 characters. */
const toolCallIdOf = (call) => `replay-${call.id}`.slice(0, 256);

/**
 * Sends the scenario's calls in order through `agent` and returns `{rows, measured, stopped?}`:
 * one row per call reached (README, "Run"), its text blocks or null in `measured`, and the call id
 * a `stopOnDivergence` run ended at. After each sent call it awaits `served()`. `writeText(id,
 * text)` keeps each sent call's text.
 *
 * A call `unreplayable` flags is not sent and is a divergence; a call's `translate` takes each
 * minted value from the earlier call's result text, as the replay core does. References resolve before any call
 * of the message is sent, as in Pi, whose message holds every call's arguments before the first
 * runs. With `options.stream`, each message goes as Pi sends it: the previews of every call of the
 * message whose tool admits previews, in order, then each call of the message in order, a streamed
 * one followed by its `settled`. A call's 5-minute deadline starts when the call is sent. A call in
 * `options.dropped` is not sent (`skipped: "dropped"`, no divergence); with `options.untilId` the
 * replay ends after that call's row, `until` in the result.
 *
 * This driver has no page and no replay route, so the person's app writes (`scenario.app`) never
 * run: each reads `not reached` (`appRows`), a divergence, after the call rows.
 */
export async function replayCalls(input) {
  const replayed = await replayScenarioCalls(input);
  const unrun = appRows(input.scenario, []).map(({ place: _place, ...row }) => row);
  return { ...replayed, rows: [...replayed.rows, ...unrun] };
}

async function replayScenarioCalls({ scenario, agent, served, options, writeText }) {
  const rows = [];
  const measured = [];
  /** Each sent call's `structuredContent` and joined text, by call id, for references. */
  const structured = new Map();
  const texts = new Map();
  const byMessage = Map.groupBy(callsOf(scenario), (entry) => entry.message);
  const messages = scenario.turns.flatMap((turn) => turn.messages);

  for (const [number, entries] of byMessage) {
    // Each call of the message in order: `{entry, args}` when it goes out, else `{entry, skipped,
    // divergent}`.
    const prepared = [];
    for (const entry of entries) {
      const { call } = entry;
      const minted =
        "arguments" in call ? unreplayable(call.tool, call.arguments, call.translate) : [];
      if (options.dropped?.has(call.id))
        prepared.push({ entry, skipped: "dropped", divergent: false });
      else if (!("arguments" in call))
        prepared.push({ entry, skipped: "fixed bytes", divergent: false });
      else if (PHOTO_TOOLS.has(call.tool) && call.result === undefined)
        prepared.push({
          entry,
          skipped: "no recorded result: a replay searches no photos",
          divergent: call.recorded !== undefined,
        });
      else if (minted.length > 0)
        prepared.push({
          entry,
          skipped: `unreplayable: ${minted.map(({ path }) => path).join(", ")}`,
          divergent: true,
        });
      else
        try {
          const resolved = resolveReferences(
            call.arguments,
            { structured, texts },
            `call ${call.id}: reference to`,
          );
          // A translated value the earlier result does not give stays as recorded, as under helm.
          const args = translatedArguments(resolved, call.translate ?? [], texts).arguments;
          prepared.push({ entry, args });
        } catch (error) {
          // An earlier call's different result left nothing to refer to: a downstream difference.
          prepared.push({ entry, skipped: error.message, divergent: call.recorded !== undefined });
        }
      // A run that stops at a divergent call sends nothing after it.
      if (options.stopOnDivergence && prepared.at(-1).divergent) break;
    }
    const going = prepared.filter((item) => item.args !== undefined);
    let stopped;
    const unsent = ({ call, turn, step, message }, skipped, divergent) => {
      rows.push({
        id: call.id,
        turn,
        step,
        message,
        tool: call.tool,
        sent: false,
        skipped,
        ...(call.recorded === undefined ? {} : { recorded: call.recorded }),
        ...(divergent ? { differs: ["sent"] } : {}),
      });
      measured.push(null);
      if (divergent && options.stopOnDivergence) stopped = call.id;
    };

    if (options.stream) {
      const streamed = going.filter(({ entry }) =>
        SOURCE_PREVIEW_TOOL_NAMES_V1.has(entry.call.tool),
      );
      // The message's `ms` spreads over the argument bytes of all its sent calls, as the helm
      // provider spreads it over all its served calls.
      const waitMs = paceOf(
        messages[number - 1].ms,
        going.map(({ args }) => JSON.stringify(args)),
        options.intervalMs,
        options.speed,
      );
      let due = Date.now();
      for (const item of streamed) {
        item.id = agent.invocation();
        item.sentAt = Date.now();
        due = await streamPreviews(agent, item.entry.call, JSON.stringify(item.args), item.id, {
          chunkBytes: options.chunkBytes,
          waitMs,
          due,
        });
      }
    }

    for (const [index, item] of prepared.entries()) {
      const { entry, args, id } = item;
      const { call, turn, step, message } = entry;
      const reached = () => {
        cancelPreviews(agent, prepared.slice(index + 1));
        return { rows, measured, until: call.id };
      };
      if (args === undefined) {
        unsent(entry, item.skipped, item.divergent);
        if (stopped === undefined) {
          if (call.id === options.untilId) return reached();
          continue;
        }
        cancelPreviews(agent, prepared.slice(index + 1));
        return { rows, measured, stopped };
      }
      const sentAt = item.sentAt ?? Date.now();
      // A photo call is answered with its recorded result, not sent: a replay searches no photos.
      const result = PHOTO_TOOLS.has(call.tool)
        ? await recordedPhotoAnswer(call.result)
        : await within(
            id === undefined
              ? agent.call(call.tool, args)
              : agent.call(call.tool, args, id).finally(() => {
                  agent.preview({ phase: "settled" }, id, toolCallIdOf(call));
                }),
            CALL_DEADLINE_MS,
            `call ${call.id}`,
          );
      const returnedAt = Date.now();
      if (isUnknownTool(result)) unsent(entry, "not an attachment tool", !PI_TOOLS.has(call.tool));
      else {
        structured.set(call.id, result.structuredContent);
        texts.set(call.id, textOf(result));
        measured.push(blocksOf(result.content ?? []));
        await writeText(
          call.id,
          (result.content ?? []).map((block) => block.text).join(`\n${BLOCK_SEPARATOR}\n`),
        );
        await served();
        const outcome = outcomeOf(result);
        const differs = call.recorded === undefined ? [] : differences(call.recorded, outcome);
        const note = replayNote(call.recorded, outcome);
        rows.push({
          id: call.id,
          turn,
          step,
          message,
          tool: call.tool,
          sent: true,
          sentAt,
          returnedAt,
          servedAt: Date.now(),
          ...outcome,
          ...(call.recorded === undefined ? {} : { recorded: call.recorded }),
          ...(differs.length === 0 ? {} : { differs }),
          ...(note === undefined ? {} : { note }),
        });
        if (options.stopOnDivergence && differs.length > 0) stopped = call.id;
      }
      if (stopped !== undefined) {
        cancelPreviews(agent, prepared.slice(index + 1));
        return { rows, measured, stopped };
      }
      if (call.id === options.untilId) return reached();
    }
  }
  return { rows, measured };
}

/** Ends the streamed previews of calls that will not be sent, as Pi ends them at a turn's end. */
function cancelPreviews(agent, items) {
  for (const { id, entry } of items)
    if (id !== undefined) agent.preview({ phase: "cancel" }, id, toolCallIdOf(entry.call));
}

/**
 * Each declaration's element, value and local counts over every page of its `{node}` read, not
 * counted as result bytes; null for a read that does not succeed.
 */
export async function readNodes(agent, nodes) {
  const counts = {};
  for (const node of nodes) {
    const sums = Object.fromEntries(NODE_LISTS.map((list) => [list, 0]));
    let cursor;
    do {
      const result = await within(
        agent.call("application_read", cursor === undefined ? { node } : { node, cursor }),
        CALL_DEADLINE_MS,
        `nodes read of ${node}`,
      );
      const { status, codes } = outcomeOf(result);
      if (status !== "read" || codes.length > 0) {
        process.stderr.write(
          `replay: the read of ${node} answered ${status} [${codes.join(", ")}]\n`,
        );
        cursor = null;
        break;
      }
      const page = countsOf(result.structuredContent, node);
      for (const list of NODE_LISTS) sums[list] += page.counts[list];
      cursor = page.whole ? undefined : result.structuredContent.continuation?.cursor;
    } while (cursor !== undefined);
    counts[node] = cursor === null ? null : sums;
  }
  return counts;
}

/**
 * Runs the scenario in `output` (an empty folder): `project/`, `service.log`, `texts/<id>.txt`.
 * Resolves with `{rows, measured, stopped?, nodes?, head}`: `head.journal`, the project's journal
 * counted, and with `options.keep` `head.kept` `{url, pid}` of the service it leaves running.
 */
export async function drive({ scenario, output, options }) {
  const project = join(output, "project");
  await writeProject(project, scenario.start, options);
  const service = await startService(project, {
    logPath: join(output, "service.log"),
    service: options.service,
    watch: options.watch,
    ...(options.profile === undefined ? {} : { profile: { ...options.profile, output } }),
  });
  let agent;
  let kept = false;
  try {
    const textsDirectory = join(output, "texts");
    await fs.mkdir(textsDirectory);
    await service.served(START_DEADLINE_MS);
    const { attachAgent } = await import("../../work-counters/live-common.mjs");
    agent = await within(attachAgent(service.controlPath()), CALL_DEADLINE_MS, "attach-agent");
    const replayed = await replayCalls({
      // Compared with the codes Karst no longer defines marked retired, as Helm compares.
      scenario: await comparedScenario(scenario),
      agent,
      options,
      served: () => service.served(CALL_DEADLINE_MS),
      writeText: (id, text) => fs.writeFile(join(textsDirectory, `${id}.txt`), text),
    });
    const nodes = scenario.nodes === undefined ? undefined : await readNodes(agent, scenario.nodes);
    await agent.close();
    agent = undefined;
    if (options.keep) {
      service.keep();
      kept = true;
    } else await service.stop();
    const journal = readJournal(project);
    const { until, ...rest } = replayed;
    return {
      ...rest,
      ...(nodes === undefined ? {} : { nodes }),
      head: {
        journal: journal.rows === undefined ? { note: journal.note } : journalCounts(journal.rows),
        ...(until === undefined ? {} : { until }),
        ...(kept
          ? { kept: { url: `http://127.0.0.1:${String(service.port)}/`, pid: service.pid } }
          : {}),
      },
    };
  } finally {
    await agent?.close();
    if (!kept) await service.stop();
  }
}
