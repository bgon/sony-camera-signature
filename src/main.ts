import "./style.css";
import { formatBytes } from "./hex";
import { inspectMedia, type MediaInspection } from "./inspect";
import { renderInspection } from "./render";
import type { ByteSource } from "./source";

const app = document.querySelector<HTMLDivElement>("#app");
if (!app) throw new Error("Missing #app element.");

app.innerHTML = `
  <div class="app-shell">
    <header class="hero">
      <div class="hero-copy">
        <p class="eyebrow">Inspect what proves a photo or video was captured by a Sony camera</p>
        <h1>Sony Camera Authenticity Solution Inspector</h1>
    
        <p class="lede">
          Drop a Sony JPEG or MP4 to inspect its C2PA JUMBF bundle, Sony signature,
          camera certificate, 3D Depth and NonRealTimeMeta XML. Everything is parsed locally
          in your browser.
        </p>

        <span class="footer-links">
          <a href="#specification" id="spec-link">Sony Authenticity Signature 1.0 specification</a>
          <a
            href="/Sony Authenticity Signature 1.0 - specifications.pdf"
            download="Sony Authenticity Signature 1.0 - specifications.pdf"
            id="spec-pdf-link"
            >(PDF)</a
          >
        </span>
     
      </div>
  <figure class="top-figure">
      <img
        src="/approximate_depth_map.png"
        width="256"
        alt="Approximate depth map from the trailer payload"
      />
      <figcaption>Approximate depth map from the trailer payload, image credits: <a href="https://alphasports.pro/the-truth-is-out-there-sony-image-verification/">Nick Didlick</a></figcaption>
    </figure>
    </header>

    <main>
      <section
        class="dropzone"
        id="dropzone"
        tabindex="0"
        role="button"
        aria-label="Choose a JPEG or MP4 file"
      >
        <input
          id="file-input"
          type="file"
          accept="image/jpeg,video/mp4,.jpg,.jpeg,.mp4"
          hidden
        />
        <div class="dropzone-inner">
          <div class="dropzone-icon" aria-hidden="true">🖼️</div>
          <p><strong>Drop a JPEG or MP4 here</strong> or click to browse</p>
        </div>
      </section>

      <div class="toolbar" id="toolbar"></div>
      <div class="status" id="status" role="status" aria-live="polite" hidden></div>
      <div class="results" id="results"></div>
    </main>

    <footer class="footer">

    </footer>
  </div>
`;

const dropzone = mustFind<HTMLElement>("#dropzone");
const fileInput = mustFind<HTMLInputElement>("#file-input");
const status = mustFind<HTMLElement>("#status");
const results = mustFind<HTMLElement>("#results");
const toolbar = mustFind<HTMLElement>("#toolbar");

const specDialog = document.querySelector<HTMLDialogElement>("#specification");
const specLink = document.querySelector<HTMLAnchorElement>("#spec-link");
const specClose = document.querySelector<HTMLButtonElement>("#spec-close");

function openSpecification(): void {
  if (!specDialog || specDialog.open) return;
  if (typeof specDialog.showModal === "function") {
    specDialog.showModal();
  } else {
    specDialog.setAttribute("open", "");
  }
}

function closeSpecification(): void {
  if (!specDialog) return;
  if (typeof specDialog.close === "function") {
    specDialog.close();
  } else {
    specDialog.removeAttribute("open");
  }
}

specLink?.addEventListener("click", (event) => {
  event.preventDefault();
  openSpecification();
});

specClose?.addEventListener("click", closeSpecification);

specDialog?.addEventListener("click", (event) => {
  if (event.target === specDialog) closeSpecification();
});

if (window.location.hash === "#specification") {
  openSpecification();
}

let currentFileUrl: string | undefined;

fileInput.addEventListener("change", () => {
  const file = fileInput.files?.[0];
  fileInput.value = "";
  if (file) void handleFile(file);
});

dropzone.addEventListener("click", () => fileInput.click());
dropzone.addEventListener("keydown", (event) => {
  if (event.key === "Enter" || event.key === " ") {
    event.preventDefault();
    fileInput.click();
  }
});

for (const type of ["dragenter", "dragover"]) {
  dropzone.addEventListener(type, (event) => {
    event.preventDefault();
    dropzone.classList.add("dragging");
  });
}

dropzone.addEventListener("dragleave", (event) => {
  if (event.target === dropzone) dropzone.classList.remove("dragging");
});

dropzone.addEventListener("drop", (event) => {
  event.preventDefault();
  dropzone.classList.remove("dragging");
  const file = event.dataTransfer?.files?.[0];
  if (file) void handleFile(file);
});

window.addEventListener("dragover", (event) => event.preventDefault());
window.addEventListener("drop", (event) => event.preventDefault());

