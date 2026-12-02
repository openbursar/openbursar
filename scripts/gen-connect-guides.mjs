// Parses docs/connect-your-assistant.md into runtime-neutral TypeScript data at src/ui/connect-guides.ts.
// Run directly (`node scripts/gen-connect-guides.mjs`) whenever docs/connect-your-assistant.md changes.
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** Metadata for each client row that isn't in the markdown headings (UI ids, display names, concise hints). */
const CLIENT_META = {
  "Claude Duet": { id: "claude-duet", name: "Claude Duet", hint: "Uses your Claude connectors" },
  "Dots in ChatGPT": { id: "dots-in-chatgpt", name: "dots in ChatGPT", hint: "Uses your ChatGPT plugins" },
  "Muse": { id: "muse", name: "Muse", hint: "Ask Muse to set up a custom connector" },
  "Claude (web and desktop app)": { id: "claude", name: "Claude", hint: "Web and desktop app" },
  "ChatGPT": { id: "chatgpt", name: "ChatGPT", hint: "Web, as a custom MCP server" },
  "Claude Code": { id: "claude-code", name: "Claude Code", hint: "One command" },
  "Gemini CLI": { id: "gemini-cli", name: "Gemini CLI", hint: "One command" },
  "Mistral": { id: "mistral", name: "Mistral", hint: "Custom MCP connector" },
  "VS Code with GitHub Copilot": { id: "vs-code", name: "VS Code", hint: "MCP: Add Server" },
  "Goose": { id: "goose", name: "Goose", hint: "" },
  "Zed": { id: "zed", name: "Zed", hint: "" },
};

/** Parse inline markdown (**bold**, *italic*, `code`, [text](#anchor)) into safe structured runs. */
export function parseInline(raw) {
  // Strip internal markdown links `[label](#anchor)` to `label` so no raw markdown leaks into UI text.
  const text = raw.replace(/\[([^\]]+)\]\(#[^)]+\)/g, "$1");
  const runs = [];
  const re = /(\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`)/g;
  let last = 0;
  for (const m of text.matchAll(re)) {
    if (m.index > last) runs.push({ type: "text", text: text.slice(last, m.index) });
    const tok = m[0];
    if (tok.startsWith("**")) runs.push({ type: "bold", text: tok.slice(2, -2) });
    else if (tok.startsWith("*")) runs.push({ type: "italic", text: tok.slice(1, -1) });
    else runs.push({ type: "code", text: tok.slice(1, -1) });
    last = m.index + tok.length;
  }
  if (last < text.length) runs.push({ type: "text", text: text.slice(last) });
  return runs;
}

function parseClientBlock(heading, lines) {
  const meta = CLIENT_META[heading];
  if (!meta) throw new Error(`Unknown client heading in docs/connect-your-assistant.md: "${heading}"`);

  let vendorLabel = "";
  let vendorUrl = "";
  let command = null;
  const steps = [];
  const noteParts = [];
  let inFence = false;
  const fenceLines = [];

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (inFence) {
      if (line.startsWith("```")) {
        inFence = false;
        command = fenceLines.join("\n").trim();
      } else {
        fenceLines.push(rawLine);
      }
      continue;
    }
    if (line.startsWith("```")) {
      inFence = true;
      continue;
    }
    if (!line) continue;

    // First standalone link line is the vendor guide link
    const linkMatch = /^\[([^\]]+)\]\((https?:\/\/[^)]+)\)$/.exec(line);
    if (linkMatch && !vendorUrl) {
      vendorLabel = linkMatch[1];
      vendorUrl = linkMatch[2];
      continue;
    }

    // Numbered step
    const stepMatch = /^\d+\.\s+(.+)$/.exec(line);
    if (stepMatch) {
      steps.push(parseInline(stepMatch[1]));
      continue;
    }

    // Intro or trailing note paragraph
    noteParts.push(line);
  }

  // For command-based clients (Terminal agents), the paragraph after the code block is the note.
  // For step-based clients, the trailing paragraph (after steps) is the plan/unverified note;
  // if there are no numbered steps (e.g. Goose, Zed), the paragraph itself is the step.
  let note = null;
  if (command !== null) {
    if (noteParts.length) note = parseInline(noteParts.join(" "));
  } else if (steps.length > 0) {
    // Only keep trailing note paragraphs (paragraphs that come after the last numbered step)
    const lastStepIdx = lines.findLastIndex((l) => /^\d+\.\s+/.test(l.trim()));
    const trailing = lines
      .slice(lastStepIdx + 1)
      .map((l) => l.trim())
      .filter((l) => l.length > 0 && !/^\[([^\]]+)\]\((https?:\/\/[^)]+)\)$/.test(l));
    if (trailing.length) note = parseInline(trailing.join(" "));
  } else if (noteParts.length) {
    for (const p of noteParts) steps.push(parseInline(p));
  }

  return {
    id: meta.id,
    name: meta.name,
    hint: meta.hint,
    kind: command !== null ? "command" : "steps",
    steps,
    command,
    note,
    vendorLabel,
    vendorUrl,
  };
}

