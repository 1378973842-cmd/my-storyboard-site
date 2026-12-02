import { extractText, getDocumentProxy } from 'unpdf';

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

/**
 * 从 PDF 按页提取可复制文字。扫描件/纯图 PDF 不建空节点，直接抛业务错误。
 * 解析库异常（加密、损坏、缺字体等）统一收敛成 invalid_pdf，避免路由出现未捕获 500。
 */
export async function extractPdfText(buffer: Buffer | Uint8Array): Promise<PdfTextResult> {
  let pdf: Awaited<ReturnType<typeof getDocumentProxy>> | null = null;
  try {
    pdf = await getDocumentProxy(new Uint8Array(buffer));
    const result = await extractText(pdf, { mergePages: false });
    const pages = Array.isArray(result.text) ? result.text : [String(result.text || '')];
    const text = normalizePdfText(pages.join('\n\n'));
    const nonWhitespaceChars = text.replace(/\s/g, '').length;
    if (nonWhitespaceChars < 20) {
      throw new ScriptDocumentError(SCANNED_PDF_ERROR, 'scanned_pdf');
    }
    return {
      text,
      pages: Number(result.totalPages) || pages.length || 1,
      chars: text.length,
      nonWhitespaceChars,
    };
  } catch (error) {
    if (error instanceof ScriptDocumentError) throw error;
    throw new ScriptDocumentError(INVALID_PDF_ERROR, 'invalid_pdf');
  } finally {
    if (pdf) {
      try {
        await (pdf as unknown as { destroy?: () => Promise<void> }).destroy?.();
      } catch {
        /* 清理失败不影响已完成的文本提取 */
      }
    }
  }
}
