/**
 * JUMBF (ISO/IEC 19566-5) box parser.
 *
 * This module is free of DOM and Node.js APIs so that it can be used from the
 * browser app, from tests, or from a future command-line tool.
 *
 * The parser is deliberately structural: it reads box headers (LBox/TBox,
 * including XLBox), walks superboxes recursively, and decodes the well-known
 * payload types used by C2PA and Sony's Camera Authenticity Solution.
 */

export type FourCC = string;
export type IssueSeverity = "warning" | "error";

export interface JumbfIssue {
  severity: IssueSeverity;
  message: string;
  offset?: number;
}

export interface JumbfToggles {
  raw: number;
  /** Bit 0: the box can be requested by its label. */
  requestable: boolean;
  /** Bit 1: a null-terminated label follows the toggles byte. */
  labelPresent: boolean;
  /** Bit 2: a 32-bit identifier follows the label. */
  idPresent: boolean;
  /** Bit 3: a 32-byte hash/signature follows the label/identifier. */
  hashPresent: boolean;
  /** Bit 4: the description contains private data. */
  private: boolean;
  /** Bits 5-7, reserved for future use. */
  reserved: number;
}

export interface JumbfDescription {
  /** Canonical UUID string of the description box type. */
  uuid: string;
  uuidBytes: Uint8Array;
  /** Friendly name for the UUID, or its printable four-character code. */
  typeName: string;
  label?: string;
  toggles: JumbfToggles;
  id?: number;
  hash?: Uint8Array;
  /** Any bytes after the label/id/hash fields (C2PA private fields, salts, ...). */
  privateData?: Uint8Array;
}

export interface UuidPayload {
  /** Canonical UUID string stored in the first 16 payload bytes. */
  uuid: string;
  uuidBytes: Uint8Array;
  /** Sony short code (SPSG, SISG, EPKY, SPCT, SOSI, SODA, SPAD...). */
  name?: string;
  /** Human readable description for the Sony short code. */
  description?: string;
  /** Payload bytes after the 16-byte UUID. */
  body: Uint8Array;
  /** Nested JUMBF boxes when the body starts with a `jumb` box (e.g. SOSI). */
  jumbf?: JumbfBox[];
}

export type JumbfPayload =
  | { kind: "json"; value: unknown; text: string }
  | { kind: "text"; value: string }
  | { kind: "uuid"; value: UuidPayload }
  | { kind: "binary"; value: Uint8Array };

export interface JumbfBox {
  /** Raw four-character box type, e.g. `jumb`, `json`, `uuid`. */
  type: FourCC;
  /** Friendly name, e.g. `c2pa`, `SAUT`, `JSON`, `UUID`. */
  typeName: string;
  /** Offset of the box header relative to the parsed buffer. */
  offset: number;
  /** Total box size including the box header. */
  size: number;
  /** Size of the box header (8 for LBox, 16 for XLBox). */
  headerSize: number;
  label: string;
  description?: JumbfDescription;
  /** Child boxes of a `jumb` superbox, excluding the leading `jumd`. */
  children: JumbfBox[];
  payload?: JumbfPayload;
  payloadOffset: number;
  payloadLength: number;
  /** Zero padding found after the last child of a superbox. */
  paddingBytes: number;
  /** Raw bytes of this box (LBox/TBox + payload) from its parsed buffer. */
  raw?: Uint8Array;
  /** Type of the first payload-bearing child (`json`, `uuid`, `jumb`, ...). */
  contentType?: string;
  /** Internal marker used while walking zero-filled padding. */
  isPadding?: boolean;
}

export interface JumbfParseResult {
  boxes: JumbfBox[];
  issues: JumbfIssue[];
}

const MAX_DEPTH = 64;

const utf8 = new TextDecoder();

/* -------------------------------------------------------------------------- */
/* Type maps                                                                  */
/* -------------------------------------------------------------------------- */

