import { mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createClassifierClient } from "@karst/classifier/client";
import { ClassifierStoreError } from "@karst/classifier/files";
import { createRouteSettingsStore, MAX_SESSION_ROUTES } from "@karst/classifier/route-settings";
import {
  createClassifierSettingsStore,
  DEFAULT_CLASSIFIER_SETTINGS,
  type ClassifierSettings,
} from "@karst/classifier/settings-store";
import { classifierWireLogLocation, createClassifierWireLog } from "@karst/classifier/wire-log";
import { apiKeySelection } from "./helpers/api-key-selection.js";
import { classifierStoresIn, savePiApiKey } from "./helpers/classifier-test-stores.js";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "classifier-stores-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("Classifier stores", () => {
  it("read the saved model and Pi's auth.json on each call", async () => {
    const stores = classifierStoresIn(dir);
    expect(await stores.hasCredential()).toBe(false);
    await savePiApiKey(dir, "ts-key");
    expect(await stores.hasCredential()).toBe(true);
    expect((await stores.selection()).model).toEqual({
      provider: "typesafe",
      catalogModel: "jev-latest",
      model: "jev-1.13.0",
      nodeEgress: true,
    });
    await stores.settings.update((current) => ({
      ...current,
      provider: "openrouter",
      model: "typesafe/jev-1.13",
    }));
    expect((await stores.selection()).model.model).toBe("typesafe/jev-1.13");
    expect(await stores.hasCredential()).toBe(false);
    await savePiApiKey(dir, "or-key", "openrouter");
    expect(await stores.hasCredential()).toBe(true);
    await savePiApiKey(dir, null, "openrouter");
    expect(await stores.hasCredential()).toBe(false);
    // The host reads auth.json only; Pi's file is never rewritten.
    expect(JSON.parse(await readFile(join(dir, "agent", "auth.json"), "utf8"))).toEqual({
      typesafe: { type: "api_key", key: "ts-key" },
    });
  });
});

describe("Classifier settings store", () => {
  const path = () => join(dir, "state", "classifier.json");

  it("returns the defaults when the file is absent", async () => {
    expect(await createClassifierSettingsStore({ path: path() }).read()).toEqual({
      provider: "typesafe",
      model: "jev-latest",
      helpers: false,
      spellCheck: true,
      nextSteps: true,
      chatTitles: true,
    });
  });

  it("round-trips a replacement", async () => {
    const store = createClassifierSettingsStore({ path: path() });
    const settings: ClassifierSettings = {
      provider: "cloudflare-workers-ai",
      model: "typesafe/jev",
      helpers: true,
      spellCheck: false,
      nextSteps: true,
      chatTitles: true,
    };
    await store.replace(settings);
    expect(await store.read()).toEqual(settings);
    expect(JSON.parse(await readFile(path(), "utf8"))).toEqual({ format: 6, ...settings });
  });

  it("validates strictly on read and write", async () => {
    const store = createClassifierSettingsStore({ path: path() });
    await expect(
      store.replace({ ...DEFAULT_CLASSIFIER_SETTINGS, helpers: "yes" as never }),
    ).rejects.toMatchObject({ reason: "invalid-setting" });
    await expect(
      store.replace({ ...DEFAULT_CLASSIFIER_SETTINGS, provider: "anthropic" as never }),
    ).rejects.toMatchObject({ reason: "invalid-setting" });
    // The model must be one the provider serves in CLASSIFIER_MODELS.
    await expect(
      store.replace({ ...DEFAULT_CLASSIFIER_SETTINGS, provider: "openrouter" }),
    ).rejects.toMatchObject({ reason: "invalid-setting" });
    await expect(
      store.replace({ ...DEFAULT_CLASSIFIER_SETTINGS, model: "jev-1.14" }),
    ).rejects.toMatchObject({ reason: "invalid-setting" });
    await expect(
      store.replace({ ...DEFAULT_CLASSIFIER_SETTINGS, nextSteps: "yes" as never }),
    ).rejects.toMatchObject({ reason: "invalid-setting" });
    await store.replace(DEFAULT_CLASSIFIER_SETTINGS);
    for (const source of [
      '{"format":6,"provider":"typesafe","model":"jev-latest","helpers":false,"spellCheck":true,"nextSteps":false,"chatTitles":true,"x":1}\n',
      '{"format":6,"provider":"typesafe","model":"jev-latest","helpers":false,"spellCheck":true,"nextSteps":false}\n',
      '{"format":6,"provider":"typesafe","model":"jev-latest","helpers":false,"spellCheck":true,"nextSteps":false,"chatTitles":"yes"}\n',
      '{"format":5,"provider":"typesafe","model":"jev-latest","helpers":false,"spellCheck":true,"nextSteps":false}\n',
      '{"format":6,"provider":"other","model":"jev-latest","helpers":false,"spellCheck":true,"nextSteps":false,"chatTitles":true}\n',
      '{"format":6,"provider":"typesafe","model":"typesafe/jev-1.13","helpers":false,"spellCheck":true,"nextSteps":false,"chatTitles":true}\n',
    ]) {
      await writeFile(path(), source);
      await expect(store.read()).rejects.toBeInstanceOf(ClassifierStoreError);
    }
  });
});

