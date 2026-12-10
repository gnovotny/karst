import { catalogEntry } from "../../solid-roster/catalog-entry";

export default catalogEntry({
  facts: {
    Markdown: {
      description: "Markdown text rendered as sanitized HTML with highlighted code.",
      guidance:
        '`text` is GitHub-flavored Markdown. Raw HTML in it is sanitized: scripts, event handlers, `<style>` and form controls are removed. Paragraphs and lists take the text size and line height of their container; set a size on the Markdown, such as class="text-sm", to change them. Headings follow the Heading scale (h1 30 px, h2 24 px, h3 20 px, h4 to h6 16 px), blocks sit 12 px apart, quotes are muted behind a rule, inline code is bordered, and links are underlined in the muted color. Tables sit in a ringed frame that scrolls sideways and takes keyboard focus, with Copy as Markdown and Copy as CSV buttons under it (both copy the table as shown). Fenced code is highlighted like CodeBlock, without its copy button. Links to another origin open in a new tab; paths navigate inside the app. Images load from their URL; in the browser runtime on Safari, a third-party image whose server sends no `Cross-Origin-Resource-Policy` header renders broken. `images="link"` renders images as links, removes anything else that would fetch on render, and opens every link in a new tab. Set `final={false}` while `text` is still streaming: unfinished syntax is repaired provisionally and finished blocks stay in place. Content renders in the browser; server-rendered HTML holds the empty container. Text fields display as plain text; wrap a value in Markdown to render it as Markdown.',
      relatedExports: ["CodeBlock"],
      section: "Text and code",
      directoryOrder: 5,
    },
  },
});
