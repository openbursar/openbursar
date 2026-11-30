import type { Metadata, Viewport } from "next";
import { cookies } from "next/headers";
import "./styles/globals.css";

export const metadata: Metadata = {
  title: { default: "OpenBursar", template: "%s · OpenBursar" },
  description: "Your private finance dashboard and MCP server.",
  robots: { index: false, follow: false },
};
export const viewport: Viewport = { width: "device-width", initialScale: 1 };

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const theme = (await cookies()).get("theme")?.value;
  return (
    <html lang="en" data-theme={theme === "light" || theme === "dark" ? theme : undefined}>
      <body>{children}</body>
    </html>
  );
}
