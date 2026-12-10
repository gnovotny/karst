import { describe, expect, test } from "vitest";
import { createAccountsChannel, signOut } from "../src/panel/accounts-channel";
import { createConfigurationChannel } from "../src/panel/configuration-channel";
import { createDependencyChannel } from "../src/panel/dependency-channel";
import { createHistoryChannel } from "../src/panel/history-channel";
import { createAppStylesheetChannel } from "../src/panel/app-stylesheet-channel";
import { createFilesSourceChannel } from "../src/panel/files-source-channel";
import { createProjectionChannel } from "../src/panel/projection-channel";
import { createSecretsChannel } from "../src/panel/secrets-channel";
import { basisOf } from "./projection-fixture";

type Fetch = (url: string, init: RequestInit) => Promise<Response>;

const down: Fetch = () => Promise.reject(new TypeError("Failed to fetch"));
const malformed: Fetch = () => Promise.resolve(new Response("not json"));

/** Every Helm channel's reads and writes, as one request each over `fetch`. */
const channels = (fetch: Fetch) => {
  const options = { fetch, clientId: () => "pbc1_test" };
  const projection = createProjectionChannel(options);
  const stylesheet = createAppStylesheetChannel(options);
  const configuration = createConfigurationChannel(options);
  const secrets = createSecretsChannel(options);
  const dependencies = createDependencyChannel(options);
  const accounts = createAccountsChannel(options);
  const history = createHistoryChannel(options);
  return {
    reads: {
      graph: () => projection.graph(),
      check: () =>
        projection.check({
          basis: basisOf(1),
          operation: {
            kind: "jsx.move",
            target: "roster:src/app.tsx:s1",
            parent: "roster:src/app.tsx:s0",
            placement: { kind: "first" },
          },
        }),
      stylesheet: () => stylesheet.stylesheet(),
      configuration: () => configuration.status(),
      secrets: () => secrets.status(),
      dependencies: () => dependencies.status(),
      accounts: () => accounts.status(),
      history: () => history.send({ kind: "read_history", query: { kind: "status" } } as never),
    },
    writes: {
      projection: () => projection.write({ requestId: "r1", basis: basisOf(1), operations: [] }),
      stylesheet: () =>
        stylesheet.writeStylesheet({
          requestId: "r1",
          basis: basisOf(1),
          path: "src/app.css",
          text: "",
          title: "t",
        }),
      configurationSet: () => configuration.set("b", []),
      configurationReplace: () => configuration.replace("b", ""),
      secrets: () => secrets.set("b", []),
      dependencies: () => dependencies.run({ kind: "remove", name: "x" }),
      dependencyAnswer: () => dependencies.resolve("c1", true),
      accounts: () => accounts.revokeInvite("i1"),
      history: () =>
        history.send({ kind: "view_revision", operationId: "o1", target: {} } as never),
    },
  };
};

describe("a request without a usable answer", () => {
  test.each(Object.keys(channels(down).reads))(
    "%s: a read says so, never a lost save",
    async (name) => {
      const key = name as keyof ReturnType<typeof channels>["reads"];
      expect(await channels(down).reads[key]()).toEqual({
        kind: "unknown",
        message: "Karst did not answer: Failed to fetch",
      });
      expect(await channels(malformed).reads[key]()).toEqual({
        kind: "unknown",
        message: expect.stringMatching(/^Karst's answer could not be read: /u),
      });
    },
  );

  test.each(Object.keys(channels(down).writes))(
    "%s: a write may not have been saved",
    async (name) => {
      const key = name as keyof ReturnType<typeof channels>["writes"];
      expect(await channels(down).writes[key]()).toEqual({
        kind: "unknown",
        message: "The change may not have been saved: Failed to fetch",
      });
      expect(await channels(malformed).writes[key]()).toEqual({
        kind: "unknown",
        message: expect.stringMatching(/^The change may not have been saved: /u),
      });
    },
  );

  test("Files' reads reject with the read's message", async () => {
    const files = createFilesSourceChannel({ fetch: down, clientId: () => "pbc1_test" });
    await expect(files.list({})).rejects.toThrow("Karst did not answer: Failed to fetch");
    await expect(files.assets()).rejects.toThrow("Karst did not answer: Failed to fetch");
  });

  test("a sign-out says the session may still be open", async () => {
    expect(await signOut(down)).toEqual({
      kind: "failed",
      message: "You may still be signed in: Failed to fetch",
    });
  });
});
