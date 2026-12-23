/** The attached files' lines for the agent: where each was saved, or that it could not be fetched. */
export function slackFilesText(files: ReadonlyArray<{ name: string; type: string; size: number; path: string | null }>, error: string | null): string {
  if (!files.length) return "";
  const size = (bytes: number) => (bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);
  const lines = files.map((file) => (file.path ? `- ${file.path} (${[file.type, file.size ? size(file.size) : ""].filter(Boolean).join(", ")})` : `- ${file.name}: not downloaded, open it from the Slack link`));
  return `Files attached to the Slack message, saved on this machine:\n${lines.join("\n")}${error ? `\n(${error})` : ""}`;
}

