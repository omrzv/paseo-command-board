/** This fork: the details sidebar shows only while a card is selected (no board summary and filters on their own). */
let needCard = true;

export function detailsNeedCard(): boolean {
  return needCard;
}

/** Upstream tests expect the sidebar's summary with no card selected. */
export function setDetailsNeedCardForTests(value: boolean): void {
  needCard = value;
}

/** This fork: the card's header (summary, question) scrolls with its tabs, so a long one never pushes the actions off the panel. */
let headerScrolls = true;

export function detailsHeaderScrolls(): boolean {
  return headerScrolls;
}

export function setDetailsHeaderScrollsForTests(value: boolean): void {
  headerScrolls = value;
}

/** This fork: the details' summary is cut to ten words. */
let summaryWords = true;

export function summaryWordsOn(): boolean {
  return summaryWords;
}

export function setSummaryWordsForTests(value: boolean): void {
  summaryWords = value;
}
