/**
 * High-level inspection for Sony's Camera Authenticity Solution.
 *
 * JPEG files are scanned for APP11/JUMBF streams. MP4/MOV files are scanned
 * for the C2PA BMFF `uuid` box and for NonRealTimeMeta XML in the MP4 `meta`
 * box. Both paths feed the same Sony signature extractor.
 */

import {
  getJsonPayload,
  getTextPayload,
  getUuidPayloads,
  isRecord,
  parseJumbf,
  walkBoxes,
  type JumbfBox,
  type JumbfIssue,
  type UuidPayload,
} from "./jumbf";
import { scanJpeg, type JpegScanResult } from "./jpeg";
import { sha256Hex } from "./sha256";
import {
  looksLikeMp4,
  scanMp4,
  summarizeNonRealTimeMeta,
  type Mp4ScanResult,
  type NonRealTimeMeta,
} from "./mp4";
import type { ByteSource } from "./source";

export interface SonyProperty {
  accurateCreationTime?: string;
  syncTimestamp?: string;
  tsfiller?: number;
  installationId?: string;
  raw: Record<string, unknown>;
}

export type TargetAreaHashStatus = "verified" | "mismatch" | "unresolved";

export interface SonyTargetArea {
  offset: string;
  size: string;
  areaType?: string;
  targets: string[];
  areaHash: string;
  raw: Record<string, unknown>;
  /** Byte range copied from the original file, when the target is resolvable. */
  bytes?: Uint8Array;
  /** Result of comparing SHA-256(target input) with `areaHash`. */
  hashStatus?: TargetAreaHashStatus;
  /** Computed SHA-256 digest, when the hash input could be reconstructed. */
  computedAreaHash?: string;
}

export interface SonySignatureDescription {
  formatVersion?: string;
  signatureFormat?: string;
  signatureAlgorithm?: string;
  certificatePath?: string;
  targetAreaPaths: SonyTargetArea[];
  raw: Record<string, unknown>;
}

export interface SonyCertificateDescription {
  formatVersion?: string;
  certificateFormat?: string;
  signatureAlgorithm?: string;
  raw: Record<string, unknown>;
}

export interface SonyCertificate {
  formatVersion?: string;
  issuer?: string;
  issuerId?: string;
  subject?: string;
  uniqueId?: string;
  type?: number;
  iv?: string;
  individualPubkeyHash?: string;
  raw: Record<string, unknown>;
}

export interface SonyUuidValue {
  name?: string;
  description?: string;
  uuid: string;
  bytes: Uint8Array;
}

export interface SonyOriginalData {
  name?: string;
  description?: string;
  uuid: string;
  bytes: Uint8Array;
  mimeType: string;
}

export interface SonySignatureInfo {
  found: boolean;
  /** Label of the enclosing C2PA manifest, when the signature is nested in one. */
  manifestLabel?: string;
  root?: JumbfBox;
  property?: SonyProperty;
  signatureDescription?: SonySignatureDescription;
  certificateDescription?: SonyCertificateDescription;
  certificate?: SonyCertificate;
  encryptedPublicKey?: SonyUuidValue;
  signedPrivateCertificate?: SonyUuidValue;
  publicSignature?: SonyUuidValue;
  instanceSignature?: SonyUuidValue;
  originalData?: SonyOriginalData;
  originalSignature?: JumbfBox;
  /** NonRealTimeMeta XML carried as the C2PA `sony.nrt_meta.v1` assertion. */
  nrtMetaXml?: string;
  /** Thumbnail embedded in the C2PA claim assertions. */
  thumbnail?: { bytes: Uint8Array; mimeType: string };
  issues: JumbfIssue[];
}

export interface SonyC2paInspection {
  jpeg: JpegScanResult;
  boxes: JumbfBox[];
  issues: JumbfIssue[];
  /** First detected Sony signature, kept for single-signature convenience. */
  sony: SonySignatureInfo;
  /** Every Sony signature found across all C2PA manifests. */
  sonySignatures: SonySignatureInfo[];
}

