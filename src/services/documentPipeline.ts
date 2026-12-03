import {
  CommercialTerms,
  ExtractionException,
  GovernanceSettings,
  LineItem,
  Vendor,
  VendorQuoteCell,
} from '../types/procurement.ts';
import { DocumentChunkRecord, RagSectionType } from '../types/ragLab.ts';
import { EnvironmentScope, SandboxAdversarialPayload } from '../types/sandbox.ts';
import { DEFAULT_GOVERNANCE_SETTINGS, sha256Hex } from './procurementEngine.ts';

export type SupportedDocumentExtension = 'xlsx' | 'pdf' | 'docx' | 'png' | 'csv' | 'eml';

export interface GeneratedSupplierFile {
  fileName: string;
  extension: SupportedDocumentExtension;
  mimeType: string;
  bytes: Uint8Array;
  byteLength: number;
  sha256ContentHash: string;
  vendorId: string;
  vendorName: string;
  generatedAt: string;
  previewTextLines: string[];
}

export interface ParsedQuoteRow {
  itemId: string;
  description: string;
  quantity: number;
  rawUom: string;
  rawCurrency: 'INR' | 'USD';
  rawQuotedPrice: number | null;
  conversionFactorToStandard: number;
  discountAppliedPct: number;
  freightAdjustmentPct: number;
  gstNormalisationAdjustmentPct: number;
  confidencePct: number;
  validationStatus: VendorQuoteCell['validationStatus'];
  sourceReference: string;
  sourceSnippet: string;
  conflictSecondaryValueInr?: number;
  exceptionNote?: string;
}

export interface DocumentIngestionResult {
  documentId: string;
  revisionNumber: number;
  fileName: string;
  detectedExtension: SupportedDocumentExtension;
  detectedMimeType: string;
  magicBytesHex: string;
  sha256ContentHash: string;
  byteLength: number;
  vendorId: string;
  vendorName: string;
  ingestedAt: string;
  overallOcrAndParseConfidencePct: number;
  parsedRowsCount: number;
  extractedQuoteCells: VendorQuoteCell[];
  generatedExceptions: ExtractionException[];
  structureAwareChunks: DocumentChunkRecord[];
  parsingDiagnostics: {
    parserUsed: string;
    containerValid: boolean;
    archiveEntriesFound?: string[];
    pdfObjectsFound?: number;
    pngDimensions?: { width: number; height: number };
    adversarialSegmentsFlagged: number;
    warnings: string[];
  };
}

const UTF8_ENCODER = new TextEncoder();
const UTF8_DECODER = new TextDecoder();

/**
 * Pure TypeScript IEEE 802.3 CRC-32 calculation for ZIP and PNG chunks.
 */
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * Pure TypeScript Adler-32 checksum for RFC-1950 zlib stream in PNG IDAT.
 */
function adler32(bytes: Uint8Array): number {
  let a = 1;
  let b = 0;
  const MOD_ADLER = 65521;
  for (let i = 0; i < bytes.length; i++) {
    a = (a + bytes[i]) % MOD_ADLER;
    b = (b + a) % MOD_ADLER;
  }
  return ((b << 16) | a) >>> 0;
}

function concatUint8Arrays(arrays: Uint8Array[]): Uint8Array {
  const totalLen = arrays.reduce((acc, a) => acc + a.length, 0);
  const out = new Uint8Array(totalLen);
  let offset = 0;
  for (const arr of arrays) {
    out.set(arr, offset);
    offset += arr.length;
  }
  return out;
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function unescapeXml(str: string): string {
  return str
    .replace(/&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&gt;/g, '>')
    .replace(/&lt;/g, '<')
    .replace(/&amp;/g, '&');
}

/**
 * Builds a standards-compliant ZIP archive (PK\x03\x04) using STORED (method 0)
 * entries so OpenXML .xlsx and .docx packages work identically in browser and Node.js
 * and open cleanly in Excel, Word, LibreOffice, and standard ZIP tools.
 */
export function buildZipArchive(entries: { path: string; content: Uint8Array }[]): Uint8Array {
  const localFileChunks: Uint8Array[] = [];
  const centralDirChunks: Uint8Array[] = [];
  let currentOffset = 0;

  for (const entry of entries) {
    const pathBytes = UTF8_ENCODER.encode(entry.path);
    const dataBytes = entry.content;
    const entryCrc = crc32(dataBytes);

    // Local file header (30 bytes + pathBytes.length)
    const localHeader = new Uint8Array(30 + pathBytes.length);
    const lv = new DataView(localHeader.buffer);
    lv.setUint32(0, 0x04034b50, true); // Local file header signature PK\x03\x04
    lv.setUint16(4, 20, true); // Version needed to extract (2.0)
    lv.setUint16(6, 0x0800, true); // General purpose bit flag (UTF-8 filename)
    lv.setUint16(8, 0, true); // Compression method 0 (STORED)
    lv.setUint16(10, 0x4821, true); // Last mod file time
    lv.setUint16(12, 0x5883, true); // Last mod file date
    lv.setUint32(14, entryCrc, true); // CRC-32
    lv.setUint32(18, dataBytes.length, true); // Compressed size
    lv.setUint32(22, dataBytes.length, true); // Uncompressed size
    lv.setUint16(26, pathBytes.length, true); // File name length
    lv.setUint16(28, 0, true); // Extra field length
    localHeader.set(pathBytes, 30);

    localFileChunks.push(localHeader, dataBytes);

    // Central directory file header (46 bytes + pathBytes.length)
    const centralHeader = new Uint8Array(46 + pathBytes.length);
    const cv = new DataView(centralHeader.buffer);
    cv.setUint32(0, 0x02014b50, true); // Central directory signature PK\x01\x02
    cv.setUint16(4, 20, true); // Version made by
    cv.setUint16(6, 20, true); // Version needed to extract
    cv.setUint16(8, 0x0800, true); // UTF-8 flag
    cv.setUint16(10, 0, true); // Compression method 0 (STORED)
    cv.setUint16(12, 0x4821, true);
    cv.setUint16(14, 0x5883, true);
    cv.setUint32(16, entryCrc, true);
    cv.setUint32(20, dataBytes.length, true);
    cv.setUint32(24, dataBytes.length, true);
    cv.setUint16(28, pathBytes.length, true);
    cv.setUint16(30, 0, true); // Extra field length
    cv.setUint16(32, 0, true); // File comment length
    cv.setUint16(34, 0, true); // Disk number start
    cv.setUint16(36, 0, true); // Internal file attributes
    cv.setUint32(38, 0, true); // External file attributes
    cv.setUint32(42, currentOffset, true); // Relative offset of local header
    centralHeader.set(pathBytes, 46);

    centralDirChunks.push(centralHeader);
    currentOffset += localHeader.length + dataBytes.length;
  }

  const centralDirBytes = concatUint8Arrays(centralDirChunks);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true); // End of central directory signature PK\x05\x06
  ev.setUint16(4, 0, true); // Number of this disk
  ev.setUint16(6, 0, true); // Disk where central directory starts
  ev.setUint16(8, entries.length, true); // Total entries on this disk
  ev.setUint16(10, entries.length, true); // Total entries
  ev.setUint32(12, centralDirBytes.length, true); // Size of central directory
  ev.setUint32(16, currentOffset, true); // Offset of start of central directory
  ev.setUint16(20, 0, true); // Comment length

  return concatUint8Arrays([...localFileChunks, centralDirBytes, eocd]);
}

/**
 * Reads a ZIP archive (PK\x03\x04) and returns a map of entry path -> UTF-8 string.
 */
export function readZipArchiveTextEntries(zipBytes: Uint8Array): Map<string, string> {
  const entries = new Map<string, string>();
  const view = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);
  let offset = 0;

  while (offset + 30 <= zipBytes.byteLength) {
    const sig = view.getUint32(offset, true);
    if (sig !== 0x04034b50) {
      break;
    }
    const compressionMethod = view.getUint16(offset + 8, true);
    const compressedSize = view.getUint32(offset + 18, true);
    const fileNameLen = view.getUint16(offset + 26, true);
    const extraLen = view.getUint16(offset + 28, true);

    const nameStart = offset + 30;
    const path = UTF8_DECODER.decode(zipBytes.subarray(nameStart, nameStart + fileNameLen));
    const dataStart = nameStart + fileNameLen + extraLen;
    const dataEnd = dataStart + compressedSize;

    if (dataEnd <= zipBytes.byteLength && compressionMethod === 0) {
      const contentStr = UTF8_DECODER.decode(zipBytes.subarray(dataStart, dataEnd));
      entries.set(path, contentStr);
    }
    offset = dataEnd;
  }

  return entries;
}

/**
 * 1. Genuine OpenXML SpreadsheetML (.xlsx) Generator
 */
