// The Karst model list (`karst-provider.ts`) against Pi's OpenRouter catalog: every pinned id is an
// OpenRouter catalog entry of the stated api and kind, and exactly one chat entry is the default.
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";

import {
  KARST_MODELS,
  karstKeyFromLink,
  karstKeyLink,
  followKarstKeyLinks,
  takeKarstKeyLink,
  takeLinkedKarstKey,
} from "../src/karst-provider";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
// `@karst/chat` does not depend on Pi; the cli package does, and pi-ai exports no package.json.
const CATALOG = resolve(
  ROOT,
  "packages/cli/node_modules/@earendil-works/pi-ai/dist/providers/data/openrouter.json",
);

type CatalogEntry = { readonly id: string; readonly api: string; readonly type: string };
const catalog = JSON.parse(readFileSync(CATALOG, "utf8")) as Record<
  string,
  Record<string, CatalogEntry>
>;

describe("KARST_MODELS", () => {
  test.each(KARST_MODELS.map((model) => [model.id, model] as const))(
    "%s is in Pi's OpenRouter catalog with its api",
    (id, model) => {
      const entry = catalog[model.api]?.[`${model.role}:${id}`];
      expect(entry).toMatchObject({ id, api: model.api, type: model.role });
    },
  );

  test("exactly one chat entry is the default", () => {
    const defaults = KARST_MODELS.filter((model) => model.default === true);
    expect(defaults).toHaveLength(1);
    expect(defaults[0]?.role).toBe("chat");
  });

  test("the list is frozen", () => {
    expect(Object.isFrozen(KARST_MODELS)).toBe(true);
    expect(KARST_MODELS.every((model) => Object.isFrozen(model))).toBe(true);
  });
});

/** A window stand-in with an address, history and events; `reloads` counts reloads. */
function linkView(href: string) {
  const target = new EventTarget();
  const view = {
    reloads: 0,
    location: {
      href,
      reload: () => {
        view.reloads += 1;
      },
    },
    history: {
      state: null,
      replaceState: (_state: unknown, _unused: string, url?: string | URL | null) => {
        view.location.href = String(url);
      },
    },
    addEventListener: target.addEventListener.bind(target),
    dispatchEvent: target.dispatchEvent.bind(target),
  };
  return view;
}

describe("Karst key links", () => {
  test("followKarstKeyLinks takes a same-document link from later listeners and reloads for its key", () => {
    const view = linkView("https://h/#karst-key=sk-or-v1-first");
    followKarstKeyLinks(view as unknown as Window);
    expect(view.location.href).toBe("https://h/");
    expect(takeLinkedKarstKey()).toBe("sk-or-v1-first");
    const later: string[] = [];
    view.addEventListener("popstate", () => later.push("popstate"));
    view.addEventListener("hashchange", () => later.push("hashchange"));
    view.addEventListener("hashchange", () => later.push("capture"), { capture: true });

    // An ordinary fragment change reaches later listeners.
    view.location.href = "https://h/#top";
    view.dispatchEvent(new Event("popstate"));
    view.dispatchEvent(new Event("hashchange"));
    expect([...later].sort()).toEqual(["capture", "hashchange", "popstate"]);

    // A link opened in the tab: nothing after sees it, and the page reloads with the key on it.
    view.location.href = "https://h/#top&karst-key=sk-or-v1-second";
    view.dispatchEvent(new Event("popstate"));
    view.dispatchEvent(new Event("hashchange"));
    expect(later).toHaveLength(3);
    expect(view.reloads).toBeGreaterThan(0);
    expect(takeLinkedKarstKey()).toBeNull();

    // An empty key just leaves the address.
    const empty = linkView("https://h/#top");
    followKarstKeyLinks(empty as unknown as Window);
    empty.location.href = "https://h/#top&karst-key=";
    empty.dispatchEvent(new Event("hashchange"));
    expect(empty.location.href).toBe("https://h/#top");
    expect(empty.reloads).toBe(0);
  });

  test("a link's fragment carries the key, and the address keeps everything else", () => {
    expect(karstKeyFromLink("https://karstbox.dev/#karst-key=sk-or-v1-abc")).toEqual({
      key: "sk-or-v1-abc",
      href: "https://karstbox.dev/",
    });
    // Other fragment parts and the query stay exactly as they were.
    expect(karstKeyFromLink("https://h/app?x=1#top&karst-key=sk-or-v1-abc&tab=2")).toEqual({
      key: "sk-or-v1-abc",
      href: "https://h/app?x=1#top&tab=2",
    });
    expect(karstKeyFromLink("https://h/#top")).toBeNull();
    expect(karstKeyFromLink("https://h/?karst-key=sk-or-v1-abc")).toBeNull();
  });

  test("a malformed or empty key is still taken out of the address, with no key", () => {
    expect(karstKeyFromLink("https://h/#karst-key=%E0%A4%A")).toEqual({
      key: "",
      href: "https://h/",
    });
    expect(karstKeyFromLink("https://h/#karst-key=&karst-key=x")).toEqual({
      key: "",
      href: "https://h/",
    });
  });

  test("a built link reads back as its key and base", () => {
    for (const base of [
      "https://karstbox.dev/",
      "https://h/app?x=1",
      "https://h/#top",
      "https://h/#",
    ]) {
      const key = "sk-or-v1-0123456789abcdef";
      const link = karstKeyLink(base, key);
      expect(link).toContain("#");
      expect(karstKeyFromLink(link)).toEqual({
        key,
        href: base.endsWith("#") ? base.slice(0, -1) : base,
      });
    }
  });

  test("the bootstrap takes the key from the address once and holds it for Helm, once", () => {
    const replaced: string[] = [];
    const history = {
      state: null,
      replaceState: (_s: unknown, _u: string, url?: string | URL | null) => {
        replaced.push(String(url));
      },
    };
    takeKarstKeyLink({ href: "https://h/#karst-key=sk-or-v1-abc" }, history);
    expect(replaced).toEqual(["https://h/"]);
    expect(takeLinkedKarstKey()).toBe("sk-or-v1-abc");
    expect(takeLinkedKarstKey()).toBeNull();
    // No link: the address is left alone.
    takeKarstKeyLink({ href: "https://h/#top" }, history);
    expect(replaced).toHaveLength(1);
    // An empty key clears the address and holds nothing.
    takeKarstKeyLink({ href: "https://h/#karst-key=" }, history);
    expect(replaced).toEqual(["https://h/", "https://h/"]);
    expect(takeLinkedKarstKey()).toBeNull();
  });
});