/**
 * Description box UUIDs. C2PA uses the ISO/IEC 14496-12 reserved UUID suffix;
 * Sony uses a shared `7afe-11eb-830a-cc308011e074` suffix with a four-character
 * type prefix.
 */
const UUID_NAMES: Record<string, string> = {
  // C2PA / JPEG XT
  "63327061-0011-0010-8000-00aa00389b71": "c2pa",
  "63326d61-0011-0010-8000-00aa00389b71": "c2ma",
  "63326173-0011-0010-8000-00aa00389b71": "c2as",
  "6332636c-0011-0010-8000-00aa00389b71": "c2cl",
  "63326373-0011-0010-8000-00aa00389b71": "c2cs",
  "63626f72-0011-0010-8000-00aa00389b71": "cbor",
  "75756964-0011-0010-8000-00aa00389b71": "uuid",
  "40cb0c32-bb8a-489d-a70b-2ad6f47f4369": "bfdb",

  // Sony signature tree
  "53415554-7afe-11eb-830a-cc308011e074": "SAUT",
  "53415344-7afe-11eb-830a-cc308011e074": "SASD",
  "40555054-7afe-11eb-830a-cc308011e074": "@UPT",
  "404e5254-7afe-11eb-830a-cc308011e074": "@NRT",
  "53534946-7afe-11eb-830a-cc308011e074": "SSIF",
  "53534744-7afe-11eb-830a-cc308011e074": "SSGD",
  "53534947-7afe-11eb-830a-cc308011e074": "SSIG",

  // Sony certificate tree
  "53434946-7afe-11eb-830a-cc308011e074": "SCIF",
  "53435444-7afe-11eb-830a-cc308011e074": "SCTD",
  "53544344-7afe-11eb-830a-cc308011e074": "STCD",
  "53435254-7afe-11eb-830a-cc308011e074": "SCRT",
  "53505643-7afe-11eb-830a-cc308011e074": "SPVC",

  // Sony instance signature tree
  "53534154-7afe-11eb-830a-cc308011e074": "SSAT",
  "49535347-7afe-11eb-830a-cc308011e074": "ISSG",
  "49534946-7afe-11eb-830a-cc308011e074": "ISIF",
  "49534744-7afe-11eb-830a-cc308011e074": "ISGD",
  "49534947-7afe-11eb-830a-cc308011e074": "ISIG",
};

const BOX_TYPE_NAMES: Record<string, string> = {
  jumb: "JUMBF superbox",
  jumd: "JUMBF description",
  json: "JSON",
  "xml ": "XML",
  uuid: "UUID",
  cbor: "CBOR",
  bidb: "Binary data",
  bfdb: "Binary file description",
  free: "Free space",
  skip: "Skip",
};

/** Types embedded in Sony UUID payloads (the first four UUID bytes). */
const SONY_UUID_TYPES: Record<string, { name: string; description: string }> = {
  SPSG: { name: "SPSG", description: "Sony public signature" },
  SISG: { name: "SISG", description: "Sony instance signature" },
  EPKY: { name: "EPKY", description: "Encrypted public key" },
  SPCT: { name: "SPCT", description: "Signed private certificate" },
  SOSI: { name: "SOSI", description: "Sony original signature" },
  SODA: { name: "SODA", description: "Sony original data" },
  SPAD: { name: "SPAD", description: "Sony padding" },
};

/* -------------------------------------------------------------------------- */
/* Public helpers                                                             */
/* -------------------------------------------------------------------------- */

