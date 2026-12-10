import dnsPromises from "node:dns/promises";
import { createServer } from "node:http";
import { syncBuiltinESMExports } from "node:module";
import type { AddressInfo } from "node:net";
import { Bash } from "just-bash";
import { afterEach, describe, expect, test, vi } from "vitest";

import {
  agentBashNetworkOptionsV1,
  runAgentBashV1,
  type AgentBashGuidanceV1,
  type AgentBashRunInputV1,
} from "../src/agent-bash-runner";
import { agentBashFetchV1 } from "../src/agent-bash-fetch";
import { parseSourceEditRequestV1 } from "../src/source-edit-v1";

const DRAFT = [
  { path: "src/app.tsx", source: "export const tone = 'text-muted-foreground';\n" },
  { path: "src/app.css", source: "body {}\n" },
  { path: "karst.config.json", source: "{}\n" },
];
const ACCEPTED = [
  { path: "src/app.tsx", source: "export const tone = 'saved';\n" },
  DRAFT[1]!,
  DRAFT[2]!,
];
/** Project membership in miniature: source under src/, never the configuration. */
const member = (path: string) => path.startsWith("src/");
const run = (script: string, input: Partial<AgentBashRunInputV1> = {}) =>
  runAgentBashV1({
    script,
    files: DRAFT,
    acceptedFiles: ACCEPTED,
    writable: true,
    allowsWrite: member,
    network: { mode: "off" },
    ...input,
  });
