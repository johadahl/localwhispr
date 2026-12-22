const { TOP_CLIPS, cosine } = require("./voiceMatcher");

const INITIAL_CAPACITY = 64;

function squaredNorm(vector) {
  let sum = 0;
  for (let i = 0; i < vector.length; i++) sum += vector[i] * vector[i];
  return sum;
}

function fastCosine(x, nx, y, ny) {
  if (x.length !== y.length || x.length === 0) return 0;
  let dot = 0;
  for (let i = 0; i < x.length; i++) dot += x[i] * y[i];
  const denom = Math.sqrt(nx) * Math.sqrt(ny);
  return denom > 0 ? dot / denom : 0;
}

class Column {
  constructor(capacity) {
    this.clips = new Map();
    this.nextOrdinal = 0;
    this.allocate(capacity);
  }

  allocate(capacity) {
    const top = new Float64Array(capacity * TOP_CLIPS);
    const ordinals = new Int32Array(capacity * TOP_CLIPS).fill(-1);
    const counts = new Uint8Array(capacity);
    const means = new Float64Array(capacity);
    const filled = new Uint8Array(capacity);
    if (this.top) {
      top.set(this.top);
      ordinals.set(this.ordinals);
      counts.set(this.counts);
      means.set(this.means);
      filled.set(this.filled);
    }
    this.top = top;
    this.ordinals = ordinals;
    this.counts = counts;
    this.means = means;
    this.filled = filled;
  }
}

class ScoreMatrix {
  constructor({ similarity = cosine } = {}) {
    this.similarity = similarity;
    this.fast = similarity === cosine;
    this.capacity = INITIAL_CAPACITY;
    this.slots = new Map();
    this.free = [];
    this.nextSlot = 0;
    this.embeddings = [];
    this.norms = new Float64Array(this.capacity);
    this.columns = new Map();
    this.order = [];
    this.picks = new Map();
    this.warmCursor = 0;
    this.warm = true;
  }

  _cool() {
    this.warmCursor = 0;
    this.warm = false;
  }

  _growTo(slot) {
    if (slot < this.capacity) return;
    let capacity = this.capacity;
    while (capacity <= slot) capacity *= 2;
    const norms = new Float64Array(capacity);
    norms.set(this.norms);
    this.norms = norms;
    for (const column of this.columns.values()) column.allocate(capacity);
    this.capacity = capacity;
  }

  _sim(slot, clip) {
    const embedding = this.embeddings[slot];
    if (this.fast && embedding instanceof Float32Array && clip.embedding instanceof Float32Array) {
      if (this.norms[slot] < 0) this.norms[slot] = squaredNorm(embedding);
      return fastCosine(embedding, this.norms[slot], clip.embedding, clip.norm);
    }
    return this.similarity(embedding, clip.embedding);
  }

  _insert(column, slot, value, ordinal) {
    if (!Number.isFinite(value)) return;
    const base = slot * TOP_CLIPS;
    let count = column.counts[slot];
    let at = count;
    while (at > 0 && column.top[base + at - 1] < value) at -= 1;
    if (at >= TOP_CLIPS) return;
    const last = Math.min(count, TOP_CLIPS - 1);
    for (let i = last; i > at; i--) {
      column.top[base + i] = column.top[base + i - 1];
      column.ordinals[base + i] = column.ordinals[base + i - 1];
    }
    column.top[base + at] = value;
    column.ordinals[base + at] = ordinal;
    if (count < TOP_CLIPS) column.counts[slot] = count + 1;
  }

  _finish(column, slot, voice) {
    const base = slot * TOP_CLIPS;
    const count = column.counts[slot];
    if (count > 0) {
      let sum = 0;
      for (let i = 0; i < count; i++) sum += column.top[base + i];
      column.means[slot] = sum / count;
      return;
    }
    const fallback = voice.fallback;
    const score = fallback ? this.similarity(this.embeddings[slot], fallback) : 0;
    column.means[slot] = Number.isFinite(score) ? score : 0;
  }

  _fillCell(column, slot, voice) {
    column.counts[slot] = 0;
    for (const clip of column.clips.values()) {
      this._insert(column, slot, this._sim(slot, clip), clip.ordinal);
    }
    this._finish(column, slot, voice);
    column.filled[slot] = 1;
  }

  _ensure(column, slot) {
    if (!column.filled[slot]) this._fillCell(column, slot, column.voice);
  }

  _addLine(id, embedding) {
    const slot = this.free.length > 0 ? this.free.pop() : this.nextSlot++;
    this._growTo(slot);
    this.slots.set(id, slot);
    this.embeddings[slot] = embedding;
    this.norms[slot] = -1;
    for (const column of this.columns.values()) column.filled[slot] = 0;
    return slot;
  }

  _removeLine(id) {
    const slot = this.slots.get(id);
    this.slots.delete(id);
    this.embeddings[slot] = null;
    this.free.push(slot);
  }

