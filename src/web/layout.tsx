// The HTML document: <head> (title, CSS), theme, and the client entry. Every page renders inside it.
import type { Child } from "hono/jsx";
import { getCookie } from "hono/cookie";
import type { C } from "./ctx";

export type PageMeta = { title?: string };

export function Layout({ title, theme, children }: { title?: string; theme?: string; children?: Child }) {
  return (
    <html lang="en" data-theme={theme === "light" || theme === "dark" ? theme : undefined}>
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>{title ? `${title} · OpenBursar` : "OpenBursar"}</title>
        <meta name="description" content="Your private finance dashboard and MCP server." />
        <meta name="robots" content="noindex, nofollow" />
        <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
        <link rel="icon" href="/favicon.ico" sizes="any" />
        <link rel="preload" href="/fonts/fraunces-roman-5.3.0.woff2" as="font" type="font/woff2" crossorigin="anonymous" />
        <link rel="preload" href="/fonts/source-sans-3-5.3.1.woff2" as="font" type="font/woff2" crossorigin="anonymous" />
        <link rel="stylesheet" href="/assets/app.css" />
        <script type="module" src="/assets/app.js"></script>
      </head>
      <body>{children}</body>
    </html>
  );
}

/** Render a page inside the document. Pages are never cached (they show live data). */
export function render(c: C, title: string | undefined, body: Child, status: 200 | 400 | 404 = 200) {
  c.header("cache-control", "private, no-store");
  return c.html(<Layout title={title} theme={getCookie(c, "theme")}>{body}</Layout>, status);
}
