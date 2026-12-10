// Solid 2 port of @dnd-kit/solid@0.5.3 (MIT, see LICENSE): utilities/saveElementPosition.ts,
// unchanged. Upstream's workaround for solidjs/solid#2515: a keyed list that dnd-kit reordered
// during the drag puts the source element back where Solid expects it before the host's write.
import type { UniqueIdentifier } from "@dnd-kit/abstract";
import type { Draggable } from "@dnd-kit/dom";

export function createSaveElementPosition() {
  let savedPosition: {
    id: UniqueIdentifier | null;
    element: Element;
    prevElement: Element | null;
    nextElement: Element | null;
    parentElement: HTMLElement | null;
  } | null = null;

  const savePosition = (source: Draggable) => {
    const element = source.element!;
    const prevElement = element.previousElementSibling;
    const nextElement = element.nextElementSibling;
    savedPosition = {
      id: source.id,
      element,
      prevElement: prevElement === element ? null : prevElement,
      nextElement: nextElement === element ? null : nextElement,
      parentElement: element.parentElement,
    };
  };

  const restorePosition = (element: Element) => {
    if (!savedPosition) return;
    const { prevElement, nextElement, parentElement } = savedPosition;
    if (prevElement && element.previousElementSibling !== prevElement) {
      prevElement.insertAdjacentElement("afterend", element);
    } else if (nextElement && element.nextElementSibling !== nextElement) {
      nextElement.insertAdjacentElement("beforebegin", element);
    } else if (!prevElement && !nextElement && parentElement) {
      parentElement.appendChild(element);
    }
  };

  const clearPosition = () => {
    savedPosition = null;
  };

  return { savePosition, clearPosition, restorePosition };
}
