import { normalizeProjectModules } from "@karst/nf-transform";
import { normalizeSource } from "@karst/nf-transform/normalize-source";
import { expect, test } from "vitest";
import {
  analyzeCallableModule,
  analyzeLinkedModuleFacts,
  analyzeModule,
  renderEffect,
} from "../src/index";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

async function helperEffects(source: string) {
  const project = await normalizeProjectModules([{ path: "src/operations.tsx", source }], {
    catalogRecords: NO_CATALOG_RECORDS_V1,
    admitsVehicleSpecifier: () => true,
  });
  const root = project.files[0]!.nf;
  const options = {
    grants: [],
    capabilityImports: [
      { local: "ctx", path: [] },
      { local: "notify", path: ["storage", "grantUpload"] },
    ],
  };
  const ordinary = analyzeModule(root, options).functions;
  const linked = analyzeLinkedModuleFacts(root, {
    ...options,
    modulePath: "src/operations.tsx",
    linkedImports: [],
    freeCallRoots: "runtime",
  }).directFunctions;
  return { ordinary, linked };
}

test("ordinary server helpers retain native callback data through linked analysis", async () => {
  const result = await helperEffects(`
    function lineName(lines: readonly {productId:string;name:string|null}[], id:string) {
      return lines.find(line=>line.productId===id)?.name ?? "product";
    }
    export function run(lines: readonly {productId:string;name:string|null}[], id:string) {
      "use server"; return lineName(lines,id);
    }
  `);
  expect(result.linked.lineName!.effects).toEqual(result.ordinary.lineName!.effects);
});

test("helper callbacks preserve injected authority and captured writes", async () => {
  const result = await helperEffects(`
    import {CapabilityRoot as ctx} from "effects-test-capability";
    function helper() {
      let run=()=>0;
      [1,2].some(()=>{run();run=()=>ctx.storage.grantUpload("1");return false;});
      return [{run:ctx.storage.metadata}].find(row=>true)?.run("1");
    }
    export function run() {"use server";return helper();}
  `);
  expect(result.linked.helper!.effects.map(renderEffect)).toEqual(
    result.ordinary.helper!.effects.map(renderEffect),
  );
  expect(result.linked.helper!.effects.map(renderEffect)).toContain(
    "calls storage.grantUpload (exact)",
  );
  expect(
    result.linked
      .helper!.effects.map(renderEffect)
      .some((effect) => effect.startsWith("reads storage (")),
  ).toBe(true);
});

test("native Map entries supply Array.from and forEach callbacks in helpers", async () => {
  const result = await helperEffects(`
    function normalizeLines(lines: {productId:string;quantity:number}[]) {
      const quantities=new Map<string,number>();
      for(const line of lines) quantities.set(line.productId,(quantities.get(line.productId)??0)+line.quantity);
      const out=Array.from(quantities,([productId,quantity])=>({productId,quantity}));
      quantities.forEach((quantity,productId)=>out.push({productId,quantity}));
      return out;
    }
    export function run(lines:{productId:string;quantity:number}[]) {"use server";return normalizeLines(lines);}
  `);
  expect(result.linked.normalizeLines!.effects).toEqual([]);
});

async function mapEffects(body: string) {
  const result = await helperEffects(`import {CapabilityRoot as ctx} from "effects-test-capability";
    export function run(){"use server";${body}}`);
  expect(result.linked.run!.effects.map(renderEffect)).toEqual(
    result.ordinary.run!.effects.map(renderEffect),
  );
  return result.linked.run!.effects.map(renderEffect);
}

test.each(["size", "get"])(
  "Map object rest excludes inherited %s when selecting a parameter default",
  async (key) => {
    expect(
      await mapEffects(`function helper(c=ctx){return c.storage.grantUpload("1");}
    const C=Map; const m=new C([["held",ctx]]); const alias=m;
    const {...rest}=alias; return helper(rest.${key});`),
    ).toEqual(["calls storage.grantUpload (exact)"]);
  },
);

