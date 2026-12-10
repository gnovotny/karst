// The export route's codec: the command body and the per-mode probe reply.
import { describe, expect, test } from "vitest";
import {
  parseProjectExportAvailabilityV1,
  parseProjectExportCommandV1,
} from "../src/project-export-protocol";

const missing = { code: "KST_INSTALLED_PACKAGE_MISSING", message: "No release metadata." };

describe("export command", () => {
  test("is a probe, or an export with an optional database mode", () => {
    for (const command of [
      { kind: "probe" },
      { kind: "export" },
      { kind: "export", database: "sqlite" },
      { kind: "export", database: "postgres" },
    ]) {
      expect(parseProjectExportCommandV1(command)).toEqual(command);
    }
  });

  test("refuses another database, a database on a probe, and any other key", () => {
    for (const command of [
      { kind: "export", database: "mysql" },
      { kind: "export", database: "SQLite" },
      { kind: "export", database: null },
      { kind: "probe", database: "sqlite" },
      { kind: "export", extra: 1 },
      { kind: "probe", extra: 1 },
      { kind: "bogus" },
      {},
      [],
      null,
    ]) {
      expect(() => parseProjectExportCommandV1(command), JSON.stringify(command)).toThrow(
        TypeError,
      );
    }
  });
});

describe("probe reply", () => {
  const reply = {
    revision: 2,
    default: "sqlite",
    modes: {
      sqlite: { available: false, diagnostic: missing },
      postgres: { available: true },
    },
  };

  test("names the default and each mode's availability or refusal", () => {
    expect(parseProjectExportAvailabilityV1(reply)).toEqual(reply);
  });

  test("refuses another revision, default or mode set, and a malformed mode", () => {
    for (const value of [
      { ...reply, revision: 1 },
      { revision: 1, available: true },
      { ...reply, default: "mysql" },
      { ...reply, extra: 1 },
      { ...reply, modes: { sqlite: { available: true } } },
      { ...reply, modes: { ...reply.modes, mysql: { available: true } } },
      { ...reply, modes: { ...reply.modes, postgres: { available: false } } },
      { ...reply, modes: { ...reply.modes, postgres: { available: true, diagnostic: missing } } },
      {
        ...reply,
        modes: { ...reply.modes, sqlite: { available: false, diagnostic: { code: "nope" } } },
      },
    ]) {
      expect(() => parseProjectExportAvailabilityV1(value), JSON.stringify(value)).toThrow(
        TypeError,
      );
    }
  });
});
