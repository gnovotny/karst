<!--
The project's facts at the attachment's accepted head, rendered after the guidance pointers
(sections `project:facts` and `project:styling`), its complete accepted source when small
(`project:inline-source`), and the deployment posture (`project:posture`). src/agent-project-guidance.ts and
src/agent-prompt-compiler.ts supply the flags and values; scripts/gen-prompt-fragments.mjs compiles
this file into src/prompt-fragments.gen.ts.

Flags: client (client capability enabled), clientEntry (an accepted client entry), appConfig (with
client, an accepted src/app-config.ts; appSettings is the app.update settings read as JSON), filePages and explicitPages (the routing configuration),
openCollections (with auth enabled, collections without an access rule), stylesheets (imported
project stylesheets), workingDraft (source-authoring revision 3), heldStart (a held history-sourced
start; heldRows lists its hold row, then its refusal's diagnostics, one line each), authEnabled and authGuidance
(get_guidance serves the auth sections). Values are formatted there: clientEntry and each stylesheet
JSON-quoted, inlineSourceFiles one fenced block per file.
-->

<!-- section: facts -->

## Project facts

<!-- when: !client -->
- Client capability: disabled.

<!-- when: client -->
- Client: Solid {{solidVersion}}. Use named imports from "solid-js". Link pages with
  `<a href="/path">`; @solidjs/router has no `A` component.

<!-- when: client, !clientEntry -->
- Accepted client entry: none.

<!-- when: client, clientEntry -->
- Accepted client entry: {{clientEntry}}. Keep its export convention when editing.

<!-- when: appConfig -->
- App settings: "src/app-config.ts" holds the app's name, default document title (set only when it
  differs from the name), description, the navigation's tagline and footer, and navLayout. Set the
  name, description, tagline, footer and navLayout with an app.update entry, such as {"kind":
  "app.update", "name": "Northwind Bakery", "description": "Order fresh bread for pickup."}, alone or
  as one entry of the application_write that builds the app. For a public site such as a menu or a
  timetable, add "navLayout": "header" to that entry. Done when an app you build has a name and a
  description from the user's request, and a public site has navLayout "header".

<!-- when: client, !heldStart -->
- App settings now, as app.update reads them: {{appSettings}}. `config` holds the fields of
  "src/app-config.ts"; `theme` holds the app stylesheet's preset (null is the default theme), its
  default mode, and the colors, fonts and radius set over the preset. A field written as
  `{"expression": ...}` is code, not text. `uneditable` says why app.update cannot write there.

<!-- when: filePages -->
- Routing: file pages. Pages are the route files under {{routingDirectory}}; route files there also
  serve HTTP handlers.

<!-- when: explicitPages -->
- Routing: explicit pages. Pages come from createRouter; route files under {{routingDirectory}}
  serve HTTP handlers only.

<!-- when: openCollections -->
- Collections with no access rule (every caller, signed out included, can read and write them on
  application paths): {{openCollections}}.

<!-- when: workingDraft -->
Working draft: this conversation edits and reads a working draft, not the accepted source.

<!-- when: workingDraft -->
Source reads report the draft clean or dirty. Dirty means it holds pending changes from an earlier
turn, and the draft bytes you read include them.

<!-- when: heldStart -->
Held start: nothing serves. The installed dependencies, the selected type checker or the project
settings in karst.config.json changed since the accepted source was accepted, and under them that
source fails or asks for a confirmation:
{{heldRows}}

<!-- when: heldStart -->
Repair it in the working draft with apply_patch or source_edit on the project target. An edit that
still fails answers drafted with its diagnostics, and the next edit builds on it; retry a dirty
draft from an earlier turn with accept_draft. The first edit that passes is saved as the upgrade,
and the app serves it. dependency_add, dependency_update and dependency_remove also run while held.
If the accepted source passes with the changed dependencies, the hold lifts and the app serves it.
If it still fails, the change stays installed and answers held with the new diagnostics. Your next
edit is checked with that change installed. Every other write refuses with KST_STARTUP_UPGRADE_HELD
until the hold lifts. If the KST_STARTUP_UPGRADE_HELD row says the source asks for a confirmation,
call accept_draft with no
edit, then accept_draft with the approved confirmation. Done when an edit or accept_draft answers
saved. Example: KST_TYPE_ERROR says a package has no exported member named 'greetUser', and
TypeScript's message may name the new one ("Did you mean 'greetUsers'?"); change the import and its
uses to that name, or rewrite the code that used it.

