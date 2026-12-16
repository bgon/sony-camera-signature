/**
 * DOM rendering for the Sony JUMBF inspector.
 *
 * All dynamic values are inserted with `textContent` (never `innerHTML`), so
 * labels and metadata coming from an image are treated as untrusted strings.
 */

import type {
  MediaInspection,
  SonyCertificate,
  SonyCertificateDescription,
  SonyProperty,
  SonySignatureDescription,
  SonySignatureInfo,
  SonyTargetArea,
  SonyUuidValue,
} from "./inspect";
import type {
  JumbfBox,
  JumbfDescription,
  UuidPayload,
} from "./jumbf";
import { describeToggles } from "./jumbf";
import type { Mp4Box, Mp4ScanResult } from "./mp4";
import { C2PA_BMFF_UUID, summarizeNonRealTimeMeta } from "./mp4";
import {
  analyzeDepthTrailer,
  approximateDepthFromTrailer,
  depthChannelToPgm,
  depthChannelToPpm,
  depthGridToCsv,
  depthValueToRgb,
  extractJpegDepthTrailer,
  renderApproximateDepthRaster,
  type DepthCell,
  type DepthTrailerAnalysis,
  type TrailerDepthApproximation,
} from "./depth";
import { formatBytes, hexDump, isProbablyZero, toHex, truncateMiddle } from "./hex";

export interface RenderOptions {
  fileName: string;
  fileSize: number;
  /** Object URL for the uploaded image, if available. */
  fileUrl?: string;
}

let activeObjectUrls: string[] = [];

type Tone = "neutral" | "good" | "warn" | "bad";

export function renderInspection(
  container: HTMLElement,
  inspection: MediaInspection,
  options: RenderOptions,
): void {
  for (const url of activeObjectUrls) URL.revokeObjectURL(url);
  activeObjectUrls = [];

  container.replaceChildren();

  container.append(renderSummary(inspection, options));

  const issues = renderIssues(inspection.issues);
  if (issues) container.append(issues);

  container.append(renderSonyPanel(inspection));

  const depthAnalysis = renderDepthSection(inspection);
  if (depthAnalysis) container.append(depthAnalysis);

  const nrtMeta = renderNonRealTimeMeta(inspection);
  if (nrtMeta) container.append(nrtMeta);

  const previews = renderPreviews(inspection, options);
  if (previews) container.append(previews);

  if (inspection.mp4) container.append(renderMp4Structure(inspection.mp4));

  container.append(renderTree(inspection));
}

/* -------------------------------------------------------------------------- */
/* General helpers                                                            */
/* -------------------------------------------------------------------------- */

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function chip(text: string, tone: Tone = "neutral"): HTMLElement {
  return el("span", `chip chip-${tone}`, text);
}

function cardHead(
  title: string,
  subtitle?: string,
  badgeText?: string,
  tone: Tone = "neutral",
): HTMLElement {
  const head = el("div", "card-head");
  const copy = el("div", "card-head-copy");
  copy.append(el("h2", undefined, title));
  if (subtitle) copy.append(el("p", "muted", subtitle));
  head.append(copy);
  if (badgeText) head.append(chip(badgeText, tone));
  return head;
}

function facts(entries: Array<[string, string | number | undefined]>): HTMLElement {
  const list = el("dl", "facts");
  for (const [label, value] of entries) {
    const row = el("div", "fact");
    row.append(
      el("dt", undefined, label),
      el("dd", undefined, value === undefined || value === "" ? "—" : String(value)),
    );
    list.append(row);
  }
  return list;
}

function codeBlock(text: string, className = "code"): HTMLElement {
  const pre = el("pre", className);
  pre.textContent = text;
  return pre;
}

function collapsible(
  title: string,
  content: Node,
  open = false,
  description?: string,
): HTMLElement {
  const details = el("details", "subcard");
  details.open = open;
  const summary = el("summary", "subcard-summary");
  summary.append(el("span", undefined, title));
  if (description) summary.append(el("span", "muted", description));
  details.append(summary, content);
  return details;
}

function copyButton(label: string, value: string): HTMLButtonElement {
  const button = el("button", "button small", label);
  button.type = "button";
  button.addEventListener("click", () => {
    navigator.clipboard
      .writeText(value)
      .then(() => {
        button.textContent = "Copied";
        window.setTimeout(() => {
          button.textContent = label;
        }, 1200);
      })
      .catch(() => {
        button.textContent = "Copy failed";
        window.setTimeout(() => {
          button.textContent = label;
        }, 1200);
      });
  });
  return button;
}

function downloadButton(
  label: string,
  bytes: Uint8Array,
  filename: string,
  mimeType = "application/octet-stream",
): HTMLButtonElement {
  const button = el("button", "button small", label);
  button.type = "button";
  button.addEventListener("click", () => {
    const blob = new Blob([new Uint8Array(bytes)], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 2000);
  });
  return button;
}

function objectUrl(blob: Blob): string {
  const url = URL.createObjectURL(blob);
  activeObjectUrls.push(url);
  return url;
}

/* -------------------------------------------------------------------------- */
/* Summary / issues                                                           */
/* -------------------------------------------------------------------------- */

