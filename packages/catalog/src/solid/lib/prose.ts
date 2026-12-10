import { cva } from "class-variance-authority";

// The prose classes of the typography components. Markdown's headings take `headingVariants`; its
// other elements keep their own classes.

const headingVariants = cva("scroll-m-20 tracking-tight", {
  variants: {
    level: {
      1: "text-3xl font-bold",
      2: "text-2xl font-semibold",
      3: "text-xl font-semibold",
      4: "text-base font-semibold",
    },
  },
  defaultVariants: {
    level: 2,
  },
});

const textVariants = cva("", {
  variants: {
    variant: {
      body: "leading-7",
      lead: "text-xl",
      small: "text-sm",
      caption: "text-xs",
    },
    // Color is its own prop: the classifier refuses a variant that sets both a color and a size.
    // The status tones take each status pair's readable foreground.
    tone: {
      default: "",
      muted: "text-muted-foreground",
      error: "text-error-foreground",
      success: "text-success-foreground",
      warning: "text-warning-foreground",
    },
  },
  defaultVariants: {
    variant: "body",
    tone: "default",
  },
});

const blockquoteVariants = cva("border-l-2 pl-6 italic");

const inlineCodeVariants = cva(
  "rounded bg-muted px-[0.3rem] py-[0.2rem] font-mono text-[0.875em] font-semibold",
);

const linkVariants = cva("font-medium text-primary underline underline-offset-4");

/** Server render and non-http pages resolve against a fixed origin that no link shares. */
const FALLBACK_BASE = "https://karst.invalid/";

function pageBase(): string {
  return typeof location !== "undefined" && /^https?:$/u.test(location.protocol)
    ? location.href
    : FALLBACK_BASE;
}

function resolved(href: string | undefined): URL | undefined {
  if (href === undefined) return undefined;
  try {
    return new URL(href, pageBase());
  } catch {
    return undefined;
  }
}

/** An http(s) URL whose resolved origin is not the page's leaves the app: `https://…`, `//…`, `/\host`. */
const opensNewTab = (href: string | undefined): boolean => {
  const url = resolved(href);
  return (
    url !== undefined &&
    (url.protocol === "http:" || url.protocol === "https:") &&
    url.origin !== new URL(pageBase()).origin
  );
};

const LINK_PROTOCOLS: ReadonlySet<string> = new Set(["http:", "https:", "mailto:", "tel:"]);

/** `href` when it resolves to http, https, mailto or tel (paths and fragments do); otherwise none. */
const safeHref = (href: string | undefined): string | undefined => {
  const url = resolved(href);
  return url !== undefined && LINK_PROTOCOLS.has(url.protocol) ? href : undefined;
};

export {
  blockquoteVariants,
  headingVariants,
  inlineCodeVariants,
  linkVariants,
  opensNewTab,
  safeHref,
  textVariants,
};
