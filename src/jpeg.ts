/**
 * Minimal JPEG marker scanner focused on APP11/JUMBF extraction.
 *
 * Sony's C2PA bundle is stored in APP11 (`FFEB`) marker segments that begin
 * with the "JP" signature, a 16-bit box instance number and a 32-bit packet
 * sequence number. Large JUMBF boxes are fragmented across several APP11
 * segments; every fragment repeats the fragmented box's header followed by the
 * next chunk of data.
 */

import type { JumbfIssue } from "./jumbf";

export interface JpegInfo {
  isJpeg: boolean;
  width?: number;
  height?: number;
  /** EXIF Orientation tag (1..8) when an APP1 Exif segment is present. */
  orientation?: number;
  markerCount: number;
}

export interface App11Segment {
  /** Offset of the `FFEB` marker in the file. */
  markerOffset: number;
  /** Offset of the APP11 payload (the byte after the 16-bit length). */
  payloadOffset: number;
  /** Payload length in bytes. */
  payloadLength: number;
  /** JUMBF box instance number, when the payload starts with "JP". */
  instance?: number;
  /** JUMBF packet sequence number, when the payload starts with "JP". */
  sequence?: number;
  isJumbf: boolean;
  /** Offset where the JUMBF box bytes begin (after the 8-byte "JP" header). */
  dataOffset: number;
}

export interface JumbfFragmentGroup {
  instance: number;
  fragments: App11Segment[];
  /** Reassembled JUMBF bytes with repeated fragment headers removed. */
  bytes: Uint8Array;
  /** Box size declared by the first fragment's box header. */
  declaredSize?: number;
  issues: JumbfIssue[];
}

export interface JpegScanResult {
  info: JpegInfo;
  app11: App11Segment[];
  groups: JumbfFragmentGroup[];
  issues: JumbfIssue[];
}

const APP11_MARKER = 0xeb;
const SOS_MARKER = 0xda;
const EOI_MARKER = 0xd9;

/** Scans a JPEG file for APP11 JUMBF segments and reassembles fragments. */
export function scanJpeg(bytes: Uint8Array): JpegScanResult {
  const issues: JumbfIssue[] = [];
  const info: JpegInfo = { isJpeg: false, markerCount: 0 };
  const app11: App11Segment[] = [];

  if (bytes.length < 2 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    issues.push({
      severity: "error",
      message: "Not a JPEG file: the SOI marker (FF D8) is missing.",
      offset: 0,
    });
    return { info, app11, groups: [], issues };
  }

  info.isJpeg = true;
  let offset = 2;

  while (offset < bytes.length) {
    if (bytes[offset] !== 0xff) {
      issues.push({
        severity: "error",
        message: "Expected a JPEG marker but found a non-FF byte.",
        offset,
      });
      break;
    }

    // JPEG permits any number of 0xFF fill bytes before the marker code.
    let markerOffset = offset;
    let codeOffset = offset + 1;
    while (codeOffset < bytes.length && bytes[codeOffset] === 0xff) {
      markerOffset += 1;
      codeOffset += 1;
    }
    if (codeOffset >= bytes.length) break;

    const marker = bytes[codeOffset];

    if (marker === EOI_MARKER) break;
    if (marker === SOS_MARKER) break; // Metadata segments precede the scan data.

    // Markers without a length field.
    if (marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset = codeOffset + 1;
      continue;
    }

    if (codeOffset + 2 >= bytes.length) {
      issues.push({
        severity: "warning",
        message: "JPEG marker length is truncated.",
        offset: markerOffset,
      });
      break;
    }

    const length = (bytes[codeOffset + 1] << 8) | bytes[codeOffset + 2];
    if (length < 2) {
      issues.push({
        severity: "error",
        message: `Invalid JPEG segment length ${length}.`,
        offset: markerOffset,
      });
      break;
    }

    const segmentEnd = codeOffset + 1 + length;
    if (segmentEnd > bytes.length) {
      issues.push({
        severity: "warning",
        message: "JPEG segment extends beyond the end of the file.",
        offset: markerOffset,
      });
      break;
    }

    info.markerCount += 1;

    if (isStartOfFrame(marker) && length >= 7) {
      info.height = (bytes[codeOffset + 4] << 8) | bytes[codeOffset + 5];
      info.width = (bytes[codeOffset + 6] << 8) | bytes[codeOffset + 7];
    }

    if (marker === 0xe1 && length >= 8) {
      const orientation = parseExifOrientation(
        bytes,
        codeOffset + 3,
        length - 2,
      );
      if (orientation !== undefined) info.orientation = orientation;
    }

    if (marker === APP11_MARKER) {
      const payloadOffset = codeOffset + 3;
      const payloadLength = length - 2;
      const segment: App11Segment = {
        markerOffset,
        payloadOffset,
        payloadLength,
        isJumbf: false,
        dataOffset: payloadOffset,
      };

      if (
        payloadLength >= 8 &&
        bytes[payloadOffset] === 0x4a && // J
        bytes[payloadOffset + 1] === 0x50 // P
      ) {
        segment.isJumbf = true;
        segment.instance =
          (bytes[payloadOffset + 2] << 8) | bytes[payloadOffset + 3];
        segment.sequence = readU32(bytes, payloadOffset + 4);
        segment.dataOffset = payloadOffset + 8;
      }

      app11.push(segment);
    }

    offset = segmentEnd;
  }

  return {
    info,
    app11,
    groups: groupFragments(bytes, app11),
    issues,
  };
}

