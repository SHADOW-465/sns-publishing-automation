// InDesign prints a slug under every page or spread: the file name and the print date and time
// ("88228-02 Cambia tu mente.indd 8-9   1/9/26 15:00"), often drawn twice on top of itself
// ("1/9/261/9/26 15:0015:00"). It is never book text.

const DATE = /\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}/g
const TIME = /\d{1,2}[:.]\d{2}(?:[:.]\d{2})?/g

export function isSlug(text: string): boolean {
  if (/\.(indd|indb|idml)\b/i.test(text)) return true
  const hasDate = new RegExp(DATE.source).test(text)
  const hasTime = new RegExp(/\d{1,2}:\d{2}/.source).test(text)
  if (!hasDate || !hasTime) return false
  // only dates, times and page-range numbers: nothing a reader would call a sentence
  const rest = text.replace(DATE, ' ').replace(TIME, ' ').replace(/[\d\s\-–/.,:]+/g, ' ').trim()
  return (rest.match(/\p{L}/gu) ?? []).length <= 3
}

/** A slug, or any line holding a full date or a clock time. A date is not part of a longer number: "979-8-88850-622-6" holds "9-8-8885" and is an ISBN. */
export const isPrintStamp = (t: string): boolean => isSlug(t) || /(?<![\d-])\d{1,2}[/-]\d{1,2}[/-]\d{4}(?![\d-])|\b\d{1,2}:\d{2}:\d{2}/.test(t)
