/**
 * Journal port contract suite against Memory reference.
 */
import { createMemoryJournal } from "../src/host-surface";
import { stripCommittedDataForTest } from "../src/memory-journal";
import { runJournalContractSuite } from "../src/testing/journal-contract";

runJournalContractSuite(() => createMemoryJournal(), {
  corruptCommittedPayload: (journal, id) => stripCommittedDataForTest(journal, id),
  createTransactionProbe: () => {
    const visible: string[] = [];
    const journal = createMemoryJournal({
      transaction: () => {
        const staged: string[] = [];
        return {
          context: {
            stage(value: string) {
              staged.push(value);
            },
          },
          commit() {
            visible.push(...staged);
          },
          rollback() {
            staged.length = 0;
          },
        };
      },
    });
    return {
      journal,
      stage(context, value) {
        context.stage(value);
      },
      visible() {
        return [...visible];
      },
    };
  },
});
