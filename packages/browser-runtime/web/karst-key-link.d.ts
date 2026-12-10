export declare function karstKeyFromLink(
  href: string,
): { readonly key: string; readonly href: string } | null;
export declare function karstKeyLink(base: string, key: string): string;
export declare function reloadOnPageKarstKeyLink(
  window: Pick<Window, "location" | "history" | "addEventListener">,
): void;
export declare function takePageKarstKey(
  location: { readonly href: string },
  history: Pick<History, "replaceState" | "state">,
): string | undefined;
