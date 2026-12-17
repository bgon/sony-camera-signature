/**
 * Experimental parser for the Sony JPEG trailer carried in target area 8.
 *
 * The trailer starts with a small header and then contains 759 four-byte
 * records. 759 = 33 × 23. Each record has a 16-bit class word (almost always
 * 0x9d9a, 0x9d0c, or 0x0000) and a 16-bit payload word split into two 8-bit
 * channels. Version 3 trailers store payload before class; earlier trailers
 * store class before payload. The interpretation of the payload channels is
 * not yet fully confirmed; this module exposes the structure and an empirical
 * depth approximation.
 */

export const DEPTH_GRID_WIDTH = 33;
export const DEPTH_GRID_HEIGHT = 23;
export const DEPTH_CELL_COUNT = DEPTH_GRID_WIDTH * DEPTH_GRID_HEIGHT;

export interface DepthGridLayout {
  maxEdge: number;
  marginX: number;
  marginY: number;
  dotRadius: number;
}

export interface OrientedDimensions {
  width: number;
  height: number;
}

/** Returns the displayed dimensions after applying an EXIF orientation (1..8). */
export function orientedImageDimensions(
  width: number,
  height: number,
  orientation = 1,
): OrientedDimensions {
  const swap = orientation >= 5 && orientation <= 8;
  return swap ? { width: height, height: width } : { width, height };
}

/**
 * Calculates max square size and centered margins for the grid whose 33×23
 * intersections match the 759 trailer payload points. Landscape images use a
 * 32×22 grid; portrait images use the rotated 22×32 grid. Each intersection
 * dot has diameter 2/3 of maxEdge, and the layout leaves enough room so no
 * dot spills outside the plane dimensions. `minMargin` is the minimum
 * clearance outside the outer dot edges.
 */
export function calculateGridLayout(
  w: number,
  h: number,
  minMargin = 0,
): DepthGridLayout {
  const portrait = h > w;
  const cols = portrait ? DEPTH_GRID_HEIGHT - 1 : DEPTH_GRID_WIDTH - 1;
  const rows = portrait ? DEPTH_GRID_WIDTH - 1 : DEPTH_GRID_HEIGHT - 1;
  const availableWidth = w - minMargin * 2;
  const availableHeight = h - minMargin * 2;
  if (availableWidth <= 0 || availableHeight <= 0) {
    return { maxEdge: 0, marginX: w / 2, marginY: h / 2, dotRadius: 0 };
  }

  // Total span includes the grid squares plus one dot diameter (2 radii)
  // for the outer edges.
  const gridRatio = 0.95;
  const effectiveCols = cols + 2 / 3;
  const effectiveRows = rows + 2 / 3;
  const maxEdge = Math.floor(
    Math.min(
      (availableWidth / effectiveCols) * gridRatio,
      (availableHeight / effectiveRows) * gridRatio,
    ),
  );
  const dotRadius = maxEdge / 3;
  const totalGridWidth = maxEdge * cols;
  const totalGridHeight = maxEdge * rows;

  return {
    maxEdge,
    marginX: (w - totalGridWidth) / 2,
    marginY: (h - totalGridHeight) / 2,
    dotRadius,
  };
}

export interface ApproximateDepthDot {
  row: number;
  column: number;
  x: number;
  y: number;
  rgb: [number, number, number];
}

/**
 * Projects the visible approximate depth cells onto the grid intersections for
 * an image of `width` × `height` pixels after applying the EXIF orientation.
 */
export function approximateDepthGridDots(
  approximation: TrailerDepthApproximation,
  width: number,
  height: number,
  minMargin = 0,
  orientation = 1,
): ApproximateDepthDot[] {
  const oriented = orientDepthApproximation(approximation, orientation);
  const layout = calculateGridLayout(width, height, minMargin);
  const dots: ApproximateDepthDot[] = [];
  for (let row = 0; row < oriented.gridHeight; row += 1) {
    for (let column = 0; column < oriented.gridWidth; column += 1) {
      const index = row * oriented.gridWidth + column;
      if (oriented.visible[index] === 0) continue;
      dots.push({
        row,
        column,
        x: layout.marginX + column * layout.maxEdge,
        y: layout.marginY + row * layout.maxEdge,
        rgb: depthValueToRgb(oriented.values[index]),
      });
    }
  }
  return dots;
}

