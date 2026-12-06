"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { publicVersionPath, type HostedVariantClient, type PublishedVersion, type VersionReference } from "./contracts";

/**
 * Names the exact public version a draft was remixed from. A draft carries
 * only the parent's IDs, so the title and creator come from the public read.
 * The link works straight away and keeps a neutral label if that read fails.
 */
export function RemixSource({ parent, client }: { parent: VersionReference; client: HostedVariantClient }) {
  const { publicationId, versionId } = parent;
  const [source, setSource] = useState<PublishedVersion | null>(null);

  useEffect(() => {
    let cancelled = false;
    void Promise.resolve()
      .then(() => client.readPublishedVersion({ publicationId, versionId }))
      .then((result) => {
        if (!cancelled && result.ok && result.data.id === versionId && result.data.publication.id === publicationId) {
          setSource(result.data);
        }
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [client, publicationId, versionId]);

  return (
    <p>
      Remixed from{" "}
      <Link href={publicVersionPath({ publicationId, versionId })} target="_blank">
        {source
          ? `${source.title}, version ${source.versionNumber} by ${source.publication.creator.displayName}`
          : "the original public version"}
      </Link>.
    </p>
  );
}
