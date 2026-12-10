import { catalogEntry } from "../../solid-roster/catalog-entry";

export default catalogEntry({
  facts: {
    CodeBlock: {
      description: "Source code or a patch with syntax highlighting and a copy button.",
      guidance:
        "`code` is shown verbatim. `language` highlights typescript (ts), tsx, javascript (js), jsx, json, css, html, bash (sh, shell) and markdown (md); any other language renders as plain code. Colors follow the app's light or dark theme. `path` picks the language from a file extension (ts, tsx, js, mjs, cjs, jsx, json, css, html, md) when `language` is not given; it is not shown. `title` adds a header above the code with the file name in monospace, and `label` a short word in a pill before it; without either, the Copy button floats at the top right. Code taller than 432 px scrolls inside the block; `fill` instead makes the block take its container's full height (give the container one, as a pane or a flex child with `min-h-0`) and scroll there, for a view that is all code. `lineNumbers` adds a line-number gutter. `markLine` tints one 1-based line of `code` and centres it in the block's own scroller when it first shows, as when opening a file at a line; it scrolls again only when `markLine` changes, and nothing around the block scrolls. An absent or out-of-range line marks nothing. `diff` reads `code` as a patch: each line's `+`, `-` or space prefix is removed, added and removed lines are tinted with `+` or `−` in the gutter, and other lines such as `@@` stay plain. `mark` (`add` or `remove`) tints every line of plain `code` the same way, so a whole old or new side reads as removed or added while the copy button copies it without prefixes. A patch is highlighted in the language `language` or `path` gives, its new lines (context and added) and old lines (context and removed) each as one source. `compact` tightens the padding and caps the shown code at 1,600 characters; `maxChars` sets a cap. A cut block says so below the code, and the copy button still copies all of `code`.",
      relatedExports: ["InlineCode", "Markdown"],
      section: "Text and code",
      directoryOrder: 6,
    },
  },
});