/**
 * Non-zero class words share the high byte 0x9d; the low byte varies
 * (0x9a, 0x0c, 0x1c, 0x0f, 0x43, ...). Zero is the empty/invalid class.
 */
function isDepthClass(code: number): boolean {
  return code === 0 || (code >>> 8) === 0x9d;
}

export interface DepthCell {
  index: number;
  row: number;
  column: number;
  /** Class word of the 4-byte record. */
  code: number;
  /** Payload word of the 4-byte record. */
  payload: number;
  /** High byte of the payload word. */
  high: number;
  /** Low byte of the payload word. */
  low: number;
}

export interface DepthClassCount {
  code: number;
  count: number;
}

export interface DepthColorStop {
  offset: number;
  rgb: [number, number, number];
}

/** Turbo colormap Color scale */
export const DEPTH_COLOR_STOPS: DepthColorStop[] = [
  { offset: 0.0, rgb: [122, 4, 3] },
  { offset: 0.125, rgb: [245, 105, 24] },
  { offset: 0.25, rgb: [251, 185, 56] },
  { offset: 0.375, rgb: [201, 239, 52] },
  { offset: 0.5, rgb: [116, 254, 93] },
  { offset: 0.625, rgb: [27, 229, 181] },
  { offset: 0.75, rgb: [53, 171, 248] },
  { offset: 0.875, rgb: [70, 98, 216] },
  { offset: 1.0, rgb: [48, 18, 59] },
];


export type DepthRecordOrder = "class-payload" | "payload-class";

export interface DepthTrailerAnalysis {
  /** Byte offset of the first 33×23 record. */
  gridStart: number;
  /** Word order within each 4-byte record (format version dependent). */
  recordOrder: DepthRecordOrder;
  headerLength: number;
  gridWidth: number;
  gridHeight: number;
  cellCount: number;
  cells: DepthCell[];
  classCounts: DepthClassCount[];
  /** First four bytes of the trailer, formatted as hex. */
  magic?: string;
  /** Length of the non-zero prefix of the trailer, including the header. */
  nonzeroLength: number;
  /** Start of any data after the 33×23 grid. */
  trailingDataStart: number;
  /** Non-zero bytes after the 33×23 grid, if any. */
  trailingDataLength: number;
}

/**
 * Locates and parses the 33×23 grid. Returns `undefined` when the trailer does
 * not contain the expected class pattern.
 */
