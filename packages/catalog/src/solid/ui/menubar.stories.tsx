import type { Meta, StoryObj } from "storybook-solidjs-vite";

import {
  Menubar,
  MenubarContent,
  MenubarItem,
  MenubarMenu,
  MenubarSeparator,
  MenubarShortcut,
  MenubarTrigger,
} from "./menubar";

const meta = { title: "Catalog/Menubar" } satisfies Meta;

export default meta;

/** Each menu takes the context menu's panel, rows and entry. */
const Example = () => (
  <div class="p-6">
    <Menubar>
      <MenubarMenu>
        <MenubarTrigger data-story-trigger="">File</MenubarTrigger>
        <MenubarContent>
          <MenubarItem>
            New file
            <MenubarShortcut>⌘N</MenubarShortcut>
          </MenubarItem>
          <MenubarItem>Open…</MenubarItem>
          <MenubarSeparator />
          <MenubarItem disabled>Revert</MenubarItem>
        </MenubarContent>
      </MenubarMenu>
      <MenubarMenu>
        <MenubarTrigger>Edit</MenubarTrigger>
        <MenubarContent>
          <MenubarItem>Undo</MenubarItem>
          <MenubarItem>Redo</MenubarItem>
        </MenubarContent>
      </MenubarMenu>
    </Menubar>
  </div>
);

/** Opens the File menu on load, as a press on its trigger does. */
export const Open: StoryObj<typeof meta> = {
  render: () => <Example />,
  play: ({ canvasElement }) => {
    const trigger = canvasElement.querySelector<HTMLElement>("[data-story-trigger]");
    if (trigger === null) throw new Error("menubar trigger not rendered");
    trigger.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0 }));
  },
};

export const Closed: StoryObj<typeof meta> = { render: () => <Example /> };