function renderSummary(
  inspection: MediaInspection,
  options: RenderOptions,
): HTMLElement {
  const grid = el("section", "summary-grid");

  const entries: Array<{
    label: string;
    value: string;
    tone?: Tone;
  }> = [
    { label: "File", value: truncateMiddle(options.fileName, 48) },
    { label: "Size", value: formatBytes(options.fileSize) },
  ];

  if (inspection.kind === "jpeg" && inspection.jpeg) {
    const { info } = inspection.jpeg;
    const totalJumbf = inspection.jpeg.groups.reduce(
      (sum, group) => sum + group.bytes.length,
      0,
    );
    entries.push(
      { label: "Container", value: "JPEG" },
      {
        label: "Image",
        value: info.width && info.height ? `${info.width} × ${info.height}` : "—",
      },
      { label: "APP11 segments", value: String(inspection.jpeg.app11.length) },
      {
        label: "JUMBF stream",
        value: totalJumbf > 0 ? formatBytes(totalJumbf) : "—",
      },
    );
  } else if (inspection.kind === "mp4" && inspection.mp4) {
    const manifestBytes = inspection.mp4.c2pa.reduce(
      (sum, manifest) => sum + manifest.bytes.length,
      0,
    );
    entries.push(
      {
        label: "Container",
        value: inspection.mp4.majorBrand
          ? `MP4 · ${inspection.mp4.majorBrand}`
          : "MP4",
      },
      {
        label: "Top-level boxes",
        value: String(inspection.mp4.topLevelBoxes.length),
      },
      {
        label: "C2PA manifest",
        value: manifestBytes > 0 ? formatBytes(manifestBytes) : "—",
      },
      {
        label: "NonRealTimeMeta",
        value: String(inspection.nrtMeta.length),
      },
    );
  } else {
    entries.push({ label: "Container", value: "Unknown" });
  }

  const signatureCount = inspection.sonySignatures.filter((entry) => entry.found).length;
  const hasSonySignature = signatureCount > 0 || inspection.sony.found;
  entries.push({
    label: "Sony signature",
    value:
      signatureCount > 1
        ? `${signatureCount} detected`
        : hasSonySignature
          ? "Detected"
          : "Not found",
    tone: hasSonySignature ? "good" : "bad",
  });

  for (const entry of entries) {
    const card = el("div", "summary-card");
    card.append(el("span", "summary-label", entry.label));
    const value = el("span", "summary-value", entry.value);
    if (entry.tone) value.classList.add(`text-${entry.tone}`);
    card.append(value);
    grid.append(card);
  }

  return grid;
}

function renderIssues(issues: MediaInspection["issues"]): HTMLElement | null {
  if (issues.length === 0) return null;

  const section = el("section", "card issues-card");
  section.append(
    cardHead(
      "Parser notes",
      `${issues.length} item${issues.length === 1 ? "" : "s"} were reported while reading the file.`,
    ),
  );

  const list = el("ul", "issue-list");
  for (const issue of issues.slice(0, 40)) {
    const item = el("li", `issue issue-${issue.severity}`);
    item.append(chip(issue.severity, issue.severity === "error" ? "bad" : "warn"));
    item.append(document.createTextNode(issue.message));
    if (issue.offset !== undefined) {
      item.append(el("code", "issue-offset", `0x${issue.offset.toString(16)}`));
    }
    list.append(item);
  }
  if (issues.length > 40) {
    list.append(el("li", "muted", `… and ${issues.length - 40} more.`));
  }
  section.append(list);
  return section;
}

/* -------------------------------------------------------------------------- */
/* Sony signature                                                             */
/* -------------------------------------------------------------------------- */

function renderSonyPanel(inspection: MediaInspection): HTMLElement {
  const foundSignatures = inspection.sonySignatures.filter((entry) => entry.found);
  const found = foundSignatures.length > 0 || inspection.sony.found;
  const signatureCount = foundSignatures.length > 0 ? foundSignatures.length : inspection.sony.found ? 1 : 0;
  const section = el("section", "card sony-card");
  section.append(
    cardHead(
      "Sony Camera Authenticity Solution",
      signatureCount > 1
        ? `${signatureCount} Sony signatures extracted from the C2PA/JUMBF manifests in this file.`
        : "Sony signature, camera certificate and instance signature extracted from the JUMBF bundle.",
      signatureCount > 1
        ? `${signatureCount} signatures detected`
        : found
          ? "Signature detected"
          : "No Sony signature",
      found ? "good" : "bad",
    ),
  );

  if (!found) {
    section.append(
      el(
        "p",
        "empty-state",
        "No Sony signature tree (sony.sig.v1_1 / sony.original.signature) was found in this file.",
      ),
    );
    return section;
  }

  if (signatureCount <= 1) {
    const sony = foundSignatures[0] ?? inspection.sony;
    section.append(renderSonySignatureDetails(sony, inspection));
    return section;
  }

  for (const [index, sony] of foundSignatures.entries()) {
    const subject = sony.certificate?.subject;
    const description = [
      sony.property?.accurateCreationTime,
      sony.manifestLabel,
    ]
      .filter(Boolean)
      .join(" · ");
    section.append(
      collapsible(
        `Signature ${index + 1}${subject ? ` · ${subject}` : ""}`,
        renderSonySignatureDetails(sony, inspection),
        index === 0,
        description || undefined,
      ),
    );
  }

  return section;
}