export function analyzeDepthTrailer(
  bytes: Uint8Array,
): DepthTrailerAnalysis | undefined {
  if (bytes.length < DEPTH_CELL_COUNT * 4 + 2) return undefined;

  // Format version 3 stores [payload word][class word]; earlier trailers store
  // [class word][payload word]. The version is the little-endian u16 at 0x0c.
  const formatVersion = (bytes[12] ?? 0) | ((bytes[13] ?? 0) << 8);
  const payloadFirst = formatVersion === 3;
  const recordOrder: DepthRecordOrder = payloadFirst
    ? "payload-class"
    : "class-payload";
  const codeOffset = payloadFirst ? 2 : 0;
  const payloadOffset = payloadFirst ? 0 : 2;

  const gridEndLimit = bytes.length - DEPTH_CELL_COUNT * 4;
  const minimumClassMatch = DEPTH_CELL_COUNT - 32;
  interface Candidate {
    gridStart: number;
    /** Cells with a non-zero payload; the real grid is almost fully populated. */
    nonzeroPayloads: number;
    /** Cells whose class word is either zero or 0x9d**. */
    validClasses: number;
    /** Cells whose class word is non-zero 0x9d**. */
    depthClasses: number;
    /** Tie-breaker: prefer a candidate whose first class is non-zero. */
    firstClassNonZero: boolean;
  }
  let best: Candidate | undefined;

  for (let gridStart = 0; gridStart <= gridEndLimit; gridStart += 2) {
    const firstCode = readU16(bytes, gridStart + codeOffset);
    // The first cell can be an empty 0x0000 class (some images, e.g. D, start
    // with several zero-class cells) or a 0x9d** class. Reject other values
    // such as header/payload words. Zero-filled padding is rejected below by
    // the non-zero payload density requirement.
    if (firstCode !== 0 && (firstCode >>> 8) !== 0x9d) continue;

    let nonzeroPayloads = 0;
    let validClasses = 0;
    let depthClasses = 0;
    for (let index = 0; index < DEPTH_CELL_COUNT; index += 1) {
      const offset = gridStart + index * 4;
      const code = readU16(bytes, offset + codeOffset);
      if (readU16(bytes, offset + payloadOffset) !== 0) nonzeroPayloads += 1;
      if (isDepthClass(code)) validClasses += 1;
      if (code !== 0) depthClasses += 1;
    }

    // A candidate is only plausible when almost every cell has both a valid
    // class word and a non-zero payload. Misaligned regions later in the
    // trailer can be payload-dense but fail the class test.
    if (
      nonzeroPayloads < minimumClassMatch ||
      validClasses < minimumClassMatch
    ) {
      continue;
    }

    // Prefer the highest class match. Ties between neighbouring alignments
    // are broken by payload density, then depth-class count; equal candidates
    // keep the earliest offset.
    const firstClassNonZero = firstCode !== 0;
    if (
      !best ||
      validClasses > best.validClasses ||
      (validClasses === best.validClasses &&
        (nonzeroPayloads > best.nonzeroPayloads ||
          (nonzeroPayloads === best.nonzeroPayloads &&
            (depthClasses > best.depthClasses ||
              (depthClasses === best.depthClasses &&
                firstClassNonZero &&
                !best.firstClassNonZero)))))
    ) {
      best = {
        gridStart,
        nonzeroPayloads,
        validClasses,
        depthClasses,
        firstClassNonZero,
      };
    }
  }

  if (!best) return undefined;

  const gridStart = best.gridStart;
  const cells: DepthCell[] = [];
  const counts = new Map<number, number>();

  for (let index = 0; index < DEPTH_CELL_COUNT; index += 1) {
    const offset = gridStart + index * 4;
    const code = readU16(bytes, offset + codeOffset);
    const payload = readU16(bytes, offset + payloadOffset);
    cells.push({
      index,
      row: Math.floor(index / DEPTH_GRID_WIDTH),
      column: index % DEPTH_GRID_WIDTH,
      code,
      payload,
      high: (payload >> 8) & 0xff,
      low: payload & 0xff,
    });
    counts.set(code, (counts.get(code) ?? 0) + 1);
  }

  const classCounts = [...counts.entries()]
    .map(([code, count]) => ({ code, count }))
    .sort((a, b) => b.count - a.count || a.code - b.code);

  let nonzeroLength = 0;
  for (let index = bytes.length - 1; index >= 0; index -= 1) {
    if (bytes[index] !== 0) {
      nonzeroLength = index + 1;
      break;
    }
  }

  const trailingDataStart = gridStart + DEPTH_CELL_COUNT * 4;

  return {
    gridStart,
    recordOrder,
    headerLength: gridStart,
    gridWidth: DEPTH_GRID_WIDTH,
    gridHeight: DEPTH_GRID_HEIGHT,
    cellCount: DEPTH_CELL_COUNT,
    cells,
    classCounts,
    magic: toHex(bytes.subarray(0, Math.min(4, bytes.length))),
    nonzeroLength,
    trailingDataStart,
    trailingDataLength: Math.max(0, nonzeroLength - trailingDataStart),
  };
}

/** Builds a portable graymap (PGM) from one of the payload byte channels. */
export function depthChannelToPgm(
  analysis: DepthTrailerAnalysis,
  channel: "high" | "low",
): Uint8Array {
  const header = new TextEncoder().encode(
    `P5\n${analysis.gridWidth} ${analysis.gridHeight}\n255\n`,
  );
  const pixels = new Uint8Array(analysis.cellCount);
  for (let index = 0; index < analysis.cells.length; index += 1) {
    pixels[index] = analysis.cells[index][channel];
  }
  const result = new Uint8Array(header.length + pixels.length);
  result.set(header, 0);
  result.set(pixels, header.length);
  return result;
}

