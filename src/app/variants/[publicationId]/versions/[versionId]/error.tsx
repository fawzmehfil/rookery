"use client";

import { PublicVersionUnavailable } from "@/features/public-variant/public-shell";
import styles from "@/features/public-variant/public-variant.module.css";

/** Unexpected render failures get the same retryable state as a storage outage. */
export default function PublicVersionError({ retry }: { error: unknown; retry: () => void }) {
  return (
    <PublicVersionUnavailable
      retry={<button type="button" className={styles.primary} onClick={() => retry()}>Try again</button>}
    />
  );
}
