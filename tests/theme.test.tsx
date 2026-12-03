import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ThemeToggle, usePublicTheme, setTheme } from "../src/marketing/theme";

/** Loads a fresh copy of the module, so what it reads from storage at start-up can be tested. */
const fresh = () => { vi.resetModules(); return import("../src/marketing/theme"); };

describe("theme choice", () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => vi.restoreAllMocks());

  it("is light until someone picks dark", async () => {
    const t = await fresh();
    expect(t.getTheme()).toBe("light");
    expect(t.parseTheme(null)).toBe("light");
    expect(t.parseTheme("purple")).toBe("light");
    expect(t.parseTheme("dark")).toBe("dark");
  });

  it("remembers dark from an earlier visit", async () => {
    localStorage.setItem("bloom-theme", "dark");
    expect((await fresh()).getTheme()).toBe("dark");
  });

  it("flips on toggle and saves the choice", async () => {
    const t = await fresh();
    t.toggleTheme();
    expect(t.getTheme()).toBe("dark");
    expect(localStorage.getItem("bloom-theme")).toBe("dark");
    t.toggleTheme();
    expect(t.getTheme()).toBe("light");
    expect(localStorage.getItem("bloom-theme")).toBe("light");
  });

  it("still works when the browser blocks storage", async () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("blocked"); });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("blocked"); });
    const t = await fresh();
    expect(t.getTheme()).toBe("light");
    expect(() => t.toggleTheme()).not.toThrow();
    expect(t.getTheme()).toBe("dark");
  });

  it("follows a change made in another tab, and ignores unrelated keys", async () => {
    const t = await fresh();
    window.dispatchEvent(new StorageEvent("storage", { key: "bloom-theme", newValue: "dark" }));
    expect(t.getTheme()).toBe("dark");
    window.dispatchEvent(new StorageEvent("storage", { key: "something-else", newValue: "light" }));
    expect(t.getTheme()).toBe("dark");
  });
});

describe("theme toggle and public page mark", () => {
  function Page() {
    const theme = usePublicTheme();
    return <div data-testid="page" data-theme={theme}><ThemeToggle /></div>;
  }
  beforeEach(() => {
    localStorage.clear(); setTheme("light");
    document.head.querySelector('meta[name="theme-color"]')?.remove();
    const meta = document.createElement("meta"); meta.name = "theme-color"; meta.content = "#0b0c10"; document.head.append(meta);
  });
  const colour = () => document.head.querySelector('meta[name="theme-color"]')?.getAttribute("content");

  it("labels the button with the mode a click switches to, and flips the page", async () => {
    const user = userEvent.setup();
    render(<Page />);
    expect(screen.getByTestId("page")).toHaveAttribute("data-theme", "light");
    expect(document.documentElement.dataset.pub).toBe("light");
    expect(colour()).toBe("#f7f6fb");

    await user.click(screen.getByRole("button", { name: "Switch to dark mode" }));
    expect(screen.getByRole("button", { name: "Switch to light mode" })).toBeInTheDocument();
    expect(screen.getByTestId("page")).toHaveAttribute("data-theme", "dark");
    expect(document.documentElement.dataset.pub).toBe("dark");
    expect(colour()).toBe("#0b0c10");
  });

  it("works from the keyboard", async () => {
    const user = userEvent.setup();
    render(<Page />);
    await user.tab();
    expect(screen.getByRole("button", { name: "Switch to dark mode" })).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(screen.getByTestId("page")).toHaveAttribute("data-theme", "dark");
  });

  it("takes its mark off <html> when the page goes away, so the signed-in app is untouched", () => {
    const { unmount } = render(<Page />);
    expect(document.documentElement.dataset.pub).toBe("light");
    unmount();
    expect(document.documentElement.dataset.pub).toBeUndefined();
    expect(colour()).toBe("#0b0c10");
  });
});