/** Maps a normalized depth value (0..1) onto the color scale. */
export function depthValueToRgb(value: number): [number, number, number] {
  const clamped = Math.max(0, Math.min(1, value));

  for (let index = 0; index < DEPTH_COLOR_STOPS.length - 1; index += 1) {
    const left = DEPTH_COLOR_STOPS[index];
    const right = DEPTH_COLOR_STOPS[index + 1];
    if (clamped < left.offset || clamped > right.offset) continue;
    const span = right.offset - left.offset;
    const mix = span > 0 ? (clamped - left.offset) / span : 0;
    return [
      Math.round(left.rgb[0] + (right.rgb[0] - left.rgb[0]) * mix),
      Math.round(left.rgb[1] + (right.rgb[1] - left.rgb[1]) * mix),
      Math.round(left.rgb[2] + (right.rgb[2] - left.rgb[2]) * mix),
    ];
  }

  return DEPTH_COLOR_STOPS[DEPTH_COLOR_STOPS.length - 1].rgb;
}

/** Builds a colorized portable pixmap (PPM) using the target depth scale. */
export function depthChannelToPpm(
  analysis: DepthTrailerAnalysis,
  channel: "high" | "low",
): Uint8Array {
  const header = new TextEncoder().encode(
    `P6\n${analysis.gridWidth} ${analysis.gridHeight}\n255\n`,
  );
  const pixels = new Uint8Array(analysis.cellCount * 3);
  for (let index = 0; index < analysis.cells.length; index += 1) {
    const value = analysis.cells[index][channel] / 255;
    const [red, green, blue] = depthValueToRgb(value);
    pixels[index * 3] = red;
    pixels[index * 3 + 1] = green;
    pixels[index * 3 + 2] = blue;
  }
  const result = new Uint8Array(header.length + pixels.length);
  result.set(header, 0);
  result.set(pixels, header.length);
  return result;
}

/**
 * Calibration tables for the trailer-payload depth approximation.
 *
 * They were fitted only on the Camera Verify reports whose 3D detection
 * succeeded. The 16-bit payload word maps to the recorded 25-level depth plot
 * as an additive pair of byte tables: a per-high-byte base level plus
 * a per-low-byte offset, with two pure saturated bands (level 0 and level 24).
 */
const TRAILER_PURE_ZERO = new Set<number>([
  3, 4, 6, 7, 11, 13, 21, 23, 39, 44, 45, 49, 50, 54, 56, 58, 63, 69, 82, 84,
  85, 90, 94, 100, 103, 105, 106, 125, 126, 127, 131, 137, 140, 142, 156,
  158, 159, 161, 164, 166, 167, 172, 176, 177, 178, 185, 187, 189, 190, 192,
  193, 196, 199, 204, 205, 208, 213, 221, 223, 228, 234, 240, 241, 243,
]);

const TRAILER_PURE_FAR = new Set<number>([
  2, 5, 8, 9, 18, 19, 25, 28, 30, 31, 32, 35, 37, 38, 60, 64, 66, 70, 71, 72,
  80, 93, 110, 119, 124, 135, 136, 143, 168, 170, 171, 174, 194, 195, 200,
  201, 212, 214, 218, 224, 232, 235, 237, 238, 239, 245, 248, 249, 250,
]);

const TRAILER_HIGH_BYTE_BASE: Record<number, number> = {
  0: 9.327,
  1: 3.619,
  157: 1.16,
  251: 23.546,
  252: 23.444,
  253: 23.064,
  254: 20.727,
  255: 15.119,
};

