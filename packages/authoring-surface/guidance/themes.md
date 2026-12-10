# themes — theme presets, color variables and scheme design for app.update

The reference for app.update's `theme`. Topic design, section "Theme colors", says how to send it and which
fields a request changes.

## Designing a scheme

When you design a scheme yourself (a new app, or a request that names a mood rather than colors), tint `background`,
`card` and `sidebar` slightly toward the primary's hue (an oklch chroma near 0.01) instead of pure white or black, keep
`secondary` and `accent` in the primary's hue family, and change a background's `-foreground` with it.

A result note KST_APP_THEME_LOW_CONTRAST is a notice, not a refusal: the theme was saved, but the text and background
pair it names is under 4.5:1 in one mode. Send app.update again for that mode (`colors` for light, `darkColors` for
dark) and set the pair's `-foreground` further from its background in lightness; change the background instead only
when the foreground is already white or near-black. For `foreground` or `muted-foreground` on `card` or `popover`,
change the color the note's `move` names: `background`, the surface, nearer `background` in lightness (you set the
surface and the text reads on the page), else `foreground`, the text, further from the surface. Repeat until no note
names the pair.

## Theme variables

The color variables app.update's `colors` and `darkColors` take, named without the leading `--`, what each colors,
and which catalog components use it:

- `background`: the page behind everything; Table and Tooltip.
- `foreground`: ordinary text on the page; Breadcrumb, Tabs and Toast.
- `card`: surfaces raised from the page: Card, Dialog and the fill of TextField.
- `card-foreground`: text on `card`: Card, Dialog and Sheet.
- `popover`: floating panels: the lists of Select and DropdownMenu, Popover and HoverCard.
- `popover-foreground`: text in those panels: Select, DropdownMenu and Popover.
- `primary`: the main color: the default Button, a checked Checkbox and Switch, Progress and Slider.
- `primary-foreground`: text and icons on `primary`: Button, Checkbox and Badge.
- `secondary`: a quieter fill: the secondary Button and Badge.
- `secondary-foreground`: text on `secondary`: Button and Badge.
- `muted`: low-emphasis fills: CodeBlock, Skeleton, the track of Tabs and the placeholder of Image.
- `muted-foreground`: quieter text such as descriptions, captions and placeholders: Field, TextField and EmptyState.
- `accent`: hover and highlight fills: the hovered item of Select, DropdownMenu and Command, and a pressed Toggle.
- `accent-foreground`: text on `accent`: Select, DropdownMenu and Command.
- `destructive`: danger: the destructive Button, and the border and message of an invalid Field and TextField.
- `destructive-foreground`: text on a solid `destructive` fill; no catalog component uses one.
- `border`: dividers and outlines: Separator, Alert and the outline Button.
- `input`: a control's outline: TextField, Select, Checkbox and the track of Switch.
- `ring`: the focus ring of a focused control: Button, TextField and Select.
- `sidebar`: the sidebar's background: AppNav and Sidebar.
- `sidebar-foreground`: text in the sidebar: AppNav and Sidebar.
- `sidebar-primary`: a main color inside the sidebar; no catalog component uses one.
- `sidebar-primary-foreground`: text on `sidebar-primary`; no catalog component uses one.
- `sidebar-accent`: the hovered or current item of Sidebar.
- `sidebar-accent-foreground`: text on that item of Sidebar.
- `sidebar-border`: dividers inside Sidebar.
- `sidebar-ring`: the focus ring inside Sidebar.

The theme also has status and tag colors, which app.update's `colors` and `darkColors` do not take:

- `success`: a positive status fill: Badge, Callout and the added lines of CodeBlock.
- `success-foreground`: text and icons on `success`, and a good change: Badge, Callout, Toast and Statistic.
- `warning`: a caution fill: Badge, Callout and the highlighted lines of CodeBlock.
- `warning-foreground`: text and icons on `warning`: Badge, Callout and Toast.
- `info`: an informational fill; no catalog component uses one.
- `info-foreground`: text on `info`; no catalog component uses one.
- `error`: an error fill: Badge, Callout, the destructive Alert and the removed lines of CodeBlock.
- `error-foreground`: text and icons on `error`, and a bad change: Badge, Callout, Alert and Statistic.
- `tag-<color>` and `tag-<color>-foreground` (gray, red, orange, amber, green, teal, blue, purple, pink): a category fill and its text: Badge's `color` values; chart series use the `-foreground` hues.

## Theme presets

The catalog themes `theme.preset` takes, one per line: the light page and its colors (the primary's value in
parentheses), the body font, the corners, then the dark page and primary. A preset sets every color, the fonts and the
radius; your own `colors`, `darkColors`, `fonts` and `radius` stay over it.

