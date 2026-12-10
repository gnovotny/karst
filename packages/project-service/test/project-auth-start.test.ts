// `.env` credentials, coded refusals and the admin link's origin, around a stand-in for the opened
// auth module. The real module is `packages/auth/test`; the real start is
// `packages/cli/test/dev-auth-start.test.ts`.
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AccountStoreRefusal, type ProjectAuth } from "@karst/auth";
import type { EntityStatement } from "@karst/nf-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { KarstConfiguration } from "../src/definition.js";
import {
  isProjectDiagnosticError,
  type ProjectDiagnosticError,
} from "@karst/authoring-surface/project-diagnostic";
import {
  acceptedCollectionListing,
  acceptedRulesUnheldRoles,
  createProjectUserAssertionKey,
  projectUserAssertionSigner,
  oidcClientSecretName,
  startProjectAuth,
  projectAuthStartupLines,
  projectAuthStatement,
} from "../src/project-auth-start.js";
import type { ProjectAuthModule } from "../src/project-auth-module.js";

const SMTP = { host: "mail.example.test", port: 587, from: "karst@example.test" };
const PROVIDER = {
  id: "my-idp",
  discoveryUrl: "https://idp.example.test/.well-known/openid-configuration",
  clientId: "client",
};
const SECRET_VALUE = "value-that-must-never-print";

let directory: string;
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "karst-auth-start-"));
});
afterEach(() => rm(directory, { recursive: true, force: true }));

const configuration = (auth: KarstConfiguration["auth"]) =>
  ({ auth: { enabled: true, ...auth } }) as KarstConfiguration;

function fakeAuth(overrides: Partial<ProjectAuth> = {}): ProjectAuth {
  return {
    handle: async () => new Response(),
    readSession: async () => null,
    isLoginCookie: () => false,
    issueAdminLink: async () => "/__karst/sign-in?invite=token",
    accounts: {} as ProjectAuth["accounts"],
    close: () => undefined,
    ...overrides,
  };
}

/** An auth module that records what it was opened with. */
function fakeModule(open: ProjectAuthModule["openProjectAuth"] = async () => fakeAuth()) {
  const openProjectAuth = vi.fn(open);
  const load = vi.fn(
    async () => ({ AccountStoreRefusal, openProjectAuth }) as unknown as ProjectAuthModule,
  );
  return { load, openProjectAuth };
}

async function open(
  auth: KarstConfiguration["auth"],
  env: string,
  module = fakeModule(),
  input: { readonly advertisedOrigin?: string; readonly bindHost?: string } = {},
) {
  const environmentPath = join(directory, ".env");
  await writeFile(environmentPath, env);
  const started = await startProjectAuth({
    configuration: configuration(auth),
    stateDirectory: join(directory, "state/auth"),
    environmentPath,
    browserPort: 4173,
    writeTerminal: () => undefined,
    loadModule: module.load,
    ...input,
  });
  return { started, options: module.openProjectAuth.mock.calls[0]![0], module };
}

async function refusal(run: Promise<unknown>): Promise<ProjectDiagnosticError> {
  const error = await run.then(
    () => undefined,
    (cause: unknown) => cause,
  );
  expect(isProjectDiagnosticError(error), String(error)).toBe(true);
  return error as ProjectDiagnosticError;
}

