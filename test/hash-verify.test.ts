import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { inspectMedia } from "../src/inspect";
import { walkBoxes } from "../src/jumbf";
import { sha256Hex } from "../src/sha256";
import { Uint8ArraySource } from "../src/source";

function samplePath(name: string): string {
  return fileURLToPath(new URL(`../public/samples/${name}`, import.meta.url));
}

function findBytes(haystack: Uint8Array, needle: Uint8Array): number {
  outer: for (let i = 0; i <= haystack.length - needle.length; i += 1) {
    for (let j = 0; j < needle.length; j += 1) {
      if (haystack[i + j] !== needle[j]) continue outer;
    }
    return i;
  }
  return -1;
}

describe("Target area hash verification", () => {
  it("matches the standard SHA-256 test vector", () => {
    expect(sha256Hex(new TextEncoder().encode("abc"))).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });

  it("verifies the two JUMBF target areas in ILCE-1M2.JPG", async () => {
    const bytes = new Uint8Array(readFileSync(samplePath("ILCE-1M2.JPG")));
    const inspection = await inspectMedia(new Uint8ArraySource(bytes));
    const areas = inspection.sony.signatureDescription?.targetAreaPaths ?? [];

    expect(areas).toHaveLength(2);
    expect(areas.map((area) => area.targets[0])).toEqual([
      "self#jumbf=c2pa/urn:uuid:37bde03d-92be-4592-9e98-43940780a2bf/c2pa.assertions/c2pa.hash.data",
      "self#jumbf=sony.sig.v1_1/sony.add_asst_1",
    ]);
    for (const area of areas) {
      expect(area.hashStatus).toBe("verified");
      expect(area.computedAreaHash).toBe(
        area.areaHash.replace(/^0x/i, "").toLowerCase(),
      );
    }

    const original = inspection.sony.originalData?.bytes;
    expect(original).toBeDefined();
    const nodeDigest = createHash("sha256")
      .update(original!.subarray(0, 1024))
      .digest("hex");
    expect(sha256Hex(original!.subarray(0, 1024))).toBe(nodeDigest);
  });

  it("verifies all signed target areas across the six MP4 manifests", async () => {
    const bytes = new Uint8Array(readFileSync(samplePath("PXW-Z300.mp4")));
    const inspection = await inspectMedia(new Uint8ArraySource(bytes));

    expect(inspection.sonySignatures).toHaveLength(6);
    let verifiedAreas = 0;
    for (const signature of inspection.sonySignatures) {
      for (const area of signature.signatureDescription?.targetAreaPaths ?? []) {
        expect(area.hashStatus, area.targets.join(",")).toBe("verified");
        expect(area.computedAreaHash).toBe(
          area.areaHash.replace(/^0x/i, "").toLowerCase(),
        );
        verifiedAreas += 1;
      }
    }
    expect(verifiedAreas).toBe(12);
  });

  it("reports a mismatch when a signed JUMBF target is modified", async () => {
    const bytes = new Uint8Array(readFileSync(samplePath("ILCE-1M2.JPG")));
    const original = await inspectMedia(new Uint8ArraySource(bytes));
    const targetBox = [...walkBoxes(original.boxes)].find(
      (box) => box.label === "c2pa.hash.data" && box.raw,
    );
    expect(targetBox?.raw).toBeDefined();
    const targetIndex = findBytes(bytes, targetBox!.raw!);
    expect(targetIndex).toBeGreaterThan(0);

    const tampered = bytes.slice();
    tampered[targetIndex + targetBox!.raw!.length - 1] ^= 0xff;

    const inspection = await inspectMedia(new Uint8ArraySource(tampered));
    const areas = inspection.sony.signatureDescription?.targetAreaPaths ?? [];
    expect(areas.map((area) => area.hashStatus)).toEqual([
      "mismatch",
      "verified",
    ]);
  });
});
