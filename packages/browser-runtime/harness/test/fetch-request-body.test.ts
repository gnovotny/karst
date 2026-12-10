import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const classes = new URL("../../web/fetch-classes.js", import.meta.url).href;
const conformance = new URL("../runtime/fetch-conformance/fetch-classes.cjs", import.meta.url);
const protocol = new URL("../../web/protocol.js", import.meta.url).href;

it("keeps Node request/body semantics when the browser lacks Request.body", () => {
  const native = spawnSync(process.execPath, [fileURLToPath(conformance)], {
    encoding: "utf8",
    timeout: 10_000,
  });
  // A separate realm models Firefox's missing API without changing the test runner's globals.
  const portable = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
    delete globalThis.Request.prototype.body;
    const { installFetchClasses } = await import(${JSON.stringify(classes)});
    installFetchClasses();
    await import(${JSON.stringify(conformance.href)});
  `,
    ],
    { encoding: "utf8", timeout: 10_000 },
  );
  expect(native.status, native.stderr).toBe(0);
  expect(portable.status, portable.stderr).toBe(0);
  const result = (stdout: string) =>
    JSON.parse(
      stdout
        .split("\n")
        .find((line) => line.startsWith("RESULT "))!
        .slice(7),
    );
  expect(result(portable.stdout)).toEqual(result(native.stdout));
});

it("streams request bodies and adapts native Firefox requests without dropping their bytes", () => {
  const run = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
    import assert from 'node:assert/strict';
    delete globalThis.Request.prototype.body;
    const NativeRequest = globalThis.Request;
    const { Request } = await import(${JSON.stringify(classes)});
    const p = await import(${JSON.stringify(protocol)});
    const url = 'http://127.0.0.1:4100/';
    const original = new Request(url, { method: 'POST', body: 'copy' });
    const copy = new Request(original);
    assert.equal(original.bodyUsed, true);
    assert.throws(() => original.clone(), TypeError);
    await assert.rejects(original.text(), TypeError);
    assert.equal(await copy.text(), 'copy');
    const inheritedInit = Object.create({method: 'POST', body: 'inherited'});
    assert.equal(await new Request(url, inheritedInit).text(), 'inherited');
    for (const method of ['GET', 'POST']) {
      const {port1, port2} = new MessageChannel();
      const counts = p.createLinkCounts();
      const link = port => ({port, counts, watch: () => () => {}});
      const served = p.serveOverPort(link(port2), async request => new Response(await request.text()));
      const request = new NativeRequest(url, {method, ...(method === 'POST' ? {body: 'native bytes'} : {})});
      const response = await p.requestOverPort(link(port1), request);
      assert.equal(await response.text(), method === 'POST' ? 'native bytes' : '');
      await served;
      port1.close(); port2.close();
    }
    let source;
    const request = new Request(url, {method:'POST',duplex:'half',body:new ReadableStream({
      start(controller) { source=controller; }
    }, {highWaterMark:0})});
    const reader=request.body.getReader();
    source.enqueue(new TextEncoder().encode('first'));
    assert.equal(new TextDecoder().decode((await reader.read()).value),'first');
    assert.equal(request.bodyUsed,true);
    source.enqueue(new TextEncoder().encode('second'));
    source.close();
    assert.equal(new TextDecoder().decode((await reader.read()).value),'second');
    assert.equal((await reader.read()).done,true);
  `,
    ],
    { encoding: "utf8", timeout: 10_000 },
  );
  expect(run.status, run.stderr || run.error?.message).toBe(0);
});
