---
requires: storageEnabled
---

# storage — file uploads, blob fields, and metadata reads

A blob field holds one content-addressed value, never bytes or a URL: `{ ref: "sha256-<64 hex>", name?: string }`. The
storage runtime supplies the value: write it whole as a field value (`file: blobValue`) and pass it whole to
`Storage.metadata(blobValue)`. Fabricated refs, a bare `.ref` and constructed storage URLs fail. JSX `ref` is a DOM
ref callback, unrelated to stored content. Keep content type and size in storage metadata, not in application fields.

Import `Storage` from `karst/storage` in server code. Relaxed program server functions receive it even when the base
application imports no storage capability. Client imports refuse KST_PROGRAM_IMPORT_NOT_BINDABLE. `FileView value={record.file}` displays a whole
blob value as an image thumbnail linked to the file, or a download link; `DataTable`, `RecordCards` and `DetailList` do this for blob-shaped
values, and sort and search by the record's file name.

## store and inspect

`{ type: "blob" }` declares an optional blob field; `required: true` makes it required. Declare the collection and server
functions in the same project edit:

```tsx
// file: src/server/asset.ts
import {collection, create, findById} from "karst/db";
import {Storage} from "karst/storage";

export const Asset = collection("asset", {label: {type: "text"}, file: {type: "blob"}});

async function saveAsset(blob: { ref: string; name?: string }) {
  "use server";
  await create({collection: "asset", data: {label: "Uploaded asset", file: blob}});
}

async function assetInfo(id: string) {
  "use server";
  const asset = await findById({collection: "asset", id, select: {file: true}});
  if (!asset?.file) return null;
  return Storage.metadata(asset.file); // { size, contentType, state }
}
```

`Storage.metadata` runs inside an awaited server function. Use its `contentType` rather than inferring from a file name:
the stored type is what the sniffer accepted and the serve path sends. An unknown ref refuses `KST_STORAGE_ACCESS_DENIED`, and so does
a blob whose every referencing row is hidden from the caller.

## attach a file when a record is added

Use this when each new record gets a file, such as "attach a receipt photo when I add an expense". Give the collection a
`blob` field in CRUD's `fields`: CRUD's create and edit forms then show a file input for it, and Create uploads the file,
then saves the record holding it.

```json
{"collection":"expenses","titleField":"title","fields":[{"name":"title","type":"text","required":true},{"name":"receipt","type":"blob"}],"fileAccept":{"receipt":"images"}}
```

When you set `createFields`, list the blob field there too, such as `["title", "receipt"]`. `fileAccept` is optional:
`"images"` (the default) or `"documents"`. Done when the New dialog shows the Receipt file input. To add a file to a
record that already exists, use a flow below.

## upload and attach after confirmation

In a program `RecordList`, add `UploadFileAction` to `rowActions`. It inherits `collection`; fill `field` with a listed
blob field and `rowId` with `rowId`. Its `accept` slot lists two MIME strings, images and documents; choose one verbatim.
For a products list with a `photo` blob field, this item uploads a photo; choosing `photo` as the list's `detailField` shows
its thumbnail:

```json
{"template":{"library":"UploadFileAction"},"fills":{"field":{"kind":"field-path","path":["photo"]},"accept":{"kind":"literal","value":"image/png,image/jpeg,image/gif,image/webp,image/svg+xml"},"rowId":{"kind":"scope-binding","name":"rowId"}}}
```

For a custom flow, import `ConfirmedUpload` from `karst/catalog`; it handles file reading, hashing and the byte upload. Its
`grant` callback calls a server function returning `await Storage.grantUpload({ accept, maxBytes? })`; `attach` calls a
server function that writes the supplied `{ ref, name? }` to the record's blob field. Use the same MIME list for the picker
and grant. `maxBytes` defaults to the host file cap (10 MB locally). Grant from a server function the client calls: a Router
`query` refuses `grantUpload` (KST_STORAGE_REQUEST_INVALID `query`), because its value is cached, and an HTTP handler has no `Storage`
(KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS). Pass callbacks that call the server functions:
`grant={() => grantReceipt()}` and `attach={(file) => attachReceipt(props.expenseId, file)}`, where
`attachReceipt(id, file)` is a `"use server"` function that writes `file` to the expense's `receipt` field. Show the
size cap and the accepted types beside the file picker.

Cancel sends nothing. Confirm grants, uploads, then attaches before calling `onDone`. An attach failure shows the error and
keeps the chosen file for retry; the record keeps its previous file. Storage has no delete capability.

Storage authorizes without a user: a grant is the authority for its upload, and a stored file is served by the record that
references it, to a caller who can read that row under the collection's `access` rule.

## lifecycle

An uploaded object starts `pending`; attaching it to a row makes it `attached`; when the last row stops referencing it, it
becomes `orphaned`. The sweeper reclaims orphaned objects after a grace period, and pending ones older than the pending TTL.
Pending bytes are capped per tenant, and only the grant token holder can read them.

**Write the blob value into a row in the same request flow that received it.** A value held in memory across requests, or
parked in a non-blob column, is invisible to the refcount, so its bytes may be reclaimed.

## shape changes of blob fields

Blob fields follow topic `data`, section `shape changes`. When a blob field becomes required while rows hold
`null`, the only option is deleting those rows: no value can be typed for a blob. A removed blob field keeps its values, and
the objects they name stay attached until their row is deleted or cleanup drops the column.

## refusals

`KST_STORAGE_OBJECT_MISSING` is a never-uploaded or reclaimed ref at attach: upload again or correct the ref. `KST_STORAGE_PROVIDER_INCONSISTENT`, `KST_STORAGE_SWEEPER_FAILED`,
`KST_STORAGE_METADATA_PROTOCOL_FAILED`, `KST_STORAGE_UPLOAD_PROTOCOL_FAILED` and `KST_STORAGE_REQUEST_FAILED` are system or transport faults: surface them rather than retrying as a user fix.