function renderSonySignatureDetails(
  sony: SonySignatureInfo,
  inspection: MediaInspection,
): HTMLElement {
  const wrapper = el("div", "stack");
  const certificate = sony.certificate;
  const ownNrt = sony.nrtMetaXml
    ? summarizeNonRealTimeMeta(
        sony.nrtMetaXml,
        "c2pa-assertion",
        "C2PA sony.nrt_meta.v1",
      )
    : undefined;
  const nrtModel =
    ownNrt?.modelName ??
    inspection.nrtMeta.find((entry) => entry.modelName)?.modelName;
  const camera = nrtModel ?? certificate?.subject;

  const summaryFacts: Array<[string, string | number | undefined]> = [
    ["Camera", camera],
  ];
  if (sony.manifestLabel) {
    summaryFacts.push(["C2PA manifest", sony.manifestLabel]);
  }
  if (certificate?.subject && certificate.subject !== camera) {
    summaryFacts.push(["Certificate subject", certificate.subject]);
  }
  summaryFacts.push(
    ["Issuer", certificate?.issuer],
    [
      "Signature algorithm",
      sony.signatureDescription?.signatureAlgorithm ??
        sony.certificateDescription?.signatureAlgorithm,
    ],
    ["Signature format", sony.signatureDescription?.signatureFormat],
    ["Signing format", sony.signatureDescription?.formatVersion],
    ["Accurate creation time", sony.property?.accurateCreationTime],
    ["Sync timestamp", sony.property?.syncTimestamp],
    ["Installation ID", sony.property?.installationId],
    ["Certificate type", certificate?.type],
  );

  wrapper.append(facts(summaryFacts));

  const signatures = el("div", "signature-grid");
  signatures.append(
    renderSignatureBlock("Public signature (SPSG)", sony.publicSignature),
    renderSignatureBlock("Instance signature (SISG)", sony.instanceSignature),
  );
  wrapper.append(signatures);

  if (sony.signatureDescription) {
    wrapper.append(
      collapsible(
        "Signature description",
        renderSignatureDescription(sony.signatureDescription),
        true,
      ),
    );
  }

  if (sony.property) {
    wrapper.append(
      collapsible("Camera properties", renderProperty(sony.property), false),
    );
  }

  if (certificate || sony.certificateDescription) {
    wrapper.append(
      collapsible(
        "Certificate",
        renderCertificate(certificate, sony.certificateDescription, sony),
        false,
      ),
    );
  }

  return wrapper;
}

function renderSignatureBlock(label: string, signature: SonyUuidValue | undefined): HTMLElement {
  const block = el("div", "signature-block");
  block.append(el("h3", undefined, label));

  if (!signature) {
    block.append(el("p", "muted", "Not present in this image."));
    return block;
  }

  const meta = el("div", "signature-meta");
  meta.append(
    chip(`${signature.name ?? "signature"} · ${signature.bytes.length} bytes`, "good"),
  );
  if (signature.description) meta.append(chip(signature.description));
  block.append(meta);

  const hex = toHex(signature.bytes);
  block.append(codeBlock(hexDump(signature.bytes, signature.bytes.length), "hex mono"));

  const actions = el("div", "actions");
  actions.append(
    copyButton("Copy hex", hex),
    downloadButton("Download", signature.bytes, `${(signature.name ?? "signature").toLowerCase()}.bin`),
  );
  block.append(actions);

  return block;
}

function renderSignatureDescription(description: SonySignatureDescription): HTMLElement {
  const wrapper = el("div", "stack");
  wrapper.append(
    facts([
      ["Format version", description.formatVersion],
      ["Signature format", description.signatureFormat],
      ["Signature algorithm", description.signatureAlgorithm],
      ["Certificate path", description.certificatePath],
    ]),
  );

  if (description.targetAreaPaths.length > 0) {
    wrapper.append(
      el("h4", undefined, "Signed target areas"),
      renderTargetAreas(description.targetAreaPaths),
    );
  }

  wrapper.append(
    collapsible(
      "Raw JSON",
      codeBlock(JSON.stringify(description.raw, null, 2)),
      false,
    ),
  );

  return wrapper;
}

function renderTargetAreas(areas: SonyTargetArea[]): HTMLElement {
  const wrapper = el("div", "stack");
  const table = el("table", "data-table");
  const thead = el("thead");
  const headRow = el("tr");
  for (const heading of [
    "#",
    "Offset",
    "Size",
    "Area type",
    "Target",
    "Area hash",
    "Hash check",
    "Download",
  ]) {
    headRow.append(el("th", undefined, heading));
  }
  thead.append(headRow);

  const tbody = el("tbody");
  areas.forEach((area, index) => {
    const rowNumber = index + 1;
    const row = el("tr");

    const indexCell = el("td", "mono", String(rowNumber));
    row.append(
      indexCell,
      el("td", "mono", area.offset),
      el("td", "mono", area.size),
      el("td", undefined, area.areaType ?? "—"),
    );

    const targetsCell = el("td", "target-cell");
    for (const target of area.targets) {
      targetsCell.append(el("div", "mono break", target));
    }
    if (area.targets.length === 0) targetsCell.textContent = "—";
    row.append(targetsCell);

    const hashCell = el("td");
    hashCell.append(el("code", "mono break", area.areaHash));
    row.append(hashCell);

    const checkCell = el("td");
    if (area.hashStatus === "verified") {
      checkCell.append(chip("Verified", "good"));
    } else if (area.hashStatus === "mismatch") {
      checkCell.append(chip("Mismatch", "bad"));
    } else {
      checkCell.append(chip("Unresolved", "warn"));
    }
    if (area.computedAreaHash && area.hashStatus !== "verified") {
      checkCell.append(el("code", "mono break", area.computedAreaHash));
    }
    row.append(checkCell);

    const downloadCell = el("td");
    if (area.bytes && rowNumber === 8) {
      const isJpeg =
        area.bytes.length >= 3 &&
        area.bytes[0] === 0xff &&
        area.bytes[1] === 0xd8 &&
        area.bytes[2] === 0xff;
      const extension = isJpeg ? "jpg" : "bin";
      const mimeType = isJpeg ? "image/jpeg" : "application/octet-stream";
      downloadCell.append(
        downloadButton(
          rowNumber === 8 ? "Download trailer" : "Download",
          area.bytes,
          `target-area-${rowNumber}.${extension}`,
          mimeType,
        ),
      );
    } else {
      downloadCell.textContent = "—";
    }
    row.append(downloadCell);

    tbody.append(row);
  });

  table.append(thead, tbody);
  const scroll = el("div", "table-scroll");
  scroll.append(table);
  wrapper.append(scroll);

  const trailer = areas[7];
  if (trailer?.bytes) {
    wrapper.append(
      el(
        "p",
        "muted",
        `Target area 8 is the JPEG trailer after EOI (${formatBytes(
          trailer.bytes.length,
        )}). Use the download button for offline analysis.`,
      ),
    );
  }

  return wrapper;
}

