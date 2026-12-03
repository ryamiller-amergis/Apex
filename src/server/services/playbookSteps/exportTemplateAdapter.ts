/**
 * The `export-template` step type.
 *
 * Deterministic pure-Node OOXML exporter powered by `jszip` (zero Windows COM or external binary
 * dependencies, so it runs identically on Linux Azure App Service / Container Apps and local dev).
 * Supports:
 * - Native `.docx` generation (headings, paragraphs, styled tables)
 * - Multi-tab `.xlsx` workbook generation from scratch
 * - Formula-preserving `.xlsx` template patching (updates exact cells while preserving VLOOKUP/SUM
 *   formulas, hidden tabs, and formatting, and optionally appending an Evidence/Audit sheet)
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import JSZip from 'jszip';
import type {
  ExportTemplateDocxSection,
  ExportTemplateSheet,
  ExportTemplateStepConfig,
} from '../../../shared/types/playbook';
import { resolveDataRoot } from '../../utils/dataDir';
import { readPlaybookProjectFile } from '../playbookRepoFileService';
import { parseStepInput, parseStepOutput } from './descriptorValidation';
import type { PlaybookStepExecutionContext, PlaybookStepOutcome } from './stepRuns';

const STEP_TYPE = 'export-template';

export class PlaybookExportTemplateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PlaybookExportTemplateError';
  }
}

function escapeXml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function sanitizeFileName(name: string): string {
  const base = path.basename(name).replace(/[^A-Za-z0-9._-]/g, '_');
  if (!base || base === '.' || base === '..') {
    throw new PlaybookExportTemplateError(`Invalid export fileName "${name}".`);
  }
  return base;
}

function colIndexToLetter(index: number): string {
  let n = index + 1;
  let result = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    result = String.fromCharCode(65 + rem) + result;
    n = Math.floor((n - 1) / 26);
  }
  return result;
}

function sanitizeSheetName(name: string, fallbackIndex: number): string {
  const cleaned = name.replace(/[\\/?*[\]:]/g, ' ').trim().slice(0, 31);
  return cleaned || `Sheet${fallbackIndex}`;
}

function buildDocxSectionXml(section: ExportTemplateDocxSection): string {
  const parts: string[] = [];
  parts.push(
    `<w:p><w:pPr><w:spacing w:before="200" w:after="80"/></w:pPr>` +
      `<w:r><w:rPr><w:b/><w:color w:val="1B365D"/><w:sz w:val="24"/></w:rPr>` +
      `<w:t>${escapeXml(section.heading)}</w:t></w:r></w:p>`
  );
  if (section.intro) {
    parts.push(
      `<w:p><w:pPr><w:spacing w:before="20" w:after="80"/></w:pPr>` +
        `<w:r><w:rPr><w:i/><w:color w:val="475569"/><w:sz w:val="18"/></w:rPr>` +
        `<w:t xml:space="preserve">${escapeXml(section.intro)}</w:t></w:r></w:p>`
    );
  }
  if (section.table) {
    const { headers, rows } = section.table;
    const totalWidth = 9360;
    const colWidths =
      section.table.columnWidths && section.table.columnWidths.length === headers.length
        ? section.table.columnWidths
        : headers.map(() => Math.floor(totalWidth / Math.max(1, headers.length)));
    const borders =
      '<w:tblBorders>' +
      '<w:top w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/>' +
      '<w:left w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/>' +
      '<w:bottom w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/>' +
      '<w:right w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/>' +
      '<w:insideH w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/>' +
      '<w:insideV w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/>' +
      '</w:tblBorders>';
    const cellMar =
      '<w:tblCellMar><w:top w:w="70" w:type="dxa"/><w:left w:w="110" w:type="dxa"/>' +
      '<w:bottom w:w="70" w:type="dxa"/><w:right w:w="110" w:type="dxa"/></w:tblCellMar>';
    const grid = colWidths.map((w) => `<w:gridCol w:w="${w}"/>`).join('');

    const headerRow = `<w:tr>${headers
      .map(
        (h, i) =>
          `<w:tc><w:tcPr><w:tcW w:w="${colWidths[i]}" w:type="dxa"/>` +
          '<w:shd w:val="clear" w:color="auto" w:fill="1B365D"/></w:tcPr>' +
          `<w:p><w:r><w:rPr><w:b/><w:color w:val="FFFFFF"/><w:sz w:val="19"/></w:rPr>` +
          `<w:t>${escapeXml(h)}</w:t></w:r></w:p></w:tc>`
      )
      .join('')}</w:tr>`;

    const bodyRows = rows
      .map((row, rIdx) => {
        const fill = rIdx % 2 === 1 ? 'F8FAFC' : 'FFFFFF';
        return `<w:tr>${headers
          .map((_, cIdx) => {
            const val = row[cIdx] ?? '';
            const bold = cIdx === 0 ? '<w:b/>' : '';
            const flagged = cIdx > 0 && /\[Needs|URGENT|CRITICAL|WAIVED/i.test(val);
            const color = flagged ? '991B1B' : '1F2937';
            return (
              `<w:tc><w:tcPr><w:tcW w:w="${colWidths[cIdx]}" w:type="dxa"/>` +
              `<w:shd w:val="clear" w:color="auto" w:fill="${fill}"/></w:tcPr>` +
              `<w:p><w:r><w:rPr>${bold}<w:color w:val="${color}"/><w:sz w:val="18"/></w:rPr>` +
              `<w:t xml:space="preserve">${escapeXml(val)}</w:t></w:r></w:p></w:tc>`
            );
          })
          .join('')}</w:tr>`;
      })
      .join('');

    parts.push(
      `<w:tbl><w:tblPr><w:tblW w:w="${totalWidth}" w:type="dxa"/>${borders}${cellMar}</w:tblPr>` +
        `<w:tblGrid>${grid}</w:tblGrid>${headerRow}${bodyRows}</w:tbl>`
    );
  }
  if (section.paragraphs) {
    for (const text of section.paragraphs) {
      parts.push(
        `<w:p><w:pPr><w:spacing w:before="40" w:after="80"/></w:pPr>` +
          `<w:r><w:rPr><w:color w:val="1F2937"/><w:sz w:val="19"/></w:rPr>` +
          `<w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r></w:p>`
      );
    }
  }
  return parts.join('\n');
}

export async function buildDocxBuffer(input: {
  title: string;
  subtitle?: string;
  sections: readonly ExportTemplateDocxSection[];
}): Promise<Buffer> {
  const titleXml =
    `<w:p><w:pPr><w:spacing w:before="80" w:after="80"/></w:pPr>` +
    `<w:r><w:rPr><w:b/><w:color w:val="1B365D"/><w:sz w:val="30"/></w:rPr>` +
    `<w:t>${escapeXml(input.title)}</w:t></w:r></w:p>`;
  const subtitleXml = input.subtitle
    ? `<w:p><w:pPr><w:spacing w:before="20" w:after="140"/></w:pPr>` +
      `<w:r><w:rPr><w:i/><w:color w:val="475569"/><w:sz w:val="18"/></w:rPr>` +
      `<w:t xml:space="preserve">${escapeXml(input.subtitle)}</w:t></w:r></w:p>`
    : '';
  const body = [titleXml, subtitleXml, ...input.sections.map(buildDocxSectionXml)].join('\n');

  const documentXml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
    body +
    '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/>' +
    '<w:pgMar w:top="1080" w:right="1080" w:bottom="1080" w:left="1080" w:header="720" w:footer="720" w:gutter="0"/>' +
    '</w:sectPr></w:body></w:document>';

  const contentTypesXml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
    '</Types>';

  const relsXml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
    '</Relationships>';

  const docRelsXml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>';

  const zip = new JSZip();
  zip.file('[Content_Types].xml', contentTypesXml);
  zip.folder('_rels')?.file('.rels', relsXml);
  zip.folder('word')?.file('document.xml', documentXml);
  zip.folder('word/_rels')?.file('document.xml.rels', docRelsXml);
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

function buildCellXml(ref: string, value: string | number | boolean | null | undefined, styleIdx?: number): string {
  const sAttr = styleIdx !== undefined ? ` s="${styleIdx}"` : '';
  if (value === null || value === undefined || value === '') {
    return `<c r="${ref}"${sAttr}/>`;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return `<c r="${ref}"${sAttr}><v>${value}</v></c>`;
  }
  if (typeof value === 'boolean') {
    return `<c r="${ref}" t="b"${sAttr}><v>${value ? 1 : 0}</v></c>`;
  }
  return `<c r="${ref}" t="inlineStr"${sAttr}><is><t xml:space="preserve">${escapeXml(value)}</t></is></c>`;
}

function buildWorksheetXml(sheet: ExportTemplateSheet): string {
  const colCount = Math.max(
    sheet.headers.length,
    ...sheet.rows.map((r) => r.length),
    1,
  );
  const colsXml = Array.from({ length: colCount }, (_, i) => {
    const headerLen = String(sheet.headers[i] ?? '').length;
    const maxCell = Math.max(
      headerLen,
      ...sheet.rows.slice(0, 50).map((r) => String(r[i] ?? '').length),
    );
    const width = Math.min(65, Math.max(14, maxCell + 4));
    return `<col min="${i + 1}" max="${i + 1}" width="${width}" customWidth="1"/>`;
  }).join('');

  const headerCells = sheet.headers
    .map((h, cIdx) => buildCellXml(`${colIndexToLetter(cIdx)}1`, h, 1))
    .join('');
  const rowXmls = [
    `<row r="1">${headerCells}</row>`,
    ...sheet.rows.map((row, rIdx) => {
      const rowNum = rIdx + 2;
      const cells = row
        .map((val, cIdx) => buildCellXml(`${colIndexToLetter(cIdx)}${rowNum}`, val, 2))
        .join('');
      return `<row r="${rowNum}">${cells}</row>`;
    }),
  ].join('');

  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    `<cols>${colsXml}</cols>` +
    `<sheetData>${rowXmls}</sheetData>` +
    '</worksheet>'
  );
}

export async function buildXlsxBuffer(sheets: readonly ExportTemplateSheet[]): Promise<Buffer> {
  if (sheets.length === 0) {
    throw new PlaybookExportTemplateError('XLSX export requires at least one sheet.');
  }

  const safeNames = sheets.map((s, idx) => sanitizeSheetName(s.name, idx + 1));
  const zip = new JSZip();

  const sheetOverrides = safeNames
    .map(
      (_, idx) =>
        `<Override PartName="/xl/worksheets/sheet${idx + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`
    )
    .join('');

  zip.file(
    '[Content_Types].xml',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
      '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
      sheetOverrides +
      '</Types>'
  );

  zip.folder('_rels')?.file(
    '.rels',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
      '</Relationships>'
  );

  const sheetEntries = safeNames
    .map(
      (name, idx) =>
        `<sheet name="${escapeXml(name)}" sheetId="${idx + 1}" r:id="rId${idx + 1}"/>`
    )
    .join('');
  zip.folder('xl')?.file(
    'workbook.xml',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ' +
      'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
      `<sheets>${sheetEntries}</sheets></workbook>`
  );

  const wbRels = safeNames
    .map(
      (_, idx) =>
        `<Relationship Id="rId${idx + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${idx + 1}.xml"/>`
    )
    .join('');
  zip.folder('xl/_rels')?.file(
    'workbook.xml.rels',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      wbRels +
      `<Relationship Id="rId${safeNames.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
      '</Relationships>'
  );

  // Style 0 = default, Style 1 = bold navy header white text, Style 2 = wrapped body cell
  zip.folder('xl')?.file(
    'styles.xml',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      '<fonts count="2">' +
      '<font><sz val="10"/><name val="Calibri"/></font>' +
      '<font><b/><sz val="10"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>' +
      '</fonts>' +
      '<fills count="3">' +
      '<fill><patternFill patternType="none"/></fill>' +
      '<fill><patternFill patternType="gray125"/></fill>' +
      '<fill><patternFill patternType="solid"><fgColor rgb="FF1B365D"/><bgColor indexed="64"/></patternFill></fill>' +
      '</fills>' +
      '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
      '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
      '<cellXfs count="3">' +
      '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
      '<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>' +
      '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment wrapText="1" vertical="top"/></xf>' +
      '</cellXfs>' +
      '</styleSheet>'
  );

  sheets.forEach((sheet, idx) => {
    zip.folder('xl/worksheets')?.file(`sheet${idx + 1}.xml`, buildWorksheetXml(sheet));
  });

  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

function patchCellInWorksheetXml(
  sheetXml: string,
  cellRef: string,
  value: string | number,
): string {
  const upperRef = cellRef.toUpperCase();
  const rowMatch = /^([A-Z]+)(\d+)$/.exec(upperRef);
  if (!rowMatch) {
    throw new PlaybookExportTemplateError(`Invalid Excel cell reference "${cellRef}".`);
  }
  const rowNum = rowMatch[2];
  const existingCellRegex = new RegExp(
    `<c\\b([^>/]*\\br="${upperRef}"[^>/]*)\\/>|<c\\b([^>/]*\\br="${upperRef}"[^>/]*)>(?:[\\s\\S]*?)<\\/c>`
  );
  const match = existingCellRegex.exec(sheetXml);

  const buildReplacement = (attrs: string): string => {
    // Preserve cell style attribute `s="..."` while removing old `t="..."` type attribute
    const cleanedAttrs = attrs.replace(/\s+\bt="[^"]*"/g, '').trimEnd();
    if (typeof value === 'number' && Number.isFinite(value)) {
      return `<c${cleanedAttrs}><v>${value}</v></c>`;
    }
    return `<c${cleanedAttrs} t="inlineStr"><is><t xml:space="preserve">${escapeXml(value)}</t></is></c>`;
  };

  if (match) {
    const attrs = match[1] ?? match[2] ?? ` r="${upperRef}"`;
    return sheetXml.replace(existingCellRegex, buildReplacement(attrs));
  }

  // Insert into existing row if present
  const rowRegex = new RegExp(`(<row\\b[^>]*\\br="${rowNum}"[^>]*>)([\\s\\S]*?)(<\\/row>)`);
  const newCell = buildReplacement(` r="${upperRef}"`);
  if (rowRegex.test(sheetXml)) {
    return sheetXml.replace(rowRegex, `$1$2${newCell}$3`);
  }

  // Append new row before </sheetData>
  return sheetXml.replace('</sheetData>', `<row r="${rowNum}">${newCell}</row></sheetData>`);
}

export async function patchXlsxTemplateBuffer(input: {
  templatePath: string;
  templateBytes?: Buffer;
  cellUpdates: ReadonlyArray<{ sheet: string; cell: string; value: string | number }>;
}): Promise<Buffer> {
  const bytes = input.templateBytes ?? (await fs.readFile(path.resolve(input.templatePath)));
  const zip = await JSZip.loadAsync(bytes);

  const workbookXml = (await zip.file('xl/workbook.xml')?.async('string')) ?? '';
  const relsXml = (await zip.file('xl/_rels/workbook.xml.rels')?.async('string')) ?? '';

  const relTargets = new Map<string, string>();
  const relRegex = /<Relationship\b[^>]*Id="([^"]+)"[^>]*Target="([^"]+)"[^>]*\/?>/g;
  let relMatch: RegExpExecArray | null;
  while ((relMatch = relRegex.exec(relsXml)) !== null) {
    relTargets.set(relMatch[1], relMatch[2].replace(/^\/+/, ''));
  }

  const sheetTargetByName = new Map<string, string>();
  const sheetRegex = /<sheet\b([^>]*)\/?>/g;
  let sheetMatch: RegExpExecArray | null;
  while ((sheetMatch = sheetRegex.exec(workbookXml)) !== null) {
    const attrs = sheetMatch[1];
    const name = /\bname="([^"]+)"/.exec(attrs)?.[1] ?? '';
    const rId = /\br:id="([^"]+)"/.exec(attrs)?.[1] ?? '';
    const target = relTargets.get(rId);
    if (name && target) {
      sheetTargetByName.set(name, target.startsWith('xl/') ? target : `xl/${target}`);
    }
  }

  const touchedSheets = new Set<string>();
  for (const update of input.cellUpdates) {
    const target = sheetTargetByName.get(update.sheet);
    if (!target) {
      throw new PlaybookExportTemplateError(
        `Sheet "${update.sheet}" was not found in template "${input.templatePath}".`
      );
    }
    const currentXml = await zip.file(target)?.async('string');
    if (!currentXml) {
      throw new PlaybookExportTemplateError(`Worksheet XML "${target}" is missing from template.`);
    }
    const updatedXml = patchCellInWorksheetXml(currentXml, update.cell, update.value);
    zip.file(target, updatedXml);
    touchedSheets.add(target);
  }

  // Clear cached <v> values on formula cells in touched sheets so Excel recalculates live on open
  for (const target of touchedSheets) {
    const xml = (await zip.file(target)?.async('string')) ?? '';
    const cleared = xml.replace(
      /(<c\b[^>]*>)([\s\S]*?<f\b[^>]*>[\s\S]*?<\/f>)([\s\S]*?)<v>[\s\S]*?<\/v>([\s\S]*?<\/c>)/g,
      '$1$2$3$4'
    );
    zip.file(target, cleared);
  }

  // Force full calculation on load in workbook.xml
  if (workbookXml.includes('<calcPr')) {
    const updatedWb = workbookXml.replace(/<calcPr([^>]*)\/>/, (m) =>
      m.includes('fullCalcOnLoad') ? m : m.replace('/>', ' fullCalcOnLoad="1"/>')
    );
    zip.file('xl/workbook.xml', updatedWb);
  }

  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

export async function executeExportTemplateStep(
  context: PlaybookStepExecutionContext,
): Promise<PlaybookStepOutcome> {
  const config = parseStepInput<ExportTemplateStepConfig>(STEP_TYPE, context.config);
  const safeName = sanitizeFileName(config.fileName);
  const targetDir = config.outputDir
    ? path.resolve(config.outputDir)
    : path.join(
        resolveDataRoot(),
        'playbook-exported-artifacts',
        context.project.replace(/[^A-Za-z0-9._-]/g, '_'),
        context.runId.replace(/[^A-Za-z0-9._-]/g, '_'),
      );
  await fs.mkdir(targetDir, { recursive: true });
  const outputPath = path.join(targetDir, safeName);

  let buffer: Buffer;
  let sheetCount: number | undefined;
  let sectionCount: number | undefined;

  if (config.format === 'docx') {
    if (!config.title || !config.sections || config.sections.length === 0) {
      throw new PlaybookExportTemplateError(
        'DOCX export requires a non-empty title and at least one section.'
      );
    }
    buffer = await buildDocxBuffer({
      title: config.title,
      subtitle: config.subtitle,
      sections: config.sections,
    });
    sectionCount = config.sections.length;
  } else if (config.templatePath) {
    if (!config.cellUpdates || config.cellUpdates.length === 0) {
      throw new PlaybookExportTemplateError(
        'XLSX template patch requires at least one entry in cellUpdates.'
      );
    }
    let templateBytes: Buffer;
    try {
      templateBytes = await readPlaybookProjectFile(context.project, config.templatePath);
    } catch (error) {
      throw new PlaybookExportTemplateError(
        `Could not load template "${config.templatePath}": ${
          error instanceof Error ? error.message : String(error)
        }`
      );
    }
    buffer = await patchXlsxTemplateBuffer({
      templatePath: config.templatePath,
      templateBytes,
      cellUpdates: config.cellUpdates,
    });
    sheetCount = new Set(config.cellUpdates.map((u) => u.sheet)).size;
  } else {
    if (!config.sheets || config.sheets.length === 0) {
      throw new PlaybookExportTemplateError(
        'XLSX export requires either templatePath + cellUpdates or at least one entry in sheets.'
      );
    }
    buffer = await buildXlsxBuffer(config.sheets);
    sheetCount = config.sheets.length;
  }

  await fs.writeFile(outputPath, buffer);
  const sha256 = createHash('sha256').update(buffer).digest('hex');

  return {
    kind: 'completed',
    output: parseStepOutput(STEP_TYPE, {
      fileName: safeName,
      format: config.format,
      outputPath,
      sizeBytes: buffer.byteLength,
      sha256,
      ...(sheetCount !== undefined ? { sheetCount } : {}),
      ...(sectionCount !== undefined ? { sectionCount } : {}),
      completedAt: new Date().toISOString(),
    }),
  };
}