/** Groups APP11 JUMBF fragments by instance and reassembles each stream. */
function groupFragments(
  fileBytes: Uint8Array,
  segments: App11Segment[],
): JumbfFragmentGroup[] {
  const byInstance = new Map<number, App11Segment[]>();

  for (const segment of segments) {
    if (!segment.isJumbf || segment.instance === undefined) continue;
    const existing = byInstance.get(segment.instance);
    if (existing) existing.push(segment);
    else byInstance.set(segment.instance, [segment]);
  }

  const groups: JumbfFragmentGroup[] = [];

  for (const [instance, fragments] of byInstance) {
    fragments.sort((a, b) => (a.sequence ?? 0) - (b.sequence ?? 0));

    const groupIssues: JumbfIssue[] = [];
    const first = fragments[0];
    const firstData = dataOf(fileBytes, first);

    let headerSize = 8;
    let declaredSize: number | undefined;

    if (firstData.length >= 8) {
      const view = new DataView(
        firstData.buffer,
        firstData.byteOffset,
        firstData.byteLength,
      );
      const sizeWord = view.getUint32(0);
      if (sizeWord === 1) {
        headerSize = 16;
        if (firstData.length >= 16) {
          declaredSize = readU64(view, 8);
        }
      } else if (sizeWord > 0) {
        declaredSize = sizeWord;
      }
    } else {
      groupIssues.push({
        severity: "warning",
        message: "First JUMBF fragment is too short to contain a box header.",
        offset: first.markerOffset,
      });
    }

    const chunks: Uint8Array[] = [];

    fragments.forEach((fragment, index) => {
      const data = dataOf(fileBytes, fragment);
      if (index === 0) {
        chunks.push(data);
        return;
      }

      const repeatsHeader =
        headerSize > 0 &&
        data.length >= headerSize &&
        firstData.length >= headerSize &&
        equalBytes(data.subarray(0, headerSize), firstData.subarray(0, headerSize));

      chunks.push(repeatsHeader ? data.subarray(headerSize) : data);
    });

    const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
    const bytes = new Uint8Array(total);
    let writeOffset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, writeOffset);
      writeOffset += chunk.length;
    }

    if (declaredSize !== undefined && declaredSize !== bytes.length) {
      groupIssues.push({
        severity: "warning",
        message: `Reassembled ${bytes.length} byte(s), but the box header declares ${declaredSize}.`,
        offset: first.markerOffset,
      });
    }

    groups.push({ instance, fragments, bytes, declaredSize, issues: groupIssues });
  }

  return groups;
}

function parseExifOrientation(
  bytes: Uint8Array,
  offset: number,
  length: number,
): number | undefined {
  if (
    length < 14 ||
    bytes[offset] !== 0x45 ||
    bytes[offset + 1] !== 0x78 ||
    bytes[offset + 2] !== 0x69 ||
    bytes[offset + 3] !== 0x66 ||
    bytes[offset + 4] !== 0 ||
    bytes[offset + 5] !== 0
  ) {
    return undefined;
  }

  const tiffStart = offset + 6;
  const littleEndian =
    bytes[tiffStart] === 0x49 && bytes[tiffStart + 1] === 0x49;
  const bigEndian =
    bytes[tiffStart] === 0x4d && bytes[tiffStart + 1] === 0x4d;
  if (!littleEndian && !bigEndian) return undefined;

  const end = offset + length;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint16(tiffStart + 2, littleEndian) !== 42) return undefined;
  const ifdOffset = view.getUint32(tiffStart + 4, littleEndian);
  const ifdStart = tiffStart + ifdOffset;
  if (ifdStart + 2 > end) return undefined;

  const entryCount = view.getUint16(ifdStart, littleEndian);
  for (let index = 0; index < entryCount; index += 1) {
    const entry = ifdStart + 2 + index * 12;
    if (entry + 12 > end) break;
    const tag = view.getUint16(entry, littleEndian);
    if (tag !== 0x0112) continue;
    const type = view.getUint16(entry + 2, littleEndian);
    const count = view.getUint32(entry + 4, littleEndian);
    if (type !== 3 || count < 1) return undefined;
    const orientation = view.getUint16(entry + 8, littleEndian);
    return orientation >= 1 && orientation <= 8 ? orientation : undefined;
  }
  return undefined;
}

function dataOf(bytes: Uint8Array, segment: App11Segment): Uint8Array {
  return bytes.subarray(segment.dataOffset, segment.payloadOffset + segment.payloadLength);
}

function isStartOfFrame(marker: number): boolean {
  return (
    marker >= 0xc0 &&
    marker <= 0xcf &&
    marker !== 0xc4 && // DHT
    marker !== 0xc8 && // JPG
    marker !== 0xcc // DAC
  );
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

function readU64(view: DataView, offset: number): number {
  const value = view.getBigUint64(offset, false);
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) return Number.MAX_SAFE_INTEGER;
  return Number(value);
}

function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}
