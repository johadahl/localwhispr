const test = require("node:test");
const assert = require("node:assert/strict");

const {
  buildPeople,
  isHeard,
  lineKey,
  sortPeople,
  suggestionsFor,
} = require("../../src/helpers/peopleDirectory.js");
const { DAY_MS } = require("../../src/helpers/meetingRecordingTimeline.js");

const T0 = Date.UTC(2026, 11, 10, 9, 0, 0);

const voice = (...values) => {
  const vector = new Float32Array(8);
  values.forEach((value, index) => {
    vector[index] = value;
  });
  return vector;
};

const TOMAS = voice(1, 0, 0);
const KIM = voice(0, 1, 0);
const STRANGER = voice(0.5, 0, Math.sqrt(0.75));

const weekly = {
  id: 1,
  title: "Weekly sync",
  created_at: "2026-12-10 09:00:00",
  participants: JSON.stringify([
    { email: "tomas@example.com", displayName: "Tomas Hiermann" },
    { email: "kim@example.com", displayName: "Kim" },
    { email: "olle@example.com", name: "Olle" },
    { email: "me@example.com", displayName: "Me", self: true },
  ]),
  transcript: JSON.stringify([
    { source: "mic", speaker: "you", timestamp: 0, text: "Morning all, shall we start" },
    { source: "system", speaker: "speaker_0", timestamp: 4, text: "Yes I posted the link" },
    { source: "system", speaker: "speaker_0", timestamp: 10, text: "Long answer about plans" },
    { source: "system", speaker: "speaker_0", timestamp: 20, text: "ok" },
    {
      source: "system",
      speaker: "speaker_0",
      timestamp: 30,
      text: "Already confirmed by me",
      speakerReviewed: true,
    },
    { source: "system", speaker: "speaker_1", timestamp: 40, text: "First unnamed line here" },
    { source: "system", speaker: "speaker_1", timestamp: 50, text: "Second unnamed line" },
    { source: "system", speaker: "speaker_1", timestamp: 60, text: "Third unnamed line" },
    {
      source: "system",
      speaker: "speaker_3",
      timestamp: 70,
      text: "Maybe Tomas talking",
      suggestedName: "Tomas Hiermann",
      suggestedProfileId: 7,
    },
    { source: "system", speaker: "speaker_2", timestamp: 80, text: "hm" },
  ]),
};

const notRecorded = {
  id: 2,
  title: "Planning",
  created_at: "2026-12-12 09:00:00",
  participants: JSON.stringify([{ email: "kim@example.com", displayName: "Kim" }]),
  transcript: JSON.stringify([
    { source: "system", speaker: "speaker_0", timestamp: T0 + 2 * DAY_MS, text: "hello there" },
  ]),
};

const neverRecorded = {
  id: 3,
  title: "Calendar only",
  created_at: "2026-12-13 09:00:00",
  participants: JSON.stringify([{ email: "zed@example.com", displayName: "Zed" }]),
  transcript: null,
};

const manifest = {
  id: "rec1",
  noteId: 1,
  createdAt: T0,
  startMs: T0,
  lineRanges: {
    "system|4.00": 9,
    "system|10.00": 18,
    "system|20.00": 20.5,
    "system|30.00": 35,
    "system|40.00": 45,
    "system|50.00": 51,
    "system|60.00": 66,
    "system|70.00": 74,
    "system|80.00": 80.4,
  },
  tracks: {
    system: { firstSampleAt: T0, gaps: [], durationMs: 120000 },
    mic: { firstSampleAt: T0, gaps: [], durationMs: 120000 },
  },
};

const profiles = [
  {
    id: 7,
    display_name: "Tomas Hiermann",
    email: "tomas@example.com",
    is_self: 0,
    voice: TOMAS,
    clipEmbeddings: [],
  },
];
const states = new Map([
  [7, { state: "learning", clipCount: 0, clipMeetingCount: 0, review: null }],
]);
const mappingsByNote = new Map([
  [1, new Map([["speaker_0", { profile_id: 7, display_name: "Tomas Hiermann" }]])],
]);
const manifestsByNote = new Map([[1, [manifest]]]);
const embeddingsByNote = new Map([
  [
    1,
    new Map([
      ["speaker_0", TOMAS],
      ["speaker_1", KIM],
      ["speaker_2", KIM],
      ["speaker_3", STRANGER],
    ]),
  ],
]);

