import { describe, expect, it } from "vitest";
import { embeddedTemplate, projectManifest } from "../src/create-templates";

describe("created-project type generation", () => {
  it.each(["npm", "pnpm"] as const)("runs generation first for %s build", (manager) => {
    const manifest = JSON.parse(projectManifest("app", "file:karst.tgz", manager, "12.3.4", []));
    expect(manifest.scripts.types).toBe("karst types");
    // A created project declares no TypeScript, so it has no `tsc` typecheck script.
    expect(manifest.scripts).not.toHaveProperty("typecheck");
    expect(manifest.scripts.build).toBe("karst types && vite build");
    expect(manifest.dependencies["drizzle-orm"]).toBe("1.0.0-rc.5");
    const template = embeddedTemplate("app", "file:karst.tgz", manager, "12.3.4", undefined, []);
    const ignored = template.files.find((file) => file.path === ".gitignore")?.content.split("\n");
    expect(ignored).toContain("karst-env.d.ts");
    // The project's secrets.
    expect(ignored).toContain(".env");
    expect(template.files.find((file) => file.path === "TYPES.md")?.content).toContain(
      "with Karst stopped",
    );
  });
});
