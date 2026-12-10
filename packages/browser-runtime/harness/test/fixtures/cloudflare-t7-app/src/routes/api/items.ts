import { create, find } from "karst/db";
export async function GET() {
  return Response.json({ ok: true, items: await find({ collection: "item" }), runtime: typeof navigator === "undefined" ? "none" : navigator.userAgent });
}
export async function POST({ request }: { request: Request }) {
  "use autocommit";
  const body = (await request.json()) as { title: string };
  return Response.json(await create({ collection: "item", data: { title: body.title } }));
}
