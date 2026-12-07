import { expect, it } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { parseDocument } from '../src/main/document-parser';
import { fixtureOffice, fixturePdf } from './document-fixtures';

it('extracts PDF text and page images without shell tools', async () => {
  const root = mkdtempSync(join(tmpdir(), 'yispace-document-'));
  const path = join(root, 'sample.pdf');
  writeFileSync(path, fixturePdf());
  const result = await parseDocument(path);
  expect(result.status).toBe('ready');
  expect(result.text).toContain('PDF_CONTEXT_SENTINEL');
  expect(result.images).toHaveLength(1);
  expect(result.images[0].data.length).toBeGreaterThan(100);
  writeFileSync(path, 'not a pdf');
  expect((await parseDocument(path)).status).toBe('unavailable');
});
it('extracts ordered Office text and spreadsheet cached values, reporting unsupported content', async () => {
  const root = mkdtempSync(join(tmpdir(), 'yispace-office-'));
  for (const [ext, files, expected] of [
    [
      'docx',
      {
        'word/document.xml':
          '<w:document><w:body><w:p><w:r><w:t>中文正文 &amp; ABC</w:t></w:r></w:p></w:body></w:document>',
      },
      '中文正文 & ABC',
    ],
    [
      'pptx',
      { 'ppt/slides/slide1.xml': '<p:sld><a:p><a:r><a:t>幻灯正文</a:t></a:r></a:p></p:sld>' },
      '幻灯正文',
    ],
    [
      'xlsx',
      {
        'xl/sharedStrings.xml': '<sst><si><t>产品</t></si></sst>',
        'xl/workbook.xml': '<workbook><sheets><sheet name="销售表"/></sheets></workbook>',
        'xl/worksheets/sheet1.xml':
          '<worksheet><sheetData><row><c r="A1" t="s"><v>0</v></c><c r="B1"><v>42</v></c></row></sheetData></worksheet>',
      },
      'A1: 产品\tB1: 42',
    ],
  ] as const) {
    const path = join(root, `file.${ext}`);
    writeFileSync(path, fixtureOffice(files));
    const result = await parseDocument(path);
    expect(result.status).toBe('ready');
    expect(result.text).toContain(expected);
  }
  const unsafe = join(root, 'entity.docx');
  writeFileSync(
    unsafe,
    fixtureOffice({
      'word/document.xml':
        '<!DOCTYPE x [<!ENTITY secret SYSTEM "file:///private">]><w:document>&secret;</w:document>',
    }),
  );
  expect((await parseDocument(unsafe)).status).toBe('unavailable');
});
