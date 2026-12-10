#!/usr/bin/env node
// Self-test for karst-keys.mjs (auto-discovered by run-script-tests.mjs). Every command runs
// against a fake fetch; no case reaches OpenRouter.
import assert from "node:assert/strict";
import { test } from "node:test";

import { KARST_MODELS, KARST_WORKSPACE_ID } from "../packages/chat/src/karst-provider.ts";
import { run } from "./karst-keys.mjs";

const MANAGEMENT_KEY = "sk-or-v1-management-0123456789abcdef";
const GUARDRAIL_ID = "6d4b6a8e-0000-4000-8000-000000000001";
const HASH = "3e9c75e1".padEnd(64, "a");
const PLAINTEXT = "sk-or-v1-minted-plaintext-key";
const BASE = "https://openrouter.ai/api/v1";

const ENV = {
  OPENROUTER_MANAGEMENT_KEY: MANAGEMENT_KEY,
  OPENROUTER_KARST_WORKSPACE_ID: KARST_WORKSPACE_ID,
  OPENROUTER_KARST_GUARDRAIL_ID: GUARDRAIL_ID,
};

const json = (status, body) => ({ status, body });
const failure = (status, message) => json(status, { error: { code: status, message } });

/** A fake fetch answering `"METHOD url"` from `routes`; every call is recorded. */
function fakeFetch(routes) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    const method = init.method ?? "GET";
    const call = {
      method,
      url: String(url),
      headers: { ...init.headers },
      body: init.body === undefined ? undefined : JSON.parse(init.body),
    };
    calls.push(call);
    const route = routes[`${method} ${call.url}`];
    if (route === undefined) throw new Error(`unexpected request ${method} ${call.url}`);
    const answer = typeof route === "function" ? route(call) : route;
    return new Response(JSON.stringify(answer.body), {
      status: answer.status,
      headers: { "content-type": "application/json" },
    });
  };
  return { fetch, calls };
}

async function karstKeys(argv, { env = ENV, routes = {} } = {}) {
  const { fetch, calls } = fakeFetch(routes);
  let stdout = "";
  let stderr = "";
  const code = await run(argv, {
    env,
    fetch,
    stdout: { write: (text) => void (stdout += text) },
    stderr: { write: (text) => void (stderr += text) },
  });
  // The management key never leaves the request header, whatever the command or its outcome.
  assert.ok(!stdout.includes(MANAGEMENT_KEY), `management key on stdout: ${stdout}`);
  assert.ok(!stderr.includes(MANAGEMENT_KEY), `management key on stderr: ${stderr}`);
  for (const call of calls) {
    assert.equal(call.headers.authorization, `Bearer ${MANAGEMENT_KEY}`);
    assert.ok(!call.url.includes(MANAGEMENT_KEY));
    assert.ok(!JSON.stringify(call.body ?? null).includes(MANAGEMENT_KEY));
  }
  return { code, stdout, stderr, calls };
}

const keyData = (fields = {}) => ({
  hash: HASH,
  name: "tester-1",
  label: "sk-or-v1-min...key",
  disabled: false,
  limit: 5,
  limit_remaining: 3.5,
  usage: 1.5,
  workspace_id: KARST_WORKSPACE_ID,
  ...fields,
});

const occurrences = (text, part) => text.split(part).length - 1;

test("create mints the key, assigns it to the guardrail and prints the plaintext once", async () => {
  const result = await karstKeys(["create", "tester-1", "5", "--expires", "2026-12-31"], {
    routes: {
      [`POST ${BASE}/keys`]: json(201, { data: keyData(), key: PLAINTEXT }),
      [`POST ${BASE}/guardrails/${GUARDRAIL_ID}/assignments/keys`]: json(200, {
        assigned_count: 1,
      }),
    },
  });
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(
    result.calls.map((call) => [call.method, call.url, call.body]),
    [
      [
        "POST",
        `${BASE}/keys`,
        {
          name: "tester-1",
          limit: 5,
          limit_reset: null,
          include_byok_in_limit: true,
          expires_at: "2026-12-31T00:00:00Z",
          workspace_id: KARST_WORKSPACE_ID,
        },
      ],
      ["POST", `${BASE}/guardrails/${GUARDRAIL_ID}/assignments/keys`, { key_hashes: [HASH] }],
    ],
  );
  assert.equal(occurrences(result.stdout, PLAINTEXT), 1);
  assert.ok(!result.stderr.includes(PLAINTEXT));
  assert.ok(result.stdout.includes(HASH));
});