export type MediaKind = "jpeg" | "mp4" | "unknown";

export interface MediaInspection {
  kind: MediaKind;
  jpeg?: JpegScanResult;
  mp4?: Mp4ScanResult;
  boxes: JumbfBox[];
  issues: JumbfIssue[];
  /** First detected Sony signature, kept for single-signature convenience. */
  sony: SonySignatureInfo;
  /** Every Sony signature found across all C2PA manifests. */
  sonySignatures: SonySignatureInfo[];
  nrtMeta: NonRealTimeMeta[];
}

/** Scans a JPEG for APP11 JUMBF data and extracts Sony's signature metadata. */
export function inspectSonyC2pa(bytes: Uint8Array): SonyC2paInspection {
  const jpeg = scanJpeg(bytes);
  const boxes: JumbfBox[] = [];
  const issues: JumbfIssue[] = [...jpeg.issues];

  for (const group of jpeg.groups) {
    issues.push(...group.issues);
    const parsed = parseJumbf(group.bytes);
    boxes.push(...parsed.boxes);
    issues.push(...parsed.issues);
  }

  const sonySignatures = extractSonySignatures(boxes);
  for (const sony of sonySignatures) {
    attachTargetAreaBytes(sony, bytes);
    verifyTargetAreaHashes(sony, boxes, bytes);
  }
  const sony = sonySignatures[0] ?? emptySonySignature();

  return {
    jpeg,
    boxes,
    issues: [...issues, ...sonySignatures.flatMap((entry) => entry.issues)],
    sony,
    sonySignatures,
  };
}

/** Detects JPEG vs ISO BMFF from the first bytes of a file. */
export function detectMediaKind(bytes: Uint8Array): MediaKind {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    return "jpeg";
  }
  if (looksLikeMp4(bytes)) return "mp4";
  return "unknown";
}

/**
 * Inspects a JPEG or MP4 source. MP4 files are read by range, so the large
 * `mdat`/`free` boxes are never loaded into memory.
 */
export async function inspectMedia(source: ByteSource): Promise<MediaInspection> {
  const head = await source.read(0, 12);
  const kind = detectMediaKind(head);

  if (kind === "jpeg") {
    const bytes = await source.read(0, source.size);
    const jpeg = inspectSonyC2pa(bytes);
    const nrtMeta: NonRealTimeMeta[] = [];
    appendC2paNrtMeta(nrtMeta, jpeg.sonySignatures);
    return {
      kind,
      jpeg: jpeg.jpeg,
      boxes: jpeg.boxes,
      issues: jpeg.issues,
      sony: jpeg.sony,
      sonySignatures: jpeg.sonySignatures,
      nrtMeta,
    };
  }

  if (kind === "mp4") {
    const mp4 = await scanMp4(source);
    const boxes: JumbfBox[] = [];
    const issues: JumbfIssue[] = [...mp4.issues];

    for (const manifest of mp4.c2pa) {
      const parsed = parseJumbf(manifest.bytes);
      boxes.push(...parsed.boxes);
      issues.push(...parsed.issues);
    }

    const sonySignatures = extractSonySignatures(boxes);
    for (const sony of sonySignatures) {
      verifyTargetAreaHashes(sony, boxes);
    }
    const sony = sonySignatures[0] ?? emptySonySignature();
    const nrtMeta = [...mp4.nrtMeta];
    appendC2paNrtMeta(nrtMeta, sonySignatures);

    return {
      kind,
      mp4,
      boxes,
      issues: [...issues, ...sonySignatures.flatMap((entry) => entry.issues)],
      sony,
      sonySignatures,
      nrtMeta,
    };
  }

  return {
    kind: "unknown",
    boxes: [],
    issues: [
      {
        severity: "error",
        message: "Unsupported file type: expected a JPEG or ISO BMFF/MP4 file.",
      },
    ],
    sony: emptySonySignature(),
    sonySignatures: [],
    nrtMeta: [],
  };
}