/** Parses a standalone JUMBF stream (one or more top-level boxes). */
export function parseJumbf(bytes: Uint8Array): JumbfParseResult {
  const issues: JumbfIssue[] = [];
  const ctx: ParseContext = {
    bytes,
    view: new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength),
    issues,
  };
  const boxes: JumbfBox[] = [];
  let offset = 0;

  while (offset < bytes.length) {
    if (offset + 8 > bytes.length) {
      if (!isAllZero(bytes, offset, bytes.length)) {
        issues.push({
          severity: "warning",
          message: `Trailing ${bytes.length - offset} byte(s) are too short to form a box.`,
          offset,
        });
      }
      break;
    }

    // A zero-filled run at the top level is padding, not a real box.
    if (ctx.view.getUint32(offset) === 0 && readFourCC(bytes, offset + 4) === "\0\0\0\0") {
      let next = offset;
      while (next < bytes.length && bytes[next] === 0) next += 1;
      if (!isAllZero(bytes, next, bytes.length)) {
        issues.push({
          severity: "warning",
          message: `Skipped ${next - offset} zero byte(s) between boxes.`,
          offset,
        });
      }
      offset = next;
      continue;
    }

    const box = parseBox(ctx, offset, bytes.length, 0);
    if (!box) break;

    if (box.isPadding || box.type === "free" || box.type === "skip") {
      offset = box.offset + box.size;
      continue;
    }

    boxes.push(box);
    if (box.size <= 0) break;
    offset = box.offset + box.size;
  }

  return { boxes, issues };
}

/** Recursively yields a box, its children, and JUMBF nested in UUID payloads. */
export function* walkBoxes(boxes: Iterable<JumbfBox>): Generator<JumbfBox> {
  for (const box of boxes) {
    yield box;

    if (box.children.length > 0) {
      yield* walkBoxes(box.children);
    }

    if (box.payload?.kind === "uuid" && box.payload.value.jumbf?.length) {
      yield* walkBoxes(box.payload.value.jumbf);
    }
  }
}

export function findBoxesByLabel(boxes: Iterable<JumbfBox>, label: string): JumbfBox[] {
  const found: JumbfBox[] = [];
  for (const box of walkBoxes(boxes)) {
    if (box.label === label) found.push(box);
  }
  return found;
}

export function findBoxByLabel(boxes: Iterable<JumbfBox>, label: string): JumbfBox | undefined {
  for (const box of walkBoxes(boxes)) {
    if (box.label === label) return box;
  }
  return undefined;
}

/** Returns the first JSON payload found in the box or one of its descendants. */
export function getJsonPayload(box: JumbfBox | undefined): Record<string, unknown> | undefined {
  if (!box) return undefined;
  for (const candidate of walkBoxes([box])) {
    if (candidate.payload?.kind === "json" && isRecord(candidate.payload.value)) {
      return candidate.payload.value;
    }
  }
  return undefined;
}

/** Returns the first text/XML payload found in the box or one of its descendants. */
export function getTextPayload(box: JumbfBox | undefined): string | undefined {
  if (!box) return undefined;
  for (const candidate of walkBoxes([box])) {
    if (candidate.payload?.kind === "text") {
      return candidate.payload.value;
    }
  }
  return undefined;
}

/** Returns every UUID payload found in the box or one of its descendants. */
export function getUuidPayloads(box: JumbfBox | undefined): UuidPayload[] {
  if (!box) return [];
  const payloads: UuidPayload[] = [];
  for (const candidate of walkBoxes([box])) {
    if (candidate.payload?.kind === "uuid") {
      payloads.push(candidate.payload.value);
    }
  }
  return payloads;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isAllZero(bytes: Uint8Array, start = 0, end = bytes.length): boolean {
  for (let i = start; i < end; i += 1) {
    if (bytes[i] !== 0) return false;
  }
  return true;
}

export function describeToggles(toggles: JumbfToggles): string[] {
  const flags: string[] = [];
  if (toggles.requestable) flags.push("requestable");
  if (toggles.labelPresent) flags.push("label");
  if (toggles.idPresent) flags.push("id");
  if (toggles.hashPresent) flags.push("hash");
  if (toggles.private) flags.push("private");
  if (toggles.reserved !== 0) flags.push(`reserved(0x${toggles.reserved.toString(16)})`);
  return flags;
}

export function uuidToString(bytes: Uint8Array, offset = 0): string {
  const hex = Array.from(bytes.subarray(offset, offset + 16), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20, 32),
  ].join("-");
}

