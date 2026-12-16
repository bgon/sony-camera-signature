import {
  closeSync,
  openSync,
  readFileSync,
  readSync,
  statSync,
} from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { extractJpegDepthTrailer } from "../src/depth";
import { inspectMedia } from "../src/inspect";
import { Uint8ArraySource, type ByteSource } from "../src/source";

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

function samplePath(name: string): string {
  return fileURLToPath(new URL(`../public/samples/${name}`, import.meta.url));
}

describe("Bundled samples", () => {
  it("parses ILCE-1M2.JPG as a C2PA-wrapped JPEG with embedded original", async () => {
    const bytes = new Uint8Array(readFileSync(samplePath("ILCE-1M2.JPG")));
    const inspection = await inspectMedia(new Uint8ArraySource(bytes));

    expect(inspection.kind).toBe("jpeg");
    expect(inspection.jpeg?.info).toMatchObject({
      isJpeg: true,
      width: 8640,
      height: 5760,
    });
    expect(inspection.jpeg?.app11).toHaveLength(25);
    expect(inspection.jpeg?.groups).toHaveLength(1);
    expect(inspection.jpeg?.groups[0].declaredSize).toBe(1_576_468);
    expect(inspection.jpeg?.groups[0].bytes).toHaveLength(1_576_468);

    const root = inspection.boxes[0];
    expect(root.label).toBe("c2pa");
    expect(root.size).toBe(1_576_468);
    expect(root.paddingBytes).toBe(0);
    expect(root.children.some((box) => box.label === "sony.padding")).toBe(true);

    expect(inspection.sonySignatures).toHaveLength(1);
    const sony = inspection.sony;
    expect(sony.found).toBe(true);
    expect(sony.manifestLabel).toBe(
      "urn:uuid:37bde03d-92be-4592-9e98-43940780a2bf",
    );
    expect(sony.root?.label).toBe("sony.sig.v1_1");
    expect(sony.originalSignature?.label).toBe("sony.original.signature");
    expect(sony.certificate?.subject).toBe("ILCE-1M2");
    expect(sony.certificate?.issuer).toBe("SONY_B_S1_C1_P1_G006");
    expect(sony.signatureDescription?.signatureAlgorithm).toBe("ecdsa-with-SHA256");
    expect(sony.certificateDescription?.certificateFormat).toBe("private");
    expect(sony.publicSignature?.bytes).toHaveLength(64);
    expect(sony.instanceSignature?.bytes).toHaveLength(64);
    expect(sony.encryptedPublicKey?.bytes).toHaveLength(192);
    expect(sony.signedPrivateCertificate?.bytes).toHaveLength(256);
    expect(sony.property?.installationId).toBe("499280");
    expect(sony.property?.accurateCreationTime).toBe("2025-11-07T05:44:51Z");
    expect(sony.originalData?.mimeType).toBe("image/jpeg");
    expect(sony.originalData?.bytes).toHaveLength(347_701);
    expect(sony.thumbnail?.mimeType).toBe("image/jpeg");
    expect(sony.thumbnail?.bytes).toHaveLength(7229);

    const areas = sony.signatureDescription?.targetAreaPaths ?? [];
    expect(areas).toHaveLength(2);
    expect(areas[0]).toMatchObject({
      offset: "0x0001A000",
      size: "0x00180E0C",
      areaType: "JUMBF",
      targets: [
        "self#jumbf=c2pa/urn:uuid:37bde03d-92be-4592-9e98-43940780a2bf/c2pa.assertions/c2pa.hash.data",
      ],
      hashStatus: "verified",
    });
    expect(areas[1]).toMatchObject({
      offset: "0x0001A000",
      size: "0x00180E0C",
      areaType: "JUMBF",
      targets: ["self#jumbf=sony.sig.v1_1/sony.add_asst_1"],
      hashStatus: "verified",
    });
    expect(areas.every((area) => area.bytes?.length === 1_576_460)).toBe(true);

    const trailer = extractJpegDepthTrailer(sony.originalData!.bytes)!;
    expect(trailer).toHaveLength(0xd000);
    expect(inspection.nrtMeta).toHaveLength(0);
    expect(inspection.issues.filter((issue) => issue.severity === "error")).toEqual([]);
  });

  it("parses PXW-Z300.mp4 as a multi-manifest MP4 with range reads", async () => {
    const source = new NodeFileSource(samplePath("PXW-Z300.mp4"));
    try {
      const inspection = await inspectMedia(source);
      const mp4 = inspection.mp4;

      expect(inspection.kind).toBe("mp4");
      expect(mp4?.isMp4).toBe(true);
      expect(mp4?.majorBrand).toBe("mp42");
      expect(mp4?.topLevelBoxes.map((box) => box.type)).toEqual(["ftyp", "uuid"]);
      expect(mp4?.c2pa).toHaveLength(1);
      expect(mp4?.c2pa[0].purpose).toBe("manifest");
      expect(mp4?.c2pa[0].bytes.length).toBe(1_036_958);

      expect(inspection.sonySignatures).toHaveLength(6);
      expect(
        inspection.sonySignatures.every(
          (signature) =>
            signature.found &&
            signature.root?.label === "sony.sig.v1_1" &&
            signature.certificate?.subject === "MODEL" &&
            signature.certificate?.issuer === "SONY_B_S1_C1_P1_G006" &&
            signature.signatureDescription?.signatureAlgorithm ===
              "ecdsa-with-SHA256",
        ),
      ).toBe(true);
      expect(
        inspection.sonySignatures.every(
          (signature) =>
            signature.publicSignature?.bytes.length === 64 &&
            signature.instanceSignature?.bytes.length === 64 &&
            signature.encryptedPublicKey?.bytes.length === 192 &&
            signature.signedPrivateCertificate?.bytes.length === 256 &&
            signature.originalData === undefined &&
            signature.thumbnail?.mimeType === "image/jpeg",
        ),
      ).toBe(true);

      expect(inspection.nrtMeta).toHaveLength(6);
      expect(
        inspection.nrtMeta.every(
          (entry) =>
            entry.source === "c2pa-assertion" &&
            entry.modelName === "PXW-Z300" &&
            entry.manufacturer === "Sony" &&
            entry.serialNo === "1100249" &&
            entry.pixel === "1920" &&
            entry.numOfVerticalLine === "1080" &&
            entry.audioChannels === "2",
        ),
      ).toBe(true);
      expect(inspection.nrtMeta[0].creationDate).toBe(
        "2026-04-16T08:31:00-05:00",
      );
      expect(inspection.nrtMeta[0].duration).toBe("67176");
      expect(inspection.nrtMeta[0].videoCodec).toBe(
        "HEVC_Proxy_1920_1080_M10P@L4MT",
      );
      expect(inspection.nrtMeta[0].targetMaterialUmid).toBe(
        "060A2B340101010501010D4313FF000005E12D90461106D478F505FFFE447C6C",
      );

      for (const signature of inspection.sonySignatures) {
        for (const area of signature.signatureDescription?.targetAreaPaths ?? []) {
          expect(area.hashStatus).toBe("verified");
        }
      }
      expect(inspection.issues.filter((issue) => issue.severity === "error")).toEqual([]);
      expect(source.bytesRead).toBeLessThan(1_100_000);
    } finally {
      source.close();
    }
  });
});