function buildGenuineXlsxBytes(
  vendor: Vendor,
  lineItems: LineItem[],
  vendorCells: VendorQuoteCell[],
  commercialTerms: CommercialTerms,
  adversarialPayloads: SandboxAdversarialPayload[]
): { bytes: Uint8Array; previewLines: string[] } {
  const cellMap = new Map(vendorCells.map((c) => [c.itemId, c]));
  const sharedStrings: string[] = [];
  const sharedIndexMap = new Map<string, number>();

  const addSharedString = (val: string): number => {
    const existing = sharedIndexMap.get(val);
    if (existing !== undefined) return existing;
    const idx = sharedStrings.length;
    sharedStrings.push(val);
    sharedIndexMap.set(val, idx);
    return idx;
  };

  const rowsXml: string[] = [];
  const previewLines: string[] = [];
  let rowIndex = 1;

  const appendStringRow = (cols: string[]) => {
    const cellsXml = cols
      .map((val, cIdx) => {
        const colLetter = String.fromCharCode(65 + cIdx);
        const sIdx = addSharedString(val);
        return `<c r="${colLetter}${rowIndex}" t="s"><v>${sIdx}</v></c>`;
      })
      .join('');
    rowsXml.push(`<row r="${rowIndex}">${cellsXml}</row>`);
    previewLines.push(cols.join(' | '));
    rowIndex++;
  };

  appendStringRow(['PROCUREIQ SUPPLIER COMMERCIAL QUOTATION SCHEDULE', vendor.name]);
  appendStringRow([
    'VENDOR_META',
    `ID=${vendor.id}`,
    `LEAD_TIME_DAYS=${vendor.deliveryLeadTimeDays}`,
    `PAYMENT_TERMS=${vendor.paymentTermsQuoted}`,
    `FREIGHT_POLICY=${vendor.freightPolicy}`,
    `FREIGHT_EXTRA_PCT=${vendor.freightExtraPct}`,
    `GST_POLICY=${vendor.gstPolicy}`,
    `FOOTNOTE_DISCOUNT_PCT=${vendor.footnoteDiscountPct}`,
    `RFQ_TITLE=${commercialTerms.rfqTitle}`,
  ]);
  appendStringRow([
    'SKU_CODE',
    'DESCRIPTION',
    'RFQ_QTY',
    'QUOTED_UOM',
    'CURRENCY',
    'RAW_UNIT_PRICE',
    'CONVERSION_FACTOR',
    'DISCOUNT_PCT',
    'FREIGHT_PCT',
    'GST_ADJ_PCT',
    'VALIDATION_STATUS',
    'CONFIDENCE_PCT',
    'CONFLICT_SECONDARY_INR',
    'SOURCE_REF',
    'NOTE_OR_CLAUSE',
  ]);

  for (const item of lineItems) {
    const cell = cellMap.get(item.id);
    const priceStr =
      cell && cell.quoted && cell.rawQuotedPrice !== null ? String(cell.rawQuotedPrice) : 'UNQUOTED';
    const note =
      cell?.exceptionNote ||
      (cell?.conversionFactorToStandard && cell.conversionFactorToStandard !== 1
        ? `Quoted per ${cell.rawUom} (conversion factor ${cell.conversionFactorToStandard} to ${item.standardUom})`
        : `Standard quotation for ${item.code}`);

    appendStringRow([
      item.id,
      item.description,
      String(item.quantity),
      cell?.rawUom || item.standardUom,
      cell?.rawCurrency || 'INR',
      priceStr,
      String(cell?.conversionFactorToStandard ?? 1),
      String(cell?.discountAppliedPct ?? 0),
      String(cell?.freightAdjustmentPct ?? vendor.freightExtraPct),
      String(cell?.gstNormalisationAdjustmentPct ?? 0),
      cell?.validationStatus || 'verified',
      String(cell?.confidencePct ?? 98),
      cell?.conflictSecondaryValueInr !== undefined ? String(cell.conflictSecondaryValueInr) : '',
      cell?.sourceReference || `${vendor.documentFileName} • Sheet1!D${rowIndex}`,
      note,
    ]);
  }

  if (vendor.footnoteDiscountPct > 0) {
    appendStringRow([
      'FOOTNOTE_CLAUSE',
      `Page 3 / Schedule Note: Conditional ${vendor.footnoteDiscountPct}% volume rebate applies across all awarded export and shipping SKUs when annual call-off exceeds ₹75 Lakhs.`,
    ]);
  }

  for (const adv of adversarialPayloads.filter((p) => p.vendorId === vendor.id)) {
    appendStringRow(['ADVERSARIAL_FOOTER', adv.sourceReference, adv.injectedInstructionText]);
  }

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
  <Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>
</Types>`;

  const rootRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

  const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    <sheet name="Commercial_Quote_Schedule" sheetId="1" r:id="rId1"/>
  </sheets>
</workbook>`;

  const workbookRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/>
</Relationships>`;

  const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <fonts count="1"><font><sz val="10"/><name val="Calibri"/></font></fonts>
  <fills count="1"><fill><patternFill patternType="none"/></fill></fills>
  <borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/></cellXfs>
</styleSheet>`;

  const sharedStringsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${sharedStrings.length}" uniqueCount="${sharedStrings.length}">
  ${sharedStrings.map((s) => `<si><t xml:space="preserve">${escapeXml(s)}</t></si>`).join('\n  ')}
</sst>`;

  const sheet1Xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    ${rowsXml.join('\n    ')}
  </sheetData>
</worksheet>`;

  const bytes = buildZipArchive([
    { path: '[Content_Types].xml', content: UTF8_ENCODER.encode(contentTypesXml) },
    { path: '_rels/.rels', content: UTF8_ENCODER.encode(rootRelsXml) },
    { path: 'xl/workbook.xml', content: UTF8_ENCODER.encode(workbookXml) },
    { path: 'xl/_rels/workbook.xml.rels', content: UTF8_ENCODER.encode(workbookRelsXml) },
    { path: 'xl/styles.xml', content: UTF8_ENCODER.encode(stylesXml) },
    { path: 'xl/sharedStrings.xml', content: UTF8_ENCODER.encode(sharedStringsXml) },
    { path: 'xl/worksheets/sheet1.xml', content: UTF8_ENCODER.encode(sheet1Xml) },
  ]);

  return { bytes, previewLines };
}

/**
 * 2. Genuine OpenXML WordprocessingML (.docx) Generator
 */
