// The auth gate: its table against every route constant, every `/__karst` literal in source and
// every path matcher in dispatch, and each caller against each row through the gateway, where a refused route's port is never
// fetched. A served release's page load and published source maps are in
// `project-browser-service.test.ts`.
import { createAuthoringGateway } from "./helpers/author-gateway.js";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { UI_BOOTSTRAP_PATHS_V1 } from "@karst/app-host/ui-bootstrap-protocol";
import { UI_DELIVERY_HOST_PATHS_V1 } from "@karst/app-host/ui-delivery-host-protocol";
import { QUERY_BINDING_CLOSE_PATH_V1 } from "@karst/app-host/user-assertion-protocol";
import { REPLAY_INVOKE_PATH_V1 } from "@karst/app-host/replay-invoke-protocol";
import { openProjectAuth, type PlatformRole, type ProjectAuth } from "@karst/auth";
import { PREVIEW_PATH_V1, PREVIEW_STYLE_PATH_V1 } from "@karst/browser-shell/preview-protocol";
import {
  PROGRAM_GENERATION_PATHS_V1,
  PROGRAM_PATHS_V1,
} from "@karst/browser-shell/program-protocol";
import {
  PROJECT_BOOTSTRAP_RECOVERY_PATH,
  PROJECT_RELOAD_TARGET_CANCEL_PATH,
  PROJECT_RELOAD_TARGET_PATH,
  PROJECT_USER_TAG_PATH,
} from "@karst/browser-shell/project-bootstrap-protocol";
import {
  INTERPRETED_SUCCESSOR_PATH_V1,
  PROJECT_BROWSER_ATTACHMENT_STATUS_PATH,
  PROJECT_BROWSER_DIAGNOSTIC_PATH,
  PROJECT_BROWSER_PAGE_EVENTS_PATH,
  PROJECT_BROWSER_PATHS_V1,
} from "@karst/browser-shell/project-browser-protocol";
import { ProjectShellAssets } from "@karst/browser-shell/project-shell-assets";
import { PROJECT_UI_DELIVERY_PATHS_V1 } from "@karst/browser-shell/project-ui-delivery-protocol";
import { STREAM_MUX_CONTROL_PATH, STREAM_MUX_PATH } from "@karst/browser-shell/stream-mux-protocol";
import {
  CONVERSATION_PATHS_V1,
  conversationCommandsPathV1,
  conversationFilePathV1,
} from "@karst/chat/protocol";
import { GENERATION_STATUS_PATH } from "@karst/chat/run-status";
import {
  SETTINGS_COMMANDS_PATH,
  SETTINGS_LAUNCH_PATH,
  SETTINGS_LOGIN_ANSWER_PATH,
  SETTINGS_LOGIN_PATH,
  SETTINGS_PATH,
} from "@karst/chat/settings-protocol";
import { ACCOUNTS_COMMANDS_PATH } from "@karst/helm/accounts-protocol";
import { CONFIGURATION_COMMANDS_PATH } from "@karst/helm/configuration-protocol";
import { PROJECT_DEPLOY_PATH } from "@karst/helm/project-deploy-protocol";
import { PROJECT_EXPORT_PATH } from "@karst/helm/project-export-protocol";
import { PROJECT_LOGS_PATH } from "@karst/helm/project-logs-protocol";
import { PROJECT_RESOURCES_PATH } from "@karst/helm/project-resources-protocol";
import { PROJECT_REPLAY_PATH } from "@karst/chat/replay";
import { PROJECT_STATUS_PATH } from "@karst/helm/project-protocol";
import { PROJECT_RESET_PATH, PROJECT_RESTART_PATH } from "@karst/helm/project-protocol";
import { APPLICATION_PROJECTION_PATHS_V1 } from "@karst/helm/projection-protocol";
import { APP_STYLESHEET_PATHS_V1 } from "@karst/helm/app-stylesheet-protocol";
import { SECRETS_COMMANDS_PATH } from "@karst/helm/secrets-protocol";
import {
  PROGRAM_WORKSPACE_GENERATION_PATHS_V1,
  PROGRAM_WORKSPACE_PATHS_V1,
} from "@karst/helm/workspace-protocol";
import { describe, expect, it, vi } from "vitest";
import { carrierFrames } from "./stream-mux-frames.js";

import { DEPENDENCY_COMMANDS_PATH, HISTORY_PATHS, isAuthorRoute } from "../src/author-routes.js";
import { type ProjectGatewayAuth } from "../src/project-browser-service.js";
import { createServedRelease } from "../src/served-release.js";
import { createAuthoringEvents } from "../src/authoring-events.js";
import {
  classifyRoute,
  routeRefusal,
  UNCLASSIFIED_ROUTE,
  type RouteRequirement,
} from "../src/project-route-gate.js";

const ORIGIN = "http://127.0.0.1:4310";
const COMMANDS = conversationCommandsPathV1("conversation-1");
const ATTACHMENT = conversationFilePathV1("conversation-1", "0123456789ab");

