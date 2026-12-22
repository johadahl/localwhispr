const test = require("node:test");
const assert = require("node:assert/strict");

const { summaryExcerpt } = require("../../src/helpers/meetingSummaryExcerpt.js");

test("first section's bullets become one plain line", () => {
  const md =
    "## Summary\n- Parallel agents are **parked** on cost.\n- January: [Product Brain](https://x).\n\n## Discussion\n- Other";
  assert.equal(summaryExcerpt(md), "Parallel agents are parked on cost. January: Product Brain.");
});

test("works whatever the first heading is called", () => {
  assert.equal(summaryExcerpt("## Sammanfattning\nKort text.\n## Beslut\nX"), "Kort text.");
});

test("no heading: from the start", () => {
  assert.equal(summaryExcerpt("Just a paragraph."), "Just a paragraph.");
});

test("checkboxes and tables never show syntax", () => {
  assert.equal(
    summaryExcerpt("## Actions\n- [ ] Send deck — Maja\n| a | b |\n|---|---|"),
    "Send deck — Maja"
  );
});

test("long text is cut on a word boundary with an ellipsis", () => {
  const out = summaryExcerpt("## S\n" + "word ".repeat(100));
  assert.ok(out.length <= 301 && out.endsWith("…") && !out.includes("wor…"));
});

test("empty, heading-only or missing gives null", () => {
  assert.equal(summaryExcerpt(""), null);
  assert.equal(summaryExcerpt("## Summary\n\n## Next"), null);
  assert.equal(summaryExcerpt(null), null);
  assert.equal(summaryExcerpt(undefined), null);
});

test("text before the first heading is skipped for the first section's body", () => {
  assert.equal(summaryExcerpt("Intro line\n# Title\nBody text.\n# Next\nMore"), "Body text.");
});

test("every heading level ends the section", () => {
  assert.equal(summaryExcerpt("# One\nA.\n###### Six\nB."), "A.");
  assert.equal(summaryExcerpt("#hashtag line\nstill text"), "#hashtag line still text");
});

test("checked boxes, numbered items and other bullet markers are stripped", () => {
  assert.equal(
    summaryExcerpt("## A\n- [x] Done one\n* [X] Done two\n+ Plus\n1. First\n2) Second"),
    "Done one Done two Plus First Second"
  );
});

test("blockquotes, emphasis and inline code keep only their text", () => {
  assert.equal(
    summaryExcerpt("## A\n> Quoted *idea* and __bold__ with _em_ and `code` here."),
    "Quoted idea and bold with em and code here."
  );
});

test("underscores and asterisks inside words stay", () => {
  assert.equal(
    summaryExcerpt("## A\nRename snake_case_name and 2*3*4 stays."),
    "Rename snake_case_name and 2*3*4 stays."
  );
});

test("mentions keep the visible name", () => {
  assert.equal(
    summaryExcerpt("## A\n- [ ] Send deck — [@Maja Berg](mention:maja%40example.com)"),
    "Send deck — Maja Berg"
  );
});

test("images, autolinks and HTML tags never show syntax", () => {
  assert.equal(
    summaryExcerpt(
      "## A\n![chart](https://x/c.png) See <https://example.com> and <b>bold</b><br/> text."
    ),
    "See https://example.com and bold text."
  );
});

test("code fences are dropped with their content", () => {
  assert.equal(summaryExcerpt("## A\nBefore.\n```js\nconst x = 1;\n```\nAfter."), "Before. After.");
  assert.equal(summaryExcerpt("## A\n~~~\n# not a heading\n~~~\nAfter."), "After.");
});

test("horizontal rules are dropped", () => {
  assert.equal(summaryExcerpt("## A\nOne.\n---\nTwo.\n***\n___\nThree."), "One. Two. Three.");
});

test("a section of only a table or only a heading gives null", () => {
  assert.equal(summaryExcerpt("## A\n| a | b |\n| --- | :-: |\n| 1 | 2 |\n## B\nX"), null);
  assert.equal(summaryExcerpt("## Only heading"), null);
});

