import { readFile } from "node:fs/promises";
import { expect, test } from "vitest";
import {
  assertStrictInstalledSource,
  runNativeBrowserDifferential,
} from "./native-browser-differential";

const source = `import { createSignal, For } from "solid-js";
function downloadCsv(rows: readonly { id: string; status: string }[]) {
  const quote = (value: unknown) => '"' + String(value ?? "").replaceAll('"', '""') + '"';
  const csv = [["Id", "Status"], ...rows.map(row => [row.id, row.status])].map(line => line.map(quote).join(",")).join("\\n");
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
  const anchor = document.createElement("a"); anchor.href = url; anchor.download = "workspace-bookings.csv"; anchor.click(); URL.revokeObjectURL(url);
}
export function App() {
  const [count, setCount] = createSignal(1);
  const [output, setOutput] = createSignal("");
  return <main>
    <For each={[["Count", () => count()]] as const}>{card => <p id="count">{card[0]}: {card[1]()}</p>}</For>
    <For each={[1 + 2]}>{value => <p id="constant">{value}</p>}</For>
    <button id="increment" onClick={() => setCount(count() + 1)}>Increment</button>
    <button id="export" onClick={() => downloadCsv([{id:"row,1",status:"confirmed"}])}>Export CSV</button>
    <button id="file" onClick={async () => { const file = new File(["a,b"], "rows.csv", {type:"text/csv"}); setOutput(file.name + "|" + file.type + "|" + await file.text() + "|" + encodeURIComponent("a,b")); }}>File</button>
    <p id="output">{output()}</p>
  </main>;
}`;

test("native callback tuples remain reactive and browser CSV APIs export exact bytes", async () => {
  await assertStrictInstalledSource(source);
  const observed = await runNativeBrowserDifferential({
    source,
    projectId: "native-csv-capture",
    observe: async (page) => {
      const initial = await page.locator("#count").textContent();
      await page.locator("#increment").click();
      await page.locator("#count").getByText("Count: 2", { exact: true }).waitFor();
      const downloaded = page.waitForEvent("download");
      await page.locator("#export").click();
      const download = await downloaded;
      const path = await download.path();
      if (path === null) throw new Error("CSV download has no bytes");
      await page.locator("#file").click();
      await page
        .locator("#output")
        .getByText("rows.csv|text/csv|a,b|a%2Cb", { exact: true })
        .waitFor();
      return {
        initial,
        updated: await page.locator("#count").textContent(),
        constant: await page.locator("#constant").textContent(),
        filename: download.suggestedFilename(),
        csv: await readFile(path, "utf8"),
        output: await page.locator("#output").textContent(),
      };
    },
  });
  expect(observed.errors).toEqual([]);
  expect(observed.emitted).toEqual(observed.stock);
  expect(observed.emitted).toEqual({
    initial: "Count: 1",
    updated: "Count: 2",
    constant: "3",
    filename: "workspace-bookings.csv",
    csv: '"Id","Status"\n"row,1","confirmed"',
    output: "rows.csv|text/csv|a,b|a%2Cb",
  });
}, 30_000);
