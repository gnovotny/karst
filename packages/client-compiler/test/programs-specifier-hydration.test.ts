import { transformAsync } from "@babel/core";
import { build, type Plugin } from "esbuild";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { nativeUiBackendTransform } from "../src/compile/jsx-backend";
import { solidForkEsbuild } from "./solid-fork-esbuild";

const HERE = fileURLToPath(new URL("../", import.meta.url));
const SPECIFIER = fileURLToPath(
  new URL("../../karst/src/exports/programs/index.ts", import.meta.url),
);
const CHAT_SPECIFIER = fileURLToPath(
  new URL("../../karst/src/exports/chat/index.ts", import.meta.url),
);
const CHAT_SERVER_SPECIFIER = fileURLToPath(
  new URL("../../karst/src/exports/chat/server.ts", import.meta.url),
);
const LIBRARY_MOUNT = fileURLToPath(
  new URL("../../client-runtime/src/image/program.ts", import.meta.url),
);
const HYDRATION = fileURLToPath(
  new URL("../../client-runtime/src/image/hydration.ts", import.meta.url),
);
const CLIENT_ONLY = fileURLToPath(
  new URL("../../client-runtime/src/image/client-only.ts", import.meta.url),
);
const STATE = fileURLToPath(new URL("../../chat/src/state.ts", import.meta.url));
const ROOT_SHAPE = fileURLToPath(
  new URL("../../helm/src/panel/helm-root-shape.ts", import.meta.url),
);
const CONVERSATIONS = fileURLToPath(new URL("../../chat/src/conversations.tsx", import.meta.url));
const HOST = fileURLToPath(
  new URL("../../client-runtime/src/image/program-host.ts", import.meta.url),
);
/** The generated stylesheet the shell links on every Karst-served page. */
const UI_CSS = readFileSync(
  fileURLToPath(new URL("../../helm/src/ui-style.gen.css", import.meta.url)),
  "utf8",
);
const require = createRequire(import.meta.url);

/** Workspace `.tsx` (Helm, the catalog) through Solid's JSX transform, as the release build compiles it. */
function solidJsx(): Plugin {
  return {
    name: "test-solid-jsx",
    setup(api) {
      api.onLoad({ filter: /\.tsx$/ }, async (args) => {
        if (args.path.includes("/node_modules/")) return undefined;
        const transformed = await transformAsync(await readFile(args.path, "utf8"), {
          filename: args.path,
          babelrc: false,
          configFile: false,
          sourceMaps: false,
          plugins: [
            [
              require("@solidjs/babel-plugin"),
              {
                moduleName: "@solidjs/web",
                generate: "dom",
                hydratable: true,
                builtIns: [],
                wrapConditionals: true,
                contextToCustomElements: false,
                delegateEvents: true,
              },
            ],
          ],
          presets: [[require("@babel/preset-typescript"), { isTSX: true, allExtensions: true }]],
        });
        if (transformed?.code == null) throw new TypeError(`no code for ${args.path}`);
        return { contents: transformed.code, loader: "js" };
      });
    },
  };
}

// #1143: open in
// `onSettled`; one chat always rendered (created while the document hydrates), one inside `Show`
// (created after). The server resolves `karst/chat`'s `node` variant, so both render an empty slot
// there. No generated Helm root: the application is the document's whole Solid root.
const CHAT_SOURCE = `import { conversations, Chat as FullChat, CompactChat } from "karst/chat";
import { createSignal, onSettled, Show } from "solid-js";
export function App() {
  const [chat, setChat] = createSignal();
  onSettled(() => { void conversations.open({ name: "support" }).then(setChat, (refusal) => { globalThis.__openRefusal = refusal; }); });
  return <main><h1 id="title">Chat</h1><div id="compact"><CompactChat conversation={chat()} /></div><p id="middle">middle</p><div id="full"><Show when={chat()}>{(c) => <FullChat conversation={c()} />}</Show></div><b id="last">last</b></main>;
}`;

