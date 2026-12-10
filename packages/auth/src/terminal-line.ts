// What reaches the operator's terminal from this package. Library messages quote client text
// (`Invalid callbackURL: <value>`), so an unauthenticated request could otherwise repaint the screen
// or forge a line such as an admin link.

/** C0, DEL and C1 (`Cc`), plus the two Unicode line breaks. */
const LINE_BREAKING_OR_CONTROL = /[\p{Cc}\u2028\u2029]/gu;
const MAX_LINE_LENGTH = 500;

/** One line, short, with no control character. */
export function terminalLine(text: string): string {
  return text.slice(0, MAX_LINE_LENGTH).replace(LINE_BREAKING_OR_CONTROL, "");
}
