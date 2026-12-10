/** Types of `scripted-provider.mjs`, for TypeScript tests that import it. */

export interface ScriptedPiFunctionCall {
  readonly id: string;
  readonly callId: string;
  readonly name: string;
  readonly arguments: Readonly<Record<string, unknown>>;
}

export interface ScriptedPiResponsesTurn {
  readonly call: ScriptedPiFunctionCall;
  /** Reasoning summary text the response streams before the call (Pi's thinking block). */
  readonly thinking?: string;
  /** Assistant text the response streams before the call, after any thinking. */
  readonly text?: string;
  /**
   * A user message Pi delivers after this call's result, before the next request: a steer sent
   * while the call ran. That request, and every later one, must carry it.
   */
  readonly steer?: string;
  /**
   * `body` is the output's leading JSON block; `text` is the model text after it (a read's numbered
   * rows, a write's module patches), `""` when there is none. With `textResult`, `body` is
   * `{ text }`: the raw output text, which need not be JSON.
   */
  readonly expectResult: (body: Readonly<Record<string, unknown>>, text: string) => void;
  readonly afterResult?: () => Promise<void>;
  /** The tool result is plain text (Pi's own refusal of an unknown tool, for example). */
  readonly textResult?: boolean;
}

export interface ScriptedPiResponsesPlan {
  readonly model: string;
  readonly userPrompt: string;
  /** The granted tools plus Pi helpers; Pi declares them less the grouped ones, plus `load_tools`. */
  readonly expectedToolNames: readonly string[];
  readonly turns: readonly ScriptedPiResponsesTurn[];
  readonly finalAssistantText: string;
  /** Reasoning summary text streamed before the final text. */
  readonly finalThinking?: string;
  /** Hold the final response, after its headers, until this settles (a running turn). */
  readonly beforeFinal?: () => Promise<void>;
  /**
   * Function calls a resumed conversation replays from its earlier prompts, before this plan's
   * prompt. They are skipped; the plan's own calls follow them. Defaults to 0.
   */
  readonly priorCalls?: number;
  /**
   * Characters per `response.function_call_arguments.delta`; Pi relays each delta as a
   * `toolcall_delta` (Karst decodes them). Defaults to one delta with all arguments.
   */
  readonly argumentsChunkSize?: number;
  /** Milliseconds between argument deltas. Defaults to 0: every delta in one burst. */
  readonly argumentsChunkDelayMs?: number;
  /** Hold a real Pi streamed call after argument deltas and before executable dispatch. */
  readonly beforeArgumentsEnd?: (call: ScriptedPiFunctionCall) => Promise<void>;
  /**
   * Called with each planned request's raw Responses `input` items and its 0-based number, before
   * the request is checked: the request as Pi sent it, image parts included. Chat-title requests
   * are not passed.
   */
  readonly onInput?: (items: readonly Readonly<Record<string, unknown>>[], request: number) => void;
}

interface ScriptedPiAdvertisedTool {
  readonly type: string;
  readonly name: string;
}

interface ScriptedPiResponsesCallRecord {
  readonly id: string;
  readonly callId: string;
  readonly name: string;
  readonly arguments: Readonly<Record<string, unknown>>;
  readonly result: Readonly<Record<string, unknown>>;
  /** The model text after the result's leading JSON block. */
  readonly text: string;
}

export interface ScriptedPiResponsesServer {
  readonly baseUrl: string;
  readonly advertisedTools: readonly ScriptedPiAdvertisedTool[];
  readonly calls: readonly ScriptedPiResponsesCallRecord[];
  readonly failure: Error | undefined;
  /** The chat-title requests `chatTitle` answered. */
  readonly titleRequests: number;
  assertComplete(): void;
  close(): Promise<void>;
}

/**
 * A new Helm chat's title request (`chat-titles.ts`, project-service), which runs beside the turn:
 * a request on `model` whose first input item is the system message `systemPrompt` is answered
 * with `title`, outside the plan, its checks and the single-flight rule.
 */
export interface ScriptedPiChatTitle {
  readonly model: string;
  readonly systemPrompt: string;
  readonly title: string;
}

export function startScriptedPiResponsesServer(
  plan: ScriptedPiResponsesPlan,
  options?: {
    readonly corsOrigin?: string;
    readonly bearerToken?: string;
    readonly chatTitle?: ScriptedPiChatTitle;
  },
): Promise<ScriptedPiResponsesServer>;