// The handle kept in a signal, its conversation shown by
// a chat. The server has no provider, so the handle never exists there. The entry runs inside the
// generated Helm root's shape, whose client-only panel slot renders nothing here.
const PROGRAM_CHAT_SOURCE = `import { Program } from "karst/programs";
import { CompactChat } from "karst/chat";
import { createSignal } from "solid-js";
import { helmRootShape } from ${JSON.stringify(ROOT_SHAPE)};
import { ClientOnlyAfterHydration } from ${JSON.stringify(CLIENT_ONLY)};
function Dashboard() {
  const [dash, setDash] = createSignal();
  return <main><h1 id="title">Dashboard</h1><Program name="dashboard" ref={setDash} fallback={<i id="wait">wait</i>} /><p id="middle">middle</p><CompactChat conversation={dash()?.conversation} /><b id="last">last</b></main>;
}
export function App() {
  return helmRootShape({ entry: Dashboard, clientOnly: ClientOnlyAfterHydration, failure: () => undefined,
    panel: typeof window === "undefined" ? undefined : () => undefined });
}`;

const SOURCE = `import { Program } from "karst/programs";
import { createSignal, Show } from "solid-js";
export function App() {
  const [count] = createSignal("after");
  let handle;
  let answer;
  return <main><h1 id="title">Sales</h1><Show when={true}><Program name="sales" ref={(h) => { handle = h; }} fallback={<Show when={true}><i id="wait">wait</i></Show>} /></Show><p id="after">{count()}</p><Show when={true}><Program name="answer" ref={(h) => { answer = h; }} fallback={<p>loading</p>} /></Show><Show when={true}><b id="last">last</b></Show></main>;
}`;

async function bundle(code: string, platform: "node" | "browser", client: boolean) {
  const fork = solidForkEsbuild(client ? "client" : "server");
  const built = await build({
    stdin: { contents: code, resolveDir: HERE, sourcefile: "fixture.js", loader: "js" },
    bundle: true,
    write: false,
    logLevel: "silent",
    platform,
    format: client ? "iife" : "esm",
    ...(client
      ? { conditions: ["browser", "import"] }
      : { target: "node24", conditions: ["node", "import"] }),
    ...fork,
    alias: {
      ...fork.alias,
      "karst/programs": SPECIFIER,
      "karst/chat": client ? CHAT_SPECIFIER : CHAT_SERVER_SPECIFIER,
    },
    ...(client ? { plugins: [...fork.plugins, solidJsx()] } : {}),
    // The dev and observe builds are where `createComponent` takes an owner id; test those.
    define: { ...fork.define, __DEV__: "true", __OBSERVE__: "true" },
  });
  return new TextDecoder().decode(built.outputFiles[0]!.contents);
}

/** Both providers hydrate the same no-provider server markup. */
async function serverMarkup(source = SOURCE): Promise<{ html: string; script: string }> {
  const serverCode = await bundle(
    `${await nativeUiBackendTransform(source, "fixture.tsx", "ssr")}
     import { renderToStream, generateHydrationScript } from "@solidjs/web";
     export async function run() { return { html: await renderToStream(() => App(), { renderId: "s2" }), script: generateHydrationScript() }; }`,
    "node",
    false,
  );
  const server = (await import(
    `data:text/javascript;base64,${Buffer.from(serverCode).toString("base64")}`
  )) as {
    run(): Promise<{ html: string; script: string }>;
  };
  return server.run();
}

let browser: Browser;
let rendered: { html: string; script: string };

