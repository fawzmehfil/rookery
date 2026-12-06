"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { VariantDefinition } from "@rookery/rules";
import { DraftControls } from "@/features/draft-persistence/draft-controls";
import { downloadText } from "@/features/draft-persistence/download";
import { serializeAccountRecovery } from "@/features/draft-persistence/envelope";
import type { LastImport } from "@/features/draft-persistence/use-draft-persistence";
import { LocalPlaytest } from "@/features/local-playtest/local-playtest";
import { createLocalSession, type LocalSession } from "@/features/local-playtest/local-session";
import { ConfirmChange } from "@/features/objective-editor/confirmation";
import { PieceAppearanceProvider } from "@/features/piece-library/appearance";
import { draftIssues } from "@/features/variant-editor/model";
import { VariantEditor } from "@/features/variant-editor/variant-editor";
import { createDraftSchema, publicVersionPath, recordIdSchema, type HostedDraft, type HostedError, type HostedVariantClient } from "./contracts";
import { HostedFeedback } from "./hosted-feedback";
import { hostedVariantClient } from "./http-client";
import { accountDraftPath, accountDraftsPath } from "./paths";
import styles from "./hosted-workspace.module.css";

const unavailable: HostedError = { code: "UNAVAILABLE", message: "Couldn't confirm the request. Your edits are still in this tab." };

export function AccountEditor({ id, client = hostedVariantClient }: { id: string; client?: HostedVariantClient }) {
  return <DraftLoader key={id} id={id} client={client} />;
}

function DraftLoader({ id, client }: { id: string; client: HostedVariantClient }) {
  const [attempt, retry] = useState(0);
  const [draft, setDraft] = useState<HostedDraft | null>(null);
  const [error, setError] = useState<HostedError | null>(null);
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        if (!recordIdSchema.safeParse(id).success) {
          setError({ code: "NOT_FOUND", message: "This draft link is invalid." });
          return;
        }
        const result = await client.readDraft(id);
        if (cancelled) return;
        if (result.ok) setDraft(result.data);
        else setError(result.error);
      } catch {
        if (!cancelled) setError(unavailable);
      }
    })();
    return () => { cancelled = true; };
  }, [id, client, attempt]);

  if (draft) return <PieceAppearanceProvider><DraftEditor initial={draft} client={client} /></PieceAppearanceProvider>;
  return (
    <main className={styles.page}>
      <Link href={accountDraftsPath}>Account drafts</Link>
      <h1>Open account draft</h1>
      {error ? (
        <>
          <HostedFeedback error={error} returnTo={accountDraftPath(id)} />
          <button type="button" onClick={() => { setError(null); retry(value => value + 1); }}>Retry opening draft</button>
        </>
      ) : <p role="status">Loading account draft…</p>}
    </main>
  );
}

