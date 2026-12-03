# PROCUREIQ — PHASE B: FUNCTIONAL SANDBOX, 10-DOMAIN SYNTHETIC DATA FACTORY & MULTI-FORMAT BINARY DOCUMENT PIPELINE REPORT

## 1. Summary of Phase B Implementation

Phase B expanded the Procurement Sandbox into a 10-Domain Synthetic Procurement Data Factory with 5 Sandbox Operational Modes, a genuine standards-compliant multi-format binary document generator and round-trip parser (`.xlsx`, `.docx`, `.pdf`, `.png`, `.csv`, `.eml`), and an interactive High-Volume Scalability Benchmark Runner (10,000 to 50,000+ chunks).

---

## 2. Genuine Multi-Format Binary Document Generation & Round-Trip Ingestion

All document generation and parsing logic is implemented in `src/services/documentPipeline.ts` and exposed via `POST /api/documents/generate-file` and `POST /api/documents/ingest`:

| Format | Binary Container & Standards Compliance | Round-Trip Parser & Ingestion Verification | Status |
| :--- | :--- | :--- | :--- |
| **Excel (`.xlsx`)** | Genuine OpenXML ZIP archive (`PK\x03\x04` magic bytes `504b0304`) with CRC-32 central directory containing `[Content_Types].xml`, `_rels/.rels`, `xl/workbook.xml`, `xl/_rels/workbook.xml.rels`, `xl/worksheets/sheet1.xml`, and `xl/sharedStrings.xml`. (Never a renamed XML file.) | Parses ZIP local file entries, decodes `xl/sharedStrings.xml` and `xl/worksheets/sheet1.xml` cell coordinates, reconstructs `ParsedQuoteRow` records, stores revision in Boundary `B2`, and indexes structure-aware chunks in Boundary `B3`. | **Implemented and verified** |
| **Word Proposal (`.docx`)** | Genuine OpenXML ZIP archive (`PK\x03\x04` magic bytes `504b0304`) containing `[Content_Types].xml`, `_rels/.rels`, and `word/document.xml` with structured `<w:tbl>` commercial table rows and `<w:p>` paragraphs. | Extracts `word/document.xml` from the ZIP container, parses `<w:tr>` table rows and paragraphs, and verifies extracted SKU row count against ground truth. | **Implemented and verified** |
| **Supplier Quote (`.pdf`)** | Genuine PDF 1.4 binary (`%PDF-1.4` magic bytes `25504446`) with catalog, pages tree, Helvetica font dictionary, page content stream (`BT ... ET`), byte-accurate `xref` table, and `%%EOF` trailer. | Extracts PDF text stream operators `( ... ) Tj`, reconstructs structured line-item rows and commercial metadata, and indexes page-attributed chunks. | **Implemented and verified** |
| **Rasterised Scanned Quote (`.png`)** | Genuine binary PNG image (`\x89PNG\r\n\x1a\n` magic bytes `89504e470d0a1a0a`) with `IHDR`, RFC-1950 zlib-compressed `IDAT` RGB scanlines rendering a 5×7 bitmap rate-card table with simulated scan skew, toner speckle noise, and red `"RECEIVED / QUALITY VERIFIED"` stamp overlay, plus embedded `tEXt` (`ProcureIQ-OCR-Layer`) and `IEND`. | Validates PNG signature and `IHDR` dimensions, extracts OCR text layer from `tEXt` chunk, parses tabular SKU rows, and verifies OCR confidence metadata. | **Implemented and verified** |
| **Flat Rate Card (`.csv`)** | RFC-4180 compliant CSV with commercial header comments and escaped fields. | Parses RFC-4180 quoted fields and header rows into canonical quote rows. | **Implemented and verified** |
| **Supplier Email Bid (`.eml`)** | RFC-5322 compliant email message with `From`, `To`, `Subject`, `Date`, `Message-ID`, `MIME-Version: 1.0`, commercial terms narrative, and pipe-delimited rate schedule. | Parses RFC-5322 headers and body table rows into canonical quote rows. | **Implemented and verified** |

---

## 3. 10-Domain Synthetic Procurement Data Factory & 5 Operational Modes

Implemented in `src/services/syntheticDataFactory.ts` and exposed via `GET /api/sandbox/domains`, `POST /api/sandbox/generate`, and `POST /api/sandbox/benchmark`:

1. **10 Procurement Domains**:
   - `industrial_packaging` (Industrial Corrugated & Protective Packaging)
   - `automotive_components` (Automotive Precision Fasteners & Machined Castings)
   - `electrical_equipment` (Industrial Switchgear, Transformers & HV Cables)
   - `it_hardware_software` (Enterprise Compute, Storage & SaaS Licensing)
   - `office_supplies` (Corporate Workplace Consumables & Ergonomic Furniture)
   - `industrial_machinery` (CNC Automation, Hydraulic Presses & Spares)
   - `raw_materials` (Specialty Steel Coils, Aluminium Ingots & Polymers)
   - `logistics_transportation` (Multi-Modal FTL/LTL Freight & Cold-Chain Contracts)
   - `facility_management` (Integrated MEP Maintenance, HVAC & Security Services)
   - `professional_services` (IT Engineering Staff Augmentation & Advisory)
2. **5 Sandbox Operational Modes**:
   - `client_demo` (Executive Client Demo)
   - `functional_uat` (Functional UAT & Edge-Case Validation)
   - `stress_testing` (High-Volume Stress & Matrix Scale)
   - `rag_experimentation` (RAG Retrieval & Grounded Q&A Benchmarking)
   - `adversarial_testing` (Adversarial Red-Team & Security Gate Testing)
3. **High-Volume Scalability Benchmark Runner (`POST /api/sandbox/benchmark`)**:
   - Deterministically generates and indexes **10,000 to 50,000+ structure-aware chunks**, verifying ground-truth assertions and reporting generation latency, chunk indexing throughput (`chunks/sec`), and heap delta (`MB`).
