import { lazyExport } from "../lib/lazy-export";

// The Markdown stack (marked, DOMPurify, morphdom, the stream projection) loads on first render. The implementation is markdown-impl.tsx.
const module = { moduleUrl: "karst/catalog/markdown", load: () => import("./markdown-impl") };

export const Markdown = lazyExport(module, "Markdown");
export type { MarkdownImages, MarkdownProps } from "./markdown-impl";
