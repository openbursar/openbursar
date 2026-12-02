import type { Child } from "hono/jsx";
// Hand-drawn 16px stroke icons (ui-design §4). No icon library.
type P = { size?: number; className?: string };
const I = ({ d, size = 16, className = "icon", children }: P & { d?: string; children?: Child }) => (
  <svg className={className} width={size} height={size} viewBox="0 0 16 16" aria-hidden="true">
    {d ? <path d={d} /> : null}
    {children}
  </svg>
);
export const Logo = ({ size = 20 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 20 20" aria-hidden="true">
    <rect x="1" y="1" width="18" height="18" rx="5" fill="var(--accent-solid)" />
    <path d="M5.5 7h9M5.5 10h9M5.5 13h5" stroke="#fff" strokeWidth="1.6" strokeLinecap="round" />
  </svg>
);
export const IconHome = (p: P) => <I {...p} d="M2.5 13.5v-5l5.5-5 5.5 5v5h-4v-3.5h-3v3.5z" />;
export const IconList = (p: P) => <I {...p} d="M2.5 4h11M2.5 8h11M2.5 12h7" />;
export const IconBars = (p: P) => <I {...p} d="M3 13V8M8 13V3M13 13V6" />;
export const IconTrend = (p: P) => <I {...p} d="M2.5 12l3.5-4 3 2.5 4.5-6M10 4.5h3.5V8" />;
export const IconGear = (p: P) => (
  <I {...p}><circle cx="8" cy="8" r="2.2" /><path d="M8 1.8v2M8 12.2v2M1.8 8h2M12.2 8h2M3.6 3.6l1.4 1.4M11 11l1.4 1.4M3.6 12.4L5 11M11 5l1.4-1.4" /></I>
);
export const IconRefresh = (p: P) => <I {...p} d="M13 8a5 5 0 1 1-1.5-3.6M13 2.5v3h-3" />;
export const IconWarn = (p: P) => <I {...p}><path d="M8 2.2l6 10.8H2z" /><path d="M8 6.5v3M8 11.3v.2" /></I>;
export const IconCheck = (p: P) => <I {...p} d="M3.5 8.5l3 3 6-7" />;
export const IconX = (p: P) => <I {...p} d="M4 4l8 8M12 4l-8 8" />;
export const IconUp = (p: P) => <I className="icon icon-sm" {...p} d="M8 13V3M4 7l4-4 4 4" />;
export const IconDown = (p: P) => <I className="icon icon-sm" {...p} d="M8 3v10M4 9l4 4 4-4" />;
export const IconMore = (p: P) => <I {...p}><circle cx="3.5" cy="8" r=".8" /><circle cx="8" cy="8" r=".8" /><circle cx="12.5" cy="8" r=".8" /></I>;
export const IconExternal = (p: P) => <I className="icon icon-sm" {...p} d="M6 3H3v10h10v-3M9 3h4v4M13 3L7 9" />;
export const IconCopy = (p: P) => <I {...p}><rect x="5.5" y="5.5" width="8" height="8" rx="1.5" /><path d="M10.5 3.5v-1h-8v8h1" /></I>;
export const IconLink = (p: P) => <I {...p} d="M6.5 9.5l3-3M5 7.5l-1.5 1.5a2.1 2.1 0 0 0 3 3L8 10.5M8 5.5L9.5 4a2.1 2.1 0 0 1 3 3L11 8.5" />;
export const IconKey = (p: P) => <I {...p}><circle cx="5.5" cy="8" r="2.8" /><path d="M8.3 8H14v2.2M11.8 8v1.6" /></I>;
export const IconPlus = (p: P) => <I {...p} d="M8 3v10M3 8h10" />;
export const IconChevron = (p: P) => <I className="icon icon-sm" {...p} d="M6 4l4 4-4 4" />;
