/** Executes the authored server option loader; the mount tests supply it as their server dispatch. */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import ts from "@typescript/typescript6";

type Options = readonly { value: string; label: string }[];

const loaders = new Map<string, { readonly javascript: string; readonly byField: boolean }>();
/**
 * The template's `loadOptions` with `relationshipOptions` injected. The holes read the `tasks`
 * collection and its `projectId` link: the form's entry name, which the forms' `loadOptions`
 * attribute takes as its argument, or the filter's `relationshipField`. The forms' attribute is an
 * optional member, kept: a form with a link entry prints it.
 */
export function relationshipLoader(template: "edit" | "create" | "field-filter",
  relationshipOptions: (options: { collection: string; field: string }) => Promise<Options>) {
  let loader = loaders.get(template);
  if (loader === undefined) {
    const source = ts.createSourceFile(`${template}.tsx`, readFileSync(resolve(process.cwd(),
      `packages/catalog/src/templates/${template}.tsx`), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    let expression: ts.Expression | undefined;
    let byField = false;
    const visit = (node: ts.Node): void => {
      if (ts.isPropertyAssignment(node) && node.name.getText(source) === "loadOptions") expression = node.initializer;
      if (ts.isJsxAttribute(node) && node.name.getText(source) === "loadOptions" && node.initializer !== undefined
        && ts.isJsxExpression(node.initializer)) {
        expression = node.initializer.expression;
        byField = true;
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    if (expression === undefined) throw new Error(`Missing ${template} relationship loader`);
    loader = {
      javascript: ts.transpileModule(`(${expression.getText(source)})`, {
        compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
      }).outputText,
      byField,
    };
    loaders.set(template, loader);
  }
  const load = runInNewContext(loader.javascript, { relationshipOptions, field: { name: "projectId" },
    optionalMember: (_enabled: boolean, value: unknown) => value,
    hole: (id: string) => id === "collection" ? "tasks" : id === "relationshipField" ? "projectId" : undefined,
  }) as (field?: string) => Promise<Options>;
  return loader.byField ? () => load("projectId") : (load as () => Promise<Options>);
}
