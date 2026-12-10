/**
 * The catalog the agent is taught under one deployment posture (`catalog-serving.ts`): with auth
 * disabled, the components that declare `requires: "authEnabled"` leave the `catalog` topic and the
 * library templates that import them leave the records `template_search`, `template_read` and fills
 * read. With auth enabled every one is served.
 */
import { describe, expect, test } from "vitest";
import { libraryTemplateRecords } from "@karst/catalog/template-tables";
import { resolveFeatureFlags } from "@karst/app-host/feature-flags";
import type { ServedGuidance } from "@karst/authoring-surface/guidance-serving";

import {
  createProjectCatalogServing,
  servedLibraryTemplateRecords,
} from "../src/catalog-serving.js";
import { servedCatalogComponents } from "../src/catalog-components.js";
import { LIBRARY_BLUEPRINT_RECORDS } from "../src/blueprints.gen.js";
import { LIBRARY_RECIPE_RECORDS } from "@karst/authoring-surface/recipes";
import { LOCAL_PROJECT_DEPLOYMENT } from "../src/local-deployment.js";

const AUTH_ENABLED = resolveFeatureFlags({ storageEnabled: true, authEnabled: true });
const AUTH_COMPONENTS = ["InviteForm", "SignInForm", "UserMenuView"];
const AUTH_TEMPLATES = [
  "InviteFormElement",
  "InviteMember",
  "SignIn",
  "SignInFormElement",
  "UserMenu",
  "UserMenuViewElement",
];

function text(served: ServedGuidance): string {
  if ("diagnostic" in served) throw new Error(JSON.stringify(served.diagnostic));
  return served.text;
}

describe("catalog posture", () => {
  const disabled = createProjectCatalogServing();
  const enabled = createProjectCatalogServing({ deployment: AUTH_ENABLED });

  test("catalog_components lists the components the posture teaches, auth ones only with auth enabled", () => {
    const names = (posture: Parameters<typeof servedCatalogComponents>[0]) =>
      servedCatalogComponents(posture).components.map((row) => row.name);
    const off = names(LOCAL_PROJECT_DEPLOYMENT);
    const on = names(AUTH_ENABLED);
    expect(off).toContain("Button");
    for (const name of AUTH_COMPONENTS) {
      expect(off).not.toContain(name);
      expect(on).toContain(name);
    }
    expect(on.filter((name) => !AUTH_COMPONENTS.includes(name))).toEqual(off);
    const button = servedCatalogComponents(LOCAL_PROJECT_DEPLOYMENT).components.find(
      (row) => row.name === "Button",
    );
    expect(button?.description.length).toBeGreaterThan(0);
  });

  test("the catalog topic serves the auth components only with auth enabled", () => {
    for (const component of AUTH_COMPONENTS) {
      const row = new RegExp(`^- ${component}( |$)`, "mu");
      expect(text(enabled.guidanceServing.serve("catalog", "directory"))).toMatch(row);
      expect(text(disabled.guidanceServing.serve("catalog", "directory"))).not.toMatch(row);
      expect(text(enabled.guidanceServing.serve("catalog", component))).toContain(component);
      expect(disabled.guidanceServing.serve("catalog", component)).toMatchObject({
        diagnostic: { code: "KST_GUIDANCE_TOPIC_NOT_FOUND" },
      });
    }
    for (const serving of [enabled, disabled]) {
      expect(serving.guidanceServing.serve("catalog")).toEqual(
        serving.guidanceServing.serve("catalog", "directory"),
      );
    }
  });

  test("both postures pin the membership surface's knowledge, and differ only in policy", () => {
    for (const serving of [disabled, enabled]) {
      expect(serving.servingProjection.catalog?.knowledgeId).toBe(
        serving.catalogSurface.knowledgeId,
      );
      expect(serving.catalogSurface.componentNames).toEqual(
        expect.arrayContaining(AUTH_COMPONENTS),
      );
    }
    expect(disabled.servingProjection.catalog?.knowledgeId).toBe(
      enabled.servingProjection.catalog?.knowledgeId,
    );
    expect(disabled.servingProjection.catalog?.policyId).not.toBe(
      enabled.servingProjection.catalog?.policyId,
    );
  });

  test("library template records withhold the auth templates only with auth disabled", () => {
    const all = libraryTemplateRecords();
    const gated = all.filter((record) => record.requires !== undefined);
    expect(gated.map((record) => record.export).sort()).toEqual(AUTH_TEMPLATES);
    expect(servedLibraryTemplateRecords(all, AUTH_ENABLED)).toEqual(all);
    expect(servedLibraryTemplateRecords(all, undefined)).toEqual(all);
    const served = servedLibraryTemplateRecords(all, LOCAL_PROJECT_DEPLOYMENT);
    expect(served).toEqual(all.filter((record) => !AUTH_TEMPLATES.includes(record.export)));
  });

  test("no library blueprint or recipe names a template a posture can withhold", () => {
    // Blueprints and recipes are not filtered by posture; this keeps that sound.
    const gated = new Set(
      libraryTemplateRecords()
        .filter((record) => record.requires !== undefined)
        .map((record) => record.export),
    );
    const named: string[] = [];
    const walk = (value: unknown): void => {
      if (Array.isArray(value)) value.forEach(walk);
      else if (value !== null && typeof value === "object") {
        for (const [key, member] of Object.entries(value)) {
          if (key === "template" && typeof member === "string") named.push(member);
          else if (
            key === "template" &&
            member !== null &&
            typeof member === "object" &&
            typeof (member as { library?: unknown }).library === "string"
          )
            named.push((member as { library: string }).library);
          walk(member);
        }
      }
    };
    walk(LIBRARY_BLUEPRINT_RECORDS);
    walk(LIBRARY_RECIPE_RECORDS);
    expect(named.length).toBeGreaterThan(0);
    expect(named.filter((name) => gated.has(name))).toEqual([]);
  });
});