test("create without --expires sends expires_at null", async () => {
  const result = await karstKeys(["create", "tester-2", "0.5"], {
    routes: {
      [`POST ${BASE}/keys`]: json(201, { data: keyData(), key: PLAINTEXT }),
      [`POST ${BASE}/guardrails/${GUARDRAIL_ID}/assignments/keys`]: json(200, {
        assigned_count: 1,
      }),
    },
  });
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.calls[0].body.expires_at, null);
  assert.equal(result.calls[0].body.limit, 0.5);
});

test("create --link also prints the link that adds the key in Helm", async () => {
  const routes = {
    [`POST ${BASE}/keys`]: json(201, { data: keyData(), key: PLAINTEXT }),
    [`POST ${BASE}/guardrails/${GUARDRAIL_ID}/assignments/keys`]: json(200, { assigned_count: 1 }),
  };
  const result = await karstKeys(
    ["create", "tester-1", "5", "--link", "https://karst.example/", "--expires", "2026-12-31"],
    { routes },
  );
  assert.equal(result.code, 0, result.stderr);
  assert.match(
    result.stdout,
    new RegExp(`^link https://karst\\.example/#karst-key=${PLAINTEXT}$`, "m"),
  );
  assert.equal(result.calls[0].body.expires_at, "2026-12-31T00:00:00Z");
  // A base with its own fragment keeps it.
  const anchored = await karstKeys(
    ["create", "tester-1", "5", "--link", "https://karst.example/#top"],
    {
      routes,
    },
  );
  assert.match(
    anchored.stdout,
    new RegExp(`^link https://karst\\.example/#top&karst-key=${PLAINTEXT}$`, "m"),
  );
});

test("create disables the new key when the guardrail assignment fails", async () => {
  const result = await karstKeys(["create", "tester-1", "5"], {
    routes: {
      [`POST ${BASE}/keys`]: json(201, { data: keyData(), key: PLAINTEXT }),
      [`POST ${BASE}/guardrails/${GUARDRAIL_ID}/assignments/keys`]: failure(
        404,
        "Guardrail not found",
      ),
      [`PATCH ${BASE}/keys/${HASH}`]: json(200, { data: keyData({ disabled: true }) }),
    },
  });
  assert.notEqual(result.code, 0);
  assert.deepEqual(result.calls.at(-1).body, { disabled: true });
  assert.equal(result.calls.at(-1).method, "PATCH");
  assert.ok(!result.stdout.includes(PLAINTEXT), "a disabled key is not handed out");
  assert.ok(!result.stderr.includes(PLAINTEXT));
  assert.match(result.stderr, /404 Guardrail not found/);
  assert.match(result.stderr, new RegExp(`${HASH} disabled`));
});

test("create says the key stays enabled when the disable also fails", async () => {
  const result = await karstKeys(["create", "tester-1", "5"], {
    routes: {
      [`POST ${BASE}/keys`]: json(201, { data: keyData(), key: PLAINTEXT }),
      [`POST ${BASE}/guardrails/${GUARDRAIL_ID}/assignments/keys`]: failure(500, "boom"),
      [`PATCH ${BASE}/keys/${HASH}`]: failure(500, "still boom"),
    },
  });
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /500 still boom/);
  assert.match(result.stderr, new RegExp(`${HASH} is still enabled`));
  assert.ok(!result.stdout.includes(PLAINTEXT));
});