describe("route settings store", () => {
  const path = () => join(dir, "state", "route.json");

  it("returns an unset route when the file is absent and round-trips an update", async () => {
    const store = createRouteSettingsStore({ path: path() });
    expect(await store.read()).toEqual({ route: null, sessionRoutes: {} });
    await store.update(() => ({ route: "classifier-only", sessionRoutes: { s1: "agent" } }));
    expect(await store.read()).toEqual({
      route: "classifier-only",
      sessionRoutes: { s1: "agent" },
    });
    expect(JSON.parse(await readFile(path(), "utf8"))).toEqual({
      format: 1,
      route: "classifier-only",
      sessionRoutes: { s1: "agent" },
    });
  });

  it("validates strictly on read and write", async () => {
    const store = createRouteSettingsStore({ path: path() });
    await expect(
      store.update(() => ({ route: "pi" as never, sessionRoutes: {} })),
    ).rejects.toMatchObject({ reason: "invalid-setting" });
    await expect(
      store.update(() => ({ route: null, sessionRoutes: { "": "agent" } })),
    ).rejects.toMatchObject({ reason: "invalid-setting" });
    await expect(
      store.update(() => ({ route: null, sessionRoutes: { s: "x" as never } })),
    ).rejects.toMatchObject({ reason: "invalid-setting" });
    await store.update((current) => current);
    for (const source of [
      '{"format":1,"route":null,"sessionRoutes":{},"x":1}\n',
      '{"format":1,"sessionRoutes":{}}\n',
      '{"format":2,"route":null,"sessionRoutes":{}}\n',
      '{"format":1,"route":"pi","sessionRoutes":{}}\n',
    ]) {
      await writeFile(path(), source);
      await expect(store.read()).rejects.toBeInstanceOf(ClassifierStoreError);
    }
  });

  it("serializes concurrent updates and keeps __proto__ session ids", async () => {
    const store = createRouteSettingsStore({ path: path() });
    await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        store.update((current) => ({
          ...current,
          sessionRoutes: { ...current.sessionRoutes, [`s${i}`]: "classifier-only" },
        })),
      ),
    );
    expect(Object.keys((await store.read()).sessionRoutes)).toHaveLength(20);
    const withProto = JSON.parse('{"__proto__":"agent"}') as Record<string, "agent">;
    await store.update((current) => ({ ...current, sessionRoutes: withProto }));
    expect(Object.keys((await store.read()).sessionRoutes)).toEqual(["__proto__"]);
  });

  it("bounds sessionRoutes and keeps the stored file on refusal", async () => {
    const store = createRouteSettingsStore({ path: path() });
    const routes = (count: number) =>
      Object.fromEntries(Array.from({ length: count }, (_, i) => [`s${i}`, "agent" as const]));
    await store.update(() => ({ route: null, sessionRoutes: routes(MAX_SESSION_ROUTES) }));
    await expect(
      store.update(() => ({ route: "agent", sessionRoutes: routes(MAX_SESSION_ROUTES + 1) })),
    ).rejects.toMatchObject({ reason: "too-many-session-routes" });
    expect((await store.read()).route).toBeNull();
    expect(Object.keys((await store.read()).sessionRoutes)).toHaveLength(MAX_SESSION_ROUTES);
  });
});

describe("Classifier wire log", () => {
  it("appends one JSONL record per call beside classifier.json, owner-only, without the key or headers", async () => {
    const settings = { path: join(dir, "state", "classifier.json") };
    const location = classifierWireLogLocation(settings);
    expect(location.path).toBe(join(dir, "state", "classifier-wire.jsonl"));
    const key = "tsk-very-secret";
    const client = createClassifierClient({
      selection: apiKeySelection(key),
      egressAvailable: true,
      onWire: createClassifierWireLog(location),
      fetch: (async () =>
        Response.json({
          model: "jev-1.13.0",
          usage: { input_tokens: 5, output_tokens: 1 },
          answers: { q: { type: "noul", noul: 0.5 } },
        })) as typeof fetch,
    });
    const ask = () =>
      client.ask({
        state: "s",
        purpose: "spell",
        questions: { q: { type: "noul", instructions: "i" } },
      });
    await Promise.all([ask(), ask()]);
    const text = await readFile(location.path, "utf8");
    const lines = text.trimEnd().split("\n");
    expect(lines).toHaveLength(2);
    const record = JSON.parse(lines[0]!);
    expect(Object.keys(record)).toEqual([
      "at",
      "purpose",
      "request",
      "status",
      "response",
      "usage",
    ]);
    expect(record).toMatchObject({
      purpose: "spell",
      status: 200,
      usage: { inputTokens: 5, outputTokens: 1 },
      request: { model: "jev-1.13.0", state: "s" },
    });
    expect(text).not.toContain(key);
    expect(text.toLowerCase()).not.toContain("authorization");
    expect((await stat(location.path)).mode & 0o777).toBe(0o600);
  });

  it("rotates once past the size cap, across hook instances", async () => {
    const location = classifierWireLogLocation({ path: join(dir, "classifier.json") });
    const record = {
      at: "t",
      purpose: "p",
      request: "{}",
      status: 200,
      response: "{}",
      usage: null,
    };
    const a = createClassifierWireLog(location, 300);
    const b = createClassifierWireLog(location, 300);
    for (let i = 0; i < 6; i++) await Promise.all([a(record), b(record)]);
    const files = (await readdir(dir)).sort();
    expect(files).toEqual(["classifier-wire.1.jsonl", "classifier-wire.jsonl"]);
    for (const file of files) expect((await stat(join(dir, file))).size).toBeLessThanOrEqual(300);
  });
});
