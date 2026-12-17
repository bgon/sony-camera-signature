import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  analyzeDepthTrailer,
  approximateDepthFromTrailer,
  approximateDepthGridDots,
  approximatePayloadLevel,
  calculateGridLayout,
  depthChannelToPgm,
  depthChannelToPpm,
  depthGridToCsv,
  depthValueToRgb,
  extractJpegDepthTrailer,
  orientDepthApproximation,
  orientedImageDimensions,
} from "../src/depth";
import { inspectMedia } from "../src/inspect";
import { Uint8ArraySource } from "../src/source";

const samplePath = fileURLToPath(
  new URL("../public/samples/ILCE-1M2.JPG", import.meta.url),
);

async function embeddedTrailer(): Promise<Uint8Array> {
  const inspection = await inspectMedia(
    new Uint8ArraySource(new Uint8Array(readFileSync(samplePath))),
  );
  const original = inspection.sony.originalData?.bytes;
  expect(original).toBeDefined();
  const trailer = extractJpegDepthTrailer(original!);
  expect(trailer).toBeDefined();
  return trailer!;
}

describe("Trailer payload depth analysis", () => {
  it("maps calibrated payload byte pairs onto the 0..24 depth scale", () => {
    expect(approximatePayloadLevel(0x00, 0x03)).toBe(0);
    expect(approximatePayloadLevel(0xff, 0x02)).toBe(24);
    expect(approximatePayloadLevel(0x00, 0x00)).toBeCloseTo(11.893, 3);
    expect(approximatePayloadLevel(0x00, 0x80)).toBe(12);
  });

  it("extracts and parses the depth trailer inside the embedded original", async () => {
    const trailer = await embeddedTrailer();
    expect(trailer).toHaveLength(0xd000);
    expect(Array.from(trailer.subarray(0, 4))).toEqual([0x55, 0x26, 0x11, 0x05]);
    expect(extractJpegDepthTrailer(new Uint8Array([0x55, 0x26, 0x11]))).toBeUndefined();

    const analysis = analyzeDepthTrailer(trailer)!;
    expect(analysis).toBeDefined();
    expect(analysis.gridStart).toBe(0x98);
    expect(analysis.recordOrder).toBe("payload-class");
    expect(analysis.gridWidth).toBe(33);
    expect(analysis.gridHeight).toBe(23);
    expect(analysis.cellCount).toBe(759);
    expect(analysis.cells[0].code).toBe(0x9d9a);
    expect(analysis.cells[0].payload).toBe(0x0e11);
    expect(analysis.nonzeroLength).toBe(18_994);
    expect(analysis.trailingDataLength).toBe(15_806);
    expect(analysis.classCounts.find((entry) => entry.code === 0x9d0c)?.count).toBe(
      361,
    );
    expect(analysis.classCounts.find((entry) => entry.code === 0x0000)?.count).toBe(
      255,
    );
    expect(analysis.classCounts.find((entry) => entry.code === 0x9d9a)?.count).toBe(
      142,
    );
    expect(analysis.classCounts.find((entry) => entry.code === 0x9d0f)?.count).toBe(
      1,
    );

    expect(depthChannelToPgm(analysis, "low").length).toBeGreaterThan(759);
    expect(depthChannelToPpm(analysis, "low").length).toBeGreaterThan(759 * 3);
    expect(depthValueToRgb(0)).toEqual([122, 4, 3]);
    expect(depthValueToRgb(0.5)).toEqual([116, 254, 93]);
    expect(depthValueToRgb(1)).toEqual([48, 18, 59]);
    expect(
      new TextDecoder().decode(depthGridToCsv(analysis)).trim().split("\n"),
    ).toHaveLength(760);
  });

  it("calculates the centered 32×22 grid layout with 2/3-edge dot diameter", () => {
    const layout = calculateGridLayout(1616, 1080);
    expect(layout).toEqual({
      maxEdge: 45,
      marginX: 88,
      marginY: 45,
      dotRadius: 15,
    });
    expect(layout.marginX + 32 * layout.maxEdge).toBe(1616 - layout.marginX);
    expect(layout.marginY + 22 * layout.maxEdge).toBe(1080 - layout.marginY);

    // Outer dot edges stay inside the plane.
    expect(layout.marginX - layout.dotRadius).toBeGreaterThanOrEqual(0);
    expect(layout.marginY - layout.dotRadius).toBeGreaterThanOrEqual(0);
    expect(1616 - layout.marginX - layout.dotRadius).toBeGreaterThanOrEqual(0);
    expect(1080 - layout.marginY - layout.dotRadius).toBeGreaterThanOrEqual(0);

    expect(calculateGridLayout(1616, 1080, 10)).toEqual({
      maxEdge: 44,
      marginX: 104,
      marginY: 56,
      dotRadius: 44 / 3,
    });

    expect(calculateGridLayout(10, 10, 6)).toEqual({
      maxEdge: 0,
      marginX: 5,
      marginY: 5,
      dotRadius: 0,
    });

    // Portrait mode swaps the grid to 22×32 cells (23×33 intersections).
    const portrait = calculateGridLayout(1080, 1616);
    expect(portrait).toEqual({
      maxEdge: 45,
      marginX: 45,
      marginY: 88,
      dotRadius: 15,
    });
    expect(portrait.marginX - portrait.dotRadius).toBeGreaterThanOrEqual(0);
    expect(portrait.marginY - portrait.dotRadius).toBeGreaterThanOrEqual(0);
    expect(
      orientedImageDimensions(1616, 1080, 6),
    ).toEqual({ width: 1080, height: 1616 });
  });

  it("rotates the depth grid and preview for EXIF portrait orientation", async () => {
    const trailer = await embeddedTrailer();
    const approximation = approximateDepthFromTrailer(trailer)!;
    const oriented = orientDepthApproximation(approximation, 6);

    expect(oriented.gridWidth).toBe(23);
    expect(oriented.gridHeight).toBe(33);
    expect(oriented.values).toHaveLength(759);
    expect(oriented.visible).toHaveLength(759);
    // Rotate 90° clockwise: raw (row 0, col 0) becomes (row 0, col 22).
    expect(oriented.values[22]).toBeCloseTo(approximation.values[0], 6);
    expect(oriented.visible[22]).toBe(approximation.visible[0]);
    // Raw (row 1, col 0) becomes (row 0, col 21).
    expect(oriented.values[21]).toBeCloseTo(approximation.values[33], 6);

    const portraitDots = approximateDepthGridDots(
      approximation,
      1080,
      1616,
      0,
      6,
    );
    expect(portraitDots).toHaveLength(255);
    for (const dot of portraitDots) {
      expect(dot.x).toBeGreaterThanOrEqual(45);
      expect(dot.x).toBeLessThanOrEqual(1080 - 45);
      expect(dot.y).toBeGreaterThanOrEqual(88);
      expect(dot.y).toBeLessThanOrEqual(1616 - 88);
    }
  });

  it("projects visible approximate depth cells onto the grid intersections", async () => {
    const trailer = await embeddedTrailer();
    const approximation = approximateDepthFromTrailer(trailer)!;
    const layout = calculateGridLayout(1616, 1080);
    const dots = approximateDepthGridDots(approximation, 1616, 1080);

    expect(dots).toHaveLength(255);
    for (const dot of dots) {
      expect(dot.x).toBeCloseTo(layout.marginX + dot.column * layout.maxEdge);
      expect(dot.y).toBeCloseTo(layout.marginY + dot.row * layout.maxEdge);
      expect(dot.x).toBeGreaterThanOrEqual(layout.marginX);
      expect(dot.x).toBeLessThanOrEqual(1616 - layout.marginX);
      expect(dot.y).toBeGreaterThanOrEqual(layout.marginY);
      expect(dot.y).toBeLessThanOrEqual(1080 - layout.marginY);
      expect(dot.rgb).toEqual(
        depthValueToRgb(
          approximation.values[dot.row * approximation.gridWidth + dot.column],
        ),
      );
    }
  });

  it("builds the approximate depth grid and visibility mask from the trailer", async () => {
    const trailer = await embeddedTrailer();
    const analysis = analyzeDepthTrailer(trailer)!;
    const approximation = approximateDepthFromTrailer(trailer)!;

    expect(approximation.gridStart).toBe(0x98);
    expect(approximation.gridWidth).toBe(33);
    expect(approximation.gridHeight).toBe(23);
    expect(approximation.values).toHaveLength(759);
    expect(approximation.visible).toHaveLength(759);
    expect(approximation.visible.reduce((sum, flag) => sum + flag, 0)).toBe(255);

    for (let index = 0; index < 759; index += 1) {
      expect(approximation.visible[index]).toBe(
        analysis.cells[index].code === 0 ? 1 : 0,
      );
      const value = approximation.values[index];
      expect(Number.isFinite(value)).toBe(true);
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThanOrEqual(1);
    }
  });

});
