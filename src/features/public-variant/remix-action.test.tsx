import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  publicVersionPath, type HostedDraft, type HostedFailure, type HostedResult, type HostedVariantClient,
} from "@/features/hosted-variants/contracts";
import { createHostedVariantFake } from "@/features/hosted-variants/fake-client";
import { exampleGuestCreator, exampleOwner, exampleVersions, referenceOf } from "@/features/hosted-variants/fixtures";
import { accountDraftPath, accountDraftsPath, accountSignInPath } from "@/features/hosted-variants/paths";
import { PublicVariant } from "./public-variant";
import { RemixAction } from "./remix-action";

const [alicesVersion] = exampleVersions;
const source = referenceOf(alicesVersion);
const pagePath = publicVersionPath(source);

type AccountStatus = "signed-in" | "signed-out" | "unavailable";

/** Answers the page's account lookups. Returns a setter to change the answer. */
function stubAccount(initial: AccountStatus) {
  let status = initial;
  vi.stubGlobal("fetch", vi.fn(async () => Response.json(
    status === "signed-in" ? { status, displayName: "Bob" } : { status },
  )));
  return (next: AccountStatus) => { status = next; };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** One fake holds Alice's published version and everything the visitors create. */
function setup(account: AccountStatus, overrides: Partial<HostedVariantClient> = {}) {
  const fake = createHostedVariantFake();
  const alice = fake.as(exampleOwner);
  const bob = fake.as(exampleGuestCreator);
  const guest = fake.as(null);
  const visitor = account === "signed-in" ? bob : guest;
  const remixVersion = vi.fn(overrides.remixVersion ?? visitor.remixVersion);
  const onOpen = vi.fn<(path: string) => void>();
  const setAccount = stubAccount(account);
  const user = userEvent.setup();
  const view = render(
    <PublicVariant
      version={alicesVersion}
      actions={<RemixAction version={alicesVersion} client={{ ...visitor, remixVersion }} onOpen={onOpen} />}
    />,
  );
  return { alice, bob, guest, remixVersion, onOpen, setAccount, user, ...view };
}

const remixButton = () => screen.getByRole("button", { name: "Remix this version" });
const panel = () => screen.getByRole("region", { name: "Make your own remix" });
const queryPanel = () => screen.queryByRole("region", { name: "Make your own remix" });
const failure = (code: HostedFailure["error"]["code"], message = "Server message."): HostedFailure =>
  ({ ok: false, error: { code, message } });

async function openConfirmation(user: ReturnType<typeof userEvent.setup>) {
  await user.click(remixButton());
  return within(panel()).findByRole("button", { name: "Create private remix" });
}

describe("remix entry", () => {
  it("shows a visible remix action that explains what is copied and that the result is private", async () => {
    const { user, remixVersion } = setup("signed-in");

    expect(remixButton().getAttribute("aria-expanded")).toBe("false");
    expect(queryPanel()).toBeNull();
    await openConfirmation(user);

    expect(remixButton().getAttribute("aria-expanded")).toBe("true");
    const text = panel().textContent ?? "";
    expect(text).toContain("copies this version’s title and rules into a new draft in your account");
    expect(text).toContain("private until you publish it");
    expect(text).toContain("credits version 1 by Alice");
    expect(remixVersion).not.toHaveBeenCalled();
  });

  it("sends a guest to sign in with a return to this exact version and creates nothing", async () => {
    const { user, remixVersion, bob } = setup("signed-out");

    await user.click(remixButton());
    const signIn = await within(panel()).findByRole("link", { name: "Sign in to remix" });

    expect(signIn.getAttribute("href")).toBe(accountSignInPath(pagePath));
    expect(new URL(signIn.getAttribute("href")!, "https://rookery.test").searchParams.get("returnTo")).toBe(pagePath);
    await waitFor(() => expect(document.activeElement).toBe(signIn));
    expect(panel().textContent).toContain("nothing is created until you confirm here");
    expect(within(panel()).queryByRole("button", { name: "Create private remix" })).toBeNull();
    expect(remixVersion).not.toHaveBeenCalled();
    const drafts = await bob.listDrafts();
    expect(drafts.ok && drafts.data.drafts).toEqual([]);
  });

  it("creates nothing when a signed-in visitor arrives, and needs a deliberate confirmation", async () => {
    const { user, remixVersion, onOpen } = setup("signed-in");

    // Arriving after sign-in: the account is known but no request is sent.
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(queryPanel()).toBeNull();
    expect(remixVersion).not.toHaveBeenCalled();

    await user.click(remixButton());
    await within(panel()).findByRole("button", { name: "Create private remix" });
    expect(remixVersion).not.toHaveBeenCalled();

    await user.click(within(panel()).getByRole("button", { name: "Cancel" }));
    expect(queryPanel()).toBeNull();
    expect(remixVersion).not.toHaveBeenCalled();
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("moves focus to Cancel on confirmation and back to the remix button on cancel", async () => {
    const { user } = setup("signed-in");

    await openConfirmation(user);
    const cancel = within(panel()).getByRole("button", { name: "Cancel" });
    await waitFor(() => expect(document.activeElement).toBe(cancel));
    expect(cancel.getAttribute("aria-describedby")).toBeTruthy();
    expect(document.getElementById(cancel.getAttribute("aria-describedby")!)?.textContent).toContain("private until you publish");

    await user.keyboard("{Enter}");
    expect(queryPanel()).toBeNull();
    expect(document.activeElement).toBe(remixButton());
  });

  it("can be confirmed with the keyboard alone", async () => {
    const { user, remixVersion, onOpen } = setup("signed-in");
    await waitFor(() => expect(fetch).toHaveBeenCalled());

    remixButton().focus();
    await user.keyboard("{Enter}");
    await within(panel()).findByRole("button", { name: "Create private remix" });
    await user.tab();
    expect(document.activeElement).toBe(within(panel()).getByRole("button", { name: "Create private remix" }));
    await user.keyboard("{Enter}");

    await waitFor(() => expect(onOpen).toHaveBeenCalledTimes(1));
    expect(remixVersion).toHaveBeenCalledTimes(1);
  });
});

describe("remix request and editor handoff", () => {
  it("creates Bob's private draft from Alice's exact version and opens it by ID", async () => {
    const { user, remixVersion, onOpen, alice, bob, guest } = setup("signed-in");

    await user.click(await openConfirmation(user));
    await waitFor(() => expect(onOpen).toHaveBeenCalledTimes(1));

    expect(remixVersion).toHaveBeenCalledTimes(1);
    expect(remixVersion).toHaveBeenCalledWith(source);
    const created = await remixVersion.mock.results[0].value as HostedResult<HostedDraft>;
    if (!created.ok) throw new Error(created.error.code);
    expect(onOpen).toHaveBeenCalledWith(accountDraftPath(created.data.id));

    // Bob owns an independent private copy that names Alice's exact version.
    const draft = await bob.readDraft(created.data.id);
    if (!draft.ok) throw new Error(draft.error.code);
    expect(draft.data.remixParent).toEqual(source);
    expect(draft.data.variant).toEqual(alicesVersion.variant);
    expect(draft.data.publicationId).toBeNull();
    expect((await alice.readDraft(created.data.id)).ok).toBe(false);
    expect((await guest.readDraft(created.data.id)).ok).toBe(false);
    expect(await guest.readPublishedVersion(source)).toEqual({ ok: true, data: alicesVersion });

    const link = within(panel()).getByRole("link", { name: "Open your remix draft" });
    expect(link.getAttribute("href")).toBe(accountDraftPath(created.data.id));
    expect(panel().textContent).toContain("Your private remix of version 1 by Alice was created");
  });

  it("shows a pending state and sends one request when activated twice", async () => {
    let resolve!: (result: HostedResult<HostedDraft>) => void;
    const slow = vi.fn(() => new Promise<HostedResult<HostedDraft>>((done) => { resolve = done; }));
    const { user, remixVersion, onOpen, bob } = setup("signed-in", { remixVersion: slow });

    const confirm = await openConfirmation(user);
    await user.dblClick(confirm);
    await user.click(confirm);
    confirm.focus();
    await user.keyboard("{Enter}");

    expect(remixVersion).toHaveBeenCalledTimes(1);
    expect(within(panel()).getByRole("status").textContent).toBe("Creating your private remix…");
    expect(confirm.getAttribute("aria-disabled")).toBe("true");
    expect(remixButton().getAttribute("aria-disabled")).toBe("true");

    // Cancel and the remix button do nothing while the request is in flight.
    await user.click(within(panel()).getByRole("button", { name: "Cancel" }));
    await user.click(remixButton());
    expect(queryPanel()).not.toBeNull();

    resolve(await bob.remixVersion(source));
    await waitFor(() => expect(onOpen).toHaveBeenCalledTimes(1));
    expect(remixVersion).toHaveBeenCalledTimes(1);
  });

  it("offers the created draft without another request when navigation fails", async () => {
    const { user, remixVersion, onOpen } = setup("signed-in");
    onOpen.mockImplementation(() => { throw new Error("Navigation blocked"); });

    await user.click(await openConfirmation(user));
    const link = await within(panel()).findByRole("link", { name: "Open your remix draft" });

    const created = await remixVersion.mock.results[0].value as HostedResult<HostedDraft>;
    if (!created.ok) throw new Error(created.error.code);
    expect(link.getAttribute("href")).toBe(accountDraftPath(created.data.id));
    await waitFor(() => expect(document.activeElement).toBe(link));
    expect(panel().textContent).toContain("It opens the draft that was just created");

    // The action is finished: no control on the page can submit a second remix.
    expect(within(panel()).queryByRole("button", { name: "Create private remix" })).toBeNull();
    await user.click(remixButton());
    expect(within(panel()).queryByRole("button", { name: "Create private remix" })).toBeNull();
    expect(remixVersion).toHaveBeenCalledTimes(1);
  });

  it("describes the result neutrally if the returned draft names a different source", async () => {
    const fake = createHostedVariantFake();
    const other = await fake.as(exampleGuestCreator).remixVersion(referenceOf(exampleVersions[1]));
    const { user, onOpen } = setup("signed-in", { remixVersion: async () => other });

    await user.click(await openConfirmation(user));
    await waitFor(() => expect(onOpen).toHaveBeenCalledTimes(1));

    expect(panel().textContent).toContain("Your private draft was created");
    expect(panel().textContent).not.toContain("Your private remix of version 1 by Alice was created");
  });
});

describe("remix failures", () => {
  it("handles a session that expired before confirming, keeping the source and the return path", async () => {
    const { user, remixVersion, onOpen } = setup("signed-in", { remixVersion: async () => failure("UNAUTHENTICATED") });

    await user.click(await openConfirmation(user));
    const alert = await within(panel()).findByRole("alert");

    expect(alert.textContent).toContain("You’re signed out, so no remix was created");
    const signIn = within(panel()).getByRole("link", { name: "Sign in to remix" });
    expect(signIn.getAttribute("href")).toBe(accountSignInPath(pagePath));
    await waitFor(() => expect(document.activeElement).toBe(signIn));
    expect(within(panel()).queryByRole("button", { name: "Create private remix" })).toBeNull();
    expect(screen.getByRole("heading", { level: 1, name: alicesVersion.title })).toBeTruthy();
    expect(remixVersion).toHaveBeenCalledTimes(1);
    expect(onOpen).not.toHaveBeenCalled();

    // Reopening still asks for sign-in instead of offering another request.
    await user.click(within(panel()).getByRole("button", { name: "Not now" }));
    await user.click(remixButton());
    expect(within(panel()).getByRole("link", { name: "Sign in to remix" })).toBeTruthy();
    expect(within(panel()).queryByRole("button", { name: "Create private remix" })).toBeNull();
  });

  it("explains a source that is no longer available and offers no retry", async () => {
    const { user, remixVersion } = setup("signed-in", { remixVersion: async () => failure("NOT_FOUND") });

    await user.click(await openConfirmation(user));
    const alert = await within(panel()).findByRole("alert");

    expect(alert.textContent).toContain("no longer available. No draft was created");
    expect(within(panel()).queryByRole("button", { name: "Try again" })).toBeNull();
    expect(screen.getByRole("heading", { level: 1, name: alicesVersion.title })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Play this version" })).toBeTruthy();

    const close = within(panel()).getByRole("button", { name: "Close" });
    await waitFor(() => expect(document.activeElement).toBe(close));
    await user.keyboard("{Enter}");
    expect(document.activeElement).toBe(remixButton());
    expect(remixVersion).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["a temporary server failure", async () => failure("UNAVAILABLE")],
    ["a network error", async () => { throw new TypeError("Failed to fetch"); }],
  ] as const)("explains the uncertain outcome of %s before allowing a retry", async (_name, remixVersion) => {
    const { user, remixVersion: request, onOpen, bob } = setup("signed-in", { remixVersion });

    await user.click(await openConfirmation(user));
    const alert = await within(panel()).findByRole("alert");

    expect(alert.textContent).toContain("couldn’t confirm whether the remix was created");
    expect(alert.textContent).toContain("Check Account drafts before trying again");
    const dashboard = within(panel()).getByRole("link", { name: "Check Account drafts (opens a new tab)" });
    expect(dashboard.getAttribute("href")).toBe(accountDraftsPath);
    expect(dashboard.getAttribute("target")).toBe("_blank");
    await waitFor(() => expect(document.activeElement).toBe(dashboard));
    expect(screen.getByRole("heading", { level: 1, name: alicesVersion.title })).toBeTruthy();
    expect(onOpen).not.toHaveBeenCalled();

    // Try again returns to the confirmation. It does not send a request itself.
    await user.click(within(panel()).getByRole("button", { name: "Try again" }));
    expect(request).toHaveBeenCalledTimes(1);
    const confirm = within(panel()).getByRole("button", { name: "Create private remix" });
    await waitFor(() => expect(document.activeElement).toBe(within(panel()).getByRole("button", { name: "Cancel" })));

    request.mockImplementation(bob.remixVersion);
    await user.click(confirm);
    await waitFor(() => expect(onOpen).toHaveBeenCalledTimes(1));
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("shows the server's reason when a request is rejected outright", async () => {
    const { user } = setup("signed-in", {
      remixVersion: async () => failure("INVALID_INPUT", "Remix requests must come from this site."),
    });

    await user.click(await openConfirmation(user));

    expect((await within(panel()).findByRole("alert")).textContent)
      .toBe("The remix wasn’t created. Remix requests must come from this site.");
    expect(within(panel()).queryByRole("link", { name: /Account drafts/ })).toBeNull();
  });

  it("explains unavailable accounts, never sends a request, and can check again", async () => {
    const { user, remixVersion, setAccount } = setup("unavailable");

    await user.click(remixButton());
    expect((await within(panel()).findByRole("alert")).textContent).toContain("Accounts can’t be reached right now");
    expect(within(panel()).queryByRole("button", { name: "Create private remix" })).toBeNull();
    expect(screen.getByRole("button", { name: "Play this version" })).toBeTruthy();

    setAccount("signed-in");
    await user.click(within(panel()).getByRole("button", { name: "Check again" }));
    await within(panel()).findByRole("button", { name: "Create private remix" });
    expect(remixVersion).not.toHaveBeenCalled();
  });

  it("treats a failed account lookup as unavailable", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("Failed to fetch"); }));
    const user = userEvent.setup();
    render(<RemixAction version={alicesVersion} client={createHostedVariantFake().as(null)} onOpen={vi.fn()} />);

    await user.click(remixButton());

    expect((await within(panel()).findByRole("alert")).textContent).toContain("Accounts can’t be reached right now");
  });
});