test("Map object rest has a fresh ordinary object identity without entry authority", async () => {
  expect(
    await mapEffects(`const m=new Map([["held",ctx]]); const {...rest}=m;
    rest.size=ctx; return rest.size.storage.grantUpload("1");`),
  ).toEqual(["calls storage.grantUpload (exact)"]);
  expect(
    await mapEffects(`const m=new Map([["held",ctx]]); const {...rest}=m;
    return rest;`),
  ).toEqual([]);
});

const MAP_TRAVERSALS = [
  "for(const entry of m) helper(entry);",
  "m.forEach(helper);",
  "Array.from(m,helper);",
] as const;

test.each(MAP_TRAVERSALS)("empty Map skips traversal: %s", async (traversal) => {
  for (const initializer of [
    "new Map()",
    "new Map(undefined)",
    "new Map(null)",
    "new Map([])",
    "new Map(new Map())",
  ]) {
    expect(
      await mapEffects(`const m=${initializer};
      function helper(c=ctx){ctx.storage.metadata("1");return c.storage.grantUpload("1");}
      ${traversal}`),
    ).toEqual([]);
  }
});

test.each(MAP_TRAVERSALS)(
  "Map traversal retains entries added through an alias: %s",
  async (traversal) => {
    expect(
      await mapEffects(`const m=new Map(); const alias=m; alias.set("one",ctx);
    function helper(){ctx.storage.grantUpload("1");}
    ${traversal}`),
    ).toEqual(["calls storage.grantUpload (exact)"]);
  },
);

test("empty Map consumers retain argument effects and return an empty array", async () => {
  expect(
    await mapEffects(`function empty(){ctx.storage.metadata("1");return new Map();}
    function mapper(){ctx.storage.metadata("1");return ()=>ctx.storage.grantUpload("1");}
    for(const entry of empty()) ctx.storage.grantUpload("1");
    const rows=Array.from(empty(),mapper());
    for(const row of rows) ctx.storage.grantUpload("1");
    empty().forEach(mapper());`),
  ).toEqual(["reads storage (exact)"]);
});

test("Map callback argument evaluation can populate the traversed Map", async () => {
  for (const traversal of ["m.forEach(mapper());", "Array.from(m,mapper());"]) {
    expect(
      await mapEffects(`const m=new Map();
      function mapper(){m.set("one",ctx);return ()=>ctx.storage.grantUpload("1");}
      ${traversal}`),
    ).toEqual(["calls storage.grantUpload (exact)"]);
  }
});

test("Map construction sees source entries added by later argument evaluation", async () => {
  expect(
    await mapEffects(`const C:any=Map; const rows=[];
    const m=new C(rows,rows.push(["one",ctx]));
    m.forEach(value=>value.storage.grantUpload("1"));`),
  ).toEqual(["calls storage.grantUpload (exact)"]);
});

test("Map constructor and instance aliases preserve value and key authority", async () => {
  expect(
    await mapEffects(`const C=Map; const m=new C(); const alias=m;
    alias["set"]("one",()=>ctx.storage.grantUpload("1")); m.get("one")?.();`),
  ).toContain("calls storage.grantUpload (exact)");
  expect(
    await mapEffects(`const m=new Map([[()=>ctx.storage.grantUpload("1"), 1]]);
    for(const [key] of m) key();`),
  ).toContain("calls storage.grantUpload (exact)");
});

test("Array.from preserves entry authority, mapper receiver and exact two-argument tuple", async () => {
  const effects = await mapEffects(`const m=new Map([["one",()=>ctx.storage.grantUpload("1")]]);
    const from=Array.from;
    const rows=from(m, function([key,value],index,missing=()=>ctx.storage.metadata("1")) {
      missing(); this.run(); return value;
    },{run:()=>ctx.storage.grantUpload("1")});
    rows[0]();`);
  expect(effects).toContain("calls storage.grantUpload (exact)");
  expect(effects.some((effect) => effect.startsWith("reads storage ("))).toBe(true);
});

test("Map callbacks see entries added during traversal and may retain no-call state", async () => {
  expect(
    await mapEffects(`const m=new Map([["one",()=>0]]);
    m.forEach((run,key,source)=>{run();source.set("two",()=>ctx.storage.grantUpload("1"));});`),
  ).toContain("calls storage.grantUpload (exact)");
  expect(
    await mapEffects(`let run=()=>ctx.storage.grantUpload("1"); const m=new Map();
    Array.from(m,()=>{run=()=>0;return 1});run();`),
  ).toContain("calls storage.grantUpload (exact)");
});