function renderDepthSection(inspection: MediaInspection): HTMLElement | null {
  const signatures =
    inspection.sonySignatures.length > 0
      ? inspection.sonySignatures
      : [inspection.sony];
  let trailerBytes: Uint8Array | undefined;
  for (const sony of signatures) {
    const candidate = sony.signatureDescription?.targetAreaPaths[7];
    if (candidate?.bytes) {
      trailerBytes = candidate.bytes;
      break;
    }
    const originalBytes = sony.originalData?.bytes;
    if (originalBytes) {
      const embeddedTrailer = extractJpegDepthTrailer(originalBytes);
      if (embeddedTrailer) {
        trailerBytes = embeddedTrailer;
        break;
      }
    }
  }
  if (!trailerBytes && inspection.sony.originalData?.bytes) {
    trailerBytes = extractJpegDepthTrailer(inspection.sony.originalData.bytes);
  }
  if (!trailerBytes) return null;

  const analysis = analyzeDepthTrailer(trailerBytes);
  if (!analysis) return null;
  const approximation = approximateDepthFromTrailer(trailerBytes);

  const section = el("section", "card depth-card");
  section.append(
    cardHead(
      "Depth trailer analysis",
      "Experimental 33×23 interpretation of the JPEG depth trailer (target area 8 or embedded original).",
      "Experimental",
      "warn",
    ),
    renderDepthAnalysis(analysis, approximation),
  );
  return section;
}

function renderDepthAnalysis(
  analysis: DepthTrailerAnalysis,
  approximation?: TrailerDepthApproximation,
): HTMLElement {
  const wrapper = el("div", "stack");

  wrapper.append(
    facts([
      ["Magic", analysis.magic],
      [
        "Grid",
        `${analysis.gridWidth} × ${analysis.gridHeight} (${analysis.cellCount} cells)`,
      ],
      ["Grid offset", `0x${analysis.gridStart.toString(16)}`],
      ["Header", `${analysis.headerLength} bytes`],
      ["Non-zero data", formatBytes(analysis.nonzeroLength)],
      [
        "Data after grid",
        analysis.trailingDataLength > 0
          ? formatBytes(analysis.trailingDataLength)
          : "—",
      ],
    ]),
  );

  const legend = el("div", "depth-legend");
  legend.append(document.createTextNode(
        `Cells classes:`
      ));
  for (const entry of analysis.classCounts) {
    const item = el("span", "chip chip-neutral");
    const swatch = el("span", "depth-swatch");
    swatch.style.background = classColor(entry.code);
    item.append(
      swatch,
      document.createTextNode(
        `0x${entry.code.toString(16).padStart(4, "0")} : ${entry.count}`,
      ),
    );
    legend.append(item);
  }
  wrapper.append(legend);

  const scaleBar = el("div", "depth-scale");
  scaleBar.style.background = depthScaleGradient();
  const scaleLegend = el("div", "depth-scale-legend");
  scaleLegend.append(
    el("span", "muted", "0.0 / near"),
    el("span", "muted", "1.0 / far"),
  );
  wrapper.append(scaleBar, scaleLegend);

  const previews = el("div", "depth-previews");
  previews.append(
    renderDepthCanvas("Class map", analysis, (cell) => classColor(cell.code)),
    renderDepthCanvas("Payload high byte · target scale", analysis, (cell) =>
      rgbColor(depthValueToRgb(cell.high / 255)),
    ),
    renderDepthCanvas("Payload low byte · target scale", analysis, (cell) =>
      rgbColor(depthValueToRgb(cell.low / 255)),
    ),
  );
  wrapper.append(previews);

  const actions = el("div", "actions");
  actions.append(
    downloadButton(
      "Download low-byte PGM",
      depthChannelToPgm(analysis, "low"),
      "depth-low-33x23.pgm",
      "image/x-portable-graymap",
    ),
    downloadButton(
      "Download high-byte PGM",
      depthChannelToPgm(analysis, "high"),
      "depth-high-33x23.pgm",
      "image/x-portable-graymap",
    ),
    downloadButton(
      "Download colorized low-byte PPM",
      depthChannelToPpm(analysis, "low"),
      "depth-low-33x23.ppm",
      "image/x-portable-pixmap",
    ),
    downloadButton(
      "Download grid CSV",
      depthGridToCsv(analysis),
      "depth-grid-33x23.csv",
      "text/csv",
    ),
  );
  wrapper.append(actions);

  wrapper.append(
    el(
      "p",
      "muted",
      "The target 3D visualization uses a 33×23 grid with this color scale and an alpha/visibility flag. Colorizing the trailer's low-byte channel with that scale produces a qualitatively plausible depth image; the high-byte channel does not. This suggests the low byte is a depth channel, while the class word and high byte may carry validity/confidence information. The exact mapping is not yet confirmed.",
    ),
  );

  if (approximation) {
    wrapper.append(renderTrailerDepthApproximation(approximation));
  }

  return wrapper;
}

