const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const i18next = require("i18next");
const { initReactI18next } = require("react-i18next");
const { renderStatic } = require("../helpers/harness/reactSsr");

const DAY = 86_400_000;
const NOW = Date.now();

async function ensureI18n() {
  if (i18next.isInitialized) return;
  const en = JSON.parse(
    fs.readFileSync(path.join(__dirname, "../../src/locales/en/translation.json"), "utf8")
  );
  await i18next.use(initReactI18next).init({
    lng: "en",
    resources: { en: { translation: en } },
    interpolation: { escapeValue: false },
  });
}

const summary = (overrides) => ({
  key: "p:1",
  profileId: 1,
  name: "Tomas",
  email: "tomas@example.com",
  isSelf: false,
  state: "learning",
  clipCount: 0,
  clipMeetings: 0,
  review: null,
  meetingCount: 1,
  lastMetAt: NOW - DAY,
  suggestionCount: 0,
  ...overrides,
});

const line = (timestamp, text) => ({
  source: "system",
  timestamp,
  end: timestamp + 3,
  text,
  speaker: "speaker_0",
  recordingId: "rec1",
});

const suggestion = (i, overrides = {}) => ({
  id: `s${i}`,
  kind: "line",
  noteId: 4,
  noteTitle: "Weekly",
  noteDate: NOW - DAY,
  recordingId: "rec1",
  line: line(i * 5, `Suggested line ${i}`),
  lineKey: `system|${i * 5}|x`,
  speakerId: "speaker_0",
  durationMs: 3000,
  certainty: 0.4,
  certaintyLabel: "unsure",
  appProfileId: 1,
  appLabel: "Tomas",
  ...overrides,
});

const detail = (overrides) => ({
  ...summary(),
  meetings: [
    {
      noteId: 4,
      title: "Weekly",
      date: NOW - DAY,
      folderId: null,
      spaceId: 1,
      spoke: true,
      invited: true,
      lines: 3,
      recordingExpiresAt: NOW + 12 * DAY - 1000,
    },
    {
      noteId: 5,
      title: "Roadmap",
      date: NOW - 9 * DAY,
      folderId: null,
      spaceId: 1,
      spoke: false,
      invited: true,
      lines: 0,
      recordingExpiresAt: null,
    },
  ],
  clips: [],
  suggestions: [],
  groupMismatches: [],
  ...overrides,
});

test("the list pins You, then splits people by whether their voice is known", async () => {
  const { groupPeople } = await import("../../src/components/people/usePeople.ts");
  const people = [
    summary({ key: "self", profileId: null, name: "You", isSelf: true, state: "none" }),
    summary({ key: "p:1", name: "Tomas", state: "confident", clipCount: 9 }),
    summary({ key: "p:2", name: "Legacy", state: "learning", clipCount: 0 }),
    summary({
      key: "e:kim@example.com",
      profileId: null,
      name: "Kim",
      email: "kim@example.com",
      state: "none",
    }),
  ];
  const groups = groupPeople(people);
  assert.equal(groups.self.key, "self");
  assert.deepEqual(
    groups.known.map((person) => person.name),
    ["Tomas", "Legacy"]
  );
  assert.deepEqual(
    groups.noVoice.map((person) => person.name),
    ["Kim"]
  );
  const searched = groupPeople(people, "KIM@");
  assert.equal(searched.self, null);
  assert.deepEqual(
    searched.noVoice.map((person) => person.name),
    ["Kim"]
  );
});

test("an invitee who gets a voice stays selected under their new key", async () => {
  const { findSamePerson } = await import("../../src/components/people/usePeople.ts");
  const before = summary({ key: "e:kim@example.com", profileId: null, email: "kim@example.com" });
  const after = [summary({ key: "p:9", profileId: 9, name: "Kim", email: "kim@example.com" })];
  assert.equal(findSamePerson(after, before).key, "p:9");
  assert.equal(findSamePerson(after, null), null);
});

test("a person's page shows their voice, meetings and how long recordings are kept", async () => {
  await ensureI18n();
  const { PersonDetail } = await import("../../src/components/people/PersonDetail.tsx");
  const html = renderStatic(PersonDetail, {
    person: detail({
      state: "confident",
      clipCount: 28,
      clipMeetings: 5,
      review: { right: 41, wrong: 2, lines: 43, meetings: 3, score: 41 / 43 },
    }),
    people: [summary()],
    onAnswer: async () => {},
    onRemoveClip: () => {},
    onDelete: () => {},
    onMerge: () => {},
    onOpenNote: () => {},
  });
  assert.ok(html.includes("Confident · names Tomas automatically"));
  assert.ok(html.includes("41 of 43"));
  assert.ok(html.includes("lines right in your last 3 reviews"));
  assert.ok(html.includes("recording kept 12 more days"));
  assert.ok(html.includes("invited, didn&#x27;t speak"));
  assert.ok(html.includes("No verified clips yet."));
  assert.ok(html.includes("Nothing to review right now."));
});

