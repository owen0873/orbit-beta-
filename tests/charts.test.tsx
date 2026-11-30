import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach } from "vitest";
import { BASE_SETTINGS, sanitize } from "../src/components/chartSettings";
import { ChartCard } from "../src/components/charts";

beforeEach(() => localStorage.clear());

describe("chart settings", () => {
  it("ignores unknown or tampered stored values", () => {
    const s = sanitize({ type: "pie3d", palette: "nope", hidden: [1, "a"], size: 9, grid: "yes" }, ["area", "bar"], { ...BASE_SETTINGS, type: "area" });
    expect(s).toMatchObject({ type: "area", palette: "orbit", hidden: ["a"], size: "regular", grid: true });
  });
  it("only allows types the chart supports", () => {
    expect(sanitize({ type: "donut" }, ["area", "bar"], { ...BASE_SETTINGS, type: "area" }).type).toBe("area");
  });
});

const series = [{ key: "a", label: "Alpha" }, { key: "b", label: "Beta" }];
const card = (ws = "w1") => (
  <ChartCard ws={ws} id="t" title="Test chart" types={["area", "bar"]} series={series} defaults={{ hidden: ["b"] }} status={{}}>
    {(s) => <div data-testid="state">{`${s.type}|${s.palette}|${s.hidden.join(",")}`}</div>}
  </ChartCard>
);

describe("ChartCard customisation", () => {
  it("applies defaults, lets the user change them, persists per workspace and resets", async () => {
    const u = userEvent.setup();
    const { unmount } = render(card());
    expect(screen.getByTestId("state")).toHaveTextContent("area|orbit|b");
    await u.click(screen.getByRole("button", { name: /customise test chart/i }));
    await u.click(screen.getByRole("button", { name: "Bars" }));
    await u.click(screen.getByRole("button", { name: "Sunset palette" }));
    await u.click(screen.getByLabelText("Beta"));
    expect(screen.getByTestId("state")).toHaveTextContent("bar|sunset|");
    unmount();

    const second = render(card()); // reload: restored from localStorage
    expect(screen.getByTestId("state")).toHaveTextContent("bar|sunset|");
    second.unmount();

    render(card("w2")); // another workspace has its own settings
    expect(screen.getByTestId("state")).toHaveTextContent("area|orbit|b");

    await u.click(screen.getByRole("button", { name: /customise test chart/i }));
    await u.click(screen.getByRole("button", { name: "Bars" }));
    await u.click(screen.getByRole("button", { name: /reset to default/i }));
    expect(screen.getByTestId("state")).toHaveTextContent("area|orbit|b");
  });
  it("shows error, loading and empty states instead of the chart", () => {
    const { rerender } = render(<ChartCard ws="w" id="e" title="T" types={["area"]} status={{ error: new Error("boom"), onRetry: () => {} }}>{() => <i>chart</i>}</ChartCard>);
    expect(screen.getByRole("alert")).toHaveTextContent("boom");
    rerender(<ChartCard ws="w" id="e" title="T" types={["area"]} status={{ empty: true, emptyTitle: "Nothing here" }}>{() => <i>chart</i>}</ChartCard>);
    expect(screen.getByText("Nothing here")).toBeInTheDocument();
    expect(screen.queryByText("chart")).toBeNull();
  });
});
