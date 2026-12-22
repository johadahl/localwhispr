const segmenter = new Intl.Segmenter(undefined, { granularity: "word" });

function countWords(text) {
  let count = 0;
  for (const part of segmenter.segment(String(text ?? ""))) {
    if (part.isWordLike) count += 1;
  }
  return count;
}

module.exports = { countWords };
