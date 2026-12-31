/** This fork: a tag's picture in the table by tag, picked by its name (first match), else by the name's letters. */
const BY_WORD: ReadonlyArray<readonly [RegExp, string]> = [
  [/talk|cfp|conference|speak/i, "Mic"],
  [/vuln|bug|exploit|fuzz/i, "Bug"],
  [/threat|intel|alert/i, "Radar"],
  [/asm\b|surface|scan/i, "ScanSearch"],
  [/vendor|spm\b|supplier/i, "ShieldCheck"],
  [/secur/i, "Shield"],
  [/brand|website|site/i, "Globe"],
  [/market|growth|post|blog/i, "Megaphone"],
  [/research|paper|\bai\b|lab/i, "FlaskConical"],
  [/drive|file|doc/i, "FolderOpen"],
  [/business|owner|sales|client/i, "Briefcase"],
  [/control|board|dash/i, "LayoutGrid"],
  [/personal|home|family/i, "House"],
  [/digest|news|mail/i, "Mail"],
  [/design/i, "Palette"],
];
const REST = ["Box", "Layers", "Compass", "Rocket", "Puzzle", "Star"] as const;

export function tagIcon(name: string | null | undefined): string {
  if (!name) return "Inbox";
  for (const [word, icon] of BY_WORD) if (word.test(name)) return icon;
  return REST[[...name].reduce((sum, letter) => sum + letter.charCodeAt(0), 0) % REST.length]!;
}
