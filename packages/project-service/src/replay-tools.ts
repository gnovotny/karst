/**
 * The tools a replay answers or completes from the recording: Karst's Pi extension with each call a
 * `karst-replay` reply made served from the replay route's recorded result (`REPLAY_RESULT_PATH`).
 * The Pi Worker uses it only when the launch carries the replay route.
 *
 * - `photo_search` and `photo_use` are answered with the recorded result, so they reach no tool
 *   host, Worker route or Unsplash. Example: `t1.s4` is a scripted `photo_search`. Its message ends
 *   with provider `karst-replay`, so the call is posted to `<baseUrl>/result`, which answers the
 *   recorded `{revision, outcome, photos, diagnostics}`.
 * - `data_create` runs on the host with the ids its recorded call created (design R4): the route
 *   answers `{ids}` (or `null` for a call that recorded none), and Karst's extension sends them in
 *   the call's private `_meta` (`io.karst/replay-row-ids`, through `ReplayCallMeta`), so the host
 *   writes them in place of new ids. The tool's arguments stay as recorded: the model never sends
 *   ids.
 * - `app_act` runs on the tab with its recorded step results, the same way
 *   (`io.karst/replay-step-outcomes`): a step the recording refused (`target-covered`) is not run,
 *   and the tab answers its recorded result.
 *
 * A call of any other model's reply runs the tool the conversation holds: the person who selects
 * another model in that chat gets a live `photo_search` and new row ids.
 *
 * A conversation without the photo tools (`holdsPhotoTools`: a host with no key) is offered both only
 * while its model is `karst-replay`, which reads neither prompt nor guidance; selecting another
 * model withdraws them. Its roster, prompt and guidance stay those of a host without photo search.
 */