/** Server render without a provider, then hydrate in a fresh context with `installProvider` run first. */
async function hydrateWith(
  installProvider: string,
  {
    source = SOURCE,
    markup = rendered,
    ids = ["title", "wait", "after", "last"],
    settle,
    head = "",
    inspect,
  }: {
    readonly source?: string;
    readonly markup?: { html: string; script: string };
    readonly ids?: readonly string[];
    /** Runs in the page after hydration ended, before the result is read. */
    readonly settle?: string;
    /** Markup before the server markup (a stylesheet). */
    readonly head?: string;
    /** Runs on the page after `settle`, before the result is read. */
    readonly inspect?: (page: Page) => Promise<void>;
  } = {},
): Promise<{ errors: string[]; same: boolean[]; text: string; outcome: unknown; html: string }> {
  const clientCode = await bundle(
    `${installProvider}
     ${await nativeUiBackendTransform(source, "fixture.tsx", "dom")}
     import { hydrate } from "@solidjs/web";
     import { openHydrationSession } from ${JSON.stringify(HYDRATION)};
     const session = openHydrationSession({ renderId: "s2", clientOnlySlots: [], derivedRegions: [] });
     session.outcome.then((outcome) => { globalThis.__hydrationOutcome = outcome; });
     session.hydrate((options) => hydrate(() => App(), document.getElementById("root"), options));`,
    "browser",
    true,
  );
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      if (["error", "warning"].includes(message.type())) errors.push(message.text());
    });
    await page.setContent(`${head}${markup.script}<div id="root">${markup.html}</div>`);
    await page.evaluate(
      (list) => {
        (window as unknown as { __nodes: Element[] }).__nodes = list.map((id) =>
          document.getElementById(id)!,
        );
      },
      [...ids],
    );
    await page.addScriptTag({ content: clientCode });
    await page.waitForFunction(
      () =>
        (globalThis as unknown as { __hydrationOutcome?: unknown }).__hydrationOutcome !==
        undefined,
    );
    if (settle !== undefined) await page.waitForFunction(settle);
    await inspect?.(page);
    const same = await page.evaluate(
      (list) =>
        list.map(
          (id, i) =>
            document.getElementById(id) ===
            (window as unknown as { __nodes: Element[] }).__nodes[i],
        ),
      [...ids],
    );
    const outcome = await page.evaluate(
      () => (globalThis as unknown as { __hydrationOutcome?: unknown }).__hydrationOutcome,
    );
    return {
      errors,
      same,
      text: await page.locator("#root").innerText(),
      outcome,
      html: await page.locator("#root").innerHTML(),
    };
  } finally {
    await context.close();
  }
}

// One browser per file; each case hydrates in a fresh context.
beforeAll(async () => {
  browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--no-sandbox"] });
});
afterAll(async () => {
  await browser?.close();
});

describe("karst/programs hydration", () => {
  beforeAll(async () => {
    rendered = await serverMarkup();
  });

  test("a contract-following provider hydrates the no-provider server markup with no mismatch", async () => {
    const result = await hydrateWith(`
      const slot = Symbol.for("karst.programs.provider.v7");
      globalThis[slot] = { revision: 7, Program: (props) => props.fallback };`);
    expect(result.errors).toEqual([]);
    expect(result.outcome, JSON.stringify(result.outcome)).toMatchObject({ ok: true });
    expect(result.same).toEqual([true, true, true, true]);
    expect(result.text).toContain("wait");
  }, 120_000);

  test("the runtime Program mount, installed as the provider, hydrates the same markup", async () => {
    const result = await hydrateWith(`
      import { Program as RuntimeMount } from ${JSON.stringify(LIBRARY_MOUNT)};
      const slot = Symbol.for("karst.programs.provider.v7");
      globalThis[slot] = { revision: 7, Program: RuntimeMount };`);
    expect(result.errors).toEqual([]);
    expect(result.outcome, JSON.stringify(result.outcome)).toMatchObject({ ok: true });
    // The mount replaces the fallback once hydration ends; the siblings after it are claimed in place.
    expect(result.same).toEqual([true, false, true, true]);
  }, 120_000);
});

/**
 * Installs the real implementation over a fake conversations channel: `karst/chat` installed one
 * over the page channel when it loaded, and `conversations` delegates at call time. Every
 * conversation holds one exchange; a `send` is answered as run now and appends its message.
 */
