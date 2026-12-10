import { catalogEntry } from "../../solid-roster/catalog-entry";

export default catalogEntry({
  facts: {
    Heading: {
      description: "Section heading at levels 1 to 4.",
      guidance:
        "`level` (default 2) renders `h1` to `h4` at 30, 24, 20 and 16 px; level 1 is the largest. `truncate` keeps it on one line, cut with an ellipsis, as in a card header with actions beside it. Markdown headings use the same styles.",
      section: "Text and code",
      directoryOrder: 0,
    },
    Text: {
      description:
        "Text in body, lead, small or caption size, in the default, muted or a status color.",
      guidance:
        'Renders a `<p>`; `as` picks `span`, `strong` or `small` for text inside a line, `div` for a block that holds other blocks, `label` for a form label. `variant` sets the size: `body` (default) for running text at the size of its container, `lead` (20 px) for a larger introduction, `small` (14 px) and `caption` (13 px) for secondary text. `tone` sets the color apart from the size: `muted` grays it, and a lead or secondary line usually takes it; `error`, `success` and `warning` color a short status line such as "Saved" or "Payment failed" (a notice the reader must not miss is a Callout, one that must be announced an Alert). `truncate` keeps the text on one line, cut with an ellipsis, inside a row that would otherwise wrap or overflow. Markdown paragraphs use the body style.',
      section: "Text and code",
      directoryOrder: 1,
    },
    Link: {
      description: "Styled anchor.",
      guidance:
        "A path such as `/orders/1` navigates inside the app, as AppNav links do. An `http://`, `https://` or `//` URL on another origin opens in a new tab with `noopener`. An `href` with any scheme other than http, https, mailto or tel (`javascript:`, for example) renders no href; paths and fragments are kept. Markdown links follow the same new-tab rule.",
      section: "Text and code",
      directoryOrder: 2,
    },
    InlineCode: {
      description: "Monospace code span inside running text.",
      guidance:
        "Renders a `<code>` sized to the surrounding text. CodeBlock shows multi-line code.",
      relatedExports: ["CodeBlock"],
      section: "Text and code",
      directoryOrder: 3,
    },
    Blockquote: {
      description: "Quoted passage with an optional attribution.",
      guidance: "`cite` is attribution text shown below the quote after an em dash.",
      section: "Text and code",
      directoryOrder: 4,
    },
  },
});
