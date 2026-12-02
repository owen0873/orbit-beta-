import { describe, expect, it } from "vitest";
import { ringGeometry, knotGeometry } from "../src/marketing/GlassScene";

/** Volume enclosed by a closed mesh from its triangles: positive only when the faces look outwards. */
function signedVolume(g: { getAttribute: (n: string) => { getX(i: number): number; getY(i: number): number; getZ(i: number): number }; getIndex: () => { count: number; getX(i: number): number } | null }) {
  const P = g.getAttribute("position"), I = g.getIndex()!; let v = 0;
  for (let t = 0; t < I.count; t += 3) {
    const a = I.getX(t), b = I.getX(t + 1), c = I.getX(t + 2);
    v += (P.getX(a) * (P.getY(b) * P.getZ(c) - P.getZ(b) * P.getY(c)) - P.getY(a) * (P.getX(b) * P.getZ(c) - P.getZ(b) * P.getX(c)) + P.getZ(a) * (P.getX(b) * P.getY(c) - P.getY(b) * P.getX(c))) / 6;
  }
  return v;
}

describe("glass models", () => {
  // An inside-out mesh is drawn as its far wall seen from inside, which shows up as cut-off shards on the model.
  it("the ring faces outwards", () => { expect(signedVolume(ringGeometry())).toBeGreaterThan(0); });
  it("the knot faces outwards", () => { expect(signedVolume(knotGeometry())).toBeGreaterThan(0); });
  it("the ring stays light enough to render smoothly", () => { expect(ringGeometry().getAttribute("position").count).toBeLessThanOrEqual(40000); });
});
