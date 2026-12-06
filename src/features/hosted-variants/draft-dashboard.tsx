"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { firstFlightVariant } from "@rookery/rules/fixtures";
import { ConfirmChange } from "@/features/objective-editor/confirmation";
import { createDraftSchema, variantTitleSchema, type DraftSummary, type HostedError, type HostedVariantClient } from "./contracts";
import { HostedFeedback } from "./hosted-feedback";
import { hostedVariantClient } from "./http-client";
import { accountDraftPath, accountDraftsPath } from "./paths";
import styles from "./hosted-workspace.module.css";

export function DraftDashboard({ client = hostedVariantClient }: { client?: HostedVariantClient }) {
  const [drafts, setDrafts] = useState<DraftSummary[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [pending, setPending] = useState(true);
  const busy = useRef(false);
  const [error, setError] = useState<HostedError | null>(null);
  const [announcement, announce] = useState("");
  const [rename, setRename] = useState<DraftSummary | null>(null);
  const [title, setTitle] = useState("");
  const [remove, setRemove] = useState<DraftSummary | null>(null);
  const [createdId, setCreatedId] = useState<string | null>(null);
  const expired = error?.code === "UNAUTHENTICATED";

  useEffect(() => {
    let cancelled = false;
    void Promise.resolve().then(() => client.listDrafts()).then(result => {
      if (cancelled) return;
      setPending(false);
      if (result.ok) {
        setDrafts(result.data.drafts);
        setCursor(result.data.nextCursor);
      } else setError(result.error);
    }).catch(() => {
      if (cancelled) return;
      setError({ code: "UNAVAILABLE", message: "Account drafts couldn't be loaded. Try again." });
      setPending(false);
    });
    return () => { cancelled = true; };
  }, [client]);

  async function run(work: () => Promise<void>) {
    if (busy.current || pending) return;
    busy.current = true;
    setPending(true);
    setError(null);
    try {
      await work();
    } catch {
      setError({ code: "UNAVAILABLE", message: "Couldn't confirm the change. Reload the draft list before trying again." });
    } finally {
      busy.current = false;
      setPending(false);
    }
  }

  function load(after?: string) {
    void run(async () => {
      const result = await client.listDrafts(after ? { after } : undefined);
      if (!result.ok) { setError(result.error); return; }
      setDrafts(current => after
        ? [...(current ?? []).filter(draft => !result.data.drafts.some(next => next.id === draft.id)), ...result.data.drafts]
        : result.data.drafts);
      setCursor(result.data.nextCursor);
      setRename(null);
      setRemove(null);
    });
  }

  return (
    <main className={styles.page}>
      <Link href="/editor">Browser workspace</Link>
      <h1>Account drafts</h1>
      <p>Manage private drafts saved to your account.</p>
      {pending && <p role="status">{drafts ? "Working…" : "Loading account drafts…"}</p>}
      <p aria-live="polite">{announcement}</p>
      {createdId && <Link href={accountDraftPath(createdId)}>Open new draft</Link>}
      {error && <HostedFeedback error={error} returnTo={accountDraftsPath} />}
      {error && <button type="button" disabled={pending} onClick={() => load()}>Reload draft list</button>}
      {error?.code === "REVISION_CONFLICT" && <p>Reload the draft list to review the latest title or revision before trying again.</p>}
      {drafts && !expired && (
        <section className={styles.panel} aria-label="Saved drafts">
          <button type="button" disabled={pending} onClick={() => void run(async () => {
            const result = await client.createDraft(createDraftSchema.parse({ title: "Untitled draft", variant: firstFlightVariant }));
            if (!result.ok) { setError(result.error); return; }
            setDrafts(current => [result.data, ...(current ?? []).filter(draft => draft.id !== result.data.id)]);
            setCreatedId(result.data.id);
            announce("Created a private draft from First Flight.");
          })}>Create draft</button>
          {drafts.length === 0 && <p>You have no account drafts yet. Create one here or copy a draft from your browser workspace.</p>}
          <ul className={styles.list}>
            {drafts.map(draft => (
              <li key={draft.id} className={styles.row}>
                <h2>{draft.title}</h2>
                <p>Revision {draft.revision} · <time dateTime={draft.updatedAt}>{new Date(draft.updatedAt).toLocaleDateString()}</time></p>
                <div className={styles.actions}>
                  <Link href={accountDraftPath(draft.id)} aria-label={`Open ${draft.title}`}>Open draft</Link>
                  <button type="button" disabled={pending} aria-label={`Rename ${draft.title}`} onClick={() => {
                    setRename(draft);
                    setTitle(draft.title);
                    setRemove(null);
                  }}>Rename</button>
                  <button type="button" disabled={pending} aria-label={`Delete ${draft.title}`} onClick={() => {
                    setRemove(draft);
                    setRename(null);
                  }}>Delete</button>
                </div>
                {rename?.id === draft.id && (
                  <form onSubmit={event => {
                    event.preventDefault();
                    const next = variantTitleSchema.safeParse(title);
                    if (!next.success) return;
                    void run(async () => {
                      const result = await client.updateDraft(draft.id, { expectedRevision: rename.revision, title: next.data });
                      if (!result.ok) { setError(result.error); return; }
                      setDrafts(current => current?.map(row => row.id === draft.id ? result.data : row) ?? []);
                      setRename(null);
                      announce(`Renamed draft to ${result.data.title}.`);
                    });
                  }}>
                    <label className={styles.field}>Draft title<input required maxLength={120} value={title} onChange={event => setTitle(event.target.value)} /></label>
                    <div className={styles.actions}>
                      <button type="submit" disabled={pending || !title.trim()}>Save title</button>
                      <button type="button" disabled={pending} onClick={() => setRename(null)}>Cancel rename</button>
                    </div>
                  </form>
                )}
                {remove?.id === draft.id && !pending && (
                  <ConfirmChange
                    message={`Delete “${draft.title}” from your account? Any published version will remain reachable at its public link.`}
                    confirmLabel="Confirm delete draft"
                    onCancel={() => setRemove(null)}
                    onConfirm={() => {
                      setRemove(null);
                      void run(async () => {
                        const result = await client.deleteDraft(draft.id, { expectedRevision: remove.revision });
                        if (!result.ok) { setError(result.error); return; }
                        setDrafts(current => current?.filter(row => row.id !== draft.id) ?? []);
                        if (createdId === draft.id) setCreatedId(null);
                        announce(`Deleted ${draft.title}.`);
                        // The server cursor is a draft ID. Refresh before paging if it was deleted.
                        if (cursor === draft.id) {
                          const page = await client.listDrafts();
                          if (!page.ok) { setCursor(null); setError(page.error); return; }
                          setDrafts(page.data.drafts);
                          setCursor(page.data.nextCursor);
                        }
                      });
                    }}
                  />
                )}
              </li>
            ))}
          </ul>
          {cursor && <button type="button" disabled={pending} onClick={() => load(cursor)}>Load more drafts</button>}
        </section>
      )}
    </main>
  );
}
