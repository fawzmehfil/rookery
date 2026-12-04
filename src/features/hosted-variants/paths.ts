export const accountDraftsPath = "/drafts";

/** Stable destination for opening a draft from the dashboard, copy, or remix. */
export function accountDraftPath(id: string): string {
  return `/editor/drafts/${encodeURIComponent(id)}`;
}

export function accountSignInPath(returnTo: string): string {
  return `/api/account/sign-in?returnTo=${encodeURIComponent(returnTo)}`;
}
