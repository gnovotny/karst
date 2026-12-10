// SGR (ANSI colour and weight) escapes in log text, as spans the Logs tab renders as text. A log line
// is whatever a process printed, so the result only ever reaches text nodes, classes from the table
// below and a colour built from numbers.
//
// Example: `\x1b[31mfailed` then `still red\x1b[0m` on the next line shows both red, because the
// colour runs until a reset; each call takes the style the last line ended with.
//
// `parseAnsi` and `ansi256` adapted from EmDash Build `src/client/components/ConsolePanel.tsx` at
// e072f0f92f35 (MIT, Copyright 2026 Cloudflare, Inc.).

/**
 * The sixteen named colours, as Helm's `--ansi-*` theme tokens (`logs-theme.css`, light and dark).
 * Static literals: the stylesheet scans this text.
 */
const ANSI_COLOR_CLASSES: Readonly<Record<number, string>> = {
  30: "text-(--ansi-black)",
  31: "text-(--ansi-red)",
  32: "text-(--ansi-green)",
  33: "text-(--ansi-yellow)",
  34: "text-(--ansi-blue)",
  35: "text-(--ansi-magenta)",
  36: "text-(--ansi-cyan)",
  37: "text-(--ansi-white)",
  90: "text-(--ansi-bright-black)",
  91: "text-(--ansi-bright-red)",
  92: "text-(--ansi-bright-green)",
  93: "text-(--ansi-bright-yellow)",
  94: "text-(--ansi-bright-blue)",
  95: "text-(--ansi-bright-magenta)",
  96: "text-(--ansi-bright-cyan)",
  97: "text-(--ansi-bright-white)",
};

export interface AnsiStyle {
  /** One of the sixteen palette classes. */
  readonly colorClass?: string;
  /** A computed `rgb(...)`: 256-colour and true-colour values have no static class. */
  readonly colorCss?: string;
  readonly bold?: true;
  readonly dim?: true;
  readonly italic?: true;
  readonly underline?: true;
}

export interface AnsiSpan extends AnsiStyle {
  readonly text: string;
}

export const ANSI_RESET: AnsiStyle = Object.freeze({});

function byte(value: number | undefined): value is number {
  return value !== undefined && value >= 0 && value <= 255;
}

function ansiColor(index: number): Pick<AnsiStyle, "colorClass" | "colorCss"> {
  if (index < 8) return { colorClass: ANSI_COLOR_CLASSES[30 + index]! };
  if (index < 16) return { colorClass: ANSI_COLOR_CLASSES[90 + index - 8]! };
  return { colorCss: ansi256(index) };
}

/** A 256-colour index past the sixteen named ones, as a CSS colour. */
function ansi256(index: number): string {
  if (index >= 232) {
    const level = 8 + (index - 232) * 10;
    return `rgb(${level},${level},${level})`;
  }
  const cube = index - 16;
  const channel = (value: number): number => (value === 0 ? 0 : 55 + value * 40);
  return `rgb(${channel(Math.floor(cube / 36))},${channel(Math.floor((cube % 36) / 6))},${channel(cube % 6)})`;
}

function withoutColor({ colorClass: _class, colorCss: _css, ...rest }: AnsiStyle): AnsiStyle {
  return rest;
}

function without(style: AnsiStyle, ...keys: readonly (keyof AnsiStyle)[]): AnsiStyle {
  const next = { ...style };
  for (const key of keys) delete next[key];
  return next;
}

/** Applies one escape's numbers. A colour argument is consumed, so it never reads as its own code. */
function applyCodes(start: AnsiStyle, codes: readonly number[]): AnsiStyle {
  let style = start;
  for (let at = 0; at < codes.length; at += 1) {
    const code = codes[at]!;
    if (code === 0) style = ANSI_RESET;
    else if (code === 1) style = { ...style, bold: true };
    else if (code === 2) style = { ...style, dim: true };
    else if (code === 3) style = { ...style, italic: true };
    else if (code === 4) style = { ...style, underline: true };
    else if (code === 22) style = without(style, "bold", "dim");
    else if (code === 23) style = without(style, "italic");
    else if (code === 24) style = without(style, "underline");
    else if (code === 39) style = withoutColor(style);
    else if (ANSI_COLOR_CLASSES[code] !== undefined) {
      style = { ...withoutColor(style), colorClass: ANSI_COLOR_CLASSES[code] };
    } else if (code === 38 || code === 48) {
      const mode = codes[at + 1];
      if (mode === 5) {
        const index = codes[at + 2];
        if (code === 38 && byte(index)) style = { ...withoutColor(style), ...ansiColor(index) };
        at += 2;
      } else if (mode === 2) {
        const [red, green, blue] = [codes[at + 2], codes[at + 3], codes[at + 4]];
        if (code === 38 && byte(red) && byte(green) && byte(blue)) {
          style = { ...withoutColor(style), colorCss: `rgb(${red},${green},${blue})` };
        }
        at += 4;
      }
    }
  }
  return style;
}

/** Any other control character stays visible, the way the terminal and the log escape them. */
function escapeControls(text: string): string {
  return text.replace(
    // oxlint-disable-next-line eslint/no-control-regex -- these are the characters it escapes
    /[\u0000-\u0008\u000a-\u001f\u007f-\u009f]/gu,
    (character) => `\\x${character.charCodeAt(0).toString(16).padStart(2, "0")}`,
  );
}

/** The span's classes, all static literals. */
export function ansiSpanClass(span: AnsiStyle): string {
  return [
    span.colorClass,
    span.bold === true ? "font-bold" : undefined,
    span.dim === true ? "opacity-60" : undefined,
    span.italic === true ? "italic" : undefined,
    span.underline === true ? "underline" : undefined,
  ]
    .filter((name) => name !== undefined)
    .join(" ");
}

/** One line's spans, and the style the next line starts with. */
export function parseAnsi(
  line: string,
  start: AnsiStyle = ANSI_RESET,
): { readonly spans: readonly AnsiSpan[]; readonly style: AnsiStyle } {
  const spans: AnsiSpan[] = [];
  // oxlint-disable-next-line eslint/no-control-regex -- an SGR escape starts with ESC
  const escape = /\x1b\[([0-9;]*)m/gu;
  let style = start;
  let from = 0;
  const push = (end: number): void => {
    if (end > from) spans.push({ ...style, text: escapeControls(line.slice(from, end)) });
  };
  for (const match of line.matchAll(escape)) {
    push(match.index);
    from = match.index + match[0].length;
    style = applyCodes(style, match[1]!.split(";").map(Number));
  }
  push(line.length);
  return { spans, style };
}
