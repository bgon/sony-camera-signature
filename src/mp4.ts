/**
 * ISO Base Media File Format (MP4/MOV) scanner.
 *
 * Only the boxes needed for Sony metadata are read:
 * - top-level `uuid` box carrying the C2PA manifest store,
 * - `moov`/`meta` containers,
 * - `meta/xml` and `meta/idat` payloads containing NonRealTimeMeta XML.
 *
 * Large `mdat`/`free` payloads are skipped without being loaded, which keeps
 * multi-hundred-megabyte MP4 files cheap to inspect in the browser.
 */

import { readFourCC, uuidToString, type JumbfIssue } from "./jumbf";
import type { ByteSource } from "./source";

/** Extended type of the ISO BMFF box holding a C2PA manifest store. */
export const C2PA_BMFF_UUID = "d8fec3d6-1b0e-483c-9297-5828877ec481";

const MP4_FIRST_BOX_TYPES = new Set(["ftyp", "moov", "mdat", "free", "wide", "skip"]);

const CONTAINER_TYPES = new Set([
  "moov",
  "udta",
  "meta",
  "trak",
  "mdia",
  "minf",
  "stbl",
  "dinf",
  "edts",
  "mvex",
  "moof",
  "traf",
  "mfra",
  "ilst",
]);

const MAX_CONTAINER_SIZE = 64 * 1024 * 1024;
const MAX_NESTING = 16;
const utf8 = new TextDecoder();

export type NonRealTimeMetaSource = "mp4-meta-xml" | "mp4-idat" | "c2pa-assertion";

export interface NonRealTimeMeta {
  source: NonRealTimeMetaSource;
  label: string;
  xml: string;
  offset?: number;
  lastUpdate?: string;
  creationDate?: string;
  duration?: string;
  targetMaterialUmid?: string;
  manufacturer?: string;
  modelName?: string;
  serialNo?: string;
  videoCodec?: string;
  captureFps?: string;
  formatFps?: string;
  pixel?: string;
  numOfVerticalLine?: string;
  audioChannels?: string;
}

export interface Mp4Box {
  type: string;
  /** Absolute file offset of the box header. */
  offset: number;
  /** Total box size including the header. */
  size: number;
  /** 8 for LBox, 16 for XLBox. */
  headerSize: number;
  /** Extended type for `uuid` boxes. */
  uuid?: string;
}

export interface Mp4C2paManifest {
  uuid: string;
  /** Absolute file offset of the embedded JUMBF box. */
  offset: number;
  /** JUMBF bytes starting at the `jumb` box. */
  bytes: Uint8Array;
  purpose?: string;
}

export interface Mp4ScanResult {
  isMp4: boolean;
  majorBrand?: string;
  topLevelBoxes: Mp4Box[];
  c2pa: Mp4C2paManifest[];
  nrtMeta: NonRealTimeMeta[];
  issues: JumbfIssue[];
}

/** Cheap header check used before committing to MP4 parsing. */
export function looksLikeMp4(bytes: Uint8Array): boolean {
  return bytes.length >= 8 && MP4_FIRST_BOX_TYPES.has(readFourCC(bytes, 4));
}

/** Scans an MP4/MOV source for C2PA manifests and NonRealTimeMeta XML. */
export async function scanMp4(source: ByteSource): Promise<Mp4ScanResult> {
  const issues: JumbfIssue[] = [];
  const topLevelBoxes: Mp4Box[] = [];
  const c2pa: Mp4C2paManifest[] = [];
  const nrtMeta: NonRealTimeMeta[] = [];
  let majorBrand: string | undefined;

  const head = await source.read(0, 12);
  if (!looksLikeMp4(head)) {
    return {
      isMp4: false,
      topLevelBoxes,
      c2pa,
      nrtMeta,
      issues: [
        {
          severity: "error",
          message: "Not an ISO BMFF/MP4 file (missing an ftyp/moov/mdat box).",
          offset: 0,
        },
      ],
    };
  }

  let offset = 0;
  while (offset + 8 <= source.size) {
    const header = await source.read(offset, 32);
    const box = parseBoxHeader(header, offset, source.size, issues);
    if (!box) break;

    topLevelBoxes.push(box);
    if (box.size <= 0) break;

    if (box.type === "ftyp") {
      const bytes = await source.read(box.offset, Math.min(box.size, 64));
      if (bytes.length >= box.headerSize + 4) {
        majorBrand = readFourCC(bytes, box.headerSize).trim() || undefined;
      }
    } else if (box.type === "uuid" && box.uuid === C2PA_BMFF_UUID) {
      const bytes = await source.read(box.offset, box.size);
      const manifest = extractC2paManifest(bytes, box);
      if (manifest) {
        c2pa.push(manifest);
      } else {
        issues.push({
          severity: "warning",
          message: "C2PA uuid box found, but no JUMBF manifest could be located.",
          offset: box.offset,
        });
      }
    } else if (CONTAINER_TYPES.has(box.type)) {
      if (box.size > MAX_CONTAINER_SIZE) {
        issues.push({
          severity: "warning",
          message: `Skipping ${box.size}-byte ${box.type} box (larger than the container read limit).`,
          offset: box.offset,
        });
      } else {
        const bytes = await source.read(box.offset, box.size);
        if (bytes.length < box.size) {
          issues.push({
            severity: "warning",
            message: `Short read for ${box.type} box.`,
            offset: box.offset,
          });
        }
        scanContainer(bytes, box, issues, c2pa, nrtMeta, 0);
      }
    }

    offset = box.offset + box.size;
  }

  return { isMp4: true, majorBrand, topLevelBoxes, c2pa, nrtMeta, issues };
}