const FAKE_CHANNEL_IMPLEMENTATION = `
  import { installApplicationConversations } from ${JSON.stringify(CONVERSATIONS)};
  import { initialHelmState } from ${JSON.stringify(STATE)};
  globalThis.__creates = [];
  globalThis.__commands = [];
  const text = (key, value) => ({ kind: "text", key: key + ":0", text: value, final: true });
  let messages = [
    { role: "user", key: "u0", timestamp: 0, parts: [text("u0", "What is open?")] },
    { role: "assistant", key: "a0", timestamp: 1, parts: [text("a0", "Three tasks are open.")], provider: "fake", model: "fake",
      stopReason: "stop" },
  ];
  const listeners = new Set();
  const view = (conversationId) => ({ conversationId, state: () => ({ ...initialHelmState, messages }), cursor: () => null,
    failure: () => null, onChange: (listener) => { listeners.add(listener); return () => listeners.delete(listener); }, release() {} });
  const command = async (conversationId, command) => {
    globalThis.__commands.push({ conversationId, command });
    if (command.type !== "send") throw new Error("no command " + command.type);
    const key = "u" + messages.length;
    messages = [...messages, { role: "user", key, timestamp: messages.length, parts: [text(key, command.message)] }];
    for (const listener of [...listeners]) listener();
    return { ok: true, response: { id: "r" + globalThis.__commands.length, ok: true, command: "send", data: { queued: false } } };
  };
  const channel = { connect() {}, close() {}, link: () => ({ link: "open", linkFailure: null }), onLink: () => () => {},
    subscribe: view, forget() {}, command,
    create: async (request) => { globalThis.__creates.push(request);
      return { ok: true, conversationId: request.kind === "program" ? "chat-of-" + request.programId : "chat-1" }; },
    list: async () => ({ ok: true, list: { sessions: [] } }), subscribeHistory: () => () => {} };
  installApplicationConversations({ channel: () => channel,
    questions: () => ({ submit: async () => ({ ok: true }), cancel: async () => {}, fail: async () => {} }),
    runStatus: () => async () => undefined });`;