test("escaped Map contents include both keys and values, including later mutations", async () => {
  expect(
    await mapEffects(`function consume(value){ return value; }
    const m=new Map([[()=>ctx.storage.grantUpload("1"),ctx]]);return consume(m);`),
  ).toContain("calls storage.grantUpload (exact)");
  expect(
    await mapEffects(`const m=new Map(); Promise.resolve(m);
    m.set("late",()=>ctx.storage.grantUpload("1"));`),
  ).toContain("calls storage.grantUpload (exact)");
});

test("native collection spellings cannot replace an authored constructor or consumer", async () => {
  expect(
    await mapEffects(`function Map(){return {set:()=>ctx.storage.grantUpload("1")};}
    new Map().set("x",1);`),
  ).toContain("calls storage.grantUpload (exact)");
  expect(
    await mapEffects(`const Array={from:()=>ctx.storage.grantUpload("1")};
    Array.from([]);`),
  ).toContain("calls storage.grantUpload (exact)");
});

test("find retains the selected local object identity for duplicate line aggregation", async () => {
  const result = await helperEffects(`
    function normalizeLines(lines:{productId:string;quantity:number}[]) {
      const result:{productId:string;quantity:number}[]=[];
      for(const line of lines) {
        const existing=result.find(item=>item.productId===line.productId);
        if(existing) existing.quantity+=line.quantity;
        else result.push({productId:line.productId,quantity:line.quantity});
      }
      return result;
    }
    export function run(lines:{productId:string;quantity:number}[]) {"use server";return normalizeLines(lines);}
  `);
  expect(result.linked.normalizeLines!.effects).toEqual([]);
});

test("compound local writes retain computed-key alternatives and coercion effects", async () => {
  expect(
    await mapEffects(
      `const counts={draft:0,confirmed:0};const key="draft";counts[key]+=1;return counts;`,
    ),
  ).toEqual([]);
  expect(
    await mapEffects(
      `const row={quantity:0};const rows=[row];rows[0].quantity+=1;return row.quantity;`,
    ),
  ).toEqual([]);
});

test("find predicate writes and the selected result share the original object identity", async () => {
  expect(
    await mapEffects(`const row={run:()=>0};
    const selected=[row].find(item=>{item.run=()=>ctx.storage.grantUpload("1");return true;});
    selected?.run();`),
  ).toContain("calls storage.grantUpload (exact)");
});

test("assignment through a possible receiver preserves the unselected container", async () => {
  const effects = await mapEffects(`const a={run:()=>ctx.storage.grantUpload("1")};
    const b={run:()=>ctx.storage.metadata("1")};
    const selected=Math.random()?a:b;selected.run=()=>0;a.run();b.run();`);
  expect(effects).toContain("calls storage.grantUpload (exact)");
  expect(effects.some((effect) => effect.startsWith("reads storage ("))).toBe(true);
});

test("definitely false native conditions retain condition effects and skip impossible writes", async () => {
  for (const value of ["undefined", "null", "false"]) {
    const effects =
      await mapEffects(`function condition(){ctx.storage.grantUpload("1");return ${value};}
      if(condition()){const absent=undefined;absent.quantity+=1;}else ctx.storage.metadata("1");`);
    expect(effects).toContain("calls storage.grantUpload (exact)");
    expect(effects.some((effect) => effect.startsWith("reads storage ("))).toBe(true);
  }
  await expect(
    mapEffects(`function write(value){value.quantity+=1;}write(undefined);`),
  ).rejects.toThrow("KST_UNSUPPORTED_SOURCE_FORM");
});

test("Map for-of observes entries introduced before iterator exhaustion", async () => {
  expect(
    await mapEffects(`const m=new Map([["first",()=>0]]);
    for(const [key,run] of m){run();m.set("late",()=>ctx.storage.grantUpload("1"));}`),
  ).toContain("calls storage.grantUpload (exact)");
});

