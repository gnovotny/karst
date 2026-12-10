import { createMemo, Errored, Loading } from "solid-js";
import { query } from "@solidjs/router";
import { Comments, ErrorState, LoadingState } from "karst/catalog";
import { type CollectionName, create, find } from "karst/db";
import { currentUser } from "karst/auth";
import { withLiveRefresh } from "karst/reactive-data";
import { hole, instanceKey } from "karst/templates";

/**
 * Comments on RecordDetail's selected record: a thread (oldest first when createdAtField is
 * filled) and an add box. Use as a RecordDetail section. Send posts only the typed body, the record link, and the server-stamped
 * author, author name and time.
 */
export function RecordComments() {
  const collection = hole<CollectionName>("collection", {
    doc: "The parent collection provided by RecordDetail.",
  });
  const load = withLiveRefresh(
    query(async (parent: string) => {
      "use server";
      const body = hole<string>("bodyField", {
        kind: "field-path",
        of: "relatedCollection",
        filter: "text",
        doc: "The comment's text field holding the typed body.",
      });
      const owner = hole<string>("ownerField", {
        kind: "field-path",
        of: "relatedCollection",
        filter: "text",
        required: false,
        doc: "Text field stamped with the current user's id; shown as the author when authorNameField is unfilled. Signed out or auth off writes null. The collection's access rule, not this stamp, decides who may add or edit a comment.",
      });
      const authorName = hole<string>("authorNameField", {
        kind: "field-path",
        of: "relatedCollection",
        filter: "text",
        required: false,
        doc: "Text field stamped with the current user's name and shown as the author. A blank name, or a signed-out or auth-off post, shows no author. The email is never written: comments may be public.",
      });
      const createdAt = hole<string>("createdAtField", {
        kind: "field-path",
        of: "relatedCollection",
        filter: "date",
        required: false,
        doc: "Date field stamped with the server time and used to sort oldest first. Omitted: server order.",
      });
      const rows = await find({
        collection: hole<CollectionName>("relatedCollection", {
          of: "collection",
          from: "related-collections",
          doc: "The comment collection, with a relationship targeting the parent collection.",
        }),
        where: {
          [hole<string>("parentField", {
            kind: "field-path",
            of: "relatedCollection",
            filter: "relationship-to",
            doc: "The comment's relationship field targeting the parent.",
          })]: { equals: parent },
        } as unknown as Parameters<typeof find>[0]["where"],
        sort: (createdAt === undefined ? [] : [{ [createdAt]: "asc" }]) as unknown as Parameters<
          typeof find
        >[0]["sort"],
        limit: null,
      });
      return rows.map((row) => {
        const fields = row as Readonly<Record<string, unknown>>;
        // With authorNameField, a blank name shows no author, never the owner id.
        const author =
          authorName !== undefined
            ? (fields[authorName] as string | null | undefined) || null
            : owner === undefined
              ? null
              : ((fields[owner] as string | null | undefined) ?? null);
        return {
          id: row.id,
          body: fields[body] as string,
          author,
          createdAt:
            createdAt === undefined
              ? null
              : ((fields[createdAt] as Date | null | undefined) ?? null),
        };
      });
    }, instanceKey()),
  );
  const add = async (parent: string, body: string) => {
    "use server";
    const owner = hole<string>("ownerField", {
      kind: "field-path",
      of: "relatedCollection",
      filter: "text",
      required: false,
      doc: "Text field stamped with the current user's id; shown as the author when authorNameField is unfilled. Signed out or auth off writes null. The collection's access rule, not this stamp, decides who may add or edit a comment.",
    });
    const authorName = hole<string>("authorNameField", {
      kind: "field-path",
      of: "relatedCollection",
      filter: "text",
      required: false,
      doc: "Text field stamped with the current user's name and shown as the author. A blank name, or a signed-out or auth-off post, shows no author. The email is never written: comments may be public.",
    });
    const createdAt = hole<string>("createdAtField", {
      kind: "field-path",
      of: "relatedCollection",
      filter: "date",
      required: false,
      doc: "Date field stamped with the server time and used to sort oldest first. Omitted: server order.",
    });
    const user = owner === undefined && authorName === undefined ? null : currentUser();
    await create({
      collection: hole<CollectionName>("relatedCollection", {
        of: "collection",
        from: "related-collections",
        doc: "The comment collection, with a relationship targeting the parent collection.",
      }),
      data: {
        [hole<string>("parentField", {
          kind: "field-path",
          of: "relatedCollection",
          filter: "relationship-to",
          doc: "The comment's relationship field targeting the parent.",
        })]: parent,
        [hole<string>("bodyField", {
          kind: "field-path",
          of: "relatedCollection",
          filter: "text",
          doc: "The comment's text field holding the typed body.",
        })]: body,
        ...(owner === undefined ? {} : { [owner]: user?.id ?? null }),
        ...(authorName === undefined ? {} : { [authorName]: user?.name ?? null }),
        ...(createdAt === undefined ? {} : { [createdAt]: new Date() }),
      } as never,
    });
  };
  const id = hole<() => string | undefined>("id", {
    kind: "scope-binding",
    doc: "RecordDetail's selected id accessor.",
  });
  const comments = createMemo(async () => {
    const current = id();
    if (current === undefined) return [];
    return await load(current);
  });
  const post = async (body: string) => {
    const current = id();
    if (current === undefined) throw new Error("No record selected.");
    await add(current, body);
  };
  return (
    <Errored fallback={(error, reset) => <ErrorState error={error()} onRetry={reset} />}>
      <Loading fallback={<LoadingState shape="rows" label="Loading comments..." />}>
        <Comments comments={comments()} onAdd={post} />
      </Loading>
    </Errored>
  );
}
