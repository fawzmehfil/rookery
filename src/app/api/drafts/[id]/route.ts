import { draftRoutes } from "@/server/drafts/draft-routes";

type Context = RouteContext<"/api/drafts/[id]">;

/** Open one owned draft. */
export async function GET(request: Request, ctx: Context) {
  const { id } = await ctx.params;
  return draftRoutes.read(request, id);
}

/** Save or rename an owned draft with `{ expectedRevision, title?, variant? }`. */
export async function PATCH(request: Request, ctx: Context) {
  const { id } = await ctx.params;
  return draftRoutes.update(request, id);
}

/** Delete an owned draft with `{ expectedRevision }`. Publications are kept. */
export async function DELETE(request: Request, ctx: Context) {
  const { id } = await ctx.params;
  return draftRoutes.remove(request, id);
}