export function parseConnectGuides(markdown) {
  const checkedMatch = /These steps were checked against each vendor's documentation on ([^.]+)\./.exec(markdown);
  if (!checkedMatch) throw new Error("Could not find 'last checked' date in docs/connect-your-assistant.md");
  const checkedDate = checkedMatch[1].trim();

  // Extract section 2 ("## 2. Add it to your assistant" up to "## 3.")
  const s2Start = markdown.indexOf("## 2. Add it to your assistant");
  const s3Start = markdown.indexOf("## 3.", s2Start);
  if (s2Start === -1 || s3Start === -1) throw new Error("Could not locate section 2 in docs/connect-your-assistant.md");
  const section2 = markdown.slice(s2Start, s3Start).split(/\r?\n/);

  const groups = [];
  let currentGroup = null;
  let currentClientHeading = null;
  let currentClientLines = [];

  const flushClient = () => {
    if (!currentGroup || !currentClientHeading) return;
    currentGroup.clients.push(parseClientBlock(currentClientHeading, currentClientLines));
    currentClientHeading = null;
    currentClientLines = [];
  };

  for (const line of section2) {
    if (line.startsWith("### ")) {
      flushClient();
      currentGroup = { title: line.slice(4).trim(), clients: [] };
      groups.push(currentGroup);
    } else if (line.startsWith("#### ")) {
      flushClient();
      currentClientHeading = line.slice(5).trim();
    } else if (currentClientHeading) {
      currentClientLines.push(line);
    }
  }
  flushClient();

  // Combine Goose, Zed, and the generic remote MCP client line into one "Goose, Zed and others" row
  const otherGroup = groups.find((g) => g.title === "Other MCP clients");
  if (otherGroup) {
    const goose = otherGroup.clients.find((c) => c.id === "goose");
    const zed = otherGroup.clients.find((c) => c.id === "zed");
    if (goose && zed) {
      const zedSteps = zed.steps.slice(0, 1);
      const genericSteps = zed.steps.slice(1);
      const combined = {
        id: "other-mcp",
        name: "Goose, Zed and others",
        hint: "Any client that supports remote MCP with sign-in",
        kind: "steps",
        steps: [
          [{ type: "bold", text: "Goose:" }, { type: "text", text: " " }, ...goose.steps.flat()],
          [{ type: "bold", text: "Zed:" }, { type: "text", text: " " }, ...zedSteps.flat()],
          ...genericSteps,
        ],
        command: null,
        note: null,
        vendorLabel: "Goose docs",
        vendorUrl: goose.vendorUrl,
        extraLinks: [{ label: "Zed docs", url: zed.vendorUrl }],
      };
      otherGroup.clients = otherGroup.clients.filter((c) => c.id !== "goose" && c.id !== "zed");
      otherGroup.clients.push(combined);
    }
  }

  return { checkedDate, groups };
}

export function generateConnectGuides({
  docsPath = path.join(root, "docs/connect-your-assistant.md"),
  outPath = path.join(root, "src/ui/connect-guides.ts"),
} = {}) {
  const md = readFileSync(docsPath, "utf8");
  const data = parseConnectGuides(md);
  const content = `// Generated from docs/connect-your-assistant.md by scripts/gen-connect-guides.mjs. Do not edit by hand.

export type InlineRun =
  | { type: "text"; text: string }
  | { type: "bold"; text: string }
  | { type: "italic"; text: string }
  | { type: "code"; text: string };

export type ConnectClientGuide = {
  id: string;
  name: string;
  hint: string;
  kind: "steps" | "command";
  steps: InlineRun[][];
  command: string | null;
  note: InlineRun[] | null;
  vendorLabel: string;
  vendorUrl: string;
  extraLinks?: { label: string; url: string }[];
};

export type ConnectClientGroup = {
  title: string;
  clients: ConnectClientGuide[];
};

export type ConnectGuidesData = {
  checkedDate: string;
  groups: ConnectClientGroup[];
};

export const CONNECT_GUIDES: ConnectGuidesData = ${JSON.stringify(data, null, 2)};
`;
  writeFileSync(outPath, content, "utf8");
  return data;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const data = generateConnectGuides();
  const count = data.groups.reduce((n, g) => n + g.clients.length, 0);
  console.log(`gen-connect-guides: wrote ${count} clients in ${data.groups.length} groups (checked ${data.checkedDate})`);
}
