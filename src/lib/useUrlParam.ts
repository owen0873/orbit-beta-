import { useCallback } from "react";
import { useSearchParams } from "react-router-dom";

/** One value kept in the address (`?channel=…`), so a view can be bookmarked or shared. Other parts of the address are left alone. */
export function useUrlParam(name: string) {
  const [sp, setSp] = useSearchParams();
  const value = sp.get(name) || undefined;
  const set = useCallback((v: string | undefined) => {
    setSp((prev) => {
      const next = new URLSearchParams(prev);
      if (v) next.set(name, v); else next.delete(name);
      return next;
    }, { replace: true });
  }, [setSp, name]);
  return [value, set] as const;
}