function renderTrailerDepthApproximation(
  approximation: TrailerDepthApproximation,
): HTMLElement {
  const section = el("div", "depth-approx");
  section.append(
    el("h3", undefined, "Approximate depth map from trailer payload"),
    el(
      "p",
      "muted",
      "Empirical 33×23 depth estimate reconstructed from the 16-bit trailer payload words. Cells with class word 0x0000 are kept; all other classes are rendered transparent. It is a close approximation rather than a byte-exact format specification.",
    ),
  );

  const figure = el("figure", "depth-figure depth-approx-figure");
  const canvas = el("canvas", "depth-canvas");
  const raster = renderApproximateDepthRaster(approximation);
  canvas.width = raster.width;
  canvas.height = raster.height;
  canvas.setAttribute("role", "img");
  canvas.setAttribute("aria-label", "Approximate depth from trailer payload");
  const context = canvas.getContext("2d");
  if (context) {
    const imageData = context.createImageData(raster.width, raster.height);
    imageData.data.set(raster.data);
    context.putImageData(imageData, 0, 0);
  }
  figure.append(
    canvas,
    el(
      "figcaption",
      undefined,
      `Approximate depth · ${raster.width}×${raster.height} · payload grid at 0x${approximation.gridStart.toString(16)}`,
    ),
  );
  section.append(figure);

  const actions = el("div", "actions");
  actions.append(
    downloadCanvasPngButton(
      "Download approximate depth PNG",
      canvas,
      "approximate-depth-792x552.png",
    ),
  );
  section.append(actions);
  return section;
}

function downloadCanvasPngButton(
  label: string,
  canvas: HTMLCanvasElement,
  filename: string,
): HTMLButtonElement {
  const button = el("button", "button small", label);
  button.type = "button";
  button.addEventListener("click", () => {
    canvas.toBlob((blob) => {
      if (!blob) return;
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = filename;
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 2000);
    }, "image/png");
  });
  return button;
}

/** Turbo colormap Color scale */
function depthScaleGradient(): string {
  const stops = [
    "rgb(122, 4, 3) 0%",
    "rgb(245, 105, 24) 12.5%",
    "rgb(251, 185, 56) 25%",
    "rgb(201, 239, 52) 37.5%",
    "rgb(116, 254, 93) 50%",
    "rgb(27, 229, 181) 62.5%",
    "rgb(53, 171, 248) 75%",
    "rgb(70, 98, 216) 87.5%",
    "rgb(48, 18, 59) 100%",
  ];
  return `linear-gradient(90deg, ${stops.join(", ")})`;
}


function rgbColor(rgb: [number, number, number]): string {
  return `rgb(${rgb[0]} ${rgb[1]} ${rgb[2]})`;
}

function renderDepthCanvas(
  label: string,
  analysis: DepthTrailerAnalysis,
  color: (cell: DepthCell) => string,
): HTMLElement {
  const figure = el("figure", "depth-figure");
  const canvas = el("canvas", "depth-canvas");
  canvas.width = analysis.gridWidth;
  canvas.height = analysis.gridHeight;
  canvas.setAttribute("role", "img");
  canvas.setAttribute("aria-label", label);

  const context = canvas.getContext("2d");
  if (context) {
    for (const cell of analysis.cells) {
      context.fillStyle = color(cell);
      context.fillRect(cell.column, cell.row, 1, 1);
    }
  }

  figure.append(canvas, el("figcaption", undefined, label));
  return figure;
}

function classColor(code: number): string {
  switch (code) {
    case 0x9d9a:
      return "#3b82f6";
    case 0x9d0c:
      return "#ec4899";
    case 0x0000:
      return "#334155";
    default: {
      const hue = ((code & 0xff) * 137.508) % 360;
      return `hsl(${hue.toFixed(1)} 70% 55%)`;
    }
  }
}



function renderProperty(property: SonyProperty): HTMLElement {
  const wrapper = el("div", "stack");
  wrapper.append(
    facts([
      ["Accurate creation time", property.accurateCreationTime],
      ["Sync timestamp", property.syncTimestamp],
      ["Installation ID", property.installationId],
      ["Time sync filler", property.tsfiller],
    ]),
    collapsible("Raw JSON", codeBlock(JSON.stringify(property.raw, null, 2)), false),
  );
  return wrapper;
}

