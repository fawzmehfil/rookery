import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { longWalkVariant } from "@rookery/rules/fixtures";
import { createHostedVariantFake } from "@/features/hosted-variants/fake-client";
import { examplePublicPath, examplePublishedRemix, exampleVersions, referenceOf } from "@/features/hosted-variants/fixtures";
import { publicVersionPath, publishedVersionSchema, type PublishedVersion } from "@/features/hosted-variants/contracts";
import { PublicVersionNotFound, PublicVersionUnavailable } from "./public-shell";
import { PublicVariant } from "./public-variant";

const DRAFT_KEY = "rookery.editor.draft";
const [original] = exampleVersions;
const longWalkVersion = publishedVersionSchema.parse({
  ...original, title: "The Long Walk", variant: longWalkVariant, schemaVersion: longWalkVariant.schemaVersion,
});

beforeEach(() => {
  // The header's account menu asks who is signed in; answer as a guest.
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ status: "signed-out" })));
  vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.localStorage.clear();
});

function renderVersion(version: PublishedVersion = examplePublishedRemix, actions?: ReactNode) {
  const user = userEvent.setup();
  render(<PublicVariant version={version} actions={actions} />);
  return { user };
}

const playtestBoard = (name: string) => screen.getByRole("group", { name: `${name} playtest board` });
const square = (board: HTMLElement, name: string) => board.querySelector<HTMLButtonElement>(`[data-square="${name}"]`)!;