function guidance(): AgentBashGuidanceV1 & {
  readonly served: (readonly [string, string | undefined])[];
} {
  const served: (readonly [string, string | undefined])[] = [];
  return {
    served,
    topics: [
      { topic: "solid", sections: ["Signals & memos", "family/dialog", ".."] },
      { topic: "storage", sections: [] },
    ],
    serve(topic, section) {
      served.push([topic, section]);
      return { text: `# ${topic}${section === undefined ? "" : ` / ${section}`}\n` };
    },
  };
}
const graph = (calls: { count: number }) => async () => {
  calls.count += 1;
  return { kind: "read" as const, graph: { rows: [{ id: "route:/" }], edges: [] } };
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("mounts", () => {
  test("/project is the observed view, /accepted the same observation's saved source, /tmp scratch", async () => {
    const result = await run(
      "pwd; cat src/app.tsx; cat /accepted/src/app.tsx; echo note > /tmp/n; cat /tmp/n",
    );
    expect(result).toMatchObject({
      outcome: "unchanged",
      exitCode: 0,
      stdout:
        "/project\nexport const tone = 'text-muted-foreground';\nexport const tone = 'saved';\nnote\n",
    });
  });

  test("/app and /guidance exist only with their providers; guidance names map to safe file names", async () => {
    expect(await run("test -e /app || test -e /guidance || echo none")).toMatchObject({
      stdout: "none\n",
    });
    const result = await run("ls /app; ls /guidance /guidance/solid /guidance/solid/family", {
      applicationGraph: graph({ count: 0 }),
      guidance: guidance(),
    });
    expect(result.stdout).toBe(
      "application.json\n/guidance:\nsolid\nsolid.md\nstorage.md\n\n/guidance/solid:\nSignals-memos.md\n_.md\nfamily\n\n" +
        "/guidance/solid/family:\ndialog.md\n",
    );
  });

  test("read-only mounts and the root refuse EROFS; non-member project paths refuse EACCES", async () => {
    const result = await run(
      "touch /accepted/src/x.ts; touch /app/x; touch /guidance/x.md; touch /x.ts; touch notes.md; rm karst.config.json; " +
        "ln -s app.tsx src/link.tsx; true",
      { applicationGraph: graph({ count: 0 }), guidance: guidance() },
    );
    expect(result).toMatchObject({ outcome: "unchanged", exitCode: 0 });
    for (const refusal of [
      "EROFS: read-only file system, write '/accepted/src/x.ts'",
      "EROFS: read-only file system, write '/app/x'",
      "EROFS: read-only file system, write '/guidance/x.md'",
      "EROFS: read-only file system, write '/x.ts'",
      "EACCES: permission denied, write '/project/notes.md'",
      "EACCES: permission denied, rm '/project/karst.config.json'",
      "EACCES: permission denied, symlink '/project/src/link.tsx'",
    ])
      expect(result.stderr).toContain(refusal);
  });

  test("a redirection into /accepted or a non-member path fails the script with the refusal", async () => {
    expect(await run("echo x > /accepted/src/app.css; echo unreachable")).toMatchObject({
      outcome: "failed",
      exitCode: 1,
      stderr: "bash: EROFS: read-only file system, write '/accepted/src/app.css'\n",
      discardedPaths: [],
    });
    expect(await run("echo x > notes.md")).toMatchObject({
      outcome: "failed",
      exitCode: 1,
      stderr: "bash: EACCES: permission denied, write '/project/notes.md'\n",
    });
  });

  test("a refusal a command reports as a missing file is named on stderr", async () => {
    const result = await run("sed -i 's/body/html/' /accepted/src/app.css");
    expect(result).toMatchObject({ outcome: "failed", exitCode: 1 });
    expect(result.stderr).toContain("EROFS: read-only file system, write '/accepted/src/app.css'");
  });

  test("the accepted view's /project refuses every mutation EACCES", async () => {
    const result = await run(
      "mkdir src/new; sed -i 's/muted/destructive/' src/app.tsx; cat src/app.tsx",
      { writable: false },
    );
    expect(result).toMatchObject({
      outcome: "unchanged",
      stdout: "export const tone = 'text-muted-foreground';\n",
    });
    expect(result.stderr).toContain("EACCES: permission denied, mkdir '/project/src/new'");
    expect(result.stderr).toContain("EACCES: permission denied, write '/project/src/app.tsx'");
  });

  test("a file written over a directory refuses EISDIR, so no child leaves the write set unseen", async () => {
    const files = [
      ...DRAFT,
      { path: "src/keep/b.ts", source: "export {}\n" },
      { path: "src/x/keep", source: "file\n" },
    ];
    const tee = await run(
      "echo y | tee src/keep > /dev/null; echo rc=$?; mv src/x/keep src/; echo rc=$?; rm src/keep; echo rc=$?",
      { files },
    );
    expect(tee).toMatchObject({ outcome: "unchanged", stdout: "rc=1\nrc=1\nrc=1\n" });
    expect(tee.stderr).toContain(
      "EISDIR: illegal operation on a directory, write '/project/src/keep'",
    );
    expect(tee.stderr).toContain(
      "EISDIR: illegal operation on a directory, mv '/project/src/keep'",
    );
    // A redirection checks for a directory itself.
    expect(await run("echo y > src/keep", { files })).toMatchObject({
      outcome: "failed",
      exitCode: 1,
      stderr: "bash: src/keep: Is a directory\n",
    });
  });

  test("/tmp refuses links, so no write reaches /project through one", async () => {
    const result = await run("ln -s /project/src /tmp/s; echo rc=$?; ls /tmp");
    expect(result).toMatchObject({ outcome: "unchanged", stdout: "rc=1\n" });
    expect(result.stderr).toContain("EACCES: permission denied, symlink '/tmp/s'");
  });

  test("guidance files are claimed over the whole mount", async () => {
    const served: AgentBashGuidanceV1 = {
      topics: [
        { topic: "a/b", sections: ["c"] },
        { topic: "a", sections: ["b/c"] },
      ],
      serve: (topic, section) => ({ text: `${topic} ${section ?? ""}\n` }),
    };
    expect(
      await run("cat /guidance/a/b/c.md /guidance/a/b/c~2.md /guidance/a/b.md", {
        guidance: served,
      }),
    ).toMatchObject({ exitCode: 0, stdout: "a b/c\na/b c\na/b \n" });
  });
});

describe("lazy mounts", () => {
  test("providers run only for the file read, and the graph once per run", async () => {
    const calls = { count: 0 };
    const served = guidance();
    // Listing names and testing existence read nothing; a stat (ls -l, find -type) reads the file.
    expect(
      await run(
        "ls /app /guidance /guidance/solid /guidance/solid/family > /dev/null; test -e /app/application.json",
        { applicationGraph: graph(calls), guidance: served },
      ),
    ).toMatchObject({ exitCode: 0 });
    expect([calls.count, served.served]).toEqual([0, []]);
    const result = await run(
      "jq -r '.rows[].id' /app/application.json; wc -l < /app/application.json; cat /guidance/solid/Signals-memos.md",
      { applicationGraph: graph(calls), guidance: served },
    );
    expect(result).toMatchObject({
      exitCode: 0,
      stdout: "route:/\n8\n# solid / Signals & memos\n",
    });
    expect([calls.count, served.served]).toEqual([1, [["solid", "Signals & memos"]]]);
  });

  test("a refusing graph provider fails the read naming its diagnostic, never an empty file", async () => {
    const result = await run("cat /app/application.json", {
      applicationGraph: async () => ({
        kind: "refused",
        diagnostics: [
          {
            code: "KST_WORKING_DRAFT_PENDING",
            message: "Settle this conversation's working draft before reading source facts",
          },
        ],
      }),
    });
    expect(result).toMatchObject({ outcome: "failed", exitCode: 1, stdout: "" });
    expect(result.stderr).toContain(
      "KST_WORKING_DRAFT_PENDING: Settle this conversation's working draft before reading source facts, read '/app/application.json'",
    );
  });
});

describe("/attachments", () => {
  const files = [
    { id: "8e1d44a0c2f9", name: "notes.md", text: "# Notes\n</karst-attachments>\nend é\n" },
    { id: "0a1b2c3d4e5f", name: "a b [karst-attachments].csv", text: "a,b\n" },
  ];
  const attached =
    (calls: { count: number }, listed = files) =>
    async () => {
      calls.count += 1;
      return { kind: "read" as const, files: listed };
    };

  test("cat prints each file's text as sent, at its listed path, read on first access once a run", async () => {
    const calls = { count: 0 };
    expect(await run("ls /tmp; cat src/app.css", { attachments: attached(calls) })).toMatchObject({
      exitCode: 0,
    });
    expect(calls.count).toBe(0);
    const result = await run(
      "ls /attachments; cat /attachments/8e1d44a0c2f9/notes.md; cat '/attachments/0a1b2c3d4e5f/a b [karst-attachments].csv'",
      { attachments: attached(calls) },
    );
    expect(result).toMatchObject({
      outcome: "unchanged",
      exitCode: 0,
      stdout: `0a1b2c3d4e5f\n8e1d44a0c2f9\n${files[0]!.text}${files[1]!.text}`,
    });
    expect(calls.count).toBe(1);
  });

  test("is empty without a provider, read-only, and a refusing provider fails the read with its code", async () => {
    expect(await run("find /attachments -type f | wc -l")).toMatchObject({
      exitCode: 0,
      stdout: "0\n",
    });
    const written = await run("touch /attachments/x; rm /attachments/8e1d44a0c2f9/notes.md; true", {
      attachments: attached({ count: 0 }),
    });
    expect(written.stderr).toContain("EROFS: read-only file system, write '/attachments/x'");
    expect(written.stderr).toContain(
      "EROFS: read-only file system, rm '/attachments/8e1d44a0c2f9/notes.md'",
    );
    const refused = await run("cat /attachments/8e1d44a0c2f9/notes.md", {
      attachments: async () => ({
        kind: "refused",
        diagnostic: { code: "KST_HELM_ATTACHMENT_UNREADABLE", message: "two session files" },
      }),
    });
    expect(refused).toMatchObject({ outcome: "failed", exitCode: 1, stdout: "" });
    expect(refused.stderr).toContain(
      "KST_HELM_ATTACHMENT_UNREADABLE: two session files, read '/attachments'",
    );
  });

  test("a file whose id or name is not one path segment is left out", async () => {
    const result = await run("find /attachments -type f | sort", {
      attachments: attached({ count: 0 }, [
        files[0]!,
        { id: "../x", name: "a.md", text: "x" },
        { id: "111111111111", name: "../escape.md", text: "x" },
        { id: "222222222222", name: "a/b.md", text: "x" },
        { id: "333333333333", name: "..", text: "x" },
      ]),
    });
    expect(result).toMatchObject({ exitCode: 0, stdout: "/attachments/8e1d44a0c2f9/notes.md\n" });
  });
});

describe("landing rule", () => {
  test("sed -i on /project is one write in the source-edit request", async () => {
    const result = await run("sed -i 's/text-muted-foreground/text-destructive/' src/app.tsx");
    expect(result).toEqual({
      stdout: "",
      stderr: "",
      exitCode: 0,
      outcome: "submit",
      request: {
        files: [
          {
            kind: "write",
            path: "src/app.tsx",
            source: "export const tone = 'text-destructive';\n",
          },
        ],
      },
    });
    if (result.outcome !== "submit") throw new Error("unreachable");
    expect(parseSourceEditRequestV1(result.request).ok).toBe(true);
  });

  test("mv is a delete plus a write; directories are not source", async () => {
    expect(await run("mv src/app.css src/main.css; mkdir -p src/empty/dir")).toMatchObject({
      outcome: "submit",
      request: {
        files: [
          { kind: "delete", path: "src/app.css" },
          { kind: "write", path: "src/main.css", source: "body {}\n" },
        ],
      },
    });
  });

  test("a non-zero exit submits nothing and lists the changed paths", async () => {
    expect(await run("echo 'export {}' > src/new.ts; rm src/app.css; false")).toMatchObject({
      outcome: "failed",
      exitCode: 1,
      discardedPaths: ["src/app.css", "src/new.ts"],
    });
  });

  test("an execution limit refuses KST_BASH_LIMIT_EXCEEDED and submits nothing", async () => {
    const result = await run("echo 'export {}' > src/new.ts; while true; do :; done");
    expect(result).toMatchObject({
      outcome: "refused",
      exitCode: 126,
      discardedPaths: ["src/new.ts"],
      diagnostic: {
        code: "KST_BASH_LIMIT_EXCEEDED",
        fault: "user",
        repair: { id: "narrow-bash-script", params: { discardedPaths: ["src/new.ts"] } },
      },
    });
    if (result.outcome !== "refused") throw new Error("unreachable");
    expect(result.diagnostic.repair?.params?.limit).toMatch(/^too many commands executed/u);
  });

  test("an abort mid-script is cancelled with nothing submitted", async () => {
    const controller = new AbortController();
    // The script's own fetch aborts the call, so the abort lands between two statements without a timer.
    const result = await run(
      "echo 'export {}' > src/new.ts; curl -s https://a.example/; echo after",
      {
        signal: controller.signal,
        network: { mode: "full" },
        fetch: async (url) => {
          controller.abort();
          return { status: 200, statusText: "OK", headers: {}, body: new Uint8Array(), url };
        },
      },
    );
    expect(result).toMatchObject({ outcome: "cancelled", discardedPaths: ["src/new.ts"] });
    expect(result.stdout).not.toContain("after");
    expect(
      await run("echo 'export {}' > src/new.ts", { signal: AbortSignal.abort() }),
    ).toMatchObject({ outcome: "cancelled", discardedPaths: [] });
  });

  test("a non-UTF-8 write after exit 0 refuses KST_BASH_WROTE_NON_UTF8", async () => {
    expect(
      await run("echo /w== | base64 -d > src/bad.ts; sed -i 's/body/html/' src/app.css"),
    ).toMatchObject({
      outcome: "refused",
      exitCode: 0,
      discardedPaths: ["src/app.css", "src/bad.ts"],
      diagnostic: {
        code: "KST_BASH_WROTE_NON_UTF8",
        repair: {
          id: "write-utf8-source",
          params: { path: "src/bad.ts", discardedPaths: ["src/app.css", "src/bad.ts"] },
        },
      },
    });
  });
});

describe("runtime", () => {
  test("sqlite3, python3 and js-exec are unavailable", async () => {
    for (const command of ["sqlite3 :memory: 'select 1'", "python3 -c 1", "js-exec -c 1"]) {
      expect(await run(command)).toMatchObject({ outcome: "failed", exitCode: 127 });
    }
  });

  test("no host environment variable reaches the script", async () => {
    process.env.KARST_AGENT_BASH_SENTINEL = "host-secret";
    try {
      const result = await run(
        'env; printenv KARST_AGENT_BASH_SENTINEL; echo "[$KARST_AGENT_BASH_SENTINEL]"',
      );
      expect(result.stdout).not.toContain("host-secret");
      expect(result.stdout).toContain("HOME=/project\n");
      expect(result.stdout).toContain("[]\n");
    } finally {
      delete process.env.KARST_AGENT_BASH_SENTINEL;
    }
  });
});

describe("network", () => {
  /** just-bash's transport for allowed requests; stubbing it keeps every request on this machine. */
  const transport = () => {
    const stub = vi.fn(
      async (_url: string | URL | Request, _init?: RequestInit) =>
        new Response("body", { status: 200 }),
    );
    vi.stubGlobal("fetch", stub);
    return stub;
  };
  const sent = (stub: ReturnType<typeof transport>) =>
    stub.mock.calls.map(([url, init]) => [
      url instanceof Request ? url.url : String(url),
      init?.method,
    ]);

  test("allowlist refuses an unlisted URL and a POST before any request", async () => {
    const stub = transport();
    const result = await run(
      "curl -s https://b.example/x; echo rc=$?; curl -s -X POST -d z https://a.example/v1/x; echo rc=$?; curl -s https://a.example/v1/x",
      { network: { mode: "allowlist", prefixes: ["https://a.example/v1/"] } },
    );
    expect(result).toMatchObject({ exitCode: 0, stdout: "rc=7\nrc=3\nbody" });
    expect(sent(stub)).toEqual([["https://a.example/v1/x", "GET"]]);
  });

  test("full passes any URL and method; off names the refusal", async () => {
    const stub = transport();
    expect(
      await run("curl -s -X POST -d z https://b.example/y", { network: { mode: "full" } }),
    ).toMatchObject({ exitCode: 0, stdout: "body" });
    expect(sent(stub)).toEqual([["https://b.example/y", "POST"]]);
    const off = await run("curl https://b.example/y");
    expect(off).toMatchObject({ outcome: "failed", exitCode: 7 });
    expect(off.stderr).toContain("network access is off for this script");
    expect(stub).toHaveBeenCalledTimes(1);
  });

  test("the native mapping", () => {
    expect(agentBashNetworkOptionsV1({ mode: "full" })).toEqual({
      network: { dangerouslyAllowFullInternetAccess: true, denyPrivateRanges: false },
    });
    expect(agentBashNetworkOptionsV1({ mode: "allowlist", prefixes: [] })).toEqual({
      network: {
        allowedUrlPrefixes: [],
        allowedMethods: ["GET", "HEAD"],
        denyPrivateRanges: false,
      },
    });
    const host = async () => {
      throw new Error("unused");
    };
    expect(agentBashNetworkOptionsV1({ mode: "allowlist", prefixes: [] }, host)).toEqual({
      fetch: host,
    });
    expect(agentBashNetworkOptionsV1({ mode: "off" }, host).fetch).not.toBe(host);
  });

  test("the private-range denial's mapping, on just-bash's layer and over a host fetch", async () => {
    expect(agentBashNetworkOptionsV1({ mode: "full", denyPrivateRanges: true })).toEqual({
      network: { dangerouslyAllowFullInternetAccess: true, denyPrivateRanges: true },
    });
    expect(
      agentBashNetworkOptionsV1({ mode: "allowlist", prefixes: [], denyPrivateRanges: true }),
    ).toEqual({
      network: { allowedUrlPrefixes: [], allowedMethods: ["GET", "HEAD"], denyPrivateRanges: true },
    });
    const host = vi.fn(async () => {
      throw new Error("unused");
    });
    const denied = agentBashNetworkOptionsV1({ mode: "full", denyPrivateRanges: true }, host);
    await expect(denied.fetch!("http://127.0.0.1/")).rejects.toThrow("Network access denied");
    expect(host).not.toHaveBeenCalled();
  });

  describe("just-bash's own layer", () => {
    const DENIED = { mode: "full", denyPrivateRanges: true } as const;

    test.each([
      "http://127.0.0.1:9/",
      "http://localhost:9/",
      "http://2130706433:9/",
      "http://10.0.0.1/",
      "http://192.168.1.1/",
      "http://169.254.169.254/",
      "http://[::1]:9/",
      "http://[::ffff:127.0.0.1]:9/",
      "http://[fd00::1]/",
    ])("a denied network refuses %s before any request", async (url) => {
      const stub = transport();
      expect(await run(`curl -sS ${url}`, { network: DENIED })).toMatchObject({
        outcome: "failed",
        exitCode: 7,
        stderr: expect.stringContaining("private/loopback IP address blocked"),
      });
      expect(stub).not.toHaveBeenCalled();
    });

    test("a denied allowlist refuses a private address its prefixes name", async () => {
      const stub = transport();
      const network = {
        mode: "allowlist",
        prefixes: ["http://10.0.0.1/"],
        denyPrivateRanges: true,
      } as const;
      expect(await run("curl -sS http://10.0.0.1/", { network })).toMatchObject({ exitCode: 7 });
      expect(stub).not.toHaveBeenCalled();
    });

    test("loopback is refused under the denial and reached without it", async () => {
      const requests: string[] = [];
      const server = createServer((request, response) => {
        requests.push(request.url!);
        response.end("served");
      });
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      try {
        expect(await run(`curl -sS ${url}/denied`, { network: DENIED })).toMatchObject({
          exitCode: 7,
        });
        expect(await run(`curl -sS ${url}/open`, { network: { mode: "full" } })).toMatchObject({
          exitCode: 0,
          stdout: "served",
        });
        expect(requests).toEqual(["/open"]);
      } finally {
        await new Promise((resolve) => server.close(resolve));
      }
    });

    test("a redirect from a public address to a private one is refused", async () => {
      // A public IP literal needs no resolution; `_fetch` keeps the request on this machine.
      const transport = vi.fn(
        async () =>
          new Response(null, { status: 302, headers: { Location: "http://127.0.0.1:9/secret" } }),
      );
      const options = agentBashNetworkOptionsV1(DENIED);
      const bash = new Bash({
        ...options,
        network: { ...options.network, _fetch: transport as typeof fetch },
      });
      expect(await bash.exec("curl -sS http://93.184.216.34/start")).toMatchObject({
        exitCode: 47,
        stderr: expect.stringContaining("Redirect target not in allow-list"),
      });
      expect(transport).toHaveBeenCalledTimes(1);
    });

    test("a hostname that resolves to a private address is refused; one that fails to resolve too", async () => {
      const stub = transport();
      const lookup = dnsPromises.lookup;
      dnsPromises.lookup = (async () => [{ address: "10.0.0.5", family: 4 }]) as never;
      syncBuiltinESMExports();
      try {
        expect(await run("curl -sS http://intranet.example/", { network: DENIED })).toMatchObject({
          exitCode: 7,
          stderr: expect.stringContaining("hostname resolves to private/loopback IP address"),
        });
        dnsPromises.lookup = (async () => {
          throw new Error("ENOTFOUND");
        }) as never;
        syncBuiltinESMExports();
        expect(await run("curl -sS http://intranet.example/", { network: DENIED })).toMatchObject({
          exitCode: 7,
          stderr: expect.stringContaining("DNS resolution failed"),
        });
      } finally {
        dnsPromises.lookup = lookup;
        syncBuiltinESMExports();
      }
      expect(stub).not.toHaveBeenCalled();
    });
  });

  test("a host failure with a BigInt or cyclic cause still names the failed request", async () => {
    const cyclic: Record<string, unknown> = {};
    cyclic["self"] = cyclic;
    for (const [thrown, text] of [
      [10n, "[object BigInt]"],
      [cyclic, "[object Object]"],
    ] as const) {
      const fetch = agentBashFetchV1({ mode: "full" }, () => Promise.reject(thrown));
      await expect(fetch("https://a.example/x")).rejects.toThrow(
        `Network request to https://a.example/x failed: ${text}`,
      );
    }
  });
});