test("whitespace collapses and the cut never exceeds maxChars plus the ellipsis", () => {
  assert.equal(summaryExcerpt("## A\n  lots   of\t\tspace  "), "lots of space");
  const out = summaryExcerpt("## A\none two three four five six", 12);
  assert.equal(out, "one two…");
  assert.ok(out.length <= 13);
  const long = summaryExcerpt("## A\n" + "x".repeat(50), 10);
  assert.ok(long.length <= 11 && long.endsWith("…"));
});

test("text that fits is not cut", () => {
  assert.equal(summaryExcerpt("## A\nexactly ten", 11), "exactly ten");
});

test("CRLF line endings are read like LF", () => {
  assert.equal(summaryExcerpt("## A\r\n- One.\r\n- Two.\r\n## B\r\nX"), "One. Two.");
});

test("a link whose URL has parentheses leaves no stray bracket", () => {
  assert.equal(
    summaryExcerpt("## A\nSee [Foo](https://en.wikipedia.org/wiki/Foo_(bar)) now."),
    "See Foo now."
  );
  assert.equal(summaryExcerpt("## A\n![x](https://x/a_(1).png)Text"), "Text");
});

test("a table without outer pipes never shows its pipes", () => {
  assert.equal(
    summaryExcerpt("## A\nIntro.\nName | Role\n--- | ---\nMaja | Lead\nAfter.\n## B"),
    "Intro. After."
  );
  assert.equal(summaryExcerpt("## A\nUse `a | b` here."), "Use a | b here.");
});

test("private-use characters in the text are kept as they are", () => {
  assert.equal(summaryExcerpt("## A\nIcon  and \\_x\\_ here."), "Icon  and _x_ here.");
});

test("hard line breaks, quoted headings and HTML comments leave no syntax", () => {
  assert.equal(summaryExcerpt("## A\nhard break\\\nnext"), "hard break next");
  assert.equal(summaryExcerpt("## A\nends in a backslash \\\\"), "ends in a backslash \\");
  assert.equal(summaryExcerpt("## A\n> ## Quoted heading\n> text"), "Quoted heading text");
  assert.equal(summaryExcerpt("## A\n<!-- note -->Text"), "Text");
});

test("a long first section gives the same excerpt as reading it whole", () => {
  const md = "## S\n" + "- The team **agreed** to [ship](https://x) it.\n".repeat(2000);
  const out = summaryExcerpt(md);
  assert.ok(out.endsWith("…") && out.length <= 301);
  assert.equal(
    out,
    summaryExcerpt("## S\n" + "- The team **agreed** to [ship](https://x) it.\n".repeat(20))
  );
});

test("an empty heading with a nested heading under it reads the nested section", () => {
  assert.equal(
    summaryExcerpt("# Weekly sync\n\n## Summary\n- Agreed the plan.\n## Next\nX"),
    "Agreed the plan."
  );
  assert.equal(summaryExcerpt("## Summary\n### Key points\nShip it.\n## Risks\nY"), "Ship it.");
  assert.equal(summaryExcerpt("## Summary\n\n## Next\nX"), null);
  assert.equal(summaryExcerpt("## Summary\nBody.\n### Detail\nZ"), "Body.");
});

test("an escape inside a code span keeps its character and leaves no marker behind", () => {
  assert.equal(summaryExcerpt("## Summary\nSet `a\\*b` here"), "Set a*b here");
  assert.equal(
    summaryExcerpt("## Summary\nRun `npm run build\\:prod` now"),
    "Run npm run build:prod now"
  );
});

test("angle-bracket text the note shows as written stays in the excerpt", () => {
  assert.equal(
    summaryExcerpt("## Summary\nPress <Enter> to submit, owner: <Maja>"),
    "Press <Enter> to submit, owner: <Maja>"
  );
  assert.equal(
    summaryExcerpt('## Summary\n<b>Bold</b> and <span class="x">span</span><br/>next'),
    "Bold and span next"
  );
});

test("the note's own private-use characters stay as written", () => {
  assert.equal(
    summaryExcerpt("## Summary\n\uE001 Build `deploy` done"),
    "\uE001 Build deploy done"
  );
  assert.equal(summaryExcerpt("## Summary\n`\uE000` and \\*x"), "\uE000 and *x");
});