/** The witness: written out, so a table change has to change this too. */
const REQUIRES: Readonly<Record<RouteRequirement, readonly string[]>> = {
  none: [
    "/__karst/project/events",
    "/__karst/project/snapshot",
    "/__karst/project/client-state",
    "/__karst/project/render-report",
    "/__karst/project/diagnostics",
    "/__karst/project/page-events",
    "/__karst/project/bootstrap-recovery",
    "/__karst/project/reload-target",
    "/__karst/project/reload-target/cancel",
    "/__karst/interpreted/successor",
    "/__karst/ui/frames",
    "/__karst/ui/settle",
    "/__karst/ui/recover",
    "/__karst/ui/retire",
    "/__karst/ui/discard-promotion",
    "/__karst/ui/navigate",
    "/__karst/ui/route-receipt",
    "/__karst/program/open",
    "/__karst/program/open-revision",
    "/__karst/program/call",
    "/__karst/program/release",
    "/__karst/program/status",
    "/__karst/program/rebind",
    "/__karst/program/update",
    "/__karst/program/updated",
    "/__karst/program/stream",
    "/__karst/program/styles",
    "/__karst/program/resolve-name",
    "/__karst/program/generation",
    // No exported constant.
    "/__karst/project/shell/javascript/b3:0",
    "/__karst/style/sci2_b3:0/0",
    "/__karst/stylesheet/0",
    "/__karst/mux",
    "/__karst/mux/control",
    "/__karst/sign-in",
    "/__karst/auth/get-session",
    PROJECT_USER_TAG_PATH,
    "/_server",
    "/_server/function-id",
    "/_server/query-refresh",
    "/storage",
    "/storage/blob",
    "/assets/client-revision.json",
    "/m/b3-0.js",
    "/m/b3-0.json",
    "/",
    "/a/page",
    "/api/items/7",
    "/logo.png",
    // Serves the document: `isPageNavigation` claims only paths under `/__karst/`.
    "/__karst",
  ],
  authenticated: [
    "/__karst/project/attachment-status",
    "/__karst/program/generate",
    "/__karst/program/cancel",
    "/__karst/program/repair",
    "/__karst/program/retry",
    "/__karst/program/save",
    "/__karst/program/release-program",
    "/__karst/program/reset",
    "/__karst/program/questions/q1/submit",
    "/__karst/program/questions/q1/cancel",
    "/__karst/program/questions/q1/fail",
    "/__karst/program/questions/q1/skip",
    "/__karst/conversations",
    "/__karst/conversations/events",
    "/__karst/conversations/subscriptions",
    COMMANDS,
    ATTACHMENT,
  ],
  author: [
    "/__karst/program/helm-repair",
    "/__karst/program/programs",
    "/__karst/program/history",
    "/__karst/program/source",
    "/__karst/program/restore",
    "/__karst/program/discard",
    "/__karst/program/view",
    "/__karst/settings",
    "/__karst/settings/launch",
    "/__karst/settings/commands",
    "/__karst/settings/login",
    "/__karst/settings/login/answer",
    "/__karst/history/commands",
    "/__karst/dependencies/commands",
    "/__karst/configuration/commands",
    "/__karst/preview",
    "/__karst/preview/style",
    "/__karst/project/logs",
    "/__karst/project/resources",
    "/__karst/project/replay",
    "/__karst/project/status",
    "/__karst/application/read",
    "/__karst/application/graph",
    "/__karst/application/write",
    "/__karst/application/rebase",
    "/__karst/application/element",
    "/__karst/application/catalog",
    "/__karst/application/check",
    "/__karst/application/stylesheet",
    "/__karst/application/stylesheet/write",
    "/__karst/application/source/list",
    "/__karst/application/source/read",
    "/__karst/application/source/assets",
    "/__karst/application/source/asset",
    "/m/debug/p-./b3-0.map",
    "/m/debug/p-./sources/b3-0/src/App.tsx",
  ],
  admin: [
    "/__karst/secrets/commands",
    "/__karst/project/restart",
    "/__karst/project/reset",
    "/__karst/project/export",
    "/__karst/project/deploy",
    "/__karst/accounts/commands",
  ],
};
const ROUTES = (Object.keys(REQUIRES) as RouteRequirement[]).flatMap((requires) =>
  REQUIRES[requires].map((path) => ({ path, requires })),
);

/** Every exported path constant, under the name dispatch compares it by. */
const WALKED_CONSTANTS: Readonly<Record<string, readonly string[]>> = {
  PROJECT_BROWSER_PATHS_V1: Object.values(PROJECT_BROWSER_PATHS_V1),
  PROJECT_BROWSER_DIAGNOSTIC_PATH: [PROJECT_BROWSER_DIAGNOSTIC_PATH],
  PROJECT_BROWSER_PAGE_EVENTS_PATH: [PROJECT_BROWSER_PAGE_EVENTS_PATH],
  PROJECT_BROWSER_ATTACHMENT_STATUS_PATH: [PROJECT_BROWSER_ATTACHMENT_STATUS_PATH],
  PROJECT_BOOTSTRAP_RECOVERY_PATH: [PROJECT_BOOTSTRAP_RECOVERY_PATH],
  PROJECT_RELOAD_TARGET_PATH: [PROJECT_RELOAD_TARGET_PATH],
  PROJECT_RELOAD_TARGET_CANCEL_PATH: [PROJECT_RELOAD_TARGET_CANCEL_PATH],
  PROJECT_USER_TAG_PATH: [PROJECT_USER_TAG_PATH],
  INTERPRETED_SUCCESSOR_PATH_V1: [INTERPRETED_SUCCESSOR_PATH_V1],
  PROJECT_UI_DELIVERY_PATHS_V1: Object.values(PROJECT_UI_DELIVERY_PATHS_V1),
  PROGRAM_PATHS_V1: Object.values(PROGRAM_PATHS_V1),
  PROGRAM_GENERATION_PATHS_V1: Object.values(PROGRAM_GENERATION_PATHS_V1),
  GENERATION_STATUS_PATH: [GENERATION_STATUS_PATH],
  PROGRAM_WORKSPACE_PATHS_V1: Object.values(PROGRAM_WORKSPACE_PATHS_V1),
  PROGRAM_WORKSPACE_GENERATION_PATHS_V1: Object.values(PROGRAM_WORKSPACE_GENERATION_PATHS_V1),
  CONVERSATION_PATHS_V1: Object.values(CONVERSATION_PATHS_V1),
  conversationCommandsPathV1: [COMMANDS],
  SETTINGS_PATH: [SETTINGS_PATH],
  SETTINGS_LAUNCH_PATH: [SETTINGS_LAUNCH_PATH],
  SETTINGS_COMMANDS_PATH: [SETTINGS_COMMANDS_PATH],
  SETTINGS_LOGIN_PATH: [SETTINGS_LOGIN_PATH],
  SETTINGS_LOGIN_ANSWER_PATH: [SETTINGS_LOGIN_ANSWER_PATH],
  HISTORY_PATHS: Object.values(HISTORY_PATHS),
  DEPENDENCY_COMMANDS_PATH: [DEPENDENCY_COMMANDS_PATH],
  CONFIGURATION_COMMANDS_PATH: [CONFIGURATION_COMMANDS_PATH],
  SECRETS_COMMANDS_PATH: [SECRETS_COMMANDS_PATH],
  PROJECT_RESTART_PATH: [PROJECT_RESTART_PATH],
  PROJECT_RESET_PATH: [PROJECT_RESET_PATH],
  PROJECT_EXPORT_PATH: [PROJECT_EXPORT_PATH],
  PROJECT_DEPLOY_PATH: [PROJECT_DEPLOY_PATH],
  PROJECT_LOGS_PATH: [PROJECT_LOGS_PATH],
  PROJECT_RESOURCES_PATH: [PROJECT_RESOURCES_PATH],
  PROJECT_REPLAY_PATH: [PROJECT_REPLAY_PATH],
  PROJECT_STATUS_PATH: [PROJECT_STATUS_PATH],
  ACCOUNTS_COMMANDS_PATH: [ACCOUNTS_COMMANDS_PATH],
  PREVIEW_PATH_V1: [PREVIEW_PATH_V1],
  PREVIEW_STYLE_PATH_V1: [PREVIEW_STYLE_PATH_V1],
  APPLICATION_PROJECTION_PATHS_V1: Object.values(APPLICATION_PROJECTION_PATHS_V1),
  APP_STYLESHEET_PATHS_V1: Object.values(APP_STYLESHEET_PATHS_V1),
  STREAM_MUX_PATH: [STREAM_MUX_PATH],
  STREAM_MUX_CONTROL_PATH: [STREAM_MUX_CONTROL_PATH],
};

/**
 * Each way dispatch reads a path that no walked constant names, with a route of the row it serves,
 * from the witness above. Null: it serves no route of its own (it forwards, or refuses).
 */
