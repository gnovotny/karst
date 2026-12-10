/**
 * The kebab-case stem of a generated module file (#1191): `my notes`, `myNotes` and `MyNotes` →
 * `my-notes`. Declarations keep their PascalCase names.
 */
const kebab = (text: string): string =>
  text
    .replace(/([a-z0-9])([A-Z])/gu, "$1 $2")
    .replace(/([A-Z])([A-Z][a-z])/gu, "$1 $2")
    .split(/[^A-Za-z0-9]+/u)
    .filter(Boolean)
    .map((part) => part.toLowerCase())
    .join("-");

/**
 * `<directory>/<kebab(label)>`, the first stem whose every `endings` path is free in `taken`,
 * numbered `-2`, `-3`, …: `my-notes`, `my-notes-2`. A path that differs from a taken one only in
 * case is taken too, since a case-insensitive file system holds only one of them.
 */
export function freeModuleStemV1(
  directory: string,
  label: string,
  endings: readonly string[],
  taken: ReadonlySet<string>,
): string {
  const name = kebab(label) || "template";
  const folded = new Set([...taken].map((path) => path.toLowerCase()));
  let base = `${directory}/${name}`;
  for (
    let suffix = 2;
    endings.some((ending) => folded.has(`${base}${ending}`.toLowerCase()));
    suffix += 1
  )
    base = `${directory}/${name}-${suffix}`;
  return base;
}