export function readFourCC(bytes: Uint8Array, offset: number): FourCC {
  return String.fromCharCode(
    bytes[offset] ?? 0,
    bytes[offset + 1] ?? 0,
    bytes[offset + 2] ?? 0,
    bytes[offset + 3] ?? 0,
  );
}

/** Escapes non-printable characters so a four-character code is safe to show. */
export function printableFourCC(code: FourCC): string {
  return Array.from(code, (char) => {
    const value = char.charCodeAt(0);
    return value >= 0x20 && value <= 0x7e
      ? char
      : `\\x${value.toString(16).padStart(2, "0")}`;
  }).join("");
}

/* -------------------------------------------------------------------------- */
/* Internals                                                                  */
/* -------------------------------------------------------------------------- */

interface ParseContext {
  bytes: Uint8Array;
  view: DataView;
  issues: JumbfIssue[];
}

function parseBox(
  ctx: ParseContext,
  offset: number,
  end: number,
  depth: number,
): JumbfBox | null {
  if (offset + 8 > end) return null;

  const sizeWord = ctx.view.getUint32(offset);
  let size = sizeWord;
  let headerSize = 8;
  const type = readFourCC(ctx.bytes, offset + 4);

  if (sizeWord === 1) {
    if (offset + 16 > end) {
      ctx.issues.push({
        severity: "error",
        message: "XLBox header is truncated.",
        offset,
      });
      return null;
    }
    size = readU64(ctx.view, offset + 8);
    headerSize = 16;
  } else if (sizeWord === 0) {
    // Per ISO/IEC 14496-12, a zero size means "extends to the end".
    size = end - offset;
  }

  if (size < headerSize || !Number.isFinite(size)) {
    ctx.issues.push({
      severity: "error",
      message: `Invalid box size ${size} for '${printableFourCC(type)}'.`,
      offset,
    });
    return null;
  }

  if (offset + size > end) {
    ctx.issues.push({
      severity: "warning",
      message: `Box '${printableFourCC(type)}' declares ${size} bytes but only ${end - offset} are available; clamping.`,
      offset,
    });
    size = end - offset;
  }

  const box: JumbfBox = {
    type,
    typeName: BOX_TYPE_NAMES[type] ?? printableFourCC(type),
    offset,
    size,
    headerSize,
    label: "",
    children: [],
    payloadOffset: offset + headerSize,
    payloadLength: size - headerSize,
    paddingBytes: 0,
    raw: ctx.bytes.subarray(offset, offset + size),
  };

  if (type === "jumd") {
    box.description = parseDescription(ctx, box);
    box.label = box.description.label ?? "";
    box.typeName = "JUMBF description";
    return box;
  }

  if (type === "jumb") {
    if (depth >= MAX_DEPTH) {
      ctx.issues.push({
        severity: "warning",
        message: "Maximum JUMBF nesting depth reached.",
        offset,
      });
      return box;
    }
    parseSuperbox(ctx, box, depth);
    return box;
  }

  box.payload = decodePayload(ctx, box);
  return box;
}

