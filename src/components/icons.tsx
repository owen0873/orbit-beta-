import type { ReactNode, SVGProps } from "react";

const base = (d: ReactNode) => (p: SVGProps<SVGSVGElement>) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...p}>{d}</svg>
);
export const IconRevenue = base(<><path d="M3 3v18h18" /><path d="m7 15 4-5 3 3 5-7" /></>);
export const IconUsers = base(<><circle cx="9" cy="8" r="3.5" /><path d="M2.5 20c.6-3.4 3.3-5 6.5-5s5.9 1.6 6.5 5" /><path d="M16 4.6a3.5 3.5 0 0 1 0 6.8M18 15.3c2 .6 3.1 2.1 3.5 4.7" /></>);
export const IconPlug = base(<><path d="M9 3v5M15 3v5M6 8h12v3a6 6 0 0 1-12 0V8zM12 17v4" /></>);
export const IconRocket = base(<><path d="M5 15c-1.5 1.3-2 4-2 6 2 0 4.700-.5 6-2M14 4c3-1 6-1 7-1 0 1 0 4-1 7l-7 7-5-5 6-8z" /><circle cx="15" cy="9" r="1.2" /></>);
export const IconSliders = base(<><path d="M4 7h10M18 7h2M4 17h2M10 17h10" /><circle cx="16" cy="7" r="2" /><circle cx="8" cy="17" r="2" /></>);
export const IconPlus = base(<path d="M12 5v14M5 12h14" />);
export const IconRefresh = base(<><path d="M20 11a8 8 0 0 0-14.5-4M4 5v4h4" /><path d="M4 13a8 8 0 0 0 14.500 4M20 19v-4h-4" /></>);
export const IconX = base(<path d="M6 6l12 12M18 6 6 18" />);
export const IconAlert = base(<><path d="M12 3 2 20h20L12 3z" /><path d="M12 10v4M12 17.500v.01" /></>);
export const IconInbox = base(<><path d="M3 13h5l1 3h6l1-3h5" /><path d="M5 5h14l2 8v6H3v-6l2-8z" /></>);
export const IconMenu = base(<path d="M4 7h16M4 12h16M4 17h16" />);
export const IconSearch = base(<><circle cx="11" cy="11" r="6.500" /><path d="m20 20-4-4" /></>);
export const IconChevron = base(<path d="m6 9 6 6 6-6" />);
export const IconArrowUp = base(<path d="M12 19V5M6 11l6-6 6 6" />);
export const IconArrowDown = base(<path d="M12 5v14M6 13l6 6 6-6" />);
export const IconTrash = base(<><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" /></>);
export const IconLogout = base(<><path d="M9 4H5v16h4M16 8l4 4-4 4M20 12H9" /></>);
export const IconCheck = base(<path d="m5 12 5 5 9-10" />);
export const IconBriefcase = base(<><rect x="3" y="7" width="18" height="13" rx="2" /><path d="M9 7V5.500A1.500 1.500 0 0 1 10.500 4h3A1.500 1.500 0 0 1 15 5.500V7M3 13h18" /></>);
export const IconCode = base(<path d="m8 7-5 5 5 5M16 7l5 5-5 5M14 4.500l-4 15" />);
export const IconNews = base(<><path d="M6 4h11a1 1 0 0 1 1 1v14H7a3 3 0 0 1-3-3V6a2 2 0 0 1 2-2z" /><path d="M18 9h2a1 1 0 0 1 1 1v7a2 2 0 0 1-2 2h-1M8 8h6M8 12h6M8 16h3" /></>);
export const IconMegaphone = base(<><path d="M4 10v4a1 1 0 0 0 1 1h2.500L16 19.500V4.500L7.500 9H5a1 1 0 0 0-1 1z" /><path d="M19 9.500a4 4 0 0 1 0 5M8 15l1 5h3l-1-4.500" /></>);
export const IconExternal = base(<path d="M7 17 17 7M9 7h8v8" />);
export const IconHome = base(<><path d="M4 11 12 4l8 7" /><path d="M6 10v10h12V10" /><path d="M10 20v-5h4v5" /></>);
export const IconDownload = base(<><path d="M12 4v11M7 11l5 5 5-5" /><path d="M5 20h14" /></>);
export const IconCopy = base(<><rect x="8" y="8" width="12" height="12" rx="2" /><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" /></>);
