/** A lexical progress guard, not a JSON parser or a source-size limit. */
export const PI_JSON_WHITESPACE_STALL_LIMIT = 16_384;

export class PiJsonWhitespaceStall {
  private inString = false;
  private escaped = false;
  private whitespace = 0;
  private stopped = false;

  /** Scan only the new delta; source whitespace inside strings never counts. */
  push(delta: string): boolean {
    if (this.stopped) return true;
    for (let index = 0; index < delta.length; index += 1) {
      const char = delta[index];
      if (this.inString) {
        if (this.escaped) this.escaped = false;
        else if (char === "\\") this.escaped = true;
        else if (char === '"') this.inString = false;
        continue;
      }
      if (char === " " || char === "\t" || char === "\r" || char === "\n") {
        this.whitespace += 1;
        if (this.whitespace >= PI_JSON_WHITESPACE_STALL_LIMIT) {
          this.stopped = true;
          return true;
        }
      } else {
        this.whitespace = 0;
        if (char === '"') this.inString = true;
      }
    }
    return false;
  }
}

export function piJsonWhitespaceStallDiagnostic(toolName: string) {
  return Object.freeze({
    code: "KST_TOOL_ARGUMENT_WHITESPACE_STALL" as const,
    fault: "system" as const,
    message: `KST_TOOL_ARGUMENT_WHITESPACE_STALL: ${toolName} argument generation stopped after excessive JSON whitespace; this call was not submitted. Send it again as a new complete call.`,
    repair: Object.freeze({
      id: "retry-agent-tool-generation" as const,
      params: Object.freeze({ reason: "json-whitespace-stall" as const, toolName }),
    }),
  });
}
