import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  analyzeDepthTrailer,
  APPROXIMATE_DEPTH_MAP_HEIGHT,
  APPROXIMATE_DEPTH_MAP_WIDTH,
  approximateDepthFromTrailer,
  approximatePayloadLevel,
  depthChannelToPgm,
  depthChannelToPpm,
  depthGridToCsv,
  depthValueToRgb,
  extractJpegDepthTrailer,
  renderApproximateDepthRaster,
  type TrailerDepthApproximation,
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

  it("renders 792×552 transparent cells with centred 12-pixel coloured circles", () => {
    const values = new Float32Array(759);
    values.fill(0.5);
    const visible = new Uint8Array(759);
    visible[0] = 1;
    const approximation: TrailerDepthApproximation = {
      gridStart: 0x98,
      gridWidth: 33,
      gridHeight: 23,
      values,
      visible,
    };

    const raster = renderApproximateDepthRaster(approximation);
    expect(raster.width).toBe(792);
    expect(APPROXIMATE_DEPTH_MAP_WIDTH).toBe(792);
    expect(raster.height).toBe(552);
    expect(APPROXIMATE_DEPTH_MAP_HEIGHT).toBe(552);
    expect(raster.data).toHaveLength(792 * 552 * 4);

    const alphaAt = (x: number, y: number) =>
      raster.data[(y * 792 + x) * 4 + 3];
    const pixelAt = (x: number, y: number) =>
      Array.from(
        raster.data.slice((y * 792 + x) * 4, (y * 792 + x) * 4 + 4),
      );

    // Cell (0,0): transparent corners and centered 12×12 circle.
    expect(alphaAt(0, 0)).toBe(0);
    expect(alphaAt(6, 6)).toBe(0);
    expect(alphaAt(6, 12)).toBe(255);
    expect(alphaAt(17, 12)).toBe(255);
    expect(alphaAt(18, 12)).toBe(0);
    expect(alphaAt(12, 6)).toBe(255);
    expect(alphaAt(12, 17)).toBe(255);
    expect(alphaAt(12, 18)).toBe(0);
    const [red, green, blue] = depthValueToRgb(0.5);
    expect(pixelAt(12, 12)).toEqual([red, green, blue, 255]);

    // Other cells and other classes remain transparent.
    expect(alphaAt(24 + 12, 12)).toBe(0);
    visible[1] = 1;
    const raster2 = renderApproximateDepthRaster({ ...approximation, visible });
    expect(raster2.data[(12 * 792 + 36) * 4 + 3]).toBe(255);
  });
});
