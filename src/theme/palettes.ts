export interface Palette { id: string; label: string; colors: string[] }
export const PALETTES: Palette[] = [
  { id: "bloom", label: "Bloom", colors: ["#7c8cff", "#f472b6", "#a78bfa", "#38bdf8", "#34d399", "#fbbf24"] },
  { id: "ocean", label: "Ocean", colors: ["#38bdf8", "#22d3ee", "#818cf8", "#2dd4bf", "#60a5fa", "#a5b4fc"] },
  { id: "sunset", label: "Sunset", colors: ["#fb923c", "#f472b6", "#fbbf24", "#f87171", "#c084fc", "#fde047"] },
  { id: "forest", label: "Forest", colors: ["#34d399", "#a3e635", "#2dd4bf", "#fbbf24", "#86efac", "#4ade80"] },
  { id: "mono", label: "Mono", colors: ["#e5e7ef", "#9ca3b8", "#6b7288", "#c7cbda", "#4b5167", "#848aa0"] },
];
export const paletteById = (id: string) => PALETTES.find((p) => p.id === id) ?? PALETTES[0];

/** Semantic colours that must not change with the chosen palette. */
export const SEMANTIC = { pos: "#34d399", neg: "#f87171", warn: "#fbbf24", muted: "#6b6f96" };