const people = () =>
  sortPeople(
    buildPeople({
      profiles,
      states,
      notes: [weekly, notRecorded, neverRecorded],
      mappingsByNote,
      manifestsByNote,
      retentionDays: 30,
    })
  );

const peopleWithUnnamedSpeaker = () => {
  const transcript = JSON.parse(weekly.transcript);
  transcript.push({ source: "system", speaker: "spk_9", timestamp: 90, text: "Who am I" });
  return sortPeople(
    buildPeople({
      profiles,
      states,
      notes: [{ ...weekly, transcript: JSON.stringify(transcript) }, notRecorded, neverRecorded],
      mappingsByNote,
      manifestsByNote,
      retentionDays: 30,
    })
  );
};

const context = (overrides = {}) => ({
  notes: [weekly, notRecorded, neverRecorded],
  mappingsByNote,
  manifestsByNote,
  embeddingsByNote,
  ...overrides,
});

test("people are voices and invitees of recorded meetings, You first", () => {
  const list = people();
  assert.deepEqual(
    list.map((person) => person.name),
    ["You", "Kim", "Olle", "Tomas Hiermann"]
  );
  const [you, kim, olle, tomas] = list;
  assert.equal(you.isSelf, true);
  assert.equal(you.meetingCount, 2);
  assert.equal(tomas.key, "p:7");
  assert.equal(tomas.state, "learning");
  assert.equal(tomas.clipCount, 0);
  assert.equal(tomas.meetingCount, 1);
  assert.equal(tomas.meetings[0].spoke, true);
  assert.equal(tomas.meetings[0].lines, 4);
  assert.equal(tomas.meetings[0].recordingExpiresAt, T0 + 30 * DAY_MS);
  assert.equal(kim.key, "e:kim@example.com");
  assert.equal(kim.state, "none");
  assert.equal(kim.meetingCount, 2);
  assert.equal(kim.meetings[0].noteId, 2);
  assert.equal(kim.meetings[0].spoke, false);
  assert.equal(kim.meetings[0].invited, true);
  assert.equal(kim.meetings[0].recordingExpiresAt, null);
  assert.equal(olle.meetingCount, 1);
  assert.ok(!list.some((person) => person.name === "Zed"));
});

test("a meeting lists the other people there, speakers first, never You", () => {
  const kim = people().find((p) => p.name === "Kim");
  const meeting = kim.meetings.find((m) => m.noteId === 1);
  assert.deepEqual(
    meeting.others.map((o) => [o.name, o.spoke]),
    [
      ["Tomas Hiermann", true],
      ["Olle", false],
    ]
  );
  assert.deepEqual(
    meeting.others.map((o) => o.key),
    ["p:7", "e:olle@example.com"]
  );
  assert.ok(!meeting.others.some((o) => o.name === "You" || o.name === "Kim"));
});

test("You's meetings list everyone else", () => {
  const you = people().find((p) => p.isSelf);
  assert.deepEqual(
    you.meetings.find((m) => m.noteId === 1).others.map((o) => [o.name, o.spoke]),
    [
      ["Tomas Hiermann", true],
      ["Kim", false],
      ["Olle", false],
    ]
  );
});

test("speakers nobody is linked to are counted as unnamed", () => {
  const before = people().find((p) => p.key === "p:7");
  assert.equal(before.meetings[0].unnamed, 3);
  const tomas = peopleWithUnnamedSpeaker().find((p) => p.key === "p:7");
  assert.equal(tomas.meetings[0].unnamed, 4);
  const you = peopleWithUnnamedSpeaker().find((p) => p.isSelf);
  assert.equal(you.meetings.find((m) => m.noteId === 1).unnamed, 4);
  const kim = people().find((p) => p.name === "Kim");
  assert.equal(kim.meetings.find((m) => m.noteId === 2).unnamed, 1);
});

