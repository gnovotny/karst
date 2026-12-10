/**
 * Test support: reads one streamed host bootstrap answer through the production frame reader
 * and folds it into the one-document view older assertions use.
 */
import {
  readUiBootstrapFramesV1,
  type UiBootstrapAttemptIdV1,
  type UiBootstrapFailedFragmentV1,
  type UiBootstrapFrameV1,
  type UiBootstrapHandledErrorV1,
  type UiBootstrapShellFactsV1,
} from "../src/ui-bootstrap-protocol.js";

type PreShellFrame = Extract<
  UiBootstrapFrameV1,
  { readonly kind: "csr" | "unavailable" | "failure" }
>;
type PostShellTerminal = Extract<
  UiBootstrapFrameV1,
  { readonly kind: "final" | "deadline" | "refused" | "incomplete" }
>;

export type UiBootstrapTestAnswer =
  | PreShellFrame
  | {
      readonly kind: "ssr";
      readonly shell: UiBootstrapShellFactsV1;
      /** Shell html, then every chunk, in arrival order. */
      readonly html: string;
      readonly hydrationScript: string;
      /** The shell's head markup, which the gateway writes into `<head>`. */
      readonly headHtml: string;
      /** The shell html and each chunk html as separate arrivals. */
      readonly writes: readonly string[];
      readonly terminal: PostShellTerminal;
      readonly failedFragments: readonly UiBootstrapFailedFragmentV1[];
      readonly handledErrors: readonly UiBootstrapHandledErrorV1[];
    };

/** Folds a validated, in-sequence frame list (the reader enforces the sequence). */
function foldUiBootstrapTestAnswer(frames: readonly UiBootstrapFrameV1[]): UiBootstrapTestAnswer {
  const first = frames[0];
  if (first === undefined) throw new TypeError("empty answer");
  if (first.kind === "csr" || first.kind === "unavailable" || first.kind === "failure")
    return first;
  if (first.kind !== "shell") throw new TypeError(`answer starts with ${first.kind}`);
  const {
    kind: _kind,
    attemptId: _attemptId,
    hydrationScript,
    headHtml,
    html: shellHtml,
    ...shell
  } = first;
  const writes = [shellHtml];
  for (const frame of frames.slice(1, -1)) {
    if (frame.kind !== "chunk") throw new TypeError(`unexpected ${frame.kind} frame`);
    writes.push(frame.html);
  }
  const terminal = frames.at(-1) as PostShellTerminal;
  const settled = terminal.kind === "final" || terminal.kind === "deadline";
  return {
    kind: "ssr",
    shell,
    html: writes.join(""),
    hydrationScript,
    headHtml,
    writes,
    terminal,
    failedFragments: settled ? terminal.failedFragments : [],
    handledErrors: settled ? terminal.handledErrors : [],
  };
}

/** Reads a host answer body frame by frame; `onFrame` observes each frame as it arrives. */
export async function readUiBootstrapTestAnswer(
  response: Response,
  attemptId: UiBootstrapAttemptIdV1,
  onFrame: (frame: UiBootstrapFrameV1) => void = () => undefined,
): Promise<UiBootstrapTestAnswer> {
  if (response.body === null) throw new TypeError("answer has no body");
  const frames: UiBootstrapFrameV1[] = [];
  for await (const frame of readUiBootstrapFramesV1(response.body, attemptId)) {
    frames.push(frame);
    onFrame(frame);
  }
  return foldUiBootstrapTestAnswer(frames);
}
