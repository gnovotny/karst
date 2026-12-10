import { describe, expect, it } from "vitest";

import { normalizeProjectModules } from "@karst/nf-transform";

import {
  CLIENT_AMBIGUOUS_ENTRY_CODE,
  CLIENT_INVALID_DEFAULT_ENTRY_CODE,
  ClientAmbiguousClientEntryError,
  ClientInvalidDefaultClientEntryError,
  resolveClientEntry,
} from "../src";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

const VEHICLE = { catalogRecords: NO_CATALOG_RECORDS_V1, admitsVehicleSpecifier: () => true };

async function project(files: ReadonlyArray<{ readonly path: string; readonly source: string }>) {
  return normalizeProjectModules([...files], VEHICLE);
}

const view = (name: string, prefix = ""): string =>
  `${prefix}function ${name}() { return <div>${name}</div>; }`;

describe("default-first client entry resolver", () => {
  it("rung 1 selects the preferred module default", async () => {
    const result = resolveClientEntry(
      await project([
        { path: "app/main.tsx", source: view("Main", "export default ") },
        { path: "app/other.tsx", source: view("Other", "export default ") },
      ]),
      undefined,
      undefined,
    );
    expect(result).toEqual({ slot: "app/main.tsx#Main", rung: 1 });
  });

  it("rung 1 accepts the starter src/App.tsx default with its CSS import", async () => {
    const result = resolveClientEntry(
      await project([
        {
          path: "src/App.tsx",
          source:
            'import "./App.css";\nexport default function App() { return <main>Hello, world!</main>; }\n',
        },
      ]),
      "src/App.tsx",
      undefined,
    );
    expect(result).toEqual({ slot: "src/App.tsx#App", rung: 1 });
  });

  it("rung 2 selects exported App in the preferred module", async () => {
    const result = resolveClientEntry(
      await project([
        { path: "app/main.tsx", source: `${view("Other", "export ")}\n${view("App", "export ")}` },
      ]),
      undefined,
      undefined,
    );
    expect(result).toEqual({ slot: "app/main.tsx#App", rung: 2 });
  });

  it("rung 3 selects the unique preferred exported component", async () => {
    const result = resolveClientEntry(
      await project([
        { path: "app/main.tsx", source: `${view("Home", "export ")}\n${view("Private")}` },
      ]),
      undefined,
      undefined,
    );
    expect(result).toEqual({ slot: "app/main.tsx#Home", rung: 3 });
  });

  it("rung 4 selects the unique preferred component", async () => {
    const result = resolveClientEntry(
      await project([
        { path: "app/main.tsx", source: view("Local") },
        { path: "app/other.tsx", source: view("Exported", "export ") },
      ]),
      undefined,
      undefined,
    );
    expect(result).toEqual({ slot: "app/main.tsx#Local", rung: 4 });
  });

  it("rung 5 selects the unique project exported component", async () => {
    const result = resolveClientEntry(
      await project([
        { path: "app/home.tsx", source: view("Home", "export ") },
        { path: "app/other.tsx", source: view("Private") },
      ]),
      undefined,
      undefined,
    );
    expect(result).toEqual({ slot: "app/home.tsx#Home", rung: 5 });
  });

  it("rung 6 preserves the sole unexported-component fallback", async () => {
    const result = resolveClientEntry(
      await project([{ path: "app/home.tsx", source: view("Home") }]),
      undefined,
      undefined,
    );
    expect(result).toEqual({ slot: "app/home.tsx#Home", rung: 6 });
  });

  it("a default outside the entry module is an ordinary export, never the entry", async () => {
    const result = resolveClientEntry(
      await project([
        {
          path: "src/App.tsx",
          source:
            'import Settings from "./Settings";\nexport function App() { return <main><Settings /></main>; }\n',
        },
        { path: "src/Settings.tsx", source: view("Settings", "export default ") },
      ]),
      "src/App.tsx",
      undefined,
    );
    expect(result).toEqual({ slot: "src/App.tsx#App", rung: 2 });
  });

  it("the configured entry module's default decides over another module's default", async () => {
    const files = await project([
      { path: "src/App.tsx", source: view("App", "export default ") },
      { path: "src/Shell.tsx", source: view("Shell", "export default ") },
    ]);
    expect(resolveClientEntry(files, "src/App.tsx", undefined)).toEqual({
      slot: "src/App.tsx#App",
      rung: 1,
    });
    expect(resolveClientEntry(files, "src/Shell.tsx", undefined)).toEqual({
      slot: "src/Shell.tsx#Shell",
      rung: 1,
    });
  });

  it("refuses ambiguity at a rung instead of falling through", async () => {
    const candidate = await project([
      { path: "app/main.tsx", source: `${view("One", "export ")}\n${view("Two", "export ")}` },
    ]);
    expect(() => resolveClientEntry(candidate, undefined, undefined)).toThrowError(
      ClientAmbiguousClientEntryError,
    );
    try {
      resolveClientEntry(candidate, undefined, undefined);
    } catch (error) {
      expect(error).toMatchObject({
        code: CLIENT_AMBIGUOUS_ENTRY_CODE,
        repair: { params: { rung: 3, entryModule: "app/main.tsx" } },
        message: expect.stringContaining("export the entry component as default from app/main.tsx"),
      });
    }
  });

  it("refuses an explicit non-component default at its rung", async () => {
    const candidate = await project([
      { path: "app/main.tsx", source: "export default function helper() { return 1; }" },
      { path: "app/view.tsx", source: view("View", "export ") },
    ]);
    expect(() => resolveClientEntry(candidate, undefined, undefined)).toThrowError(
      ClientInvalidDefaultClientEntryError,
    );
    try {
      resolveClientEntry(candidate, undefined, undefined);
    } catch (error) {
      expect(error).toMatchObject({
        code: CLIENT_INVALID_DEFAULT_ENTRY_CODE,
        repair: { params: { rung: 1 } },
      });
    }
  });

  it("with file pages skips the route directory's page defaults", async () => {
    const files = await project([
      { path: "src/App.tsx", source: view("App", "export default ") },
      { path: "src/routes/index.tsx", source: view("Home", "export default ") },
      { path: "src/routes/about.tsx", source: view("About", "export default ") },
    ]);
    expect(() => resolveClientEntry(files, "app/main.tsx", undefined)).toThrow(
      ClientAmbiguousClientEntryError,
    );
    expect(() =>
      resolveClientEntry(files, "app/main.tsx", { directory: "src/routes", pages: "explicit" }),
    ).toThrow(ClientAmbiguousClientEntryError);
    expect(
      resolveClientEntry(files, "app/main.tsx", { directory: "src/routes", pages: "files" }).slot,
    ).toBe("src/App.tsx#App");
  });
});
