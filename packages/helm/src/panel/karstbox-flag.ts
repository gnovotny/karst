// Whether this page is karstbox's: the shell sets `<html data-karstbox>` when its bootstrap carries
// `karstbox`; the value is the karstbox page origin.

const KARSTBOX_ATTRIBUTE = "data-karstbox";

export function readKarstboxFlag(document: Document): boolean {
  return document.documentElement.hasAttribute(KARSTBOX_ATTRIBUTE);
}
