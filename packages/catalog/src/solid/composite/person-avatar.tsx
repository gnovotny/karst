import type { JSX } from "@solidjs/web";

import { cn } from "../lib/utils";
import { Avatar, AvatarFallback } from "../ui/avatar";

/** The two letters an avatar shows: first and second word, or the first two letters of one. */
export const initials = (name: string): string => {
  const parts = name
    .trim()
    .split(/[._@\-\s]+/u)
    .filter(Boolean);
  const text = parts.length > 1 ? `${parts[0]![0]}${parts[1]![0]}` : (parts[0] ?? "?").slice(0, 2);
  return text.toUpperCase();
};

// Initials, decorative beside the name it stands for.
/** Internal: a round avatar with a person's initials, hidden from assistive technology. */
const PersonAvatar = (props: { readonly name: string; readonly class?: string }): JSX.Element => (
  <Avatar aria-hidden="true" class={cn("size-7", props.class)}>
    <AvatarFallback>{initials(props.name)}</AvatarFallback>
  </Avatar>
);

export { PersonAvatar };
