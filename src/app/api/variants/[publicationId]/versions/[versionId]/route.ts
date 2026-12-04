import { publishingRoutes } from "@/server/publishing/publishing-routes";

type Context = RouteContext<"/api/variants/[publicationId]/versions/[versionId]">;

/** View an exact published version. Both IDs must match; no session is required. */
export async function GET(request: Request, ctx: Context) {
  const { publicationId, versionId } = await ctx.params;
  return publishingRoutes.read(request, publicationId, versionId);
}
