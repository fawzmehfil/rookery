import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { publicVersionPath } from "@/features/hosted-variants/contracts";
import { PublicVersionUnavailable } from "@/features/public-variant/public-shell";
import { PublicVariant } from "@/features/public-variant/public-variant";
import { RemixAction } from "@/features/public-variant/remix-action";
import styles from "@/features/public-variant/public-variant.module.css";
import { loadPublicVersionPage } from "@/server/publishing/public-version-page";

type Props = PageProps<"/variants/[publicationId]/versions/[versionId]">;

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { publicationId, versionId } = await params;
  const loaded = await loadPublicVersionPage(publicationId, versionId);
  if (loaded.status === "not-found") notFound();
  if (loaded.status === "unavailable") {
    return { title: "Variant unavailable", robots: { index: false } };
  }

  const { version } = loaded;
  const description = `A chess variant by ${version.publication.creator.displayName}. Version ${version.versionNumber}, playable in your browser on Rookery.`;
  return {
    title: `${version.title} · Version ${version.versionNumber}`,
    description,
    alternates: { canonical: publicVersionPath({ publicationId: version.publication.id, versionId: version.id }) },
    openGraph: { title: version.title, description, type: "website" },
  };
}

/**
 * The public page for one exact published version. Unknown, mismatched and
 * malformed links answer 404 before anything streams; storage outages render
 * a retryable state. Only the public projection reaches the client.
 */
export default async function PublicVersionPage({ params }: Props) {
  const { publicationId, versionId } = await params;
  const loaded = await loadPublicVersionPage(publicationId, versionId);
  if (loaded.status === "not-found") notFound();
  if (loaded.status === "unavailable") {
    return (
      <PublicVersionUnavailable
        retry={<a className={styles.primary} href={publicVersionPath({ publicationId, versionId })}>Try again</a>}
      />
    );
  }
  return <PublicVariant version={loaded.version} actions={<RemixAction version={loaded.version} />} />;
}
