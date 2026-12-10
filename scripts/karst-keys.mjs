#!/usr/bin/env node
// Admin script for Karst keys on OpenRouter BYOK (the Karst keys design, "The admin script").
// It mints, tops up, disables, enables and lists the keys of the karst workspace, and writes the
// karst guardrail's model allow-list from KARST_MODELS. It reads OPENROUTER_MANAGEMENT_KEY,
// OPENROUTER_KARST_WORKSPACE_ID and OPENROUTER_KARST_GUARDRAIL_ID from the repository's `.env`.
// The management key goes in the Authorization header only: never argv, output or error text.
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";

import {
  KARST_MODELS,
  KARST_OPENROUTER_BASE_URL,
  KARST_WORKSPACE_ID,
  karstKeyLink,
} from "../packages/chat/src/karst-provider.ts";

const ENV_FILE = join(dirname(fileURLToPath(import.meta.url)), "..", ".env");
const REQUIRED = [
  "OPENROUTER_MANAGEMENT_KEY",
  "OPENROUTER_KARST_WORKSPACE_ID",
  "OPENROUTER_KARST_GUARDRAIL_ID",
];
const LABEL = /^[a-z0-9-]{1,64}$/;
const HASH = /^[0-9a-f]{1,128}$/;
// Plain decimal dollars: Number() alone would also take "0x10" and "1e3".
const DOLLARS = /^\d+(\.\d+)?$/;

const USAGE = `usage: node scripts/karst-keys.mjs <command>

  create <label> <usd> [--expires <date>] [--link <base>]
                                           mint a key of <usd> dollars and assign it to the guardrail;
                                           --link also prints <base>#karst-key=<key>, which adds
                                           the key in Helm when opened (a Karst installation's URL)
  top-up <hash> <usd>                      raise a key's limit by <usd> dollars
  disable <hash>                           disable a key
  enable <hash>                            enable a key
  list                                     label, hash, limit, usage, remaining, disabled per key
  sync-models                              write the guardrail's allowed models from KARST_MODELS

A label matches ${LABEL.source}: a pseudonymous id, never a name or an email.
Reads ${REQUIRED.join(", ")} from .env.
`;

class Refusal extends Error {}

/** The parsed `.env` at the repository root, or {} when there is none. */
function readEnvFile() {
  return existsSync(ENV_FILE) ? parseEnv(readFileSync(ENV_FILE, "utf8")) : {};
}

/**
 * Run one command. Returns the exit code. `fetch`, `env` and the output streams are injected so
 * the self-test drives every command against a fake OpenRouter.
 */
export async function run(argv, { env, fetch, stdout, stderr }) {
  const secret = env.OPENROUTER_MANAGEMENT_KEY;
  const redact = (text) => (secret ? text.replaceAll(secret, "[redacted]") : text);
  const out = (line) => stdout.write(`${redact(line)}\n`);
  const err = (line) => stderr.write(`${redact(line)}\n`);
  const [command, ...args] = argv;
  if (command === "help" || command === "--help") {
    stdout.write(USAGE);
    return 0;
  }
  const commands = { create, "top-up": topUp, disable, enable, list, "sync-models": syncModels };
  const handler = Object.hasOwn(commands, command ?? "") ? commands[command] : undefined;
  if (handler === undefined) {
    if (command !== undefined) err(`karst-keys: unknown command ${JSON.stringify(command)}`);
    stderr.write(USAGE);
    return 1;
  }
  try {
    const parsed = parseArgs(command, args);
    const config = readConfig(env);
    const api = client(config, fetch);
    return await handler(api, config, parsed, { out, err });
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    err(`karst-keys: ${error.message}`);
    return 1;
  }
}