describe("auth credentials", () => {
  it("names a client secret from the provider id", () => {
    expect(oidcClientSecretName("my-idp")).toBe("KARST_AUTH_OIDC_MY_IDP_CLIENT_SECRET");
  });

  it("resolves SMTP credentials as a pair and OIDC secrets from .env", async () => {
    const { options } = await open(
      { mail: SMTP, oidc: [PROVIDER] },
      `KARST_AUTH_SMTP_USER=someone\nKARST_AUTH_SMTP_PASSWORD=${SECRET_VALUE}\nKARST_AUTH_OIDC_MY_IDP_CLIENT_SECRET=client-secret\n`,
    );
    expect(options.mail).toEqual({ ...SMTP, user: "someone", password: SECRET_VALUE });
    expect(options.oidc).toEqual([{ ...PROVIDER, clientSecret: "client-secret" }]);
    expect(options.signup).toBe("invite");
    expect(options.stateDirectory).toBe(join(directory, "state/auth"));
  });

  it("opens SMTP with no credentials, console mail and no provider", async () => {
    expect((await open({ mail: SMTP }, "")).options.mail).toEqual(SMTP);
    vi.clearAllMocks();
    const consoleMail = await open({ mail: "console", signup: "open" }, "");
    expect(consoleMail.options.mail).toBe("console");
    expect(consoleMail.options.signup).toBe("open");
    expect(consoleMail.options).not.toHaveProperty("oidc");
  });

  it.each([
    ["no secret", { oidc: [PROVIDER] }, "", "KARST_AUTH_OIDC_MY_IDP_CLIENT_SECRET"],
    [
      "an empty secret",
      { oidc: [PROVIDER] },
      "KARST_AUTH_OIDC_MY_IDP_CLIENT_SECRET=\n",
      "KARST_AUTH_OIDC_MY_IDP_CLIENT_SECRET",
    ],
    [
      "SMTP user alone",
      { mail: SMTP },
      `KARST_AUTH_SMTP_USER=${SECRET_VALUE}\n`,
      "KARST_AUTH_SMTP_PASSWORD",
    ],
    [
      "SMTP password alone",
      { mail: SMTP },
      `KARST_AUTH_SMTP_PASSWORD=${SECRET_VALUE}\n`,
      "KARST_AUTH_SMTP_USER",
    ],
  ] as const)(
    "refuses KST_AUTH_CREDENTIAL_MISSING for %s, before loading anything",
    async (_, auth, env, name) => {
      const module = fakeModule();
      const error = await refusal(open(auth, env, module));
      expect(error.code).toBe("KST_AUTH_CREDENTIAL_MISSING");
      expect(error.fault).toBe("user");
      expect(error.repair).toEqual({
        id: "set-auth-credential",
        params: { path: join(directory, ".env"), name },
      });
      expect(error.message).toContain(name);
      expect(JSON.stringify([error.message, error.repair])).not.toContain(SECRET_VALUE);
      expect(module.load).not.toHaveBeenCalled();
    },
  );

  it("does not take a credential from the process environment", async () => {
    process.env.KARST_AUTH_OIDC_MY_IDP_CLIENT_SECRET = SECRET_VALUE;
    try {
      expect((await refusal(open({ oidc: [PROVIDER] }, ""))).code).toBe(
        "KST_AUTH_CREDENTIAL_MISSING",
      );
    } finally {
      delete process.env.KARST_AUTH_OIDC_MY_IDP_CLIENT_SECRET;
    }
  });
});

describe("roles an accepted rule names", () => {
  const entity = (name: string, access: unknown) =>
    ({ stmt: "entity", name, fields: {}, access }) as unknown as EntityStatement;
  const accepted = [
    entity("invoice", {
      read: { any: [{ role: "accountant" }, { role: ["staff", "auditor"] }, { role: "admin" }] },
      fields: { status: { write: { role: "auditor" } } },
    }),
    entity("team", { read: { role: "author" }, write: "none" }),
    { stmt: "entity", name: "plain", fields: {} } as EntityStatement,
  ];

  it("names each role auth.roles no longer lists, once, where a rule first names it", () => {
    expect(acceptedRulesUnheldRoles(accepted, ["staff"])).toEqual([
      "accountant (invoice.access.read.any.0.role)",
      "auditor (invoice.access.read.any.1.role.1)",
    ]);
    expect(acceptedRulesUnheldRoles(accepted, ["accountant", "staff", "auditor"])).toEqual([]);
  });

  it("adds a startup line only when one exists, and names no line with none", () => {
    const listing = acceptedCollectionListing(accepted);
    expect(projectAuthStartupLines(listing)).toHaveLength(2);
    const lines = projectAuthStartupLines(listing, acceptedRulesUnheldRoles(accepted, []));
    expect(lines).toHaveLength(3);
    expect(lines.at(-1)).toContain("nobody holds these roles");
    expect(lines.at(-1)).toContain("accountant (invoice.access.read.any.0.role)");
  });
});

