/**
 * Normalization's rule for the names a module binds (KST_RESERVED_BINDING_NAME), shared by source lowering
 * (`normalize.ts`) and the checks of kept NF (`checkKeptProjectNfV1`, `module.import.ensure`).
 * Print writes a strict external module, so a strict-mode word (`let`, `static`, `eval`, ...)
 * cannot bind; the derived identity prefixes (`__h_`/`__m_`/`__t_`/`__pc_`/`__pm_`) belong to
 * content-hash lift and prop-capture handles; and `<Show>`, `<For>`, `<Switch>`, `<Loading>` and
 * `<Errored>` always render Solid's control, so a value binding of one of those names that is not
 * Solid's own import would never be what its tag renders.
 */
import {
  isBindingNameAtom,
  isReservedDerivedIdentityName,
  isStrictModuleReferenceName,
  PLATFORM_CONTROLS,
} from "@karst/nf-core";

import { SOLID_CONTROL_SPECIFIERS } from "@karst/atlas";

import { NormalizeError } from "./proto";

/**
 * What binds the name: a value binder (declaration, parameter, pattern, loop or catch binder), a
 * type parameter, or the local of an import or re-export. An import alias may be `eval` or
 * `arguments`, which TypeScript admits there and nothing else binds; whether it may name a
 * platform control depends on its specifier (`platformControlImportRefusedV1`).
 */
export type BinderKindV1 = "value" | "type" | "import-alias";

/** Why normalization refuses `name` as a binder of `kind`, or undefined when it admits it. */
export function bindingNameRefusalV1(
  name: string,
  kind: BinderKindV1,
): "invalid" | "platform-control" | undefined {
  if (isReservedDerivedIdentityName(name)) return "invalid";
  if (kind === "value" && PLATFORM_CONTROLS.has(name)) return "platform-control";
  return (kind === "import-alias" ? isStrictModuleReferenceName(name) : isBindingNameAtom(name))
    ? undefined
    : "invalid";
}

/**
 * An import may bind a control name only as that control from `solid-js` or `@solidjs/web`.
 * `imported` is undefined for a default or namespace import.
 */
export function platformControlImportRefusedV1(
  local: string,
  specifier: string,
  imported: string | undefined,
): boolean {
  return (
    PLATFORM_CONTROLS.has(local) && !(SOLID_CONTROL_SPECIFIERS.has(specifier) && imported === local)
  );
}

/** The KST_RESERVED_BINDING_NAME refusal of `name` for `refusal`; `params` locates it in source when known. */
export function bindingNameErrorV1(
  name: string,
  refusal: "invalid" | "platform-control",
  params: Readonly<Record<string, number>> = {},
): NormalizeError {
  return new NormalizeError(
    "KST_RESERVED_BINDING_NAME",
    refusal === "invalid"
      ? `binding name ${JSON.stringify(name)} is invalid in the canonical strict external module`
      : `binding name ${JSON.stringify(name)} is reserved: <${name}> always renders the ${name} control from "solid-js"`,
    { id: "rename-declaration", params: { name, ...params } },
  );
}