test("You's page lists every recorded meeting, even ones You weren't in", () => {
  const you = people().find((p) => p.isSelf);
  const planning = you.meetings.find((m) => m.noteId === 2);
  assert.ok(planning);
  assert.equal(planning.spoke, false);
  assert.equal(planning.invited, false);
  assert.deepEqual(
    planning.others.map((o) => o.name),
    ["Kim"]
  );
  assert.ok(!you.meetings.some((m) => m.noteId === 3));
});

const single = (note, extra = {}) =>
  buildPeople({
    profiles: [],
    states: new Map(),
    notes: [{ id: 9, title: "Sync", created_at: "2026-12-14 09:00:00", ...note }],
    mappingsByNote: new Map(),
    manifestsByNote: new Map(),
    retentionDays: 30,
    ...extra,
  });

test("rooms and calendar resources are not people", () => {
  const list = single({
    participants: JSON.stringify([
      { email: "ana@example.com", displayName: "Ana" },
      { email: "room4a@example.com", displayName: "Room 4A", resource: true },
      { email: "c_123@resource.calendar.google.com", displayName: "Room 5B" },
    ]),
    transcript: JSON.stringify([{ source: "mic", speaker: "you", timestamp: 0, text: "hi" }]),
  });
  assert.deepEqual(list.map((p) => p.name).sort(), ["Ana", "You"]);
});

test("a speaker named in the note but in nobody's People entry is named, not unnamed", () => {
  const list = single(
    {
      participants: JSON.stringify([{ email: "ana@example.com", displayName: "Ana" }]),
      transcript: JSON.stringify([
        { source: "system", speaker: "spk_1", timestamp: 0, text: "hello" },
        { source: "system", speaker: "spk_2", timestamp: 5, text: "who" },
      ]),
    },
    {
      mappingsByNote: new Map([
        [9, new Map([["spk_1", { profile_id: null, display_name: "Bob" }]])],
      ]),
    }
  );
  const ana = list.find((p) => p.name === "Ana");
  assert.deepEqual(
    ana.meetings[0].others.map((o) => [o.key, o.name, o.spoke]),
    [["n:bob", "Bob", true]]
  );
  assert.equal(ana.meetings[0].unnamed, 1);
  assert.ok(!list.some((p) => p.name === "Bob"));
});

test("a voice without an email and an invitee with the same name are listed once", () => {
  const list = single(
    {
      participants: JSON.stringify([
        { email: "maja@example.com", displayName: "Maja Berg" },
        { email: "ana@example.com", displayName: "Ana" },
      ]),
      transcript: JSON.stringify([
        { source: "system", speaker: "spk_1", timestamp: 0, text: "hello" },
      ]),
    },
    {
      profiles: [{ id: 3, display_name: "Maja Berg", email: null, is_self: 0, clipEmbeddings: [] }],
      states: new Map([
        [3, { state: "learning", clipCount: 0, clipMeetingCount: 0, review: null }],
      ]),
      mappingsByNote: new Map([
        [9, new Map([["spk_1", { profile_id: 3, display_name: "Maja Berg" }]])],
      ]),
    }
  );
  const ana = list.find((p) => p.name === "Ana");
  assert.deepEqual(
    ana.meetings[0].others.map((o) => o.name),
    ["Maja Berg"]
  );
  for (const maja of list.filter((p) => p.name === "Maja Berg")) {
    assert.ok(!maja.meetings[0].others.some((o) => o.name === "Maja Berg"));
  }
});