function scanContainer(
  bytes: Uint8Array,
  container: Mp4Box,
  issues: JumbfIssue[],
  c2pa: Mp4C2paManifest[],
  nrtMeta: NonRealTimeMeta[],
  depth: number,
): void {
  if (depth > MAX_NESTING) {
    issues.push({
      severity: "warning",
      message: `Maximum MP4 container nesting depth reached inside ${container.type}.`,
      offset: container.offset,
    });
    return;
  }

  const end = container.size;
  // `meta` is a FullBox: four version/flags bytes precede its children.
  let offset = container.headerSize + (container.type === "meta" ? 4 : 0);

  while (offset + 8 <= end) {
    const header = bytes.subarray(offset, Math.min(offset + 32, end));
    const child = parseBoxHeader(
      header,
      container.offset + offset,
      container.offset + end,
      issues,
    );
    if (!child) break;

    const childStart = offset;
    const childEnd = offset + child.size;
    const childBytes = bytes.subarray(childStart, Math.min(childEnd, end));

    if (child.type === "uuid" && child.uuid === C2PA_BMFF_UUID) {
      const manifest = extractC2paManifest(childBytes, child);
      if (manifest) {
        c2pa.push(manifest);
      } else {
        issues.push({
          severity: "warning",
          message: "C2PA uuid box found inside a container, but no JUMBF manifest could be located.",
          offset: child.offset,
        });
      }
    } else if (CONTAINER_TYPES.has(child.type)) {
      if (child.size > MAX_CONTAINER_SIZE) {
        issues.push({
          severity: "warning",
          message: `Skipping ${child.size}-byte ${child.type} box (larger than the container read limit).`,
          offset: child.offset,
        });
      } else {
        scanContainer(childBytes, child, issues, c2pa, nrtMeta, depth + 1);
      }
    } else if (child.type === "xml ") {
      addNonRealTimeMeta(
        childBytes.subarray(child.headerSize),
        "mp4-meta-xml",
        "MP4 meta/xml",
        child.offset + child.headerSize,
        nrtMeta,
      );
    } else if (child.type === "idat") {
      addNonRealTimeMeta(
        childBytes.subarray(child.headerSize),
        "mp4-idat",
        "MP4 meta/idat",
        child.offset + child.headerSize,
        nrtMeta,
      );
    }

    if (child.size <= 0) break;
    offset = childEnd;
  }
}

function addNonRealTimeMeta(
  payload: Uint8Array,
  source: NonRealTimeMetaSource,
  label: string,
  offset: number,
  nrtMeta: NonRealTimeMeta[],
): void {
  const text = utf8.decode(payload);
  const root = text.indexOf("<NonRealTimeMeta");
  if (root < 0) return;

  const declaration = text.lastIndexOf("<?xml", root);
  const start = declaration >= 0 ? declaration : root;
  const closeTag = "</NonRealTimeMeta>";
  const close = text.indexOf(closeTag, root);
  const end = close >= 0 ? close + closeTag.length : text.length;
  const xml = text.slice(start, end);

  if (!xml.includes("<NonRealTimeMeta")) return;
  if (nrtMeta.some((entry) => entry.xml === xml)) return;

  nrtMeta.push(summarizeNonRealTimeMeta(xml, source, label, offset));
}

/** Extracts useful attributes from a NonRealTimeMeta XML document. */
export function summarizeNonRealTimeMeta(
  xml: string,
  source: NonRealTimeMetaSource,
  label: string,
  offset?: number,
): NonRealTimeMeta {
  const attr = (tag: string, name: string): string | undefined => {
    const match = new RegExp(`<${tag}\\b[^>]*\\b${name}="([^"]*)"`).exec(xml);
    return match?.[1];
  };

  return {
    source,
    label,
    xml,
    offset,
    lastUpdate: attr("NonRealTimeMeta", "lastUpdate"),
    creationDate: attr("CreationDate", "value"),
    duration: attr("Duration", "value"),
    targetMaterialUmid: attr("TargetMaterial", "umidRef"),
    manufacturer: attr("Device", "manufacturer"),
    modelName: attr("Device", "modelName"),
    serialNo: attr("Device", "serialNo"),
    videoCodec: attr("VideoFrame", "videoCodec"),
    captureFps: attr("VideoFrame", "captureFps"),
    formatFps: attr("VideoFrame", "formatFps"),
    pixel: attr("VideoLayout", "pixel"),
    numOfVerticalLine: attr("VideoLayout", "numOfVerticalLine"),
    audioChannels: attr("AudioFormat", "numOfChannel"),
  };
}

