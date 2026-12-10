import { expect, test } from "vitest";
import { admitWireProject, normalizeProjectModules } from "@karst/nf-transform";
import { acceptedSourceAuthorImportableMembership } from "../src/accepted-source-membership.js";
import { deriveProject } from "../src/project-derive.js";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

const membership = { authorImportableMembership: acceptedSourceAuthorImportableMembership() };

test("accepted-source preparation admits the public mount handle as a type, with no runtime authority", async () => {
  const source = `import { Program, type ProgramHandle } from "karst/programs";
export type MountHandle = ProgramHandle;
export function Main() { return <Program name="answer" />; }
`;
  const project = await deriveProject([{ path: "app/main.tsx", source }], {
    routing: undefined,
    ...membership,
  });
  expect(project.files).toHaveLength(1);
  // Host re-admission carries its executor gate, without daemon catalog/type membership.
  const vehicle = { admitsVehicleSpecifier: () => true };
  const normalized = await normalizeProjectModules([{ path: "app/main.tsx", source }], {
    catalogRecords: NO_CATALOG_RECORDS_V1,
    ...vehicle,
  });
  await expect(admitWireProject(normalized.files, "internal", vehicle)).resolves.toHaveProperty(
    "projectId",
  );

  await expect(
    deriveProject(
      [
        {
          path: "app/main.tsx",
          source:
            'import { ProgramHandle } from "karst/programs";\nexport function useIt() { return ProgramHandle; }\n',
        },
      ],
      { routing: undefined, ...membership },
    ),
  ).rejects.toMatchObject({ code: "KST_UNRESOLVED_IMPORT" });

  await expect(
    deriveProject(
      [
        {
          path: "app/main.tsx",
          source:
            'import type { MissingHandle } from "karst/programs";\nexport type Handle = MissingHandle;\n',
        },
      ],
      { routing: undefined, ...membership },
    ),
  ).rejects.toMatchObject({ code: "KST_UNRESOLVED_IMPORT" });
});

test("namespace type members use the same public type roster", async () => {
  const source = `import type * as MP from "karst/programs";
export type MountHandle = MP.ProgramHandle;
`;
  await expect(
    deriveProject([{ path: "app/main.tsx", source }], { routing: undefined, ...membership }),
  ).resolves.toHaveProperty("files");
  const vehicle = { admitsVehicleSpecifier: () => true };
  const normalized = await normalizeProjectModules([{ path: "app/main.tsx", source }], {
    catalogRecords: NO_CATALOG_RECORDS_V1,
    ...vehicle,
  });
  await expect(admitWireProject(normalized.files, "internal", vehicle)).resolves.toHaveProperty(
    "projectId",
  );
});

test("karst/chat admits its values, every chat component as installed and its types", async () => {
  const source = `import { conversations, Chat, CompactChat, ChatRoot, ChatTranscript, ChatComposer, ChatQueue, ChatStop, ChatRoutePicker, ChatModelPicker,
  ChatPicks, ChatPageContext, type Conversation } from "karst/chat";
import { createSignal, onSettled, Show } from "solid-js";
export function Support() {
  const [chat, setChat] = createSignal<Conversation>();
  onSettled(() => { void conversations.open({ name: "support" }).then(setChat); });
  return <>
    <Show when={chat()}>{(c) => <Chat conversation={c()} />}</Show>
    <CompactChat conversation={chat()} />
    <ChatRoot conversation={chat()}><ChatTranscript compact /><ChatQueue /><ChatComposer placeholder="Ask" /><ChatStop />
      <ChatRoutePicker /><ChatModelPicker /><ChatPicks /><ChatPageContext /></ChatRoot>
  </>;
}
`;
  const project = await deriveProject([{ path: "app/main.tsx", source }], {
    routing: undefined,
    ...membership,
  });
  expect(project.files).toHaveLength(1);
  const vehicle = { admitsVehicleSpecifier: () => true };
  const normalized = await normalizeProjectModules([{ path: "app/main.tsx", source }], {
    catalogRecords: NO_CATALOG_RECORDS_V1,
    ...vehicle,
  });
  await expect(admitWireProject(normalized.files, "internal", vehicle)).resolves.toHaveProperty(
    "projectId",
  );
  for (const refused of [
    'import { Conversation } from "karst/chat";\nexport function useIt() { return Conversation; }\n',
    'import { chatInternals } from "karst/chat";\nexport function useIt() { return chatInternals; }\n',
    'import { conversations } from "karst/conversations";\nexport function useIt() { return conversations; }\n',
  ]) {
    await expect(
      deriveProject([{ path: "app/main.tsx", source: refused }], {
        routing: undefined,
        ...membership,
      }),
    ).rejects.toMatchObject({ code: "KST_UNRESOLVED_IMPORT" });
  }
});