const TRAILER_LOW_BYTE_OFFSET: readonly number[] = [
  2.566, 2.543, -1.221, 0.775, 1.641, -2.051, 1.013, 1.531, -2.019, -0.789,
  0, 0.975, 0.506, 0.641, 0, 0, 0, 1.584, -2.48, -3.102, -0.212, 1.641,
  -0.302, 2.656, 0.481, 0, 0.539, 0, -0.744, 0.231, -1.795, -1.066, -2.019,
  0.899, -0.543, -2.085, 0.389, -0.789, -1.221, 1.646, 0.162, 0.208, -0.109,
  -0.297, 0.248, 0.978, 0.506, 0.801, 0, 2.647, 1.844, -0.572, 0.684, 0, 0,
  0.413, 0.413, -1.206, 1.446, -0.416, -1.221, 0, 0.196, 1.149, -2.068,
  0.641, 0, 0.714, -0.056, 0, -2.051, -1.727, -1.066, 0.077, 0.413, 0, 0.413,
  0.635, 0.343, -0.262, -2.085, 0, 2.63, -0.366, 0.662, 0.413, -1.165,
  0.395, -1.206, -0.058, 1.424, -0.32, -0.071, -2.019, 0.975, 0.74, 0.801,
  -0.843, 0.421, -1.083, 0.537, 0.325, 0.413, 1.536, 0.525, 0.756, 2.509,
  -0.562, 0.413, -0.502, -1.04, 0, 0, 0.481, 0.506, 0.413, 0, 0.839, 0,
  -1.066, 0.506, 0, 0, -0.087, -2.019, 1.594, 1.446, 0.652, 0.159, -0.317,
  0, 0, 0, 0.413, -1.57, -0.325, -1.318, 2.67, 0, -1.641, 0, -0.109, 0,
  -1.066, 0, 0.413, -0.297, 0, 0.801, 0, -0.109, 0.506, 0, 0.481, -1.065, 0,
  0.612, 2.322, 1.619, 1.657, 0.312, 0.641, -0.109, -0.828, 1.657, -0.13,
  1.633, 0.657, -2.362, 0.78, -3.081, -1.927, 1.335, 0, -1.04, 0, 1.653,
  0.657, 0.612, -0.302, -0.109, 0, 0, 0.506, 0, 0.581, 0, 0.652, 0, 1.521,
  1.653, -0.311, 1.646, 2.64, -3.058, -1.44, 1.162, 0.801, 0, 2.653, -1.092,
  -1.562, 0.732, 0, 1.8, 2.649, 0, 0.069, 2.468, -1.018, 0.519, 0.432,
  -3.058, 2.656, -1.221, 0.839, 0.231, 0, -1.927, -0.109, 0.839, 1.478,
  0.684, 2.009, -2.09, 0.839, 0.852, -0.114, 1.662, 0, 0, -0.114, -1.711,
  -1.279, 1.648, -2.019, 0.413, -2.315, -2.019, -1.092, 2.561, 0.641,
  -0.109, 0.513, -0.892, -1.972, 0.159, -0.708, -3.075, -2.939, -2.932,
  -3.089, -3.058, -3.043, -3.05, -3.089,
];

const TRAILER_DEPTH_LEVELS = 24;
const TRAILER_FALLBACK_LEVEL = 12;

export interface TrailerDepthApproximation {
  /** Byte offset where the correctly ordered 759-cell grid starts. */
  gridStart: number;
  gridWidth: number;
  gridHeight: number;
  /** Approximate normalized depth per cell (0 = near, 1 = far). */
  values: Float32Array;
  /**
   * 1 for cells whose class word is 0x0000 (shown in the final depth plot),
   * 0 for all other class words, which should be rendered transparent.
   */
  visible: Uint8Array;
}

/**
 * Rotates / mirrors the depth grid according to the EXIF orientation (1..8)
 * of the displayed image so it lines up with portrait or landscape previews.
 */
export function orientDepthApproximation(
  approximation: TrailerDepthApproximation,
  orientation = 1,
): TrailerDepthApproximation {
  if (orientation < 2 || orientation > 8) return approximation;

  const rawWidth = approximation.gridWidth;
  const rawHeight = approximation.gridHeight;
  const swap = orientation >= 5 && orientation <= 8;
  const gridWidth = swap ? rawHeight : rawWidth;
  const gridHeight = swap ? rawWidth : rawHeight;
  const values = new Float32Array(gridWidth * gridHeight);
  const visible = new Uint8Array(gridWidth * gridHeight);

  for (let row = 0; row < rawHeight; row += 1) {
    for (let column = 0; column < rawWidth; column += 1) {
      let targetRow = row;
      let targetColumn = column;
      switch (orientation) {
        case 2:
          targetColumn = rawWidth - 1 - column;
          break;
        case 3:
          targetRow = rawHeight - 1 - row;
          targetColumn = rawWidth - 1 - column;
          break;
        case 4:
          targetRow = rawHeight - 1 - row;
          break;
        case 5:
          targetRow = column;
          targetColumn = row;
          break;
        case 6:
          targetRow = column;
          targetColumn = rawHeight - 1 - row;
          break;
        case 7:
          targetRow = rawWidth - 1 - column;
          targetColumn = rawHeight - 1 - row;
          break;
        case 8:
          targetRow = rawWidth - 1 - column;
          targetColumn = row;
          break;
      }
      const sourceIndex = row * rawWidth + column;
      const targetIndex = targetRow * gridWidth + targetColumn;
      values[targetIndex] = approximation.values[sourceIndex];
      visible[targetIndex] = approximation.visible[sourceIndex];
    }
  }

  return {
    gridStart: approximation.gridStart,
    gridWidth,
    gridHeight,
    values,
    visible,
  };
}

