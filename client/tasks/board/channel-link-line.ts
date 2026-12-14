import { formatRelative } from "../cards/format";
import type { ChannelLink } from "../../../shared/channel-links-rpc";

/** "forwarded 12 · last 5m ago · 2 waiting for the agent", or the link's problem. */
export function linkLine(link: ChannelLink, now: number): string {
  if (link.error) return link.error;
  if (!link.enabled) return "paused";
  const parts = [link.forwarded ? `forwarded ${link.forwarded}` : "nothing new yet"];
  if (link.lastForwardedAt) parts.push(`last ${formatRelative(now - link.lastForwardedAt, "en")}`);
  if (link.pending) parts.push(`${link.pending} waiting for the agent`);
  return parts.join(" · ");
}
