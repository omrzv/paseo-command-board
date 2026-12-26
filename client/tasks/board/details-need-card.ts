/** This fork: the details sidebar shows only while a card is selected (no board summary and filters on their own). */
let needCard = true;

export function detailsNeedCard(): boolean {
  return needCard;
}

/** Upstream tests expect the sidebar's summary with no card selected. */
export function setDetailsNeedCardForTests(value: boolean): void {
  needCard = value;
}
