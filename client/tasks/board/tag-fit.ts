/**
 * How many tag chips fit in `width`, leaving room for the "more" button when
 * some do not. Widths are estimates from the names' lengths, a little wide, so
 * a chip never shows cut.
 */
export function tagsThatFit(names: readonly string[], width: number, charWidth = 6.9, extra = 40, more = 64): number {
  let used = 0;
  let fits = 0;
  for (const [index, name] of names.entries()) {
    used += name.length * charWidth + extra;
    if (used + (index < names.length - 1 ? more : 0) > width) break;
    fits = index + 1;
  }
  return fits;
}
