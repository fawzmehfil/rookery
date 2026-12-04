"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { accountDraftsPath } from "@/features/hosted-variants/paths";

type AccountState =
  | { status: "loading" | "signed-out" | "unavailable" }
  | { status: "signed-in"; displayName: string };

/**
 * Minimal account state for the app shell. Renders nothing while loading or
 * when accounts are unavailable, so guest navigation never changes.
 */
export function AccountMenu({ className }: { className?: string }) {
  const [account, setAccount] = useState<AccountState>({ status: "loading" });

  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/account/me", { cache: "no-store", signal: controller.signal })
      .then((response) => (response.ok ? response.json() : { status: "unavailable" }))
      .then((data: AccountState) => setAccount(data))
      .catch(() => {
        if (!controller.signal.aborted) setAccount({ status: "unavailable" });
      });
    return () => controller.abort();
  }, []);

  // Only reached after the client fetch resolves, so window is available.
  const location = account.status === "loading" ? null : new URL(window.location.href);
  const failed = location?.searchParams.get("account") === "sign-in-failed";
  if (failed && location) {
    for (const key of ["account", "error", "error_description"]) location.searchParams.delete(key);
  }
  const returnTo = location ? `${location.pathname}${location.search}${location.hash}` : "/";

  if (account.status === "signed-out") {
    return (
      <span className={className}>
        {failed && <span role="alert">Sign-in didn&apos;t work. Try again.</span>}
        <a href={`/api/account/sign-in?returnTo=${encodeURIComponent(returnTo)}`}>Sign in</a>
      </span>
    );
  }
  if (account.status === "signed-in") {
    return (
      <form className={className} method="post" action="/api/account/sign-out">
        <span>Signed in as {account.displayName}</span>
        <Link href={accountDraftsPath}>Account drafts</Link>
        <input type="hidden" name="returnTo" value={returnTo} />
        <button type="submit">Sign out</button>
      </form>
    );
  }
  return null;
}