  _syncColumn(column, voice) {
    const next = new Map();
    for (const clip of voice.clips) next.set(clip.id, clip.embedding);
    const removed = [];
    for (const [id, clip] of column.clips) {
      if (next.get(id) !== clip.embedding) {
        removed.push(clip.ordinal);
        column.clips.delete(id);
      }
    }
    const added = [];
    for (const [id, embedding] of next) {
      if (column.clips.has(id)) continue;
      const clip = {
        embedding,
        norm: embedding instanceof Float32Array ? squaredNorm(embedding) : 0,
        ordinal: column.nextOrdinal++,
      };
      column.clips.set(id, clip);
      added.push(clip);
    }
    if (removed.length === 0 && added.length === 0) return false;
    const gone = new Set(removed);
    for (const slot of this.slots.values()) {
      if (!column.filled[slot]) continue;
      const base = slot * TOP_CLIPS;
      let refill = false;
      for (let i = 0; i < column.counts[slot]; i++) {
        if (gone.has(column.ordinals[base + i])) refill = true;
      }
      if (refill) {
        column.filled[slot] = 0;
        this._cool();
        continue;
      }
      for (const clip of added) this._insert(column, slot, this._sim(slot, clip), clip.ordinal);
      this._finish(column, slot, voice);
    }
    return true;
  }

  sync({ lines, voices }) {
    const scorable = (voices || []).filter(
      (voice) => Array.isArray(voice.clips) && voice.clips.length > 0
    );
    let changed = false;
    for (const [id, slot] of [...this.slots]) {
      if (lines.get(id) !== this.embeddings[slot]) {
        this._removeLine(id);
        changed = true;
      }
    }
    const keys = new Set(scorable.map((voice) => voice.key));
    for (const key of [...this.columns.keys()]) {
      if (!keys.has(key)) {
        this.columns.delete(key);
        changed = true;
      }
    }
    for (const voice of scorable) {
      let column = this.columns.get(voice.key);
      if (!column) {
        column = new Column(this.capacity);
        this.columns.set(voice.key, column);
        this._cool();
        changed = true;
      }
      column.voice = voice;
      if (this._syncColumn(column, voice)) changed = true;
    }
    const added = [];
    for (const [id, embedding] of lines) {
      if (!this.slots.has(id)) added.push(this._addLine(id, embedding));
    }
    if (added.length > 0) this._cool();
    const order = scorable.map((voice) => ({
      key: voice.key,
      profileId: voice.profileId,
      name: voice.name,
    }));
    const sameOrder =
      order.length === this.order.length &&
      order.every(
        (entry, index) =>
          entry.key === this.order[index].key &&
          entry.profileId === this.order[index].profileId &&
          entry.name === this.order[index].name
      );
    if (changed || added.length > 0 || !sameOrder) this.picks = new Map();
    this.order = order;
    return this;
  }

  score(id, key) {
    const slot = this.slots.get(id);
    const column = this.columns.get(key);
    if (slot === undefined || !column) return undefined;
    this._ensure(column, slot);
    return column.means[slot];
  }

  pick(id) {
    const cached = this.picks.get(id);
    if (cached) return cached;
    const slot = this.slots.get(id);
    if (slot === undefined) return undefined;
    let best = null;
    let runnerUp = null;
    for (const entry of this.order) {
      const column = this.columns.get(entry.key);
      this._ensure(column, slot);
      const pick = { ...entry, score: column.means[slot] };
      if (!best || pick.score > best.score) {
        runnerUp = best;
        best = pick;
      } else if (!runnerUp || pick.score > runnerUp.score) {
        runnerUp = pick;
      }
    }
    const result = {
      best,
      runnerUp,
      margin: best && runnerUp ? best.score - runnerUp.score : null,
    };
    this.picks.set(id, result);
    return result;
  }

  isWarm() {
    return this.warm;
  }

  warmStep(overDeadline) {
    if (this.warm) return true;
    const columns = [...this.columns.values()];
    while (this.warmCursor < this.nextSlot) {
      const slot = this.warmCursor;
      this.warmCursor += 1;
      if (this.embeddings[slot] == null) continue;
      for (const column of columns) this._ensure(column, slot);
      if (overDeadline()) return false;
    }
    this.warm = true;
    return true;
  }

  scores() {
    return { get: (id) => this.pick(id), has: (id) => this.slots.has(id) };
  }
}

function matrixVoices(voices) {
  return (voices || []).map((voice) => ({
    key: voice.key,
    profileId: voice.profileId,
    name: voice.name,
    fallback: voice.voice ?? voice.embedding ?? null,
    clips: (voice.clipEmbeddings || []).map((embedding, index) => ({
      id: voice.clipIds?.[index] ?? index,
      embedding,
    })),
  }));
}

module.exports = { ScoreMatrix, matrixVoices };