test("suggestions come three at a time with a way to see more", async () => {
  await ensureI18n();
  const { PersonDetail } = await import("../../src/components/people/PersonDetail.tsx");
  const html = renderStatic(PersonDetail, {
    person: detail({
      suggestions: [1, 2, 3, 4, 5].map((i) => suggestion(i)),
      suggestionCount: 5,
    }),
    people: [summary()],
    onAnswer: async () => {},
    onRemoveClip: () => {},
    onDelete: () => {},
    onMerge: () => {},
    onOpenNote: () => {},
  });
  assert.ok(html.includes("5 to review"));
  assert.equal(html.split("Suggested line").length - 1, 3);
  assert.ok(html.includes("Show 2 more"));
  assert.equal(html.split("It&#x27;s Tomas").length - 1, 3);
  assert.ok(html.includes("might be Tomas"));
});

test("the to-review badge counts what the sidebar counts", async () => {
  await ensureI18n();
  const { PersonDetail } = await import("../../src/components/people/PersonDetail.tsx");
  const html = renderStatic(PersonDetail, {
    person: detail({
      suggestions: [1, 2, 3, 4, 5].map((i) => suggestion(i, { useful: i <= 3 })),
      suggestionCount: 3,
    }),
    people: [summary()],
    onAnswer: async () => {},
    onRemoveClip: () => {},
    onDelete: () => {},
    onMerge: () => {},
    onOpenNote: () => {},
  });
  assert.ok(html.includes("3 to review"));
  assert.ok(!html.includes("5 to review"));
});

test("a clip card plays its clip, a line card its line", async () => {
  const { cardAudioSource } = await import("../../src/hooks/useLineAudio.ts");
  assert.equal(
    cardAudioSource({ kind: "clip", clipId: 12, noteId: 4, line: line(5, "x") }).key,
    "clip|12"
  );
  assert.equal(
    cardAudioSource({ kind: "line", noteId: 4, line: { ...line(5, "x"), recordingId: "rec1" } })
      .key,
    "4|system|5|rec1"
  );
});

test("someone with no voice is offered unnamed speakers from their meetings", async () => {
  await ensureI18n();
  const { PersonDetail } = await import("../../src/components/people/PersonDetail.tsx");
  const html = renderStatic(PersonDetail, {
    person: detail({
      key: "e:oskar@example.com",
      profileId: null,
      name: "Oskar",
      email: "oskar@example.com",
      state: "none",
      suggestions: [
        suggestion(1, {
          kind: "sample",
          tier: 0,
          speakerId: "speaker_2",
          lineCount: 205,
          certainty: null,
        }),
      ],
    }),
    people: [summary()],
    onAnswer: async () => {},
    onRemoveClip: () => {},
    onDelete: () => {},
    onMerge: () => {},
    onOpenNote: () => {},
  });
  assert.ok(html.includes("No voice yet"));
  assert.ok(html.includes("Speaker 3: "));
  assert.ok(html.includes("205 lines from this speaker"));
  assert.ok(html.includes("Is any of them Oskar?"));
  assert.ok(!html.includes("More actions"));
});

const rowProps = {
  people: [summary()],
  onAnswer: async () => {},
  onRemoveClip: () => {},
  onDelete: () => {},
  onMerge: () => {},
  onOpenNote: () => {},
};

test('a mismatch row shows "named Charlotta, sounds like Ingvar"', async () => {
  await ensureI18n();
  const { PersonDetail } = await import("../../src/components/people/PersonDetail.tsx");
  const charlotta = { name: "Charlotta", profileId: 2, email: null, isSelf: false };
  const html = renderStatic(PersonDetail, {
    ...rowProps,
    person: detail({
      name: "Ingvar",
      suggestions: [
        suggestion(1, {
          tier: 1,
          named: { name: "Charlotta", profileId: 2 },
          alternative: charlotta,
        }),
        suggestion(2, {
          tier: 2,
          named: null,
          alternative: { name: "Filip", profileId: 3, email: null, isSelf: false },
        }),
        suggestion(3, { tier: 3, named: { name: "Ingvar", profileId: 1 }, alternative: null }),
      ],
    }),
  });
  assert.match(html, /class="[^"]*text-amber[^"]*"[^>]*>named Charlotta, sounds like Ingvar</);
  assert.match(html, /class="[^"]*text-brand[^"]*"[^>]*>could be Ingvar or Filip</);
  assert.match(html, /class="[^"]*text-secondary[^"]*"[^>]*>named Ingvar, not sure</);
  assert.equal(html.split("It&#x27;s Ingvar").length - 1, 3);
  assert.equal(html.split("It&#x27;s Charlotta").length - 1, 1);
  assert.equal(html.split("It&#x27;s Filip").length - 1, 1);
  assert.equal(html.split("Someone else").length - 1, 3);
});