function parseSuperbox(ctx: ParseContext, box: JumbfBox, depth: number): void {
  const end = box.offset + box.size;
  let offset = box.payloadOffset;
  let firstChild = true;

  while (offset + 8 <= end) {
    // Padding at the end of a superbox is common. Stop at a zero-filled run.
    if (ctx.view.getUint32(offset) === 0 && readFourCC(ctx.bytes, offset + 4) === "\0\0\0\0") {
      let next = offset;
      while (next < end && ctx.bytes[next] === 0) next += 1;
      box.paddingBytes += next - offset;
      if (!isAllZero(ctx.bytes, next, end)) {
        ctx.issues.push({
          severity: "warning",
          message: `Skipped ${next - offset} zero byte(s) inside superbox.`,
          offset,
        });
      }
      // The zero run terminates the superbox's content. Mark the offset as
      // consumed so the post-loop padding accounting does not count it twice.
      offset = end;
      break;
    }

    const child = parseBox(ctx, offset, end, depth + 1);
    if (!child) break;

    if (child.isPadding) {
      box.paddingBytes += child.size;
      offset += child.size;
      continue;
    }

    if (child.type === "free" || child.type === "skip") {
      box.paddingBytes += child.size;
      offset += child.size;
      continue;
    }

    if (firstChild) {
      firstChild = false;
      if (child.type === "jumd") {
        box.description = child.description;
        box.label = child.description?.label ?? "";
        box.typeName = child.description?.typeName ?? "jumb";
      } else {
        ctx.issues.push({
          severity: "warning",
          message: `Superbox at offset ${box.offset} does not start with a jumd description box.`,
          offset,
        });
        box.children.push(child);
      }
    } else {
      box.children.push(child);
    }

    if (child.size <= 0) break;
    offset += child.size;
  }

  if (offset < end) {
    const remaining = end - offset;
    if (isAllZero(ctx.bytes, offset, end)) {
      box.paddingBytes += remaining;
    } else if (remaining >= 8) {
      ctx.issues.push({
        severity: "warning",
        message: `${remaining} byte(s) remain at the end of a superbox and could not be parsed as a box.`,
        offset,
      });
    }
  }

  if (box.children.length > 0) {
    const child = box.children[0];
    box.contentType = child.type.trim() === "" ? child.typeName : child.type;
  }
}

function parseDescription(ctx: ParseContext, box: JumbfBox): JumbfDescription {
  const start = box.payloadOffset;
  const end = box.payloadOffset + box.payloadLength;

  if (start + 17 > end) {
    ctx.issues.push({
      severity: "error",
      message: "JUMBF description box is too short.",
      offset: box.offset,
    });
    return {
      uuid: "",
      uuidBytes: new Uint8Array(0),
      typeName: "unknown",
      toggles: emptyToggles(),
    };
  }

  const uuidBytes = ctx.bytes.slice(start, start + 16);
  const toggles = parseToggles(ctx.bytes[start + 16]);
  let offset = start + 17;
  let label: string | undefined;

  if (toggles.labelPresent) {
    const nul = ctx.bytes.indexOf(0, offset);
    if (nul < 0 || nul >= end) {
      label = utf8.decode(ctx.bytes.subarray(offset, end));
      offset = end;
      ctx.issues.push({
        severity: "warning",
        message: "JUMBF description label is not null-terminated.",
        offset: box.offset,
      });
    } else {
      label = utf8.decode(ctx.bytes.subarray(offset, nul));
      offset = nul + 1;
    }
  }

  let id: number | undefined;
  if (toggles.idPresent) {
    if (offset + 4 <= end) {
      id = ctx.view.getUint32(offset);
      offset += 4;
    } else {
      ctx.issues.push({
        severity: "warning",
        message: "JUMBF description advertises an ID but the box is too short.",
        offset: box.offset,
      });
    }
  }

  let hash: Uint8Array | undefined;
  if (toggles.hashPresent) {
    if (offset + 32 <= end) {
      hash = ctx.bytes.slice(offset, offset + 32);
      offset += 32;
    } else {
      ctx.issues.push({
        severity: "warning",
        message: "JUMBF description advertises a hash but the box is too short.",
        offset: box.offset,
      });
    }
  }

  const privateData = offset < end ? ctx.bytes.slice(offset, end) : undefined;

  return {
    uuid: uuidToString(uuidBytes),
    uuidBytes,
    typeName: nameForUuid(uuidBytes),
    label: label && label.length > 0 ? label : undefined,
    toggles,
    id,
    hash,
    privateData,
  };
}

