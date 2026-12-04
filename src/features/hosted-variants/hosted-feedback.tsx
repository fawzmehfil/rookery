import Link from "next/link";
import type { HostedError } from "./contracts";
import { accountSignInPath } from "./paths";

export function HostedFeedback({ error, returnTo, preservePage = false }: {
  error: HostedError;
  returnTo: string;
  preservePage?: boolean;
}) {
  if (error.code === "UNAUTHENTICATED") {
    return (
      <div role="alert">
        <p>Sign in to access your account drafts. Your session may have expired.</p>
        <a href={accountSignInPath(returnTo)} target={preservePage ? "_blank" : undefined} rel="noopener">
          {preservePage ? "Sign in in a new tab" : "Sign in"}
        </a>
        {preservePage && <p>Return to this tab after signing in and retry.</p>}
      </div>
    );
  }
  return (
    <div role="alert">
      <p>{error.message}</p>
      {!!error.issues?.length && <ul>{error.issues.map((issue, index) => <li key={index}>{issue.message}</li>)}</ul>}
      {error.code === "NOT_FOUND" && <Link href="/editor">Open browser workspace</Link>}
    </div>
  );
}