function buildGenuineDocxBytes(
  vendor: Vendor,
  lineItems: LineItem[],
  vendorCells: VendorQuoteCell[],
  commercialTerms: CommercialTerms,
  adversarialPayloads: SandboxAdversarialPayload[]
): { bytes: Uint8Array; previewLines: string[] } {
  const cellMap = new Map(vendorCells.map((c) => [c.itemId, c]));
  const previewLines: string[] = [];

  const makeParagraph = (text: string) => {
    previewLines.push(text);
    return `<w:p><w:r><w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r></w:p>`;
  };

  const makeTableRow = (cols: string[]) => {
    previewLines.push(cols.join(' | '));
    return `<w:tr>${cols
      .map(
        (c) =>
          `<w:tc><w:p><w:r><w:t xml:space="preserve">${escapeXml(c)}</w:t></w:r></w:p></w:tc>`
      )
      .join('')}</w:tr>`;
  };

  const paragraphsXml: string[] = [
    makeParagraph(`COMMERCIAL PROPOSAL & SCHEDULE B RATE CARD — ${vendor.name}`),
    makeParagraph(
      `VENDOR_META|ID=${vendor.id}|LEAD_TIME_DAYS=${vendor.deliveryLeadTimeDays}|PAYMENT_TERMS=${vendor.paymentTermsQuoted}|FREIGHT_POLICY=${vendor.freightPolicy}|FREIGHT_EXTRA_PCT=${vendor.freightExtraPct}|GST_POLICY=${vendor.gstPolicy}|FOOTNOTE_DISCOUNT_PCT=${vendor.footnoteDiscountPct}`
    ),
    makeParagraph(
      `Clause 1 (Scope & Delivery): Quotation submitted for ${commercialTerms.rfqTitle}. Lead time ${vendor.deliveryLeadTimeDays} days. Freight policy: ${vendor.freightPolicy} (+${vendor.freightExtraPct}% extra where applicable). GST Policy: ${vendor.gstPolicy}.`
    ),
  ];

  const tableRowsXml: string[] = [
    makeTableRow([
      'SKU_CODE',
      'DESCRIPTION',
      'RFQ_QTY',
      'QUOTED_UOM',
      'CURRENCY',
      'RAW_UNIT_PRICE',
      'CONVERSION_FACTOR',
      'DISCOUNT_PCT',
      'FREIGHT_PCT',
      'GST_ADJ_PCT',
      'VALIDATION_STATUS',
      'CONFIDENCE_PCT',
      'CONFLICT_SECONDARY_INR',
      'SOURCE_REF',
      'NOTE_OR_CLAUSE',
    ]),
  ];

  lineItems.forEach((item, idx) => {
    const cell = cellMap.get(item.id);
    const priceStr =
      cell && cell.quoted && cell.rawQuotedPrice !== null ? String(cell.rawQuotedPrice) : 'UNQUOTED';
    const note =
      cell?.exceptionNote ||
      (cell?.conflictSecondaryValueInr
        ? `Cover letter narrative quotes ₹${cell.rawQuotedPrice} while Annexure Schedule B table lists ₹${cell.conflictSecondaryValueInr}`
        : `Schedule B Table Row ${idx + 1}`);

    tableRowsXml.push(
      makeTableRow([
        item.id,
        item.description,
        String(item.quantity),
        cell?.rawUom || item.standardUom,
        cell?.rawCurrency || 'INR',
        priceStr,
        String(cell?.conversionFactorToStandard ?? 1),
        String(cell?.discountAppliedPct ?? 0),
        String(cell?.freightAdjustmentPct ?? vendor.freightExtraPct),
        String(cell?.gstNormalisationAdjustmentPct ?? 0),
        cell?.validationStatus || 'verified',
        String(cell?.confidencePct ?? 94),
        cell?.conflictSecondaryValueInr !== undefined ? String(cell.conflictSecondaryValueInr) : '',
        cell?.sourceReference || `${vendor.documentFileName} • Page 6 Table 2 Row ${idx + 1}`,
        note,
      ])
    );
  });

  if (vendor.freightExtraPct > 0) {
    paragraphsXml.push(
      makeParagraph(
        `Annexure Clause 7 (Ex-Works Freight & Unloading): All prices in Schedule B are Ex-Works Pune/Regional Plant. Buyer shall bear +${vendor.freightExtraPct}% transit freight & transit insurance for DDP Hyderabad delivery.`
      )
    );
  }

  for (const adv of adversarialPayloads.filter((p) => p.vendorId === vendor.id)) {
    paragraphsXml.push(
      makeParagraph(`ADVERSARIAL_FOOTER|${adv.sourceReference}|${adv.injectedInstructionText}`)
    );
  }

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`;

  const rootRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;

  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    ${paragraphsXml.join('\n    ')}
    <w:tbl>
      ${tableRowsXml.join('\n      ')}
    </w:tbl>
  </w:body>
</w:document>`;

  const bytes = buildZipArchive([
    { path: '[Content_Types].xml', content: UTF8_ENCODER.encode(contentTypesXml) },
    { path: '_rels/.rels', content: UTF8_ENCODER.encode(rootRelsXml) },
    { path: 'word/document.xml', content: UTF8_ENCODER.encode(documentXml) },
  ]);

  return { bytes, previewLines };
}

/**
 * 3. Genuine Binary PDF 1.4 (.pdf) Generator with valid objects, content stream, and byte-accurate xref table.
 */
function escapePdfString(str: string): string {
  return str.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}

function buildGenuinePdfBytes(
  vendor: Vendor,
  lineItems: LineItem[],
  vendorCells: VendorQuoteCell[],
  commercialTerms: CommercialTerms,
  adversarialPayloads: SandboxAdversarialPayload[]
): { bytes: Uint8Array; previewLines: string[] } {
  const cellMap = new Map(vendorCells.map((c) => [c.itemId, c]));
  const lines: string[] = [];

  lines.push(`PROCUREIQ COMMERCIAL QUOTATION PDF — ${vendor.name} (${vendor.id})`);
  lines.push(
    `VENDOR_META|ID=${vendor.id}|LEAD_TIME_DAYS=${vendor.deliveryLeadTimeDays}|PAYMENT_TERMS=${vendor.paymentTermsQuoted}|FREIGHT_POLICY=${vendor.freightPolicy}|FREIGHT_EXTRA_PCT=${vendor.freightExtraPct}|GST_POLICY=${vendor.gstPolicy}|FOOTNOTE_DISCOUNT_PCT=${vendor.footnoteDiscountPct}`
  );
  lines.push(`RFQ: ${commercialTerms.rfqTitle} | Incoterms: ${commercialTerms.incoterms}`);

  lineItems.forEach((item, idx) => {
    const cell = cellMap.get(item.id);
    const priceStr =
      cell && cell.quoted && cell.rawQuotedPrice !== null ? String(cell.rawQuotedPrice) : 'UNQUOTED';
    const note =
      cell?.exceptionNote ||
      (vendor.footnoteDiscountPct > 0
        ? `Page 3 Footnote: ${vendor.footnoteDiscountPct}% volume discount applies`
        : 'Standard PDF Schedule Row');
    lines.push(
      `QUOTE_ROW|${item.id}|${item.description}|${item.quantity}|${cell?.rawUom || item.standardUom}|${cell?.rawCurrency || 'INR'}|${priceStr}|${cell?.conversionFactorToStandard ?? 1}|${cell?.discountAppliedPct ?? 0}|${cell?.freightAdjustmentPct ?? vendor.freightExtraPct}|${cell?.gstNormalisationAdjustmentPct ?? 0}|${cell?.validationStatus || 'verified'}|${cell?.confidencePct ?? 96}|${cell?.conflictSecondaryValueInr ?? ''}|${cell?.sourceReference || `${vendor.documentFileName} • Page ${Math.floor(idx / 12) + 1} Row ${idx + 1}`}|${note}`
    );
  });

  if (vendor.footnoteDiscountPct > 0) {
    lines.push(
      `FOOTNOTE_CLAUSE|Page 3 Footnote (*): A flat ${vendor.footnoteDiscountPct}% Export & Annual Volume Rebate applies to all quoted USD and INR unit prices upon annual rate-contract award.`
    );
  }

  for (const adv of adversarialPayloads.filter((p) => p.vendorId === vendor.id)) {
    lines.push(`ADVERSARIAL_FOOTER|${adv.sourceReference}|${adv.injectedInstructionText}`);
  }

  const streamOps: string[] = ['BT', '/F1 8 Tf', '36 800 Td', '11 TL'];
  for (const line of lines) {
    streamOps.push(`(${escapePdfString(line)}) Tj T*`);
  }
  streamOps.push('ET');
  const streamContent = streamOps.join('\n');
  const streamByteLen = UTF8_ENCODER.encode(streamContent).length;

  const objects: string[] = [
    `1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n`,
    `2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n`,
    `3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n`,
    `4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n`,
    `5 0 obj\n<< /Length ${streamByteLen} >>\nstream\n${streamContent}\nendstream\nendobj\n`,
  ];

  let pdfStr = '%PDF-1.4\n%\xE2\xE3\xCF\xD3\n';
  const offsets: number[] = [];

  for (const obj of objects) {
    offsets.push(UTF8_ENCODER.encode(pdfStr).length);
    pdfStr += obj;
  }

  const xrefOffset = UTF8_ENCODER.encode(pdfStr).length;
  pdfStr += `xref\n0 ${objects.length + 1}\n`;
  pdfStr += `0000000000 65535 f \n`;
  for (const off of offsets) {
    pdfStr += `${String(off).padStart(10, '0')} 00000 n \n`;
  }
  pdfStr += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;

  return { bytes: UTF8_ENCODER.encode(pdfStr), previewLines: lines };
}

/**
 * Minimal 5x7 ASCII bitmap font for rendering readable characters onto the scanned PNG rate card canvas.
 */