test("lowered template member calls retain native callback arguments", async () => {
  const project = await normalizeProjectModules(
    [
      {
        path: "src/App.tsx",
        source: `import {For} from "solid-js";
    import {notify} from "effects-test-capability";
    export function App(props:{orders:{lines:{productId:string;quantity:number}[]}[]}) {
      return <For each={props.orders}>{order=><button onClick={()=>{
        const lines=order.lines.map(line=>({productId:line.productId,quantity:line.quantity}));
        notify(lines[0].productId);
      }}>Save</button>}</For>;
    }`,
      },
    ],
    { catalogRecords: NO_CATALOG_RECORDS_V1, admitsVehicleSpecifier: () => true },
  );
  const result = analyzeModule(project.files[0]!.nf, {
    capabilityImports: [{ local: "notify", path: ["storage", "grantUpload"] }],
  });
  expect(result.functions.App!.effects.map(renderEffect)).toContain(
    "calls storage.grantUpload (exact)",
  );
});

test("unowned and detached collection callbacks retain coded authority refusals", async () => {
  await expect(mapEffects(`const m=new Map();const set=m.set;set("x",1);`)).rejects.toThrow(
    "native Map method requires its exact receiver",
  );
  const injected = await normalizeSource(`()=>Array.from(new Map(),([key,value])=>value.run())`, {
    catalogRecords: NO_CATALOG_RECORDS_V1,
  });
  expect(() =>
    analyzeCallableModule(injected, {
      name: "run",
      bindings: {
        Map: { kind: "calls", subject: "map" },
        Array: { kind: "calls", subject: "array" },
      },
    }),
  ).toThrow("KST_UNSUPPORTED_SOURCE_FORM");
  // A package's rows are unmodelled data: calling a member of one is an opaque call.
  const foreign = await normalizeSource(
    `import {rows} from "pkg";export function run(){return rows.map(row=>row.run());}`,
    { catalogRecords: NO_CATALOG_RECORDS_V1 },
  );
  expect(
    analyzeModule(foreign, {
      foreignImports: [{ local: "rows", specifier: "pkg", imported: "rows" }],
      grants: [],
    }).functions.run!.effects.map(renderEffect),
  ).toEqual(["calls foreign:pkg#rows (envelope)"]);
});

test("a module-held native collection cannot hide a stored callback from its public owner", async () => {
  const result = await helperEffects(`import {CapabilityRoot as ctx} from "effects-test-capability";
    const m=new Map();
    export function configure(){"use server";m.set("run",()=>ctx.storage.grantUpload("1"));}
    export function run(){"use server";m.get("run")?.();}`);
  expect(result.ordinary.configure!.effects.map(renderEffect)).toContain(
    "calls storage.grantUpload (exact)",
  );
  expect(result.linked.configure!.effects.map(renderEffect)).toContain(
    "calls storage.grantUpload (exact)",
  );
});

test("an ambient ReadableStream constructor admits interpreted source callbacks and keeps their authority", async () => {
  // A response body's pull source: the host calls the callbacks later with
  // its own controller, so they escape as owned values and what they reach stays in the effects.
  const project = await normalizeProjectModules(
    [
      {
        path: "src/operations.tsx",
        source: `
    import {CapabilityRoot as ctx} from "effects-test-capability";
    export function run() {
      "use server";
      return new ReadableStream({
        pull: (controller: ReadableStreamDefaultController<number>) => { ctx.storage.grantUpload("1"); controller.enqueue(1); },
        cancel: () => undefined,
      });
    }
  `,
      },
    ],
    { catalogRecords: NO_CATALOG_RECORDS_V1, admitsVehicleSpecifier: () => true },
  );
  const root = project.files[0]!.nf;
  const options = { grants: [], capabilityImports: [{ local: "ctx", path: [] }] };
  const admitted = analyzeModule(root, { ...options, plainGlobals: new Set(["ReadableStream"]) });
  expect(admitted.functions.run!.effects.map(renderEffect)).toContain(
    "calls storage.grantUpload (exact)",
  );
  // Without the ambient row the constructor is a free name, opaque to ordinary analysis: it
  // calls the callbacks with unmodelled data, and what they reach stays in the effects.
  expect(analyzeModule(root, options).functions.run!.effects.map(renderEffect)).toContain(
    "calls storage.grantUpload (exact)",
  );
});