import type {
  ExtensionAPI,
  ExtensionFactory,
  ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { modelToolParametersV1 } from "@karst/authoring-surface/final-authoring-surface";
import { modelToolContentV1 } from "@karst/authoring-surface/model-tool-text";
import { PHOTO_TOOL_SPECS_V1 } from "@karst/authoring-surface/photo-tools";
import {
  TOOL_REPLAY_ROW_IDS_METADATA_KEY_V1,
  TOOL_REPLAY_STEP_OUTCOMES_METADATA_KEY_V1,
} from "@karst/authoring-surface/tool-invocation-context-v1";
import { KARST_REPLAY_PROVIDER_ID } from "@karst/chat/replay";

import { ACT_TOOL, ROWS_TOOL } from "./replay-responses.js";

/**
 * The tools a replay runs live with a recorded value in the call's private `_meta`: the key, and
 * the field of the route's recorded result that holds the value.
 */
const META_TOOLS: ReadonlyMap<string, readonly [key: string, field: string]> = new Map([
  [ROWS_TOOL, [TOOL_REPLAY_ROW_IDS_METADATA_KEY_V1, "ids"]],
  [ACT_TOOL, [TOOL_REPLAY_STEP_OUTCOMES_METADATA_KEY_V1, "steps"]],
]);

/** The tools a replay answers from the recording, which the launch's tool allowlist must admit. */
export const REPLAY_PHOTO_TOOLS: readonly string[] = PHOTO_TOOL_SPECS_V1.map(({ name }) => name);

/**
 * The private `_meta` a replayed call carries, by Pi's tool call id: the wrapper sets it while it
 * runs the call, and Karst's extension reads it as it sends the call (its `callMeta` port).
 */
export type ReplayCallMeta = Map<string, Readonly<Record<string, unknown>>>;

/**
 * `karst` (Karst's Pi extension, built with a `callMeta` that reads `meta`) with the photo and row
 * calls of a replay at `baseUrl` served from it.
 */
export function replayToolsExtension(
  karst: ExtensionFactory,
  baseUrl: string,
  meta: ReplayCallMeta,
): ExtensionFactory {
  return async (api) => {
    /** The photo, row and act calls `karst-replay` replies made, by Pi's tool call id. */
    const scripted = new Set<string>();
    /** The photo tools Karst's extension registered: the conversation holds them. */
    const held = new Set<string>();

    /** The route's recorded result of the call: its JSON, `null` when it recorded none. */
    const recorded = async (
      tool: string,
      callId: string,
      conversation: string,
      signal: AbortSignal | undefined,
    ): Promise<unknown> => {
      const response = await fetch(`${baseUrl}/result`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ conversation, callId, tool }),
        ...(signal === undefined ? {} : { signal }),
      });
      if (!response.ok)
        throw new Error(`${tool} was not answered by the replay: ${await response.text()}`);
      return (await response.json()) as unknown;
    };
    const photo = async (
      tool: string,
      callId: string,
      conversation: string,
      signal: AbortSignal | undefined,
    ) => {
      const structuredContent = (await recorded(tool, callId, conversation, signal)) as never;
      const content = [...modelToolContentV1(structuredContent)];
      return {
        content,
        details: { mcpTool: tool, result: { content, structuredContent } },
        structuredContent,
      };
    };
    const execute =
      (tool: string, live?: ToolDefinition["execute"]): ToolDefinition["execute"] =>
      (callId, params, signal, onUpdate, context) =>
        scripted.has(callId) || live === undefined
          ? photo(tool, callId, context.sessionManager.getSessionId(), signal)
          : live(callId, params, signal, onUpdate, context);
    const withMeta =
      (tool: string, live: ToolDefinition["execute"]): ToolDefinition["execute"] =>
      async (callId, params, signal, onUpdate, context) => {
        if (!scripted.has(callId)) return live(callId, params, signal, onUpdate, context);
        const [key, field] = META_TOOLS.get(tool)!;
        const result = await recorded(tool, callId, context.sessionManager.getSessionId(), signal);
        const value = (result as Readonly<Record<string, unknown>> | null)?.[field];
        if (value !== undefined) meta.set(callId, { [key]: value });
        try {
          return await live(callId, params, signal, onUpdate, context);
        } finally {
          meta.delete(callId);
        }
      };

    await karst({
      ...api,
      registerTool(tool: ToolDefinition) {
        if (META_TOOLS.has(tool.name))
          return api.registerTool({ ...tool, execute: withMeta(tool.name, tool.execute) });
        if (!REPLAY_PHOTO_TOOLS.includes(tool.name)) return api.registerTool(tool);
        held.add(tool.name);
        return api.registerTool({ ...tool, execute: execute(tool.name, tool.execute) });
      },
    } as ExtensionAPI);

    // Pi awaits this before it runs the message's calls.
    api.on("message_end", ({ message }) => {
      if (message.role !== "assistant" || message.provider !== KARST_REPLAY_PROVIDER_ID) return;
      for (const part of message.content)
        if (
          part.type === "toolCall" &&
          (META_TOOLS.has(part.name) || REPLAY_PHOTO_TOOLS.includes(part.name))
        )
          scripted.add(part.id);
    });

    let offered = false;
    const offer = (model: { readonly provider: string } | undefined): void => {
      const replaying = model?.provider === KARST_REPLAY_PROVIDER_ID;
      const standIns = PHOTO_TOOL_SPECS_V1.filter(({ name }) => !held.has(name));
      if (replaying === offered || standIns.length === 0) return;
      offered = replaying;
      for (const spec of standIns)
        api.registerTool({
          name: spec.name,
          label: spec.name,
          description: spec.description,
          parameters: modelToolParametersV1(spec.inputSchema) as never,
          exposure: replaying ? "model-only" : "hidden",
          execute: execute(spec.name),
        });
      const others = api.getActiveTools().filter((name) => !standIns.some((s) => s.name === name));
      api.setActiveTools(replaying ? [...others, ...standIns.map(({ name }) => name)] : others);
    };
    // After Karst's own `session_start`, which registers the conversation's tools.
    api.on("session_start", (_event, context) => offer(context.model));
    api.on("model_select", ({ model }) => offer(model));
  };
}
