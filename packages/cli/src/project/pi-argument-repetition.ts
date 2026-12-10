/**
 * A degenerate-stream guard for streamed tool-call arguments: the stream ends in one token of at
 * most {@link PI_ARGUMENT_REPEATED_TOKEN_MAX} characters repeated back to back over
 * {@link piArgumentRepetitionLimit} characters. Not a JSON parser: it reads raw characters, inside
 * strings too, since a degenerate stream may sit in an unclosed string.
 *
 * The limit: max(2,048, 128 × n) characters for an n-character token, that is 2,048 / n repeats of
 * an n-character line, at least 128 repeats: a 2-character token 1,024 times, a 20-character one
 * 128 times (2,560 characters), a 32-character one 128 times (4,096). A model that degenerated
 * this way streamed `]}` 30,124 times (60 KB over 565 s) before Pi was ended; another streamed
 * `"metadata.title"  , ` (20 characters) about 13,800 times (277 KB over 29 minutes). The limit
 * stops each within about 2.5 KB of its run. Real source repeats a short token for at most a
 * separator or an indentation run (a few hundred characters); longer filler is written as code
 * (`"=".repeat(n)`), not as a literal. A line repeated exactly 128 times in one literal (a table
 * of identical rows) also stops; real rows differ in some field, and a stopped call loses only
 * itself, with a repair that tells the model to resend smaller calls and write repeated text as
 * code. A raw whitespace token is exempt: outside JSON strings it is `PiJsonWhitespaceStall`'s,
 * and a raw grammar tool's source may hold it at any length. An escaped `\n` or `\t` run in a JSON
 * string is not whitespace and stops like any other token.
 *
 * JSON arguments (`{json: true}`, every tool whose input is not a raw grammar) are read without the
 * whitespace between their values, so a token whose spacing varies still repeats exactly: a
 * `source_edit` stopped by the person after 608 s streamed 5,544 zeros into its `files` array, and
 * zeros with varying spaces and newlines passed the raw match. JSON arguments also stop at
 * {@link PI_ARGUMENT_BARE_VALUE_RUN_LIMIT} array elements in a row that are bare values (numbers,
 * `true`, `false`, `null`): that stream began as a mix of `false`, `null` and `0`, which repeats no
 * token. Real arguments put source in strings and rows in objects; a value array that long is a
 * data literal, which belongs in source.
 *
 * Cost: per character, one comparison and one counter update for each period up to
 * {@link PI_ARGUMENT_REPEATED_TOKEN_MAX} (32), and per delta one check of the 32 counters.
 */
export const PI_ARGUMENT_REPETITION_LIMIT = 2_048;
/** Bare values in a row, as elements of one JSON array, that stop JSON arguments. */
export const PI_ARGUMENT_BARE_VALUE_RUN_LIMIT = 512;
/** The longest token the guard reads as repeated. */
export const PI_ARGUMENT_REPEATED_TOKEN_MAX = 32;
/** The characters of repetition that stop a stream ending in a `period`-character token. */
export function piArgumentRepetitionLimit(period: number): number {
  return Math.max(PI_ARGUMENT_REPETITION_LIMIT, 128 * period);
}
const LIMITS = Array.from({ length: PI_ARGUMENT_REPEATED_TOKEN_MAX }, (_, at) =>
  piArgumentRepetitionLimit(at + 1),
);

const WHITESPACE = /^\s+$/u;
const JSON_SPACE = new Set([" ", "\t", "\r", "\n"]);
/** Characters of a bare JSON value: numbers, `true`, `false`, `null`. */
const BARE = /^[0-9a-z.+-]$/iu;

export class PiArgumentRepetition {
  private readonly json: boolean;
  /** JSON only: inside a string, and after its backslash. */
  private inString = false;
  private escaped = false;
  /** JSON only: the current array element held a bare value, or anything else. */
  private bare = false;
  private other = false;
  /** JSON only: the current element's bare text, up to 32 characters. */
  private value = "";
  /** JSON only: bare-value elements in a row. */
  private bareRun = 0;
  /** The last {@link PI_ARGUMENT_REPEATED_TOKEN_MAX} characters, as a ring indexed by position. */
  private readonly recent = new Array<string>(PI_ARGUMENT_REPEATED_TOKEN_MAX).fill("");
  /** `runs[p - 1]`: how many characters in a row ended equal to the character `p` before them. */
  private readonly runs = new Array<number>(PI_ARGUMENT_REPEATED_TOKEN_MAX).fill(0);
  private seen = 0;
  private stopped: string | undefined;