const DISPATCH_MATCHERS: Readonly<Record<string, string | null>> = {
  '"/"': "/",
  '"/__karst/sign-in"': "/__karst/sign-in",
  '"/_server/query-refresh"': "/_server/query-refresh",
  '"/storage"': "/storage",
  'pathname.startsWith("/__karst/auth/")': "/__karst/auth/get-session",
  'pathname.startsWith("/__karst/program/questions/")': "/__karst/program/questions/q1/submit",
  'pathname.startsWith("/_server/")': "/_server/function-id",
  'pathname.startsWith("/m/")': "/m/b3-0.js",
  'pathname.startsWith("/m/debug/")': "/m/debug/p-./b3-0.map",
  'pathname.startsWith("/storage/")': "/storage/blob",
  "auth.accountsRoute?.path": "/__karst/accounts/commands",
  "release.stylesheet.path": "/__karst/stylesheet/0",
  "release.styleIndex?.path": "/assets/client-revision.json",
  "candidate.servedPath": "/m/b3-0.js",
  "file.servedPath": "/m/b3-0.js",
  "core.author.program": "/m/b3-0.js",
  "core.applicationPreviewInterpreted.libraryModules.get": "/m/b3-0.js",
  "core.shell.readPanelModule": "/m/b3-0.js",
  "replacedPanelModules.get": "/m/b3-0.js",
  isServablePublicationFile: "/m/b3-0.js",
  "core.shell.read": "/__karst/project/shell/javascript/b3:0",
  "replacedShellAssets.get": "/__karst/project/shell/javascript/b3:0",
  "UI_DELIVERY_USER_BOUND_PATHS.has": "/__karst/ui/frames",
  isProjectApplicationPathname: "/_server",
  isServerFunctionPathname: "/_server/function-id",
  isServerFunctionCallPathname: "/_server/function-id",
  serverFunctionIdFromPathname: "/_server/function-id",
  isProjectStoragePathname: "/storage/blob",
  isProjectLoginPathname: "/__karst/sign-in",
  isProgramPathV1: "/__karst/program/open",
  isAuthorRoute: "/__karst/history/commands",
  isProgramGenerationPathV1: "/__karst/program/generate",
  isProgramWorkspacePathV1: "/__karst/program/programs",
  isApplicationProjectionPathV1: "/__karst/application/read",
  isAppStylesheetPathV1: "/__karst/application/stylesheet",
  parseConversationCommandsPathV1: COMMANDS,
  parseConversationAttachmentPathV1: ATTACHMENT,
  isProjectDebugArtifactPath: "/m/debug/p-./b3-0.map",
  isPageNavigation: "/a/page",
  isHttpEntryPathname: "/api/items/7",
  httpEntryRequestBodyLimit: "/api/items/7",
  matcher: "/api/items/7",
  servesPublicAsset: "/logo.png",
  "paths.has": "/logo.png",
  // Refused at the top of `handle`, for every caller.
  QUERY_BINDING_CLOSE_PATH_V1: null,
  REPLAY_INVOKE_PATH_V1: null,
  isUiBootstrapPathname: null,
  isUiDeliveryHostPathname: null,
  // `isPageNavigation`: no path under `/__karst/` is a page navigation.
  'pathname.startsWith("/__karst/") || pathname.startsWith("/_server/")) return false;': null,
  // A retained debug file's media type.
  'pathname.split("/").length === 5 ? "application/json" : "text/plain; charset=utf-8",': null,
  // `isHttpEntryPathname`: a trailing slash does not reach a reserved path.
  'pathname.replace(/\\/+$/u, ""));': null,
  // The questions route's own id and action, under the prefix above.
  "/^\\/__karst\\/program\\/questions\\/([^/]+)\\/(submit|cancel|fail|skip)$/": null,
  // The one read of the request's path, and a reservation compared against it.
  "pathname = url.pathname": null,
  // A route module narrowing the request's path under the guard that dispatched it.
  "pathname = rq.pathname": null,
  "reserved.url.pathname": null,
  // Each decides how a page navigation or a user is handled, on a path a row above already names.
  isReservedHostPath: null,
  carriesUserAtPath: null,
  "auth.routeGate.classifyRoute": null,
  // Forwards a path its caller matched.
  handleProgram: null,
  // Names the refused server call it answers, on a path the application row already names.
  authoringStoppedCall: null,
  handleHelmSettings: null,
  // Whether an author request runs shared with an in-place replay load, on paths the rows above name.
  changesProject: null,
  "CHANGING_ROUTES.has": null,
};

/**
 * Each way `source` reads the request's path, as `pathname`, `url.pathname` or a route module's
 * `rq.pathname`: a compared value, a `case`, a method, a call or a new name. `startsWith` and
 * `endsWith` key on their literal, which names every site; any other method, and the prefix no row
 * ends in, key on the whole site.
 */
