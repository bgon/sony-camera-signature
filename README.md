# Sony Authenticity Signature 1.0

An unofficial, reverse-engineered specification of the Sony Authenticity Signature, the cryptographic metadata produced by Sony cameras for the Sony Camera Authenticity Solution and embedded within JPEG, ISO Base Media File Format (MP4), and C2PA-wrapped assets.

Includes a reference implementation built as a Vite + TypeScript browser application for inspecting and parsing Sony media signatures client-side.

## Specification
See [specifications.md](specifications.md)

## Browser Application
Everything runs locally in the browser. No file data is uploaded anywhere.

### Quick start

```bash
npm install
npm run dev
```

Open the printed URL, then drop a JPEG or MP4 onto the page. Two buttons load the bundled samples:

- **Load JPEG Example** — `public/samples/ILCE-1M2.JPG`
- **Load MP4 Example** — `public/samples/PXW-Z300.mp4`

Production build:

```bash
npm run build
npm run preview
```

Tests and type checking:

```bash
npm test
npm run typecheck
```

### What the app shows

- **Summary** — container type, image dimensions or MP4 brand, APP11 fragment
  count / C2PA manifest size, NonRealTimeMeta document count, Sony signature
  status.
- **Sony Camera Authenticity Solution** — camera model, certificate subject,
  issuer, signature algorithm, creation/sync timestamps, installation ID. When a
  C2PA manifest store contains multiple manifests with their own
  `sony.original.signature`, every signature is extracted and listed separately.
- **Signatures** — the `SPSG` public signature and `SISG` instance signature
  (64 bytes for ECDSA, 512 bytes for the RSA variant), with hex copy/download.
- **Signature description** — format version, signed target areas and declared
  hashes. Each area hash is recomputed as SHA-256 and shown as **Verified**,
  **Mismatch**, or **Unresolved**. When present, target area 8 is exposed as
  the JPEG trailer after EOI for offline analysis and download.
- **Certificate** — issuer IDs, unique ID, IV, public-key hash, the `EPKY`
  encrypted public key and `SPCT` signed private certificate.
- **NonRealTimeMeta XML** — every `NonRealTimeMeta` document found, with parsed
  fields (device, serial, creation date, duration, UMID, video format, frame
  rate, audio channels) and the raw XML.
- **Images** — the uploaded JPEG and/or the embedded `sony.original.data`
  image or C2PA claim thumbnail.
- **MP4 structure** — top-level ISO BMFF boxes and the C2PA manifest location.
- **JUMBF structure** — the full box tree, including nested `sony.sig.v1_1`
  trees and `sony.nrt_meta.v1` assertions.
- **Depth trailer analysis** — experimental 33x23 grid parser for target area 8,
  with class-map and payload-byte previews plus PGM/CSV downloads. An empirical
  depth approximation is reconstructed from the trailer payload words.


### How it works

```
JPEG ── src/jpeg.ts ─ APP11 scan + fragment reassembly ─┐
                                                        ├─ src/jumbf.ts ── JUMBF tree
MP4  ── src/mp4.ts  ── ISO BMFF range scan ─────────────┤
         ├ C2PA uuid box → JUMBF                        │
         └ meta/xml, meta/idat → NonRealTimeMeta XML    │
                                                        ▼
                                              src/inspect.ts
                                        Sony signature + NRT extraction
                                                        │
                                              src/render.ts / src/main.ts
```

### JPEG APP11 fragmentation

Sony stores the C2PA bundle in many APP11 segments. Each segment starts with:

```
"JP" | box instance (u16) | packet sequence (u32) | box header | chunk
```

Every fragment repeats the fragmented box header. `src/jpeg.ts` groups segments
by instance, sorts by sequence, compares headers and strips repeats before
parsing the resulting JUMBF stream.

### MP4 range scanning

`src/mp4.ts` works through a `ByteSource`, so the browser only reads:

