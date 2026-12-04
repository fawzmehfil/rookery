import { publishingRoutes } from "@/server/publishing/publishing-routes";

type Context = RouteContext<"/api/variants/[publicationId]/versions/[versionId]/remix">;

/** Copy an exact published version into a new private draft for the signed-in creator. */
export async function POST(request: Request, ctx: Context) {
  const { publicationId, versionId } = await ctx.params;
  return publishingRoutes.remix(request, publicationId, versionId);
}
