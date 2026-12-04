import Image from "next/image";
import Link from "next/link";
import type { ReactNode } from "react";
import { AccountMenu } from "@/features/account/account-menu";
import rookeryLogo from "../../app/icon.png";
import styles from "./public-variant.module.css";

/** Header shared by the public version page and its not-found and unavailable states. */
export function PublicHeader({ badge }: { badge?: string }) {
  return (
    <header className={styles.header}>
      <Link href="/" className={styles.brand} aria-label="Rookery home">
        <Image src={rookeryLogo} alt="" width={42} height={42} priority />
      </Link>
      {badge && <span className={styles.badge}>{badge}</span>}
      <AccountMenu className={styles.account} />
      <Link href="/editor" className={styles.headerLink}>Open the workshop</Link>
    </header>
  );
}

type StateProps = {
  eyebrow: string;
  title: string;
  children: ReactNode;
  actions: ReactNode;
};

function PublicState({ eyebrow, title, children, actions }: StateProps) {
  return (
    <main className={styles.page}>
      <a href="#public-state" className="skip-link">Skip to content</a>
      <PublicHeader />
      <section className={styles.state} id="public-state" aria-labelledby="public-state-title">
        <p className={styles.eyebrow}>{eyebrow}</p>
        <h1 id="public-state-title">{title}</h1>
        {children}
        <div className={styles.actions}>{actions}</div>
      </section>
    </main>
  );
}

/** Shown with a 404 for malformed, unknown and mismatched version links. */
export function PublicVersionNotFound() {
  return (
    <PublicState
      eyebrow="404 · Version not found"
      title="This variant link doesn’t lead to a published version"
      actions={<>
        <Link href="/editor" className={styles.primary}>Create a variant</Link>
        <Link href="/" className={styles.secondary}>Rookery home</Link>
      </>}
    >
      <p>
        The link may be incomplete, mistyped, or mixed up between two variants.
        Each published version has its own link, and both parts of it have to
        match. Ask whoever shared it to copy the link again.
      </p>
    </PublicState>
  );
}

/** Shown when published variants can't be read right now. Nothing is lost. */
export function PublicVersionUnavailable({ retry }: { retry: ReactNode }) {
  return (
    <PublicState
      eyebrow="Temporarily unavailable"
      title="This variant can’t be loaded right now"
      actions={<>
        {retry}
        <Link href="/editor" className={styles.secondary}>Open the workshop</Link>
      </>}
    >
      <p role="alert">
        Published variants are unavailable at the moment. The link is still
        valid and the version hasn’t changed. Try again in a little while.
      </p>
    </PublicState>
  );
}
