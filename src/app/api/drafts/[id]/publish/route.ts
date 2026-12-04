import { publishingRoutes } from "@/server/publishing/publishing-routes";

type Context = RouteContext<"/api/drafts/[id]/publish">;

/** Publish the owned draft's saved revision `{ expectedRevision }` as an immutable version. */
export async function POST(request: Request, ctx: Context) {
  const { id } = await ctx.params;
  return publishingRoutes.publish(request, id);
}
