"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import {
  publicVersionPath,
  type HostedDraft, type HostedError, type HostedResult, type HostedVariantClient, type PublishedVersion,
} from "@/features/hosted-variants/contracts";
import { hostedVariantClient } from "@/features/hosted-variants/http-client";
import { accountDraftPath, accountDraftsPath, accountSignInPath } from "@/features/hosted-variants/paths";
import styles from "./public-variant.module.css";

type Account = "checking" | "signed-in" | "signed-out" | "unavailable";

type Phase =
  | { step: "closed" | "open" | "pending" }
  | { step: "created"; path: string; attributed: boolean }
  | { step: "failed"; error: HostedError };

export type RemixActionProps = {
  /** The exact published version this page shows. It is the remix source. */
  version: PublishedVersion;
  client?: HostedVariantClient;
  /** Opens the created draft. Defaults to a full navigation to the account editor. */
  onOpen?: (path: string) => void;
};

/**
 * The remix entry point on an exact-version page.
 *
 * The remix endpoint creates a new draft on every request, so this sends one
 * request per confirmation and never retries by itself. Arriving on the page,
 * including after sign-in, creates nothing: the visitor has to open the panel
 * and confirm. When the outcome can't be confirmed, it says a draft may exist
 * and points to Account drafts before offering another attempt.
 */
export function RemixAction({ version, client = hostedVariantClient, onOpen }: RemixActionProps) {
  const sourcePublicationId = version.publication.id;
  const sourceVersionId = version.id;
  const pagePath = publicVersionPath({ publicationId: sourcePublicationId, versionId: sourceVersionId });
  const [account, setAccount] = useState<Account>("checking");
  const [attempt, setAttempt] = useState(0);
  const [phase, setPhase] = useState<Phase>({ step: "closed" });
  const locked = useRef(false);
  const mounted = useRef(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const focusTarget = useRef<HTMLElement | null>(null);
  const wasOpen = useRef(false);
  const panelId = useId();
  const headingId = useId();
  const detailId = useId();

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/account/me", { cache: "no-store", signal: controller.signal })
      .then((response) => (response.ok ? response.json() : null))
      .then((data: { status?: string } | null) => {
        setAccount(data?.status === "signed-in" || data?.status === "signed-out" ? data.status : "unavailable");
      })
      .catch(() => {
        if (!controller.signal.aborted) setAccount("unavailable");
      });
    return () => controller.abort();
  }, [attempt]);

  const view = phase.step === "open" ? (account === "signed-in" ? "confirm" : account) : phase.step;

  // Move focus into the panel when its content changes, and back to the
  // button when it closes. Focus stays put while a request is pending.
  useEffect(() => {
    if (view === "closed") {
      if (wasOpen.current) trigger.current?.focus();
    } else if (view !== "pending") {
      focusTarget.current?.focus();
    }
    wasOpen.current = view !== "closed";
  }, [view]);

  const focusHere = useCallback((element: HTMLElement | null) => { focusTarget.current = element; }, []);

  async function create() {
    if (locked.current) return;
    locked.current = true;
    setPhase({ step: "pending" });

    let result: HostedResult<HostedDraft>;
    try {
      result = await client.remixVersion({ publicationId: sourcePublicationId, versionId: sourceVersionId });
    } catch {
      result = { ok: false, error: { code: "UNAVAILABLE", message: "The request could not be confirmed." } };
    }
    if (!mounted.current) return;

    if (!result.ok) {
      locked.current = false;
      if (result.error.code === "UNAUTHENTICATED") setAccount("signed-out");
      setPhase({ step: "failed", error: result.error });
      return;
    }

    // Stays locked: this confirmation has produced its one draft.
    const parent = result.data.remixParent;
    const path = accountDraftPath(result.data.id);
    setPhase({
      step: "created",
      path,
      attributed: parent?.publicationId === sourcePublicationId && parent.versionId === sourceVersionId,
    });
    try {
      if (onOpen) onOpen(path);
      else window.location.assign(path);
    } catch {
      // The link in the panel opens the same draft without another request.
    }
  }

  const close = () => setPhase({ step: "closed" });
  const busy = phase.step === "pending";
  const done = phase.step === "created";
  const sourceLabel = `version ${version.versionNumber} by ${version.publication.creator.displayName}`;

  return (
    <>
      <button
        ref={trigger}
        type="button"
        className={styles.secondary}
        aria-expanded={phase.step !== "closed"}
        aria-controls={panelId}
        aria-disabled={busy || done || undefined}
        onClick={() => {
          if (busy || done) return;
          setPhase(phase.step === "closed" ? { step: "open" } : { step: "closed" });
        }}
      >
        Remix this version
      </button>

      {phase.step !== "closed" && (
        <section id={panelId} className={styles.remixPanel} aria-labelledby={headingId}>
          <h2 id={headingId}>Make your own remix</h2>
          <p id={detailId}>
            Remixing copies this version’s title and rules into a new draft in your account.
            The draft is private until you publish it, and your published remix credits {sourceLabel}.
            This original never changes.
          </p>

          {view === "checking" && <p role="status">Checking your account…</p>}

          {view === "signed-out" && (
            <>
              <p>
                Sign in to create the remix. You’ll come back to this page, and nothing is
                created until you confirm here.
              </p>
              <div className={styles.remixActions}>
                <a ref={focusHere} className={styles.primary} href={accountSignInPath(pagePath)}>Sign in to remix</a>
                <button type="button" className={styles.secondary} onClick={close}>Not now</button>
              </div>
            </>
          )}

          {view === "unavailable" && (
            <>
              <p role="alert">Accounts can’t be reached right now, so a remix can’t be created. You can still play this version.</p>
              <div className={styles.remixActions}>
                <button ref={focusHere} type="button" className={styles.secondary} onClick={() => {
                  setAccount("checking");
                  setAttempt((value) => value + 1);
                }}>Check again</button>
                <button type="button" className={styles.secondary} onClick={close}>Close</button>
              </div>
            </>
          )}

          {(view === "confirm" || view === "pending") && (
            <>
              <div className={styles.remixActions}>
                <button
                  ref={focusHere}
                  type="button"
                  className={styles.secondary}
                  aria-describedby={detailId}
                  aria-disabled={busy || undefined}
                  onClick={() => { if (!busy) close(); }}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className={styles.primary}
                  aria-disabled={busy || undefined}
                  onClick={() => void create()}
                >
                  Create private remix
                </button>
              </div>
              <p className={styles.remixStatus} role="status">{busy ? "Creating your private remix…" : ""}</p>
            </>
          )}

          {phase.step === "created" && (
            <>
              <p role="status">
                {phase.attributed
                  ? `Your private remix of ${sourceLabel} was created. Opening it in the editor…`
                  : "Your private draft was created. Opening it in the editor…"}
              </p>
              <div className={styles.remixActions}>
                <a ref={focusHere} className={styles.primary} href={phase.path}>Open your remix draft</a>
              </div>
              <p className={styles.note}>If the editor doesn’t open, use this link. It opens the draft that was just created.</p>
            </>
          )}

          {phase.step === "failed" && (
            <Failure
              error={phase.error}
              signInPath={accountSignInPath(pagePath)}
              focusHere={focusHere}
              onRetry={() => setPhase({ step: "open" })}
              onClose={close}
            />
          )}
        </section>
      )}
    </>
  );
}