toolbar.append(
  createSampleButton(
    "Load JPEG Example",
    "/samples/ILCE-1M2.JPG",
    "ILCE-1M2.JPG",
    "image/jpeg",
  ),
  createSampleButton(
    "Load MP4 Example",
    "/samples/PXW-Z300.mp4",
    "PXW-Z300.mp4",
    "video/mp4",
  ),
);

async function handleFile(file: File): Promise<void> {
  setStatus(`Reading ${file.name}…`, "info");

  try {
    await nextFrame();

    setStatus("Parsing container / C2PA / JUMBF…", "info");
    await nextFrame();

    const inspection = await inspectMedia(fileSource(file));

    if (currentFileUrl) URL.revokeObjectURL(currentFileUrl);
    currentFileUrl = URL.createObjectURL(file);

    renderInspection(results, inspection, {
      fileName: file.name,
      fileSize: file.size,
      fileUrl: currentFileUrl,
    });

    updateStatusAfterParse(inspection);

    results.scrollIntoView({ behavior: "smooth", block: "start" });
  } catch (error) {
    setStatus(`Could not parse this file: ${messageOf(error)}`, "error");
  }
}

function createSampleButton(
  label: string,
  url: string,
  fileName: string,
  mimeType: string,
): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "button ghost";
  button.textContent = label;
  button.addEventListener("click", () => void loadSample(button, url, fileName, mimeType));
  return button;
}

async function loadSample(
  button: HTMLButtonElement,
  url: string,
  fileName: string,
  mimeType: string,
): Promise<void> {
  button.disabled = true;
  setStatus(`Loading ${fileName}…`, "info");

  try {
    const response = await fetch(url);
    if (!response.ok) {
      throw new Error(`HTTP ${response.status} ${response.statusText}`);
    }
    const blob = await response.blob();
    const file = new File([blob], fileName, { type: mimeType });
    await handleFile(file);
  } catch (error) {
    setStatus(
      `Could not load ${fileName}: ${messageOf(error)}. Drag the file in instead.`,
      "error",
    );
  } finally {
    button.disabled = false;
  }
}

function updateStatusAfterParse(inspection: MediaInspection): void {
  if (inspection.kind === "unknown") {
    setStatus(
      "Unsupported file type; expected a JPEG or ISO BMFF/MP4 file.",
      "error",
    );
    return;
  }

  const signatureCount = inspection.sonySignatures.filter((entry) => entry.found).length;
  const sonyFound = signatureCount > 0 || inspection.sony.found;

  if (!sonyFound) {
    setStatus(
      `${inspection.kind === "mp4" ? "MP4" : "JPEG"} parsed, but no Sony signature tree was found in its C2PA/JUMBF data.`,
      "warn",
    );
    return;
  }

  const nrtModel = inspection.nrtMeta.find((entry) => entry.modelName)?.modelName;
  const camera =
    nrtModel ?? inspection.sony.certificate?.subject ?? "unknown camera";
  const signatureLabel =
    signatureCount > 1
      ? `${signatureCount} Sony signatures detected`
      : "Sony signature detected";

  if (inspection.kind === "mp4" && inspection.mp4) {
    const manifestBytes = inspection.mp4.c2pa.reduce(
      (sum, manifest) => sum + manifest.bytes.length,
      0,
    );
    const nrtCount = inspection.nrtMeta.length;
    setStatus(
      `${signatureLabel} (${camera}) · MP4 · ${formatBytes(
        manifestBytes,
      )} C2PA manifest · ${nrtCount} NonRealTimeMeta XML document${nrtCount === 1 ? "" : "s"
      }.`,
      "good",
    );
    return;
  }

  if (inspection.jpeg) {
    const fragments = inspection.jpeg.app11.length;
    const jumbfBytes = inspection.jpeg.groups.reduce(
      (sum, group) => sum + group.bytes.length,
      0,
    );
    setStatus(
      `${signatureLabel} (${camera}) · ${fragments} APP11 fragment${fragments === 1 ? "" : "s"
      } · ${formatBytes(jumbfBytes)} of JUMBF data.`,
      "good",
    );
    return;
  }

  setStatus(`${signatureLabel} (${camera}).`, "good");
}

function fileSource(file: File): ByteSource {
  return {
    size: file.size,
    read: async (offset: number, length: number): Promise<Uint8Array> => {
      if (offset >= file.size) return new Uint8Array(0);
      const end = Math.min(offset + length, file.size);
      const buffer = await file.slice(offset, end).arrayBuffer();
      return new Uint8Array(buffer);
    },
  };
}

function setStatus(message: string, tone: "info" | "good" | "warn" | "error"): void {
  status.hidden = false;
  status.className = `status status-${tone}`;
  status.textContent = message;
}

function mustFind<T extends Element>(selector: string): T {
  const element = document.querySelector<T>(selector);
  if (!element) throw new Error(`Missing ${selector} element.`);
  return element;
}

function nextFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