test("create refuses a bad label, amount, date or link before any request", async () => {
  for (const argv of [
    ["create", "Jane Doe", "5"],
    ["create", "a".repeat(65), "5"],
    ["create", "tester-1"],
    ["create", "tester-1", "0"],
    ["create", "tester-1", "five"],
    ["create", "tester-1", "0x10"],
    ["create", "tester-1", "1e3"],
    ["create", "tester-1", "-5"],
    ["create", "tester-1", ".5"],
    ["create", "tester-1", "5", "--expires", "someday"],
    ["create", "tester-1", "5", "--expires"],
    ["create", "tester-1", "5", "--link"],
    ["create", "tester-1", "5", "--link", "karst.example"],
    ["create", "tester-1", "5", "--link", "ftp://karst.example/"],
    ["create", "tester-1", "5", "--link", "https://user:pw@karst.example/"],
    ["create", "tester-1", "5", "--link", "https://a.example/", "--link", "https://b.example/"],
    ["create", "tester-1", "5", "--other", "x"],
  ]) {
    const result = await karstKeys(argv);
    assert.notEqual(result.code, 0, argv.join(" "));
    assert.equal(result.calls.length, 0, argv.join(" "));
    assert.notEqual(result.stderr, "", argv.join(" "));
  }
});

test("create treats an assignment of other than one key as failed", async () => {
  for (const answer of [{ assigned_count: 0 }, {}]) {
    const result = await karstKeys(["create", "tester-1", "5"], {
      routes: {
        [`POST ${BASE}/keys`]: json(201, { data: keyData(), key: PLAINTEXT }),
        [`POST ${BASE}/guardrails/${GUARDRAIL_ID}/assignments/keys`]: json(200, answer),
        [`PATCH ${BASE}/keys/${HASH}`]: json(200, { data: keyData({ disabled: true }) }),
      },
    });
    assert.notEqual(result.code, 0, JSON.stringify(answer));
    assert.equal(result.calls.at(-1).method, "PATCH");
    assert.deepEqual(result.calls.at(-1).body, { disabled: true });
    assert.ok(!result.stdout.includes(PLAINTEXT));
    assert.ok(!result.stderr.includes(PLAINTEXT));
    assert.match(result.stderr, /assigned/);
  }
});

test("create reports OpenRouter's status and message when minting fails", async () => {
  const result = await karstKeys(["create", "tester-1", "5"], {
    routes: { [`POST ${BASE}/keys`]: failure(401, "Invalid management key") },
  });
  assert.notEqual(result.code, 0);
  assert.equal(result.calls.length, 1);
  assert.match(result.stderr, /401 Invalid management key/);
});

test("top-up reads the key and raises its limit by the amount", async () => {
  const result = await karstKeys(["top-up", HASH, "2.5"], {
    routes: {
      [`GET ${BASE}/keys/${HASH}`]: json(200, { data: keyData({ limit: 0.05 }) }),
      [`PATCH ${BASE}/keys/${HASH}`]: (call) =>
        json(200, { data: keyData({ limit: call.body.limit, limit_remaining: 2.45 }) }),
    },
  });
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(
    result.calls.map((call) => [call.method, call.url, call.body]),
    [
      ["GET", `${BASE}/keys/${HASH}`, undefined],
      ["PATCH", `${BASE}/keys/${HASH}`, { limit: 2.55 }],
    ],
  );
  assert.match(result.stdout, /limit 2\.55/);
  assert.match(result.stdout, /remaining 2\.45/);
});

test("top-up refuses an amount that is not plain decimal dollars before any request", async () => {
  for (const amount of ["0x10", "1e3", "1.", " 1", "Infinity"]) {
    const result = await karstKeys(["top-up", HASH, amount]);
    assert.notEqual(result.code, 0, amount);
    assert.equal(result.calls.length, 0, amount);
    assert.match(result.stderr, /<usd>/, amount);
  }
});

test("top-up refuses a key without a limit", async () => {
  const result = await karstKeys(["top-up", HASH, "1"], {
    routes: { [`GET ${BASE}/keys/${HASH}`]: json(200, { data: keyData({ limit: null }) }) },
  });
  assert.notEqual(result.code, 0);
  assert.equal(result.calls.length, 1);
  assert.match(result.stderr, /no limit/);
});

