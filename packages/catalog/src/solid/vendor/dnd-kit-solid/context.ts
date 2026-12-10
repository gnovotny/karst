// Solid 2 port of @dnd-kit/solid@0.5.3 (MIT, see LICENSE): core/context/context.ts and
// core/hooks/useDragDropManager.ts.
import type { DragDropManager } from "@dnd-kit/dom";
import { createContext, useContext } from "solid-js";

export const DragDropContext = createContext<DragDropManager | null>(null);

export function useDragDropManager(): DragDropManager | null {
  return useContext(DragDropContext);
}