test("an unverified clip is marked as such", async () => {
  await ensureI18n();
  const { PersonDetail } = await import("../../src/components/people/PersonDetail.tsx");
  const clip = (id, verified) => ({
    id,
    noteId: 4,
    noteTitle: "Weekly",
    text: `Clip ${id}`,
    source: "system",
    durationMs: 4000,
    createdAt: new Date(NOW).toISOString(),
    verified,
  });
  const html = renderStatic(PersonDetail, {
    ...rowProps,
    person: detail({ clipCount: 2, clips: [clip(1, true), clip(2, false)] }),
  });
  assert.equal(html.split(">Unverified<").length - 1, 1);
});

const trainButton = (html) =>
  html.match(/<button[^>]*>(?:(?!<\/button>).)*Train Tomas&#x27;s voice/)?.[0];

test("the voice card shows progress toward Voice known and a Train button", async () => {
  await ensureI18n();
  const { PersonDetail } = await import("../../src/components/people/PersonDetail.tsx");
  const props = {
    people: [summary()],
    onAnswer: async () => {},
    onRemoveClip: () => {},
    onDelete: () => {},
    onMerge: () => {},
    onOpenNote: () => {},
  };
  const learning = {
    clipCount: 7,
    clipMeetings: 1,
    review: { right: 7, wrong: 1, lines: 8, meetings: 1, score: 7 / 8 },
  };
  const html = renderStatic(PersonDetail, {
    ...props,
    person: detail({ ...learning, suggestions: [suggestion(1, { useful: true })] }),
  });
  assert.ok(html.includes("Reviewed lines right"));
  assert.ok(html.includes("7 of 10"));
  assert.ok(html.includes("Meetings with clips"));
  assert.ok(html.includes("1 of 3"));
  assert.ok(html.includes("Needs clips from 2 more meetings"));
  assert.ok(trainButton(html), "the Train button is there");
  assert.ok(!/\sdisabled=""/.test(trainButton(html)), "a useful card enables it");

  const fillersOnly = renderStatic(PersonDetail, {
    ...props,
    person: detail({ ...learning, suggestions: [suggestion(1, { useful: false })] }),
  });
  assert.ok(/\sdisabled=""/.test(trainButton(fillersOnly)), "fillers alone leave it disabled");
});

test("the right bar counts against every reviewed line once there are more than 10", async () => {
  const { rightPart } = await import("../../src/components/people/voiceProgress.ts");
  assert.deepEqual(rightPart({ right: 7, lines: 8 }), { value: 7, target: 10, fraction: 0.7 });
  assert.deepEqual(rightPart({ right: 12, lines: 20 }), { value: 12, target: 20, fraction: 0.6 });
  assert.deepEqual(rightPart(null), { value: 0, target: 10, fraction: 0 });
});

test("the progress bars are labelled progressbars", async () => {
  await ensureI18n();
  const { PersonDetail } = await import("../../src/components/people/PersonDetail.tsx");
  const html = renderStatic(PersonDetail, {
    people: [summary()],
    onAnswer: async () => {},
    onRemoveClip: () => {},
    onDelete: () => {},
    onMerge: () => {},
    onOpenNote: () => {},
    person: detail({
      clipCount: 7,
      clipMeetings: 1,
      review: { right: 12, wrong: 8, lines: 20, meetings: 2, score: 0.6 },
    }),
  });
  assert.ok(html.includes("12 of 20"));
  const bars = html.match(/<div[^>]*role="progressbar"[^>]*>/g) ?? [];
  assert.equal(bars.length, 2);
  assert.ok(bars[0].includes('aria-valuenow="12"') && bars[0].includes('aria-valuemax="20"'));
  assert.ok(bars[0].includes('aria-label="Reviewed lines right"'));
  assert.ok(bars[1].includes('aria-valuenow="1"') && bars[1].includes('aria-valuemax="3"'));
});

test("the voice targets mirror the rule main applies", async () => {
  const main = require("../../src/helpers/voiceMatcher.js");
  const renderer = await import("../../src/components/people/voiceProgress.ts");
  assert.equal(renderer.CONFIDENT_MIN_LINES, main.CONFIDENT_MIN_LINES);
  assert.equal(renderer.CONFIDENT_MIN_MEETINGS, main.CONFIDENT_MIN_MEETINGS);
});