function renderCertificate(
  certificate: SonyCertificate | undefined,
  description: SonyCertificateDescription | undefined,
  sony: MediaInspection["sony"],
): HTMLElement {
  const wrapper = el("div", "stack");
  wrapper.append(
    facts([
      ["Issuer", certificate?.issuer],
      ["Issuer ID", certificate?.issuerId],
      ["Subject", certificate?.subject],
      ["Unique ID", certificate?.uniqueId],
      ["Type", certificate?.type],
      ["Format version", certificate?.formatVersion ?? description?.formatVersion],
      ["Certificate format", description?.certificateFormat],
      ["Signature algorithm", description?.signatureAlgorithm],
      ["IV", certificate?.iv],
      ["Individual public key hash", certificate?.individualPubkeyHash],
    ]),
  );

  const binaries = el("div", "signature-grid");
  if (sony.encryptedPublicKey) {
    binaries.append(renderBinaryCard("Encrypted public key (EPKY)", sony.encryptedPublicKey));
  }
  if (sony.signedPrivateCertificate) {
    binaries.append(
      renderBinaryCard("Signed private certificate (SPCT)", sony.signedPrivateCertificate),
    );
  }
  if (binaries.childElementCount > 0) {
    wrapper.append(el("h4", undefined, "Certificate material"), binaries);
  }

  if (certificate) {
    wrapper.append(
      collapsible(
        "Raw JSON",
        codeBlock(JSON.stringify(certificate.raw, null, 2)),
        false,
      ),
    );
  }

  return wrapper;
}

function renderBinaryCard(label: string, value: SonyUuidValue): HTMLElement {
  const block = el("div", "signature-block");
  block.append(el("h3", undefined, label));
  block.append(
    el("div", "signature-meta"),
    chip(`${value.name ?? "binary"} · ${value.bytes.length} bytes`),
  );
  block.append(codeBlock(hexDump(value.bytes, 96), "hex mono"));
  const actions = el("div", "actions");
  actions.append(
    downloadButton(
      "Download",
      value.bytes,
      `${(value.name ?? "binary").toLowerCase()}.bin`,
    ),
  );
  block.append(actions);
  return block;
}

/* -------------------------------------------------------------------------- */
/* NonRealTimeMeta / MP4 structure                                            */
/* -------------------------------------------------------------------------- */

function renderNonRealTimeMeta(inspection: MediaInspection): HTMLElement | null {
  const entries = inspection.nrtMeta;
  if (entries.length === 0 && inspection.kind !== "mp4") return null;

  const section = el("section", "card nrt-card");
  section.append(
    cardHead(
      "NonRealTimeMeta XML",
      "Sony professional-disc metadata from the MP4 meta box and the C2PA sony.nrt_meta.v1 assertion.",
      entries.length > 0
        ? `${entries.length} document${entries.length === 1 ? "" : "s"}`
        : "Not found",
      entries.length > 0 ? "good" : "warn",
    ),
  );

  if (entries.length === 0) {
    section.append(
      el("p", "empty-state", "No NonRealTimeMeta XML was found in this file."),
    );
    return section;
  }

  for (const entry of entries) {
    const wrapper = el("div", "nrt-entry");
    const head = el("div", "nrt-head");
    head.append(el("h3", undefined, entry.label), chip(entry.source, "good"));
    wrapper.append(head);

    const device = [entry.manufacturer, entry.modelName].filter(Boolean).join(" ");
    const video = entry.videoCodec
      ? `${entry.videoCodec}${
          entry.pixel ? ` · ${entry.pixel}×${entry.numOfVerticalLine ?? "?"}` : ""
        }`
      : undefined;

    wrapper.append(
      facts([
        ["Device", device || undefined],
        ["Serial number", entry.serialNo],
        ["Creation date", entry.creationDate],
        ["Last update", entry.lastUpdate],
        ["Duration", entry.duration ? `${entry.duration} frames` : undefined],
        ["Video format", video],
        ["Frame rate", entry.captureFps],
        ["Audio channels", entry.audioChannels],
        ["Target material UMID", entry.targetMaterialUmid],
        [
          "XML offset",
          entry.offset !== undefined ? `0x${entry.offset.toString(16)}` : undefined,
        ],
      ]),
    );

    wrapper.append(collapsible("Raw XML", codeBlock(entry.xml), false));
    const actions = el("div", "actions");
    actions.append(
      downloadButton(
        "Download XML",
        new TextEncoder().encode(entry.xml),
        "NonRealTimeMeta.xml",
        "application/xml",
      ),
    );
    wrapper.append(actions);
    section.append(wrapper);
  }

  return section;
}

function renderMp4Structure(mp4: Mp4ScanResult): HTMLElement {
  const section = el("section", "card");
  section.append(
    cardHead(
      "MP4 structure",
      "Top-level ISO BMFF boxes found by the range scanner. mdat/free payloads are skipped.",
      `${mp4.topLevelBoxes.length} boxes`,
    ),
  );

  const table = el("table", "data-table");
  const thead = el("thead");
  const headRow = el("tr");
  for (const heading of ["Offset", "Size", "Type", "UUID / notes"]) {
    headRow.append(el("th", undefined, heading));
  }
  thead.append(headRow);

  const tbody = el("tbody");
  for (const box of mp4.topLevelBoxes) {
    const row = el("tr");
    row.append(
      el("td", "mono", `0x${box.offset.toString(16)}`),
      el("td", "mono", formatBytes(box.size)),
      el("td", "mono", box.type.trim() || box.type),
      el("td", "mono break", mp4BoxNote(box, mp4)),
    );
    tbody.append(row);
  }
  table.append(thead, tbody);
  section.append(table);

  if (mp4.c2pa.length > 0) {
    section.append(el("h4", undefined, "C2PA manifests"));
    for (const manifest of mp4.c2pa) {
      section.append(
        facts([
          ["UUID", manifest.uuid],
          ["Purpose", manifest.purpose],
          ["JUMBF offset", `0x${manifest.offset.toString(16)}`],
          ["JUMBF size", formatBytes(manifest.bytes.length)],
        ]),
      );
    }
  }

  return section;
}