<!-- section: styling; when: client -->

## Styling and UI

Style utility-first: put an element's look in its class attribute as Tailwind v4 utilities, with an
arbitrary value where the scale has no step:
`<p class="text-[10px] font-extrabold uppercase tracking-[.18em] text-primary">The classic game</p>`.
Color on-theme by default: the theme has shadcn/ui's color tokens (without chart colors), status
colors (success, warning, info, error) and tag colors for categories (tag-gray, tag-red, tag-orange,
tag-amber, tag-green, tag-teal, tag-blue, tag-purple, tag-pink), each fill with its -foreground;
their classes, such as bg-card text-card-foreground, bg-success text-success-foreground and bg-tag-blue
text-tag-blue-foreground, follow every theme change. A color the app uses in several places and the
theme lacks earns a token (topic design, section "Theme colors"); a one-off color can stay an
arbitrary value. Keep complete utility names in source, including each conditional variant:
active() ? "bg-primary" : "bg-muted". Topic solid section "DOM elements, refs, and classes" has class
composition and dynamic style values. A stylesheet rule suits what a class attribute reaches poorly:
markup you do not write, such as a library's or rendered Markdown, `@keyframes`, and selectors no
variant expresses.

<!-- when: !stylesheets -->
No project stylesheet is imported. For Tailwind styling, add a project CSS
file with @import "tailwindcss"; and import that file from a client module.

<!-- when: stylesheets -->
Imported project stylesheets: {{stylesheets}}. The one importing karst/catalog/theme.css holds the
theme (its imports, the values app.update writes, and `@theme` tokens), beside any rules the app
needs. A new overall look (palette, fonts, corners) is one application_write app.update with theme
(topic themes, section "Theme presets"); a smaller change, such as one more color, is a `@theme`
token or a utility (topic design, section "Theme colors"). Change a stylesheet in place, with
replace entries or a patch, so its theme values stay.

Interactive controls use catalog components: Button for every button, the catalog component for each
other control it covers, such as text field, select, checkbox, dialog, tabs and menus, and a Formisch
Form with catalog form inputs (family/form-inputs) for a form with several fields or validation. The
catalog is shadcn/ui-like: similar components, variants and theme tokens, built for Solid 2.0 on
Kobalte, with its own set and props; topic catalog has each component's props. Where a React shadcn
habit differs, use the Solid form: `class` for `className`, `as="a"` for `asChild`, and `options`
with `itemComponent` for Select and Combobox items. Use the project's own component where it already
provides the control, ordinary JSX/Tailwind for layout and content, and custom UI only for a control
the catalog lacks.

<!-- section: inline-source -->

## Complete accepted source

<!-- when: !workingDraft -->
These are all accepted modules and stylesheets, verbatim, without package, configuration or asset
files. Use these bytes for the first edit. After an application_write saves, read each file it
changed before editing it by hand.

<!-- when: workingDraft -->
These are all accepted modules and stylesheets, verbatim, as this conversation started. With a clean
draft, use them for the first edit; with a dirty draft, read it first: edits match the draft, not
these bytes. After an application_write saves, read each file it changed before editing it by hand.

{{inlineSourceFiles}}

<!-- section: posture -->

## Deployment posture

- authEnabled={{authEnabled}}
- blobStorageEnabled={{blobStorageEnabled}}
- authSignup={{authSignup}}

Blob storage capability does not control collection/database persistence.

<!-- when: !authEnabled -->
Accounts are off. Sign-in, accounts and per-user data need `auth.enabled: true` in
`karst.config.json` and a restart, which only the user can make. Tell the user so, and build no
sign-in or password storage of your own.

<!-- when: authEnabled, authGuidance -->
Accounts are on: people sign in, and each collection's `access` rule decides which rows they read
and write. Before you declare or change a collection, or show people in the app, read topic
auth.
