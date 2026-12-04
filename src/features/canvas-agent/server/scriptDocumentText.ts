import { PDFParse } from 'pdf-parse';
import { createMediaTaskQueue } from './mediaTaskQueue.js';

const pdfParseQueue = createMediaTaskQueue(1);
const PDF_MAX_BYTES = 20 * 1024 * 1024;
const PDF_MAX_PAGES = 300;
const PDF_PARSE_TIMEOUT_MS = 30_000;

export type PdfTextResult = {
  text: string;
  pages: number;
  chars: number;
  nonWhitespaceChars: number;
};

export type ScriptDocumentErrorCode = 'scanned_pdf' | 'invalid_pdf';

export class ScriptDocumentError extends Error {
  readonly code: ScriptDocumentErrorCode;

  constructor(message: string, code: ScriptDocumentErrorCode) {
    super(message);
    this.name = 'ScriptDocumentError';
    this.code = code;
  }
}

export const SCANNED_PDF_ERROR = '检测到扫描版或图片型 PDF，未能提取到可复制文字；请先转为可复制文字的 PDF、.docx 或 .txt 后再上传。';
export const INVALID_PDF_ERROR = 'PDF 已加密或文件损坏，无法解析。';

function normalizePdfText(value: string): string {
  return String(value || '')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

async function withPdfTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`PDF parse timeout after ${timeoutMs}ms`)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * 从 PDF 按页提取可复制文字。扫描件/纯图 PDF 不建空节点，直接抛业务错误。
 * 解析库异常（加密、损坏、缺字体等）统一收敛成 invalid_pdf，避免路由出现未捕获 500。
 */
export async function extractPdfText(buffer: Buffer | Uint8Array): Promise<PdfTextResult> {
  if (buffer.byteLength > PDF_MAX_BYTES) {
    console.warn('[script-document] pdf oversized', { bytes: buffer.byteLength, maxBytes: PDF_MAX_BYTES });
    throw new ScriptDocumentError('PDF 文件超过 20MB 上限，请拆分后上传。', 'invalid_pdf');
  }
  return pdfParseQueue.run(async () => {
    let parser: PDFParse | null = null;
    try {
      const view = new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
      parser = new PDFParse({ data: view });
      const result = await withPdfTimeout(parser.getText({ pageJoiner: '' }), PDF_PARSE_TIMEOUT_MS);
      const rawPages = Array.isArray(result.pages) ? result.pages : [];
      const reportedPages = Number(result.total) || rawPages.length || 1;
      if (rawPages.length > PDF_MAX_PAGES || reportedPages > PDF_MAX_PAGES) {
        console.warn('[script-document] pdf page limit exceeded', { pages: Math.max(rawPages.length, reportedPages), maxPages: PDF_MAX_PAGES });
        throw new ScriptDocumentError(`PDF 页数超过 ${PDF_MAX_PAGES} 页上限，请按集/幕拆分后上传。`, 'invalid_pdf');
      }
      const pages = rawPages.map((page) => String(page.text || ''));
      const text = normalizePdfText(pages.join('\n\n'));
      const nonWhitespaceChars = text.replace(/\s/g, '').length;
      if (nonWhitespaceChars < 20) {
        throw new ScriptDocumentError(SCANNED_PDF_ERROR, 'scanned_pdf');
      }
      return {
        text,
        pages: reportedPages,
        chars: text.length,
        nonWhitespaceChars,
      };
    } catch (error) {
      if (error instanceof ScriptDocumentError) throw error;
      console.warn('[script-document] pdf parse failed', {
        bytes: buffer.byteLength,
        error: error instanceof Error ? error.message : String(error),
      });
      throw new ScriptDocumentError(INVALID_PDF_ERROR, 'invalid_pdf');
    } finally {
      if (parser) {
        try {
          await parser.destroy();
        } catch {
          /* 清理失败不影响已完成的文本提取 */
        }
      }
    }
  }, { maxPending: 6 });
}