function mp4BoxNote(box: Mp4Box, mp4: Mp4ScanResult): string {
  if (box.type === "ftyp" && mp4.majorBrand) return `brand ${mp4.majorBrand}`;
  if (box.uuid === C2PA_BMFF_UUID) return `C2PA manifest (${C2PA_BMFF_UUID})`;
  if (box.type === "meta") return "Sony metadata container";
  if (box.type === "mdat") return "media payload (skipped)";
  if (box.type === "free" || box.type === "skip") return "padding (skipped)";
  if (box.uuid) return box.uuid;
  return "—";
}

/* -------------------------------------------------------------------------- */
/* Image previews                                                             */
/* -------------------------------------------------------------------------- */

function renderPreviews(
  inspection: MediaInspection,
  options: RenderOptions,
): HTMLElement | null {
  const grid = el("div", "preview-grid");

  if (inspection.kind === "jpeg" && options.fileUrl) {
    grid.append(
      renderFigure("Uploaded image", options.fileUrl, options.fileName, undefined),
    );
  }

  const original = inspection.sony.originalData;
  if (original) {
    const blob = new Blob([new Uint8Array(original.bytes)], { type: original.mimeType });
    const url = objectUrl(blob);
    const figure = renderFigure(
      "Embedded original (sony.original.data)",
      url,
      "sony-original-data.jpg",
      formatBytes(original.bytes.length),
    );
    //const actions = el("div", "actions");
   // figure.append(actions);
    grid.append(figure);
  } else if (inspection.sony.thumbnail) {
    const thumbnail = inspection.sony.thumbnail;
    const extension = thumbnail.mimeType === "image/png" ? "png" : "jpg";
    const blob = new Blob([new Uint8Array(thumbnail.bytes)], {
      type: thumbnail.mimeType,
    });
    const url = objectUrl(blob);
    const figure = renderFigure(
      "C2PA claim thumbnail",
      url,
      `c2pa-thumbnail.${extension}`,
      formatBytes(thumbnail.bytes.length),
    );
    grid.append(figure);
  }

  if (grid.childElementCount === 0) return null;

  const section = el("section", "card");
  section.append(
    cardHead(
      "Images",
      "The uploaded JPEG and/or the preview embedded in the C2PA/Sony metadata.",
    ),
    grid,
  );
  return section;
}

function renderFigure(
  caption: string,
  url: string,
  downloadName: string,
  meta: string | undefined,
): HTMLElement {
  const figure = el("figure", "preview");
  const image = el("img");
  image.src = url;
  image.alt = caption;
  image.loading = "lazy";
  const figcaption = el("figcaption");
  figcaption.append(el("span", undefined, caption));
  if (meta) figcaption.append(el("span", "muted", meta));
  const link = el("a", "button small", "Open image");
  link.href = url;
  link.download = downloadName;
  figcaption.append(link);
  figure.append(image, figcaption);
  return figure;
}

/* -------------------------------------------------------------------------- */
/* JUMBF tree                                                                 */
/* -------------------------------------------------------------------------- */

function renderTree(inspection: MediaInspection): HTMLElement {
  const section = el("section", "card tree-card");
  section.append(
    cardHead(
      "JUMBF structure",
      "Every box parsed from the APP11 segments or MP4 C2PA manifest, including Sony UUID payloads.",
      `${inspection.boxes.length} top-level`,
    ),
  );

  if (inspection.boxes.length === 0) {
    section.append(
      el("p", "empty-state", "No JUMBF boxes were found in this file."),
    );
    return section;
  }

  const tree = el("div", "tree");
  for (const box of inspection.boxes) {
    tree.append(renderTreeNode(box, 0));
  }
  section.append(tree);
  return section;
}

function renderTreeNode(box: JumbfBox, depth: number): HTMLElement {
  const details = el("details", "tree-node");
  details.open = depth < 1;

  const summary = el("summary", "tree-summary");
  summary.append(
    chip(box.typeName || box.type, box.type === "jumb" ? "good" : "neutral"),
  );
  if (box.label && box.label !== box.typeName) {
    summary.append(el("span", "tree-label", box.label));
  } else if (!box.label) {
    summary.append(el("span", "tree-label muted", printableType(box.type)));
  }
  summary.append(el("span", "tree-size", formatBytes(box.size)));
  if (box.description) {
    summary.append(el("span", "tree-uuid mono", box.description.uuid.slice(0, 8)));
  }
  details.append(summary);

  const body = el("div", "tree-body");
  body.append(renderBoxMeta(box));

  if (box.payload) {
    body.append(renderPayload(box));
  }

  if (box.children.length > 0) {
    const children = el("div", "tree-children");
    for (const child of box.children) {
      children.append(renderTreeNode(child, depth + 1));
    }
    body.append(children);
  }

  details.append(body);
  return details;
}

