import { readFileSync } from 'node:fs';
import { dirname, extname, join, basename } from 'node:path';
import { pathToFileURL } from 'node:url';
import { unzipSync, strFromU8 } from 'fflate';
import { XMLParser } from 'fast-xml-parser';

export interface ParsedDocument {
  text: string;
  images: { page: number; data: Uint8Array }[];
  status: 'ready' | 'partial' | 'unavailable';
  notice: string;
  pages?: number;
}
const MAX_TEXT = 64000;
export const documentExtensions = new Set(['.pdf', '.docx', '.xlsx', '.pptx']);
const list = (v: any): any[] => (v === undefined ? [] : Array.isArray(v) ? v : [v]);
function allText(node: any): string {
  if (node === undefined || node === null) return '';
  if (typeof node !== 'object') return String(node);
  if (Array.isArray(node)) return node.map(allText).join('');
  return Object.entries(node)
    .filter(([k]) => !k.startsWith('@_'))
    .map(([, v]) => allText(v))
    .join('');
}
function officeText(data: Uint8Array, ext: string): string {
  let expanded = 0;
  const files = unzipSync(data, {
    filter: (entry) => {
      const selected =
        ext === '.docx'
          ? /^word\/(document|header\d+|footer\d+)\.xml$/.test(entry.name)
          : ext === '.pptx'
            ? /^ppt\/slides\/slide\d+\.xml$/.test(entry.name)
            : /^xl\/(sharedStrings|workbook|worksheets\/sheet\d+)\.xml$/.test(entry.name);
      if (!selected) return false;
      expanded += entry.originalSize;
      if (entry.originalSize > 8 * 1024 * 1024 || expanded > 32 * 1024 * 1024)
        throw new Error('文档解压内容过大，请拆分文件');
      return true;
    },
  });
  const xml = (name: string, ordered = false): any => {
    const raw = strFromU8(files[name]);
    if (/<!DOCTYPE|<!ENTITY/i.test(raw)) throw new Error('不支持含自定义实体的文档');
    return new XMLParser({
      preserveOrder: ordered,
      ignoreAttributes: false,
      parseTagValue: false,
      parseAttributeValue: false,
      trimValues: false,
    }).parse(raw);
  };
  const paragraphs = (nodes: any[], textTag: string, paragraphTag: string): string =>
    nodes
      .map((node) =>
        Object.entries(node)
          .filter(([k]) => k !== ':@')
          .map(([tag, value]) => {
            if (tag === textTag) return allText(value);
            if (tag === 'w:tab') return '\t';
            if (tag === 'w:br' || tag === 'a:br') return '\n';
            return (
              (Array.isArray(value) ? paragraphs(value, textTag, paragraphTag) : '') +
              (tag === paragraphTag ? '\n' : '')
            );
          })
          .join(''),
      )
      .join('');
  if (ext === '.docx') {
    if (!files['word/document.xml']) throw new Error('DOCX 缺少正文');
    return Object.keys(files)
      .sort((a, b) => (a === 'word/document.xml' ? -1 : b === 'word/document.xml' ? 1 : a.localeCompare(b)))
      .map((name) => paragraphs(xml(name, true), 'w:t', 'w:p'))
      .join('\n');
  }
  if (ext === '.pptx')
    return Object.keys(files)
      .sort((a, b) => Number(a.match(/slide(\d+)/)?.[1]) - Number(b.match(/slide(\d+)/)?.[1]))
      .map((name, i) => `第 ${i + 1} 页\n${paragraphs(xml(name, true), 'a:t', 'a:p')}`)
      .join('\n\n');
  const shared = files['xl/sharedStrings.xml'] ? list(xml('xl/sharedStrings.xml').sst?.si).map(allText) : [];
  const sheets = files['xl/workbook.xml'] ? list(xml('xl/workbook.xml').workbook?.sheets?.sheet) : [];
  return Object.keys(files)
    .filter((n) => n.includes('/worksheets/'))
    .sort((a, b) => Number(a.match(/sheet(\d+)/)?.[1]) - Number(b.match(/sheet(\d+)/)?.[1]))
    .map((name, i) => {
      const rows = list(xml(name).worksheet?.sheetData?.row)
        .map((row) =>
          list(row.c)
            .map((cell) => {
              const value =
                cell['@_t'] === 's'
                  ? (shared[Number(cell.v)] ?? '')
                  : cell['@_t'] === 'inlineStr'
                    ? allText(cell.is)
                    : allText(cell.v);
              return `${cell['@_r'] ?? ''}: ${value}`;
            })
            .join('\t'),
        )
        .join('\n');
      return `工作表 ${sheets[i]?.['@_name'] ?? i + 1}\n${rows}`;
    })
    .join('\n\n');
}
export async function parseDocument(path: string): Promise<ParsedDocument> {
  const data = new Uint8Array(readFileSync(path));
  const ext = extname(path).toLowerCase();
  try {
    if (ext === '.pdf') {
      // Electron utility processes have no DOM; load canvas globals before PDF.js initializes.
      const { CanvasFactory } = require('pdf-parse/worker') as typeof import('pdf-parse/worker');
      const { PDFParse } = require('pdf-parse') as typeof import('pdf-parse');
      const pdfRoot = dirname(require.resolve('pdfjs-dist/package.json'));
      const resource = (directory: string, name: string) => {
        if (!name || basename(name) !== name) throw new Error('无效的 PDF 字体资源');
        return new Uint8Array(readFileSync(join(pdfRoot, directory, name)));
      };
      PDFParse.setWorker(pathToFileURL(join(pdfRoot, 'legacy/build/pdf.worker.mjs')).href);
      const parser = new PDFParse({
        data,
        isEvalSupported: false,
        useSystemFonts: false,
        disableFontFace: true,
        isOffscreenCanvasSupported: false,
        useWorkerFetch: false,
        CanvasFactory,
        CMapReaderFactory: class {
          async fetch({ name }: { name: string }) {
            return { cMapData: resource('cmaps', name + '.bcmap'), compressionType: 1 };
          }
        },
        StandardFontDataFactory: class {
          async fetch({ filename }: { filename: string }) {
            return resource('standard_fonts', filename);
          }
        },
        cMapUrl: join(pdfRoot, 'cmaps') + '/',
        standardFontDataUrl: join(pdfRoot, 'standard_fonts') + '/',
        verbosity: 0,
      });
      try {
        const text = await parser.getText({ first: 100 });
        let images: ParsedDocument['images'] = [];
        let renderError = false;
        try {
          const rendered = await parser.getScreenshot({
            first: Math.min(6, text.total),
            desiredWidth: 1400,
            imageDataUrl: false,
            imageBuffer: true,
          });
          images = rendered.pages.map((page) => ({ page: page.pageNumber, data: page.data }));
        } catch {
          renderError = true;
        }
        const content = text.pages.map((page) => `第 ${page.num} 页\n${page.text}`).join('\n\n');
        const partial =
          text.total > 100 || content.length > MAX_TEXT || renderError || text.total > images.length;
        const hasText = text.pages.some((page) => page.text.trim().length > 0);
        return {
          text: content.slice(0, MAX_TEXT),
          images,
          pages: text.total,
          status: !hasText && !images.length ? 'unavailable' : partial ? 'partial' : 'ready',
          notice: `${text.total} 页；${hasText ? `正文已提取 ${Math.min(content.length, MAX_TEXT)} 字符` : '未提取到文字'}${images.length ? `，附前 ${images.length} 页图像供视觉模型阅读` : '，页面图像生成失败'}${text.total > 100 || content.length > MAX_TEXT ? '；正文超出部分未包含，请拆分文件' : ''}`,
        };
      } finally {
        await parser.destroy();
      }
    }
    if (!documentExtensions.has(ext))
      return {
        text: '',
        images: [],
        status: 'unavailable',
        notice: '此格式仅保存文件，尚不支持自动读取正文',
      };
    const text = officeText(data, ext).trim();
    return {
      text: text.slice(0, MAX_TEXT),
      images: [],
      status: !text ? 'unavailable' : text.length > MAX_TEXT ? 'partial' : 'ready',
      notice: text
        ? `正文已提取 ${Math.min(text.length, MAX_TEXT)} 字符${text.length > MAX_TEXT ? '；超出部分未包含，请拆分文件' : ''}，不包含嵌入图像`
        : '文件中未提取到正文，请转成 PDF 或图片',
    };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return {
      text: '',
      images: [],
      status: 'unavailable',
      notice: /password/i.test(reason)
        ? 'PDF 需要密码，请提供解密后的文件'
        : `正文读取失败：${reason.slice(0, 180)}`,
    };
  }
}
