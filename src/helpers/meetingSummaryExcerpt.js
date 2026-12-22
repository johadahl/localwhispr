const HEADING = /^ {0,3}#{1,6}(?:\s|$)/;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const HORIZONTAL_RULE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const TABLE_SEPARATOR = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)+\|?\s*$/;
const BLOCKQUOTE = /^\s*(?:>\s?)+/;
const QUOTED_HEADING = /^ {0,3}#{1,6}(?:\s+|$)/;
const HARD_BREAK = /((?:^|[^\\])(?:\\\\)*)\\\s*$/;
const LIST_MARKER = /^\s*(?:[-*+]|\d{1,9}[.)])(?:\s+|$)/;
const TASK_BOX = /^\[[ xX]\](?:\s+|$)/;
const PLACEHOLDER_BASE = 0xe000;
const PLACEHOLDER_LIMIT = 0x1900;
const PLACEHOLDER = /[\uE000-\uF8FF]/g;
const HTML_TAG =
  /<\/?(?:a|abbr|b|blockquote|br|code|del|details|div|em|font|h[1-6]|hr|i|img|ins|kbd|li|mark|ol|p|pre|s|small|span|strike|strong|sub|summary|sup|table|tbody|td|th|thead|tr|u|ul)(?:\s[^<>]*)?\/?>/gi;
const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", nbsp: " " };

function firstSectionLines(markdown) {
  const preamble = [];
  const section = [];
  let inSection = false;
  let level = 0;
  let fence = null;
  for (const line of String(markdown).split(/\r\n?|\n/)) {
    if (fence) {
      const close = line.match(FENCE);
      if (
        close &&
        close[1][0] === fence[0] &&
        close[1].length >= fence.length &&
        !line.slice(close[0].length).trim()
      ) {
        fence = null;
      }
      continue;
    }
    const open = line.match(FENCE);
    if (open) {
      fence = open[1];
      continue;
    }
    if (HEADING.test(line)) {
      const depth = line.trim().match(/^#+/)[0].length;
      if (inSection && (depth <= level || section.some((entry) => entry.trim()))) {
        return section;
      }
      inSection = true;
      level = depth;
      section.length = 0;
      continue;
    }
    (inSection ? section : preamble).push(line);
  }
  return inSection ? section : preamble;
}

function withoutTables(lines) {
  const dropped = new Set();
  lines.forEach((line, index) => {
    if (!TABLE_SEPARATOR.test(line) || !lines[index - 1]?.includes("|")) return;
    dropped.add(index - 1);
    for (let row = index; row < lines.length && lines[row].includes("|"); row++) {
      dropped.add(row);
    }
  });
  return dropped.size ? lines.filter((_, index) => !dropped.has(index)) : lines;
}

function isDropped(line) {
  const trimmed = line.trim();
  return (
    !trimmed || trimmed.startsWith("|") || HORIZONTAL_RULE.test(line) || TABLE_SEPARATOR.test(line)
  );
}

function stripBlockMarkers(line) {
  return line
    .replace(BLOCKQUOTE, "")
    .replace(QUOTED_HEADING, "")
    .replace(LIST_MARKER, "")
    .replace(TASK_BOX, "")
    .replace(HARD_BREAK, "$1");
}

function stripInline(text) {
  const kept = [];
  const literal = new Set();
  const keep = (value) => {
    if (kept.length >= PLACEHOLDER_LIMIT) return value;
    kept.push(value);
    return String.fromCharCode(PLACEHOLDER_BASE + kept.length - 1);
  };
  const keepLiteral = (char) => {
    if (kept.length >= PLACEHOLDER_LIMIT) return "";
    literal.add(kept.length);
    return keep(char);
  };
  const plain = text
    .replace(PLACEHOLDER, keepLiteral)
    .replace(/<!--.*?-->/g, "")
    .replace(/\\([!-/:-@[-`{-~])/g, (_, char) => keep(char))
    .replace(/(`+)(.+?)\1(?!`)/g, (_, _ticks, code) => keep(code.trim()))
    .replace(/`+/g, "")
    .replace(/!\[[^\]]*\]\((?:[^()]|\([^()]*\))*\)/g, "")
    .replace(/\[@([^\]]*)\]\(mention:[^)]*\)/g, "$1")
    .replace(/\[([^\]]*)\]\((?:[^()]|\([^()]*\))*\)/g, "$1")
    .replace(/<([A-Za-z][A-Za-z0-9+.-]{1,31}:[^\s<>]*)>/g, "$1")
    .replace(/<([^\s<>@]+@[^\s<>]+)>/g, "$1")
    .replace(/<br\s*\/?>/gi, " ")
    .replace(HTML_TAG, "")
    .replace(/\*\*(?=\S)(.+?)(?<=\S)\*\*/g, "$1")
    .replace(/(^|[^\w])__(?=\S)(.+?)(?<=\S)__(?!\w)/g, "$1$2")
    .replace(/~~(?=\S)(.+?)(?<=\S)~~/g, "$1")
    .replace(/(^|[^\w*])\*(?=[^\s*])(.+?)(?<=[^\s*])\*(?![\w*])/g, "$1$2")
    .replace(/(^|[^\w])_(?=[^\s_])(.+?)(?<=[^\s_])_(?!\w)/g, "$1$2")
    .replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (_, name) => ENTITIES[name]);
  const expand = (value) =>
    value.replace(PLACEHOLDER, (char) => {
      const index = char.charCodeAt(0) - PLACEHOLDER_BASE;
      const stored = kept[index];
      if (stored === undefined) return char;
      return literal.has(index) ? stored : expand(stored);
    });
  return expand(plain);
}

function cutAtWord(text, maxChars) {
  if (text.length <= maxChars) return text;
  let cut = text.slice(0, maxChars);
  if (!/\s/.test(text[maxChars])) {
    const lastSpace = cut.search(/\s\S*$/);
    if (lastSpace > 0) cut = cut.slice(0, lastSpace);
  }
  cut = cut.replace(/[\s,;:—–-]+$/, "");
  return `${cut || text.slice(0, maxChars)}…`;
}

function summaryExcerpt(markdown, maxChars = 300) {
  if (typeof markdown !== "string" || !markdown.trim()) return null;
  let text = "";
  for (const line of withoutTables(firstSectionLines(markdown))) {
    if (isDropped(line)) continue;
    const piece = stripInline(stripBlockMarkers(line)).replace(/\s+/g, " ").trim();
    if (!piece) continue;
    text = text ? `${text} ${piece}` : piece;
    if (text.length > maxChars) break;
  }
  if (!text) return null;
  return cutAtWord(text, maxChars);
}

module.exports = { summaryExcerpt };
