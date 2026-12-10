// Recorded Pi RPC stdout transcripts → reducer inputs.
//
// Transcripts are recorded against the pinned Pi (`pi --mode rpc`, scripted provider) and drops them
// in `packages/chat/test/fixtures/*.jsonl`; `state.test.ts` reduces every fixture there. Each
// file is Pi stdout verbatim: LF-framed JSON records, optional CR stripped.
//
// The per-line mapping is `readPiOutputLine`, the same rule the service applies to Pi stdout.

import { readFileSync } from "node:fs";
import { readPiOutputLine, type HelmStateInput } from "../../src/state";

export function piTranscriptInputs(jsonl: string): HelmStateInput[] {
  const inputs: HelmStateInput[] = [];
  for (const raw of jsonl.split("\n")) {
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    if (line.length === 0) continue;
    const input = piLineInput(line);
    if (input !== null) inputs.push(input);
  }
  return inputs;
}

export function readPiTranscriptFile(path: string): HelmStateInput[] {
  return piTranscriptInputs(readFileSync(path, "utf8"));
}

export function piLineInput(line: string): HelmStateInput | null {
  return readPiOutputLine(line).input;
}
