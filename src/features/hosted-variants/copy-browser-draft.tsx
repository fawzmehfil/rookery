"use client";

import Link from "next/link";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { VariantDefinition } from "@rookery/rules";
import { playtestDraft } from "@/features/variant-editor/model";
import { createDraftSchema, type HostedError, type HostedVariantClient } from "./contracts";
import { HostedFeedback } from "./hosted-feedback";
import { hostedVariantClient } from "./http-client";
import { accountDraftPath, accountDraftsPath } from "./paths";
import styles from "./hosted-workspace.module.css";

export function CopyBrowserDraft({ draft, locallySafe, client = hostedVariantClient, signedIn, onOpen }: {
  draft: VariantDefinition;
  locallySafe: boolean;
  client?: HostedVariantClient;
  signedIn?: boolean;
  onOpen?: (path: string) => void;
}) {
  const [available, setAvailable] = useState(false);
  const [pending, setPending] = useState(false);
  const locked = useRef(false);
  const [error, setError] = useState<HostedError | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const latest = useRef({ draft, locallySafe });
  const mounted = useRef(false);
  useLayoutEffect(() => { latest.current = { draft, locallySafe }; }, [draft, locallySafe]);
  useEffect(() => {
    mounted.current = true;
    const controller = new AbortController();
    if (signedIn === undefined) {
      void fetch("/api/account/me", { cache: "no-store", signal: controller.signal })
        .then(response => response.ok ? response.json() : null)
        .then(account => { if (!controller.signal.aborted) setAvailable(account?.status === "signed-in"); })
        .catch(() => {});
    }
    return () => { mounted.current = false; controller.abort(); };
  }, [signedIn]);

  if (!(signedIn ?? available)) return null;
  const valid = playtestDraft(draft);

  async function copy() {
    if (locked.current || !valid) return;
    const input = createDraftSchema.safeParse({ title: valid.name, variant: valid });
    if (!input.success) return;
    locked.current = true;
    setPending(true);
    setError(null);
    try {
      const result = await client.createDraft(input.data);
      if (!mounted.current) return;
      if (!result.ok) { setError(result.error); return; }
      const path = accountDraftPath(result.data.id);
      setCopied(path);
      if (latest.current.draft === draft && latest.current.locallySafe) {
        if (onOpen) onOpen(path);
        else window.location.assign(path);
      }
    } catch {
      if (mounted.current) setError({ code: "UNAVAILABLE", message: "Couldn't confirm the copy. Check Account drafts before retrying. Your browser draft is still open." });
    } finally {
      locked.current = false;
      if (mounted.current) setPending(false);
    }
  }

  return (
    <section className={styles.panel} aria-label="Copy browser draft to account">
      <div className={styles.actions}>
        <Link href={accountDraftsPath}>Account drafts</Link>
        <button type="button" disabled={!valid || pending} onClick={() => void copy()}>Copy to my account</button>
      </div>
      <p>Your browser workspace keeps its own copy. Account edits are saved separately.</p>
      {!valid && <p>Fix the draft’s validation issues before copying.</p>}
      {pending && <p aria-live="polite">Creating a private account copy…</p>}
      {error && <HostedFeedback error={error} returnTo="/editor" preservePage />}
      {copied && <p role="status">Private copy created. <a href={copied} target="_blank" rel="noopener">Open account copy in a new tab</a></p>}
    </section>
  );
}
