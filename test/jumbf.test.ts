import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { inspectSonyC2pa } from "../src/inspect";
import { getJsonPayload, parseJumbf } from "../src/jumbf";
import { scanJpeg } from "../src/jpeg";

const sample = new Uint8Array(
  readFileSync(new URL("../public/samples/ILCE-1M2.JPG", import.meta.url)),
);

describe("JPEG APP11 extraction", () => {
  it("finds and reassembles Sony's fragmented JUMBF stream", () => {
    const result = scanJpeg(sample);

    expect(result.info.isJpeg).toBe(true);
    expect(result.info.width).toBe(8640);
    expect(result.info.height).toBe(5760);
    expect(result.app11).toHaveLength(25);
    expect(result.groups).toHaveLength(1);

    const group = result.groups[0];
    expect(group.instance).toBe(2);
    expect(group.declaredSize).toBe(1_576_468);
    expect(group.bytes).toHaveLength(1_576_468);
    expect(group.fragments.map((fragment) => fragment.sequence)).toEqual(
      Array.from({ length: 25 }, (_, index) => index + 1),
    );
  });

  it("reports non-JPEG input", () => {
    const result = scanJpeg(new Uint8Array([1, 2, 3, 4]));
    expect(result.info.isJpeg).toBe(false);
    expect(result.issues.some((issue) => issue.severity === "error")).toBe(true);
  });
});

describe("JUMBF parsing", () => {
  it("parses the C2PA superbox tree", () => {
    const inspection = inspectSonyC2pa(sample);

    expect(inspection.boxes).toHaveLength(1);
    const root = inspection.boxes[0];
    expect(root.label).toBe("c2pa");
    expect(root.typeName).toBe("c2pa");
    expect(root.children.some((box) => box.label.startsWith("urn:uuid:"))).toBe(true);
    expect(inspection.issues.filter((issue) => issue.severity === "error")).toEqual([]);
  });

  it("parses description toggles, labels and JSON payloads", () => {
    const jsonUuid = hexToBytes("63626f7200110010800000aa00389b71");
    const jumd = box(
      "jumd",
      concat([
        jsonUuid,
        new Uint8Array([0x03]), // requestable + label present
        ascii("test.label"),
        new Uint8Array([0]),
      ]),
    );
    const jsonPayload = box("json", ascii('{"hello":"world"}'));
    const superbox = box("jumb", concat([jumd, jsonPayload]));
    const result = parseJumbf(superbox);

    expect(result.boxes).toHaveLength(1);
    const parsed = result.boxes[0];
    expect(parsed.label).toBe("test.label");
    expect(parsed.description?.typeName).toBe("cbor");
    expect(parsed.description?.toggles.requestable).toBe(true);
    expect(parsed.description?.toggles.labelPresent).toBe(true);
    expect(parsed.contentType).toBe("json");
    expect(getJsonPayload(parsed)).toEqual({ hello: "world" });
  });
});

describe("Sony signature extraction", () => {
  const inspection = inspectSonyC2pa(sample);
  const sony = inspection.sony;

  it("detects the Sony signature tree", () => {
    expect(sony.found).toBe(true);
    expect(sony.root?.label).toBe("sony.sig.v1_1");
    expect(sony.root?.typeName).toBe("SAUT");
    expect(sony.originalSignature?.label).toBe("sony.original.signature");
    expect(sony.root?.children.map((box) => box.label)).toEqual(
      expect.arrayContaining([
        "sony.add_asst_1",
        "sony.sig_sony_1",
        "sony.cert_sony_1",
        "sony.specific_auth_1",
      ]),
    );
  });

  it("extracts camera, certificate and property metadata", () => {
    expect(sony.certificate?.subject).toBe("ILCE-1M2");
    expect(sony.certificate?.issuer).toBe("SONY_B_S1_C1_P1_G006");
    expect(sony.property?.installationId).toBe("499280");
    expect(sony.property?.accurateCreationTime).toBe("2025-11-07T05:44:51Z");
    expect(sony.signatureDescription?.signatureAlgorithm).toBe("ecdsa-with-SHA256");
    expect(sony.signatureDescription?.targetAreaPaths).toHaveLength(2);
    expect(sony.certificateDescription?.certificateFormat).toBe("private");
  });

  it("extracts both signatures and the encrypted certificate material", () => {
    expect(sony.publicSignature?.name).toBe("SPSG");
    expect(sony.publicSignature?.bytes).toHaveLength(64);
    expect(sony.instanceSignature?.name).toBe("SISG");
    expect(sony.instanceSignature?.bytes).toHaveLength(64);
    expect(sony.encryptedPublicKey?.name).toBe("EPKY");
    expect(sony.encryptedPublicKey?.bytes).toHaveLength(192);
    expect(sony.signedPrivateCertificate?.name).toBe("SPCT");
    expect(sony.signedPrivateCertificate?.bytes).toHaveLength(256);
  });

  it("keeps the embedded original JPEG", () => {
    expect(sony.originalData?.name).toBe("SODA");
    expect(sony.originalData?.mimeType).toBe("image/jpeg");
    const bytes = sony.originalData?.bytes;
    expect(bytes).toBeDefined();
    expect(bytes?.[0]).toBe(0xff);
    expect(bytes?.[1]).toBe(0xd8);
    expect(bytes?.length).toBe(347_701);
  });

  it("contains no parser errors", () => {
    expect(inspection.issues.filter((issue) => issue.severity === "error")).toEqual([]);
  });
});

/* -------------------------------------------------------------------------- */
/* Tiny JUMBF builder for synthetic tests                                     */
/* -------------------------------------------------------------------------- */

function box(type: string, payload: Uint8Array): Uint8Array {
  return concat([u32(payload.length + 8), ascii(type), payload]);
}

function u32(value: number): Uint8Array {
  return new Uint8Array([
    (value >>> 24) & 0xff,
    (value >>> 16) & 0xff,
    (value >>> 8) & 0xff,
    value & 0xff,
  ]);
}

function ascii(value: string): Uint8Array {
  return new TextEncoder().encode(value);
}

function hexToBytes(value: string): Uint8Array {
  const bytes = new Uint8Array(value.length / 2);
  for (let index = 0; index < bytes.length; index += 1) {
    bytes[index] = Number.parseInt(value.slice(index * 2, index * 2 + 2), 16);
  }
  return bytes;
}

function concat(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const output = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.length;
  }
  return output;
}