function parseToggles(raw: number): JumbfToggles {
  return {
    raw,
    requestable: (raw & 0x01) !== 0,
    labelPresent: (raw & 0x02) !== 0,
    idPresent: (raw & 0x04) !== 0,
    hashPresent: (raw & 0x08) !== 0,
    private: (raw & 0x10) !== 0,
    reserved: raw & 0xe0,
  };
}

function emptyToggles(): JumbfToggles {
  return {
    raw: 0,
    requestable: false,
    labelPresent: false,
    idPresent: false,
    hashPresent: false,
    private: false,
    reserved: 0,
  };
}

function decodePayload(ctx: ParseContext, box: JumbfBox): JumbfPayload {
  const bytes = ctx.bytes.subarray(box.payloadOffset, box.payloadOffset + box.payloadLength);

  switch (box.type) {
    case "json": {
      const text = utf8.decode(bytes);
      try {
        return { kind: "json", value: JSON.parse(text), text };
      } catch {
        ctx.issues.push({
          severity: "warning",
          message: "Payload declared as JSON could not be parsed as JSON.",
          offset: box.offset,
        });
        return { kind: "text", value: text };
      }
    }

    case "xml ":
      return { kind: "text", value: utf8.decode(bytes) };

    case "uuid": {
      if (bytes.length < 16) {
        ctx.issues.push({
          severity: "warning",
          message: "UUID payload is shorter than 16 bytes.",
          offset: box.offset,
        });
        return { kind: "binary", value: bytes };
      }

      const uuidBytes = bytes.slice(0, 16);
      const body = bytes.subarray(16);
      const sonyType = SONY_UUID_TYPES[readFourCC(uuidBytes, 0)];
      const payload: UuidPayload = {
        uuid: uuidToString(uuidBytes),
        uuidBytes,
        name: sonyType?.name,
        description: sonyType?.description,
        body,
      };

      const nested = tryParseNestedJumbf(body, box.payloadOffset + 16, ctx.issues);
      if (nested) payload.jumbf = nested;

      return { kind: "uuid", value: payload };
    }

    default:
      return { kind: "binary", value: bytes };
  }
}

/**
 * Detects a nested JUMBF stream inside a UUID payload body (Sony uses this for
 * `SOSI`). The first box must be a `jumb` superbox, otherwise the body is
 * treated as opaque bytes.
 */
function tryParseNestedJumbf(
  body: Uint8Array,
  baseOffset: number,
  issues: JumbfIssue[],
): JumbfBox[] | undefined {
  if (body.length < 8) return undefined;

  const view = new DataView(body.buffer, body.byteOffset, body.byteLength);
  let size = view.getUint32(0);
  let headerSize = 8;

  if (size === 1) {
    if (body.length < 16) return undefined;
    size = readU64(view, 8);
    headerSize = 16;
  }

  const type = readFourCC(body, 4);
  if (type !== "jumb" || size < headerSize || size > body.length) {
    return undefined;
  }

  const result = parseJumbf(body);
  for (const issue of result.issues) {
    if (issue.offset !== undefined) issue.offset += baseOffset;
  }
  issues.push(...result.issues);
  return result.boxes;
}

function nameForUuid(uuidBytes: Uint8Array): string {
  const full = uuidToString(uuidBytes).toLowerCase();
  const known = UUID_NAMES[full];
  if (known) return known;

  const code = readFourCC(uuidBytes, 0);
  if (isPrintableFourCC(code)) return code;
  return full.slice(0, 8);
}

function isPrintableFourCC(code: FourCC): boolean {
  return Array.from(code).every((char) => {
    const value = char.charCodeAt(0);
    return value >= 0x20 && value <= 0x7e;
  });
}

function readU64(view: DataView, offset: number): number {
  const value = view.getBigUint64(offset, false);
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) return Number.MAX_SAFE_INTEGER;
  return Number(value);
}
