import { createHash } from 'node:crypto';
import JSZip from 'jszip';
import {
  attachmentSetKey,
  buildFileContext,
  extractStoredFileText,
  hasFileApproval,
} from '../services/productRequest/evaluationAdapter';

const file = { id: 'file-id', fileName: 'staffing.XLSX', storagePath: 'source' };
async function workbook(body: string) {
  const zip = new JSZip();
  zip.file(
    'xl/workbook.xml',
    '<workbook xmlns:r="relationships"><sheets><sheet name="Reporting" r:id="r1"/><sheet name="Private" state="hidden" r:id="r2"/></sheets></workbook>',
  );
  zip.file(
    'xl/_rels/workbook.xml.rels',
    '<Relationships><Relationship Id="r1" Target="worksheets/sheet4.xml"/><Relationship Id="r2" Target="worksheets/hidden.xml"/></Relationships>',
  );
  zip.file('xl/sharedStrings.xml', '<sst><si><t>Shift report</t></si><si><t>Unused private value</t></si></sst>');
  zip.file(
    'xl/worksheets/hidden.xml',
    '<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Hidden sheet</t></is></c></row></sheetData></worksheet>',
  );
  zip.file(
    'xl/worksheets/sheet4.xml',
    `<worksheet><cols><col min="4" max="4" hidden="1"/></cols><sheetData>${body}</sheetData></worksheet>`,
  );
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}
const headings =
  '<row r="1"><c r="A1" t="inlineStr"><is><t>Requirement</t></is></c><c r="B1" t="str"><v>Weight</v></c><c r="C1" t="str"><v>Fit / 5</v></c></row>';
const first =
  '<row r="2"><c r="A2" t="s"><v>0</v></c><c r="B2"><v>3</v></c><c r="C2"><v>4</v></c><c r="D2" t="s"><v>1</v></c></row>';
const second = '<row r="3"><c r="A3" t="str"><v>Roster</v></c><c r="B3"><v>1</v></c><c r="C3"><v>5</v></c></row>';
const context = async (text: string) => {
  const bytes = await workbook(text);
  return buildFileContext({
    attachments: [file],
    aiAllowed: true,
    allowFileText: true,
    extract: (a) => extractStoredFileText(a, () => bytes),
  });
};
it('reads visible worksheet rows with coordinates, excludes hidden cells and calculates weighted fit', async () => {
  const result = await context(headings + first + second + '<row r="4" hidden="1"><c r="A4" t="s"><v>1</v></c></row>');
  expect(result.referenceText).toContain('Reporting');
  expect(result.referenceText).toContain('A2: Shift report');
  expect(result.referenceText).toContain('17/20 (85%)');
  expect(result.referenceText).not.toMatch(/Hidden sheet|Unused private/);
  expect(result.labels[0]).toMatchObject({ status: 'included', scores: [{ earned: 17, possible: 20, percent: 85 }] });
});
it('does not infer a score for incomplete rows or execute formulas', async () => {
  const result = await context(headings + first + second.replace('<v>5</v>', '<f>PRIVATE()</f>'));
  expect(result.referenceText).toContain('Roster');
  expect(result.referenceText).not.toMatch(/PRIVATE|weighted fit/i);
  expect(result.labels[0]).not.toHaveProperty('scores');
});
it('marks oversized output as shortened and omits partial scores', async () => {
  const result = await context(headings + first + second.replace('Roster', 'a'.repeat(40100)));
  expect(result.labels[0]).toMatchObject({ status: 'included', truncated: true });
  expect(result.labels[0]).not.toHaveProperty('scores');
});
it('stops reading when a compressed entry expands beyond the XML limit', async () => {
  const result = await context(' '.repeat(8 * 1024 * 1024));
  expect(result.labels[0]).toMatchObject({ status: 'omitted', reason: 'unreadable' });
});
it('requires new consent for workbooks but preserves approval for ordinary files', () => {
  const old = (name: string) =>
    createHash('sha256')
      .update(JSON.stringify([JSON.stringify([file.id, name, file.storagePath])]))
      .digest('hex');
  expect(
    hasFileApproval({ allowFileText: true, requestedBy: 'admin', inputSnapshot: { approvedSet: old(file.fileName) } }, [
      file,
    ]),
  ).toBe(false);
  expect(attachmentSetKey([{ ...file, fileName: 'notes.pdf' }])).toBe(old('notes.pdf'));
});
it('marks a damaged workbook unreadable without losing other context', async () => {
  const result = await buildFileContext({
    attachments: [file, { ...file, id: '2', fileName: 'report.txt' }],
    aiAllowed: true,
    allowFileText: true,
    extract: (a) => extractStoredFileText(a, () => Buffer.from('Weekly report')),
  });
  expect(result.labels[0]).toMatchObject({ status: 'omitted', reason: 'unreadable' });
  expect(result.referenceText).toContain('Weekly report');
});