function parseArgs(command, args) {
  const usd = (value, name = "<usd>") => {
    const amount = value !== undefined && DOLLARS.test(value) ? Number(value) : 0;
    if (amount <= 0) {
      throw new Refusal(`${command}: ${name} must be a positive dollar amount`);
    }
    return amount;
  };
  const hash = (value) => {
    if (value === undefined || !HASH.test(value)) {
      throw new Refusal(`${command}: <hash> must be a key hash (lowercase hex)`);
    }
    return value;
  };
  const extra = (count) => {
    if (args.length > count)
      throw new Refusal(`${command}: unexpected ${args.slice(count).join(" ")}`);
  };
  switch (command) {
    case "create": {
      const [label, amount, ...rest] = args;
      if (label === undefined || !LABEL.test(label)) {
        throw new Refusal(`create: <label> must match ${LABEL.source}`);
      }
      let expiresAt = null;
      let linkBase = null;
      const options = [...rest];
      while (options.length > 0) {
        const [flag, value] = options.splice(0, 2);
        if (flag === "--expires" && value !== undefined && expiresAt === null) {
          expiresAt = isoSeconds(value);
        } else if (flag === "--link" && value !== undefined && linkBase === null) {
          linkBase = linkUrl(value);
        } else {
          throw new Refusal(
            `create: expected [--expires <date>] [--link <base>], got ${rest.join(" ")}`,
          );
        }
      }
      return { label, usd: usd(amount), expiresAt, linkBase };
    }
    case "top-up":
      extra(2);
      return { hash: hash(args[0]), usd: usd(args[1]) };
    case "disable":
    case "enable":
      extra(1);
      return { hash: hash(args[0]) };
    default:
      extra(0);
      return {};
  }
}

/** `--expires` as ISO 8601 UTC with seconds, the form OpenRouter requires. */
function isoSeconds(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new Refusal(`create: --expires ${JSON.stringify(value)} is not a date`);
  }
  return date.toISOString().replace(/\.\d{3}Z$/, "Z");
}

/** A link's base: an absolute http(s) URL with no credentials, written as given. */
function linkUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    url = undefined;
  }
  if (
    url === undefined ||
    (url.protocol !== "https:" && url.protocol !== "http:") ||
    url.username !== "" ||
    url.password !== ""
  ) {
    throw new Refusal(`create: --link ${JSON.stringify(value)} is not an http(s) URL`);
  }
  return value;
}

function readConfig(env) {
  const missing = REQUIRED.filter((name) => !env[name]);
  if (missing.length > 0) throw new Refusal(`missing in .env: ${missing.join(", ")}`);
  if (env.OPENROUTER_KARST_WORKSPACE_ID !== KARST_WORKSPACE_ID) {
    throw new Refusal(
      `OPENROUTER_KARST_WORKSPACE_ID is ${env.OPENROUTER_KARST_WORKSPACE_ID}, ` +
        `not the karst workspace ${KARST_WORKSPACE_ID}`,
    );
  }
  return {
    managementKey: env.OPENROUTER_MANAGEMENT_KEY,
    guardrailId: env.OPENROUTER_KARST_GUARDRAIL_ID,
  };
}