/**
 * Extracts every Sony signature found in an already parsed box tree. Each
 * `sony.sig.v1_1` tree is extracted independently, so a C2PA manifest store
 * containing multiple manifests (for example an edited asset with several
 * `sony.original.signature` assertions) reports one entry per manifest.
 */
export function extractSonySignatures(boxes: JumbfBox[]): SonySignatureInfo[] {
  const signatureRoots: SignatureScope[] = [];
  const originalSignatures: SignatureScope[] = [];

  const visit = (box: JumbfBox, ancestors: JumbfBox[]): void => {
    if (box.label === "sony.sig.v1_1") {
      signatureRoots.push({ box, ancestors });
      return;
    }
    if (box.label === "sony.original.signature") {
      originalSignatures.push({ box, ancestors });
    }

    const nextAncestors = [...ancestors, box];
    for (const child of box.children) {
      visit(child, nextAncestors);
    }
    if (box.payload?.kind === "uuid" && box.payload.value.jumbf?.length) {
      for (const nested of box.payload.value.jumbf) {
        visit(nested, nextAncestors);
      }
    }
  };

  for (const box of boxes) {
    visit(box, []);
  }

  const results: SonySignatureInfo[] = [];
  const handledOriginal = new Set<JumbfBox>();

  for (const scope of signatureRoots) {
    const originalSignature = [...scope.ancestors]
      .reverse()
      .find((box) => box.label === "sony.original.signature");
    if (originalSignature) handledOriginal.add(originalSignature);
    const context = enclosingManifest(scope.ancestors, scope.box);
    results.push(extractSonySignatureFromScope(scope.box, context, originalSignature));
  }

  // Preserve support for `sony.original.signature` boxes whose nested
  // `sony.sig.v1_1` tree is missing or malformed.
  for (const scope of originalSignatures) {
    if (handledOriginal.has(scope.box)) continue;
    const context = enclosingManifest(scope.ancestors, scope.box);
    results.push(extractSonySignatureFromScope(undefined, context, scope.box));
  }

  return results;
}

/** Extracts the first Sony signature, or an empty result when none exists. */
export function extractSonySignature(boxes: JumbfBox[]): SonySignatureInfo {
  return extractSonySignatures(boxes)[0] ?? emptySonySignature();
}

interface SignatureScope {
  box: JumbfBox;
  ancestors: JumbfBox[];
}

function emptySonySignature(): SonySignatureInfo {
  return { found: false, issues: [] };
}

/**
 * Chooses the box whose sibling scope holds manifest-level data (original
 * image, claim thumbnail). In C2PA this is the child manifest directly under
 * the `c2pa` manifest store; standalone Sony signatures use their top-level box.
 */
function enclosingManifest(ancestors: JumbfBox[], fallback: JumbfBox): JumbfBox {
  const storeIndex = ancestors.findIndex((box) => box.label === "c2pa");
  if (storeIndex >= 0 && storeIndex + 1 < ancestors.length) {
    return ancestors[storeIndex + 1];
  }
  return ancestors[0] ?? fallback;
}