describe("karst/chat hydration", () => {
  let chatMarkup: { html: string; script: string };
  beforeAll(async () => {
    chatMarkup = await serverMarkup(CHAT_SOURCE);
  });

  // #1143's proving check: a document without the generated Helm root, with the UI stylesheet
  // the shell links on every Karst-served page.
  test("without a Helm root, <CompactChat> and <Chat> hydrate, open, render messages, send and are styled", async () => {
    expect(chatMarkup.html).not.toContain("data-chat");
    let inspected: Record<string, unknown> = {};
    const result = await hydrateWith(FAKE_CHANNEL_IMPLEMENTATION, {
      source: CHAT_SOURCE,
      markup: chatMarkup,
      ids: ["title", "middle", "last"],
      head: `<style>${UI_CSS}</style>`,
      settle:
        "document.querySelectorAll('[data-chat][data-conversation-transcript=\"chat-1\"] [data-conversation-input]').length === 2",
      inspect: async (page) => {
        // Enter: the compact composer's send is routed; the full one's carries whileRunning steer.
        await page.fill("#compact [data-conversation-input]", "add a chart");
        await page.press("#compact [data-conversation-input]", "Enter");
        await page.fill("#full [data-conversation-input]", "use bars");
        await page.press("#full [data-conversation-input]", "Enter");
        await page.waitForFunction(
          () =>
            (document.querySelector("#full [role='log']")?.textContent ?? "").includes(
              "use bars",
            ) &&
            (document.querySelector("#compact [role='log']")?.textContent ?? "").includes(
              "add a chart",
            ),
        );
        // An empty draft disables send; a typed one shows its enabled style.
        await page.fill("#compact [data-conversation-input]", "next");
        // Enabling it transitions the background; read the settled color.
        await page.evaluate(async () => {
          const send = document.querySelector<HTMLButtonElement>(
            "#compact [data-conversation-action='send']",
          )!;
          if (send.disabled) throw new Error("a typed draft left send disabled");
          await Promise.all(send.getAnimations().map((animation) => animation.finished));
        });
        inspected = await page.evaluate(() => {
          const style = (selector: string) => getComputedStyle(document.querySelector(selector)!);
          const send = style("#compact [data-conversation-action='send']");
          const probe = document.createElement("span");
          probe.style.color = "oklch(0.24 0.008 264)";
          document.body.append(probe);
          const primary = getComputedStyle(probe).color;
          probe.remove();
          return {
            commands: (globalThis as unknown as { __commands: unknown[] }).__commands,
            compact: document.querySelector("#compact [role='log']")!.textContent,
            full: document.querySelector("#full [role='log']")!.textContent,
            root: {
              display: style("#compact [data-chat]").display,
              gap: style("#compact [data-chat]").rowGap,
            },
            send: { background: send.backgroundColor, primary, radius: send.borderTopLeftRadius },
            input: {
              border: style("#compact [data-conversation-input]").borderTopStyle,
              padding: style("#compact [data-conversation-input]").paddingLeft,
            },
          };
        });
      },
    });
    expect(result.errors).toEqual([]);
    expect(result.outcome, JSON.stringify(result.outcome)).toMatchObject({ ok: true });
    expect(result.same).toEqual([true, true, true]);
    expect(inspected.commands).toEqual([
      { conversationId: "chat-1", command: { type: "send", message: "add a chart" } },
      {
        conversationId: "chat-1",
        command: { type: "send", message: "use bars", whileRunning: "steer" },
      },
    ]);
    // Both views render the conversation's messages, the sent ones included.
    for (const log of [inspected.compact, inspected.full]) {
      expect(log).toContain("What is open?");
      expect(log).toContain("Three tasks are open.");
      expect(log).toContain("add a chart");
      expect(log).toContain("use bars");
    }
    // The UI stylesheet styles the chat's own classes and the catalog parts it renders; its scoped
    // preflight inside chat roots is `helm-panel-cascade.test.ts`'s.
    expect(inspected.root).toEqual({ display: "flex", gap: "12px" });
    const send = inspected.send as { background: string; primary: string; radius: string };
    expect(send.background).toBe(send.primary);
    expect(send.radius).not.toBe("0px");
    expect(inspected.input).toEqual({ border: "solid", padding: "8px" });
  }, 120_000);
});

describe("a mount handle's conversation hydration", () => {
  let programChatMarkup: { html: string; script: string };
  beforeAll(async () => {
    programChatMarkup = await serverMarkup(PROGRAM_CHAT_SOURCE);
  });

  test("built while hydrating, it follows the name once the host resolved it", async () => {
    expect(programChatMarkup.html).not.toContain("data-chat");
    const result = await hydrateWith(
      `
      import { Program as RuntimeMount } from ${JSON.stringify(LIBRARY_MOUNT)};
      import { installProgramHost } from ${JSON.stringify(HOST)};
      ${FAKE_CHANNEL_IMPLEMENTATION}
      globalThis[Symbol.for("karst.programs.provider.v7")] = { revision: 7, Program: RuntimeMount };
      const status = { phase: "starting", settledHead: null, compatibility: null, runningRevision: null, streaming: false,
        error: null, resetSignals: [] };
      // The shell's named mount: no program known until its name resolution answers.
      installProgramHost({ mount() {
        let programId;
        const listeners = new Set();
        setTimeout(() => { programId = "p1"; for (const listener of [...listeners]) listener(status); }, 20);
        return { status: () => status, programId: () => programId,
          subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); }, dispose() {} };
      } });`,
      {
        source: PROGRAM_CHAT_SOURCE,
        markup: programChatMarkup,
        ids: ["title", "middle", "last"],
        settle: "document.querySelector('[data-conversation-transcript=\"chat-of-p1\"]') !== null",
      },
    );
    expect(result.errors).toEqual([]);
    expect(result.outcome, JSON.stringify(result.outcome)).toMatchObject({ ok: true });
    expect(result.same).toEqual([true, true, true]);
    expect(result.html.match(/data-conversation-transcript=/g)).toHaveLength(1);
  }, 120_000);
});
