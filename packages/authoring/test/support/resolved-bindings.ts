import { nativeFactsViewV1, type NativeFactsProjectV1 } from "@karst/nf-transform";

/**
 * What every value read of `name` in `path` resolves to, one entry per read in source order:
 * `<module path>#<declared name>` for a project declaration, `package:<specifier>#<export>` for
 * a package export, `unresolved` otherwise. This is the (file, name) pair an import binds,
 * read from the native facts the gate derives from the current NF.
 */
export function resolvedBindingsV1(
  project: NativeFactsProjectV1,
  path: string,
  name: string,
): readonly string[] {
  return nativeFactsViewV1(project)
    .references(path)
    .filter((reference) => reference.name === name)
    .map(({ value }) =>
      value.kind === "decl"
        ? `${value.key.modulePath}#${value.key.localName}${value.within.length === 0 ? "" : `@${value.within.join(".")}`}`
        : value.kind === "binding"
          ? `${value.path}#${value.binding.name}`
          : value.kind === "package"
            ? `package:${value.package}#${value.export}`
            : value.kind === "site"
              ? `${value.path}@${value.occurrence.join(".")}`
              : "unresolved",
    );
}
