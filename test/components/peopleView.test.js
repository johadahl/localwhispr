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
      others: [],
      unnamed: 0,
      lengthMs: 30 * 60_000,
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
      others: [],
      unnamed: 0,
      lengthMs: null,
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
  const props = {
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
  };
  const voice = renderStatic(PersonDetail, { ...props, tab: "voice" });
  assert.ok(voice.includes("Confident · names Tomas automatically"));
  assert.ok(voice.includes("41 of 43"));
  assert.ok(voice.includes("lines right in your last 3 reviews"));
  assert.ok(voice.includes("No verified clips yet."));
  assert.ok(voice.includes("Nothing to review right now."));
  const meetings = renderStatic(PersonDetail, { ...props, tab: "meetings" });
  assert.ok(meetings.includes("recording kept 12 more days"));
  assert.ok(meetings.includes("Invited · didn&#x27;t speak"));
  assert.ok(meetings.includes("Tomas spoke · 3 lines"));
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
    tab: "voice",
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
    tab: "voice",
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
    tab: "voice",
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
  tab: "voice",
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
    tab: "voice",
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
    tab: "voice",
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

const att = (name, spoke = false, key = `p:${name.toLowerCase()}`) => ({ key, name, spoke });

const meeting = (overrides = {}) => ({
  noteId: 11,
  title: "Weekly",
  date: Date.UTC(2026, 11, 8, 9, 30),
  folderId: null,
  spaceId: 1,
  spoke: true,
  invited: true,
  lines: 4,
  recordingExpiresAt: null,
  others: [],
  unnamed: 0,
  lengthMs: 45 * 60_000,
  ...overrides,
});

async function renderPerson(person, { tab, filters } = {}) {
  await ensureI18n();
  const { PersonDetail } = await import("../../src/components/people/PersonDetail.tsx");
  return renderStatic(PersonDetail, { ...rowProps, person, tab, filters });
}

test("a person's page opens on Meetings with cards, Voice holds the voice card", async () => {
  const html = await renderPerson(
    detail({ meetings: [meeting({ title: "Kickoff", others: [att("Erik", true)] })] }),
    { tab: "meetings" }
  );
  assert.match(html, /role="tab"[^>]*aria-selected="true"[^>]*>Meetings/);
  assert.match(html, /role="tab"[^>]*aria-selected="false"[^>]*>Voice/);
  assert.match(html, /Kickoff/);
  assert.match(html, /With Erik/);
  assert.match(html, /id="person-meeting-11"/);
  assert.doesNotMatch(html, /verified clips/);
});

test("the Meetings tab is the default when no tab is given", async () => {
  const html = await renderPerson(detail({ meetings: [meeting({ title: "Kickoff" })] }));
  assert.match(html, /role="tab"[^>]*aria-selected="true"[^>]*>Meetings/);
  assert.match(html, /person-meeting-11/);
});

test("the Voice tab shows today's voice content and no meeting cards", async () => {
  const html = await renderPerson(detail({ meetings: [meeting({ title: "Kickoff" })] }), {
    tab: "voice",
  });
  assert.match(html, /verified clips|No voice yet/);
  assert.doesNotMatch(html, /person-meeting-/);
});

test("the Voice tab label says how many suggestions wait", async () => {
  const html = await renderPerson(detail({ suggestionCount: 4 }), { tab: "meetings" });
  assert.match(html, />Voice<span[^>]*>4 to review</);
});

test("You's Meetings tab has no role filter and says People you meet most", async () => {
  const html = await renderPerson(
    detail({
      key: "self",
      isSelf: true,
      name: "You",
      meetings: [meeting({ others: [att("Erik", true)] })],
    }),
    { tab: "meetings" }
  );
  assert.doesNotMatch(html, /Only invited/);
  assert.match(html, /People you meet most/);
  assert.match(html, /Search your meetings/);
  assert.match(html, /recorded since/);
});

test("a meeting You was neither invited to nor spoke in says neither on You's page", async () => {
  const html = await renderPerson(
    detail({
      key: "self",
      isSelf: true,
      name: "You",
      meetings: [meeting({ title: "Podcast upload", spoke: false, invited: false, lines: 0 })],
    }),
    { tab: "meetings" }
  );
  assert.match(html, /Podcast upload/);
  assert.doesNotMatch(html, /Invited · didn/);
  assert.doesNotMatch(html, /You spoke/);
});

test("someone else's Meetings tab has the role filter, chips and stats", async () => {
  const html = await renderPerson(
    detail({
      name: "Maja Lind",
      meetings: [
        meeting({ noteId: 1, others: [att("Erik", true)] }),
        meeting({
          noteId: 2,
          spoke: false,
          lines: 0,
          date: Date.UTC(2026, 9, 3, 9),
          lengthMs: 15 * 60_000,
          others: [att("Erik"), att("Lina", true)],
        }),
      ],
    }),
    { tab: "meetings" }
  );
  assert.match(html, /All 2/);
  assert.match(html, /Spoke 1/);
  assert.match(html, /Only invited 1/);
  assert.match(html, /Together with/);
  assert.match(html, /Search meetings with Maja/);
  assert.match(html, /2 meetings · 1 h together · first met Oct 3, 2026/);
  assert.match(html, /Maja spoke · 4 lines/);
  assert.match(html, /December 2026/);
  assert.match(html, /October 2026/);
});

test("an unnamed speaker is never hidden behind 'Just you and'", async () => {
  const html = await renderPerson(detail({ meetings: [meeting({ others: [], unnamed: 1 })] }), {
    tab: "meetings",
  });
  assert.doesNotMatch(html, /Just you and/);
  assert.match(html, /1 unnamed/);
});

test("a meeting with nobody else reads 'Just you and' the person", async () => {
  const html = await renderPerson(detail({ meetings: [meeting({ others: [] })] }), {
    tab: "meetings",
  });
  assert.match(html, /Just you and Tomas/);
});

test("many others show two names, a count and at most four avatars", async () => {
  const others = ["Ada", "Ben", "Cy", "Di", "Ed"].map((name) => att(name, true));
  const html = await renderPerson(detail({ meetings: [meeting({ others, unnamed: 2 })] }), {
    tab: "meetings",
  });
  assert.match(html, /With Ada, Ben, 3 more, and 2 unnamed/);
  assert.equal((html.match(/ring-surface-primary/g) ?? []).length, 4);
});

test("filters that match nothing offer Clear filters", async () => {
  const html = await renderPerson(detail({ meetings: [meeting({ title: "Kickoff" })] }), {
    tab: "meetings",
    filters: { query: "zzz", role: "all", withKey: null },
  });
  assert.match(html, /No meetings match/);
  assert.match(html, /Clear filters/);
  assert.doesNotMatch(html, /person-meeting-/);
});

test("a person with no meetings says so", async () => {
  const html = await renderPerson(detail({ meetings: [] }), { tab: "meetings" });
  assert.match(html, /No recorded meetings\./);
});

test("going back to someone who is gone falls back to the first person", async () => {
  const { findSamePerson } = await import("../../src/components/people/usePeople.ts");
  const list = [summary({ key: "p:1" }), summary({ key: "p:2", profileId: 2, email: "b@x.io" })];
  assert.equal(findSamePerson(list, summary({ key: "gone", profileId: null, email: null })), null);
  assert.equal(
    findSamePerson(list, summary({ key: "p:2", profileId: null, email: null })).key,
    "p:2"
  );
});
