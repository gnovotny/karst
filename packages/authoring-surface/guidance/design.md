# design — how an app should look

How a result should look.

## Visual direction

Build something distinctive that fits the subject, starting from the conventions of the actual
organization. Do not translate every commercial brief into a SaaS landing page. A bakery needs products, craft, hours, location and ordering. A publication needs
stories, authors, archives and discovery. A team tool needs its records, states and bulk actions on
the first screen.

For a new application or a redesign, begin with one explicit design idea derived from the brief, and
decide:

- character and audience
- typography direction
- palette and contrast
- image direction and crops
- geometry: square, soft, rounded, outlined or borderless
- density and whitespace
- section rhythm and hierarchy

Apply the idea through the theme, catalog components, and utility-first classes on each element.

Form controls come from the catalog: `Button` for an action, the Text Field family (`TextField` around `TextFieldLabel`
and `TextFieldInput`) for text, the Select family for a choice from a list. They share the theme's outline, focus ring and height, so a row of them lines up. Write a native control only for a
kind the catalog lacks, and outline it with `border-input`. In a row of controls, give every control a visible label
or none, and align the row on the controls' bottom edge with `items-end`.

## Layout

Derive the layout from the content. These habits read as a template, so each needs a reason from the
brief:

- on a marketing page, a centered gradient headline, three feature cards, three testimonials, an FAQ
  and a four-column footer
- every piece of content in a rounded bordered card
- feature icons for facts that would be clearer as photography, editorial text, a list or a table
- gradients, glows, glass effects or heavy animation
- dark mode chosen because it looks dramatic; pick the mode that fits the subject

## Accessibility

Build mobile-first. Use semantic landmarks, logical heading order, visible keyboard focus, labeled
controls, sufficient color contrast, useful alt text, touch-sized targets, and
`prefers-reduced-motion` for nonessential movement.

## Images

<!-- photo-tools:begin -->
Use images the user supplied. Without them, when photos would help the page, find them with
`photo_search` and get each URL from `photo_use`. Show the returned credit and links beside or
beneath each photo. If photo search is unavailable or finds nothing suitable, design without
photography, with no empty image boxes. Never write a photo URL from memory: remembered URLs show
the wrong subject or no longer exist.
<!-- photo-tools:else -->
Use images the user supplied. Without usable images, design
without photography, with no empty image boxes. Never write a photo URL from memory: remembered URLs
show the wrong subject or no longer exist.
<!-- photo-tools:end -->

## Theme colors

Catalog components and templates color themselves from the theme variables that `src/app.css`
imports with `@import "karst/catalog/theme.css";`. A missing-variable diagnostic names the exact variables to restore.
Style authored elements with the same semantic classes so they follow the theme: `bg-background text-foreground`,
`bg-card text-card-foreground`,
`bg-primary text-primary-foreground`, `bg-secondary text-secondary-foreground`,
`bg-muted text-muted-foreground`, `bg-accent text-accent-foreground`, `border-border` for dividers and cards,
`border-input` for a control's outline, and `ring-ring`.
Destructive is a tint with destructive text, as the catalog's destructive Button is:
`bg-destructive/12 text-destructive`.

```tsx
export function RecipeSummary(props: { title: string; note: string }) {
  return (
    <section class="grid gap-1 rounded-lg border border-border bg-card p-4 text-card-foreground">
      <h2 class="text-lg font-semibold">{props.title}</h2>
      <p class="text-sm text-muted-foreground">{props.note}</p>
      <span class="w-fit rounded-md bg-accent px-2 py-0.5 text-xs text-accent-foreground">New</span>
    </section>
  );
}
```

Color with these classes inline. A stylesheet rule, for markup you do not write or an effect utilities cannot express,
colors with the same theme variables (`var(--card)`, `var(--muted-foreground)`), so it follows light and dark mode. A
color the app reuses that the theme lacks gets a value in each mode block described below and a `@theme inline` token that reads it,
`--color-board-dark: var(--board-dark);`, so `bg-board-dark` works in both modes.

To change the color scheme, fonts, corner radius or the mode the app opens in, send app.update with theme, alone or as
one entry of a larger application_write. It edits the app stylesheet (`src/app.css`) in place and keeps your other rules.
`preset` switches the whole theme to one of the catalog themes listed in topic themes, fonts and corners
included; null returns to the default theme. `colors` (light mode), `darkColors` (dark mode), `fonts` and `radius`
are your values over the preset: they win over any preset and stay when you change it. The app follows the device's mode unless `mode` is
`light` or `dark`, so give each changed color in both. A variable left out keeps its current value; null removes your
value, so the preset's shows. The project facts and every app.update sent alone list the current preset and the values you
set.

```json
{
  "kind": "app.update",
  "theme": {
    "preset": "nature",
    "colors": {
      "primary": "oklch(0.52 0.13 165)",
      "ring": "oklch(0.52 0.13 165)",
      "primary-foreground": "oklch(0.985 0 0)"
    },
    "darkColors": {
      "primary": "oklch(0.7 0.13 165)",
      "ring": "oklch(0.7 0.13 165)",
      "primary-foreground": "oklch(0.2 0.03 165)"
    },
    "fonts": { "heading": "serif" },
    "radius": "0.75rem"
  }
}
```

A font is `sans` (DM Sans), `system`, `serif` or `mono`, and replaces the preset's font; `mode` is `light`, `dark` or
`system`. A color is hex or a color function of numbers such as `oklch(0.52 0.13 165)`.

Which fields a request changes. Send only these; every other variable keeps its value. A preset replaces every color,
the fonts and the corners, so send one only where a rule below names it:

- A new app, or a request for a new overall look: the catalog preset from topic themes that best fits the app's
  purpose. On a new app you may choose it without being asked.
- One color for the whole app ("make it green"): `primary` and `ring`, with `primary-foreground` when its text would
  lose contrast. Choose a preset whose primary is that color instead only when the user also asks for a new overall
  look.
- A brand color the user gives as a value: the preset whose primary hex is nearest, then `primary` and `ring` set to
  the exact value.
- A darker or lighter background: `background`, `card`, `popover` and `sidebar`, each with its `-foreground` when
  its text would lose contrast.
- A change for one mode: `colors` for light, `darkColors` for dark.

Before you choose a preset or design a scheme yourself, and after a result note KST_APP_THEME_LOW_CONTRAST, read
topic themes: what each color variable colors, every preset's look, and how to keep a scheme coherent and readable.

In a program, where app.update refuses, and for anything app.update does not set, edit the stylesheet by hand after
the theme imports: light colors in `:where(:root):not(.dark) { }`, dark colors in `:where(:root).dark { }`. An extra
brand color is a value in both blocks and a `--color-*` token in `@theme inline` that reads it:

```css
:where(:root):not(.dark) {
    --brand: oklch(0.55 0.15 230);
}
:where(:root).dark {
    --brand: oklch(0.72 0.13 230);
}
@theme inline {
    --color-brand: var(--brand);
}
```

The token becomes classes such as `bg-brand` and `text-brand`, which show each mode's value. Use raw palette classes
such as `bg-emerald-600` only for one-off decoration. A result note KST_OFF_TOKEN_COLOR listing raw palette classes is
informational: switch to semantic classes or theme variables when the color is part of the scheme, and leave
intentional one-off decoration as is.
