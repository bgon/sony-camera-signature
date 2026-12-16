/** Small formatting helpers shared by the UI. */

export function formatBytes(value: number): string {
  if (!Number.isFinite(value) || value < 0) return "—";
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) {
    return `${(value / 1024).toFixed(value < 10 * 1024 ? 1 : 0)} KB`;
  }
  return `${(value / (1024 * 1024)).toFixed(2)} MB`;
}

export function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Classic offset / hex / ASCII dump, capped to avoid huge DOM nodes. */
export function hexDump(bytes: Uint8Array, maxBytes = 512): string {
  const length = Math.min(bytes.length, maxBytes);
  const lines: string[] = [];

  for (let offset = 0; offset < length; offset += 16) {
    const chunk = bytes.subarray(offset, Math.min(offset + 16, length));
    const hex = Array.from(chunk, (byte) => byte.toString(16).padStart(2, "0"))
      .join(" ")
      .padEnd(16 * 3 - 1, " ");
    const ascii = Array.from(chunk, (byte) =>
      byte >= 0x20 && byte <= 0x7e ? String.fromCharCode(byte) : ".",
    ).join("");
    lines.push(`${offset.toString(16).padStart(8, "0")}  ${hex}  |${ascii}|`);
  }

  if (bytes.length > maxBytes) {
    lines.push(`… ${formatBytes(bytes.length - maxBytes)} not shown`);
  }

  return lines.join("\n");
}

/** Truncates long identifiers in the middle so both ends stay recognisable. */
export function truncateMiddle(value: string, maxLength = 64): string {
  if (value.length <= maxLength) return value;
  const edge = Math.floor((maxLength - 1) / 2);
  return `${value.slice(0, edge)}…${value.slice(-edge)}`;
}

export function isProbablyZero(bytes: Uint8Array): boolean {
  for (let i = 0; i < bytes.length; i += 1) {
    if (bytes[i] !== 0) return false;
  }
  return true;
}
