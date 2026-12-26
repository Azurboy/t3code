// Adapted from stablyai/orca at e87029ecaf77 (MIT, see LICENSE).
// Match a name first, then a bot’s purpose or a group’s members.
// Case- and accent-insensitive substring or word-prefix matching, with no typo tolerance:
// in a filter that hides everything else, a near-miss reads as a wrong result.

export type BotSearchRange = { start: number; end: number };

/** Text folded for matching, with each folded unit's source span; null spans mean the same offsets. */
export type FoldedBotSearchText = {
  folded: string;
  starts: readonly number[] | null;
  ends: readonly number[] | null;
};

// ASCII including whitespace folds by plain lowercasing with no change in length.
const PLAIN_ASCII = /^[\r\n\t -~]*$/;
const COMBINING_MARK = /\p{M}/u;
// Marks people leave out or swap: accents, Arabic and Hebrew points, Devanagari nasal signs (माँ, मां).
// An Indic or Thai vowel sign is \p{M} too, but it spells the word: मेल is mail, माल is goods.
const OPTIONAL_MARKS =
  /(?=[\p{Diacritic}\p{Script=Inherited}\p{Script=Arabic}\p{Script=Hebrew}\u0901\u0902])\p{M}/gu;
// Unspaced scripts can start a match anywhere and break adjacent words, as in 代码Review.
const UNSPACED = String.raw`[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}ーｰﾞﾟ]`;
const STARTS_UNSPACED = new RegExp(`^${UNSPACED}`, "u");
const WORD = new RegExp(String.raw`(?:(?!${UNSPACED})[\p{L}\p{M}\p{N}])+`, "gu");
const ASCII_WORD = /[a-z0-9]+/g;
const WHITESPACE = /\s+/u;

function startsUnspacedBotSearchWord(text: string): boolean {
  return STARTS_UNSPACED.test(text);
}

function foldCluster(cluster: string): string {
  // Per code point, so no letter's case depends on its neighbours; final sigma folds as sigma.
  return cluster.normalize("NFD").replace(OPTIONAL_MARKS, "").toLowerCase().replace(/ς/g, "σ");
}

/** Folds case and accents one character (with its combining marks) at a time, keeping where each came from. */
function foldBotSearchText(text: string): FoldedBotSearchText {
  if (PLAIN_ASCII.test(text)) {
    return { folded: text.toLowerCase(), starts: null, ends: null };
  }
  let folded = "";
  const starts: number[] = [];
  const ends: number[] = [];
  let index = 0;
  while (index < text.length) {
    const codePoint = text.codePointAt(index)!;
    let end = index + (codePoint > 0xffff ? 2 : 1);
    while (end < text.length) {
      const next = text.codePointAt(end)!;
      if (next < 128 || !COMBINING_MARK.test(String.fromCodePoint(next))) {
        break;
      }
      end += next > 0xffff ? 2 : 1;
    }
    const cluster = text.slice(index, end);
    const chunk =
      codePoint < 128 && end === index + 1 ? cluster.toLowerCase() : foldCluster(cluster);
    for (let unit = 0; unit < chunk.length; unit += 1) {
      starts.push(index);
      ends.push(end);
    }
    folded += chunk;
    index = end;
  }
  return { folded, starts, ends };
}

function sourceRange(text: FoldedBotSearchText, start: number, end: number): BotSearchRange {
  if (!text.starts || !text.ends) {
    return { start, end };
  }
  return { start: text.starts[start]!, end: text.ends[end - 1]! };
}

/** A query folded once per keystroke: the whole phrase and its words. */
export type BotSearchQuery = { phrase: string; tokens: { token: string; unspaced: boolean }[] };

/** Null for a query with nothing to match. */
export function parseBotSearchQuery(query: string): BotSearchQuery | null {
  const phrase = foldBotSearchText(query.trim()).folded;
  if (!phrase) {
    return null;
  }
  const tokens = phrase
    .split(WHITESPACE)
    .filter(Boolean)
    .map((token) => ({
      token,
      unspaced: startsUnspacedBotSearchWord(token),
    }));
  return { phrase, tokens };
}

export type IndexedText = FoldedBotSearchText & { wordStarts: number[] };

export function indexText(text: string): IndexedText {
  const folded = foldBotSearchText(text);
  const wordStarts: number[] = [];
  const pattern = folded.starts ? WORD : ASCII_WORD;
  for (let match = pattern.exec(folded.folded); match; match = pattern.exec(folded.folded)) {
    wordStarts.push(match.index);
  }
  return { ...folded, wordStarts };
}

export function matchIndexed(text: IndexedText, query: BotSearchQuery): BotSearchRange[] | null {
  const at = text.folded.indexOf(query.phrase);
  if (at !== -1) {
    return [sourceRange(text, at, at + query.phrase.length)];
  }
  if (query.tokens.length < 2) {
    return null;
  }
  // Every word of the query starts a word of the text, in any order: "rev eng" finds "Eng - Reviewer".
  const ranges: BotSearchRange[] = [];
  for (const { token, unspaced } of query.tokens) {
    const start = unspaced
      ? text.folded.indexOf(token)
      : text.wordStarts.find((wordStart) => text.folded.startsWith(token, wordStart));
    if (start === undefined || start < 0) {
      return null;
    }
    ranges.push(sourceRange(text, start, start + token.length));
  }
  return mergeBotSearchRanges(ranges);
}

/** Sorted, with overlapping or touching ranges joined, for marking. */
function mergeBotSearchRanges(ranges: readonly BotSearchRange[]): BotSearchRange[] {
  const sorted = [...ranges].sort((left, right) => left.start - right.start);
  const merged: BotSearchRange[] = [];
  for (const range of sorted) {
    const last = merged.at(-1);
    if (last && range.start <= last.end) {
      last.end = Math.max(last.end, range.end);
    } else {
      merged.push({ ...range });
    }
  }
  return merged;
}
