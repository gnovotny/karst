import { catalogEntry } from "../../solid-roster/catalog-entry";

export default catalogEntry({
  facts: {
    RecordDetailView: {
      description:
        "One record's page body: a head with its title, actions and a ⋯ menu, its fields as a DetailList, then sections, with a loading skeleton while the record reads.",
      guidance:
        "A RecordDetail instance renders this component from karst/catalog; place that template rather than this component, since it supplies the record read, and change its fields, colors, actions and sections through the template's slots. id and record are accessors: record() is the record read for id(), null when it is missing, and the loading skeleton shows until the first read answers. The head shows while record()'s id equals id(): the title is the record's _label, else its id. With listPath returning a path the head reads pluralLabel(collection) linking there, a chevron, then the title as h1, and once the record loads the document title is pageTitle(title), so the page needs no <Title> of its own; otherwise the title is an h2. actions renders beside the title, and menuActions inside an ActionMenu after it. fields is an ordered array of { key, header }; omit it for every field. aggregateFields, RecordList's aggregateColumns entries, follow the fields (or every field), each showing the record's _rollups value under its key; a remaining one shows the record's totalField less that value. colors is [{ key, value, color }] as DetailList takes it. sections renders under the fields while the head shows. No id or a missing record shows DetailList's empty state. On a project page, only for a change the slots do not offer: read component/RecordDetailView/source with get_guidance, write it to src/catalog/RecordDetailView.tsx, import RecordDetailView from there in the page, and edit the copy; the instance then reads diverged, as after any hand edit, and the copy no longer follows the catalog.",
      relatedExports: ["DetailList", "ActionMenu", "LoadingState"],
      section: "Data display",
    },
  },
});