describe("auth statement", () => {
  const entity = (name: string, access?: unknown) =>
    ({
      stmt: "entity",
      name,
      fields: {},
      ...(access === undefined ? {} : { access }),
    }) as EntityStatement;
  const rule = { read: "public" };
  const none = [entity("orders"), entity("customers")];
  const some = [entity("orders", rule), entity("customers"), entity("audit")];
  const all = [entity("orders", rule), entity("customers", { write: "none" })];

  it("lists the collections with no access, sorted, and counts the rest", () => {
    expect(acceptedCollectionListing(none)).toEqual({ open: ["customers", "orders"], ruled: 0 });
    expect(acceptedCollectionListing(some)).toEqual({ open: ["audit", "customers"], ruled: 1 });
    expect(acceptedCollectionListing(all)).toEqual({ open: [], ruled: 2 });
    expect(acceptedCollectionListing([])).toEqual({ open: [], ruled: 0 });
  });

  it.each([
    ["no rule", none, "no access: customers, orders; none declares access"],
    ["some rules", some, "no access: audit, customers; 1 declare access"],
    ["all rules", all, "every collection declares access (2)"],
    ["no collections", [], "no collections"],
  ] as const)("startup output for %s", (_, entities, tail) => {
    const lines = projectAuthStartupLines(acceptedCollectionListing(entities));
    const [gates, access] = lines;
    expect(lines).toHaveLength(2);
    expect(gates).toBe("auth: gates Studio, chats and control routes by role");
    expect(access).toMatch(
      /^access rules: bind application paths on the collections that declare access;/u,
    );
    expect(access).toContain(
      "a collection with no access stays open to every caller, signed out included",
    );
    expect(access).toMatch(new RegExp(`; ${tail.replace(/[()]/gu, "\\$&")}$`, "u"));
    expect(access).not.toContain("not protected");
    expect(lines.join("\n")).not.toContain("program");
  });

  it("says when the collections could not be read", () => {
    expect(projectAuthStartupLines(null)[1]).toMatch(/; collections could not be read$/u);
  });

  it("caps the terminal's names and counts the rest", () => {
    const names = Array.from({ length: 25 }, (_, index) => `c${String(index).padStart(2, "0")}`);
    const line = projectAuthStartupLines(
      acceptedCollectionListing(names.map((name) => entity(name))),
    )[1]!;
    expect(line).toContain("c19, and 5 more; none declares access");
    expect(line).not.toContain("c20");
  });

  it("carries fixed lines and the listing to Helm, capped at 200 names", () => {
    const statement = projectAuthStatement(acceptedCollectionListing(some));
    expect(statement.collections).toEqual({ open: ["audit", "customers"], ruled: 1 });
    const startup = projectAuthStartupLines(null);
    expect(statement.lines).toEqual([
      startup[0],
      startup[1]!.replace(/; collections could not be read$/u, ""),
    ]);
    expect(JSON.stringify(statement.lines)).not.toContain("audit");
    expect(statement).not.toHaveProperty("omitted");
    expect(projectAuthStatement(null).collections).toBeNull();
    const names = Array.from({ length: 600 }, (_, index) => `c${String(index)}`);
    const many = projectAuthStatement(acceptedCollectionListing(names.map((name) => entity(name))));
    expect(many.collections?.open).toHaveLength(200);
    expect(many.omitted).toBe(400);
  });
});