function Failure({ error, signInPath, focusHere, onRetry, onClose }: {
  error: HostedError;
  signInPath: string;
  focusHere: (element: HTMLElement | null) => void;
  onRetry: () => void;
  onClose: () => void;
}) {
  if (error.code === "UNAUTHENTICATED") {
    return (
      <>
        <p role="alert">You’re signed out, so no remix was created. Sign in and you’ll come back to this page.</p>
        <div className={styles.remixActions}>
          <a ref={focusHere} className={styles.primary} href={signInPath}>Sign in to remix</a>
          <button type="button" className={styles.secondary} onClick={onClose}>Not now</button>
        </div>
      </>
    );
  }
  if (error.code === "NOT_FOUND") {
    return (
      <>
        <p role="alert">This version can’t be remixed because it is no longer available. No draft was created.</p>
        <div className={styles.remixActions}>
          <button ref={focusHere} type="button" className={styles.secondary} onClick={onClose}>Close</button>
        </div>
      </>
    );
  }
  if (error.code !== "UNAVAILABLE") {
    return (
      <>
        <p role="alert">The remix wasn’t created. {error.message}</p>
        <div className={styles.remixActions}>
          <button ref={focusHere} type="button" className={styles.secondary} onClick={onRetry}>Try again</button>
          <button type="button" className={styles.secondary} onClick={onClose}>Close</button>
        </div>
      </>
    );
  }
  return (
    <>
      <p role="alert">
        We couldn’t confirm whether the remix was created. It may already be in your account.
        Check Account drafts before trying again, so you don’t end up with two copies.
      </p>
      <div className={styles.remixActions}>
        <a ref={focusHere} className={styles.primary} href={accountDraftsPath} target="_blank" rel="noopener">
          Check Account drafts (opens a new tab)
        </a>
        <button type="button" className={styles.secondary} onClick={onRetry}>Try again</button>
        <button type="button" className={styles.secondary} onClick={onClose}>Close</button>
      </div>
    </>
  );
}
