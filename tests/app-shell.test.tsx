import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AppShell } from "../src/layout/AppShell";
import { workspace, WS } from "./fixtures/integrations";

const cur = vi.hoisted(() => ({ ws: null as unknown, all: [] as unknown[], signOut: null as unknown }));
vi.mock("../src/workspace/WorkspaceContext", async () => {
  const { createElement: h } = await import("react");
  return {
    useWorkspace: () => ({ workspace: cur.ws, workspaces: cur.all }),
    CreateWorkspaceForm: () => h("p", null, "[create form]"),
    DemoWorkspaceButton: () => h("p", null, "[demo button]"),
  };
});
vi.mock("../src/auth/AuthProvider", () => ({ useAuth: () => ({ email: "ada@x.co", signOut: cur.signOut }) }));
vi.mock("../src/features/integrations/SyncProvider", () => ({ SyncProvider: ({ children }: { children: React.ReactNode }) => children })); // would start syncing

const OTHER = "22222222-2222-4222-8222-222222222222";
function Where() { const l = useLocation(); return <output data-testid="where">{l.pathname}</output>; }
function show(path = `/${WS}/overview`) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Where />
      <Routes>
        <Route path="/:ws" element={<AppShell />}>
          <Route path="overview" element={<p>[overview page]</p>} />
          <Route path="settings" element={<p>[settings page]</p>} />
          <Route path="revenue" element={<p>[revenue page]</p>} />
        </Route>
      </Routes>
    </MemoryRouter>,
  );
}
const sections = () => within(screen.getByRole("navigation", { name: "Sections" }));

beforeEach(() => {
  localStorage.clear();
  cur.ws = workspace();
  cur.all = [workspace(), workspace({ id: OTHER, name: "Side project" }), workspace({ id: "33333333-3333-4333-8333-333333333333", name: "Sample", is_demo: true })];
  cur.signOut = vi.fn(async () => {});
});

describe("the sidebar", () => {
  it("puts Overview first, above the sections, and goes there", async () => {
    show(`/${WS}/revenue`);
    const nav = screen.getByRole("navigation", { name: "Sections" });
    const first = nav.querySelector("a") as HTMLAnchorElement;
    expect(first).toHaveTextContent("Overview");
    expect(first).toHaveAttribute("href", `/${WS}/overview`);
    await userEvent.click(first);
    expect(screen.getByTestId("where")).toHaveTextContent(`/${WS}/overview`);
    expect(screen.getByText("[overview page]")).toBeInTheDocument();
  });

  it("marks the page you're on", () => {
    show();
    expect(sections().getByRole("link", { name: "Overview" })).toHaveClass("active");
    expect(screen.getByRole("link", { name: "Settings" })).not.toHaveClass("active");
  });

  it("still lists the working sections", () => {
    show();
    for (const name of ["Revenue", "Customers", "Store", "YouTube", "Integrations", "Deployments"]) expect(sections().getByRole("link", { name })).toBeInTheDocument();
  });

  it("shows Banking to owners and admins only", () => {
    for (const [role, sees] of [["owner", true], ["admin", true], ["member", false], ["viewer", false]] as const) {
      cur.ws = workspace({ role });
      const { unmount } = show();
      expect(!!sections().queryByRole("link", { name: "Banking" }), role).toBe(sees);
      unmount();
    }
  });
});

describe("the bottom of the sidebar", () => {
  it("has Settings, which opens this workspace's settings", async () => {
    show();
    const link = screen.getByRole("link", { name: "Settings" });
    expect(link).toHaveAttribute("href", `/${WS}/settings`);
    await userEvent.click(link);
    expect(screen.getByText("[settings page]")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Settings" })).toHaveClass("active");
  });

  it("shows who is signed in, and signs out", async () => {
    show();
    expect(screen.getByText("ada@x.co")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Sign out" }));
    expect(cur.signOut).toHaveBeenCalledTimes(1);
  });

  it("links to the Privacy Policy and the Terms in a new tab", () => {
    show();
    const aside = within(screen.getByRole("complementary", { name: "Main navigation" }));
    const privacy = aside.getByRole("link", { name: "Privacy" });
    const terms = aside.getByRole("link", { name: "Terms" });
    expect(privacy).toHaveAttribute("href", "/privacy.html");
    expect(terms).toHaveAttribute("href", "/terms.html");
    for (const a of [privacy, terms]) { expect(a).toHaveAttribute("target", "_blank"); expect(a.getAttribute("rel")).toContain("noopener"); }
  });
});

describe("the top bar", () => {
  it("lists workspaces, marking the demo one, and switching lands on that workspace's Overview", async () => {
    show(`/${WS}/revenue`);
    const select = screen.getByLabelText("Workspace");
    expect(within(select).getAllByRole("option").map((o) => o.textContent)).toEqual(["Acme", "Side project", "Sample (demo)"]);
    await userEvent.selectOptions(select, OTHER);
    expect(screen.getByTestId("where")).toHaveTextContent(`/${OTHER}/overview`);
  });

  it("marks a demo workspace", () => {
    cur.ws = workspace({ is_demo: true });
    show();
    expect(screen.getByText("Demo data")).toBeInTheDocument();
  });

  it("opens the new-workspace dialog", async () => {
    show();
    await userEvent.click(screen.getByRole("button", { name: /New workspace/ }));
    const d = within(screen.getByRole("dialog", { name: "New workspace" }));
    expect(d.getByText("[create form]")).toBeInTheDocument();
    expect(d.getByText("[demo button]")).toBeInTheDocument();
  });
});
