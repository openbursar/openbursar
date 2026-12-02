import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DISCUSSIONS_URL, FEEDBACK_URLS, REPO_URL, SITE_GUIDES_URL } from "../../src/ui/links.mjs";
import { FeedbackSection } from "../../src/web/pages/settings";

describe("shared feedback links", () => {
  it("exports exact GitHub and guide URLs with no extra query parameters", () => {
    assert.equal(REPO_URL, "https://github.com/openbursar/openbursar");
    assert.equal(SITE_GUIDES_URL, "https://openbursar.app/guides/");
    assert.equal(DISCUSSIONS_URL, "https://github.com/openbursar/openbursar/discussions");
    assert.deepEqual(FEEDBACK_URLS, {
      qa: "https://github.com/openbursar/openbursar/discussions/new?category=q-a",
      ideas: "https://github.com/openbursar/openbursar/discussions/new?category=ideas",
      bug: "https://github.com/openbursar/openbursar/issues/new?template=bug.yml",
      security: "https://github.com/openbursar/openbursar/security/advisories/new",
    });
  });
});

describe("Settings FeedbackSection", () => {
  it("renders #feedback with all five rows, noopener noreferrer, and no pre-filled params", () => {
    const html = String(FeedbackSection());
    assert.match(html, /id="feedback"/);
    assert.match(html, /Help &amp; feedback/);
    assert.match(html, /These links open GitHub in a new tab\. OpenBursar sends nothing with them: no account data, no site address, no version\. Posting needs a free GitHub account\./);
    assert.match(html, /Questions, ideas and bug reports are public\. Leave out balances, account numbers, transactions, tokens and your site(&rsquo;|’)s address\. Security reports are private\./);

    const expectedRows = [
      ["Guides", SITE_GUIDES_URL, "Open the guides"],
      ["A question about setup or use", FEEDBACK_URLS.qa, "Ask a question"],
      ["An idea or request", FEEDBACK_URLS.ideas, "Suggest an idea"],
      ["Something is broken", FEEDBACK_URLS.bug, "Report a bug"],
      ["A security problem", FEEDBACK_URLS.security, "Report privately"],
    ];

    for (const [label, href, linkText] of expectedRows) {
      const escapedHref = href.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const re = new RegExp(
        `<dt>${label}</dt><dd><a class="card-link" href="${escapedHref}" target="_blank" rel="noopener noreferrer">${linkText}</a></dd>`
      );
      assert.match(html, re);
    }

    assert.doesNotMatch(html, /<dt[^>]*>Version<\/dt>/i);
  });
});