function extractSonySignatureFromScope(
  root: JumbfBox | undefined,
  context: JumbfBox,
  originalSignatureAncestor: JumbfBox | undefined,
): SonySignatureInfo {
  const issues: JumbfIssue[] = [];
  const contextAll = [...walkBoxes([context])];
  const signatureAll = root
    ? [...walkBoxes([root])]
    : originalSignatureAncestor
      ? [...walkBoxes([originalSignatureAncestor])]
      : [];
  const all = [...signatureAll, ...contextAll];

  const originalSignature =
    originalSignatureAncestor ??
    all.find((box) => box.label === "sony.original.signature");
  const propertyBox = all.find((box) => box.label === "sony.property.v1");
  const signatureDescriptionBox = all.find(
    (box) => box.label === "sony.sig_description.v1",
  );
  const certificateDescriptionBox = all.find(
    (box) => box.label === "sony.cert_description.v1",
  );
  const certificateBox = all.find((box) => box.label === "sony.private_cert.v1");
  const certificateContainer = all.find((box) => box.label === "sony.certificate.v1");
  const publicSignatureBox = all.find((box) => box.label === "sony.signature.v1");
  const instanceSignatureBox = all.find(
    (box) => box.label === "sony.inst_signature.v1",
  );
  const originalDataBox = all.find((box) => box.label === "sony.original.data");
  const nrtMetaBox = all.find((box) => box.label === "sony.nrt_meta.v1");

  const property = toProperty(getJsonPayload(propertyBox));
  const signatureDescription = toSignatureDescription(
    getJsonPayload(signatureDescriptionBox),
  );
  const certificateDescription = toCertificateDescription(
    getJsonPayload(certificateDescriptionBox),
  );
  const certificate = toCertificate(getJsonPayload(certificateBox));

  const publicSignature = toUuidValue(pickUuid(publicSignatureBox, "SPSG"));
  const instanceSignature = toUuidValue(pickUuid(instanceSignatureBox, "SISG"));

  const certificateUuids = getUuidPayloads(certificateContainer ?? certificateBox);
  const encryptedPublicKey = toUuidValue(
    certificateUuids.find((payload) => payload.name === "EPKY"),
  );
  const signedPrivateCertificate = toUuidValue(
    certificateUuids.find((payload) => payload.name === "SPCT"),
  );

  const originalUuid = pickUuid(originalDataBox, "SODA");
  const originalData = originalUuid
    ? {
        name: originalUuid.name,
        description: originalUuid.description,
        uuid: originalUuid.uuid,
        bytes: originalUuid.body,
        mimeType: startsWithJpeg(originalUuid.body)
          ? "image/jpeg"
          : "application/octet-stream",
      }
    : undefined;

  const found = Boolean(root || publicSignature || originalSignature);
  const nrtMetaXml = getTextPayload(nrtMetaBox);
  const thumbnail = extractThumbnail(all);
  const manifestLabel =
    context !== root &&
    context.label &&
    context.label !== "sony.sig.v1_1" &&
    context.label !== "sony.original.signature"
      ? context.label
      : undefined;

  if (found && !publicSignature) {
    issues.push({
      severity: "warning",
      message: "Sony signature tree found, but the SPSG public signature is missing.",
    });
  }
  if (found && !certificate) {
    issues.push({
      severity: "warning",
      message: "Sony signature tree found, but the camera certificate is missing.",
    });
  }

  return {
    found,
    manifestLabel,
    root,
    property,
    signatureDescription,
    certificateDescription,
    certificate,
    encryptedPublicKey,
    signedPrivateCertificate,
    publicSignature,
    instanceSignature,
    originalData,
    originalSignature,
    nrtMetaXml,
    thumbnail,
    issues,
  };
}

/* -------------------------------------------------------------------------- */
/* Helpers                                                                    */
/* -------------------------------------------------------------------------- */

function appendC2paNrtMeta(
  target: NonRealTimeMeta[],
  signatures: SonySignatureInfo[],
): void {
  for (const sony of signatures) {
    if (!sony.nrtMetaXml || target.some((entry) => entry.xml === sony.nrtMetaXml)) {
      continue;
    }
    target.push(
      summarizeNonRealTimeMeta(
        sony.nrtMetaXml,
        "c2pa-assertion",
        "C2PA sony.nrt_meta.v1",
      ),
    );
  }
}

function pickUuid(box: JumbfBox | undefined, name: string): UuidPayload | undefined {
  if (!box) return undefined;
  return getUuidPayloads(box).find((payload) => payload.name === name);
}

function toUuidValue(payload: UuidPayload | undefined): SonyUuidValue | undefined {
  if (!payload) return undefined;
  return {
    name: payload.name,
    description: payload.description,
    uuid: payload.uuid,
    bytes: payload.body,
  };
}

function toProperty(raw: Record<string, unknown> | undefined): SonyProperty | undefined {
  if (!raw) return undefined;
  return {
    accurateCreationTime: stringValue(raw.accurate_creation_time),
    syncTimestamp: stringValue(raw.sync_timestamp),
    tsfiller: numberValue(raw.tsfiller),
    installationId: stringValue(raw.installation_id),
    raw,
  };
}