- the top-level box headers,
- the C2PA `uuid` box (typically tens of KB),
- `moov`/`meta` containers (small),
- `meta/xml` and `meta/idat` payloads.

Large `mdat`/`free` boxes are skipped entirely, keeping large captures cheap
to inspect. The C2PA manifest is located inside
the ISO BMFF `uuid` box with extended type
`d8fec3d6-1b0e-483c-9297-5828877ec481`, after a `version + "manifest"` wrapper.


### Depth trailer analysis
![Sony signature structure diagram](public/depth_trailer_analysis.png)

Sensor-based depth map: [Sony's Camera Authenticity Solution report](https://cameraverify.sony.net/report/page/kKmszmMMMXgiG6ASbQ8g83ch4eAa1UiGSF09HJ2PQu6djxO459ZZxNOrSY3uT85E), image credits: [Nick Didlick Photography](https://alphasports.pro/the-truth-is-out-there-sony-image-verification/)

Sony's standalone JPEG signatures carry a `0xD000`-byte trailer in target area 8.
The current analysis finds a 759-record grid (33x23) after a short header:

- header magic `55 26 11 05`
- 16-bit class word per cell: mostly `0x9d9a`, `0x9d0c`, or `0x0000`
- 16-bit payload word per cell, with separate high/low byte channels
- trailing data after the grid, not yet decoded

The exact meaning of the class codes and byte channels is still experimental.
The viewer exposes the inferred structure so it can be inspected and exported.

The viewer also includes an **empirical trailer-payload depth approximation**.
It reconstructs a 33x23 colorized depth map from the 16-bit payload words using
calibration tables. The model uses the second payload byte as a base-level lookup
and the first byte as an additive offset, with saturated zero/far bands. Only
cells whose class word is `0x0000` are rendered; all other class words are left
transparent, matching the final depth plot. It is a very close approximation
rather than a byte-exact format specification.

For C2PA-wrapped JPEGs, where target area 8 is not exposed as a standalone
byte range, the viewer searches the embedded original (`sony.original.data`
JPEG bytes) for the `55 26 11 05 00` depth trailer magic and extracts the
trailer from there.


### Test samples

`public/samples/ILCE-1M2.JPG`:

- 25 APP11 fragments, one reassembled 1,576,468-byte `c2pa` superbox,
- embedded original image (`sony.original.data`, 347,701 bytes) containing the
  `0xD000` depth trailer,
- nested `sony.sig.v1_1` original signature tree,
- two JUMBF signed target areas, both hash-verified,
- certificate subject `ILCE-1M2`.

`public/samples/PXW-Z300.mp4`:

- `mp42` MP4 with a C2PA manifest in one top-level `uuid` box,
- six manifests, each carrying a `sony.sig.v1_1` tree (subject `MODEL`),
- two hash-verified target areas per signature (`c2pa.hash.bmff.v3` and
  `sony.add_asst_1`),
- six `sony.nrt_meta.v1` NonRealTimeMeta XML assertions for device
  `Sony PXW-Z300`, serial `1100249`, codec
  `HEVC_Proxy_1920_1080_M10P@L4MT`.


### Specification Edits

The full `specifications.md` document is rendered to a body-only HTML fragment
with `marked` and `js-yaml` by `scripts/build-spec.mjs`, then embedded directly
in `index.html` between the `SPEC:START` / `SPEC:END` markers.

After editing the specification, regenerate the modal content and  downloadable PDF with:

```bash
npm run build:spec
```



### Limitations

- The app **parses and displays** metadata and verifies SHA-256 target-area
  hashes offline; it does not cryptographically verify the `SPSG`/`SISG`
  signatures or certificate trust chain.
- JSON payloads are decoded. CBOR payloads (C2PA claim/signature) are shown as
  raw bytes because no CBOR decoder is bundled.
- MP4 support covers the ISO BMFF C2PA `uuid` manifest box plus
  `meta/xml`/`meta/idat` NonRealTimeMeta. Other metadata carriers are not
  searched.
- JPEG support covers APP11 JUMBF transport.
