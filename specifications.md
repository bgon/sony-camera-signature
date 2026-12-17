---
# PDF Layout, for use with pandoc if needed
title: "Sony Authenticity Signature 1.0"
subtitle: "Reverse-Engineered Specification"
author: "Bertrand Gondouin"
date: "2026-12-17"
version: "1.0.0"

# Layout & Typography
documentclass: article
geometry:
  - margin=22mm
fontsize: 10pt
linestretch: 1.15
colorlinks: true
linkcolor: NavyBlue
urlcolor: NavyBlue
toccolor: black
monofont: "DejaVu Sans Mono"
mainfont: "DejaVu Sans"

# Table of Contents
toc: true
toc-depth: 3
toc-title: "Table of Contents"

# Code & Tables
listings: false

header-includes:
  # Colors & Headers/Footers
  - \usepackage[dvipsnames]{xcolor}
  - \usepackage{fancyhdr}
  - \pagestyle{fancy}
  - \fancyhf{}
  - \fancyhead[L]{\small\textcolor{gray}{Sony Authenticity Signature 1.0}}
  - \fancyhead[R]{\small\textcolor{gray}{v1.0.0}}
  - \fancyfoot[L]{\small\textcolor{gray}{This document is not published, endorsed, or supported by Sony}}
  - \fancyfoot[R]{\small\thepage}
  - \renewcommand{\headrulewidth}{0.4pt}
  - \renewcommand{\footrulewidth}{0.4pt}
  - \usepackage[dvipsnames]{xcolor}
  - \usepackage{fvextra}

  # Define border and subtle fill colors
  - \definecolor{inlineborder}{HTML}{A9B3C1} # Subtle slate gray border
  - \definecolor{inlinebg}{HTML}{F8FAFC}     # Very light background (use {FFFFFF} for pure white)

  # 2. Border for \texttt{...} (used in headings/tables)
  - \setlength{\fboxsep}{1.5pt}
  - \setlength{\fboxrule}{0.4pt}
  - \let\oldtexttt\texttt
  - \renewcommand{\texttt}[1]{\fcolorbox{inlineborder}{inlinebg}{\oldtexttt{#1}}}

  # Put TOC on its own page
  - \usepackage{etoolbox}
  - \pretocmd{\tableofcontents}{\clearpage}{}{}
  - \apptocmd{\tableofcontents}{\clearpage}{}{}

  # Clean Table Styling (booktabs + spacing)
  - \usepackage{booktabs}
  - \renewcommand{\arraystretch}{1.25}

  # Fix inline code in headings / bookmarks safely
  - \providecommand{\passthrough}[1]{#1}
---
# Sony Authenticity Signature Format
## Reverse-Engineered Specification

**Status:** Unofficial, reverse-engineered, and sample-driven. This document is not published, endorsed, or supported by Sony.

**Applies to:** Authenticity signatures produced by Sony cameras and observed in JPEG, ISO Base Media File Format (MP4), and C2PA-wrapped assets.

**License:** This work is licensed under a [Creative Commons Attribution 4.0 International License](http://creativecommons.org/licenses/by/4.0/).

**Conventions:**

- **[Observed]** means the fact is directly present in at least one sample.
- **[Inferred]** means the fact is consistent with the samples and the surrounding standards, but has not been independently confirmed.
- **[Unresolved]** means the exact meaning or encoding is not known.
- Hexadecimal byte strings are written as `0x...`. Offsets and sizes are byte counts unless stated otherwise. Multi-byte integers are big-endian.
- `MUST`, `SHOULD`, and `MAY` describe compatibility requirements for a parser that intends to read the observed format. They do not describe requirements imposed by Sony.
- In field tables, **Required** means observed in all samples and expected for compatibility with this version. It is not an official Sony requirement.
- JSON field names and string values are case-sensitive unless noted.

---

## 1. Introduction

### 1.1. Overview

A Sony authenticity signature is a JUMBF-based record that binds a captured asset to a camera-generated private certificate and one or more ECDSA or RSA signatures. It is designed to travel with the asset, rather than being stored only in a remote service.

Two deployment profiles are observed:

1. **Standalone Sony signature.** The Sony JUMBF record is carried directly by the asset, for example in a JPEG APP11 marker segment or an ISO BMFF `uuid` box.
2. **C2PA-wrapped Sony signature.** The Sony record is carried inside a C2PA manifest as the assertion `sony.original.signature`, alongside optional original asset bytes in `sony.original.data` and optional zero padding in `sony.padding`.

When present, `sony.original.data` has a **Standalone Sony signature** JUMBF record. Its presence allows a verifier to verify the original camera signature even after the current asset has been edited.

The record describes its own signature algorithm and certificate path, hashes defined target areas of the asset, and carries a private certificate with encrypted key material. The exact byte stream that is signed is not fully resolved in this document.

### 1.2. Scope

This document covers:

- Container framing for JPEG APP11, ISO BMFF `uuid` boxes, raw JUMBF, and C2PA manifest stores.
- JUMBF box and description-box encoding as used by Sony.
- The observed Sony type UUID registry, labels, toggles, and box hierarchy.
- The observed JSON and XML payloads, including MP4 `NonRealTimeMeta` XML.
- The observed cryptographic parameters: SHA-256 with ECDSA P-256 or RSA.
- C2PA placement of the Sony original-data and original-signature assertions.
- Parsing guidance, security considerations, and unresolved items.


This document does **not** provide:

- An official Sony specification or a statement of Sony policy.
- A complete verification algorithm, because the exact signed byte stream and key-recovery procedure are unresolved.
- A complete description of C2PA. C2PA claims, COSE signatures, and hash assertions are external standards and are only described where needed to locate Sony data.
- A complete schema for Sony NonRealTimeMeta XML.
- A trust-anchor list, revocation mechanism, or certificate-policy statement.

### 1.3. Technical Overview

The format has four logical layers:

| Layer | Purpose | Examples |
|---|---|---|
| Container | Carries a serialized JUMBF record in the asset | JPEG APP11, ISO BMFF `uuid`|
| JUMBF | Provides typed boxes, labels, and nesting | `jumb`, `jumd`, `json`, `xml `, `uuid`, `bfdb`/`bidb` |
| Sony signature graph | Organizes assertions, signature, certificate, and instance data | `sony.sig.v1_1`, `sony.sig_sony_1`, `sony.cert_sony_1` |
| Cryptographic payloads | Hashes, signatures, certificate material | `areahash`, `SPSG`, `SISG`, `EPKY`, `SPCT` |

A standalone signature has the following high-level shape:

```text
sony.sig.v1_1
├── sony.add_asst_1
│   ├── sony.property.v1              (JSON)
│   └── sony.nrt_meta.v1              (JSON, optional)
├── sony.sig_sony_1
│   ├── sony.sig_description.v1       (JSON)
│   └── sony.signature.v1
│       └── uuid SPSG                 (64-byte ECDSA / 512-byte RSA)
├── sony.cert_sony_1
│   ├── sony.cert_description.v1      (JSON)
│   └── sony.certificate.v1
│       └── sony.private_cert.v1      (JSON)
│           ├── uuid EPKY             (192-byte ECDSA / 800-byte RSA)
│           └── uuid SPCT             (256 bytes)
└── sony.specific_auth_1
    └── sony.inst_sig.v1
        └── sony.inst_sig_info_1
            ├── sony.inst_sig_dscp.v1 (JSON)
            └── sony.inst_signature.v1
                └── uuid SISG         (64-byte ECDSA / 512-byte RSA)
```

In the C2PA profile, this graph is serialized as a JUMBF box and placed inside the assertion `sony.original.signature`. The original asset bytes may be stored in `sony.original.data`. The C2PA manifest itself is independently signed and hashed; the Sony signature and the C2PA signature are separate signatures.

---

## 2. Glossary

### 2.1. Introductory terms

**Asset.** The file or media object being signed. In this document, an asset is a JPEG image, an ISO BMFF file, or a raw JUMBF payload.

**Box.** A length-prefixed structure consisting of a 32-bit or 64-bit length (`LBox`), a four-character type (`TBox`), and a payload. ISO BMFF and JUMBF both use boxes.

**JUMBF.** JPEG Universal Metadata Box Format, defined by ISO/IEC 19566-5. JUMBF provides a superbox with a description box and one or more content boxes.

**Superbox.** A JUMBF box whose type is `jumb`. It contains one `jumd` description box followed by content boxes.

**Description box.** A JUMBF box whose type is `jumd`. It declares the superbox's 16-byte type UUID, toggle flags, label, and optional identification or private fields.

**Content box.** A box inside a superbox. Its type may be `json`, `xml `, `uuid`, `cbor`, `jumb`, `bfdb`, `bidb`, `brob`, or another registered type.

**`LBox`.** The box length field. A value of `0` means the box extends to the end of the enclosing data. A value of `1` means a 64-bit length follows the type field.

**`TBox`.** The four-byte box type. JUMBF types are ASCII; Sony description types use a 16-byte UUID instead.

**Type UUID.** The 16-byte identifier in a `jumd` description box. Sony types use the suffix `7afe-11eb-830a-cc308011e074`; C2PA and ISO types use registered suffixes.

**Label.** A null-terminated UTF-8 string in the description box. Sony labels are dotted lowercase names such as `sony.sig.v1_1`. C2PA labels may be dotted names or URNs.

**Toggle.** A one-byte flags field in the description box. It indicates whether a label, ID, signature, or private field is present, and whether the box is requestable.

**UUID.** A 128-bit identifier. In this document, UUIDs in box headers are shown in canonical 8-4-4-4-12 form.

**Area hash.** A SHA-256 digest of a byte range or a JUMBF target, stored as a hexadecimal string in the signature description.

**Target area.** A byte range or JUMBF path whose contents are hashed. Target areas let the signature bind to the asset and to selected metadata without hashing the whole file.

**Instance signature.** A second, smaller signature carried under `sony.specific_auth_1`. Its purpose and exact signed data are unresolved.

### 2.2. Assets and Content

**Original asset.** The bytes of the original `MPF` Large Thumbnail (Full HD) that the camera signed, before later edits. In C2PA-wrapped JPEG, the original JPEG may be carried in `sony.original.data`.

**Original signature.** The serialized `sony.sig.v1_1` JUMBF record that was generated for the original asset. In C2PA-wrapped files it is carried in `sony.original.signature`.

**C2PA assertion.** A named JUMBF object inside a C2PA manifest. Sony assertions are placed under `c2pa.assertions`.

**C2PA claim.** The CBOR-encoded statement that lists assertions and binds them to a manifest.

**Manifest store.** The top-level C2PA JUMBF object labelled `c2pa`, containing one or more manifests, their assertions, claims, signatures, and optional padding.

**NonRealTimeMeta (NRT).** Sony XML metadata describing recording parameters, device, duration, timecode, and related production information. It is not itself a signature.

**Thumbnail.** In C2PA, a JPEG thumbnail stored in a `bfdb`/`bidb` pair under a label such as `c2pa.thumbnail.claim.jpeg`.

**Padding.** Zero bytes used to reserve space or align a structure. Padding is ignored by parsers. `sony.padding` is an explicit C2PA assertion for padding.

### 2.3. Core Aspects of Sony signature

**Camera-generated binding.** The primary signature is generated by the camera. The private certificate's issuer and subject fields identify the camera family and model. Whether the private key is hardware-backed is **[Inferred]** but not proven.

**Private certificate.** The certificate is not encoded as an X.509 DER certificate. It is a JSON description followed by encrypted key and certificate blobs. `certificate_format` is `private`.

**Target-area hashing.** The signature description lists target areas and their SHA-256 hashes. A verifier must reconstruct the same byte ranges or JUMBF targets and compare the hashes before trusting the signature.

**Independent C2PA signature.** When the asset is C2PA-wrapped, the C2PA claim and C2PA signature are separate from the Sony signature. The Sony signature is carried as an assertion so that the original camera attestation survives the C2PA packaging.

**Offline and online verification.** Some checks, such as target-area hashing and ECDSA/RSA verification, can be performed offline if the public key can be recovered. Certificate trust, key decryption, and revocation may require a Sony service. The split is **[Unresolved]**.

**Instance signature.** The `sony.specific_auth_1` branch carries a second signature (64-byte ECDSA or 512-byte RSA) and a separate description. It may bind instance-specific or real-time data. Its exact role is **[Unresolved]**.

### 2.4. Overview

The following table summarizes the layers and their responsibilities:

| Layer | What it establishes | What it does not establish |
|---|---|---|
| Container | Where the JUMBF bytes are stored | That the bytes are authentic |
| JUMBF | Box boundaries, types, and labels | That the labels are truthful |
| Sony graph | Which assertion, signature, and certificate belong together | That the signature is valid |
| Hashes and signatures | Integrity of selected target areas under a key | Trust in the key or certificate chain |
| C2PA | Separate provenance claim and signature | That the Sony signature is valid |

A parser should preserve unknown boxes and fields. A verifier should treat missing or unknown data as a reason to reduce confidence, not as a reason to silently accept the asset.

---

## 3. Normative References

This document is reverse-engineered and is not itself a normative standard. The following references are the baselines used to interpret the observed structures. Where a reference and an observation disagree, the observation in this document takes precedence for Sony-specific behavior, and the discrepancy is noted.

### 3.1. Core Formats

- **ISO/IEC 19566-5**, *JPEG universal metadata box format — JUMBF*. Defines JUMBF boxes, description boxes, content types, labels, and toggles.
- **ISO/IEC 14496-12**, *ISO base media file format, commonly abbreviated as ISOBMFF*. Defines the box structure and `uuid` boxes used by MP4.
- **ISO/IEC 10918-1**, *Digital compression and coding of continuous-tone still images: Requirements and guidelines*. Defines JPEG markers, including APP11.

### 3.2. Schemas

- **RFC 8259**, *The JavaScript Object Notation (JSON) Data Interchange Format*.
- **XML 1.0**, *Extensible Markup Language*, and **Namespaces in XML**.
- Sony **NonRealTimeMeta** XML namespace : `urn:schemas-professionalDisc:nonRealTimeMeta:ver.2.20`.
- Sony **lib** XML namespace: `urn:schemas-professionalDisc:lib:ver.2.10`.
- C2PA assertion and claim schemas, as published by the Coalition for Content Provenance and Authenticity. Only the placement of Sony assertions is described here.

### 3.3. Digital & Electronic Signatures

- **FIPS 180-4**, *Secure Hash Standard*, for SHA-256.
- **FIPS 186-5**, *Digital Signature Standard*, for ECDSA and RSA.
- **SEC 1**, *Elliptic Curve Cryptography*, for the P-256 / `secp256r1` curve.
- **C2PA Technical Specification**, for the C2PA manifest store, claim, assertion, and signature model.

### 3.4. Embeddable Formats

- **JPEG APP11** marker segments, as used for JUMBF carriage.
- **ISO BMFF `uuid` boxes**, as used for C2PA manifest carriage.
- **C2PA JUMBF manifest stores**, for the C2PA-wrapped profile.
- **Raw JUMBF**, for standalone serialized records.

---

## 4. Cryptography

### 4.1. Hashing

The observed hash algorithm is **SHA-256**, producing a 32-byte digest.

- **Area hashes.** Each target area in `sony.sig_description.v1` contains an `areahash` value. Observed values are strings of the form `0x` followed by 64 hexadecimal digits. **[Observed]**
- **Public-key hash.** The private certificate may contain `individual_pubkey_hash`. Observed values are strings of the form `0x` followed by 64 hexadecimal digits. This is consistent with SHA-256 over a public-key encoding. **[Inferred]**
- **Canonicalization.** For plain byte-range target areas, the hash input is the indicated file byte range. For JUMBF targets, the hash input is the serialized JUMBF target box bytes; across the fixtures the reference implementation verified that `sony.add_asst_1` and `c2pa.hash.data` hash the full box including its `LBox`/`TBox` header, while MP4 `c2pa.hash.bmff.v3` targets hash the box payload without the 8-byte header. **[Verified on fixtures]**

The string `0x` prefix and hexadecimal case vary. Comparisons SHOULD be case-insensitive.

### 4.2. Digital Signatures

Two signature algorithm variants are observed:

| Variant | `signature_algorithm` | `SPSG`/`SISG` | `EPKY` | `SPCT` |
|---|---|---:|---:|---:|
| ECDSA P-256 with SHA-256 | `ecdsa-with-SHA256` | 64 bytes | 192 bytes | 256 bytes |
| RSA with SHA-256 | `sha256WithRSAEncryption` | 512 bytes | 800 bytes | 256 bytes |

- **Primary signature.** `sony.signature.v1` contains a `uuid` box of type `SPSG`. **[Observed]**
- **Instance signature.** `sony.inst_signature.v1` contains a `uuid` box of type `SISG`. **[Observed]**
- **Encoding.** The 64-byte ECDSA P-256 signature is consistent with raw `r || s` (32 bytes each); DER would normally be about 70-72 bytes. The 512-byte RSA signature is consistent with a raw 4096-bit RSA signature. The exact encoding is **[Inferred]**.
- **Algorithm fields.** `sony.sig_description.v1`, `sony.cert_description.v1`, and `sony.inst_sig_dscp.v1` carry the same algorithm string in the observed files.
- **Signed byte stream.** The data that is hashed and then signed by `SPSG` is **[Unresolved]**. It likely covers the signature description, the target-area hashes, and selected assertion data, but the exact serialization and domain separation are not known. Do not claim that a signature has been verified merely because a public-key operation succeeds on a guessed byte stream.
- **Instance signature input.** The signed data for `SISG` is **[Unresolved]**.

### 4.3. Certificates and Key Material

`sony.private_cert.v1` contains a JSON object followed by two `uuid` content boxes:

| Content | UUID type | Observed payload size | Interpretation |
|---|---|---|---|
| Encrypted key material | `EPKY` | 192 bytes (ECDSA) or 800 bytes (RSA) | Opaque. Whether it contains a public key, private key, device key, or a combination is **[Unresolved]**. |
| Encrypted certificate material | `SPCT` | 256 bytes | Opaque. Probably encrypted certificate data. |

The JSON object includes an `iv` field of 32 hexadecimal characters, i.e. 16 bytes. The `EPKY` and `SPCT` sizes are multiples of 16. This is consistent with a block cipher, most likely AES in a CBC-like mode, but the algorithm, mode, key derivation, padding, and plaintext structure are all **[Unresolved]**. The RSA fixture uses a larger `EPKY` payload (800 bytes) but the same 256-byte `SPCT`.

The samples do not contain an X.509 DER certificate. The declared `certificate_format` is `private`, and the `issuer` and `subject` fields are Sony-specific strings. The trust anchor, certificate validity model, and revocation mechanism are not described here.

### 4.4. Signature Scope and Verification

`sony.sig_description.v1` provides:

- `certificate_path`: the JUMBF path to the certificate branch. Observed value: `self#jumbf=sony.sig.v1_1/sony.cert_sony_1`.
- `target_area_path`: an ordered list of target areas, each with `offset`, `size`, optional `areatype`, optional `target`, and `areahash`.

A compatibility verifier should:

1. Parse the JUMBF graph and resolve the certificate path.
2. Reconstruct each target area exactly as described.
3. Hash each target and compare it with `areahash`.
4. Recover or obtain the public key associated with the private certificate.
5. Verify `SPSG` over the correct signed byte stream.
6. Treat the result as conditional until the trust anchor and certificate status are checked.

Steps 4 and 5 cannot be completed from this document alone because the key-recovery and signed-byte-stream details are unresolved.

For C2PA-wrapped assets, the target areas refer to C2PA assertion paths such as `c2pa.hash.data` or `c2pa.hash.bmff.v3`, plus the Sony assertion bundle. The Sony signature therefore binds to the C2PA hash assertion as well as to selected asset bytes. The C2PA claim and C2PA signature must be verified separately.

---

## 5. Container Encodings

### 5.1. JPEG APP11

#### 5.1.1. Marker and packet layout

Sony and C2PA JUMBF data is carried in JPEG APP11 markers (`0xFFEB`). The observed APP11 payload has the following layout:

| Offset | Size | Field | Description |
|---|---|---|---|
| 0 | 2 | `JP` | ASCII `0x4A 0x50`, identifying a JUMBF packet. |
| 2 | 2 | Instance number | Big-endian. Distinguishes independent JUMBF payloads in the same file. |
| 4 | 4 | Packet sequence | Big-endian. Orders fragments of one instance. |
| 8 | variable | Fragment | JUMBF bytes, possibly only a fragment of the serialized payload. |

The APP11 segment length includes the two-byte marker length field and the payload. A parser should use the JPEG segment length to bound each fragment.

#### 5.1.2. Single-packet and multi-packet records

- **Single packet.** One APP11 instance may contain the complete JUMBF record. The fragment starts with the JUMBF `LBox` and `TBox`.
- **Multiple packets.** When the serialized JUMBF record exceeds the APP11 payload limit, it is split across packets. In the observed C2PA files, each fragment after the first repeats the 8-byte JUMBF header (`LBox` + `jumb`). If the top-level box uses an XLBox, the repeated header is 16 bytes. Reassembly therefore uses the first fragment in full and, for each subsequent fragment, strips the repeated header only when it matches the first fragment's header bytes.
- **Trailing padding.** A fragment may contain bytes after the end of the JUMBF box. Reassembly should use the JUMBF `LBox` to determine the logical end and should tolerate trailing zero bytes.

#### 5.1.3. Instance and sequence rules

A parser should group fragments by instance number, sort by packet sequence, and reassemble each instance independently. Gaps, duplicates, or inconsistent repeated headers should produce a warning and should not be silently repaired.

### 5.2. ISO Base Media File Format

ISO BMFF files (MP4 and related formats) store JUMBF data in `uuid` boxes. The observed C2PA manifest store uses a `uuid` box with UUID:

```text
d8fec3d6-1b0e-483c-9297-5828877ec481
```

The payload of the C2PA `uuid` box begins with a 21-byte prefix before the JUMBF `LBox`:

```text
00 00 00 00 6d 61 6e 69 66 65 73 74 00 00 00 00 00 00 00 00 00
```

In text form, the prefix is:

- 4 zero bytes;
- the ASCII string `manifest` (8 bytes);
- 9 zero bytes.

The JUMBF superbox follows immediately.

The prefix is **[Observed]**; its exact semantic meaning is **[Unresolved]**. A parser should not require the prefix to be exactly this value. Instead, it should scan the `uuid` payload for a valid `jumb` box and validate the `LBox` before parsing.

ISO BMFF boxes can be nested.

#### 5.2.1 MP4 meta and NonRealTimeMeta

The MP4 `meta` box is a FullBox with following observed children:

- `hdlr` 
- `iinf` 
- `iloc` 
- `idat`
- `xml ` 

The `xml ` payload contains four version/flags bytes followed by an XML document whose root element is `NonRealTimeMeta`:

The MP4 `meta/xml` copy and the C2PA `sony.nrt_meta.v1` assertion are not byte-identical.


### 5.3. C2PA Manifest Store

In the C2PA-wrapped profile, the outermost JUMBF object is a superbox with label `c2pa` and type UUID `63327061-0011-0010-8000-00aa00389b71`. Its children include a manifest, assertion container, claim, signature, and optional padding.

Observed structure:

```text
c2pa
└── urn:uuid:... or urn:c2pa:...
    ├── c2pa.assertions
    │   ├── c2pa.actions or c2pa.actions.v2
    │   ├── c2pa.thumbnail.claim.jpeg
    │   ├── c2pa.hash.data or c2pa.hash.bmff.v3
    │   ├── sony.original.data                    (optional)
    │   └── sony.original.signature
    ├── c2pa.claim or c2pa.claim.v2
    └── c2pa.signature
sony.padding                                      (optional, manifest-store level)
```

The Sony assertion labels are not Sony type codes. They are C2PA assertion labels whose content boxes carry Sony UUID types:

| C2PA assertion label | Content UUID type | Payload |
|---|---|---|
| `sony.original.data` | `SODA` | Original asset bytes (`MPF` Large Thumbnail (Full HD)). |
| `sony.original.signature` | `SOSI` | Serialized `sony.sig.v1_1` JUMBF, possibly followed by zero padding. |
| `sony.padding` | `SPAD` | Zero bytes. |

In JPEG, padding appears in two forms:

- An explicit `sony.padding` assertion at manifest-store level: `SPAD`
- A raw zero-filled tail inside the `c2pa` superbox after the manifest.

Both forms are outside the manifest and are not part of the Sony signature graph. The MP4s contain no `sony.padding` assertion and no raw zero tail inside `c2pa`.

### 5.4. Raw JUMBF

A raw JUMBF input is a serialized `jumb` superbox, optionally followed by zero padding. The `LBox` defines the record length. A parser should also accept a concatenation of top-level boxes and scan for the first valid `jumb` box.

---

## 6. JUMBF Encoding

### 6.1. Box Structure

All JUMBF boxes use the ISO BMFF box header:

| Offset | Size | Field |
|---|---:|---|
| 0 | 4 | `LBox` |
| 4 | 4 | `TBox` |
| 8 | variable | Payload |

If `LBox` is `0`, the box extends to the end of the enclosing data. If `LBox` is `1`, a 64-bit `largesize` follows `TBox`, and the payload starts at offset 16.

A parser MUST validate:

- `LBox` is at least 8, or at least 16 when extended.
- The computed end offset does not exceed the enclosing data.
- Nested boxes do not exceed their parent.
- Recursion depth is bounded.

### 6.2. Superbox Structure

A JUMBF superbox has `TBox` equal to ASCII `jumb`. Its payload consists of:

1. Exactly one description box (`jumd`).
2. Zero or more content boxes.

The description box declares the superbox's type and label. The content boxes carry the actual data. A superbox may contain another superbox as a content box, producing the Sony hierarchy.

### 6.3. Description Box

The observed description box layout is:

| Offset relative to `jumd` type | Size | Field | Notes |
|---|---:|---|---|
| -4 | 4 | `LBox` | Length of the description box. |
| 0 | 4 | `TBox` | ASCII `jumd`. |
| 4 | 16 | Type UUID | Identifies the superbox type. |
| 20 | 1 | Toggle | Flags. |
| 21 | variable | Label | Null-terminated UTF-8, present when the label bit is set. |
| variable | variable | ID | Optional, when the ID bit is set. |
| variable | variable | Hash/signature | Optional, 32 bytes when bit 3 is set. |
| variable | variable | Private content box | Optional, when the private bit is set. Expected to contain salt or IV material. **[Inferred]** |

Observed samples use a label and no ID or signature field. 
Sony descriptions typically use a shorter label, for example `sony.sig.v1_1` (13 bytes plus a NUL).
No sample exercises the private bit, so the exact private layout is **[Unresolved]**.

### 6.4. Toggle Flags

The JUMBF toggle bits are:

| Bit | Value | Meaning | Observed |
|---:|---:|---|---|
| 0 | `0x01` | Requestable | C2PA boxes use this bit. |
| 1 | `0x02` | Label present | Sony and C2PA boxes use this bit. |
| 2 | `0x04` | ID present | Not observed. |
| 3 | `0x08` | Signature present | Not observed. |
| 4 | `0x10` | Private | Not observed in samples. |
| 5-7 | `0x20`-`0x80` | Reserved | Not observed. |

Observed values:

- **Sony:** `0x02` — label present, not requestable.
- **C2PA:** `0x03` — requestable and label present.

A parser should tolerate unknown toggle bits, but should not interpret optional fields unless the corresponding bit is set.

### 6.5. Content Boxes

Observed and inferred content box types:

| `TBox` | Hex | Meaning | Notes |
|---|---|---|---|
| `jumb` | `6a756d62` | Nested JUMBF superbox | Recursive. |
| `json` | `6a736f6e` | JSON payload | UTF-8. |
| `xml ` | `786d6c20` | XML payload | Note the trailing space. |
| `uuid` | `75756964` | UUID content box | Payload starts with a 16-byte UUID. |
| `cbor` | `63626f72` | CBOR payload | Used by C2PA. |
| `bfdb` | `62666462` | Binary file description | Composite with `bidb`. Used by C2PA. |
| `bidb` | `62696462` | Binary file data | Composite with `bfdb`. Used by C2PA. |

#### 6.5.1. "bfdb" and "bidb" used by C2PA.

The `bfdb`/`bidb` pair is a composite embedded-file representation:

- `bfdb` box payload: `00` + MIME type ASCII + `00`. For example, `00 69 6d 61 67 65 2f 6a 70 65 67 00` is `image/jpeg`.
- Immediately after `bfdb`, a `bidb` box follows.
- The `bidb` `LBox` gives the size of the binary box; its payload is the embedded file bytes.
- The logical content length is the sum of the `bfdb` and `bidb` boxes.

The `bfdb` content type may also be identified at the description level by the type UUID `40cb0c32-bb8a-489d-a70b-2ad6f47f4369`, as observed for C2PA thumbnails.

#### 6.5.2. "uuid" content boxes

A `uuid` content box payload starts with a 16-byte UUID, followed by data. Sony uses this form for `SPSG`, `SISG`, `EPKY`, `SPCT`, `SODA`, `SOSI`, and `SPAD`.

Do not confuse the description type UUID, the content-box `TBox`, and the payload UUID:

- The `sony.original.signature` superbox has a `jumd` **description type UUID** of `75756964-0011-0010-8000-00aa00389b71` (the generic JUMBF `uuid` type).
- Its single content box has **`TBox`** = `uuid`.
- The content box **payload** starts with a 16-byte Sony UUID such as `SOSI` (`534f5349-7afe-...`).

The body after the Sony UUID depends on the type:

| Payload UUID | Body |
|---|---|
| `SPSG`, `SISG` | 64-byte ECDSA signature or 512-byte RSA signature, matching the declared algorithm. |
| `EPKY` | 192 bytes (ECDSA) or 800 bytes (RSA) of encrypted public-key material. |
| `SPCT` | 256 bytes of encrypted certificate material. |
| `SODA` | Original asset bytes; JPEG starts with `FF D8`. |
| `SOSI` | Nested `jumb` box for `sony.sig.v1_1`, optionally followed by zero padding. |
| `SPAD` | Zero bytes. |

Example:

```text
sony.original.signature (JUMBF superbox, description UUID = 75756964-...)
└── uuid content box (TBox = 'uuid')
    └── payload UUID = SOSI
        └── body = sony.sig.v1_1 JUMBF + zero padding
```

### 6.6. Labels

Sony labels use the following pattern:

```text
sony.<component>[.<version>][.<index>]
```

Observed labels:

- `sony.sig.v1_1`
- `sony.add_asst_1`
- `sony.property.v1`
- `sony.nrt_meta.v1`
- `sony.sig_sony_1`
- `sony.sig_description.v1`
- `sony.signature.v1`
- `sony.cert_sony_1`
- `sony.cert_description.v1`
- `sony.certificate.v1`
- `sony.private_cert.v1`
- `sony.specific_auth_1`
- `sony.inst_sig.v1`
- `sony.inst_sig_info_1`
- `sony.inst_sig_dscp.v1`
- `sony.inst_signature.v1`

C2PA labels include dotted names such as `c2pa.assertions`, `c2pa.claim`, `c2pa.signature`, and URNs such as `urn:uuid:...` or `urn:c2pa:...`.

The reference syntax for a JUMBF path is:

```text
self#jumbf=<label>/<label>/...
```

Example:

```text
self#jumbf=sony.sig.v1_1/sony.cert_sony_1
```

### 6.7. Padding

Three kinds of padding are observed:

1. **Trailing zero bytes after the logical end of a JUMBF box.** These may appear inside an APP11 payload or inside a `uuid` content payload.
   These bytes are not part of the JUMBF box and MUST be ignored when the `LBox` indicates a shorter length.
2. **Zero-filled tail inside a superbox.** A parser should skips a zero-filled run after the last child of a superbox.
3. **Explicit `sony.padding` assertion.** A C2PA assertion whose content is a `SPAD` UUID box filled with zeros. This padding is not signed data in the Sony graph; it exists to reserve space.

A parser should never treat padding as content or as a signature.

### 6.8. Type UUID Convention

Sony description type UUIDs share the suffix:

```text
7afe-11eb-830a-cc308011e074
```

The first four bytes are the ASCII code. For example:

```text
SAUT = 53 41 55 54
     → 53415554-7afe-11eb-830a-cc308011e074
```

C2PA and ISO description type UUIDs use the suffix:

```text
0011-0010-8000-00aa00389b71
```

Examples:

```text
c2pa = 63327061-0011-0010-8000-00aa00389b71
c2ma = 63326d61-0011-0010-8000-00aa00389b71
c2as = 63326173-0011-0010-8000-00aa00389b71
c2cl = 6332636c-0011-0010-8000-00aa00389b71
c2cs = 63326373-0011-0010-8000-00aa00389b71
cbor = 63626f72-0011-0010-8000-00aa00389b71
uuid = 75756964-0011-0010-8000-00aa00389b71
```

The C2PA `bfdb` type is an exception: it uses `40cb0c32-bb8a-489d-a70b-2ad6f47f4369`.

---

## 7. Sony Type Registry

### 7.1. Content Box TBox Registry

These are **content-box `TBox` four-character codes**, not description-box type UUIDs:

| `TBox` | Interpretation |
|---|---|
| `jumb` | Nested JUMBF superbox. |
| `json` | UTF-8 JSON payload. |
| `xml ` | UTF-8 XML payload (trailing space). |
| `uuid` | UUID content box: 16-byte UUID + body. |
| `cbor` | CBOR payload. |
| `bfdb` | Binary file description. |
| `bidb` | Binary data payload. |
| `free` | Free/padding box; ignored by JUMBF parsing. |
| `skip` | Skip/padding box; ignored by JUMBF parsing. |

The description type UUID and the content `TBox` are different fields. For example, a thumbnail assertion has description type UUID `40cb0c32-bb8a-489d-a70b-2ad6f47f4369` and content boxes `bfdb` and `bidb`. Do not construct a type UUID by appending the ISO suffix to a content `TBox`; Sony description UUIDs use the Sony suffix and a four-character code (section 7.2), while C2PA description UUIDs use the registered C2PA UUIDs (section 7.3).

### 7.2. Sony Description Type and Payload UUIDs

All entries use the Sony suffix `7afe-11eb-830a-cc308011e074`.

| Code | UUID prefix | Label | Role |
|---|---|---|---|
| `SAUT` | `53415554` | `sony.sig.v1_1` | Top-level signature wrapper. |
| `SASD` | `53415344` | `sony.add_asst_1` | Sony assertion bundle. |
| `@UPT` | `40555054` | `sony.property.v1` | Property JSON. |
| `@NRT` | `404e5254` | `sony.nrt_meta.v1` | NonRealTimeMeta XML. |
| `SSIF` | `53534946` | `sony.sig_sony_1` | Signature information wrapper. |
| `SSGD` | `53534744` | `sony.sig_description.v1` | Signature description JSON. |
| `SSIG` | `53534947` | `sony.signature.v1` | Primary signature wrapper. |
| `SCIF` | `53434946` | `sony.cert_sony_1` | Certificate information wrapper. |
| `STCD` | `53544344` | `sony.cert_description.v1` | Certificate description JSON, JPEG form. |
| `SCTD` | `53435444` | `sony.cert_description.v1` | Certificate description JSON, MP4 form. |
| `SCRT` | `53435254` | `sony.certificate.v1` | Certificate wrapper. |
| `SPVC` | `53505643` | `sony.private_cert.v1` | Private certificate. |
| `SSAT` | `53534154` | `sony.specific_auth_1` | Instance-specific authentication. |
| `ISSG` | `49535347` | `sony.inst_sig.v1` | Instance signature wrapper. |
| `ISIF` | `49534946` | `sony.inst_sig_info_1` | Instance signature information. |
| `ISGD` | `49534744` | `sony.inst_sig_dscp.v1` | Instance signature description JSON. |
| `ISIG` | `49534947` | `sony.inst_signature.v1` | Instance signature wrapper. |
| `SPSG` | `53505347` | — | Primary signature bytes: 64 bytes (ECDSA) or 512 bytes (RSA). |
| `SISG` | `53495347` | — | Instance signature bytes: 64 bytes (ECDSA) or 512 bytes (RSA). |
| `EPKY` | `45504b59` | — | Encrypted key material: 192 bytes (ECDSA) or 800 bytes (RSA). |
| `SPCT` | `53504354` | — | Encrypted certificate material, 256 bytes. |
| `SODA` | `534f4441` | — | Original asset data. |
| `SOSI` | `534f5349` | — | Original signature JUMBF. |
| `SPAD` | `53504144` | — | Padding bytes. |

Notes:

- `STCD` and `SCTD` encode the same label `sony.cert_description.v1`. JPEGs use `STCD`; MP4s use `SCTD`. A parser should accept both.
- `@NRT` (`sony.nrt_meta.v1`) is present in MP4s and absent from JPEGs.
- `SPSG`, `SISG`, `EPKY`, `SPCT`, `SODA`, `SOSI`, and `SPAD` are leaf `uuid` content-box payload UUIDs, not description type UUIDs. They have no labels of their own.

### 7.3. Observed C2PA and Manifest UUIDs

| Type | UUID / suffix| Label/role |
|---|---|---|
| `c2pa` | `63327061` | Manifest store. |
| `c2ma` | `63326d61` | Manifest. |
| `c2as` | `63326173` | Assertion container. |
| `c2cl` | `6332636c` | Claim. |
| `c2cs` | `63326373` | Claim signature. |
| `cbor` | `63626f72` | CBOR content. |
| `uuid` | `75756964` | UUID content. |
| `bfdb` | `40cb0c32-bb8a-489d-a70b-2ad6f47f4369` | Thumbnail/embedded file. |
| Manifest wrapper | `d8fec3d6-1b0e-483c-9297-5828877ec481` | ISO BMFF top-level manifest `uuid`. |

---

## 8. Sony Signature Graph

### 8.1. Overview

The canonical hierarchy is:

```text
sony.sig.v1_1 (SAUT)
├── sony.add_asst_1 (SASD)
│   ├── sony.property.v1 (@UPT)
│   └── sony.nrt_meta.v1 (@NRT)                 optional
├── sony.sig_sony_1 (SSIF)
│   ├── sony.sig_description.v1 (SSGD)
│   └── sony.signature.v1 (SSIG)
│       └── uuid SPSG
├── sony.cert_sony_1 (SCIF)
│   ├── sony.cert_description.v1 (STCD/SCTD)
│   └── sony.certificate.v1 (SCRT)
│       └── sony.private_cert.v1 (SPVC)
│           ├── JSON
│           ├── uuid EPKY
│           └── uuid SPCT
└── sony.specific_auth_1 (SSAT)
    └── sony.inst_sig.v1 (ISSG)
        └── sony.inst_sig_info_1 (ISIF)
            ├── sony.inst_sig_dscp.v1 (ISGD)
            └── sony.inst_signature.v1 (ISIG)
                └── uuid SISG
```

Observed sizes vary by camera and asset. The following sizes are from the samples and are informative, not fixed requirements.

### 8.2. "sony.sig.v1_1" (SAUT)

| Property | Value |
|---|---|
| Code | `SAUT` |
| UUID | `53415554-7afe-11eb-830a-cc308011e074` |
| Toggle | `0x02` |
| Content | `jumb` children |
| Observed size | 2,698-5,483 bytes; 3,520-3,640 bytes in standalone JPEGs |
| Parent | C2PA `sony.original.signature` UUID payload or container directly |

This is the top-level Sony signature. It contains an assertion bundle, a signature branch, a certificate branch, and an instance-authentication branch. It may be followed by zero padding when carried inside a C2PA `SOSI` payload.

### 8.3. "sony.add_asst_1" (SASD)

| Property | Value |
|---|---|
| Code | `SASD` |
| UUID | `53415344-7afe-11eb-830a-cc308011e074` |
| Toggle | `0x02` |
| Content | `jumb` children |
| Observed size | 142-2,597 bytes |
| Required children | `sony.property.v1` |
| Optional children | `sony.nrt_meta.v1` |

The assertion bundle carries metadata that is hashed as a target. In C2PA-wrapped files, the signature description includes a target with path `self#jumbf=sony.sig.v1_1/sony.add_asst_1`, binding the assertion bundle into the signature.

### 8.4. "sony.property.v1" (@UPT)

| Property | Value |
|---|---|
| Code | `@UPT` |
| UUID | `40555054-7afe-11eb-830a-cc308011e074` |
| Toggle | `0x02` |
| Content | `json` |
| Observed size | 93-215 bytes |

The property JSON carries capture-time and installation information. See section 9.1.

### 8.5. "sony.nrt_meta.v1" (@NRT)

| Property | Value |
|---|---|
| Code | `@NRT` |
| UUID | `404e5254-7afe-11eb-830a-cc308011e074` |
| Toggle | `0x02` |
| Content | `xml ` |
| Observed size | 2,148-2,335 bytes |
| Availability | Present in MP4s; absent from JPEGs. |

The XML is Sony NonRealTimeMeta production metadata. See section 9.6.

### 8.6. "sony.sig_sony_1" (SSIF)

| Property | Value |
|---|---|
| Code | `SSIF` |
| UUID | `53534946-7afe-11eb-830a-cc308011e074` |
| Toggle | `0x02` |
| Content | `jumb` children |
| Observed size | 937-2,209 bytes |

It contains the signature description and the primary signature wrapper.

### 8.7. "sony.sig_description.v1" (SSGD)

| Property | Value |
|---|---|
| Code | `SSGD` |
| UUID | `53534744-7afe-11eb-830a-cc308011e074` |
| Toggle | `0x02` |
| Content | `json` |
| Observed size | 749-1,573 bytes |

This JSON describes the signature format, algorithm, certificate path, and target areas. See section 9.2.

### 8.8. "sony.signature.v1" (SSIG) and "SPSG"

| Property | Value |
|---|---|
| Code | `SSIG` |
| UUID | `53534947-7afe-11eb-830a-cc308011e074` |
| Toggle | `0x02` |
| Content | `uuid` box of type `SPSG` |
| Observed size | 139 bytes total (`SPSG` 64 bytes) for ECDSA; 587 bytes total (`SPSG` 512 bytes) for RSA |
| Signature | ECDSA P-256 with SHA-256 (`ecdsa-with-SHA256`) or RSA with SHA-256 (`sha256WithRSAEncryption`); raw encoding likely **[Inferred]** |

The `SPSG` UUID box contains the primary signature. The signature covers target areas and Sony assertion data, but the exact signed byte stream is **[Unresolved]**.

### 8.9. "sony.cert_sony_1" (SCIF)

| Property | Value |
|---|---|
| Code | `SCIF` |
| UUID | `53434946-7afe-11eb-830a-cc308011e074` |
| Toggle | `0x02` |
| Content | `jumb` children |
| Observed size | 1,072-1,686 bytes |

It contains the certificate description and the certificate wrapper. The `certificate_path` in the signature description points here.

### 8.10. "sony.cert_description.v1" (STCD/SCTD)

| Property | Value |
|---|---|
| Code | `STCD` or `SCTD` |
| UUID | `53544344-...` or `53435444-...` |
| Toggle | `0x02` |
| Content | `json` |
| Observed size | 182-188 bytes |

The two codes encode the same label and the same JSON shape. JPEGs use `STCD`; MP4s use `SCTD`. See section 9.3.

### 8.11. "sony.certificate.v1" (SCRT) and "sony.private_cert.v1" (SPVC)

| Property | Value |
|---|---|
| Code | `SCRT` |
| UUID | `53435254-7afe-11eb-830a-cc308011e074` |
| Toggle | `0x02` |
| Content | `jumb` child `sony.private_cert.v1` |
| Observed size | 840-1,448 bytes |

| Property | Value |
|---|---|
| Code | `SPVC` |
| UUID | `53505643-7afe-11eb-830a-cc308011e074` |
| Toggle | `0x02` |
| Content | `json` + `uuid` EPKY + `uuid` SPCT |
| Observed size | 787-1,395 bytes |

The private certificate is not an X.509 DER object. It is a JSON description plus encrypted key and certificate blobs. See sections 4.3 and 9.4.

### 8.12. "sony.specific_auth_1" (SSAT) and Instance Signature Chain

| Property | Value |
|---|---|
| Code | `SSAT` |
| UUID | `53534154-7afe-11eb-830a-cc308011e074` |
| Toggle | `0x02` |
| Content | `jumb` child `sony.inst_sig.v1` |
| Observed size | 500-954 bytes |

The nested chain is:

```text
sony.specific_auth_1 (SSAT)
└── sony.inst_sig.v1 (ISSG)
    └── sony.inst_sig_info_1 (ISIF)
        ├── sony.inst_sig_dscp.v1 (ISGD)  JSON
        └── sony.inst_signature.v1 (ISIG)
            └── uuid SISG                 64-byte ECDSA / 512-byte RSA
```

Observed sizes:

| Box | Size |
|---|---:|
| `sony.inst_sig.v1` | 446-900 bytes |
| `sony.inst_sig_info_1` | 396-850 bytes |
| `sony.inst_sig_dscp.v1` | 198-204 bytes |
| `sony.inst_signature.v1` | 144-592 bytes |
| `SISG` payload | 64 bytes (ECDSA) or 512 bytes (RSA) |

The instance description JSON declares the same algorithm as the primary signature (`ecdsa-with-SHA256` or `sha256WithRSAEncryption`) and `signing_type: 1`. The purpose and signed data of `SISG` are **[Unresolved]**.

### 8.13. Padding

Assets can contain trailing zeros after the logical end of the standalone JUMBF box and after the inner Sony JUMBF inside `SOSI`

JPEG C2PAs also carry padding at the manifest-store level:

- Explicit `sony.padding` assertion (`SPAD`).
- Raw zero-filled tail inside `c2pa`.

The MP4 have neither an explicit `sony.padding` assertion nor a raw zero tail inside `c2pa`.

Parsers should:

- Stop at the `LBox` boundary.
- Ignore zero padding and record it separately.
- Never include padding in signature verification.
- Not assume that the enclosing APP11 or UUID payload length equals the JUMBF length.

---

## 9. JSON and XML Payloads

### 9.1. "sony.property.v1" JSON

Observed shape:

```json
{
  "installation_id": "<string>",
  "accurate_creation_time": "<ISO 8601 timestamp>",
  "sync_timestamp": "<ISO 8601 timestamp>",
  "tsfiller": 0
}
```

| Field | Type | Required |
|---|---|---|
| `installation_id` | string | Yes |
| `accurate_creation_time` | string | No |
| `sync_timestamp` | string | No |
| `tsfiller` | integer | No |

Unknown fields MUST be preserved by a parser and SHOULD be ignored by a verifier unless a profile defines them.

### 9.2. "sony.sig_description.v1" JSON

Observed shape:

```json
{
  "format_version": "01.00",
  "signature_format": "binary",
  "signature_algorithm": "ecdsa-with-SHA256",
  "certificate_path": "self#jumbf=sony.sig.v1_1/sony.cert_sony_1",
  "target_area_path": [
    {
      "offset": "0x0001A000",
      "size": "0x00180E0C",
      "areatype": "JUMBF",
      "target": [
        "self#jumbf=c2pa/urn:uuid:<manifest-id>/c2pa.assertions/c2pa.hash.data"
      ],
      "areahash": "0xABE38DE9E2D1A20A2A6181FD70FF9162BC7615FE407E4FBDFB7BB8F07D6284E8"
    },
    {
      "offset": "0x0001A000",
      "size": "0x00180E0C",
      "areatype": "JUMBF",
      "target": ["self#jumbf=sony.sig.v1_1/sony.add_asst_1"],
      "areahash": "0xF678F1C33A08878184BC7471998A9477ED5D0E042CA01667F9BBF7F5F47FD00B"
    }
  ]
}
```

| Field | Type | Required | Notes |
|---|---|---|---|
| `format_version` | string | Yes | Observed `"01.00"`. |
| `signature_format` | string | Yes | Observed `"binary"`. |
| `signature_algorithm` | string | Yes | Observed `"ecdsa-with-SHA256"` and `"sha256WithRSAEncryption"` |
| `certificate_path` | string | Yes | JUMBF path to the certificate branch. |
| `target_area_path` | array | Yes | Ordered list of target areas. |

Target area fields:

| Field | Type | Required | Notes |
|---|---|---|---|
| `offset` | string | Yes | Hexadecimal byte offset, usually with `0x` and zero padding. May be `"0x00000000"` when `target` is authoritative. |
| `size` | string | Yes | Hexadecimal byte size. May be `"0x00000000"` when `target` is authoritative. |
| `areahash` | string | Yes | `0x` + 64 hexadecimal digits. |
| `areatype` | string | No | Observed `"JUMBF"` when the target is a JUMBF path. |
| `target` | array of strings | No | JUMBF paths to hash. Observed for C2PA and `sony.add_asst_1`. |

Standalone JPEG behavior:

- Nine target areas are present.
- The first eight target areas are plain byte ranges covering the asset content.
- The final target area has `areatype: "JUMBF"` and targets `sony.add_asst_1`.
- The offset/size of a JUMBF target describe a containing byte region, not the exact length of the target box. The `target` path is authoritative for locating the JUMBF data.

Example:

| Target | Area Type | Content / role **[Inferred]** |
|---|---|---|
| 1 | - | APP0 |
| 2 | - | APP1 Exif (part 1, excluding thumbnail) |
| 3 | - | APP1 Exif (part 2, thumbnail) |
| 4 | - | APP1 XMP (part 1, excluding xmp:Rating) |
| 5 | - | APP1 XMP (part 2) |
| 6 | - | APP2 MPF |
| 7 | - | Bytes of the image |
| 8 | - | Trailer |
| 9 | JUMBF | - |

C2PA-wrapped JPEG behavior:

- Two target areas are present in C2PA-wrapped JPEGs: one targets the C2PA hash assertion (`c2pa.hash.data`) and one targets `sony.add_asst_1`.
- The offsets point to the APP11/JUMBF region containing the C2PA manifest store.

MP4 behavior:

- Two target areas are present: one targets `c2pa.hash.bmff.v3` and one targets `sony.add_asst_1`.
- Both use `offset: "0x00000000"` and `size: "0x00000000"`; the `target` path identifies the BMFF hash assertion.

Target-area hashes are verifiable offline with SHA-256 across standalone JPEGs,
C2PA-wrapped JPEGs (including targets resolved through the nested
`sony.original.signature` / embedded original), and the MP4 fixtures. The
reference app recomputes each hash and displays Verified, Mismatch, or
Unresolved in the Signed target areas table.

### 9.3. "sony.cert_description.v1" JSON

Observed shape:

```json
{
  "format_version": "01.00",
  "certificate_format": "private",
  "signature_algorithm": "ecdsa-with-SHA256"
}
```

| Field | Type | Required | Notes |
|---|---|---|---|
| `format_version` | string | Yes | Observed `"01.00"`. |
| `certificate_format` | string | Yes | Observed `"private"`. |
| `signature_algorithm` | string | Yes | Observed `"ecdsa-with-SHA256"` and `"sha256WithRSAEncryption"`. |

### 9.4. "sony.private_cert.v1" JSON

Observed shape:

```json
{
  "format_version": "01.01",
  "issuer": "<issuer name>",
  "issuer_id": "<32 hex digits>",
  "subject": "<camera model or MODEL>",
  "unique_id": "<string>",
  "type": 4,
  "iv": "<32 hex digits>",
  "individual_pubkey_hash": "0x<64 hex digits>"
}
```

| Field | Type | Required | Observed values | Notes |
|---|---|---|---|---|
| `format_version` | string | Yes | `"01.01"` | Private certificate version. |
| `issuer` | string | Yes | e.g. `SONY_B_S1_C1_G006`, `SONY_B_S1_C1_P1_G006` | Sony issuer identifier. |
| `issuer_id` | string | Yes | 32 hex digits | 16-byte identifier. |
| `subject` | string | Yes | Camera model or `MODEL` | Model name may be redacted. |
| `unique_id` | string | Yes | Numeric string | Device or certificate identifier. Exact meaning **[Unresolved]**. |
| `type` | integer | Yes | `4` | Meaning **[Unresolved]**. |
| `iv` | string | Yes | 32 hex digits | 16-byte initialization vector or salt. |
| `individual_pubkey_hash` | string | No | `0x` + 64 hex digits | Present in some samples; likely SHA-256 of a public key. |

The JSON is followed by `EPKY` and `SPCT` UUID boxes. Their plaintext, encryption algorithm, and key derivation are **[Unresolved]**.

### 9.5. "sony.inst_sig_dscp.v1" JSON

Observed shape:

```json
{
  "format_version": "01.00",
  "signature_format": "binary",
  "signature_algorithm": "ecdsa-with-SHA256",
  "signing_type": 1
}
```

| Field | Type | Required | Notes |
|---|---|---|---|
| `format_version` | string | Yes | `"01.00"`. |
| `signature_format` | string | Yes | `"binary"`. |
| `signature_algorithm` | string | Yes | `"ecdsa-with-SHA256"` or `"sha256WithRSAEncryption"`. |
| `signing_type` | integer | Yes | Observed `1`. Meaning **[Unresolved]**. |

### 9.6. NonRealTimeMeta XML ("@NRT" and MP4 "meta/xml")

Observed document type:

```xml
<?xml version="1.0" encoding="UTF-8"?>
<NonRealTimeMeta
  xmlns="urn:schemas-professionalDisc:nonRealTimeMeta:ver.2.20"
  xmlns:lib="urn:schemas-professionalDisc:lib:ver.2.10"
  xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
  lastUpdate="...">
  ...
</NonRealTimeMeta>
```

**Where it appears:**

- **C2PA assertion:** `sony.add_asst_1/sony.nrt_meta.v1` (`@NRT`) contains an `xml ` content box. Present in MP4s; absent from JPEGs.
- **MP4 container metadata:** a top-level `meta` box contains an `xml ` content box. The `xml ` payload starts with four version/flags bytes followed by the XML document.
- The MP4 `meta/xml` copy and the C2PA `@NRT` copy are **not byte-identical**.

The full NonRealTimeMeta schema is outside the scope of this document. The XML is production metadata; it is not itself a signature.

### 9.7. Field Handling Rules

- Preserve unknown JSON fields when re-serializing, but do not assume that re-serialization preserves the original signed bytes.
- Treat missing optional fields as absent, not as defaults.
- Treat unknown enum values as opaque.
- Validate that `areahash` strings contain exactly 64 hexadecimal digits after the optional `0x`.
- Validate that `offset` and `size` parse as unsigned integers and do not overflow the asset length.
- Do not infer a hash algorithm from the string alone; the observed algorithm is SHA-256.

---

## 10. C2PA Integration

### 10.1. Profiles

A Sony signature may appear in two profiles:

| Profile | Outer carrier | Sony location |
|---|---|---|
| Standalone | JPEG APP11 or raw JUMBF (library-level) | Directly at the top level. |
| C2PA-wrapped | C2PA manifest store in APP11 or ISO BMFF | Assertion `sony.original.signature`. |

### 10.2. Assertion Placement

Inside a C2PA manifest, the Sony assertions appear under `c2pa.assertions`:

```text
c2pa (manifest-store)
└── <manifest>
    └── c2pa.assertions
        ├── c2pa.actions
        ├── c2pa.thumbnail.claim.jpeg
        ├── c2pa.hash.data / c2pa.hash.bmff.v3
        ├── sony.original.data (optional)
        └── sony.original.signature
sony.padding
```

`sony.original.data` is optional. `sony.padding` is observed at the manifest-store level, as a sibling of the manifest-store.
The MP4s have no `sony.original.data` or `sony.padding`.

### 10.3. "sony.original.data"

| Property | Value |
|---|---|
| Label | `sony.original.data` |
| Description type | C2PA `uuid` type (`75756964-...`) |
| Content | `uuid` box of type `SODA` |
| Payload | Original asset bytes |

The payload starts with the original asset signature. The presence of `SODA` allows a verifier to verify the original camera signature even after the current asset has been edited.

### 10.4. "sony.original.signature"

| Property | Value |
|---|---|
| Label | `sony.original.signature` |
| Description type | C2PA `uuid` type (`75756964-...`) |
| Content | `uuid` box of type `SOSI` |
| Payload | Serialized `sony.sig.v1_1` JUMBF, followed by optional zero padding |


Standalone JPEGs carry `sony.sig.v1_1` directly in APP11 rather than in a C2PA `sony.original.signature` assertion. The inner JUMBF `LBox` defines the actual signature length. Trailing bytes in the `SOSI` payload MUST be ignored.

### 10.5. "sony.padding"

| Property | Value |
|---|---|
| Label | `sony.padding` |
| Description type | C2PA `uuid` type (`75756964-...`) |
| Content | `uuid` box of type `SPAD` |
| Payload | Zero bytes |

This assertion reserves space in the manifest store. It is not part of the Sony signature graph and is not signed by the Sony signature. MP4s have no padding.

### 10.6. Hash Binding

The Sony signature description references C2PA hash assertions:

- JPEG: `c2pa.hash.data`
- ISO BMFF: `c2pa.hash.bmff.v3`

The target path includes the manifest label, for example:

```text
self#jumbf=c2pa/<manifest-id>/c2pa.assertions/c2pa.hash.data
```

The Sony signature therefore binds to the C2PA hash assertion and to `sony.add_asst_1`. This creates a bridge between the C2PA provenance record and the camera's original signature.

### 10.7. C2PA Standard Labels

Observed C2PA labels and roles:

| Label | Role |
|---|---|
| `c2pa` | Manifest store. |
| `c2pa.assertions` | Assertion container. |
| `c2pa.actions` / `c2pa.actions.v2` | Action assertion. |
| `c2pa.thumbnail.claim.jpeg` | JPEG thumbnail. |
| `c2pa.hash.data` | Data hash assertion (ex:for JPEG.) |
| `c2pa.hash.bmff.v3` | BMFF hash assertion. |
| `c2pa.claim` / `c2pa.claim.v2` | Claim. |
| `c2pa.signature` | C2PA claim signature. |

The C2PA claim and signature are CBOR/COSE objects. They are outside the Sony-specific scope of this document.

### 10.8. Processing Order

A parser should:

1. Detect JPEG or ISO BMFF/MP4.
2. Extract the JUMBF stream (JPEG APP11 reassembly or ISO BMFF C2PA `uuid` box).
3. Parse the JUMBF hierarchy.
4. Locate `sony.original.signature` under `c2pa.assertions`, or a standalone `sony.sig.v1_1` root.
5. Read the inner `SOSI` UUID payload and parse the inner `sony.sig.v1_1` JUMBF, ignoring trailing padding.
6. Parse `sony.original.data` if present.
7. For MP4, extract `NonRealTimeMeta` from MP4 `meta/xml`/`meta/idat` and from the C2PA `sony.nrt_meta.v1` assertion as separate documents.
8. Preserve the C2PA claim and hash assertions for independent verification.
9. Do not merge the Sony signature and the C2PA signature into a single verification result.

### 10.9. Independence of Signatures

The Sony signature and the C2PA signature are independent:

- A valid Sony signature does not imply a valid C2PA claim.
- A valid C2PA signature does not imply a valid Sony signature.
- Modifying the asset may invalidate both, one, or neither depending on the signed scope.
- Removing or rewriting the C2PA wrapper may leave the Sony signature intact but unverifiable without the original data.

A verifier should report each signature result separately, along with the trust decision for each certificate or key.

---

## 11. Security and Privacy Considerations

**This is an unofficial format description.** Do not use it as the sole basis for a trust decision.

- **Bounds checking.** JUMBF lengths are attacker-controlled. Validate every `LBox`, extended size, label length, and content length before allocating or slicing.
- **Resource exhaustion.** Large APP11 packets, deeply nested boxes, huge labels, and multi-megabyte padding can exhaust memory or CPU. Enforce limits.
- **Padding.** Zero padding may hide data or be used to manipulate offsets. Ignore it, but do not assume it is zero without checking when it is inside a signed region.
- **Key material.** `EPKY` and `SPCT` are encrypted blobs. Do not log, export, or transmit them unnecessarily. Do not attempt to decrypt without a documented key-management procedure.
- **Private metadata.** `installation_id`, `unique_id`, timestamps, camera model, and serial number may be personally identifiable or operationally sensitive. Treat them as confidential.
- **Signature independence.** The Sony and C2PA signatures must be evaluated separately. A valid C2PA claim does not validate the Sony signature, and vice versa.
- **Trust anchor.** The samples do not establish how the private certificate chains to a Sony root. A self-signed or unknown certificate must not be treated as trusted by default.
- **Stripping and rewriting.** Removing the signature, replacing the original data, or rewriting the C2PA wrapper may leave a structurally valid but unverifiable record. Report missing bindings explicitly.
- **Version changes.** Future firmware may add fields, types, or signature algorithms. Unknown data should be preserved and reported, not silently discarded.

---

## 12. Worked Examples

### 12.1. Minimal JUMBF Record

A synthetic superbox with label `sony.example` and a JSON content box:

```text
00 00 00 38              LBox = 56
6A 75 6D 62              'jumb'
00 00 00 26              description LBox = 38
6A 75 6D 64              'jumd'
<16-byte type UUID>      Sony type
02                       toggle: label present
73 6F 6E 79 2E 65 78 61 6D 70 6C 65 00
                         'sony.example' + NUL
00 00 00 0A              content LBox = 10
6A 73 6F 6E              'json'
7B 7D                    '{}'
```

The lengths are:

```text
description = 8 (box header) + 16 (type UUID) + 1 (toggle) + 13 (label + NUL) = 38
content     = 8 (box header) + 2 (JSON payload) = 10
outer       = 8 (box header) + 38 + 10 = 56
```

Always compute lengths from the actual encoded label, not from a template.

### 12.2. JPEG APP11 Single Packet

```text
FF EB                    APP11 marker
00 42                    segment length = 2 + 8 + 56 = 66
4A 50                    'JP'
00 01                    instance = 1
00 00 00 01              packet sequence = 1
<56-byte JUMBF box>      from the example above
```

The APP11 segment length includes the two-byte length field itself, the eight-byte `JP` packet header, and the JUMBF bytes. If the APP11 payload contains trailing zeros after the JUMBF box, the JPEG segment length includes them, but the JUMBF `LBox` does not.

### 12.3. JPEG APP11 Multi-Packet Reassembly

Conceptual fragments:

```text
Packet 1: 'JP' | instance=2 | seq=1 | LBox + 'jumb' + first N bytes
Packet 2: 'JP' | instance=2 | seq=2 | LBox + 'jumb' + next M bytes
...
Packet 25: 'JP' | instance=2 | seq=25 | LBox + 'jumb' + final bytes
```

Reassembly:

```text
result = packet1.fragment
for each later packet:
    assert packet.fragment[0..8] == first 8 bytes of result
    result += packet.fragment[8..]
assert result.length == LBox from result[0..4]
```


### 12.4. ISO BMFF Wrapper

```text
<uuid box: d8fec3d6-1b0e-483c-9297-5828877ec481, offset 176>
00 00 00 00              four zero bytes
6D 61 6E 69 66 65 73 74  'manifest'
00 00 00 00 00 00 00 00 00
                         nine zero bytes
<jumb LBox>              JUMBF superbox at absolute offset 221 (0xDD)
```

A parser should locate the `jumb` box by scanning the payload, not by assuming that the prefix is always exactly 21 bytes.

### 12.5. Signature Description Example

```json
{
  "format_version": "01.00",
  "signature_format": "binary",
  "signature_algorithm": "ecdsa-with-SHA256",
  "certificate_path": "self#jumbf=sony.sig.v1_1/sony.cert_sony_1",
  "target_area_path": [
    {
      "offset": "0x00000000",
      "size": "0x00000000",
      "areatype": "JUMBF",
      "target": [
        "self#jumbf=c2pa/urn:c2pa:<manifest-id>/c2pa.assertions/c2pa.hash.bmff.v3"
      ],
      "areahash": "0x2D52A53EF7A1CA24AE14FB784FC85940BDDECE036A8C6626CAFB942E6D6A98B2"
    },
    {
      "offset": "0x00000000",
      "size": "0x00000000",
      "areatype": "JUMBF",
      "target": ["self#jumbf=sony.sig.v1_1/sony.add_asst_1"],
      "areahash": "0x2FE43998A15C4D0DCBFCFCD18867D2E2CA45A60C758403312D664DCA85803B8A"
    }
  ]
}
```

Offsets, sizes, and hashes vary per asset. The JPEG example is in section 9.2.

### 12.6. C2PA Assertion Layout

C2PA-wrapped JPEG:

```text
c2pa
├── urn:uuid:<manifest-id>
│   └── c2pa.assertions
│       ├── c2pa.hash.data
│       ├── sony.original.data
│       │   └── uuid SODA -> original JPEG bytes
│       └── sony.original.signature
│           └── uuid SOSI -> sony.sig.v1_1 + zero padding
└── sony.padding
    └── uuid SPAD -> zero bytes
```

C2PA-wrapped MP4:

```text
c2pa
└── urn:c2pa:<manifest-id>
    └── c2pa.assertions
        ├── c2pa.hash.bmff.v3
        ├── c2pa.thumbnail.claim.jpeg
        └── sony.original.signature
            └── uuid SOSI -> sony.sig.v1_1
                └── sony.add_asst_1
                    └── sony.nrt_meta.v1 -> NonRealTimeMeta XML
```

The MP4s also carry a second NonRealTimeMeta document in the MP4 `meta/xml` box. A parser should resolve the manifest label dynamically. Do not hard-code `urn:uuid:` or `urn:c2pa:` or a particular manifest ID.

---

## 13. Unresolved Items and Conformance Notes

### 13.1. Unresolved Items

| Item | Status | Notes |
|---|---|---|
| Exact signed byte stream for `SPSG` | Unresolved | Cannot be reproduced from the samples alone. |
| Exact signed byte stream for `SISG` | Unresolved | Instance signature purpose is also unknown. |
| `EPKY`/`SPCT` encryption | Unresolved | 16-byte IV and block-aligned sizes suggest a block cipher, likely AES. |
| Public-key recovery | Unresolved | May require decrypting `EPKY` or using a Sony service. |
| Certificate trust anchor | Unresolved | No X.509 root or revocation data in samples. |
| `individual_pubkey_hash` algorithm | Inferred | 32 bytes, likely SHA-256 over a public-key encoding. |
| `type: 4` | Unresolved | Meaning unknown. |
| `signing_type: 1` | Unresolved | Meaning unknown. |
| `tsfiller` | Unresolved | Integer field with values such as `-48` and `40`. |
| JUMBF target hash input | Unresolved | Header inclusion and canonicalization are not confirmed. |
| Private toggle/salt layout | Unresolved | No sample exercises the private bit. |
| Full NonRealTimeMeta schema | Unresolved | Only observed elements are listed. |
| MP4 `meta/xml` vs C2PA `@NRT` | Unresolved | The two copies are not byte-identical. The reason for the difference is unknown. |
| BMFF wrapper prefix semantics | Unresolved | The 4-byte version, `manifest` string, and 9 zero bytes are observed but their formal meaning is not confirmed. |
| Multiple manifests or instances | Unresolved |  |
| C2PA 2.x extensions | Unresolved | Labels such as `c2pa.actions.v2` and `c2pa.claim.v2` are observed; full semantics are external. |

### 13.2. Conformance Guidance

A parser is compatible with the observed format if it can:

- Detect JPEG (`FF D8`) and ISO BMFF/MP4 (`ftyp`/`moov`/`mdat`/`free`/`wide`/`skip`) inputs.
- Extract and reassemble JPEG APP11 packets, including repeated-header stripping and trailing-zero handling.
- Extract JUMBF from ISO BMFF C2PA `uuid` boxes, including nested boxes in `moov`/`meta` containers.
- Parse nested `jumb` superboxes and their description boxes.
- Recognize the Sony type UUID suffix and the labels in section 7.2.
- Handle `json`, `xml `, `uuid`, `bfdb`/`bidb`, and nested `jumb` content.
- Accept both `ecdsa-with-SHA256` and `sha256WithRSAEncryption`, and size `SPSG`/`SISG`/`EPKY` accordingly.
- Extract `NonRealTimeMeta` XML from MP4 `meta/xml` (and `meta/idat` as a fallback) and from the C2PA `@NRT` assertion.
- Ignore trailing zero padding, including both explicit `sony.padding` and a raw zero tail inside `c2pa`.
- Locate the C2PA assertions `sony.original.signature`, `sony.original.data`, and `sony.padding`.
- Expose raw bytes and warnings for unsupported or malformed data.

A verifier is **not** fully conformant based on this document alone, because the signature input and key recovery are unresolved.

### 13.3. Compatibility Recommendations

- Accept both `STCD` and `SCTD`.
- Accept both `urn:uuid:` and `urn:c2pa:` manifest labels.
- Accept `c2pa.actions` and `c2pa.actions.v2`.
- Accept `c2pa.claim` and `c2pa.claim.v2`.
- Do not assume a fixed APP11 payload size or fragment count.
- Do not assume a fixed signature size: ECDSA uses 64-byte `SPSG`/`SISG`; RSA uses 512-byte `SPSG`/`SISG`.
- Do not assume a fixed `EPKY` size: 192 bytes for ECDSA; 800 bytes for RSA.
- Do not assume that the JUMBF box fills the enclosing payload.
- Do not assume that the repeated APP11 fragment header is always 8 bytes; XLBox uses 16.
- Handle both explicit `sony.padding` assertions and raw zero-filled tails inside `c2pa`.
- Do not assume that the MP4 manifest prefix is always 21 bytes.
- Do not assume that the C2PA `uuid` box is top-level; inspect containers such as `moov` and `meta`.
- Do not assume that NonRealTimeMeta is present in JPEG.
- Do not assume that `offset`/`size` are meaningful when `target` is present.
- Do not reject a file solely because an unknown optional box is present.
- For large MP4 files, use range reads and skip `mdat`/`free` payloads rather than loading the whole file.

---

## 14. JPEG Trailer / 3D Depth Data

Sony's standalone JPEG signatures place a trailer in target area 8 after the JPEG EOI marker. Observed trailers are `0xD000` bytes (53,248 bytes); the non-zero prefix is about 8.0-8.2 KB in most samples. The remainder is zero padding.

### 14.1. Header

The trailer starts with:

```text
55 26 11 05 ...
```

The observed header length before the record grid is 118, 130, 134, 152, or
154 bytes. Version 3 trailers use a 152-byte header and payload-then-class
record order; version 1 trailers use the other lengths and class-then-payload
order. The header fields beyond the magic and version-like prefix are
**[Unresolved]**.

### 14.2. 33x23 record grid

The header is followed by **759 four-byte records**, which can be arranged as a
33 x 23 grid:

| Offset | Size | Field |
|---|---:|---|
| 0 | 2 | Class word (big-endian 16-bit) |
| 2 | 2 | Payload word (big-endian 16-bit) |

Format version 3 trailers (the version-like u16 at offset `0x0c` equals 3)
reverse the two words within each record: offset 0 holds the payload word and
offset 2 holds the class word. Version 1 trailers use the class-then-payload
order shown above.

Observed class words include:

| Class | Meaning |
|---|---|
| `0x9d9a` | **[Unresolved]** |
| `0x9d0c` | **[Unresolved]** |
| `0x9d0f` | **[Unresolved]** |
| `0x9d1c` | **[Unresolved]** |
| `0x9d43` | Rare; observed once |
| `0xc1d8` | Rare anomaly; 8 cells in one sample |
| `0x0000` | Empty/lowest class; cells with this class are the visible points in recorded depth plots **[Observed/Inferred]** |

Non-zero class words share the **high byte `0x9d`**; the low byte varies. A
parser should therefore accept any `0x9d**` class word, not only `0x9d9a` and
`0x9d0c`. The class map is spatially structured: zero-class cells form coherent
regions, while the non-zero classes alternate elsewhere.

Grid detection searches even byte offsets and scores each candidate by two
signals: the number of valid class words (`0x0000` or `0x9d**`) and the number
of non-zero payload words. The payload signal prevents false matches in the
data after the grid, which can contain long runs of class-like words but has
many zero payloads. The real grid has a nearly fully populated payload column
and usually at least 751/759 valid class words; a small tolerance allows rare
foreign class words such as `0xc1d8`.

### 14.3. Payload word

The 16-bit payload word splits into two 8-bit channels:

- **High byte:** varies continuously, but appears noisy.
- **Low byte:** forms a smoother silhouette-like image in the current samples.

Whether either channel is the actual depth value, a confidence value, or a
residual is **[Unresolved]**. The 33x23 grid strongly suggests reduced-resolution
3D depth information from Sony's Camera Authenticity Solution, but the exact
scaling, units, and channel semantics are not yet confirmed.

### 14.4. Data after the grid

Approximately 5 KB of non-zero data follows the 33x23 grid. Its structure and
purpose are **[Unresolved]**. The rest of the `0xD000` trailer is zero padding.

The reference app exposes an experimental viewer for this structure: class map,
payload high/low byte previews, and PGM/PPM/CSV exports.

### 14.5. Final depth visualization

Given the reversed [Turbo colormap](https://research.google/blog/turbo-an-improved-rainbow-colormap-for-visualization/):

| Offset | Color |
|---:|---|
| 0.000 | Dark Crimson `rgb(122, 4, 3)` |
| 0.125 | Bright Orange `rgb(245, 105, 24)` |
| 0.250 | Marigold `rgb(251, 185, 56)` |
| 0.375 | Electric Chartreuse `rgb(201, 239, 52)` |
| 0.500 | Neon Green `rgb(116, 254, 93)` |
| 0.625 | Turquoise `rgb(27, 229, 181)` |
| 0.750 | Sky Blue `rgb(53, 171, 248)` |
| 0.875 | Royal Blue `rgb(70, 98, 216)` |
| 1.000 | Dark Aubergine `rgb(48, 18, 59)` |


Colorizing the trailer payload's **low byte** with this scale produces a
qualitatively plausible depth image; the high byte does not. This suggests that
the low byte carries a depth-like value while the class word and high byte may
carry validity/confidence information. The exact mapping, scale direction, and
alpha semantics remain **[Unresolved]**.

### 14.6. Empirical depth approximation from trailer payloads

Until the trailer payload encoding is fully specified, the reference
implementation reconstructs a calibrated 0–24 depth level for each of the 759 cells. In format version 3 trailers
the records use `[payload word][class word]` order (for example at offset
`0x98`); version 1 trailers use `[class word][payload word]`.

For each 16-bit payload, the model treats the second payload byte (low byte) as
a dominant base-level lookup and the first payload byte (high byte) as an
additive fine offset on the 0–24 depth scale, with two pure saturated bands
mapped to levels 0 (near) and 24 (far). Unknown dominant bytes fall back to
mid-range level 12. The normalized level is mapped onto the reversed Turbo
colormap from section 14.5. Cells whose class word is `0x0000` are kept;
all other class words are rendered transparent.

For the top preview, the app fits the 759 points onto a centered grid:

- The grid consists of 32×22 cells with 33×23 = 759 intersections.
- Visible cells are drawn as colored dots at their grid intersections with
  180/255 opacity over a CSS-grayscaled embedded original
  (`sony.original.data`) for C2PA-wrapped JPEGs, or over the uploaded JPEG for
  standalone JPEGs.
- EXIF Orientation values 1–8 rotate/mirror the depth grid and swap its
  dimensions, so portrait images align with the browser-displayed
  image.

For C2PA-wrapped JPEGs, the depth trailer is located inside the embedded
original (`sony.original.data`) by searching backwards for the
`55 26 11 05 00` trailer magic. Standalone JPEGs use the target-area-8 trailer
bytes. This is a calibrated approximation rather than a byte-exact
specification.

---

## 15. Legal & Interoperability Note

This reverse-engineered specification is provided "as is," without warranty of any kind. The authors and contributors disclaim all express and implied warranties, including warranties of accuracy, merchantability, fitness for a particular purpose, and non-infringement. You assume all risks associated with implementing, testing, or using the information contained in this document. Under no circumstances will the authors or contributors be liable for any direct, indirect, incidental, special, or consequential damages, including lost profits or data loss, resulting from the use of this specification, regardless of the legal theory or whether they were warned of the possibility of such damages.

This specification was written purely for interoperability by inspecting standard photo and video files captured on our own hardware. No firmware was dumped, no private keys were extracted, and no copy protection was bypassed.
This clean-room, black-box analysis is protected under both EU and US interoperability provisions:

- **EU Software Directive (2009/24/EC)**: Allows lawful users to observe and study how files and formats work (Art. 5(3), overriding restrictive EULAs under Art. 8) and leaves file headers, byte offsets, and metadata schemas outside of software copyright (Art. 1(2)).
- **US DMCA Section 1201(f)**: Permits reverse engineering and analyzing format structures solely to enable interoperability between independently created software and existing file formats.

Everything here only reads public metadata, it cannot sign files or forge authenticity claims.

### 15.1. Trademarks & Affiliation
This is an independent project and is not affiliated with, endorsed by, or sponsored by Sony Group Corporation or its subsidiaries. "Sony", "C2PA" and all related product or technology names are trademarks of their respective owners, used here strictly for identification and interoperability purposes.

---

## 16. Document History

| Version | Date | Notes |
|---|---|---|
| 1.0.0 | 2026-12-16 | Initial reverse-engineered specification. |
| 1.0.1 | 2026-12-17 | Initial reverse-engineered specification. |

