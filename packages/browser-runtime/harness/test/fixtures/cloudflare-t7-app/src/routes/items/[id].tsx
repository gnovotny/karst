import "./item.css";
import { createMemo, Loading } from "solid-js";
import { query, useParams } from "@solidjs/router";
import { getItem } from "../../operations";

const item = query(getItem, "item");

export default function ItemPage() {
  const params = useParams();
  const row = createMemo(() => item(params.id!));
  return <main class="mx-auto max-w-2xl p-6"><Loading fallback={<p>Loading</p>}><div class="item-detail"><h1 id="item-title" class="text-2xl">{row()?.title ?? "missing"}</h1><p class="text-sm">by {row()?.by}</p></div></Loading><a href="/">Back</a></main>;
}
