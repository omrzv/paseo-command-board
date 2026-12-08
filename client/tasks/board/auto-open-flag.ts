/** This fork: a waiting card opens when the board first draws. The upstream board tests draw boards with cards already waiting and nothing selected, so they turn it off. */
let openOnLoad = true;
export function openWaitingOnLoad(): boolean {
  return openOnLoad;
}
export function setOpenWaitingOnLoadForTests(on: boolean): void {
  openOnLoad = on;
}