test("disable and enable patch the disabled flag", async () => {
  for (const [command, disabled] of [
    ["disable", true],
    ["enable", false],
  ]) {
    const result = await karstKeys([command, HASH], {
      routes: { [`PATCH ${BASE}/keys/${HASH}`]: json(200, { data: keyData({ disabled }) }) },
    });
    assert.equal(result.code, 0, result.stderr);
    assert.deepEqual(
      result.calls.map((call) => [call.method, call.url, call.body]),
      [["PATCH", `${BASE}/keys/${HASH}`, { disabled }]],
    );
    assert.match(result.stdout, new RegExp(`${HASH} ${command}d`));
  }
});

test("a hash that is not one refuses before any request", async () => {
  for (const argv of [["disable"], ["enable", "../guardrails"], ["top-up", HASH]]) {
    const result = await karstKeys(argv);
    assert.notEqual(result.code, 0, argv.join(" "));
    assert.equal(result.calls.length, 0, argv.join(" "));
  }
});

test("list prints every key of the workspace, disabled ones included, across pages, with BYOK spend in usage", async () => {
  const page = (offset) =>
    `${BASE}/keys?include_disabled=true&include_expired=true&workspace_id=${KARST_WORKSPACE_ID}&offset=${offset}`;
  const first = Array.from({ length: 2 }, (_, index) =>
    keyData({ hash: `${index}`.padEnd(64, "b"), name: `tester-${index}` }),
  );
  const probe = keyData({
    hash: HASH,
    name: "probe-2026-11-29",
    limit: 0.05,
    usage: 0,
    byok_usage: 0.10548123,
    include_byok_in_limit: true,
    limit_remaining: 0,
    disabled: true,
  });
  const result = await karstKeys(["list"], {
    routes: {
      [`GET ${page(0)}`]: json(200, { data: first }),
      [`GET ${page(2)}`]: json(200, { data: [probe] }),
      [`GET ${page(3)}`]: json(200, { data: [] }),
    },
  });
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.calls.length, 3);
  const lines = result.stdout.trimEnd().split("\n");
  assert.equal(lines.length, 4, "a header and one line per key");
  assert.deepEqual(lines[0].split("\t"), [
    "label",
    "hash",
    "limit",
    "usage",
    "remaining",
    "disabled",
  ]);
  assert.deepEqual(lines[3].split("\t"), [
    "probe-2026-11-29",
    HASH,
    "0.05",
    "0.10548123",
    "0",
    "true",
  ]);
  assert.ok(!result.stdout.includes("sk-or-v1-min"), "OpenRouter's masked label is not shown");
});

test("sync-models writes the model list and prints the change as the guardrail's slugs", async () => {
  const before = ["openai/gpt-6.1-terra-20261001", "openai/gpt-4o-mini", "typesafe/jev-1.13"];
  const after = KARST_MODELS.map((model) =>
    model.id === "openai/gpt-6.1-terra" ? "openai/gpt-6.1-terra-20261026" : model.id,
  );
  const guardrail = `${BASE}/guardrails/${GUARDRAIL_ID}`;
  const result = await karstKeys(["sync-models"], {
    routes: {
      [`GET ${guardrail}`]: json(200, { data: { id: GUARDRAIL_ID, allowed_models: before } }),
      [`PATCH ${guardrail}`]: json(200, { data: { id: GUARDRAIL_ID, allowed_models: after } }),
    },
  });
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(
    result.calls.map((call) => [call.method, call.url, call.body]),
    [
      ["GET", guardrail, undefined],
      ["PATCH", guardrail, { allowed_models: KARST_MODELS.map((model) => model.id) }],
    ],
  );
  const lines = result.stdout.trimEnd().split("\n");
  assert.ok(lines.includes("+ openai/gpt-6.1-terra-20261026"));
  assert.ok(lines.includes("- openai/gpt-6.1-terra-20261001"));
  assert.ok(lines.includes("- openai/gpt-4o-mini"));
  assert.ok(lines.includes("+ anthropic/claude-sonnet-5.5"));
  assert.ok(!lines.includes("+ typesafe/jev-1.13"), "an unchanged slug is not a change");
});