function toSignatureDescription(
  raw: Record<string, unknown> | undefined,
): SonySignatureDescription | undefined {
  if (!raw) return undefined;

  const targetAreaPaths: SonyTargetArea[] = [];
  if (Array.isArray(raw.target_area_path)) {
    for (const item of raw.target_area_path) {
      if (!isRecord(item)) continue;
      const targetList = Array.isArray(item.target) ? item.target : [];
      targetAreaPaths.push({
        offset: stringValue(item.offset) ?? "—",
        size: stringValue(item.size) ?? "—",
        areaType: stringValue(item.areatype),
        targets: targetList.filter((value): value is string => typeof value === "string"),
        areaHash: stringValue(item.areahash) ?? "—",
        raw: item,
      });
    }
  }

  return {
    formatVersion: stringValue(raw.format_version),
    signatureFormat: stringValue(raw.signature_format),
    signatureAlgorithm: stringValue(raw.signature_algorithm),
    certificatePath: stringValue(raw.certificate_path),
    targetAreaPaths,
    raw,
  };
}

/**
 * Copies each target area's byte range from the original file when possible.
 * Target areas that are JUMBF paths with zero-length ranges are left untouched.
 */
function attachTargetAreaBytes(
  sony: SonySignatureInfo,
  fileBytes: Uint8Array,
): void {
  const areas = sony.signatureDescription?.targetAreaPaths;
  if (!areas) return;

  for (const area of areas) {
    const offset = parseHexNumber(area.offset);
    const size = parseHexNumber(area.size);
    if (offset === undefined || size === undefined || size <= 0) continue;
    const end = offset + size;
    if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(size)) continue;
    if (end > fileBytes.length) continue;
    area.bytes = fileBytes.subarray(offset, end);
  }
}

function parseHexNumber(value: string): number | undefined {
  if (!value || value === "—") return undefined;
  const parsed = Number.parseInt(value, 16);
  return Number.isFinite(parsed) ? parsed : undefined;
}

/**
 * Reconstructs each signed target area and compares its SHA-256 digest with
 * the declared `areahash`. Plain byte ranges hash the exact file slice; JUMBF
 * targets hash the serialized target box including its LBox/TBox header.
 */
function verifyTargetAreaHashes(
  sony: SonySignatureInfo,
  boxes: JumbfBox[],
  fileBytes?: Uint8Array,
): void {
  const areas = sony.signatureDescription?.targetAreaPaths;
  if (!areas) return;

  for (const area of areas) {
    const expected = area.areaHash.replace(/^0x/i, "").toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(expected)) {
      area.hashStatus = "unresolved";
      continue;
    }

    let hashInput: Uint8Array | undefined;
    const isJumbf = area.areaType === "JUMBF" || area.targets.length > 0;
    if (isJumbf) {
      for (const target of area.targets) {
        const box =
          findJumbfTargetInSignature(sony, target) ??
          findJumbfTarget(boxes, target);
        if (box?.raw) {
          // Observed in the MP4 fixtures: c2pa.hash.bmff.v3 targets hash the
          // box payload without the 8-byte JUMBF box header. Other JUMBF
          // targets (sony.add_asst_1, c2pa.hash.data) hash the full box.
          hashInput = target.includes("c2pa.hash.bmff")
            ? box.raw.subarray(box.headerSize)
            : box.raw;
          break;
        }
      }
    } else if (area.bytes) {
      hashInput = area.bytes;
    } else if (fileBytes) {
      const offset = parseHexNumber(area.offset);
      const size = parseHexNumber(area.size);
      if (
        offset !== undefined &&
        size !== undefined &&
        offset >= 0 &&
        size >= 0 &&
        offset + size <= fileBytes.length
      ) {
        hashInput = fileBytes.subarray(offset, offset + size);
      }
    }

    if (!hashInput) {
      area.hashStatus = "unresolved";
      continue;
    }

    const computed = sha256Hex(hashInput).toLowerCase();
    area.computedAreaHash = computed;
    area.hashStatus = computed === expected ? "verified" : "mismatch";
  }
}