<!-- profile:begin catalog-themes -->
- `modern-minimal`: white page, blue primary (#3b82f6); sans text (Inter); medium corners. Dark: near-black page, blue primary.
- `violet-bloom`: white page, violet primary (#7033ff); sans text (Plus Jakarta Sans); rounded corners. Dark: near-black page, violet primary.
- `tea-tree-chat`: white page, pink primary (#a84370), light purple secondary and accent; sans text (system font); medium corners. Dark: near-black page, pink primary.
- `titter`: white page, sky-blue primary (#1e9df1); sans text (Open Sans); rounded corners. Dark: near-black page, sky-blue primary.
- `mocha-mousse`: off-white page, brown primary (#a37764); sans text (DM Sans); medium corners. Dark: dark warm-gray page, brown primary.
- `bubblegum`: pale pink-gray page, pink primary (#d04f99), light teal secondary, pale golden accent; sans text (Poppins); medium corners. Dark: deep blue page, pale golden primary.
- `amethyst-haze`: white page, violet primary (#8a79ab), light pink accent; sans text (Geist); medium corners. Dark: near-black page, purple primary.
- `notebook`: white page, gray primary (#606060); sans text (Architects Daughter); medium corners. Dark: dark gray page, light gray primary.
- `doom-64`: light gray page, red primary (#b71c1c), green secondary, blue accent; sans text (Oxanium); sharp corners. Dark: near-black page, red primary.
- `catppuccin`: off-white page, violet primary (#8839ef), sky-blue accent; sans text (Montserrat); medium corners. Dark: deep violet page, light purple primary.
- `graphite`: off-white page, gray primary (#606060); sans text (Montserrat); medium corners. Dark: near-black page, gray primary.
- `perpetuity`: off-white page, teal primary (#06858e); mono text (Courier New); sharp corners. Dark: near-black page, light teal primary.
- `kodama-grove`: light beige page, olive primary (#8d9d4f), light beige secondary and accent; serif text (Merriweather); medium corners. Dark: dark warm-gray page, green primary.
- `cosmic-night`: white page, violet primary (#6e56cf); sans text (Inter); medium corners. Dark: near-black page, violet primary.
- `tangerine`: off-white page, orange primary (#e05d38); sans text (Inter); rounded corners. Dark: deep navy page, orange primary.
- `quantum-rose`: off-white page, pink primary (#e6067a), pale purple secondary, light pink accent; sans text (Poppins); medium corners. Dark: deep purple page, bright purple primary.
- `nature`: white page, green primary (#2e7d32), light green accent; sans text (Montserrat); medium corners. Dark: deep green page, green primary.
- `bold-tech`: white page, violet primary (#8b5cf6); sans text (Roboto); medium corners. Dark: deep navy page, violet primary.
- `elegant-luxury`: white page, red primary (#9b2c2c), pale beige accent; sans text (Poppins); medium corners. Dark: near-black page, red primary.
- `amber-minimal`: white page, bright amber primary (#f59e0b); sans text (Inter); medium corners. Dark: near-black page, bright amber primary.
- `soupabase`: white page, light green primary (#72e3ad); sans text (Outfit); medium corners. Dark: near-black page, dark green primary.
- `neo-brutalism`: white page, red primary (#ff3333), bright yellow secondary, blue accent; sans text (DM Sans); sharp corners. Dark: near-black page, red primary.
- `solar-dusk`: white page, orange primary (#b45309), light beige secondary; sans text (Oxanium); medium corners. Dark: near-black page, orange primary.
- `claymorphism`: off-white page, violet primary (#6366f1); sans text (Plus Jakarta Sans); rounded corners. Dark: near-black page, violet primary.
- `cyberpunk`: white page, pink primary (#ff00c8), bright teal accent; sans text (Outfit); medium corners. Dark: deep violet page, pink primary.
- `pastel-dreams`: off-white page, violet primary (#a78bfa), pale purple secondary; sans text (Open Sans); rounded corners. Dark: near-black page, light violet primary.
- `clean-slate`: white page, violet primary (#6366f1); sans text (Inter); medium corners. Dark: deep navy page, violet primary.
- `caffeine`: white page, brown primary (#644a40), pale beige secondary; sans text (system font); medium corners. Dark: near-black page, pale beige primary.
- `ocean-breeze`: white page, green primary (#22c55e), pale green accent; sans text (DM Sans); medium corners. Dark: deep navy page, bright green primary.
- `retro-arcade`: cream page, pink primary (#d33682), teal secondary, orange accent; sans text (Outfit); sharp corners. Dark: deep blue page, pink primary.
- `midnight-bloom`: white page, violet primary (#6c5ce7), light sky-blue secondary, olive accent; sans text (Montserrat); medium corners. Dark: near-black page, violet primary.
- `candyland`: white page, light pink primary (#ffc0cb), light sky-blue secondary, bright yellow accent; sans text (Poppins); medium corners. Dark: near-black page, light pink primary.
- `northern-lights`: white page, green primary (#34a85a), blue secondary, light teal accent; sans text (Plus Jakarta Sans); medium corners. Dark: near-black page, green primary.
- `vintage-paper`: cream page, brown primary (#a67c52); serif text (Libre Baskerville); sharp corners. Dark: dark warm-gray page, brown primary.
- `sunset-horizon`: white page, orange primary (#ff7e5f), light orange accent; sans text (Montserrat); medium corners. Dark: dark pink-gray page, orange primary.
- `starry-night`: white page, blue primary (#3a5ba0), light golden secondary, sky-blue accent; serif text (Libre Baskerville); medium corners. Dark: near-black page, blue primary.
- `clawed`: white page, orange primary (#c96442); sans text (system font); medium corners. Dark: dark gray page, orange primary.
- `vercool`: white page, near-black primary (#000000); sans text (Geist); medium corners. Dark: near-black page, white primary.
- `darkmatter`: white page, orange primary (#d87943); mono text (Geist Mono); rounded corners. Dark: near-black page, orange primary.
- `mono`: white page, gray primary (#737373); mono text (Geist Mono); sharp corners. Dark: near-black page, gray primary.
- `soft-pop`: white page, violet primary (#4f46e5), teal secondary, bright amber accent; sans text (DM Sans); rounded corners. Dark: near-black page, violet primary.
- `sage-garden`: white page, green-gray primary (#7c9082); sans text (Antic); medium corners. Dark: near-black page, green-gray primary.
<!-- profile:end catalog-themes -->