function DraftEditor({ initial, client }: { initial: HostedDraft; client: HostedVariantClient }) {
  const [saved, setSaved] = useState(initial);
  const [title, setTitle] = useState(initial.title);
  const [draft, setDraft] = useState<VariantDefinition>(initial.variant);
  const [mount, setMount] = useState<{ key: number; draft: VariantDefinition }>({ key: 0, draft: initial.variant });
  const [session, setSession] = useState<LocalSession | null>(null);
  const [error, setError] = useState<HostedError | null>(null);
  const [conflict, setConflict] = useState(false);
  const [pending, setPending] = useState<"save" | "publish" | "copy" | null>(null);
  const operation = useRef(false);
  const [confirmation, setConfirmation] = useState<{ revision: number; snapshot: VariantDefinition; title: string } | null>(null);
  const [published, setPublished] = useState<{ url: string; revision: number } | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [announcement, announce] = useState("");
  const [imported, setImported] = useState<{ info: LastImport; previous: VariantDefinition; previousTitle: string } | null>(null);
  const path = accountDraftPath(initial.id);
  const serializedSaved = useMemo(() => JSON.stringify(saved.variant), [saved.variant]);
  const current = useMemo(() => createDraftSchema.safeParse({ title, variant: draft }), [title, draft]);
  const dirty = !current.success || title !== saved.title || JSON.stringify(current.data.variant) !== serializedSaved;

  useEffect(() => {
    if (!dirty) return;
    function keepWork(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = "";
    }
    window.addEventListener("beforeunload", keepWork);
    return () => window.removeEventListener("beforeunload", keepWork);
  }, [dirty]);

  const onDraftChange = useCallback((next: VariantDefinition) => {
    setDraft(next);
    setImported(current => next === mount.draft ? current : null);
    setConfirmation(current => current?.snapshot === next ? current : null);
  }, [mount.draft]);

  const issues = useMemo(() => draftIssues(draft).filter(issue => issue.severity === "error"), [draft]);
  const valid = current.success && issues.length === 0;

  function replaceDraft(next: VariantDefinition) {
    setDraft(next);
    setConfirmation(null);
    setMount(current => ({ key: current.key + 1, draft: next }));
  }

  async function run(kind: NonNullable<typeof pending>, action: () => Promise<void>) {
    if (operation.current) return;
    operation.current = true;
    setPending(kind);
    setError(null);
    try {
      await action();
    } catch {
      setError(unavailable);
    } finally {
      operation.current = false;
      setPending(null);
    }
  }

  function reportError(failure: HostedError) {
    setError(failure);
    if (failure.code === "REVISION_CONFLICT") setConflict(true);
  }

  function save(snapshot: VariantDefinition, asCopy = false) {
    const payload = createDraftSchema.safeParse({ title, variant: snapshot });
    if (!payload.success || draftIssues(snapshot).some(issue => issue.severity === "error")) return;
    const sentTitle = title;
    void run(asCopy ? "copy" : "save", async () => {
      const result = asCopy
        ? await client.createDraft(payload.data)
        : await client.updateDraft(saved.id, { ...payload.data, expectedRevision: saved.revision });
      if (!result.ok) { reportError(result.error); return; }
      if (asCopy) {
        setCopiedId(result.data.id);
        announce("Your edits were saved as a separate private draft.");
      } else {
        if (result.data.id !== saved.id || result.data.revision <= saved.revision ||
          result.data.title !== payload.data.title || JSON.stringify(result.data.variant) !== JSON.stringify(payload.data.variant)) {
          reportError({ code: "UNAVAILABLE", message: "The save response didn't match what was submitted. Open the saved draft in another tab before retrying." });
          return;
        }
        setSaved(result.data);
        // Normalize the title only if the user hasn't moved on since submitting.
        setTitle(current => current === sentTitle ? result.data.title : current);
      }
    });
  }

  function canPublish(snapshot: VariantDefinition) {
    return snapshot === draft && valid && !dirty && !pending && !conflict && !error;
  }

  function publish(snapshot: VariantDefinition) {
    if (confirmation?.revision !== saved.revision || confirmation.snapshot !== snapshot ||
      confirmation.title !== title || !canPublish(snapshot)) return;
    const revision = saved.revision;
    setConfirmation(null);
    void run("publish", async () => {
      const result = await client.publishDraft(saved.id, { expectedRevision: revision });
      if (!result.ok) { reportError(result.error); return; }
      if (result.data.title !== saved.title || JSON.stringify(result.data.variant) !== serializedSaved) {
        reportError({ code: "UNAVAILABLE", message: "The publication response didn't match the requested revision. Check your account before retrying." });
        return;
      }
      const versionPath = publicVersionPath({ publicationId: result.data.publication.id, versionId: result.data.id });
      setPublished({ revision, url: new URL(versionPath, window.location.origin).href });
      announce(`Revision ${revision} was published.`);
    });
  }

  const allowLeave = () => !dirty || window.confirm("Leave this draft? Unsaved changes are still in this tab.");

  if (session) return (
    <LocalPlaytest initialSession={session} onLeave={allowLeave} onReturnToEditor={() => {
      setMount(current => ({ key: current.key + 1, draft }));
      setSession(null);
    }} />
  );

  return (
    <VariantEditor
      key={mount.key}
      initialVariant={mount.draft}
      initialMessage="This draft is private. Save your changes to keep them in your account."
      draftLabel="Account draft"
      onLeave={allowLeave}
      onDraftChange={onDraftChange}
      onPlaytest={variant => {
        const result = createLocalSession(variant);
        if (!result.ok) return "Fix the draft before starting playtest.";
        setDraft(variant);
        setSession(result.value);
      }}
      draftControls={snapshot => {
        const acknowledged = snapshot === draft && !dirty;
        const readyToSave = snapshot === draft && valid;
        const publishable = canPublish(snapshot);
        return (
          <>
            <section className={styles.panel} aria-label="Account save and publication">
              <div className={styles.actions}>
                <Link href={accountDraftsPath} onNavigate={event => { if (!allowLeave()) event.preventDefault(); }}>Account drafts</Link>
                <Link href="/editor" onNavigate={event => { if (!allowLeave()) event.preventDefault(); }}>Browser workspace</Link>
              </div>
              <label className={styles.field}>Account draft title<input value={title} maxLength={120} onChange={event => {
                setTitle(event.target.value);
                setConfirmation(null);
                setImported(null);
              }} /></label>
              {initial.remixParent && <p>Remixed from <Link href={publicVersionPath(initial.remixParent)} target="_blank">the original public version</Link>.</p>}
              <p role="status">{pending === "save" ? "Saving account draft…" :
                pending === "publish" ? "Publishing saved revision…" :
                pending === "copy" ? "Saving a separate private copy…" :
                conflict ? "Save conflict. Your edits are still in this tab." :
                !valid ? `Fix the draft title or validation issues before saving. Revision ${saved.revision} is still saved.` :
                acknowledged ? `Saved to your account · revision ${saved.revision}` : "Unsaved changes"}
              </p>
              {error && <HostedFeedback error={error} returnTo={path} preservePage />}
              <div className={styles.actions}>
                <button type="button" disabled={!readyToSave || !!pending || acknowledged || conflict} onClick={() => save(snapshot)}>Save account draft</button>
                <button type="button" disabled={!publishable} onClick={() => setConfirmation({ revision: saved.revision, snapshot, title })}>Publish saved revision</button>
                {error && !conflict && acknowledged && <button type="button" onClick={() => setError(null)}>Dismiss error</button>}
              </div>
              {conflict && (
                <>
                  <p>Another session changed this draft. Open its latest saved revision in another tab to compare, download your edits, or save them as a separate draft.</p>
                  <div className={styles.actions}>
                    <a href={path} target="_blank" rel="noopener">Open latest saved draft in a new tab</a>
                    <button type="button" disabled={!readyToSave || !!pending} onClick={() => save(snapshot, true)}>Save edits as a new draft</button>
                  </div>
                </>
              )}
              {(!acknowledged || conflict) && (
                <button type="button" onClick={() => downloadText("rookery-unsaved-edits.json", serializeAccountRecovery(title, snapshot), "application/json")}>
                  Download edits for recovery
                </button>
              )}
              {copiedId && <a href={accountDraftPath(copiedId)} target="_blank" rel="noopener">Open recovery copy</a>}
              {confirmation?.snapshot === snapshot && confirmation.title === title && publishable && (
                <ConfirmChange
                  message={`Publish revision ${confirmation.revision}? Anyone with the public link can view and play this saved snapshot. Later edits create a separate version if published.`}
                  confirmLabel="Confirm public publication"
                  onConfirm={() => publish(snapshot)}
                  onCancel={() => setConfirmation(null)}
                />
              )}
              {published && (
                <div>
                  <p>Published revision {published.revision}</p>
                  <a className={styles.url} href={published.url} target="_blank" rel="noopener">{published.url}</a>
                  <button type="button" onClick={async () => {
                    try { await navigator.clipboard.writeText(published.url); announce("Public link copied."); }
                    catch { announce("Couldn't copy automatically. Select the public link text to copy it."); }
                  }}>Copy public link</button>
                </div>
              )}
              <p aria-live="polite">{announcement}</p>
            </section>
            <DraftControls
              draft={snapshot}
              notice={null}
              allowAccountRecovery
              lastImport={imported?.info ?? null}
              onImport={(next, fileName, accountTitle) => {
                setImported({ info: { name: next.name, fileName, previousName: snapshot.name }, previous: snapshot, previousTitle: title });
                if (accountTitle !== undefined) setTitle(accountTitle);
                replaceDraft(next);
              }}
              onUndoImport={() => {
                if (imported) {
                  setTitle(imported.previousTitle);
                  replaceDraft(imported.previous);
                }
                setImported(null);
              }}
            />
          </>
        );
      }}
    />
  );
}
