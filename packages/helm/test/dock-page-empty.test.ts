// @vitest-environment jsdom
// The dock floats at the viewport's middle over an empty page (`pageIsEmpty`): a running release
// whose mount holds no text, media or form control. Without a running release it is not known yet.
import { afterEach, expect, test } from "vitest";

import { pageIsEmpty } from "../src/panel/dock-model";

afterEach(() => {
  document.body.innerHTML = "";
});

function mount(html: string, running = true): HTMLElement {
  document.body.innerHTML = `<div data-project-application${running ? ' data-project-version="v1"' : ""}>${html}</div>`;
  return document.querySelector<HTMLElement>("[data-project-application]")!;
}

test("the empty starter's bare main, and whitespace or script text, is empty", () => {
  expect(pageIsEmpty(mount('<main class="min-h-screen"></main>'))).toBe(true);
  expect(pageIsEmpty(mount("<main>\n  <div> </div>\n</main>"))).toBe(true);
  expect(pageIsEmpty(mount("<main></main><script>var x = 1</script><style>main{}</style>"))).toBe(
    true,
  );
});

test("any text, media or form control is content", () => {
  for (const html of [
    "<main><h1>Tasks</h1></main>",
    "<main><img src='/a.png'></main>",
    "<main><svg></svg></main>",
    "<main><button></button></main>",
    "<main><input></main>",
    "<main><span role='img'></span></main>",
    // Hidden content counts.
    "<main><p hidden>Later</p></main>",
  ])
    expect(pageIsEmpty(mount(html))).toBe(false);
});

test("without a mount the page is not empty; without a running release it is not known", () => {
  expect(pageIsEmpty(null)).toBe(false);
  expect(pageIsEmpty(mount("<main></main>", false))).toBeNull();
  expect(pageIsEmpty(mount("<main><h1>Tasks</h1></main>", false))).toBeNull();
});