function dispatchMatchers(source: string): ReadonlySet<string> {
  const found = new Set<string>();
  const compared = (value: string) =>
    found.add(/^[A-Z]/u.test(value) ? value.split(".")[0]! : value);
  for (const [, right] of source.matchAll(
    /(?<![\w.])(?:(?:url|rq)\.)?pathname\s*[!=]==\s*("[^"]*"|[\w.?]+)/gu,
  )) {
    compared(right!);
  }
  for (const [, left] of source.matchAll(
    /("[^"]*"|[\w.?]+)\s*[!=]==\s*(?:(?:url|rq)\.)?pathname\b/gu,
  )) {
    found.add(left!);
  }
  for (const [, value] of source.matchAll(/\bcase\s+("\/[^"]*"|[A-Z][A-Z0-9_]*(?:\.\w+)?)\s*:/gu)) {
    compared(value!);
  }
  if (/\bswitch\s*\(\s*(?:(?:url|rq)\.)?pathname\b/u.test(source)) found.add("switch (pathname)");
  for (const [alias] of source.matchAll(
    /[\w.]+\s*=\s*(?:(?:url|rq)\.)?pathname\b(?!\.|\s*[!=]==)/gu,
  )) {
    found.add(alias);
  }
  for (const [site, method, literal] of source.matchAll(
    /(?<![\w.])(?:(?:url|rq)\.)?pathname\.(\w+)\(("[^"]*")?[^\n]*/gu,
  )) {
    const byLiteral = /^(?:starts|ends)With$/u.test(method!) && literal !== '"/__karst/"';
    found.add(byLiteral ? `pathname.${method!}(${literal ?? ""})` : site.trim());
  }
  const regularExpressionCall =
    /(\/(?:\[[^\]\n]*\]|[^/\\\n[]|\\.)+\/\w*)\.(?:exec|test)\(\s*(?:(?:url|rq)\.)?pathname\b/gu;
  for (const [, pattern] of source.matchAll(regularExpressionCall)) found.add(pattern!);
  for (const [, name] of source
    .replaceAll(regularExpressionCall, "")
    .matchAll(/([\w.?]+)\(\s*(?:[^()]*,\s*)?(?:(?:url|rq)\.)?pathname\b(?!\.)/gu)) {
    found.add(name!.replaceAll("?", "").replace(/^\.|\.$/gu, ""));
  }
  return found;
}
const unwitnessedMatchers = (source: string): readonly string[] =>
  [...dispatchMatchers(source)].filter(
    (matcher) => !(matcher in WALKED_CONSTANTS) && !(matcher in DISPATCH_MATCHERS),
  );

describe("the route table", () => {
  it("has a row for every exported path constant, and the witness names each", () => {
    const constants = Object.values(WALKED_CONSTANTS).flat();
    expect(constants.length).toBeGreaterThan(50);
    const witnessed = new Map(ROUTES.map(({ path, requires }) => [path, requires]));
    for (const path of constants) {
      const row = classifyRoute(path);
      expect([path, row.name === UNCLASSIFIED_ROUTE.name]).toEqual([path, false]);
      expect([path, witnessed.get(path)]).toEqual([path, row.requires]);
    }
  });

  it("has a witness for every way dispatch reads a path", () => {
    // The gateway's `handle` and every route module it dispatches to.
    const directory = fileURLToPath(new URL("../src/", import.meta.url));
    const gateway = [
      "project-browser-service.ts",
      ...readdirSync(join(directory, "gateway"))
        .filter((entry) => entry.endsWith(".ts"))
        .map((entry) => join("gateway", entry)),
    ];
    expect(gateway.length).toBeGreaterThan(1);
    const source = gateway.map((entry) => readFileSync(join(directory, entry), "utf8")).join("\n");
    expect(dispatchMatchers(source).size).toBeGreaterThan(50);
    expect(unwitnessedMatchers(source)).toEqual([]);
    const witnessed = new Set(ROUTES.map(({ path }) => path));
    for (const sample of Object.values(DISPATCH_MATCHERS)) {
      if (sample !== null) expect([sample, witnessed.has(sample)]).toEqual([sample, true]);
    }
  });

  // These read as `none` in the table, so only the sweep stops them landing unclassified.
  it.each([
    ["a module path", 'pathname === "/m/x"', '"/m/x"'],
    ["an asset path", 'pathname === "/assets/x"', '"/assets/x"'],
    ["a path under a weaker prefix", 'pathname === "/__karst/style/x"', '"/__karst/style/x"'],
    ["a new top-level path", 'pathname === "/x"', '"/x"'],
    ["a new prefix", 'pathname.startsWith("/m/x/")', 'pathname.startsWith("/m/x/")'],
    ["a reversed comparison", '"/x" === pathname', '"/x"'],
    ["a new constant", "pathname === NEW_ROUTE_PATH", "NEW_ROUTE_PATH"],
    ["a new predicate", "isNewRoute(pathname)", "isNewRoute"],
    ["a new predicate with a later argument", "isNewRoute(request, pathname)", "isNewRoute"],
  ])("fails until %s is classified", (_name, source, matcher) => {
    expect(unwitnessedMatchers(`if (${source}) return;`)).toEqual([matcher]);
  });

  it.each<readonly [string, string, readonly string[]]>([
    ["a wrapped first argument", "isNewRoute(\n  pathname,\n  request,\n);", ["isNewRoute"]],
    ["a wrapped later argument", "isNewRoute(\n  request,\n  pathname,\n);", ["isNewRoute"]],
    ["a comparison on url", 'url.pathname === "/x";', ['"/x"']],
    ["a reversed comparison on url", '"/x" === url.pathname;', ['"/x"']],
    ["a prefix on url", 'url.pathname.startsWith("/x/");', ['pathname.startsWith("/x/")']],
    ["a predicate on url", "isNewRoute(url.pathname);", ["isNewRoute"]],
    ["a switch", 'switch (pathname) { case "/x": return; }', ["switch (pathname)", '"/x"']],
    ["a switch on url", "switch (url.pathname) { }", ["switch (pathname)"]],
    ["a case on a new constant", "case NEW_ROUTE_PATH:", ["NEW_ROUTE_PATH"]],
    ["an alias", "const p = pathname;", ["p = pathname"]],
    ["an alias of url", "const p = url.pathname;", ["p = url.pathname"]],
    ["a comparison on a route request", 'rq.pathname === "/x";', ['"/x"']],
    [
      "a prefix on a route request",
      'rq.pathname.startsWith("/x/");',
      ['pathname.startsWith("/x/")'],
    ],
    ["a predicate on a route request", "isNewRoute(rq.pathname);", ["isNewRoute"]],
    ["an alias of a route request", "const p = rq.pathname;", ["p = rq.pathname"]],
    ["a regular expression", "/^\\/x\\/$/u.exec(pathname);", ["/^\\/x\\/$/u"]],
    ["a regular expression test", "/^\\/x$/.test(\n  pathname,\n);", ["/^\\/x$/"]],
    ["another split", 'pathname.split("/")[1];', ['pathname.split("/")[1];']],
    ["another replace", 'pathname.replace(/x/u, "");', ['pathname.replace(/x/u, "");']],
    [
      "another /__karst/ test",
      'pathname.startsWith("/__karst/");',
      ['pathname.startsWith("/__karst/");'],
    ],
  ])("fails until %s is classified, whatever its shape", (_name, source, matchers) => {
    expect(new Set(unwitnessedMatchers(source))).toEqual(new Set(matchers));
  });

  it("leaves other switches and non-path cases alone", () => {
    expect(unwitnessedMatchers('switch (event.kind) { case "ready": return; }')).toEqual([]);
  });

  it("agrees with the witness on routes that have no constant", () => {
    for (const { path, requires } of ROUTES) {
      expect([path, classifyRoute(path).requires]).toEqual([path, requires]);
    }
  });

  it("has a row for every /__karst path written in package source", () => {
    // Admin by the default, on purpose: none answers a browser with anything but a refusal.
    const NOT_BROWSER_ROUTES = new Set([
      // Prefix tests in dispatch, and the base of a row's prefix; no route answers at either.
      "/__karst/",
      "/__karst/auth",
      // Bearer-only host routes that `handle` refuses at the top.
      "/__karst/query-bindings/close",
      "/__karst/replay/invoke",
      // A module id inside the host worker, not a URL.
      "/__karst/worker-bootstrap.mjs",
    ]);
    const NOT_BROWSER_PREFIXES = [
      // Bearer-only host routes: `handle` refuses the first at the top and never forwards the second.
      "/__karst/ui-delivery/",
      "/__karst/program-server/",
      // Publication storage that `isServablePublicationFile` never serves.
      "/__karst/internal/",
      "/__karst/checkpoint/",
    ];
    const packages = fileURLToPath(new URL("../../", import.meta.url));
    const sourceFiles = (directory: string): string[] =>
      readdirSync(directory).flatMap((entry) => {
        const path = join(directory, entry);
        if (statSync(path).isDirectory()) return sourceFiles(path);
        return /\.tsx?$/u.test(entry) && !entry.endsWith(".d.ts") ? [path] : [];
      });
    const found = new Set<string>();
    for (const name of readdirSync(packages)) {
      const source = join(packages, name, "src");
      if (!statSync(join(packages, name)).isDirectory()) continue;
      let files: string[];
      try {
        files = sourceFiles(source);
      } catch {
        continue;
      }
      for (const file of files) {
        // A closing quote or `${` keeps out prose such as `/__karst/project/{restart,reset}`.
        const literal = /["'`](\/__karst\/[\w./-]*)(?:["'`]|\$\{)/gu;
        for (const match of readFileSync(file, "utf8").matchAll(literal)) found.add(match[1]!);
      }
    }
    expect(found.size).toBeGreaterThan(50);
    const unclassified = [...found].filter(
      (path) =>
        classifyRoute(path).name === UNCLASSIFIED_ROUTE.name &&
        !NOT_BROWSER_ROUTES.has(path) &&
        !NOT_BROWSER_PREFIXES.some((prefix) => path.startsWith(prefix)),
    );
    expect(unclassified).toEqual([]);
  });

  it("requires admin of an unclassified /__karst path", () => {
    for (const path of [
      "/__karst/a-route-nobody-classified",
      "/__karst/",
      "/__karst/internal/server/http-entries.json",
      "/__karst/internal/program-style-epoch.json",
      "/__karst/checkpoint/0.json",
    ]) {
      expect([path, classifyRoute(path)]).toEqual([path, UNCLASSIFIED_ROUTE]);
      expect(UNCLASSIFIED_ROUTE.requires).toBe("admin");
    }
  });

  it("takes the stronger row where two prefixes cover a path", () => {
    expect(classifyRoute("/m/debug/p-./b3-0.map").requires).toBe("author");
    expect(classifyRoute("/m/debug//x").requires).toBe("author");
    expect(classifyRoute("/m/debugged.js").requires).toBe("none");
  });
});

describe("routeRefusal", () => {
  it("orders signed-out, then no role, author and admin", async () => {
    const callers = [null, { role: null }, { role: "author" }, { role: "admin" }] as const;
    const ranks = ["signed-out", "authenticated", "author", "admin"];
    for (const required of ["authenticated", "author", "admin"] as const) {
      for (const [rank, caller] of callers.entries()) {
        const refused = routeRefusal(required, caller);
        if (caller === null) {
          expect(refused?.status).toBe(401);
          expect(await refused?.json()).toMatchObject({ code: "KST_SIGN_IN_REQUIRED" });
        } else if (rank < ranks.indexOf(required)) {
          expect(refused?.status).toBe(403);
          expect(refused?.headers.get("cache-control")).toBe("no-store");
          expect(await refused?.json()).toEqual({
            code: "KST_ROLE_REQUIRED",
            fault: "user",
            message: `This route needs the ${required} role.`,
            repair: { id: "request-platform-role", params: { role: required } },
          });
        } else {
          expect(refused).toBeUndefined();
        }
      }
    }
  });
});

const bytes = (name: string) => new TextEncoder().encode(`/* ${name} */`);
const shell = new ProjectShellAssets({
  javascript: bytes("javascript"),
  stylesheet: bytes("stylesheet"),
  uiStylesheet: bytes("uiStylesheet"),
  graphJavascript: bytes("export class Graph {}"),
  highlighterJavascript: bytes("highlighterJavascript"),
  sansFontLatin: new Uint8Array([1]),
  sansFontLatinExt: new Uint8Array([2]),
  programRuntimeJavascript: bytes("programRuntimeJavascript"),
});

/** Which port each gated route fetches first; no port means the route's own guards answer. */
function portOf(path: string): string | undefined {
  if (path.startsWith("/__karst/conversations") || path.startsWith("/__karst/settings")) {
    return "helm";
  }
  return undefined;
}

/**
 * An admitted author route stops at serving's perimeter: these requests name no issued page client,
 * so none crosses the author request port, and no authoring port is fetched.
 */
async function stopsAtPerimeter(row: string, path: string, response: Response, fetched: string[]) {
  if (!isAuthorRoute(path)) return;
  expect([row, response.status, await response.clone().text(), fetched]).toEqual([
    row,
    403,
    "project-client-refused",
    [],
  ]);
}

/** A gateway whose late-bound ports report when fetched, and answer that they are not installed. */
function gatewayWith(auth?: ProjectGatewayAuth, helm?: Record<string, unknown>) {
  const fetched: string[] = [];
  const port = (name: string) => () => {
    fetched.push(name);
    return undefined;
  };
  const events = createAuthoringEvents(() => undefined);
  const served = createServedRelease({ events });
  const gateway = createAuthoringGateway({
    events,
    browserOrigin: `${ORIGIN}/`,
    shell,
    helm: () => {
      fetched.push("helm");
      return helm as never;
    },
    history: port("history"),
    dependencies: port("dependencies"),
    configuration: port("configuration"),
    secrets: port("secrets"),
    projectLifecycle: port("projectLifecycle"),
    get projectExport() {
      fetched.push("projectExport");
      return undefined;
    },
    projection: port("projection"),
    program: port("program"),
    programGeneration: port("programGeneration"),
    programLifetimes: port("programLifetimes"),
    programNames: port("programNames"),
    programWorkspace: port("programWorkspace"),
    programQuestions: port("programQuestions"),
    ...(auth === undefined ? {} : { auth }),
  });
  return { gateway, served, fetched };
}

const CALLERS = ["signed-out", "plain", "author", "admin"] as const;
type Caller = (typeof CALLERS)[number];

/** Auth over a session and role this test chooses, counting each read. */
function stubAuth(overrides: Partial<ProjectGatewayAuth> = {}) {
  const handle = vi.fn(async () => new Response("auth-route"));
  const readSession = vi.fn(async (headers: Headers) => {
    const user = /(?:^|; )session=(\w+)/u.exec(headers.get("cookie") ?? "")?.[1];
    return user === undefined
      ? null
      : {
          kind: "session" as const,
          userId: user,
          name: "User",
          email: "user@example.test",
          sessionId: `s-${user}`,
          expiresAt: Date.now() + 3_600_000,
          platformRole: user === "plain" ? null : (user as PlatformRole),
          roles: [],
        };
  });
  const auth: ProjectGatewayAuth = {
    handle,
    readSession,
    mintUserAssertion: () => "minted",
    routeGate: { classifyRoute, routeRefusal },
    ...overrides,
  };
  return { auth, handle, readSession };
}

function requestAs(
  caller: Caller | null,
  path: string,
  method = "POST",
  headers: Readonly<Record<string, string>> = {},
): Request {
  const reads = method === "GET" || method === "HEAD";
  return new Request(`${ORIGIN}${path}`, {
    method,
    headers: {
      host: new URL(ORIGIN).host,
      ...(reads ? {} : { origin: ORIGIN, "content-type": "application/json" }),
      ...(caller === null || caller === "signed-out" ? {} : { cookie: `session=${caller}` }),
      ...headers,
    },
    ...(reads ? {} : { body: "{}" }),
  });
}

const RANK: Readonly<Record<Caller, number>> = {
  "signed-out": 0,
  plain: 1,
  author: 2,
  admin: 3,
};
const NEEDED: Readonly<Record<RouteRequirement, number>> = {
  none: 0,
  authenticated: 1,
  author: 2,
  admin: 3,
};

async function codeOf(response: Response): Promise<unknown> {
  const text = await response.clone().text();
  try {
    return (JSON.parse(text) as { code?: unknown }).code;
  } catch {
    return undefined;
  }
}

describe("each caller against each row", () => {
  describe.each(CALLERS)("%s", (caller) => {
    // HEAD reads a session with no `Origin`, as GET does.
    it.each(["POST", "GET", "HEAD"])(
      "answers each route's %s as its row says",
      async (method) => {
        for (const { path, requires } of ROUTES) {
          const { auth, readSession } = stubAuth();
          const { gateway, fetched } = gatewayWith(auth);
          const response = await gateway.handle(requestAs(caller, path, method));
          const code = await codeOf(response);
          const row = `${method} ${path} as ${caller}`;
          const needsRole = requires !== "none";
          const below = needsRole && RANK[caller] < NEEDED[requires];
          if (needsRole && caller === "signed-out") {
            expect([row, response.status, code]).toEqual([row, 401, "KST_SIGN_IN_REQUIRED"]);
          } else if (below) {
            expect([row, response.status, code]).toEqual([row, 403, "KST_ROLE_REQUIRED"]);
            expect(((await response.json()) as { repair: unknown }).repair).toEqual({
              id: "request-platform-role",
              params: { role: requires },
            });
          } else {
            expect([row, code]).not.toEqual([row, "KST_SIGN_IN_REQUIRED"]);
            expect([row, code]).not.toEqual([row, "KST_ROLE_REQUIRED"]);
            const reached = portOf(path);
            if (needsRole && reached !== undefined)
              expect([row, fetched]).toContainEqual([reached]);
            await stopsAtPerimeter(row, path, response, fetched);
          }
          if (needsRole && (caller === "signed-out" || below)) {
            // The refused route's handler never ran: nothing past the gate was even fetched.
            expect([row, fetched]).toEqual([row, []]);
          }
          expect(readSession.mock.calls.length).toBeLessThanOrEqual(1);
        }
      },
      60_000,
    );
  });

  it("reads no session on a route that needs nothing and states no user", async () => {
    const { auth, readSession } = stubAuth();
    const { gateway } = gatewayWith(auth);
    for (const path of [
      "/__karst/project/events",
      "/__karst/project/snapshot",
      "/__karst/project/shell/javascript/b3:0",
      "/__karst/style/sci2_b3:0/0",
      "/m/b3-0.js",
      "/assets/client-revision.json",
    ]) {
      await gateway.handle(requestAs("plain", path, "GET"));
    }
    expect(readSession).not.toHaveBeenCalled();
  });

  it("reads the session and its role once on a gated route, and a carrier's read is that read", async () => {
    const gated = stubAuth();
    await gatewayWith(gated.auth).gateway.handle(
      requestAs("author", "/__karst/conversations", "GET"),
    );
    expect(gated.readSession).toHaveBeenCalledTimes(1);
    const carrier = stubAuth();
    await gatewayWith(carrier.auth).gateway.handle(requestAs("author", "/_server/f"));
    expect(carrier.readSession).toHaveBeenCalledTimes(1);
  });
});

describe("the gate's order and faults", () => {
  it("answers KST_ACCOUNT_STORE_UNAVAILABLE on a session read's fault, never a refusal or an anonymous answer", async () => {
    const fault = {
      kind: "fault" as const,
      response: Response.json({ code: "KST_ACCOUNT_STORE_UNAVAILABLE" }, { status: 503 }),
    };
    const faulted = async (overrides: Partial<ProjectGatewayAuth>) => {
      const { auth } = stubAuth(overrides);
      const { gateway, fetched } = gatewayWith(auth);
      const response = await gateway.handle(requestAs("admin", "/__karst/secrets/commands"));
      expect(fetched).toEqual([]);
      return [response.status, await codeOf(response)];
    };
    expect(await faulted({ readSession: async () => fault })).toEqual([
      503,
      "KST_ACCOUNT_STORE_UNAVAILABLE",
    ]);
  });

  it("leaves a state-changing request with no same-origin Origin signed out, whatever its cookie", async () => {
    const { auth, readSession } = stubAuth();
    const { gateway, fetched } = gatewayWith(auth);
    // A method the existing POST refusal does not cover: no identity, so the sign-in refusal.
    for (const method of ["PUT", "DELETE", "PATCH"]) {
      const response = await gateway.handle(
        new Request(`${ORIGIN}/__karst/conversations`, {
          method,
          headers: { host: new URL(ORIGIN).host, cookie: "session=admin" },
        }),
      );
      expect([method, response.status, await codeOf(response)]).toEqual([
        method,
        401,
        "KST_SIGN_IN_REQUIRED",
      ]);
    }
    // A POST to a gated path the existing refusal does not list, for the same reason.
    const preview = await gateway.handle(
      new Request(`${ORIGIN}${PREVIEW_PATH_V1}`, {
        method: "POST",
        headers: { host: new URL(ORIGIN).host, cookie: "session=admin" },
      }),
    );
    expect([preview.status, await codeOf(preview)]).toEqual([401, "KST_SIGN_IN_REQUIRED"]);
    expect(readSession).not.toHaveBeenCalled();
    // The Host and Origin guard stays first: its refusal answers these before the gate.
    for (const origin of [undefined, "http://other.example.test"]) {
      const refused = await gateway.handle(
        new Request(`${ORIGIN}/__karst/conversations`, {
          method: "POST",
          headers: {
            host: new URL(ORIGIN).host,
            cookie: "session=admin",
            ...(origin === undefined ? {} : { origin }),
          },
        }),
      );
      expect([refused.status, await refused.text()]).toEqual([403, "project-origin-refused"]);
    }
    const wrongHost = await gateway.handle(
      new Request(`${ORIGIN}/__karst/secrets/commands`, { headers: { host: "other.example" } }),
    );
    expect([wrongHost.status, await wrongHost.text()]).toEqual([403, "project-origin-refused"]);
    expect(fetched).toEqual([]);
  });

  it("refuses the bearer-only host control paths at the top, for every caller", async () => {
    const paths = [
      ...Object.values(UI_BOOTSTRAP_PATHS_V1),
      "/_server/ui-bootstrap",
      ...Object.values(UI_DELIVERY_HOST_PATHS_V1),
      QUERY_BINDING_CLOSE_PATH_V1,
      // A replay's recorded call runs only through the service's own replay route.
      REPLAY_INVOKE_PATH_V1,
    ];
    for (const path of paths) {
      for (const caller of CALLERS) {
        const { auth, readSession } = stubAuth();
        const { gateway } = gatewayWith(auth);
        const response = await gateway.handle(requestAs(caller, path));
        expect([path, caller, response.status, await response.text()]).toEqual([
          path,
          caller,
          404,
          "project-host-control-route-refused",
        ]);
        expect(readSession).not.toHaveBeenCalled();
      }
    }
  });

  it("holds an unclassified /__karst path for admins", async () => {
    const path = "/__karst/a-route-nobody-classified";
    const answers: unknown[] = [];
    for (const caller of CALLERS) {
      const { auth } = stubAuth();
      const response = await gatewayWith(auth).gateway.handle(requestAs(caller, path, "GET"));
      answers.push([caller, response.status, await codeOf(response)]);
    }
    expect(answers.slice(0, 3)).toEqual([
      ["signed-out", 401, "KST_SIGN_IN_REQUIRED"],
      ["plain", 403, "KST_ROLE_REQUIRED"],
      ["author", 403, "KST_ROLE_REQUIRED"],
    ]);
    expect((answers[3] as unknown[])[2]).toBeUndefined();
  });

  it("hands the sign-in routes to auth before the gate", async () => {
    const { auth, handle, readSession } = stubAuth();
    const { gateway } = gatewayWith(auth);
    for (const path of ["/__karst/sign-in", "/__karst/auth/sign-in/email"]) {
      expect(await (await gateway.handle(requestAs("signed-out", path))).text()).toBe("auth-route");
    }
    expect(handle).toHaveBeenCalledTimes(2);
    expect(readSession).not.toHaveBeenCalled();
  });
});

describe("a path that tries to pass for a weaker row", () => {
  /** Each spelling names no served route, or normalises to the gated one the gate then refuses. */
  const SPELLINGS: readonly (readonly [string, string])[] = [
    ["trailing slash", "/__karst/conversations/"],
    ["trailing slash on a command path", `${COMMANDS}/`],
    ["duplicate slash inside", "/__karst//conversations"],
    ["duplicate leading slash", "//__karst/conversations"],
    ["duplicate slash under a weaker prefix", "/__karst/style//../conversations"],
    ["percent-encoded letter", "/__karst/%63onversations"],
    ["percent-encoded slash", "/__karst%2Fconversations"],
    ["encoded slash under a weaker prefix", "/__karst/style/..%2fconversations"],
    ["encoded dots under a weaker prefix", "/__karst/style/%2e%2e/conversations"],
    ["plain dots under a weaker prefix", "/__karst/project/shell/../../secrets/commands"],
    ["dots from a module path", "/m/../__karst/secrets/commands"],
    ["dots into debug", "/m/x/../debug/p-./b3-0.map"],
    ["upper case", "/__KARST/conversations"],
    ["upper case debug", "/M/DEBUG/p-./b3-0.map"],
    ["backslash", "/__karst\\conversations"],
    ["a query", "/__karst/conversations?kind=app"],
    ["a sibling of a command path", "/__karst/conversations/x/y/commands"],
  ];

  it.each(SPELLINGS)("%s reaches no gated handler when signed out", async (_name, spelled) => {
    const { auth } = stubAuth();
    const { gateway, fetched } = gatewayWith(auth);
    const response = await gateway.handle(requestAs("signed-out", spelled));
    // Whichever row it matched, nothing that serves the gated route ran.
    const reached = fetched.filter((name) =>
      [
        "helm",
        "secrets",
        "history",
        "dependencies",
        "configuration",
        "projectLifecycle",
        "projection",
        "programWorkspace",
      ].includes(name),
    );
    expect([spelled, reached]).toEqual([spelled, []]);
    expect([spelled, response.status]).not.toEqual([spelled, 200]);
  });

  it("computes the requirement on the pathname dispatch sees, after URL normalisation", async () => {
    const { auth } = stubAuth();
    const { gateway } = gatewayWith(auth);
    for (const [spelled, code] of [
      ["/__karst/style/%2e%2e/conversations", "KST_SIGN_IN_REQUIRED"],
      ["/__karst/project/shell/../../secrets/commands", "KST_SIGN_IN_REQUIRED"],
      ["/m/x/../debug/p-./b3-0.map", "KST_SIGN_IN_REQUIRED"],
      ["/__karst\\conversations", "KST_SIGN_IN_REQUIRED"],
      ["/__karst/conversations/", "KST_SIGN_IN_REQUIRED"],
    ] as const) {
      expect([
        spelled,
        await codeOf(await gateway.handle(requestAs("signed-out", spelled))),
      ]).toEqual([spelled, code]);
    }
  });
});

describe("conversations under the gate", () => {
  const CREATES = [
    { id: "r1", kind: "helm" },
    { id: "r2", kind: "app" },
    { id: "r3", kind: "program", programId: "my-program" },
  ];

  it("refuses a signed-out caller on each kind and each route", async () => {
    const helm = {
      create: vi.fn(async () => {
        throw new Error("reached the port");
      }),
      list: vi.fn(async () => ({ revision: 1, sessions: [] })),
    };
    const send = async (caller: Caller, path: string, body?: unknown, method = "POST") => {
      const { auth } = stubAuth();
      const { gateway } = gatewayWith(auth, helm);
      const request =
        body === undefined
          ? requestAs(caller, path, method)
          : new Request(`${ORIGIN}${path}`, {
              method: "POST",
              headers: {
                host: new URL(ORIGIN).host,
                origin: ORIGIN,
                "content-type": "application/json",
                "x-karst-project-client": `pbc1_${"1".repeat(32)}`,
                ...(caller === "signed-out" ? {} : { cookie: `session=${caller}` }),
              },
              body: JSON.stringify(body),
            });
      return gateway.handle(request);
    };
    for (const create of CREATES) {
      const signedOut = await send("signed-out", CONVERSATION_PATHS_V1.collection, create);
      expect([create.kind, signedOut.status, await codeOf(signedOut)]).toEqual([
        create.kind,
        401,
        "KST_SIGN_IN_REQUIRED",
      ]);
    }
    for (const [path, method] of [
      [CONVERSATION_PATHS_V1.events, "GET"],
      [CONVERSATION_PATHS_V1.subscriptions, "POST"],
      [CONVERSATION_PATHS_V1.collection, "GET"],
      [COMMANDS, "POST"],
    ] as const) {
      expect(await codeOf(await send("signed-out", path, undefined, method))).toBe(
        "KST_SIGN_IN_REQUIRED",
      );
    }
    expect(helm.create).not.toHaveBeenCalled();
    expect(helm.list).not.toHaveBeenCalled();
  });
});

describe("the stream mux under the gate", () => {
  it("serves a signed-out carrier, and gates each inner stream on its own row", async () => {
    const { auth } = stubAuth();
    const helm = { openStream: vi.fn() };
    const { gateway, served, fetched } = gatewayWith(auth, helm);
    const document = await (await gateway.handle(requestAs("signed-out", "/", "GET"))).text();
    const clientId = (
      JSON.parse(/data-project-bootstrap>([^<]+)<\/script>/u.exec(document)![1]!) as {
        browserClientId: string;
      }
    ).browserClientId;
    const client = { "x-karst-project-client": clientId };
    const carrier = await gateway.handle(
      requestAs("signed-out", STREAM_MUX_PATH, "GET", { accept: "text/event-stream", ...client }),
    );
    expect(carrier.status).toBe(200);
    const frames = carrierFrames(carrier.body!);
    const hello = await frames.next();
    if (hello?.t !== "hello") throw new Error("carrier did not start with hello");
    // A node control POST states its Origin, as the page's does.
    const control = await gateway.handle(
      new Request(`${ORIGIN}${STREAM_MUX_CONTROL_PATH}`, {
        method: "POST",
        headers: { host: new URL(ORIGIN).host, origin: ORIGIN, ...client },
        body: JSON.stringify({
          mux: hello.mux,
          frames: [1, 2].map((s) => ({
            t: "open",
            s,
            method: "GET",
            path: s === 1 ? PROJECT_BROWSER_PATHS_V1.events : CONVERSATION_PATHS_V1.events,
            headers: [["accept", "text/event-stream"]],
          })),
        }),
      }),
    );
    expect(control.status).toBe(204);
    const read = await frames.until((frame) => frame.t === "close" && frame.s === 2);
    const conversations = read.filter((frame) => "s" in frame && frame.s === 2);
    expect(conversations.map((frame) => frame.t)).toEqual(["open", "data", "close"]);
    expect(conversations[0]).toMatchObject({ status: 401 });
    expect(conversations[1]).toMatchObject({ d: expect.stringContaining("KST_SIGN_IN_REQUIRED") });
    expect(conversations[2]).toEqual({ t: "close", s: 2 });
    // A signed-out carrier's opening stops at the gateway's record, and the refused stream opens
    // no Helm stream.
    expect(fetched).not.toContain("helm");
    expect(helm.openStream).not.toHaveBeenCalled();
    const feedHead = (frame: { t: string; s?: number }) => frame.t === "open" && frame.s === 1;
    if (!frames.seen.some(feedHead)) await frames.until(feedHead);
    expect(frames.seen.find(feedHead)).toMatchObject({ status: 200 });
    // The feed stays open through the carrier: a shell swap reaches it as data.
    const swapped = new ProjectShellAssets({
      javascript: bytes("javascript 2"),
      stylesheet: bytes("stylesheet"),
      uiStylesheet: bytes("uiStylesheet"),
      graphJavascript: bytes("export class Graph {}"),
      highlighterJavascript: bytes("highlighterJavascript"),
      sansFontLatin: new Uint8Array([1]),
      sansFontLatinExt: new Uint8Array([2]),
      programRuntimeJavascript: bytes("programRuntimeJavascript"),
    });
    served.replaceShellAssets(swapped);
    const [shellEvent] = await frames.until((frame) => frame.t === "data" && frame.s === 1);
    expect(shellEvent).toMatchObject({ d: expect.stringContaining("event: shell") });
    expect(frames.seen.some((frame) => frame.t === "close" && frame.s === 1)).toBe(false);
    // The carrier's end, like its opening, stops at the gateway's own record: no Helm port.
    await frames.cancel();
    expect(fetched).not.toContain("helm");
  });
});

describe("with a real account store", () => {
  const host = { host: new URL(ORIGIN).host };
  const client = { remoteAddress: "10.61.0.1" };

  async function signUp(auth: ProjectAuth, email: string, cookie?: string): Promise<string> {
    const answer = await auth.handle(
      new Request(`${ORIGIN}/__karst/auth/sign-up/email`, {
        method: "POST",
        headers: {
          ...host,
          origin: ORIGIN,
          "content-type": "application/json",
          ...(cookie === undefined ? {} : { cookie }),
        },
        body: JSON.stringify({ email, password: "a long password", name: "n" }),
      }),
      client,
    );
    return answer.headers
      .getSetCookie()
      .find((line) => line.includes(".session_token="))!
      .split(";", 1)[0]!;
  }

  it("reads each user's role from the store, and a closed store never reads as anonymous", async () => {
    const directory = await mkdtemp(join(tmpdir(), "karst-route-gate-"));
    const auth = await openProjectAuth({
      stateDirectory: join(directory, "auth"),
      signup: "open",
      writeTerminal: () => undefined,
    });
    try {
      const opened = await auth.handle(
        new Request(`${ORIGIN}${(await auth.issueAdminLink())!}`, { headers: host }),
        client,
      );
      const admin = await signUp(
        auth,
        "admin@example.test",
        opened.headers.getSetCookie()[0]!.split(";", 1)[0]!,
      );
      const plain = await signUp(auth, "plain@example.test");
      const { gateway, fetched } = gatewayWith({
        ...auth,
        mintUserAssertion: () => "minted",
        routeGate: { classifyRoute, routeRefusal },
      });
      const ask = (cookie: string | undefined, path: string) =>
        gateway.handle(
          new Request(`${ORIGIN}${path}`, {
            headers: { ...host, ...(cookie === undefined ? {} : { cookie }) },
          }),
        );
      const secrets = SECRETS_COMMANDS_PATH;
      expect(await codeOf(await ask(undefined, secrets))).toBe("KST_SIGN_IN_REQUIRED");
      const refused = await ask(plain, secrets);
      expect([refused.status, await codeOf(refused)]).toEqual([403, "KST_ROLE_REQUIRED"]);
      expect(fetched).toEqual([]);
      const admitted = await ask(admin, secrets);
      await stopsAtPerimeter("admin", secrets, admitted, fetched);
      // A forged session reads as signed out; a real one on a closed store reads as a fault.
      expect(await codeOf(await ask("not-a-session=1", secrets))).toBe("KST_SIGN_IN_REQUIRED");
      auth.close();
      const down = await ask(admin, secrets);
      expect([down.status, await codeOf(down)]).toEqual([503, "KST_ACCOUNT_STORE_UNAVAILABLE"]);
      const visitor = await ask(undefined, secrets);
      expect([visitor.status, await codeOf(visitor)]).toEqual([401, "KST_SIGN_IN_REQUIRED"]);
    } finally {
      auth.close();
      await rm(directory, { recursive: true, force: true });
    }
  });
});

describe("with auth disabled", () => {
  it("consults no table: every route reaches its port or its own guards", async () => {
    for (const { path, requires } of ROUTES) {
      if (requires === "none") continue;
      const { gateway, fetched } = gatewayWith();
      const response = await gateway.handle(requestAs(null, path));
      const code = await codeOf(response);
      expect([path, code]).not.toEqual([path, "KST_SIGN_IN_REQUIRED"]);
      expect([path, code]).not.toEqual([path, "KST_ROLE_REQUIRED"]);
      const reached = portOf(path);
      if (reached !== undefined) expect([path, fetched]).toContainEqual([reached]);
      await stopsAtPerimeter(path, path, response, fetched);
    }
  });
});