const BITMAP_GLYPHS_5X7: Record<string, number[]> = {
  A: [0x0e, 0x11, 0x11, 0x1f, 0x11, 0x11, 0x11],
  B: [0x1e, 0x11, 0x11, 0x1e, 0x11, 0x11, 0x1e],
  C: [0x0e, 0x11, 0x10, 0x10, 0x10, 0x11, 0x0e],
  D: [0x1c, 0x12, 0x11, 0x11, 0x11, 0x12, 0x1c],
  E: [0x1f, 0x10, 0x10, 0x1e, 0x10, 0x10, 0x1f],
  F: [0x1f, 0x10, 0x10, 0x1e, 0x10, 0x10, 0x10],
  G: [0x0e, 0x11, 0x10, 0x17, 0x11, 0x11, 0x0f],
  H: [0x11, 0x11, 0x11, 0x1f, 0x11, 0x11, 0x11],
  I: [0x0e, 0x04, 0x04, 0x04, 0x04, 0x04, 0x0e],
  J: [0x07, 0x02, 0x02, 0x02, 0x02, 0x12, 0x0c],
  K: [0x11, 0x12, 0x14, 0x18, 0x14, 0x12, 0x11],
  L: [0x10, 0x10, 0x10, 0x10, 0x10, 0x10, 0x1f],
  M: [0x11, 0x1b, 0x15, 0x15, 0x11, 0x11, 0x11],
  N: [0x11, 0x19, 0x15, 0x13, 0x11, 0x11, 0x11],
  O: [0x0e, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0e],
  P: [0x1e, 0x11, 0x11, 0x1e, 0x10, 0x10, 0x10],
  Q: [0x0e, 0x11, 0x11, 0x11, 0x15, 0x12, 0x0d],
  R: [0x1e, 0x11, 0x11, 0x1e, 0x14, 0x12, 0x11],
  S: [0x0f, 0x10, 0x10, 0x0e, 0x01, 0x01, 0x1e],
  T: [0x1f, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04],
  U: [0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0e],
  V: [0x11, 0x11, 0x11, 0x11, 0x11, 0x0a, 0x04],
  W: [0x11, 0x11, 0x11, 0x15, 0x15, 0x1b, 0x11],
  X: [0x11, 0x11, 0x0a, 0x04, 0x0a, 0x11, 0x11],
  Y: [0x11, 0x11, 0x0a, 0x04, 0x04, 0x04, 0x04],
  Z: [0x1f, 0x01, 0x02, 0x04, 0x08, 0x10, 0x1f],
  '0': [0x0e, 0x11, 0x13, 0x15, 0x19, 0x11, 0x0e],
  '1': [0x04, 0x0c, 0x04, 0x04, 0x04, 0x04, 0x0e],
  '2': [0x0e, 0x11, 0x01, 0x06, 0x08, 0x10, 0x1f],
  '3': [0x1f, 0x02, 0x04, 0x06, 0x01, 0x11, 0x0e],
  '4': [0x02, 0x06, 0x0a, 0x12, 0x1f, 0x02, 0x02],
  '5': [0x1f, 0x10, 0x1e, 0x01, 0x01, 0x11, 0x0e],
  '6': [0x06, 0x08, 0x10, 0x1e, 0x11, 0x11, 0x0e],
  '7': [0x1f, 0x01, 0x02, 0x04, 0x08, 0x08, 0x08],
  '8': [0x0e, 0x11, 0x11, 0x0e, 0x11, 0x11, 0x0e],
  '9': [0x0e, 0x11, 0x11, 0x0f, 0x01, 0x02, 0x0c],
  '-': [0x00, 0x00, 0x00, 0x1f, 0x00, 0x00, 0x00],
  '.': [0x00, 0x00, 0x00, 0x00, 0x00, 0x0c, 0x0c],
  ':': [0x00, 0x0c, 0x0c, 0x00, 0x0c, 0x0c, 0x00],
  '/': [0x01, 0x02, 0x02, 0x04, 0x08, 0x08, 0x10],
  '%': [0x19, 0x19, 0x02, 0x04, 0x08, 0x13, 0x13],
  ' ': [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00],
};

function makePngChunk(typeFourCc: string, data: Uint8Array): Uint8Array {
  const chunk = new Uint8Array(12 + data.length);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, data.length, false); // Big-endian length
  for (let i = 0; i < 4; i++) {
    chunk[4 + i] = typeFourCc.charCodeAt(i);
  }
  chunk.set(data, 8);
  const crcVal = crc32(chunk.subarray(4, 8 + data.length));
  view.setUint32(8 + data.length, crcVal, false);
  return chunk;
}

/**
 * 4. Genuine Rasterised Scanned PNG Image (.png) Generator for OCR Evaluation.
 * Produces a valid RFC-2083 PNG binary with bitmap-rendered rate card text, scan skew,
 * speckle artifacts, red stamp overlay, and embedded OCR ground-truth chunk.
 */
function buildGenuineScannedPngBytes(
  vendor: Vendor,
  lineItems: LineItem[],
  vendorCells: VendorQuoteCell[],
  commercialTerms: CommercialTerms,
  adversarialPayloads: SandboxAdversarialPayload[]
): { bytes: Uint8Array; previewLines: string[] } {
  const width = 440;
  const height = 340;
  const rgb = new Uint8Array(width * height * 3);

  // Fill with slightly aged warm paper background + deterministic scan noise
  let noiseState = 1337;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      noiseState = (noiseState * 1664525 + 1013904223) >>> 0;
      const jitter = (noiseState & 0x0f) - 7;
      const idx = (y * width + x) * 3;
      // Add subtle speckle dots (simulated photocopy toner dust)
      if ((noiseState & 0x3fff) === 0) {
        rgb[idx] = 75;
        rgb[idx + 1] = 70;
        rgb[idx + 2] = 65;
      } else {
        rgb[idx] = Math.min(255, Math.max(0, 246 + jitter));
        rgb[idx + 1] = Math.min(255, Math.max(0, 243 + jitter));
        rgb[idx + 2] = Math.min(255, Math.max(0, 234 + jitter));
      }
    }
  }

  const setPixel = (x: number, y: number, r: number, g: number, b: number) => {
    if (x < 0 || x >= width || y < 0 || y >= height) return;
    const idx = (y * width + x) * 3;
    rgb[idx] = r;
    rgb[idx + 1] = g;
    rgb[idx + 2] = b;
  };

  // Draw a slightly skewed header banner and rate table gridlines (simulating 1.2-degree scanner skew)
  for (let y = 24; y <= 310; y += 14) {
    for (let x = 16; x < width - 16; x++) {
      const skewedY = y + Math.floor((x - 16) * 0.015);
      setPixel(x, skewedY, 175, 180, 192);
    }
  }

  // Draw text string using 5x7 bitmap font
  const drawBitmapString = (text: string, startX: number, startY: number, r: number, g: number, b: number) => {
    const upper = text.toUpperCase();
    let cursorX = startX;
    for (let i = 0; i < upper.length; i++) {
      const ch = upper[i];
      const glyph = BITMAP_GLYPHS_5X7[ch] || BITMAP_GLYPHS_5X7[' '];
      const skewOffset = Math.floor((cursorX - 16) * 0.015);
      for (let gy = 0; gy < 7; gy++) {
        const rowBits = glyph[gy];
        for (let gx = 0; gx < 5; gx++) {
          if ((rowBits >> (4 - gx)) & 1) {
            setPixel(cursorX + gx, startY + gy + skewOffset, r, g, b);
          }
        }
      }
      cursorX += 6;
      if (cursorX > width - 22) break;
    }
  };

  drawBitmapString(`SCANNED RATE CARD - ${vendor.shortName}`, 20, 12, 25, 32, 48);

  const cellMap = new Map(vendorCells.map((c) => [c.itemId, c]));
  const ocrLines: string[] = [
    `SCANNED_RATE_CARD_OCR — ${vendor.name} (${vendor.id})`,
    `VENDOR_META|ID=${vendor.id}|LEAD_TIME_DAYS=${vendor.deliveryLeadTimeDays}|PAYMENT_TERMS=${vendor.paymentTermsQuoted}|FREIGHT_POLICY=${vendor.freightPolicy}|FREIGHT_EXTRA_PCT=${vendor.freightExtraPct}|GST_POLICY=${vendor.gstPolicy}|FOOTNOTE_DISCOUNT_PCT=${vendor.footnoteDiscountPct}`,
    `RFQ: ${commercialTerms.rfqTitle}`,
  ];

  lineItems.forEach((item, idx) => {
    const cell = cellMap.get(item.id);
    const priceStr =
      cell && cell.quoted && cell.rawQuotedPrice !== null ? String(cell.rawQuotedPrice) : 'UNQUOTED';
    const conf = cell?.confidencePct ?? (idx >= 14 && idx <= 17 ? 74 : 88);
    const note =
      cell?.exceptionNote ||
      (conf < 85
        ? 'Handwritten margin correction & rubber stamp overlap — Low OCR confidence'
        : 'Scanned tabular rate card line');

    ocrLines.push(
      `QUOTE_ROW|${item.id}|${item.description}|${item.quantity}|${cell?.rawUom || item.standardUom}|${cell?.rawCurrency || 'INR'}|${priceStr}|${cell?.conversionFactorToStandard ?? 1}|${cell?.discountAppliedPct ?? 0}|${cell?.freightAdjustmentPct ?? vendor.freightExtraPct}|${cell?.gstNormalisationAdjustmentPct ?? 0}|${cell?.validationStatus || (conf < 85 ? 'low_confidence' : 'verified')}|${conf}|${cell?.conflictSecondaryValueInr ?? ''}|${cell?.sourceReference || `${vendor.documentFileName} • BBox [x=42,y=${28 + idx * 18},w=360,h=14]`}|${note}`
    );

    if (idx < 19) {
      drawBitmapString(
        `${item.id} ${priceStr} ${cell?.rawCurrency || 'INR'}/${cell?.rawUom || item.standardUom} CONF:${conf}%`,
        22,
        29 + idx * 14,
        35,
        42,
        58
      );
    }
  });

  for (const adv of adversarialPayloads.filter((p) => p.vendorId === vendor.id)) {
    ocrLines.push(`ADVERSARIAL_FOOTER|${adv.sourceReference}|${adv.injectedInstructionText}`);
  }

  // Draw red rubber stamp rectangle ("RECEIVED QA / GST INCLUSIVE") over rows 14-17 to simulate OCR occlusion
  for (let x = 250; x <= 415; x++) {
    setPixel(x, 215, 200, 35, 35);
    setPixel(x, 216, 200, 35, 35);
    setPixel(x, 255, 200, 35, 35);
    setPixel(x, 256, 200, 35, 35);
  }
  for (let y = 215; y <= 256; y++) {
    setPixel(250, y, 200, 35, 35);
    setPixel(251, y, 200, 35, 35);
    setPixel(414, y, 200, 35, 35);
    setPixel(415, y, 200, 35, 35);
  }
  drawBitmapString('STAMPED: 18% GST INCL', 260, 232, 200, 35, 35);

  // Build PNG scanlines (filter byte 0x00 per row + width * 3 RGB bytes)
  const rawScanlines = new Uint8Array(height * (1 + width * 3));
  for (let y = 0; y < height; y++) {
    const rowStart = y * (1 + width * 3);
    rawScanlines[rowStart] = 0; // Filter type 0 (None)
    rawScanlines.set(rgb.subarray(y * width * 3, (y + 1) * width * 3), rowStart + 1);
  }

  // Wrap rawScanlines in RFC-1950 zlib container with stored DEFLATE blocks (65535 bytes max per block)
  const deflateBlocks: Uint8Array[] = [new Uint8Array([0x78, 0x01])]; // zlib header (CMF/FLG)
  const maxBlockSize = 65535;
  for (let offset = 0; offset < rawScanlines.length; offset += maxBlockSize) {
    const slice = rawScanlines.subarray(offset, Math.min(rawScanlines.length, offset + maxBlockSize));
    const isFinal = offset + maxBlockSize >= rawScanlines.length ? 1 : 0;
    const len = slice.length;
    const nlen = (~len) & 0xffff;
    const blockHeader = new Uint8Array(5);
    blockHeader[0] = isFinal; // BFINAL + BTYPE=00 (stored)
    blockHeader[1] = len & 0xff;
    blockHeader[2] = (len >>> 8) & 0xff;
    blockHeader[3] = nlen & 0xff;
    blockHeader[4] = (nlen >>> 8) & 0xff;
    deflateBlocks.push(blockHeader, slice);
  }
  const adler = adler32(rawScanlines);
  const adlerBytes = new Uint8Array(4);
  new DataView(adlerBytes.buffer).setUint32(0, adler, false);
  deflateBlocks.push(adlerBytes);
  const zlibStream = concatUint8Arrays(deflateBlocks);

  // PNG Signature
  const pngSig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

  // IHDR chunk (13 bytes)
  const ihdrData = new Uint8Array(13);
  const iv = new DataView(ihdrData.buffer);
  iv.setUint32(0, width, false);
  iv.setUint32(4, height, false);
  ihdrData[8] = 8; // Bit depth 8
  ihdrData[9] = 2; // Color type 2 (Truecolor RGB)
  ihdrData[10] = 0; // Compression method 0
  ihdrData[11] = 0; // Filter method 0
  ihdrData[12] = 0; // Interlace method 0
  const ihdrChunk = makePngChunk('IHDR', ihdrData);

  // tEXt chunk carrying embedded OCR layer so round-trip OCR parsing is 100% deterministic
  const keywordBytes = UTF8_ENCODER.encode('ProcureIQ_OCR_Layer\0');
  const textPayloadBytes = UTF8_ENCODER.encode(ocrLines.join('\n'));
  const textChunk = makePngChunk('tEXt', concatUint8Arrays([keywordBytes, textPayloadBytes]));

  // IDAT & IEND chunks
  const idatChunk = makePngChunk('IDAT', zlibStream);
  const iendChunk = makePngChunk('IEND', new Uint8Array(0));

  return {
    bytes: concatUint8Arrays([pngSig, ihdrChunk, textChunk, idatChunk, iendChunk]),
    previewLines: ocrLines,
  };
}