describe("public variant page", () => {
  it("shows the exact title, creator, version, date, objective and starting board", async () => {
    const fake = createHostedVariantFake();
    const read = await fake.as(null).readPublishedVersion(referenceOf(examplePublishedRemix));
    if (!read.ok) throw new Error(read.error.code);
    renderVersion(read.data);

    expect(screen.getByRole("heading", { level: 1, name: "First Flight Remix" })).toBeTruthy();
    expect(screen.getByText("Bob").closest("p")?.textContent).toBe("By Bob");
    expect(screen.getByText(/Version 1 · Published/).textContent).toContain("November 24, 2026");
    expect(screen.getByRole("region", { name: "Objective" }).textContent).toContain("Capture the royal.");

    const preview = screen.getByRole("group", { name: "First Flight Remix board preview" });
    expect(square(preview, "a1").getAttribute("aria-label")).toBe("a1, White Tower");
    expect(square(preview, "c5").getAttribute("aria-label")).toBe("c5, Black Sovereign");
    expect(preview.querySelectorAll("[data-square]")).toHaveLength(25);
  });

  it("links a remix to the exact source version and names its published creator", () => {
    renderVersion();

    const source = screen.getByRole("link", { name: "the exact version by Alice" });
    expect(source.getAttribute("href")).toBe(publicVersionPath(referenceOf(original)));
    expect(source.closest("p")?.textContent).toContain("Remix of");
  });

  it("shows no remix lineage for an original version", () => {
    renderVersion(original);

    expect(screen.getByRole("heading", { level: 1, name: "First Flight" })).toBeTruthy();
    expect(screen.queryByText(/Remix of/)).toBeNull();
  });

  it("marks reach-target cells on the preview and lists them in the objective", () => {
    renderVersion(longWalkVersion);

    const preview = screen.getByRole("group", { name: "The Long Walk board preview" });
    expect(square(preview, "a3").getAttribute("aria-label")).toContain("White target");
    expect(square(preview, "c1").getAttribute("aria-label")).toContain("Black target");
    const objective = within(screen.getByRole("region", { name: "Objective" }));
    expect(objective.getByText("Reach a target.")).toBeTruthy();
    expect(objective.getByText("White").closest("li")?.textContent).toContain("a3");
  });

  it("renders extra version actions in the action slot", () => {
    renderVersion(examplePublishedRemix, <button type="button">Remix this version</button>);

    const play = screen.getByRole("button", { name: "Play this version" });
    expect(play.parentElement?.contains(screen.getByRole("button", { name: "Remix this version" }))).toBe(true);
  });

  it("plays a fresh local game from the published rules and returns without changing anything", async () => {
    window.localStorage.setItem(DRAFT_KEY, "browser draft sentinel");
    const version = structuredClone(examplePublishedRemix);
    const before = structuredClone(version);
    const { user } = renderVersion(version);

    await user.click(screen.getByRole("button", { name: "Play this version" }));
    expect(screen.getByText("Guest playtest · Version 1")).toBeTruthy();
    let board = playtestBoard("First Flight");
    await user.click(square(board, "a1"));
    await user.click(square(board, "a4"));
    expect(square(board, "a4").getAttribute("aria-label")).toContain("White Tower");
    expect(screen.getByText("Ply").nextElementSibling?.textContent).toBe("1");

    await user.click(screen.getByRole("button", { name: "Back to variant page" }));
    const play = screen.getByRole("button", { name: "Play this version" });
    expect(document.activeElement).toBe(play);
    const preview = screen.getByRole("group", { name: "First Flight Remix board preview" });
    expect(square(preview, "a1").getAttribute("aria-label")).toBe("a1, White Tower");

    // Each visit starts from the published starting position again.
    await user.click(play);
    board = playtestBoard("First Flight");
    expect(square(board, "a1").getAttribute("aria-label")).toContain("White Tower");
    expect(screen.getByText("Ply").nextElementSibling?.textContent).toBe("0");

    expect(version).toEqual(before);
    expect(window.localStorage.getItem(DRAFT_KEY)).toBe("browser draft sentinel");
    expect(window.localStorage).toHaveLength(1);
  });

  it("uses the displayed version's own rules for the playtest", async () => {
    const { user } = renderVersion(longWalkVersion);

    await user.click(screen.getByRole("button", { name: "Play this version" }));

    const board = playtestBoard("The Long Walk");
    expect(board.querySelectorAll("[data-square]")).toHaveLength(9);
    expect(screen.getByText(/Win by moving an eligible piece onto one of your own target cells/)).toBeTruthy();
  });

  it("explains a version the current engine cannot start and stays on the page", async () => {
    const [first, second] = original.variant.setup;
    const broken = {
      ...original,
      variant: { ...original.variant, setup: [first, { ...second, at: first.at }, ...original.variant.setup.slice(2)] },
    } as PublishedVersion;
    const { user } = renderVersion(broken);

    await user.click(screen.getByRole("button", { name: "Play this version" }));

    expect(screen.getByRole("alert").textContent).toMatch(/can’t be played with the current engine/);
    expect(screen.getByRole("heading", { level: 1, name: "First Flight" })).toBeTruthy();
  });

  it("can be opened, played and left with the keyboard", async () => {
    const { user } = renderVersion();

    const play = screen.getByRole("button", { name: "Play this version" });
    play.focus();
    await user.keyboard("{Enter}");
    const back = screen.getByRole("button", { name: "Back to variant page" });
    back.focus();
    await user.keyboard("{Enter}");

    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Play this version" }));
  });

  it("copies the full link to this exact version", async () => {
    const { user } = renderVersion();
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });

    const field = screen.getByRole("textbox", { name: "Link to this version" }) as HTMLInputElement;
    expect(field.value).toBe(`${window.location.origin}${examplePublicPath}`);
    await user.click(screen.getByRole("button", { name: "Copy link" }));

    expect(writeText).toHaveBeenCalledWith(`${window.location.origin}${examplePublicPath}`);
    expect(screen.getByText("Link copied.").getAttribute("role")).toBe("status");
  });

  it("selects the link for manual copying when the clipboard is unavailable", async () => {
    const { user } = renderVersion();
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });

    await user.click(screen.getByRole("button", { name: "Copy link" }));

    const field = screen.getByRole("textbox", { name: "Link to this version" }) as HTMLInputElement;
    expect(document.activeElement).toBe(field);
    expect(field.selectionEnd! - field.selectionStart!).toBe(field.value.length);
    expect(screen.getByRole("status").textContent).toMatch(/link is selected/);
  });
});

describe("public version states", () => {
  it("explains a link that leads to no published version", () => {
    render(<PublicVersionNotFound />);

    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("This variant link doesn’t lead to a published version");
    expect(screen.getByRole("link", { name: "Create a variant" }).getAttribute("href")).toBe("/editor");
  });

  it("offers a retry when published variants are unavailable", () => {
    render(<PublicVersionUnavailable retry={<a href={examplePublicPath}>Try again</a>} />);

    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("This variant can’t be loaded right now");
    expect(screen.getByRole("alert").textContent).toContain("The link is still valid");
    expect(screen.getByRole("link", { name: "Try again" }).getAttribute("href")).toBe(examplePublicPath);
  });
});
