import { cx } from "../../components/ui";
import { MARKS } from "./marks";

/** A publisher's brand mark in a square tile. A provider without a mark yet shows its first letter. */
export function ProviderLogo({ id, name, size = 40, bare }: { id: string; name: string; size?: number; bare?: boolean }) {
  const mark = MARKS[id];
  const [, , w = 24, h = 24] = mark ? mark.vb.split(" ").map(Number) : [];
  const wide = !bare && w / h >= 1.9; // long, low wordmarks get a little more width so they don't look lost in the tile
  return (
    <span className={cx("plogo", bare && "bare")} style={{ width: size, height: size, ["--tint" as string]: mark?.tint ?? "#ffffff" }} aria-hidden="true">
      {mark ? <svg viewBox={mark.vb} focusable="false" style={wide ? { width: "70%", height: "70%" } : undefined}><path d={mark.path} /></svg> : <b>{name.trim().slice(0, 1).toUpperCase()}</b>}
    </span>
  );
}
