// Compare two arm traces. Any difference in DOM, effect order, focus or
// errors is a divergence the fork caused on real third-party code.
import { readFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

const HERE = import.meta.dirname;

const norm = (s) =>
  // jsdom prints absolute paths in stack traces; they are identical anyway, but
  // strip stacks so a harness-only message cannot masquerade as a divergence.
  s.replace(/\n\s+at [^\n]*/g, "").trim();

export function diffTraces(a, b) {
  const left = a.variant || "a";
  const right = b.variant || "b";
  let diffs = 0;
  const report = [];

  if (JSON.stringify(a.fatal) !== JSON.stringify(b.fatal)) {
    diffs++;
    report.push(
      `FATAL differs:\n  ${left}: ${JSON.stringify(a.fatal)}\n  ${right}: ${JSON.stringify(b.fatal)}`,
    );
  }
  if (a.steps.length !== b.steps.length) {
    diffs++;
    report.push(`STEP COUNT differs: ${left}=${a.steps.length} ${right}=${b.steps.length}`);
  }

  const n = Math.min(a.steps.length, b.steps.length);
  for (let i = 0; i < n; i++) {
    const x = a.steps[i];
    const y = b.steps[i];
    if (x.label !== y.label) {
      diffs++;
      report.push(`step ${i}: label ${x.label} vs ${y.label}`);
      continue;
    }
    if (x.html !== y.html) {
      diffs++;
      let k = 0;
      while (k < x.html.length && k < y.html.length && x.html[k] === y.html[k]) k++;
      report.push(
        `step ${x.label}: HTML differs at offset ${k}\n  ${left}: …${x.html.slice(Math.max(0, k - 60), k + 90)}\n  ${right}: …${y.html.slice(Math.max(0, k - 60), k + 90)}`,
      );
    }
    if (x.activeElement !== y.activeElement) {
      diffs++;
      report.push(`step ${x.label}: activeElement ${x.activeElement} vs ${y.activeElement}`);
    }
    if (JSON.stringify(x.trace) !== JSON.stringify(y.trace)) {
      diffs++;
      report.push(
        `step ${x.label}: EFFECT TRACE differs\n  ${left}: ${JSON.stringify(x.trace)}\n  ${right}: ${JSON.stringify(y.trace)}`,
      );
    }
    const ea = x.errors.map(norm);
    const eb = y.errors.map(norm);
    if (JSON.stringify(ea) !== JSON.stringify(eb)) {
      diffs++;
      report.push(
        `step ${x.label}: ERRORS differ\n  ${left}: ${JSON.stringify(ea)}\n  ${right}: ${JSON.stringify(eb)}`,
      );
    }
  }

  return { diffs, report };
}

function printHuman(a, b, { diffs, report }) {
  const left = a.variant || "a";
  console.log("=== DIVERGENCES:", diffs, "===");
  report.forEach((r) => console.log(r));
  console.log(`\n=== what actually happened (${left}) ===`);
  for (const s of a.steps) {
    const m = /<div id="outlet">(.*?)<\/div><div id="widgets"/s.exec(s.html) || [];
    console.log(
      `${s.label.padEnd(32)} outlet=${(m[1] || "").slice(0, 70)} | focus=${s.activeElement} | traceLen=${s.trace.length}`,
    );
  }
  console.log(`\n=== last effect trace (${left}) ===`);
  console.log(JSON.stringify(a.steps.at(-1)?.trace, null, 1));
  console.log("\n=== instrumentation liveness (right) ===");
  console.log(JSON.stringify(b.liveness ?? b.instrumentation, null, 1));
  console.log(`\n=== dialog/popover presence (${left}, step 06 and 10) ===`);
  for (const label of ["06-dialog-open", "07-dialog-escape", "10-popover-open"]) {
    const s = a.steps.find((step) => step.label === label);
    if (!s) continue;
    console.log(
      `${label}: dlg-content=${s.html.includes('id="dlg-content"')} dlg-title=${s.html.includes(">the title<")} pop-content=${s.html.includes('id="pop-content"')} portalNodes=${(s.html.match(/data-kb-/g) || []).length}`,
    );
  }
}

function isMain() {
  const argv1 = process.argv[1];
  if (!argv1) return false;
  return import.meta.url === pathToFileURL(path.resolve(argv1)).href;
}

if (isMain()) {
  const leftPath = process.argv[2] || path.join(HERE, "dist/trace-stock.json");
  const rightPath = process.argv[3] || path.join(HERE, "dist/trace-fork.json");
  const a = JSON.parse(await readFile(leftPath, "utf8"));
  const b = JSON.parse(await readFile(rightPath, "utf8"));
  printHuman(a, b, diffTraces(a, b));
}
