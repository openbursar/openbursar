export const metadata = { title: "OpenBursar spike" };
export default function Layout({ children }: { children: React.ReactNode }) {
  return (<html lang="en"><body style={{ font: "16px system-ui", maxWidth: 900, margin: "2rem auto", padding: "0 1rem" }}>{children}</body></html>);
}