test("a speaker named with You's label in any language is never listed as someone else", () => {
  const list = single(
    {
      participants: JSON.stringify([{ email: "kim@example.com", displayName: "Kim" }]),
      transcript: JSON.stringify([
        { source: "mic", speaker: "you", timestamp: 0, text: "hallo", speakerName: "Du" },
        { source: "system", speaker: "spk_1", timestamp: 5, text: "oui" },
      ]),
    },
    {
      mappingsByNote: new Map([
        [9, new Map([["spk_1", { profile_id: null, display_name: "Vous" }]])],
      ]),
    }
  );
  const you = list.find((p) => p.isSelf);
  assert.deepEqual(
    you.meetings[0].others.map((o) => o.name),
    ["Kim"]
  );
  const kim = list.find((p) => p.name === "Kim");
  assert.deepEqual(kim.meetings[0].others, []);
  assert.equal(kim.meetings[0].unnamed, 0);
});

test("a person whose name is another language's You stays that person", async () => {
  const { changeLanguage } = require("../../src/helpers/i18nMain.js");
  const tu = {
    profiles: [{ id: 2, display_name: "Tú", email: null, is_self: 0, clipEmbeddings: [] }],
    states: new Map([[2, { state: "learning", clipCount: 0, clipMeetingCount: 0, review: null }]]),
    mappingsByNote: new Map([[9, new Map([["spk_1", { profile_id: 2, display_name: "Tú" }]])]]),
  };
  const note = {
    participants: "[]",
    transcript: JSON.stringify([
      { source: "system", speaker: "spk_1", timestamp: 0, text: "hola" },
      { source: "system", speaker: "spk_1", timestamp: 5, text: "adiós" },
    ]),
  };
  assert.equal(single(note, tu).find((p) => p.key === "p:2").meetings[0].lines, 2);
  changeLanguage("es");
  try {
    assert.equal(single(note, tu).find((p) => p.key === "p:2").meetings[0].lines, 2);
  } finally {
    changeLanguage("en");
  }
});

test("two different people with the same name each see the other", () => {
  const list = single({
    participants: JSON.stringify([
      { email: "a@example.com", displayName: "Alex Kim" },
      { email: "b@example.com", displayName: "Alex Kim" },
    ]),
    transcript: JSON.stringify([{ source: "mic", speaker: "you", timestamp: 0, text: "hi" }]),
  });
  assert.deepEqual(
    list.find((p) => p.key === "e:a@example.com").meetings[0].others.map((o) => o.key),
    ["e:b@example.com"]
  );
});

test("a speaking voice merged into a silent invitee of the same name keeps 'spoke'", () => {
  const list = single(
    {
      participants: JSON.stringify([
        { email: "ana@example.com", displayName: "Ana" },
        { email: "maja@example.com", displayName: "Maja Berg" },
        { email: "zed@example.com", displayName: "Zed" },
      ]),
      transcript: JSON.stringify([
        { source: "system", speaker: "spk_1", timestamp: 0, text: "hello" },
      ]),
    },
    {
      profiles: [{ id: 3, display_name: "Maja Berg", email: null, is_self: 0, clipEmbeddings: [] }],
      states: new Map([
        [3, { state: "learning", clipCount: 0, clipMeetingCount: 0, review: null }],
      ]),
      mappingsByNote: new Map([
        [9, new Map([["spk_1", { profile_id: 3, display_name: "Maja Berg" }]])],
      ]),
    }
  );
  const ana = list.find((p) => p.name === "Ana");
  assert.deepEqual(
    ana.meetings[0].others.map((o) => [o.name, o.spoke]),
    [
      ["Maja Berg", true],
      ["Zed", false],
    ]
  );
});

test("a line labelled with You's label in another language counts as You speaking", () => {
  const list = single({
    participants: "[]",
    transcript: JSON.stringify([
      { source: "mic", speaker: "you", timestamp: 0, text: "hallo", speakerName: "Du" },
    ]),
  });
  const you = list.find((p) => p.isSelf);
  assert.equal(you.meetings[0].spoke, true);
  assert.equal(you.meetings[0].lines, 1);
});

