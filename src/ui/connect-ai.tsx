import type { InlineRun } from "./connect-guides";

export const MCP_PLACEHOLDER_URL = "https://<your-site>/api/mcp";

/** Full MCP endpoint URL for the given site origin. */
export function mcpUrl(origin: string): string {
  return `${origin.replace(/\/+$/, "")}/api/mcp`;
}

/** True when the site is served over plain HTTP (e.g. localhost Docker) rather than public HTTPS. */
export function isLocalOrigin(origin: string): boolean {
  return !origin.startsWith("https://");
}

/** Substitute the docs placeholder URL with this site's actual MCP URL. */
export function fillMcpUrl(text: string, url: string): string {
  return text.split(MCP_PLACEHOLDER_URL).join(url);
}

/** Shared entry-point link to the Connect your AI page. */
export function ConnectAiLink({ className = "card-link" }: { className?: string }) {
  return <a className={className} href="/settings/connect">Connect your AI</a>;
}

/** Render structured inline markdown runs safely without innerHTML. */
export function InlineRuns({ runs, url }: { runs: InlineRun[]; url: string }) {
  return (
    <>
      {runs.map((run, idx) => {
        const text = fillMcpUrl(run.text, url);
        if (run.type === "bold") return <b key={idx}>{text}</b>;
        if (run.type === "italic") return <em key={idx}>{text}</em>;
        if (run.type === "code") return <code key={idx}>{text}</code>;
        return <span key={idx}>{text}</span>;
      })}
    </>
  );
}
