import { draftRoutes } from "@/server/drafts/draft-routes";

/** List the signed-in creator's private drafts (50 per page, `?after=` cursor). */
export function GET(request: Request) {
  return draftRoutes.list(request);
}

/** Create a private draft from `{ title, variant }`. */
export function POST(request: Request) {
  return draftRoutes.create(request);
}