function renderBoxMeta(box: JumbfBox): HTMLElement {
  const wrapper = el("div", "box-meta");
  const entries: Array<[string, string | number | undefined]> = [
    ["Type", `${box.typeName} (${printableType(box.type)})`],
    ["Offset", `0x${box.offset.toString(16)}`],
    ["Size", `${formatBytes(box.size)} (${box.size} bytes)`],
    ["Header", `${box.headerSize} bytes`],
    ["Payload", formatBytes(box.payloadLength)],
  ];
  if (box.contentType) entries.push(["Content type", box.contentType]);
  if (box.paddingBytes > 0) entries.push(["Padding", `${box.paddingBytes} bytes`]);
  wrapper.append(facts(entries));

  if (box.description) {
    wrapper.append(renderDescription(box.description));
  }

  return wrapper;
}

function renderDescription(description: JumbfDescription): HTMLElement {
  const wrapper = el("div", "description-meta");
  wrapper.append(el("h4", undefined, "Description box"));
  wrapper.append(
    facts([
      ["UUID", description.uuid],
      ["Type", description.typeName],
      ["Label", description.label],
      [
        "Toggles",
        describeToggles(description.toggles).join(", ") +
          ` (0x${description.toggles.raw.toString(16).padStart(2, "0")})`,
      ],
      ["ID", description.id],
      ["Hash", description.hash ? formatBytes(description.hash.length) : undefined],
      [
        "Private data",
        description.privateData ? formatBytes(description.privateData.length) : undefined,
      ],
    ]),
  );
  return wrapper;
}

function renderPayload(box: JumbfBox): HTMLElement {
  const payload = box.payload;
  if (!payload) return el("div");

  switch (payload.kind) {
    case "json":
      return collapsible(
        "JSON payload",
        codeBlock(JSON.stringify(payload.value, null, 2)),
        true,
      );

    case "text":
      return collapsible("Text payload", codeBlock(payload.value), false);

    case "uuid":
      return renderUuidPayload(payload.value);

    case "binary": {
      const wrapper = el("div", "stack");
      const note =
        box.type === "cbor"
          ? "CBOR payload (not decoded) — shown as raw bytes."
          : `Binary payload (${box.typeName}).`;
      wrapper.append(el("p", "muted", note));

      if (payload.value.length === 0) {
        wrapper.append(el("p", "muted", "Empty payload."));
      } else if (isProbablyZero(payload.value)) {
        wrapper.append(
          el(
            "p",
            "muted",
            `${formatBytes(payload.value.length)} of zero padding — hex dump skipped.`,
          ),
        );
      } else {
        wrapper.append(codeBlock(hexDump(payload.value, 256), "hex mono"));
        if (payload.value.length > 256) {
          wrapper.append(
            el(
              "p",
              "muted",
              `Showing the first 256 of ${formatBytes(payload.value.length)}.`,
            ),
          );
        }
      }

      const actions = el("div", "actions");
      actions.append(
        downloadButton(
          "Download payload",
          payload.value,
          `${(box.label || box.type.trim() || "payload").replace(/[^\w.-]+/g, "_")}.bin`,
        ),
      );
      if (payload.value.length <= 4096) {
        actions.append(copyButton("Copy hex", toHex(payload.value)));
      }
      wrapper.append(actions);
      return wrapper;
    }
  }
}

function renderUuidPayload(payload: UuidPayload): HTMLElement {
  const wrapper = el("div", "stack");

  const meta = el("div", "signature-meta");
  if (payload.name) {
    meta.append(chip(`${payload.name}${payload.description ? ` · ${payload.description}` : ""}`, "good"));
  }
  meta.append(el("code", "mono", payload.uuid));
  wrapper.append(meta);

  if (payload.jumbf?.length) {
    wrapper.append(
      el(
        "p",
        "muted",
        `Nested JUMBF tree (${payload.jumbf.length} top-level box${payload.jumbf.length === 1 ? "" : "es"}).`,
      ),
    );
    const nested = el("div", "tree tree-nested");
    for (const box of payload.jumbf) {
      nested.append(renderTreeNode(box, 1));
    }
    wrapper.append(nested);
  } else if (payload.body.length === 0) {
    wrapper.append(el("p", "muted", "Empty UUID body."));
  } else if (isProbablyZero(payload.body)) {
    wrapper.append(
      el(
        "p",
        "muted",
        `${formatBytes(payload.body.length)} of zero padding — hex dump skipped.`,
      ),
    );
  } else {
    wrapper.append(codeBlock(hexDump(payload.body, 256), "hex mono"));
    if (payload.body.length > 256) {
      wrapper.append(
        el(
          "p",
          "muted",
          `Showing the first 256 of ${formatBytes(payload.body.length)}.`,
        ),
      );
    }
  }

  const actions = el("div", "actions");
  actions.append(
    downloadButton(
      "Download body",
      payload.body,
      `${(payload.name ?? "uuid").toLowerCase()}-body.bin`,
    ),
  );
  if (payload.body.length <= 4096) {
    actions.append(copyButton("Copy hex", toHex(payload.body)));
  }
  wrapper.append(actions);

  return wrapper;
}

function printableType(code: string): string {
  return Array.from(code, (char) => {
    const value = char.charCodeAt(0);
    return value >= 0x20 && value <= 0x7e
      ? char
      : `\\x${value.toString(16).padStart(2, "0")}`;
  }).join("");
}