/** OpenRouter management calls. A non-2xx answer throws a Refusal naming its status and message. */
function client({ managementKey }, fetch) {
  return async (method, path, body) => {
    const url = `${KARST_OPENROUTER_BASE_URL}${path}`;
    const label = `${method} ${new URL(url).pathname}`;
    const authorization = `Bearer ${managementKey}`;
    const init =
      body === undefined
        ? { method, headers: { authorization } }
        : {
            method,
            headers: { authorization, "content-type": "application/json" },
            body: JSON.stringify(body),
          };
    let response;
    try {
      response = await fetch(url, init);
    } catch (error) {
      throw new Refusal(
        `${label} failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    const text = await response.text();
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = undefined;
    }
    if (!response.ok) {
      const message = parsed?.error?.message;
      throw new Refusal(`${label} failed: ${response.status}${message ? ` ${message}` : ""}`);
    }
    if (parsed === undefined)
      throw new Refusal(`${label}: ${response.status} with a non-JSON body`);
    return parsed;
  };
}

async function create(api, config, { label, usd, expiresAt, linkBase }, { out, err }) {
  const minted = await api("POST", "/keys", {
    name: label,
    limit: usd,
    limit_reset: null,
    include_byok_in_limit: true,
    expires_at: expiresAt,
    workspace_id: KARST_WORKSPACE_ID,
  });
  const hash = minted.data.hash;
  try {
    const assigned = await api("POST", `/guardrails/${config.guardrailId}/assignments/keys`, {
      key_hashes: [hash],
    });
    if (assigned.assigned_count !== 1) {
      throw new Refusal(
        `the guardrail assigned ${JSON.stringify(assigned.assigned_count)} keys, not 1`,
      );
    }
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    err(`karst-keys: ${error.message}`);
    try {
      await api("PATCH", `/keys/${hash}`, { disabled: true });
    } catch (disableError) {
      if (!(disableError instanceof Refusal)) throw disableError;
      err(`karst-keys: ${disableError.message}`);
      err(`karst-keys: key ${hash} is still enabled and outside the guardrail; disable it now`);
      return 1;
    }
    err(`karst-keys: the guardrail assignment failed, so key ${hash} disabled`);
    return 1;
  }
  out(`key  ${minted.key}`);
  out(`hash ${hash}`);
  if (linkBase !== null) out(`link ${karstKeyLink(linkBase, minted.key)}`);
  out("The key is shown only now. Hand it over; it is written nowhere.");
  return 0;
}

async function topUp(api, _config, { hash, usd }, { out }) {
  const { data: current } = await api("GET", `/keys/${hash}`);
  if (typeof current.limit !== "number") throw new Refusal(`top-up: key ${hash} has no limit`);
  // Round away float noise (0.05 + 2.5 = 2.5500000000000003); limits are dollars.
  const limit = Math.round((current.limit + usd) * 1e6) / 1e6;
  const { data: updated } = await api("PATCH", `/keys/${hash}`, { limit });
  out(`${hash} limit ${updated.limit} remaining ${updated.limit_remaining}`);
  return 0;
}

const setDisabled = (disabled) =>
  async function (api, _config, { hash }, { out }) {
    const { data } = await api("PATCH", `/keys/${hash}`, { disabled });
    out(`${hash} ${data.disabled ? "disabled" : "enabled"}`);
    return 0;
  };
const disable = setDisabled(true);
const enable = setDisabled(false);

async function list(api, _config, _args, { out }) {
  const keys = [];
  // OpenRouter pages by offset without stating a page size: read until an empty page.
  for (;;) {
    const query = `include_disabled=true&include_expired=true&workspace_id=${KARST_WORKSPACE_ID}&offset=${keys.length}`;
    const { data } = await api("GET", `/keys?${query}`);
    if (data.length === 0) break;
    keys.push(...data);
  }
  const cell = (value) => (value === null || value === undefined ? "-" : String(value));
  // A Karst key counts BYOK spend against its limit, and OpenRouter reports that spend apart, in byok_usage.
  const spent = (key) =>
    Number(((key.usage ?? 0) + (key.include_byok_in_limit ? (key.byok_usage ?? 0) : 0)).toFixed(8));
  out(["label", "hash", "limit", "usage", "remaining", "disabled"].join("\t"));
  for (const key of keys) {
    out(
      [key.name, key.hash, key.limit, spent(key), key.limit_remaining, key.disabled]
        .map(cell)
        .join("\t"),
    );
  }
  return 0;
}

async function syncModels(api, { guardrailId }, _args, { out, err }) {
  const path = `/guardrails/${guardrailId}`;
  const { data: before } = await api("GET", path);
  const { data: after } = await api("PATCH", path, {
    allowed_models: KARST_MODELS.map((model) => model.id),
  });
  // The guardrail answers with dated canonical slugs, so a rerun shows a snapshot move.
  const previous = new Set(before.allowed_models ?? []);
  const result = new Set(after.allowed_models ?? []);
  const removed = [...previous].filter((slug) => !result.has(slug));
  const added = [...result].filter((slug) => !previous.has(slug));
  for (const slug of removed) out(`- ${slug}`);
  for (const slug of added) out(`+ ${slug}`);
  out(
    removed.length + added.length === 0
      ? `allowed models unchanged (${result.size})`
      : `allowed models: ${result.size}`,
  );
  // One slug per model, or the guardrail did not take the list as sent.
  if (!Array.isArray(after.allowed_models) || result.size !== KARST_MODELS.length) {
    err(
      `karst-keys: the guardrail reports ${result.size} allowed models, ` +
        `not the ${KARST_MODELS.length} models sent`,
    );
    return 1;
  }
  return 0;
}

if (resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) {
  process.exitCode = await run(process.argv.slice(2), {
    env: readEnvFile(),
    fetch: globalThis.fetch,
    stdout: process.stdout,
    stderr: process.stderr,
  });
}
