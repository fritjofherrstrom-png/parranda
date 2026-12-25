/**
 * The language a local name can be read aloud in, when its script belongs to
 * one language only. Empty for everything else: Han characters alone may be
 * Chinese or Japanese, and an unknown language is said as unknown, not as the
 * page's own.
 */
const SCRIPTS = [
  [/[\p{Script=Hiragana}\p{Script=Katakana}]/u, 'ja'],
  [/\p{Script=Hangul}/u, 'ko'],
  [/\p{Script=Greek}/u, 'el'],
  [/\p{Script=Thai}/u, 'th'],
];

export function localScriptLang(name) {
  return SCRIPTS.find(([script]) => script.test(String(name ?? '')))?.[1] ?? '';
}
