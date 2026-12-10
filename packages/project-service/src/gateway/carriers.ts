/**
 * The gateway's record of its documents' carriers: which tab each named, the order they first
 * connected in, and which carrier is open. Pure state, no I/O. The gateway writes it as carriers
 * open and end, for every caller, and it is all a carrier event touches; Helm's app requests read
 * it (`app-requests.ts`) for the documents that reached Helm, whenever they did.
 *
 * A tab is a tab id (`karst.tab-id.v1`), a document a gateway client id. A duplicated tab shares its
 * id between two documents, and the one that connected last holds it.
 */

/** One document's carrier. */
export interface DocumentCarrier {
  /** The tab its latest carrier named, also after that carrier ended; undefined when it named none. */
  readonly tabId: string | undefined;
  /** Its place in the order documents first connected, from 1. A document keeps it across carriers. */
  readonly order: number;
  /** Its carrier is open now. */
  readonly open: boolean;
  /** While its carrier is not open: how many documents had connected when it ended. */
  readonly endedAt?: number;
}

/** What a reader of the record sees. */
export interface DocumentCarriers {
  /** The document's carrier; undefined when it never opened one. */
  of(clientId: string): DocumentCarrier | undefined;
  /** The document that last opened a carrier naming `tabId` and still holds it open. */
  newest(tabId: string): string | undefined;
  /** How many documents have connected: one that first connects from now has a higher `order`. */
  connected(): number;
}

export class DocumentCarrierTable implements DocumentCarriers {
  private readonly carriers = new Map<string, DocumentCarrier>();
  /** Each tab id's newest connected document. */
  private readonly tabs = new Map<string, string>();
  private count = 0;

  of(clientId: string): DocumentCarrier | undefined {
    return this.carriers.get(clientId);
  }

  newest(tabId: string): string | undefined {
    return this.tabs.get(tabId);
  }

  connected(): number {
    return this.count;
  }

  /** The document opened a carrier, naming `tabId` (undefined: it named none). */
  opened(clientId: string, tabId: string | undefined): void {
    const order = this.carriers.get(clientId)?.order ?? ++this.count;
    this.carriers.set(clientId, Object.freeze({ tabId, order, open: true }));
    if (tabId !== undefined) this.tabs.set(tabId, clientId);
  }

  /**
   * The document's carrier ended; false when none of its was open. Not the document's end: it may
   * open another, and it stays no new document. A tab its carrier held names no document until
   * one opens a carrier for it.
   */
  ended(clientId: string): boolean {
    const carrier = this.carriers.get(clientId);
    if (carrier?.open !== true) return false;
    this.carriers.set(clientId, Object.freeze({ ...carrier, open: false, endedAt: this.count }));
    if (carrier.tabId !== undefined && this.tabs.get(carrier.tabId) === clientId)
      this.tabs.delete(carrier.tabId);
    return true;
  }

  /** The gateway ended the document's client: its record goes, and a tab its carrier held names none. */
  forget(clientId: string): void {
    const carrier = this.carriers.get(clientId);
    if (carrier === undefined) return;
    this.carriers.delete(clientId);
    if (carrier.tabId !== undefined && this.tabs.get(carrier.tabId) === clientId)
      this.tabs.delete(carrier.tabId);
  }

  /** The gateway forgot its documents. The count stays, so a later document is still a later one. */
  clear(): void {
    this.carriers.clear();
    this.tabs.clear();
  }
}