test("a voice is not folded into same-named invitees when there are two of them", () => {
  const list = single(
    {
      participants: JSON.stringify([
        { email: "a@example.com", displayName: "Alex Kim" },
        { email: "b@example.com", displayName: "Alex Kim" },
        { email: "cy@example.com", displayName: "Cy" },
      ]),
      transcript: JSON.stringify([
        { source: "system", speaker: "spk_1", timestamp: 0, text: "hi" },
      ]),
    },
    {
      profiles: [{ id: 3, display_name: "Alex Kim", email: null, is_self: 0, clipEmbeddings: [] }],
      states: new Map([
        [3, { state: "learning", clipCount: 0, clipMeetingCount: 0, review: null }],
      ]),
      mappingsByNote: new Map([
        [9, new Map([["spk_1", { profile_id: 3, display_name: "Alex Kim" }]])],
      ]),
    }
  );
  const cy = list.find((p) => p.name === "Cy");
  const spoke = cy.meetings[0].others.filter((o) => o.spoke).map((o) => o.key);
  assert.deepEqual(spoke, ["p:3"]);
  const a = list.find((p) => p.key === "e:a@example.com");
  assert.equal(a.meetings[0].others.find((o) => o.key === "e:b@example.com").spoke, false);
});

test("each meeting carries its length", () => {
  const tomas = people().find((p) => p.key === "p:7");
  assert.equal(tomas.meetings[0].lengthMs, 80_000);
  const kim = people().find((p) => p.name === "Kim");
  assert.equal(kim.meetings.find((m) => m.noteId === 2).lengthMs, null);
});

test("an invitee and a voice with the same email are one person", () => {
  const list = people();
  assert.equal(list.filter((person) => person.email === "tomas@example.com").length, 1);
});

test("a known voice gets its unconfirmed lines, least certain first", () => {
  const tomas = people().find((person) => person.profileId === 7);
  const suggestions = suggestionsFor({ ...tomas, voice: TOMAS, clipEmbeddings: [] }, context());
  assert.deepEqual(
    suggestions.map((suggestion) => suggestion.line.timestamp),
    [70, 4, 10]
  );
  assert.equal(suggestions[0].kind, "line");
  assert.equal(suggestions[0].certaintyLabel, "unsure");
  assert.equal(suggestions[1].certaintyLabel, "strong");
  assert.equal(suggestions[1].durationMs, 5000);
  assert.equal(suggestions[1].appProfileId, 7);
  assert.equal(suggestions[1].recordingId, "rec1");
});

test("a line answered 'not this person' is not suggested again", () => {
  const tomas = people().find((person) => person.profileId === 7);
  const rejected = lineKey({ source: "system", timestamp: 4, text: "Yes I posted the link" });
  const suggestions = suggestionsFor(
    { ...tomas, voice: TOMAS },
    context({
      isRejected: (keys, noteId, { lineKey: key }) =>
        keys.includes("p:7") && noteId === 1 && key === rejected,
    })
  );
  assert.deepEqual(
    suggestions.map((suggestion) => suggestion.line.timestamp),
    [70, 10]
  );
});

test("lines that already became clips or were reviewed are left out", () => {
  const tomas = people().find((person) => person.profileId === 7);
  const reviewed = lineKey({ source: "system", timestamp: 10, text: "Long answer about plans" });
  const suggestions = suggestionsFor(
    { ...tomas, voice: TOMAS },
    context({
      reviewedKeys: () => new Set([reviewed]),
      hasLineClip: (noteId, recordingId, source, start) => start === T0 + 70000,
    })
  );
  assert.deepEqual(
    suggestions.map((suggestion) => suggestion.line.timestamp),
    [4]
  );
});

test("someone with no voice gets one sample per unnamed speaker of their meetings", () => {
  const kim = people().find((person) => person.email === "kim@example.com");
  const suggestions = suggestionsFor(kim, context());
  assert.equal(suggestions.length, 1);
  const [suggestion] = suggestions;
  assert.equal(suggestion.kind, "speaker");
  assert.equal(suggestion.speakerId, "speaker_1");
  assert.equal(suggestion.lineCount, 3);
  assert.equal(suggestion.line.timestamp, 60);
  assert.equal(suggestion.durationMs, 6000);
});