describe("assertion signer", () => {
  it("names the project instance as the audience, with a new key per opening of the service", async () => {
    const signer = await projectUserAssertionSigner(
      await createProjectUserAssertionKey("pii1_instance"),
    );
    const other = await projectUserAssertionSigner(
      await createProjectUserAssertionKey("pii1_instance"),
    );
    expect(signer.verification.audience).toBe("pii1_instance");
    expect(signer.verification.publicKey).not.toBe(other.verification.publicKey);
    const { createUserAssertionVerifier } = await import("@karst/app-host/user-assertion");
    const now = Date.now();
    const claims = {
      sub: "u",
      sid: "s",
      name: "",
      email: "u@example.test",
      platformRole: null,
      roles: [],
    };
    const token = signer.mint(claims, now);
    expect(createUserAssertionVerifier(signer.verification)(token, now)).toEqual({
      sub: "u",
      sid: "s",
      name: "",
      email: "u@example.test",
      platformRole: null,
      roles: [],
    });
    expect(createUserAssertionVerifier(other.verification)(token, now)).toBeNull();
  });
});

describe("coded refusals", () => {
  it("codes a module that does not load", async () => {
    const module = fakeModule();
    module.load.mockRejectedValueOnce(new Error("broken install"));
    const error = await refusal(open({}, "", module));
    expect([error.code, error.repair]).toEqual([
      "KST_ACCOUNT_STORE_UNAVAILABLE",
      { id: "report-system-fault", params: { reason: "load-failed" } },
    ]);
    expect(error.message).toContain("broken install");
  });

  it("carries a store refusal's reason and recovery", async () => {
    const stateDirectory = join(directory, "state/auth");
    const error = await refusal(
      open(
        {},
        "",
        fakeModule(async () => {
          throw new AccountStoreRefusal(stateDirectory, "format-version", "store format 99");
        }),
      ),
    );
    expect([error.code, error.repair.params]).toEqual([
      "KST_ACCOUNT_STORE_UNAVAILABLE",
      { reason: "format-version" },
    ]);
    expect(error.message).toContain(`delete ${stateDirectory}`);
  });

  it("codes any other opening failure", async () => {
    const error = await refusal(
      open(
        {},
        "",
        fakeModule(async () => {
          throw new Error("the library did not start");
        }),
      ),
    );
    expect([error.code, error.repair.params]).toEqual([
      "KST_ACCOUNT_STORE_UNAVAILABLE",
      { reason: "open-failed" },
    ]);
  });

  it("closes the store when the admin link cannot be written", async () => {
    const close = vi.fn();
    const error = await refusal(
      open(
        {},
        "",
        fakeModule(async () =>
          fakeAuth({
            close,
            issueAdminLink: async () => {
              throw new Error("read-only store");
            },
          }),
        ),
      ),
    );
    expect([error.code, error.repair.params]).toEqual([
      "KST_ACCOUNT_STORE_UNAVAILABLE",
      { reason: "store-fault" },
    ]);
    expect(close).toHaveBeenCalledOnce();
  });
});

describe("admin link origin", () => {
  it.each([
    [{}, "http://127.0.0.1:4173"],
    [{ bindHost: "0.0.0.0" }, "http://127.0.0.1:4173"],
    [{ bindHost: "192.168.1.5" }, "http://192.168.1.5:4173"],
    [
      { bindHost: "0.0.0.0", advertisedOrigin: "https://karst.example.test" },
      "https://karst.example.test",
    ],
  ])("%j serves the link at %s", async (input, origin) => {
    const { started } = await open({}, "", fakeModule(), input);
    expect(started.adminLink).toBe(`${origin}/__karst/sign-in?invite=token`);
  });

  it("has none once an admin exists", async () => {
    const { started } = await open(
      {},
      "",
      fakeModule(async () => fakeAuth({ issueAdminLink: async () => null })),
    );
    expect(started.adminLink).toBeNull();
  });
});