function extractC2paManifest(
  boxBytes: Uint8Array,
  box: Mp4Box,
): Mp4C2paManifest | undefined {
  const payloadStart = box.headerSize + 16; // size + type + extended type
  if (boxBytes.length < payloadStart + 8) return undefined;

  const payload = boxBytes.subarray(payloadStart);
  const jumbfStart = findJumbfStart(payload);
  if (jumbfStart < 0) return undefined;

  const declaredSize = declaredBoxSize(payload, jumbfStart);
  const end =
    declaredSize > 0
      ? Math.min(jumbfStart + declaredSize, payload.length)
      : payload.length;

  return {
    uuid: box.uuid ?? C2PA_BMFF_UUID,
    offset: box.offset + payloadStart + jumbfStart,
    bytes: payload.subarray(jumbfStart, end),
    purpose: readPurpose(payload),
  };
}

/**
 * Finds the first complete `jumb` box in a C2PA uuid payload. The wrapper is
 * `version + "manifest" + padding` followed by the JUMBF stream, but scanning
 * for a valid box header keeps this tolerant of wrapper variations.
 */
function findJumbfStart(payload: Uint8Array): number {
  for (let offset = 0; offset + 8 <= payload.length; offset += 1) {
    if (
      payload[offset + 4] !== 0x6a || // j
      payload[offset + 5] !== 0x75 || // u
      payload[offset + 6] !== 0x6d || // m
      payload[offset + 7] !== 0x62 // b
    ) {
      continue;
    }

    const sizeWord = readU32(payload, offset);
    let headerSize = 8;
    let size = sizeWord;

    if (sizeWord === 1) {
      if (offset + 16 > payload.length) continue;
      size = readU64(payload, offset + 8);
      headerSize = 16;
    } else if (sizeWord === 0) {
      size = payload.length - offset;
    }

    if (size >= headerSize + 8 && offset + size <= payload.length) {
      return offset;
    }
  }

  return -1;
}

function declaredBoxSize(bytes: Uint8Array, offset: number): number {
  const sizeWord = readU32(bytes, offset);
  if (sizeWord === 1) return readU64(bytes, offset + 8);
  if (sizeWord === 0) return bytes.length - offset;
  return sizeWord;
}

function readPurpose(payload: Uint8Array): string | undefined {
  const text = utf8.decode(payload.subarray(0, Math.min(payload.length, 64)));
  return text.includes("manifest") ? "manifest" : undefined;
}

function parseBoxHeader(
  header: Uint8Array,
  absoluteOffset: number,
  endOffset: number,
  issues: JumbfIssue[],
): Mp4Box | null {
  if (header.length < 8) {
    issues.push({
      severity: "warning",
      message: "MP4 box header is truncated.",
      offset: absoluteOffset,
    });
    return null;
  }

  const sizeWord = readU32(header, 0);
  let size = sizeWord;
  let headerSize = 8;

  if (sizeWord === 1) {
    if (header.length < 16) {
      issues.push({
        severity: "warning",
        message: "MP4 XLBox header is truncated.",
        offset: absoluteOffset,
      });
      return null;
    }
    size = readU64(header, 8);
    headerSize = 16;
  } else if (sizeWord === 0) {
    size = endOffset - absoluteOffset;
  }

  if (size < headerSize || !Number.isFinite(size)) {
    issues.push({
      severity: "error",
      message: `Invalid MP4 box size ${size}.`,
      offset: absoluteOffset,
    });
    return null;
  }

  if (absoluteOffset + size > endOffset) {
    issues.push({
      severity: "warning",
      message: `MP4 box declares ${size} bytes but only ${endOffset - absoluteOffset} are available; clamping.`,
      offset: absoluteOffset,
    });
    size = endOffset - absoluteOffset;
  }

  const type = readFourCC(header, 4);
  const box: Mp4Box = { type, offset: absoluteOffset, size, headerSize };

  if (type === "uuid") {
    if (size < headerSize + 16) {
      issues.push({
        severity: "warning",
        message: "MP4 uuid box is too short to contain an extended type.",
        offset: absoluteOffset,
      });
    } else if (header.length >= headerSize + 16) {
      box.uuid = uuidToString(header, headerSize);
    } else {
      issues.push({
        severity: "warning",
        message: "MP4 uuid extended type is truncated.",
        offset: absoluteOffset,
      });
    }
  }

  return box;
}

function readU32(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] << 24) |
      (bytes[offset + 1] << 16) |
      (bytes[offset + 2] << 8) |
      bytes[offset + 3]) >>>
    0
  );
}

function readU64(bytes: Uint8Array, offset: number): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const value = view.getBigUint64(offset, false);
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) return Number.MAX_SAFE_INTEGER;
  return Number(value);
}
