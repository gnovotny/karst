/**
 * Generic injected-capability executability at the callClosure seam.
 *
 * Compile the committed function, invoke with only its authored
 * arguments, and endow capabilities:{Store}. Imported-capability bodies
 * (`import { Store } from "test:capability"; function q() { return Store.remove(...) }`)
 * must resolve `Store` from the per-call capability endowment (same injected
 * object), not ambient discovery.
 */
import { wrapFnAsModule } from "@karst/nf-core";
import { describe, expect, test } from "vitest";

import { callClosure, compileFnClosure } from "../../src/evaluator/index";
import { nf } from "./helpers";

const STORE_IMPORT = 'import { Store } from "test:capability";\n';

describe("injected capability endowment at callClosure", () => {
  test("imported Store.remove executes when capabilities re-present Store (no param)", async () => {
    const module = await nf(
      `${STORE_IMPORT}function deleteCompany() { return Store.remove("company", "c1"); }\ndeleteCompany;`,
    );
    // Compile like the store: no ambient authority at module eval.
    const closure = compileFnClosure(module, { capabilities: {} });
    const remove = (table: string, id: string): string => {
      expect(table).toBe("company");
      expect(id).toBe("c1");
      return id;
    };
    const Store = { remove };
    // Zero authored parameters means zero positional arguments.
    const out = callClosure(closure, [], {
      budgetKind: "handler",
      capabilities: { Store },
    });
    expect(out.value).toBe("c1");
  });

  test("one authored parameter receives the actual payload while imported Store stays endowed", async () => {
    const module = await nf(
      `${STORE_IMPORT}function createCompany(data) { return Store.insert("company", data); }\ncreateCompany;`,
    );
    const closure = compileFnClosure(module, { capabilities: {} });
    const payload = { name: "Acme" };
    let seen: unknown;
    const Store = { insert: (_table: string, data: unknown) => (seen = data) };
    const out = callClosure(closure, [payload], {
      budgetKind: "handler",
      capabilities: { Store },
    });
    expect(seen).toEqual(payload);
    expect(seen).not.toBe(payload);
    expect(out.value).toEqual(payload);
    expect(out.value).not.toBe(payload);
  });

  test("multiple authored parameters bind in caller order", async () => {
    const module = await nf(
      `${STORE_IMPORT}function updateCompany(id, patch) { return Store.update("company", id, patch); }\nupdateCompany;`,
    );
    const closure = compileFnClosure(module, { capabilities: {} });
    const patch = { name: "Renamed" };
    let seen: unknown[] = [];
    const Store = {
      update: (_table: string, id: unknown, value: unknown) => {
        seen = [id, value];
        return value;
      },
    };
    const out = callClosure(closure, ["company-1", patch], {
      budgetKind: "handler",
      capabilities: { Store },
    });
    expect(seen).toEqual(["company-1", patch]);
    expect(out.value).toEqual(patch);
    expect(out.value).not.toBe(patch);
  });

  test("an authored parameter named ctx shadows the endowment and receives argument zero", async () => {
    const module = await nf("function echo(ctx) { return ctx; }\necho;");
    const closure = compileFnClosure(module, { capabilities: {} });
    const payload = { from: "caller" };
    const endowed = { from: "endowment" };
    const out = callClosure(closure, [payload], {
      budgetKind: "handler",
      capabilities: { ctx: endowed },
    });
    expect(out.value).toEqual(payload);
    expect(out.value).not.toBe(payload);
    expect(out.value).not.toBe(endowed);
  });

  test("without capabilities re-presentation imported Store is unbound (KST_UNBOUND_IDENTIFIER_AT_RUNTIME)", async () => {
    const module = await nf(
      `${STORE_IMPORT}function deleteCompany() { return Store.remove("company", "c3"); }\ndeleteCompany;`,
    );
    const closure = compileFnClosure(module, { capabilities: {} });
    expect(() =>
      callClosure(closure, [], { budgetKind: "handler", capabilities: {} }),
    ).toThrowError(/KST_UNBOUND_IDENTIFIER_AT_RUNTIME/);
  });

  test("wrapFnAsModule FuncDecl imported-Store path (committed-fn shape)", async () => {
    const root = await nf(
      `${STORE_IMPORT}function deleteCompany() { return Store.remove("company", "c4"); }`,
    );
    const funcDecl = root.children.find((c) => c.kind === "FuncDecl");
    expect(funcDecl).toBeDefined();
    const wrapped = wrapFnAsModule(funcDecl!);
    const closure = compileFnClosure(wrapped, { capabilities: {} });
    let seen = "";
    const Store = {
      remove: (table: string, id: string) => {
        seen = `${table}:${id}`;
        return id;
      },
    };
    const out = callClosure(closure, [], {
      budgetKind: "handler",
      capabilities: { Store },
    });
    expect(seen).toBe("company:c4");
    expect(out.value).toBe("c4");
  });

  test.each([
    [
      "Storage",
      `function inspect(blob) { return Storage.metadata(blob); }
inspect;
`,
    ],
    [
      "currentUser",
      `function whoAmI() { return currentUser(); }
whoAmI;
`,
    ],
  ])("free %s without import cannot be endowed at callClosure", async (_name, source) => {
    await expect(nf(source)).rejects.toMatchObject({
      code: "KST_SERVER_FUNCTION_INVALID",
      repair: { id: "fix-server-operation" },
    });
  });

  test("a local Storage shadow stays ordinary and is not endowed", async () => {
    const module = await nf(
      `function inspect(data) { const Storage = data; return Storage; }
inspect;
`,
    );
    const closure = compileFnClosure(module, { capabilities: {} });
    const forged = { metadata: () => ({ ref: "forged" }) };
    const out = callClosure(closure, ["ordinary"], {
      budgetKind: "handler",
      capabilities: { Storage: forged },
    });
    expect(out.value).toBe("ordinary");
  });

  test("a module helper currentUser() default is not executable (KST_SERVER_FUNCTION_INVALID)", async () => {
    await expect(
      nf(`import { currentUser } from "karst/auth";
function helper(f = currentUser()) { return f; }
export async function whoAmI(): Promise<{ id: string } | null> {
  "use server";
  return helper();
}
`),
    ).rejects.toMatchObject({
      code: "KST_SERVER_FUNCTION_INVALID",
      repair: { id: "fix-server-operation" },
    });
  });

  test("a module helper Storage.delete default is not executable (KST_SERVER_FUNCTION_INVALID)", async () => {
    await expect(
      nf(`import { Storage } from "karst/storage";
function helper(x = Storage.delete({ ref: "secret" })) { return x; }
export async function whoAmI(): Promise<string> {
  "use server";
  return helper();
}
`),
    ).rejects.toMatchObject({
      code: "KST_SERVER_FUNCTION_INVALID",
      repair: { id: "fix-server-operation" },
    });
  });

  test("top-level Storage.delete beside a server function is not executable (KST_SERVER_FUNCTION_INVALID)", async () => {
    await expect(
      nf(`import { Storage } from "karst/storage";
Storage.delete({ ref: "secret" });
export async function whoAmI(): Promise<string> {
  "use server";
  return "ok";
}
`),
    ).rejects.toMatchObject({
      code: "KST_SERVER_FUNCTION_INVALID",
      repair: { id: "fix-server-operation" },
    });
  });

  test("top-level currentUser() beside a server function is not executable (KST_SERVER_FUNCTION_INVALID)", async () => {
    await expect(
      nf(`import { currentUser } from "karst/auth";
currentUser();
export async function whoAmI(): Promise<string> {
  "use server";
  return "ok";
}
`),
    ).rejects.toMatchObject({
      code: "KST_SERVER_FUNCTION_INVALID",
      repair: { id: "fix-server-operation" },
    });
  });

  test("an uncalled helper currentUser() default is not executable (KST_SERVER_FUNCTION_INVALID)", async () => {
    await expect(
      nf(`import { currentUser } from "karst/auth";
function helper(f = currentUser()) { return f; }
export async function whoAmI(): Promise<string> {
  "use server";
  return "ok";
}
`),
    ).rejects.toMatchObject({
      code: "KST_SERVER_FUNCTION_INVALID",
      repair: { id: "fix-server-operation" },
    });
  });

  test("an uncalled helper Storage.delete default is not executable (KST_SERVER_FUNCTION_INVALID)", async () => {
    await expect(
      nf(`import { Storage } from "karst/storage";
function helper(x = Storage.delete({ ref: "secret" })) { return x; }
export async function whoAmI(): Promise<string> {
  "use server";
  return "ok";
}
`),
    ).rejects.toMatchObject({
      code: "KST_SERVER_FUNCTION_INVALID",
      repair: { id: "fix-server-operation" },
    });
  });

  test.each([
    [
      "a same-name helper param default currentUser()",
      `import { currentUser } from "karst/auth";
function helper(currentUser = currentUser()) { return currentUser; }
export async function whoAmI(): Promise<string> {
  "use server";
  return "ok";
}
`,
    ],
    [
      "a same-name const initializer Storage.delete",
      `import { Storage } from "karst/storage";
const Storage = Storage.delete({ ref: "secret" });
export async function whoAmI(): Promise<string> {
  "use server";
  return "ok";
}
`,
    ],
    [
      "a same-name shorthand destructure currentUser",
      `import { currentUser } from "karst/auth";
const { currentUser } = { currentUser };
export async function whoAmI(): Promise<string> {
  "use server";
  return "ok";
}
`,
    ],
    [
      "a same-name object-pattern default currentUser()",
      `import { currentUser } from "karst/auth";
function helper({ currentUser = currentUser() }) { return currentUser; }
export async function whoAmI(): Promise<string> {
  "use server";
  return "ok";
}
`,
    ],
    [
      "a same-name helper param default IIFE currentUser()",
      `import { currentUser } from "karst/auth";
function helper(currentUser = (() => currentUser())()) { return currentUser; }
export async function whoAmI(): Promise<string> {
  "use server";
  return "ok";
}
`,
    ],
    [
      "a same-name helper param default IIFE Storage.delete",
      `import { Storage } from "karst/storage";
function helper(Storage = (() => Storage.delete({ ref: "secret" }))()) { return Storage; }
export async function whoAmI(): Promise<string> {
  "use server";
  return "ok";
}
`,
    ],
    [
      "a same-name object-pattern default IIFE currentUser()",
      `import { currentUser } from "karst/auth";
function helper({ currentUser = (() => currentUser())() }) { return currentUser; }
export async function whoAmI(): Promise<string> {
  "use server";
  return "ok";
}
`,
    ],
    [
      "a same-name object-pattern default IIFE Storage.delete",
      `import { Storage } from "karst/storage";
function helper({ Storage = (() => Storage.delete({ ref: "secret" }))() }) { return Storage; }
export async function whoAmI(): Promise<string> {
  "use server";
  return "ok";
}
`,
    ],
    [
      "a same-name const initializer IIFE currentUser()",
      `import { currentUser } from "karst/auth";
const currentUser = (() => currentUser())();
export async function whoAmI(): Promise<string> {
  "use server";
  return "ok";
}
`,
    ],
    [
      "a same-name const initializer IIFE Storage.delete",
      `import { Storage } from "karst/storage";
const Storage = (() => Storage.delete({ ref: "secret" }))();
export async function whoAmI(): Promise<string> {
  "use server";
  return "ok";
}
`,
    ],
    [
      "a same-name VarDecl object-pattern default IIFE currentUser()",
      `import { currentUser } from "karst/auth";
const { currentUser = (() => currentUser())() } = {};
export async function whoAmI(): Promise<string> {
  "use server";
  return "ok";
}
`,
    ],
    [
      "a same-name hoisted helper currentUser()",
      `import { currentUser } from "karst/auth";
const currentUser = inner();
function inner() { return currentUser(); }
export async function whoAmI(): Promise<string> {
  "use server";
  return "ok";
}
`,
    ],
    [
      "a same-name hoisted helper Storage.delete",
      `import { Storage } from "karst/storage";
const Storage = inner();
function inner() { return Storage.delete({ ref: "secret" }); }
export async function whoAmI(): Promise<string> {
  "use server";
  return "ok";
}
`,
    ],
  ])("%s is not executable (KST_SERVER_FUNCTION_INVALID)", async (_label, source) => {
    await expect(nf(withServerRead(source))).rejects.toMatchObject({
      code: "KST_SERVER_FUNCTION_INVALID",
      repair: { id: "fix-server-operation" },
    });
  });

  test("the added server reads alone are admitted", async () => {
    for (const head of [
      'import { currentUser } from "karst/auth";\n',
      'import { Storage } from "karst/storage";\n',
    ]) {
      await expect(nf(withServerRead(`${head}export const one = 1;\n`))).resolves.toBeDefined();
    }
  });
});

/**
 * A same-name binding shadows the import inside its own scope, where no value position reads the
 * import, which is then a type binding. An admitted server read keeps it a value binding, so the
 * shadowed construct is what the placement check refuses.
 */
function withServerRead(source: string): string {
  return source.includes('"karst/auth"')
    ? `${source}export async function who(): Promise<string> {
  "use server";
  return String(await currentUser());
}
`
    : `${source}export async function drop(): Promise<void> {
  "use server";
  await Storage.delete({ ref: "other" });
}
`;
}
