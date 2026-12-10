import type { Meta, StoryObj } from "storybook-solidjs-vite";

import { Avatar, AvatarFallback, AvatarImage } from "./avatar";

const meta = { title: "Catalog/Avatar" } satisfies Meta;

export default meta;

// A generated portrait, so the story needs no network.
const PORTRAIT = `data:image/svg+xml;utf8,${encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 80"><rect width="80" height="80" fill="#c9b8a6"/><circle cx="40" cy="31" r="15" fill="#7a5c48"/><ellipse cx="40" cy="74" rx="26" ry="20" fill="#3f5d7a"/></svg>`,
)}`;

/** Image, initials while there is no image, a broken image falling back, and caller sizes. */
export const States: StoryObj<typeof meta> = {
  render: () => (
    <div class="flex flex-col gap-6 p-6">
      <div class="flex items-center gap-4">
        <Avatar>
          <AvatarImage src={PORTRAIT} alt="Sam Rivera" />
          <AvatarFallback>SR</AvatarFallback>
        </Avatar>
        <Avatar>
          <AvatarFallback>PN</AvatarFallback>
        </Avatar>
        <Avatar>
          <AvatarImage src="/missing-avatar.png" alt="Jonas Becker" />
          <AvatarFallback>JB</AvatarFallback>
        </Avatar>
      </div>
      <div class="flex items-center gap-4">
        <Avatar class="size-7">
          <AvatarFallback>AT</AvatarFallback>
        </Avatar>
        <Avatar class="size-8">
          <AvatarImage src={PORTRAIT} alt="Sam Rivera" />
          <AvatarFallback>SR</AvatarFallback>
        </Avatar>
        <Avatar class="size-12">
          <AvatarFallback>MK</AvatarFallback>
        </Avatar>
      </div>
      <div class="flex items-center gap-3 rounded-xl border bg-card p-4">
        <Avatar>
          <AvatarFallback>PN</AvatarFallback>
        </Avatar>
        <div class="flex flex-col">
          <span class="text-sm font-medium">Priya Natarajan</span>
          <span class="text-xs text-muted-foreground">priya@example.com</span>
        </div>
      </div>
    </div>
  ),
};