  constructor(options: { readonly json?: boolean } = {}) {
    this.json = options.json === true;
  }

  /**
   * Reads only the new delta, in constant work per character, and checks once at its end: the
   * repeated token (the stream's last characters, so a provider's token deltas name it as sent)
   * once the stream ends in a run over the limit, else undefined.
   */
  push(delta: string): string | undefined {
    if (this.stopped !== undefined) return this.stopped;
    for (const char of delta) {
      if (this.json && !this.lexJson(char)) continue;
      for (let period = 1; period <= PI_ARGUMENT_REPEATED_TOKEN_MAX; period += 1) {
        const before = this.recent[(this.seen - period) % PI_ARGUMENT_REPEATED_TOKEN_MAX];
        this.runs[period - 1] =
          this.seen >= period && before === char ? this.runs[period - 1]! + 1 : 0;
      }
      this.recent[this.seen % PI_ARGUMENT_REPEATED_TOKEN_MAX] = char;
      this.seen += 1;
    }
    if (this.bareRun >= PI_ARGUMENT_BARE_VALUE_RUN_LIMIT) {
      this.stopped = this.value;
      return this.stopped;
    }
    // The shortest period first: `aaaa` is `a` repeated, not `aa`.
    for (let period = 1; period <= PI_ARGUMENT_REPEATED_TOKEN_MAX; period += 1) {
      if (this.runs[period - 1]! + period < LIMITS[period - 1]!) continue;
      let token = "";
      for (let back = period; back >= 1; back -= 1)
        token += this.recent[(this.seen - back) % PI_ARGUMENT_REPEATED_TOKEN_MAX];
      if (WHITESPACE.test(token)) return undefined;
      this.stopped = token;
      return token;
    }
    return undefined;
  }

  /**
   * Advances the JSON state by `char`, counting bare-value elements; false for whitespace between
   * values, which the repetition match does not read.
   */
  private lexJson(char: string): boolean {
    if (this.inString) {
      if (this.escaped) this.escaped = false;
      else if (char === "\\") this.escaped = true;
      else if (char === '"') this.inString = false;
      return true;
    }
    if (JSON_SPACE.has(char)) return false;
    if (char === ",") {
      this.bareRun = this.bare && !this.other ? this.bareRun + 1 : 0;
      this.bare = this.other = false;
    } else if (char === "[") {
      this.bareRun = 0;
      this.bare = this.other = false;
    } else if (BARE.test(char)) {
      if (!this.bare) this.value = "";
      this.bare = true;
      if (this.value.length < PI_ARGUMENT_REPEATED_TOKEN_MAX) this.value += char;
    } else {
      // `"`, `{`, `}`, `]`, `:`: a string, object, closed array or member is not a bare value.
      if (char === '"') this.inString = true;
      if (char === "]" || char === "}") this.bareRun = 0;
      this.other = true;
    }
    return true;
  }
}

export function piArgumentRepetitionDiagnostic(toolName: string, token: string) {
  return Object.freeze({
    code: "KST_TOOL_ARGUMENT_REPEATED_TOKEN" as const,
    fault: "system" as const,
    message: `KST_TOOL_ARGUMENT_REPEATED_TOKEN: your last ${toolName} call's arguments degenerated into ${JSON.stringify(token)} repeated over and over, so Karst stopped that call before it ran. Only that call is lost: calls that finished before it, and their changes, stand. Redo that call's work as several smaller ${toolName} calls, for example one file or a few replacements or operations per call. Write long repeated text as code, for example with \`.repeat(n)\`.`,
    repair: Object.freeze({
      id: "retry-agent-tool-generation" as const,
      params: Object.freeze({ reason: "repeated-token" as const, toolName, token }),
    }),
  });
}
