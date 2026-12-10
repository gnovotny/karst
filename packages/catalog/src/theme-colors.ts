/**
 * The catalog theme's colors (`theme.css`) a person would name, keyed by the token name in
 * `--color-<name>`. A theme color is offered as a choice only when it has a row here, so a token a
 * person would not name (`sidebar-primary-foreground`) has none. The words say what the color is
 * for; an app may restyle the variable behind any of them, and the dark theme changes most.
 */
export interface CatalogThemeColorV1 {
  readonly description: string;
  /** The token to write after `bg-`. Absent when the color is not offered as a background. */
  readonly background?: string;
  /**
   * The token to write after `text-`: the one that reads as text in this color on the page
   * background, which for a surface color is its `-foreground` partner or nothing.
   */
  readonly text?: string;
  /** The token to write after `border-`. Absent when the color is not offered as a border. */
  readonly border?: string;
}

export const CATALOG_THEME_COLORS: Readonly<Record<string, CatalogThemeColorV1>> = Object.freeze({
  background: { description: "the page's own background color", background: "background" },
  foreground: { description: "the color of ordinary text", text: "foreground" },
  primary: {
    description: "the app's main color, used for its most important buttons",
    background: "primary",
    text: "primary",
    border: "primary",
  },
  secondary: { description: "a quieter color for less important buttons", background: "secondary" },
  muted: {
    description: "a subdued color for areas and text that should not draw attention",
    background: "muted",
    text: "muted-foreground",
  },
  accent: {
    description: "the highlight color behind a hovered or selected item",
    background: "accent",
  },
  destructive: {
    description:
      "the strong color for dangerous actions such as delete, red unless the app changes it",
    background: "destructive",
    text: "destructive",
    border: "destructive",
  },
  info: {
    description: "the color of an information notice, blue unless the app changes it",
    background: "info",
    text: "info-foreground",
    border: "info-foreground",
  },
  success: {
    description: "the color of a success notice, green unless the app changes it",
    background: "success",
    text: "success-foreground",
    border: "success-foreground",
  },
  warning: {
    description: "the color of a warning notice, amber unless the app changes it",
    background: "warning",
    text: "warning-foreground",
    border: "warning-foreground",
  },
  error: {
    description: "the color of an error notice, red unless the app changes it",
    background: "error",
    text: "error-foreground",
    border: "error-foreground",
  },
  border: { description: "the color of ordinary borders and dividing lines", border: "border" },
  "tag-blue": {
    description: "the color of a blue tag or category label",
    background: "tag-blue",
    text: "tag-blue-foreground",
    border: "tag-blue-foreground",
  },
  "tag-green": {
    description: "the color of a green tag or category label",
    background: "tag-green",
    text: "tag-green-foreground",
    border: "tag-green-foreground",
  },
  "tag-amber": {
    description: "the color of an amber tag or category label",
    background: "tag-amber",
    text: "tag-amber-foreground",
    border: "tag-amber-foreground",
  },
  "tag-purple": {
    description: "the color of a purple tag or category label",
    background: "tag-purple",
    text: "tag-purple-foreground",
    border: "tag-purple-foreground",
  },
  "tag-teal": {
    description: "the color of a teal tag or category label",
    background: "tag-teal",
    text: "tag-teal-foreground",
    border: "tag-teal-foreground",
  },
  "tag-orange": {
    description: "the color of an orange tag or category label",
    background: "tag-orange",
    text: "tag-orange-foreground",
    border: "tag-orange-foreground",
  },
  "tag-pink": {
    description: "the color of a pink tag or category label",
    background: "tag-pink",
    text: "tag-pink-foreground",
    border: "tag-pink-foreground",
  },
  "tag-red": {
    description: "the color of a red tag or category label",
    background: "tag-red",
    text: "tag-red-foreground",
    border: "tag-red-foreground",
  },
  "tag-gray": {
    description: "the color of a gray tag or category label",
    background: "tag-gray",
    text: "tag-gray-foreground",
    border: "tag-gray-foreground",
  },
});

/**
 * Every color name the catalog theme defines (`--color-<name>` in `theme.css`), in its order. A
 * class such as `text-primary-foreground` is a color only because its name is here; a name outside
 * this list may be a project's own color or no color at all.
 */
export const CATALOG_THEME_COLOR_NAMES: readonly string[] = Object.freeze([
  "background",
  "foreground",
  "card",
  "card-foreground",
  "popover",
  "popover-foreground",
  "primary",
  "primary-foreground",
  "secondary",
  "secondary-foreground",
  "muted",
  "muted-foreground",
  "accent",
  "accent-foreground",
  "destructive",
  "destructive-foreground",
  "info",
  "info-foreground",
  "success",
  "success-foreground",
  "warning",
  "warning-foreground",
  "error",
  "error-foreground",
  "tag-blue",
  "tag-blue-foreground",
  "tag-green",
  "tag-green-foreground",
  "tag-amber",
  "tag-amber-foreground",
  "tag-purple",
  "tag-purple-foreground",
  "tag-teal",
  "tag-teal-foreground",
  "tag-orange",
  "tag-orange-foreground",
  "tag-pink",
  "tag-pink-foreground",
  "tag-red",
  "tag-red-foreground",
  "tag-gray",
  "tag-gray-foreground",
  "border",
  "input",
  "ring",
  "sidebar",
  "sidebar-foreground",
  "sidebar-primary",
  "sidebar-primary-foreground",
  "sidebar-accent",
  "sidebar-accent-foreground",
  "sidebar-border",
  "sidebar-ring",
]);
