/** The tree's `wrangler.jsonc` as the deploy reads it (`CloudflareWorkerConfigV1`). */
import type { CloudflareWorkerConfigV1 } from "../worker-build.js";
import { buildFault, buildUnsupported } from "./refusal.js";

const FILE = "wrangler.jsonc";

/** JSON with `//` and block comments and trailing commas, as wrangler reads it. */
export function parseJsonc(text: string): unknown {
  let out = "";
  for (let at = 0; at < text.length;) {
    const char = text[at]!;
    if (char === '"') {
      const end = /"(?:[^"\\]|\\.)*"/uy;
      end.lastIndex = at;
      const match = end.exec(text);
      if (match === null) throw new SyntaxError("an unterminated string");
      out += match[0];
      at += match[0].length;
    } else if (text.startsWith("//", at)) {
      const end = text.indexOf("\n", at);
      at = end < 0 ? text.length : end;
    } else if (text.startsWith("/*", at)) {
      const end = text.indexOf("*/", at + 2);
      if (end < 0) throw new SyntaxError("an unterminated comment");
      at = end + 2;
    } else {
      // A trailing comma: the next token past blanks and comments closes the list or object.
      if (char !== "," || !/^(?:\s|\/\/[^\n]*|\/\*[\s\S]*?\*\/)*[}\]]/u.test(text.slice(at + 1)))
        out += char;
      at += 1;
    }
  }
  return JSON.parse(out) as unknown;
}

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The exporter writes the configuration: one the build cannot read is Karst's fault. */
function invalid(detail: string): never {
  throw buildFault("cloudflare-build", `${FILE}: ${detail}`);
}

function stringField(source: Record<string, unknown>, key: string, where: string): string {
  const value = source[key];
  if (typeof value !== "string" || value === "") invalid(`${where} needs a string "${key}"`);
  return value;
}

/** Reads `wrangler.jsonc`: the fields `CloudflareWorkerConfigV1` holds, refusing what it cannot deploy. */
export function readWorkerConfig(bytes: Uint8Array): CloudflareWorkerConfigV1 {
  let parsed: unknown;
  try {
    parsed = parseJsonc(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch (error) {
    invalid(`it does not parse (${(error as Error).message})`);
  }
  if (!record(parsed)) invalid("it is not an object");
  const flags = parsed.compatibility_flags ?? [];
  if (!Array.isArray(flags) || !flags.every((flag) => typeof flag === "string"))
    invalid('"compatibility_flags" is not a list of strings');
  const d1 = parsed.d1_databases ?? [];
  if (!Array.isArray(d1)) invalid('"d1_databases" is not a list');
  const objects = parsed.durable_objects ?? { bindings: [] };
  if (!record(objects) || !Array.isArray(objects.bindings ?? []))
    invalid('"durable_objects.bindings" is not a list');
  const migrations = parsed.migrations ?? [];
  if (!Array.isArray(migrations)) invalid('"migrations" is not a list');
  return {
    name: stringField(parsed, "name", "the Worker"),
    compatibilityDate: stringField(parsed, "compatibility_date", "the Worker"),
    compatibilityFlags: flags as string[],
    d1Databases: d1.map((row: unknown) => {
      if (!record(row)) invalid('a "d1_databases" entry is not an object');
      return {
        binding: stringField(row, "binding", "a D1 database"),
        databaseName: stringField(row, "database_name", "a D1 database"),
      };
    }),
    durableObjects: ((objects.bindings ?? []) as unknown[]).map((row) => {
      if (!record(row)) invalid("a Durable Object binding is not an object");
      if (row.script_name !== undefined)
        invalid(`the Durable Object binding ${String(row.name)} names another Worker`);
      return {
        name: stringField(row, "name", "a Durable Object binding"),
        className: stringField(row, "class_name", "a Durable Object binding"),
      };
    }),
    migrations: migrations.map((row: unknown) => {
      if (!record(row)) invalid('a "migrations" entry is not an object');
      const steps = Object.keys(row).filter((key) => key !== "tag");
      const other = steps.find((key) => key !== "new_sqlite_classes");
      // A rename, a deletion or a KV-backed class is a step the deploy does not send.
      if (other !== undefined)
        throw buildUnsupported(
          FILE,
          `migration step ${other}`,
          `migration ${String(row.tag)} has a "${other}" step; only "new_sqlite_classes" deploys from Studio`,
        );
      const classes = row.new_sqlite_classes ?? [];
      if (!Array.isArray(classes) || !classes.every((name) => typeof name === "string"))
        invalid(`migration ${String(row.tag)}'s "new_sqlite_classes" is not a list of names`);
      return { tag: stringField(row, "tag", "a migration"), newSqliteClasses: classes as string[] };
    }),
  };
}
