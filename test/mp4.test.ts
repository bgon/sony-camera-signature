import { closeSync, openSync, readFileSync, readSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { inspectMedia } from "../src/inspect";
import { Uint8ArraySource, type ByteSource } from "../src/source";

/** Random-access file source for range-read assertions. */
class NodeFileSource implements ByteSource {
  readonly size: number;
  bytesRead = 0;
  private readonly fd: number;

  constructor(path: string) {
    this.fd = openSync(path, "r");
    this.size = statSync(path).size;
  }

  async read(offset: number, length: number): Promise<Uint8Array> {
    if (offset >= this.size) return new Uint8Array(0);
    const size = Math.min(length, this.size - offset);
    const buffer = Buffer.alloc(size);
    const bytesRead = readSync(this.fd, buffer, 0, size, offset);
    this.bytesRead += bytesRead;
    return new Uint8Array(buffer.buffer, buffer.byteOffset, bytesRead);
  }

  close(): void {
    closeSync(this.fd);
  }
}

const mp4Path = fileURLToPath(
  new URL("../public/samples/PXW-Z300.mp4", import.meta.url),
);
const jpegPath = fileURLToPath(
  new URL("../public/samples/ILCE-1M2.JPG", import.meta.url),
);

describe("MP4 inspection", () => {
  it("extracts C2PA, Sony signatures and NonRealTimeMeta from PXW-Z300.mp4", async () => {
    const source = new NodeFileSource(mp4Path);

    try {
      const inspection = await inspectMedia(source);

      expect(inspection.kind).toBe("mp4");
      const mp4 = inspection.mp4;
      expect(mp4?.isMp4).toBe(true);
      expect(mp4?.majorBrand).toBe("mp42");
      expect(mp4?.topLevelBoxes.map((box) => box.type)).toEqual(["ftyp", "uuid"]);
      expect(mp4?.c2pa).toHaveLength(1);
      expect(mp4?.c2pa[0]?.purpose).toBe("manifest");
      expect(readType(mp4?.c2pa[0]?.bytes)).toBe("jumb");
      expect(mp4?.c2pa[0]?.bytes.length).toBe(1_036_958);

      expect(inspection.sonySignatures).toHaveLength(6);
      const signatures = inspection.sonySignatures;
      expect(signatures.every((entry) => entry.found)).toBe(true);
      expect(signatures.every((entry) => entry.root?.label === "sony.sig.v1_1")).toBe(
        true,
      );
      expect(signatures.every((entry) => entry.certificate?.subject === "MODEL")).toBe(
        true,
      );
      expect(
        signatures.every(
          (entry) => entry.certificate?.issuer === "SONY_B_S1_C1_P1_G006",
        ),
      ).toBe(true);
      expect(
        signatures.every(
          (entry) => entry.signatureDescription?.signatureAlgorithm === "ecdsa-with-SHA256",
        ),
      ).toBe(true);
      expect(signatures.every((entry) => entry.publicSignature?.bytes.length === 64)).toBe(
        true,
      );
      expect(
        signatures.every((entry) => entry.instanceSignature?.bytes.length === 64),
      ).toBe(true);
      expect(
        signatures.every((entry) => entry.encryptedPublicKey?.bytes.length === 192),
      ).toBe(true);
      expect(
        signatures.every(
          (entry) => entry.signedPrivateCertificate?.bytes.length === 256,
        ),
      ).toBe(true);

      const manifestLabels = signatures.map((entry) => entry.manifestLabel);
      expect(manifestLabels.every((label) => label?.startsWith("urn:c2pa:"))).toBe(
        true,
      );
      expect(new Set(manifestLabels).size).toBe(6);
      expect(
        signatures.map((entry) => entry.property?.accurateCreationTime).sort(),
      ).toEqual([
        "2026-04-16T13:31:06Z",
        "2026-04-16T15:22:37Z",
        "2026-04-16T16:33:57Z",
        "2026-04-16T16:50:50Z",
        "2026-04-16T18:16:26Z",
        "2026-04-16T19:11:59Z",
      ]);

      expect(inspection.nrtMeta).toHaveLength(6);
      expect(
        inspection.nrtMeta.every(
          (entry) =>
            entry.source === "c2pa-assertion" &&
            entry.modelName === "PXW-Z300" &&
            entry.manufacturer === "Sony",
        ),
      ).toBe(true);
      const nrt = inspection.nrtMeta[0];
      expect(nrt.xml).toContain("<NonRealTimeMeta");
      expect(nrt.serialNo).toBe("1100249");
      expect(nrt.creationDate).toBe("2026-04-16T08:31:00-05:00");
      expect(nrt.lastUpdate).toBe("2026-04-16T09:17:42-05:00");
      expect(nrt.duration).toBe("67176");
      expect(nrt.videoCodec).toContain("HEVC_Proxy_1920_1080_M10P@L4MT");
      expect(nrt.pixel).toBe("1920");
      expect(nrt.numOfVerticalLine).toBe("1080");
      expect(nrt.audioChannels).toBe("2");
      expect(nrt.targetMaterialUmid).toBe(
        "060A2B340101010501010D4313FF000005E12D90461106D478F505FFFE447C6C",
      );

      expect(inspection.sony.found).toBe(true);
      expect(inspection.sony.nrtMetaXml).toContain("<NonRealTimeMeta");
      expect(inspection.sony.thumbnail?.mimeType).toBe("image/jpeg");
      expect(inspection.sony.thumbnail?.bytes[0]).toBe(0xff);
      expect(inspection.sony.thumbnail?.bytes[1]).toBe(0xd8);

      for (const signature of signatures) {
        for (const area of signature.signatureDescription?.targetAreaPaths ?? []) {
          expect(area.hashStatus).toBe("verified");
        }
      }

      expect(inspection.issues.filter((issue) => issue.severity === "error")).toEqual(
        [],
      );
      expect(source.bytesRead).toBeLessThan(1_100_000);
    } finally {
      source.close();
    }
  });

  it("keeps JPEG support through the unified media API", async () => {
    const bytes = new Uint8Array(readFileSync(jpegPath));
    const inspection = await inspectMedia(new Uint8ArraySource(bytes));

    expect(inspection.kind).toBe("jpeg");
    expect(inspection.sony.found).toBe(true);
    expect(inspection.sony.certificate?.subject).toBe("ILCE-1M2");
    expect(inspection.nrtMeta).toHaveLength(0);
  });

  it("reports unsupported input", async () => {
    const inspection = await inspectMedia(
      new Uint8ArraySource(new Uint8Array([1, 2, 3, 4])),
    );

    expect(inspection.kind).toBe("unknown");
    expect(inspection.sony.found).toBe(false);
    expect(inspection.issues.some((issue) => issue.severity === "error")).toBe(
      true,
    );
  });
});

function readType(bytes: Uint8Array | undefined): string {
  if (!bytes || bytes.length < 8) return "";
  return String.fromCharCode(bytes[4], bytes[5], bytes[6], bytes[7]);
}