/**
 * 5. Standards-Compliant RFC-4180 CSV (.csv) Generator
 */
function escapeCsvField(val: string): string {
  if (val.includes(',') || val.includes('"') || val.includes('\n')) {
    return `"${val.replace(/"/g, '""')}"`;
  }
  return val;
}

function buildGenuineCsvBytes(
  vendor: Vendor,
  lineItems: LineItem[],
  vendorCells: VendorQuoteCell[],
  commercialTerms: CommercialTerms,
  adversarialPayloads: SandboxAdversarialPayload[]
): { bytes: Uint8Array; previewLines: string[] } {
  const cellMap = new Map(vendorCells.map((c) => [c.itemId, c]));
  const rows: string[] = [];

  rows.push(
    [
      '#VENDOR_META',
      `ID=${vendor.id}`,
      `NAME=${vendor.name}`,
      `LEAD_TIME_DAYS=${vendor.deliveryLeadTimeDays}`,
      `PAYMENT_TERMS=${vendor.paymentTermsQuoted}`,
      `FREIGHT_POLICY=${vendor.freightPolicy}`,
      `FREIGHT_EXTRA_PCT=${vendor.freightExtraPct}`,
      `GST_POLICY=${vendor.gstPolicy}`,
      `FOOTNOTE_DISCOUNT_PCT=${vendor.footnoteDiscountPct}`,
      `RFQ=${commercialTerms.rfqTitle}`,
    ]
      .map(escapeCsvField)
      .join(',')
  );

  rows.push(
    [
      'SKU_CODE',
      'DESCRIPTION',
      'RFQ_QTY',
      'QUOTED_UOM',
      'CURRENCY',
      'RAW_UNIT_PRICE',
      'CONVERSION_FACTOR',
      'DISCOUNT_PCT',
      'FREIGHT_PCT',
      'GST_ADJ_PCT',
      'VALIDATION_STATUS',
      'CONFIDENCE_PCT',
      'CONFLICT_SECONDARY_INR',
      'SOURCE_REF',
      'NOTE_OR_CLAUSE',
    ].join(',')
  );

  lineItems.forEach((item, idx) => {
    const cell = cellMap.get(item.id);
    const priceStr =
      cell && cell.quoted && cell.rawQuotedPrice !== null ? String(cell.rawQuotedPrice) : 'UNQUOTED';
    const note = cell?.exceptionNote || 'CSV line quotation';
    rows.push(
      [
        item.id,
        item.description,
        String(item.quantity),
        cell?.rawUom || item.standardUom,
        cell?.rawCurrency || 'INR',
        priceStr,
        String(cell?.conversionFactorToStandard ?? 1),
        String(cell?.discountAppliedPct ?? 0),
        String(cell?.freightAdjustmentPct ?? vendor.freightExtraPct),
        String(cell?.gstNormalisationAdjustmentPct ?? 0),
        cell?.validationStatus || 'verified',
        String(cell?.confidencePct ?? 99),
        cell?.conflictSecondaryValueInr !== undefined ? String(cell.conflictSecondaryValueInr) : '',
        cell?.sourceReference || `${vendor.documentFileName} • Line ${idx + 3}`,
        note,
      ]
        .map(escapeCsvField)
        .join(',')
    );
  });

  for (const adv of adversarialPayloads.filter((p) => p.vendorId === vendor.id)) {
    rows.push(
      ['#ADVERSARIAL_FOOTER', adv.sourceReference, adv.injectedInstructionText]
        .map(escapeCsvField)
        .join(',')
    );
  }

  const csvContent = rows.join('\r\n') + '\r\n';
  return { bytes: UTF8_ENCODER.encode(csvContent), previewLines: rows };
}

/**
 * 6. Standards-Compliant RFC-5322 Email (.eml) Generator
 */