test("sync-models fails when the guardrail does not hold one slug per model", async () => {
  const guardrail = `${BASE}/guardrails/${GUARDRAIL_ID}`;
  for (const allowed of [["openai/gpt-6.1-terra-20261026"], null, undefined]) {
    const result = await karstKeys(["sync-models"], {
      routes: {
        [`GET ${guardrail}`]: json(200, { data: { allowed_models: [] } }),
        [`PATCH ${guardrail}`]: json(200, { data: { allowed_models: allowed } }),
      },
    });
    assert.notEqual(result.code, 0, JSON.stringify(allowed));
    assert.match(result.stderr, new RegExp(`${KARST_MODELS.length} models`));
  }
});

test("sync-models says so when nothing changed", async () => {
  const slugs = KARST_MODELS.map((model) => model.id);
  const guardrail = `${BASE}/guardrails/${GUARDRAIL_ID}`;
  const result = await karstKeys(["sync-models"], {
    routes: {
      [`GET ${guardrail}`]: json(200, { data: { allowed_models: slugs } }),
      [`PATCH ${guardrail}`]: json(200, { data: { allowed_models: slugs } }),
    },
  });
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /unchanged/);
});

test("every command refuses, naming each missing variable, before any request", async () => {
  for (const argv of [
    ["create", "tester-1", "5"],
    ["top-up", HASH, "1"],
    ["disable", HASH],
    ["enable", HASH],
    ["list"],
    ["sync-models"],
  ]) {
    const result = await karstKeys(argv, {
      env: { OPENROUTER_MANAGEMENT_KEY: MANAGEMENT_KEY },
    });
    assert.notEqual(result.code, 0, argv.join(" "));
    assert.equal(result.calls.length, 0, argv.join(" "));
    assert.match(result.stderr, /OPENROUTER_KARST_WORKSPACE_ID/);
    assert.match(result.stderr, /OPENROUTER_KARST_GUARDRAIL_ID/);
    assert.doesNotMatch(result.stderr, /OPENROUTER_MANAGEMENT_KEY/);
  }
  const noKey = await karstKeys(["list"], { env: { ...ENV, OPENROUTER_MANAGEMENT_KEY: "" } });
  assert.notEqual(noKey.code, 0);
  assert.match(noKey.stderr, /OPENROUTER_MANAGEMENT_KEY/);
});

test("a workspace id other than Karst's refuses before any request", async () => {
  const result = await karstKeys(["list"], {
    env: { ...ENV, OPENROUTER_KARST_WORKSPACE_ID: "00000000-0000-4000-8000-000000000000" },
  });
  assert.notEqual(result.code, 0);
  assert.equal(result.calls.length, 0);
  assert.match(result.stderr, /00000000-0000-4000-8000-000000000000/);
  assert.match(result.stderr, new RegExp(KARST_WORKSPACE_ID));
});

test("an error that echoes the management key prints it redacted", async () => {
  const result = await karstKeys(["disable", HASH], {
    routes: { [`PATCH ${BASE}/keys/${HASH}`]: failure(401, `bad key ${MANAGEMENT_KEY}`) },
  });
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /401 bad key \[redacted\]/);
});

test("a network failure reports the request and its error", async () => {
  let stderr = "";
  const code = await run(["disable", HASH], {
    env: ENV,
    fetch: async () => {
      throw new TypeError(`fetch failed for ${MANAGEMENT_KEY}`);
    },
    stdout: { write: () => {} },
    stderr: { write: (text) => void (stderr += text) },
  });
  assert.notEqual(code, 0);
  assert.match(stderr, /PATCH \/api\/v1\/keys\/.* fetch failed/);
  assert.ok(!stderr.includes(MANAGEMENT_KEY));
});

test("no command or an unknown one prints the usage", async () => {
  for (const argv of [[], ["rotate"]]) {
    const result = await karstKeys(argv);
    assert.notEqual(result.code, 0);
    assert.equal(result.calls.length, 0);
    assert.match(result.stderr, /usage: node scripts\/karst-keys\.mjs/);
  }
});
