/**
 * KST_INSTANCE_UNRENDERED: a saved `application_write` `instance.create` with an `existing-module`
 * placement declared its component in a module where no JSX uses it (`unrendered: true` on its
 * entry), so no page shows it. The notice names it and prints the write that shows it: the
 * instance removed and created again, from its saved record, with a `jsx` placement rendered last
 * inside the component its module exports by default (`jsxPlacementOf`); a module without one
 * gets the placement to fill in.
 *
 * Pure over what the save already holds: the write's entry results and the saved modules' NF.
 */
import {
  applicationModuleStemV1,
  type ApplicationWriteEntryResultV1,
} from "@karst/authoring-surface/application-projection-contract";
import type { GateDiagnostic } from "@karst/authoring/project-authoring-wire";
import {
  catalogItemTemplateV1,
  instanceMetadataV1,
  instanceRecordFromNodeV1,
  moduleStatements,
  type JsonValue,
} from "@karst/nf-core";
import { ComponentDecl, Instance } from "@karst/nf-core/nodes";
import type { NormFile } from "@karst/nf-transform";
import { jsxPlacementOf } from "./file-page-placement.js";

type Recorded = Readonly<Record<string, JsonValue>>;
const object = (value: JsonValue | undefined): value is Recorded =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Recorded fills in the form an `instance.create` sends: each child names its template, without version pins. */
export function sentFillsV1(fills: Recorded): Recorded {
  const child = (row: Recorded): Recorded => ({
    ...(typeof row.key === "string" ? { key: row.key } : {}),
    template: catalogItemTemplateV1(row.item as string) as unknown as JsonValue,
    fills: object(row.fills) ? sentFillsV1(row.fills) : {},
  });
  return Object.fromEntries(
    Object.entries(fills).map(([slot, fill]) => [
      slot,
      !object(fill)
        ? fill
        : fill.kind === "child-template"
          ? { kind: "child-template", ...child(fill) }
          : fill.kind === "child-list" && Array.isArray(fill.items)
            ? { kind: "child-list", items: (fill.items as readonly Recorded[]).map(child) }
            : fill,
    ]),
  );
}

/** One notice per changed `instance.create` among `entries` that reports `unrendered`, read from the saved modules `files`. */
export function unrenderedNoticesV1(input: {
  readonly entries: readonly ApplicationWriteEntryResultV1[];
  readonly files: readonly NormFile[];
}): readonly GateDiagnostic[] {
  return input.entries.flatMap((entry): GateDiagnostic[] => {
    if (entry.unrendered !== true || entry.instance?.id === undefined || entry.name === undefined)
      return [];
    const { id, root } = entry.instance;
    const name = entry.name;
    const stem = root.startsWith("decl:") ? root.slice("decl:".length, root.indexOf("#")) : "";
    const file = input.files.find((row) => applicationModuleStemV1(row.path) === stem);
    if (file === undefined) return [];
    const statements = moduleStatements(file.nf);
    let record: ReturnType<typeof instanceRecordFromNodeV1> | undefined;
    for (const node of statements) {
      const marker = instanceMetadataV1(node);
      if (marker !== undefined && Instance.is(marker) && Instance.id(marker) === id)
        record = instanceRecordFromNodeV1(marker as Parameters<typeof instanceRecordFromNodeV1>[0]);
    }
    if (record === undefined) return [];
    let pageName: string | undefined;
    for (const node of statements)
      if (ComponentDecl.is(node) && node.defaultExport === true)
        pageName = ComponentDecl.name(node);
    const create = (placement: JsonValue): JsonValue => ({
      kind: "instance.create",
      template: catalogItemTemplateV1(record.item) as unknown as JsonValue,
      name,
      fills: sentFillsV1(record.fills),
      placement,
    });
    const remove = { kind: "instance.remove", id };
    const lines = [
      `Saved, but nothing renders ${name}: its existing-module placement declared it in ${file.path}, and no JSX there uses it, so no page shows it.`,
    ];
    const parent =
      pageName === undefined
        ? { path: "<module>", name: "<Component>" }
        : { path: file.path, name: pageName };
    const operations: JsonValue = [
      remove,
      create(jsxPlacementOf(parent.path, parent.name) as unknown as JsonValue),
    ];
    lines.push(
      pageName !== undefined
        ? `To show it inside ${pageName}, the component ${file.path} exports by default, send this application_write exactly as printed. It removes ${id} and creates ${name} again with the same fills in its own module, rendered last inside ${pageName}:`
        : `${file.path} exports no component by default. To show ${name}, send this application_write with <module> and <Component> replaced by the module and name of the component that should show it:`,
      JSON.stringify({ operations }),
      `Check: the status is "saved", and app_observe on the page that renders ${pageName ?? "that component"} shows ${name}.`,
    );
    return [
      {
        code: "KST_INSTANCE_UNRENDERED",
        fault: "user",
        message: lines.join("\n"),
        repair: {
          id: "render-template-instance",
          params: {
            id,
            name,
            path: file.path,
            ...(pageName === undefined ? {} : { page: pageName }),
            operations,
          },
        },
      },
    ];
  });
}