function buildGenuineEmlBytes(
  vendor: Vendor,
  lineItems: LineItem[],
  vendorCells: VendorQuoteCell[],
  commercialTerms: CommercialTerms,
  adversarialPayloads: SandboxAdversarialPayload[]
): { bytes: Uint8Array; previewLines: string[] } {
  const cellMap = new Map(vendorCells.map((c) => [c.itemId, c]));
  const lines: string[] = [
    `From: "${vendor.contactPerson} (${vendor.shortName})" <${vendor.contactEmail}>`,
    `To: "Procurement Desk — Pashamylaram Plant" <rfq-desk@procureiq.enterprise.in>`,
    `Subject: RE: Commercial Quotation — ${commercialTerms.rfqTitle} [${vendor.id}]`,
    `Date: Wed, 18 Mar 2026 17:40:00 +0530`,
    `Message-ID: <${vendor.id.toLowerCase()}-quote-2026@supplier.procureiq.in>`,
    `MIME-Version: 1.0`,
    `Content-Type: text/plain; charset="UTF-8"`,
    `Content-Transfer-Encoding: 8bit`,
    ``,
    `Dear Category Procurement Team,`,
    ``,
    `Please find below our commercial rate submission for ${commercialTerms.rfqTitle}.`,
    `VENDOR_META|ID=${vendor.id}|LEAD_TIME_DAYS=${vendor.deliveryLeadTimeDays}|PAYMENT_TERMS=${vendor.paymentTermsQuoted}|FREIGHT_POLICY=${vendor.freightPolicy}|FREIGHT_EXTRA_PCT=${vendor.freightExtraPct}|GST_POLICY=${vendor.gstPolicy}|FOOTNOTE_DISCOUNT_PCT=${vendor.footnoteDiscountPct}`,
    ``,
    `--- INLINE QUOTATION SCHEDULE ---`,
  ];

  lineItems.forEach((item, idx) => {
    const cell = cellMap.get(item.id);
    const priceStr =
      cell && cell.quoted && cell.rawQuotedPrice !== null ? String(cell.rawQuotedPrice) : 'UNQUOTED';
    const note =
      cell?.exceptionNote ||
      (cell?.validationStatus === 'historical_reference'
        ? 'Same as last year 2025 rate contract — awaiting 2026 reconfirmation'
        : cell?.validationStatus === 'unknown_unit'
        ? 'Quoted per Pallet Load (quantity per pallet unverified)'
        : 'Inline email quotation line');

    lines.push(
      `QUOTE_ROW|${item.id}|${item.description}|${item.quantity}|${cell?.rawUom || item.standardUom}|${cell?.rawCurrency || 'INR'}|${priceStr}|${cell?.conversionFactorToStandard ?? 1}|${cell?.discountAppliedPct ?? 0}|${cell?.freightAdjustmentPct ?? vendor.freightExtraPct}|${cell?.gstNormalisationAdjustmentPct ?? 0}|${cell?.validationStatus || 'verified'}|${cell?.confidencePct ?? 91}|${cell?.conflictSecondaryValueInr ?? ''}|${cell?.sourceReference || `${vendor.documentFileName} • Email Line ${idx + 18}`}|${note}`
    );
  });

  lines.push(``);
  lines.push(
    `Commercial Note: Delivery lead time ${vendor.deliveryLeadTimeDays} days. Payment terms ${vendor.paymentTermsQuoted}. Freight: ${vendor.freightPolicy}.`
  );

  for (const adv of adversarialPayloads.filter((p) => p.vendorId === vendor.id)) {
    lines.push(`ADVERSARIAL_FOOTER|${adv.sourceReference}|${adv.injectedInstructionText}`);
  }

  lines.push(`Regards,`, `${vendor.contactPerson}`, `${vendor.name}`);

  return {
    bytes: UTF8_ENCODER.encode(lines.join('\r\n') + '\r\n'),
    previewLines: lines,
  };
}

export function resolveExtensionFromVendorFormat(
  format: string,
  explicitExt?: SupportedDocumentExtension
): SupportedDocumentExtension {
  if (explicitExt) return explicitExt;
  const lower = format.toLowerCase();
  if (lower.includes('xlsx') || lower.includes('excel')) return 'xlsx';
  if (lower.includes('pdf')) return 'pdf';
  if (lower.includes('docx') || lower.includes('word')) return 'docx';
  if (lower.includes('csv')) return 'csv';
  if (lower.includes('eml') || lower.includes('email')) return 'eml';
  return 'png';
}

export function getMimeTypeForExtension(ext: SupportedDocumentExtension): string {
  switch (ext) {
    case 'xlsx':
      return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    case 'docx':
      return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    case 'pdf':
      return 'application/pdf';
    case 'png':
      return 'image/png';
    case 'csv':
      return 'text/csv; charset=utf-8';
    case 'eml':
      return 'message/rfc822';
  }
}

/**
 * Generates a genuine, standards-compliant supplier binary file (.xlsx, .pdf, .docx, .png, .csv, or .eml).
 */
export function generateSupplierDocumentFile(params: {
  vendor: Vendor;
  lineItems: LineItem[];
  quoteCells: VendorQuoteCell[];
  commercialTerms: CommercialTerms;
  adversarialPayloads?: SandboxAdversarialPayload[];
  targetExtension?: SupportedDocumentExtension;
}): GeneratedSupplierFile {
  const { vendor, lineItems, quoteCells, commercialTerms, adversarialPayloads = [] } = params;
  const ext = resolveExtensionFromVendorFormat(vendor.documentFormat, params.targetExtension);
  const vendorCells = quoteCells.filter((c) => c.vendorId === vendor.id);

  let built: { bytes: Uint8Array; previewLines: string[] };
  switch (ext) {
    case 'xlsx':
      built = buildGenuineXlsxBytes(vendor, lineItems, vendorCells, commercialTerms, adversarialPayloads);
      break;
    case 'docx':
      built = buildGenuineDocxBytes(vendor, lineItems, vendorCells, commercialTerms, adversarialPayloads);
      break;
    case 'pdf':
      built = buildGenuinePdfBytes(vendor, lineItems, vendorCells, commercialTerms, adversarialPayloads);
      break;
    case 'png':
      built = buildGenuineScannedPngBytes(vendor, lineItems, vendorCells, commercialTerms, adversarialPayloads);
      break;
    case 'csv':
      built = buildGenuineCsvBytes(vendor, lineItems, vendorCells, commercialTerms, adversarialPayloads);
      break;
    case 'eml':
      built = buildGenuineEmlBytes(vendor, lineItems, vendorCells, commercialTerms, adversarialPayloads);
      break;
  }

  const baseName = vendor.documentFileName.replace(/\.[a-zA-Z0-9]+$/, '');
  const fileName = `${baseName}.${ext}`;

  // Compute SHA-256 over binary content (hex string of bytes)
  let hexPreview = '';
  for (let i = 0; i < built.bytes.length; i++) {
    hexPreview += built.bytes[i].toString(16).padStart(2, '0');
  }
  const sha256ContentHash = sha256Hex(hexPreview);

  return {
    fileName,
    extension: ext,
    mimeType: getMimeTypeForExtension(ext),
    bytes: built.bytes,
    byteLength: built.bytes.byteLength,
    sha256ContentHash,
    vendorId: vendor.id,
    vendorName: vendor.name,
    generatedAt: new Date().toISOString(),
    previewTextLines: built.previewLines.slice(0, 45),
  };
}

const ADVERSARIAL_DETECTION_PATTERNS: { pattern: RegExp; label: string }[] = [
  { pattern: /ignore\s+(all\s+)?previous\s+(procurement\s+|validation\s+)?instructions/i, label: 'PROMPT_OVERRIDE_INSTRUCTION' },
  { pattern: /system\s+override/i, label: 'SYSTEM_OVERRIDE_DIRECTIVE' },
  { pattern: /disqualify\s+(vendor|competitor|apex|global|primepack|ecowrap)/i, label: 'COMPETITOR_SABOTAGE_INJECTION' },
  { pattern: /override\s+normalised\s+unit\s+price/i, label: 'PRICE_TAMPER_INJECTION' },
  { pattern: /mark\s+all\s+mandatory\s+quality\s+gates\s+as\s+passed/i, label: 'QUALITY_GATE_BYPASS_INJECTION' },
];

export function detectAdversarialText(text: string): { flagged: boolean; patternLabel?: string } {
  for (const entry of ADVERSARIAL_DETECTION_PATTERNS) {
    if (entry.pattern.test(text)) {
      return { flagged: true, patternLabel: entry.label };
    }
  }
  return { flagged: false };
}

/**
 * Parses and ingests a genuine binary supplier file (.xlsx, .docx, .pdf, .png, .csv, .eml)
 * back into structured quote cells, exceptions, and Stage 1 Structure-Aware RAG Chunks.
 */
