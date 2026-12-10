// The app stylesheet's rules: which sheet is the app's, the preset import, the default mode and
// the theme read that the project facts and app.update results report.
import { describe, expect, test } from "vitest";

import {
  appDefaultMode,
  appThemePreset,
  AppStylesheetFormError,
  importsCatalogTheme,
  readAppThemeV1,
  withAppDefaultMode,
  withAppThemeDeclaration,
  withAppThemePreset,
} from "../src/app-stylesheet";
import { APP_FONT_STACKS_V1 } from "../src/app-settings";

const STARTER = `@import "tailwindcss";
@import "karst/catalog/theme.css";

@layer base {
  body {
    margin: 0;
  }
}
`;

describe("the app stylesheet", () => {
  test("is the one importing the catalog theme", () => {
    expect(importsCatalogTheme(`@import "tailwindcss";\n@import "karst/catalog/theme.css";`)).toBe(
      true,
    );
    expect(importsCatalogTheme(`@import 'karst/catalog/theme.css';`)).toBe(true);
    expect(importsCatalogTheme(`@import "tailwindcss";\n.a { color: red; }`)).toBe(false);
    expect(importsCatalogTheme(`@import "karst/catalog/themes/mono.css";`)).toBe(false);
    // An import inside a comment is no import.
    expect(importsCatalogTheme(`/* @import "karst/catalog/theme.css"; */\n.a {}`)).toBe(false);
  });
});

describe("the preset import", () => {
  test("add: directly after the catalog theme import", () => {
    const added = withAppThemePreset(STARTER, "violet-bloom");
    expect(added).toBe(
      STARTER.replace(
        `@import "karst/catalog/theme.css";`,
        `@import "karst/catalog/theme.css";\n@import "karst/catalog/themes/violet-bloom.css";`,
      ),
    );
    expect(appThemePreset(STARTER)).toBeNull();
    expect(appThemePreset(added)).toBe("violet-bloom");
  });

  test("replace: the old import goes, the new one takes its place", () => {
    const replaced = withAppThemePreset(withAppThemePreset(STARTER, "violet-bloom"), "mono");
    expect(replaced).toBe(withAppThemePreset(STARTER, "mono"));
    expect(appThemePreset(replaced)).toBe("mono");
  });

  test("replace: imports anywhere else all go, and the last one is what reads", () => {
    const scattered = `${STARTER}@import "karst/catalog/themes/doom-64.css";\n.x { color: red; } @import 'karst/catalog/themes/mono.css';\n`;
    expect(appThemePreset(scattered)).toBe("mono");
    expect(withAppThemePreset(scattered, "caffeine")).toBe(
      `${withAppThemePreset(STARTER, "caffeine")}.x { color: red; } \n`,
    );
  });

  test("a commented import is neither read nor removed", () => {
    const commented = `${STARTER}/* @import "karst/catalog/themes/mono.css"; */\n`;
    expect(appThemePreset(commented)).toBeNull();
    expect(withAppThemePreset(commented, null)).toBe(commented);
  });

  test("remove: back to the text without it", () => {
    expect(withAppThemePreset(withAppThemePreset(STARTER, "violet-bloom"), null)).toBe(STARTER);
    expect(withAppThemePreset(STARTER, null)).toBe(STARTER);
  });

  test("a theme import in another form refuses, read and write: a preset beside it might not show", () => {
    for (const odd of [
      '@import url("karst/catalog/themes/mono.css");',
      '@import "karst/catalog/themes/mono.css" layer(theme);',
    ]) {
      const text = `${STARTER}${odd}\n`;
      expect(() => appThemePreset(text), odd).toThrow(AppStylesheetFormError);
      expect(() => withAppThemePreset(text, "nature"), odd).toThrow(AppStylesheetFormError);
      expect(() => readAppThemeV1(text), odd).toThrow(AppStylesheetFormError);
    }
  });

  test("the same preset again changes nothing, also after an import that shared its line", () => {
    const shared =
      '@import "tailwindcss";\n@import "karst/catalog/theme.css"; @import "karst/catalog/themes/mono.css";\n';
    const once = withAppThemePreset(shared, "nature");
    expect(appThemePreset(once)).toBe("nature");
    expect(withAppThemePreset(once, "nature")).toBe(once);
    const placed = withAppThemePreset(STARTER, "mono");
    expect(withAppThemePreset(placed, "mono")).toBe(placed);
  });

  test("a stylesheet without the catalog theme import takes no preset", () => {
    expect(() => withAppThemePreset(".a { color: red; }", "mono")).toThrow(AppStylesheetFormError);
    expect(() => withAppThemePreset('/* @import "karst/catalog/theme.css"; */', "mono")).toThrow(
      AppStylesheetFormError,
    );
    // A commented import is no anchor.
    expect(withAppThemePreset(`/* @import "karst/catalog/theme.css"; */\n${STARTER}`, "mono")).toBe(
      `/* @import "karst/catalog/theme.css"; */\n${withAppThemePreset(STARTER, "mono")}`,
    );
  });
});

