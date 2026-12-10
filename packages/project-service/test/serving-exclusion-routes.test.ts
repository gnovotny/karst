/**
 * Which author routes wait on an in-place replay load (`serving-exclusion.ts`): every request that
 * changes the project runs shared, so while a load holds the exclusive section it reaches authoring
 * only once the load answered; reads and stops pass. The section's own ordering is
 * `replay-load.test.ts`'s; Helm's conversation commands are `gateway/helm.ts`'s.
 */
import { describe, expect, it } from "vitest";
import { PROGRAM_GENERATION_PATHS_V1 } from "@karst/browser-shell/program-protocol";
import { PROJECT_BROWSER_CLIENT_HEADER } from "@karst/browser-shell/project-browser-protocol";
import { ProjectShellAssets } from "@karst/browser-shell/project-shell-assets";
import { APP_STYLESHEET_PATHS_V1 } from "@karst/helm/app-stylesheet-protocol";
import { CONFIGURATION_COMMANDS_PATH } from "@karst/helm/configuration-protocol";
import { APPLICATION_PROJECTION_PATHS_V1 } from "@karst/helm/projection-protocol";
import { SECRETS_COMMANDS_PATH } from "@karst/helm/secrets-protocol";
import { PROGRAM_WORKSPACE_PATHS_V1 } from "@karst/helm/workspace-protocol";
import {
  DEPENDENCY_COMMANDS_PATH,
  HISTORY_PATHS,
  type AuthorRequestsV1,
} from "../src/author-routes.js";
import { createAuthoringEvents } from "../src/authoring-events.js";
import { createProjectBrowserGateway } from "../src/project-browser-service.js";
import { createServingExclusion } from "../src/serving-exclusion.js";

const origin = "http://127.0.0.1:3000";
const clientId = `pbc1_${"a".repeat(32)}` as const;
const bytes = (value: string) => new TextEncoder().encode(value);
const shell = new ProjectShellAssets({
  javascript: bytes("shell js"),
  stylesheet: bytes("shell css"),
  uiStylesheet: bytes("panel css"),
  graphJavascript: bytes("export class Graph {}"),
  highlighterJavascript: bytes("highlight js"),
  sansFontLatin: new Uint8Array([1]),
  sansFontLatinExt: new Uint8Array([2]),
  programRuntimeJavascript: bytes("program runtime js"),
});

const QUESTION = "/__karst/program/questions/q1";

/** Requests that change the project: each waits for a load. */
const CHANGING: readonly (readonly [string, unknown])[] = [
  [HISTORY_PATHS.commands, { kind: "restore_revision" }],
  [SECRETS_COMMANDS_PATH, { kind: "set" }],
  [CONFIGURATION_COMMANDS_PATH, { kind: "status" }],
  [DEPENDENCY_COMMANDS_PATH, { kind: "status" }],
  [APPLICATION_PROJECTION_PATHS_V1.write, {}],
  [APP_STYLESHEET_PATHS_V1.write, {}],
  [PROGRAM_GENERATION_PATHS_V1.generate, {}],
  [PROGRAM_GENERATION_PATHS_V1.repair, {}],
  [PROGRAM_GENERATION_PATHS_V1.helmRepair, {}],
  [PROGRAM_GENERATION_PATHS_V1.retry, {}],
  [PROGRAM_GENERATION_PATHS_V1.save, {}],
  [PROGRAM_GENERATION_PATHS_V1.release, {}],
  [PROGRAM_GENERATION_PATHS_V1.reset, {}],
  [PROGRAM_WORKSPACE_PATHS_V1.restore, {}],
  [PROGRAM_WORKSPACE_PATHS_V1.discard, {}],
  [`${QUESTION}/submit`, {}],
  [`${QUESTION}/cancel`, {}],
  [`${QUESTION}/fail`, {}],
  [`${QUESTION}/skip`, {}],
];

/** Reads, a body that does not parse, and a generation's cancel (a stop overtakes): none waits. */
const PASSING: readonly (readonly [string, unknown])[] = [
  [HISTORY_PATHS.commands, { kind: "read_history" }],
  [HISTORY_PATHS.commands, "{"],
  [SECRETS_COMMANDS_PATH, { kind: "status" }],
  [APPLICATION_PROJECTION_PATHS_V1.read, {}],
  [APPLICATION_PROJECTION_PATHS_V1.check, {}],
  [APPLICATION_PROJECTION_PATHS_V1.rebase, {}],
  [APPLICATION_PROJECTION_PATHS_V1.sourceRead, {}],
  [APP_STYLESHEET_PATHS_V1.read, {}],
  [PROGRAM_GENERATION_PATHS_V1.generation, {}],
  [PROGRAM_GENERATION_PATHS_V1.resolveName, {}],
  [PROGRAM_GENERATION_PATHS_V1.cancel, {}],
  [PROGRAM_WORKSPACE_PATHS_V1.programs, {}],
  [PROGRAM_WORKSPACE_PATHS_V1.history, {}],
  [PROGRAM_WORKSPACE_PATHS_V1.source, {}],
  [PROGRAM_WORKSPACE_PATHS_V1.view, {}],
];

function fixture() {
  const reached: string[] = [];
  const author = {
    async route({ route }: { readonly route: string }) {
      reached.push(route);
      return new Response("ok");
    },
  } as unknown as AuthorRequestsV1;
  const mutations = createServingExclusion();
  const gateway = createProjectBrowserGateway({
    events: createAuthoringEvents(() => undefined),
    browserOrigin: `${origin}/`,
    shell,
    mintClientId: () => clientId,
    authorRequests: author,
    mutations,
  });
  const ready = gateway.handle(
    new Request(`${origin}/`, {
      headers: { host: "127.0.0.1:3000", [PROJECT_BROWSER_CLIENT_HEADER]: clientId },
    }),
  );
  const post = async (path: string, body: unknown) => {
    await ready;
    return gateway.handle(
      new Request(`${origin}${path}`, {
        method: "POST",
        body: typeof body === "string" ? body : JSON.stringify(body),
        headers: {
          host: "127.0.0.1:3000",
          origin,
          [PROJECT_BROWSER_CLIENT_HEADER]: clientId,
          "content-type": "application/json",
        },
      }),
    );
  };
  /** Runs `during` while an exclusive operation (a load) holds the section. */
  const whileLoading = async (during: () => Promise<void>) => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let entered!: () => void;
    const running = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const load = mutations.exclusive(async () => {
      entered();
      await held;
    });
    await running;
    try {
      await during();
    } finally {
      release();
      await load;
    }
  };
  return { reached, post, whileLoading };
}

/** Lets a request run as far as it can without the section. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

describe("author routes during an in-place replay load", () => {
  it.each(CHANGING)("%s %j waits for the load's answer", async (path, body) => {
    const { reached, post, whileLoading } = fixture();
    let answered: Promise<Response> | undefined;
    await whileLoading(async () => {
      answered = post(path, body);
      await settle();
      expect(reached).toEqual([]);
    });
    expect((await answered!).status).toBe(200);
    expect(reached).toEqual([path]);
  });

  it.each(PASSING)("%s %j does not wait", async (path, body) => {
    const { reached, post, whileLoading } = fixture();
    await whileLoading(async () => {
      expect((await post(path, body)).status).toBe(200);
      expect(reached).toEqual([path]);
    });
  });
});