test("an unnamed speaker who sounds like someone else's known voice is not offered", () => {
  const kim = people().find((person) => person.email === "kim@example.com");
  const voices = [
    { key: kim.key, voice: { clipEmbeddings: [STRANGER], voice: null } },
    { key: "p:9", voice: { clipEmbeddings: [KIM], voice: null } },
  ];
  assert.deepEqual(suggestionsFor(kim, context({ voices })), []);
  const rejected = suggestionsFor(
    kim,
    context({
      voices,
      isRejected: (keys, noteId, { speakerId }) =>
        keys.includes("p:9") && speakerId === "speaker_1",
    })
  );
  assert.deepEqual(
    rejected.map((suggestion) => suggestion.speakerId),
    ["speaker_1"]
  );
  const sameVoice = suggestionsFor(
    { ...kim, clipEmbeddings: [KIM] },
    context({ voices: [{ key: "p:9", voice: { clipEmbeddings: [KIM], voice: null } }] })
  );
  assert.deepEqual(
    sameVoice.map((suggestion) => suggestion.speakerId),
    ["speaker_1"]
  );
});

test("a speaker answered 'not this person' is not offered again", () => {
  const kim = people().find((person) => person.email === "kim@example.com");
  const suggestions = suggestionsFor(
    kim,
    context({
      isRejected: (keys, noteId, { speakerId }) =>
        keys.includes("e:kim@example.com") && speakerId === "speaker_1",
    })
  );
  assert.deepEqual(suggestions, []);
});

test("a learned voice is offered unnamed speakers that sound like them, in any meeting", () => {
  const kim = people().find((person) => person.email === "kim@example.com");
  const suggestions = suggestionsFor({ ...kim, clipEmbeddings: [KIM] }, context());
  assert.deepEqual(
    suggestions.map((suggestion) => suggestion.speakerId),
    ["speaker_1"]
  );
  assert.ok(suggestions[0].certainty > 0.99);
});

test("a line named through its group is not heard", () => {
  const seg = {
    source: "system",
    speaker: "speaker_0",
    timestamp: 4,
    text: "Long answer about plans",
    speakerName: "Charlotta",
    speakerNameFromUser: true,
    speakerLocked: true,
    speakerLockSource: "user",
  };
  assert.equal(isHeard(seg, { reviewed: new Set(), hasLineClip: () => false }), false);
});

test("speakerReviewed, a review row or a line clip makes a line heard", () => {
  const seg = { source: "system", timestamp: 4, text: "x" };
  assert.equal(
    isHeard({ ...seg, speakerReviewed: true }, { reviewed: new Set(), hasLineClip: () => false }),
    true
  );
  assert.equal(isHeard(seg, { reviewed: new Set([lineKey(seg)]), hasLineClip: () => false }), true);
  assert.equal(isHeard(seg, { reviewed: new Set(), hasLineClip: () => true }), true);
});

test("a user-named line that was never heard still appears as a suggestion", () => {
  const tomas = people().find((person) => person.profileId === 7);
  const base = suggestionsFor({ ...tomas, voice: TOMAS }, context());
  const named = {
    ...weekly,
    transcript: JSON.stringify(
      JSON.parse(weekly.transcript).map((seg) => ({
        ...seg,
        speakerNameFromUser: true,
        speakerLockSource: "user",
      }))
    ),
  };
  const suggestions = suggestionsFor(
    { ...tomas, voice: TOMAS },
    context({ notes: [named, notRecorded, neverRecorded] })
  );
  assert.ok(base.length > 0);
  assert.equal(suggestions.length, base.length);
});

test("You is offered the mic lines that are not reviewed yet, never a remote speaker", () => {
  const you = people().find((person) => person.isSelf);
  const suggestions = suggestionsFor(you, context());
  assert.deepEqual(
    suggestions.map((suggestion) => [suggestion.kind, suggestion.line.timestamp]),
    [["line", 0]]
  );
});