function parseJumbfTargetPath(target: string): string[] {
  const marker = target.indexOf("self#jumbf=");
  return (marker >= 0 ? target.slice(marker + 11) : target)
    .replace(/^\/+/, "")
    .split("/")
    .filter(Boolean);
}

function findJumbfTargetInSignature(
  sony: SonySignatureInfo,
  target: string,
): JumbfBox | undefined {
  const root = sony.root;
  if (!root) return undefined;
  const targetPath = parseJumbfTargetPath(target);
  if (targetPath.length === 0 || root.label !== targetPath[0]) return undefined;
  return matchJumbfPath(root, targetPath, 1);
}

function findJumbfTarget(
  boxes: JumbfBox[],
  target: string,
): JumbfBox | undefined {
  const targetPath = parseJumbfTargetPath(target);
  if (targetPath.length === 0) return undefined;

  for (const box of walkBoxes(boxes)) {
    if (box.label !== targetPath[0]) continue;
    const found = matchJumbfPath(box, targetPath, 1);
    if (found) return found;
  }
  return undefined;
}

function matchJumbfPath(
  box: JumbfBox,
  path: string[],
  index: number,
): JumbfBox | undefined {
  if (index === path.length) return box;
  for (const child of box.children) {
    if (child.label !== path[index]) continue;
    const found = matchJumbfPath(child, path, index + 1);
    if (found) return found;
  }
  if (box.payload?.kind === "uuid" && box.payload.value.jumbf) {
    for (const nested of box.payload.value.jumbf) {
      if (nested.label !== path[index]) continue;
      const found = matchJumbfPath(nested, path, index + 1);
      if (found) return found;
    }
  }
  return undefined;
}

function toCertificateDescription(
  raw: Record<string, unknown> | undefined,
): SonyCertificateDescription | undefined {
  if (!raw) return undefined;
  return {
    formatVersion: stringValue(raw.format_version),
    certificateFormat: stringValue(raw.certificate_format),
    signatureAlgorithm: stringValue(raw.signature_algorithm),
    raw,
  };
}

function toCertificate(raw: Record<string, unknown> | undefined): SonyCertificate | undefined {
  if (!raw) return undefined;
  return {
    formatVersion: stringValue(raw.format_version),
    issuer: stringValue(raw.issuer),
    issuerId: stringValue(raw.issuer_id),
    subject: stringValue(raw.subject),
    uniqueId: stringValue(raw.unique_id),
    type: numberValue(raw.type),
    iv: stringValue(raw.iv),
    individualPubkeyHash: stringValue(raw.individual_pubkey_hash),
    raw,
  };
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function numberValue(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function extractThumbnail(
  all: JumbfBox[],
): { bytes: Uint8Array; mimeType: string } | undefined {
  const box = all.find((candidate) => candidate.label === "c2pa.thumbnail.claim.jpeg");
  if (!box) return undefined;

  const dataBox = box.children.find((child) => child.type === "bidb");
  if (!dataBox || dataBox.payload?.kind !== "binary") return undefined;

  const mimeBox = box.children.find((child) => child.type === "bfdb");
  const mimeType = mimeBox ? mimeFromBfdb(mimeBox) : undefined;
  const bytes = dataBox.payload.value;

  return {
    bytes,
    mimeType:
      mimeType ?? (startsWithJpeg(bytes) ? "image/jpeg" : "application/octet-stream"),
  };
}

function mimeFromBfdb(box: JumbfBox): string | undefined {
  let payload: Uint8Array | undefined;
  if (box.payload?.kind === "binary") payload = box.payload.value;
  else if (box.payload?.kind === "uuid") payload = box.payload.value.body;
  if (!payload) return undefined;

  const text = new TextDecoder().decode(payload);
  const match = /(image\/[a-z0-9.+-]+|video\/[a-z0-9.+-]+|application\/[a-z0-9.+-]+)/i.exec(
    text,
  );
  return match?.[1];
}

function startsWithJpeg(bytes: Uint8Array): boolean {
  return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
}