/**
 * Approximates the recorded 25-level depth map from the trailer payload words.
 *
 * It uses the second payload byte as the dominant lookup key and the first byte
 * as an additive offset. Unseen high-byte codes fall back to a mid-range level.
 * This is an empirical approximation, not a byte-exact specification of the
 * trailer encoding.
 */
export function approximateDepthFromTrailer(
  bytes: Uint8Array,
): TrailerDepthApproximation | undefined {
  const analysis = analyzeDepthTrailer(bytes);
  if (!analysis) return undefined;

  const values = new Float32Array(analysis.cells.length);
  const visible = new Uint8Array(analysis.cells.length);
  for (let index = 0; index < analysis.cells.length; index += 1) {
    const cell = analysis.cells[index];
    const level = approximatePayloadLevel(cell.high, cell.low);
    values[index] = level / TRAILER_DEPTH_LEVELS;
    visible[index] = cell.code === 0 ? 1 : 0;
  }

  return {
    gridStart: analysis.gridStart,
    gridWidth: analysis.gridWidth,
    gridHeight: analysis.gridHeight,
    values,
    visible,
  };
}

const DEPTH_TRAILER_MAGIC = [0x55, 0x26, 0x11, 0x05, 0x00] as const;

/**
 * Finds the Sony depth trailer inside a complete JPEG byte stream. This is
 * used when the depth data lives in an embedded `sony.original.data` JPEG
 * (C2PA-wrapped captures) rather than in a standalone target-area byte range.
 */
export function extractJpegDepthTrailer(
  bytes: Uint8Array,
): Uint8Array | undefined {
  for (
    let offset = bytes.length - DEPTH_TRAILER_MAGIC.length;
    offset >= 0;
    offset -= 1
  ) {
    let matches = true;
    for (let index = 0; index < DEPTH_TRAILER_MAGIC.length; index += 1) {
      if (bytes[offset + index] !== DEPTH_TRAILER_MAGIC[index]) {
        matches = false;
        break;
      }
    }
    if (matches) return bytes.subarray(offset);
  }
  return undefined;
}

/** Approximates a 0..24 depth level from the two payload bytes. */
export function approximatePayloadLevel(
  firstByte: number,
  secondByte: number,
): number {
  if (TRAILER_PURE_ZERO.has(secondByte)) return 0;
  if (TRAILER_PURE_FAR.has(secondByte)) return TRAILER_DEPTH_LEVELS;
  const base = TRAILER_HIGH_BYTE_BASE[secondByte];
  if (base === undefined) return TRAILER_FALLBACK_LEVEL;
  const offset = TRAILER_LOW_BYTE_OFFSET[firstByte] ?? 0;
  return Math.max(
    0,
    Math.min(TRAILER_DEPTH_LEVELS, base + offset),
  );
}

/** Builds a CSV representation of the full 33×23 record grid. */
export function depthGridToCsv(analysis: DepthTrailerAnalysis): Uint8Array {
  const lines = ["index,row,column,code,payload,high,low"];
  for (const cell of analysis.cells) {
    lines.push(
      [
        cell.index,
        cell.row,
        cell.column,
        `0x${cell.code.toString(16).padStart(4, "0")}`,
        `0x${cell.payload.toString(16).padStart(4, "0")}`,
        cell.high,
        cell.low,
      ].join(","),
    );
  }
  return new TextEncoder().encode(`${lines.join("\n")}\n`);
}

function readU16(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset] ?? 0) << 8) | (bytes[offset + 1] ?? 0);
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}