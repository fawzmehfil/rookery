// @vitest-environment node

import { isValidElement, type ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { publicVersionPath } from "@/features/hosted-variants/contracts";
import { examplePublishedRemix, referenceOf } from "@/features/hosted-variants/fixtures";
import { PublicVersionUnavailable } from "@/features/public-variant/public-shell";
import { PublicVariant } from "@/features/public-variant/public-variant";
import { RemixAction } from "@/features/public-variant/remix-action";
import type { PublicVersionLoad } from "@/server/publishing/public-version-page";
import PublicVersionPage, { generateMetadata } from "./page";

const load = vi.hoisted(() => vi.fn<(publicationId: string, versionId: string) => Promise<PublicVersionLoad>>());
vi.mock("server-only", () => ({}));
vi.mock("@/server/publishing/public-version-page", () => ({ loadPublicVersionPage: load }));

const ref = referenceOf(examplePublishedRemix);
const props = { params: Promise.resolve(ref), searchParams: Promise.resolve({}) } as Parameters<typeof PublicVersionPage>[0];
const notFoundError = expect.objectContaining({ digest: expect.stringMatching(/NEXT_HTTP_ERROR_FALLBACK;404/) });

beforeEach(() => load.mockReset());

describe("public version route", () => {
  it("renders the public view and remix action with only the loaded version", async () => {
    load.mockResolvedValue({ status: "found", version: examplePublishedRemix });

    const element = await PublicVersionPage(props) as ReactElement<{ version: unknown; actions: ReactElement }>;

    expect(load).toHaveBeenCalledWith(ref.publicationId, ref.versionId);
    expect(element.type).toBe(PublicVariant);
    expect(Object.keys(element.props).sort()).toEqual(["actions", "version"]);
    expect(element.props.version).toEqual(examplePublishedRemix);
    // The remix action receives the same exact version and nothing else.
    expect(element.props.actions.type).toBe(RemixAction);
    expect(element.props.actions.props).toEqual({ version: examplePublishedRemix });
  });

  it("answers a real 404 for missing, mismatched or malformed links", async () => {
    load.mockResolvedValue({ status: "not-found" });

    await expect(PublicVersionPage(props)).rejects.toEqual(notFoundError);
    await expect(generateMetadata(props)).rejects.toEqual(notFoundError);
  });

  it("renders a retryable state that links back to the same version when storage is unavailable", async () => {
    load.mockResolvedValue({ status: "unavailable" });

    const element = await PublicVersionPage(props) as ReactElement<{ retry: ReactElement<{ href: string }> }>;

    expect(element.type).toBe(PublicVersionUnavailable);
    expect(isValidElement(element.props.retry)).toBe(true);
    expect(element.props.retry.props.href).toBe(publicVersionPath(ref));
    expect(await generateMetadata(props)).toEqual({
      title: "Variant unavailable", robots: { index: false },
    });
  });

  it("describes the exact version and its canonical path in metadata", async () => {
    load.mockResolvedValue({ status: "found", version: examplePublishedRemix });

    const metadata = await generateMetadata(props);

    expect(metadata.title).toBe("First Flight Remix · Version 1");
    expect(metadata.description).toContain("by Bob");
    expect(metadata.alternates?.canonical).toBe(publicVersionPath(ref));
  });
});
