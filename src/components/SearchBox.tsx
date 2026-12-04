import { IconSearch } from "./icons";

export function SearchBox({ value, onChange, label, placeholder, width = 190 }: { value: string; onChange: (v: string) => void; label: string; placeholder: string; width?: number }) {
  return (
    <div className="row" style={{ position: "relative" }}>
      <IconSearch width={14} height={14} style={{ position: "absolute", left: 10, color: "var(--faint)" }} />
      <input className="input" style={{ paddingLeft: 30, width }} placeholder={placeholder} aria-label={label} value={value} onChange={(e) => onChange(e.target.value)} />
    </div>
  );
}