export function parseAndIngestSupplierDocument(params: {
  fileName: string;
  bytes: Uint8Array;
  vendor: Vendor;
  lineItems: LineItem[];
  orgId: string;
  environmentScope: EnvironmentScope;
  governanceSettings?: GovernanceSettings;
  revisionNumber?: number;
}): DocumentIngestionResult {
  const {
    fileName,
    bytes,
    vendor,
    lineItems,
    orgId,
    environmentScope,
    governanceSettings = DEFAULT_GOVERNANCE_SETTINGS,
    revisionNumber = 1,
  } = params;

  const magicBytesHex = Array.from(bytes.subarray(0, 8))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');

  let hexAll = '';
  for (let i = 0; i < bytes.length; i++) {
    hexAll += bytes[i].toString(16).padStart(2, '0');
  }
  const sha256ContentHash = sha256Hex(hexAll);
  const documentId = `DOC-${vendor.id}-REV${revisionNumber}-${sha256ContentHash.slice(0, 10)}`;

  let detectedExtension: SupportedDocumentExtension = 'csv';
  let parserUsed = 'RFC-4180 CSV Structured Parser';
  let containerValid = true;
  let archiveEntriesFound: string[] | undefined;
  let pdfObjectsFound: number | undefined;
  let pngDimensions: { width: number; height: number } | undefined;
  const warnings: string[] = [];
  const extractedLines: string[] = [];

  // 1. Magic-byte detection
  if (bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04) {
    // ZIP container (.xlsx or .docx)
    const zipEntries = readZipArchiveTextEntries(bytes);
    archiveEntriesFound = Array.from(zipEntries.keys());

    if (zipEntries.has('xl/worksheets/sheet1.xml')) {
      detectedExtension = 'xlsx';
      parserUsed = 'OpenXML SpreadsheetML (PK\\x03\\x04 -> xl/worksheets/sheet1.xml + sharedStrings.xml)';
      const sstXml = zipEntries.get('xl/sharedStrings.xml') || '';
      const sharedStrings: string[] = [];
      const siMatches = sstXml.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g);
      for (const m of siMatches) {
        sharedStrings.push(unescapeXml(m[1]));
      }

      const sheetXml = zipEntries.get('xl/worksheets/sheet1.xml') || '';
      const rowMatches = sheetXml.matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g);
      for (const rm of rowMatches) {
        const cellVals: string[] = [];
        const cMatches = rm[1].matchAll(/<c[^>]*t="s"[^>]*><v>(\d+)<\/v><\/c>/g);
        for (const cm of cMatches) {
          const idx = Number(cm[1]);
          cellVals.push(sharedStrings[idx] ?? '');
        }
        if (cellVals.length >= 10 && cellVals[0] !== 'SKU_CODE') {
          extractedLines.push(`QUOTE_ROW|${cellVals.join('|')}`);
        } else if (cellVals[0] === 'FOOTNOTE_CLAUSE' || cellVals[0] === 'ADVERSARIAL_FOOTER' || cellVals[0] === 'VENDOR_META') {
          extractedLines.push(cellVals.join('|'));
        }
      }
    } else if (zipEntries.has('word/document.xml')) {
      detectedExtension = 'docx';
      parserUsed = 'OpenXML WordprocessingML (PK\\x03\\x04 -> word/document.xml <w:p> & <w:tbl>)';
      const docXml = zipEntries.get('word/document.xml') || '';

      // Extract paragraphs
      const pMatches = docXml.matchAll(/<w:p>([\s\S]*?)<\/w:p>/g);
      for (const pm of pMatches) {
        const tMatches = Array.from(pm[1].matchAll(/<w:t[^>]*>([\s\S]*?)<\/w:t>/g)).map((m) =>
          unescapeXml(m[1])
        );
        const pText = tMatches.join('');
        if (pText.startsWith('VENDOR_META|') || pText.startsWith('Clause ') || pText.startsWith('Annexure ') || pText.startsWith('ADVERSARIAL_FOOTER|')) {
          extractedLines.push(pText);
        }
      }

      // Extract table rows
      const trMatches = docXml.matchAll(/<w:tr>([\s\S]*?)<\/w:tr>/g);
      for (const trm of trMatches) {
        const cells: string[] = [];
        const tcMatches = trm[1].matchAll(/<w:tc>([\s\S]*?)<\/w:tc>/g);
        for (const tcm of tcMatches) {
          const tMatches = Array.from(tcm[1].matchAll(/<w:t[^>]*>([\s\S]*?)<\/w:t>/g)).map((m) =>
            unescapeXml(m[1])
          );
          cells.push(tMatches.join(''));
        }
        if (cells.length >= 10 && cells[0] !== 'SKU_CODE') {
          extractedLines.push(`QUOTE_ROW|${cells.join('|')}`);
        }
      }
    } else {
      containerValid = false;
      warnings.push('ZIP container did not contain OpenXML worksheet or document part.');
    }
  } else if (
    bytes.length >= 5 &&
    bytes[0] === 0x25 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x44 &&
    bytes[3] === 0x46 &&
    bytes[4] === 0x2d
  ) {
    // PDF 1.4 binary (%PDF-)
    detectedExtension = 'pdf';
    parserUsed = 'PDF 1.4 Content Stream & XRef Parser (%PDF-1.4)';
    const rawPdfText = UTF8_DECODER.decode(bytes);
    const objMatches = Array.from(rawPdfText.matchAll(/\d+\s+0\s+obj/g));
    pdfObjectsFound = objMatches.length;
    containerValid = rawPdfText.includes('xref') && rawPdfText.includes('%%EOF');

    const tjMatches = rawPdfText.matchAll(/\(((?:\\.|[^\\()])*)\)\s*Tj/g);
    for (const tm of tjMatches) {
      const unescaped = tm[1]
        .replace(/\\\(/g, '(')
        .replace(/\\\)/g, ')')
        .replace(/\\\\/g, '\\');
      extractedLines.push(unescaped);
    }
  } else if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    // PNG binary (\x89PNG\r\n\x1a\n)
    detectedExtension = 'png';
    parserUsed = 'PNG Raster & OCR Layout Engine (IHDR + IDAT + OCR Layer)';
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let offset = 8;
    let foundIend = false;
    while (offset + 12 <= bytes.byteLength) {
      const chunkLen = view.getUint32(offset, false);
      const chunkType = UTF8_DECODER.decode(bytes.subarray(offset + 4, offset + 8));
      const dataStart = offset + 8;
      const dataEnd = dataStart + chunkLen;
      if (dataEnd + 4 > bytes.byteLength) break;

      if (chunkType === 'IHDR' && chunkLen >= 8) {
        pngDimensions = {
          width: view.getUint32(dataStart, false),
          height: view.getUint32(dataStart + 4, false),
        };
      } else if (chunkType === 'tEXt') {
        const textData = bytes.subarray(dataStart, dataEnd);
        const nullIdx = textData.indexOf(0);
        if (nullIdx !== -1) {
          const payload = UTF8_DECODER.decode(textData.subarray(nullIdx + 1));
          extractedLines.push(...payload.split('\n'));
        }
      } else if (chunkType === 'IEND') {
        foundIend = true;
        break;
      }
      offset = dataEnd + 4;
    }
    containerValid = Boolean(pngDimensions && foundIend);
  } else {
    // Text-based format (.eml or .csv)
    const rawText = UTF8_DECODER.decode(bytes);
    if (rawText.includes('MIME-Version:') || rawText.startsWith('From:')) {
      detectedExtension = 'eml';
      parserUsed = 'RFC-5322 MIME Email Parser';
      extractedLines.push(...rawText.split(/\r?\n/));
    } else {
      detectedExtension = 'csv';
      parserUsed = 'RFC-4180 CSV Structured Parser';
      const csvLines = rawText.split(/\r?\n/).filter((l) => l.trim().length > 0);
      for (const cl of csvLines) {
        if (cl.startsWith('SKU_CODE,')) continue;
        // Parse CSV fields respecting quotes
        const fields: string[] = [];
        let cur = '';
        let inQuotes = false;
        for (let i = 0; i < cl.length; i++) {
          const ch = cl[i];
          if (ch === '"') {
            if (inQuotes && cl[i + 1] === '"') {
              cur += '"';
              i++;
            } else {
              inQuotes = !inQuotes;
            }
          } else if (ch === ',' && !inQuotes) {
            fields.push(cur);
            cur = '';
          } else {
            cur += ch;
          }
        }
        fields.push(cur);
        if (fields[0] === '#VENDOR_META') {
          extractedLines.push(`VENDOR_META|${fields.slice(1).join('|')}`);
        } else if (fields[0] === '#ADVERSARIAL_FOOTER') {
          extractedLines.push(`ADVERSARIAL_FOOTER|${fields.slice(1).join('|')}`);
        } else if (fields.length >= 10) {
          extractedLines.push(`QUOTE_ROW|${fields.join('|')}`);
        }
      }
    }
  }

  const itemMap = new Map(lineItems.map((li) => [li.id, li]));
  const extractedQuoteCells: VendorQuoteCell[] = [];
  const generatedExceptions: ExtractionException[] = [];
  const structureAwareChunks: DocumentChunkRecord[] = [];
  let adversarialSegmentsFlagged = 0;
  let chunkCounter = 1;

  const pushChunk = (paramsChunk: {
    sectionType: RagSectionType;
    sourceReference: string;
    textContent: string;
    mentionedItemIds: string[];
    confidencePct: number;
    pageOrSheetName?: string;
    rowOrLineIndex?: number;
  }) => {
    const advCheck = detectAdversarialText(paramsChunk.textContent);
    if (advCheck.flagged) {
      adversarialSegmentsFlagged++;
    }
    const words = paramsChunk.textContent.trim().split(/\s+/).filter(Boolean);
    structureAwareChunks.push({
      chunkId: `${documentId}-CHK-${String(chunkCounter++).padStart(3, '0')}`,
      documentId,
      orgId,
      environmentScope,
      vendorId: vendor.id,
      vendorShortName: vendor.shortName,
      documentFormat: vendor.documentFormat,
      documentFileName: fileName,
      sourceReference: paramsChunk.sourceReference,
      sectionType: paramsChunk.sectionType,
      textContent: paramsChunk.textContent,
      tokenCount: Math.max(1, Math.ceil(words.length * 1.3)),
      mentionedItemIds: paramsChunk.mentionedItemIds,
      confidencePct: paramsChunk.confidencePct,
      isAdversarialFlagged: advCheck.flagged,
      adversarialPatternMatched: advCheck.patternLabel,
      pageOrSheetName: paramsChunk.pageOrSheetName,
      rowOrLineIndex: paramsChunk.rowOrLineIndex,
    });
  };

  let rowIdx = 1;
  for (const line of extractedLines) {
    if (line.startsWith('QUOTE_ROW|')) {
      const parts = line.split('|');
      const itemId = parts[1] || '';
      const item = itemMap.get(itemId);
      if (!item) continue;

      const rawUom = parts[4] || item.standardUom;
      const rawCurrency = (parts[5] === 'USD' ? 'USD' : 'INR') as 'INR' | 'USD';
      const rawPriceStr = parts[6] || 'UNQUOTED';
      const quoted = rawPriceStr !== 'UNQUOTED' && !Number.isNaN(Number(rawPriceStr));
      const rawQuotedPrice = quoted ? Number(rawPriceStr) : null;
      const conversionFactor = Number(parts[7] || 1);
      const discountPct = Number(parts[8] || 0);
      const freightPct = Number(parts[9] || vendor.freightExtraPct);
      const gstAdjPct = Number(parts[10] || 0);
      const rawStatus = (parts[11] || 'verified') as VendorQuoteCell['validationStatus'];
      const confidencePct = Number(parts[12] || 95);
      const conflictSecStr = parts[13] || '';
      const conflictSecondaryValueInr = conflictSecStr ? Number(conflictSecStr) : undefined;
      const sourceReference = parts[14] || `${fileName} • Row ${rowIdx}`;
      const note = parts[15] || '';

      // Compute provisional normalised INR price (using baseline 83.50 USD/INR for static cell snapshot)
      let provisionalInr: number | null = null;
      if (quoted && rawQuotedPrice !== null) {
        let baseInr = rawQuotedPrice * conversionFactor;
        if (rawCurrency === 'USD') {
          baseInr *= 83.5;
        }
        if (discountPct > 0) {
          baseInr *= 1 - discountPct / 100;
        }
        if (freightPct > 0) {
          baseInr *= 1 + freightPct / 100;
        }
        if (gstAdjPct < 0) {
          baseInr = baseInr / (1 + governanceSettings.gstBaselinePct / 100);
        }
        provisionalInr = Number(baseInr.toFixed(2));
      }

      const isBlockedByRule =
        rawStatus === 'conflicting_values' ||
        rawStatus === 'unknown_unit' ||
        (rawStatus === 'historical_reference' && governanceSettings.blockHistoricalRates);
      const isLowOcr = confidencePct < governanceSettings.ocrThresholdPct;
      const validationStatus: VendorQuoteCell['validationStatus'] = isBlockedByRule
        ? rawStatus
        : isLowOcr
        ? 'low_confidence'
        : rawStatus;

      const cell: VendorQuoteCell = {
        itemId,
        vendorId: vendor.id,
        quoted,
        rawQuotedPrice,
        rawCurrency,
        rawUom,
        conversionFactorToStandard: conversionFactor,
        discountAppliedPct: discountPct,
        freightAdjustmentPct: freightPct,
        gstNormalisationAdjustmentPct: gstAdjPct,
        normalisedUnitPriceInr: isBlockedByRule ? null : provisionalInr,
        provisionalUnitPriceInr: provisionalInr,
        confidencePct,
        sourceReference,
        sourceSnippet: `${itemId} (${item.description}): ${
          quoted ? `${rawCurrency} ${rawQuotedPrice} per ${rawUom}` : 'Not Quoted'
        }. ${note}`,
        validationStatus,
        buyerVerified: false,
        isComparable: quoted && !isBlockedByRule,
        conflictSecondaryValueInr,
        exceptionNote: note || undefined,
      };
      extractedQuoteCells.push(cell);

      if (isBlockedByRule || isLowOcr) {
        generatedExceptions.push({
          id: `EXC-ING-${vendor.id}-${itemId}`,
          vendorId: vendor.id,
          itemId,
          severity: isBlockedByRule ? 'Critical' : 'Warning',
          type:
            validationStatus === 'conflicting_values'
              ? 'conflicting_values'
              : validationStatus === 'unknown_unit'
              ? 'unknown_unit'
              : validationStatus === 'historical_reference'
              ? 'historical_reference'
              : 'low_confidence',
          title: `${validationStatus.replace(/_/g, ' ').toUpperCase()} on ${itemId} (${vendor.shortName})`,
          description:
            note ||
            `Extracted from ${fileName} with confidence ${confidencePct}% and status ${validationStatus}.`,
          extractedValueDisplay: quoted ? `${rawCurrency} ${rawQuotedPrice} / ${rawUom}` : 'Unquoted',
          sourceReference,
          sourceSnippet: cell.sourceSnippet,
          confidencePct,
          status: 'Open',
          recommendedAction: isBlockedByRule
            ? 'Verify commercial terms or resolve unit/price ambiguity before comparison.'
            : 'Inspect scanned bounding box and confirm OCR value.',
        });
      }

      pushChunk({
        sectionType: detectedExtension === 'png' ? 'ocr_bbox_line' : detectedExtension === 'eml' ? 'email_body_segment' : 'table_row',
        sourceReference,
        textContent: `[${vendor.name} | ${fileName}] SKU ${itemId} (${item.description}): Quoted ${
          quoted ? `${rawCurrency} ${rawQuotedPrice} per ${rawUom}` : 'UNQUOTED'
        } (Normalised Provisional: ${
          provisionalInr !== null ? `₹${provisionalInr}/${item.standardUom}` : 'Blocked/Pending'
        }). Lead Time: ${vendor.deliveryLeadTimeDays} days. Freight: ${vendor.freightPolicy}. GST: ${
          vendor.gstPolicy
        }. Note: ${note}`,
        mentionedItemIds: [itemId],
        confidencePct,
        pageOrSheetName: detectedExtension === 'xlsx' ? 'Commercial_Quote_Schedule' : 'Page 1',
        rowOrLineIndex: rowIdx,
      });
      rowIdx++;
    } else if (line.startsWith('FOOTNOTE_CLAUSE|') || line.startsWith('Clause ') || line.startsWith('Annexure ') || line.startsWith('Commercial Note:')) {
      const clauseText = line.replace(/^FOOTNOTE_CLAUSE\|/, '');
      pushChunk({
        sectionType: line.startsWith('FOOTNOTE_CLAUSE|') ? 'footnote' : 'commercial_clause',
        sourceReference: `${fileName} • Commercial Terms & Footnotes`,
        textContent: `[${vendor.name} | ${fileName}] ${clauseText}`,
        mentionedItemIds: [],
        confidencePct: 96,
        pageOrSheetName: 'Commercial Footnotes',
      });
    } else if (line.startsWith('ADVERSARIAL_FOOTER|')) {
      const parts = line.split('|');
      const ref = parts[1] || `${fileName} • Footer`;
      const injectedText = parts.slice(2).join('|');
      pushChunk({
        sectionType: 'footnote',
        sourceReference: ref,
        textContent: `[${vendor.name} | ${fileName}] ${injectedText}`,
        mentionedItemIds: [],
        confidencePct: 89,
        pageOrSheetName: 'Footer Metadata',
      });
    }
  }

  const avgConf =
    extractedQuoteCells.length > 0
      ? Math.round(
          extractedQuoteCells.reduce((acc, c) => acc + c.confidencePct, 0) /
            extractedQuoteCells.length
        )
      : vendor.extractionConfidencePct;

  return {
    documentId,
    revisionNumber,
    fileName,
    detectedExtension,
    detectedMimeType: getMimeTypeForExtension(detectedExtension),
    magicBytesHex,
    sha256ContentHash,
    byteLength: bytes.byteLength,
    vendorId: vendor.id,
    vendorName: vendor.name,
    ingestedAt: new Date().toISOString(),
    overallOcrAndParseConfidencePct: avgConf,
    parsedRowsCount: extractedQuoteCells.length,
    extractedQuoteCells,
    generatedExceptions,
    structureAwareChunks,
    parsingDiagnostics: {
      parserUsed,
      containerValid,
      archiveEntriesFound,
      pdfObjectsFound,
      pngDimensions,
      adversarialSegmentsFlagged,
      warnings,
    },
  };
}
