/**
 * An invitation link opened while signed out is remembered in this browser, so if the person has to leave to confirm their
 * email address, they land back on the invitation afterwards. Storage can be blocked: then the link simply has to be opened again.
 */
const KEY = "bloom.invite";
export const INVITE_TOKEN = /^[0-9a-f]{64}$/;

export function rememberInvite(token: string) {
  try { if (INVITE_TOKEN.test(token)) localStorage.setItem(KEY, token); } catch { /* storage unavailable */ }
}
export function pendingInvite(): string | null {
  try { const t = localStorage.getItem(KEY); return t && INVITE_TOKEN.test(t) ? t : null; } catch { return null; }
}
export function forgetInvite() {
  try { localStorage.removeItem(KEY); } catch { /* storage unavailable */ }
}