describe("the default mode declaration", () => {
  test("none is system; a known value reads, an unknown one or an unreadable sheet is system", () => {
    expect(appDefaultMode(STARTER)).toBe("system");
    expect(appDefaultMode(`:root { --karst-color-mode: dark; }`)).toBe("dark");
    expect(appDefaultMode(`:root { --karst-color-mode:light }`)).toBe("light");
    expect(appDefaultMode(`:root { --karst-color-mode: sepia; }`)).toBe("system");
    expect(appDefaultMode(`:root { --karst-color-mode: dark; } /* open`)).toBe("system");
  });

  test("set: a :root rule at the end, or the :root rule app.update writes", () => {
    const set = withAppDefaultMode(STARTER, "dark");
    expect(set).toBe(`${STARTER}\n:root {\n  --karst-color-mode: dark;\n}\n`);
    expect(appDefaultMode(set)).toBe("dark");
    expect(withAppDefaultMode("a {}", "light")).toBe(
      "a {}\n\n:root {\n  --karst-color-mode: light;\n}\n",
    );
    const radius = withAppThemeDeclaration(STARTER, ":root", "--radius", "1rem");
    expect(withAppDefaultMode(radius, "dark")).toBe(
      `${STARTER}\n:root {\n  --radius: 1rem;\n  --karst-color-mode: dark;\n}\n`,
    );
  });

  test("replace: the value changes in place, inside a rule with other declarations too", () => {
    expect(withAppDefaultMode(withAppDefaultMode(STARTER, "dark"), "light")).toBe(
      withAppDefaultMode(STARTER, "light"),
    );
    const shared = `${STARTER}:root {\n  --brand: red;\n  --karst-color-mode: dark;\n}\n`;
    expect(withAppDefaultMode(shared, "light")).toBe(
      `${STARTER}:root {\n  --brand: red;\n  --karst-color-mode: light;\n}\n`,
    );
  });

  test("replace: of several, the last keeps the value and the others go", () => {
    const twice = `${STARTER}:root { --karst-color-mode: light; }\n:root {\n  --brand: red;\n  --karst-color-mode: dark;\n}\n`;
    expect(withAppDefaultMode(twice, "light")).toBe(
      `${STARTER}:root {\n  --brand: red;\n  --karst-color-mode: light;\n}\n`,
    );
  });

  test("remove: System removes the declaration, and a rule that held only it", () => {
    expect(withAppDefaultMode(withAppDefaultMode(STARTER, "dark"), "system")).toBe(STARTER);
    const shared = `${STARTER}:root {\n  --brand: red;\n  --karst-color-mode: dark;\n}\n`;
    expect(withAppDefaultMode(shared, "system")).toBe(`${STARTER}:root {\n  --brand: red;\n}\n`);
    expect(withAppDefaultMode(STARTER, "system")).toBe(STARTER);
  });

  test("a root rule that outweighs :root refuses", () => {
    expect(() =>
      withAppDefaultMode(`${STARTER}html { --karst-color-mode: light !important; }\n`, "dark"),
    ).toThrow(AppStylesheetFormError);
  });
});

describe("the theme read", () => {
  test("the starter states the default theme, system mode and no overrides", () => {
    expect(readAppThemeV1(STARTER)).toEqual({
      preset: null,
      mode: "system",
      colors: {},
      darkColors: {},
      fonts: {},
      radius: null,
    });
  });

  test("reads the preset and what the light, dark and root rules declare; fonts by name or stack", () => {
    const sheet = [
      '@import "tailwindcss";',
      '@import "karst/catalog/theme.css";',
      '@import "karst/catalog/themes/mono.css";',
      ":where(:root):not(.dark) { --primary: #336699; --brand: red; }",
      ":where(:root).dark { --primary: oklch(0.7 0.1 250); }",
      `:root { --font-heading: ${APP_FONT_STACKS_V1.serif}; --font-sans: Inter, sans-serif; --radius: 0px; --karst-color-mode: dark; }`,
      // A hand rule elsewhere is not where app.update writes, so it is not read.
      ".card { --primary: red; }",
    ].join("\n");
    expect(readAppThemeV1(sheet)).toEqual({
      preset: "mono",
      mode: "dark",
      colors: { primary: "#336699" },
      darkColors: { primary: "oklch(0.7 0.1 250)" },
      fonts: { body: { stack: "Inter, sans-serif" }, heading: "serif" },
      radius: "0px",
    });
  });

  test("a long value is cut, so the read stays small", () => {
    const long = `oklch(${"0.5 ".repeat(40)})`;
    const read = readAppThemeV1(`${STARTER}:where(:root):not(.dark) { --primary: ${long}; }\n`);
    expect(read.colors.primary).toHaveLength(64);
    expect(read.colors.primary!.endsWith("…")).toBe(true);
  });

  test("a sheet the scanner cannot read refuses", () => {
    expect(() => readAppThemeV1(`${STARTER}:root { --radius: 1rem; } /* open`)).toThrow(
      AppStylesheetFormError,
    );
  });
});
