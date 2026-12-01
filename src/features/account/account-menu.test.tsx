import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AccountMenu } from "./account-menu";

function respond(body: unknown, ok = true) {
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok, json: async () => body })));
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("AccountMenu", () => {
  it("offers sign-in that returns to the current page", async () => {
    window.history.pushState({}, "", "/variants/a/versions/b?tab=play");
    respond({ status: "signed-out" });
    render(<AccountMenu />);
    const link = await screen.findByRole("link", { name: "Sign in" });
    expect(link.getAttribute("href")).toBe("/api/account/sign-in?returnTo=%2Fvariants%2Fa%2Fversions%2Fb%3Ftab%3Dplay");
  });

  it("tells the user when sign-in failed", async () => {
    window.history.pushState({}, "", "/?account=sign-in-failed&error=cancelled");
    respond({ status: "signed-out" });
    render(<AccountMenu />);
    expect((await screen.findByRole("alert")).textContent).toBe("Sign-in didn't work. Try again.");
    expect(screen.getByRole("link", { name: "Sign in" }).getAttribute("href")).toBe("/api/account/sign-in?returnTo=%2F");
  });

  it("shows the display name and a sign-out form when signed in", async () => {
    window.history.pushState({}, "", "/");
    respond({ status: "signed-in", displayName: "Ada" });
    render(<AccountMenu />);
    expect(await screen.findByText("Signed in as Ada")).toBeTruthy();
    const button = screen.getByRole("button", { name: "Sign out" });
    expect(button.closest("form")?.getAttribute("action")).toBe("/api/account/sign-out");
  });

  it("renders nothing when accounts are unavailable", async () => {
    respond({}, false);
    const { container } = render(<AccountMenu />);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(container.innerHTML).toBe("");
  });
});
