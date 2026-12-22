// The one helper that puts text into the page: text is always set with textContent,
// never as markup (SD4).

export function el(doc: Document, tag: string, className?: string, text?: string): HTMLElement {
  const node = doc.createElement(tag);
  if (className !== undefined) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

const KNOWN_QUALITIES = new Set([
  'poor',
  'common',
  'uncommon',
  'rare',
  'epic',
  'legendary',
  'artifact',
]);

/** The quality name when it is a known one, else "common" (plain colour). */
export function safeQuality(quality: string | undefined): string {
  return quality !== undefined && KNOWN_QUALITIES.has(quality) ? quality : 'common';
}
