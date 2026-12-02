import { SAVE_FORMAT_DETAILS, type SaveFormat } from './save-format.ts';

export type { SaveFormat } from './save-format.ts';

export interface SaveTarget {
  format: SaveFormat;
  forceSaveAs: boolean;
  suggestedName: string;
}

export interface NamedSaveHandle {
  name: string;
}

const convertedHmlSaveHandles = new WeakSet<object>();
const convertedPdfSaveHandles = new WeakSet<object>();

export function markConvertedPdfSaveHandle(handle: NamedSaveHandle | null): void {
  if (handle) convertedPdfSaveHandles.add(handle);
}

export function forgetConvertedPdfSaveHandle(handle: NamedSaveHandle | null): void {
  if (handle) convertedPdfSaveHandles.delete(handle);
}

export function markConvertedHmlSaveHandle(handle: NamedSaveHandle | null): void {
  if (handle) convertedHmlSaveHandles.add(handle);
}

export function forgetConvertedHmlSaveHandle(handle: NamedSaveHandle | null): void {
  if (handle) convertedHmlSaveHandles.delete(handle);
}

// [doogle] HWP ↔ HWPX 로 바꿔 저장한 저장 자리. 그 뒤의 「저장」은 원본 형식이 아니라 그 자리의 형식으로 쓴다 —
// 표시하지 않으면 HWP 원본을 HWPX 로 저장한 문서의 Ctrl+S 가 ".hwp 확장자를 가진 파일을 선택해야 합니다" 로 실패한다.
const convertedHwpSaveHandles = new WeakSet<object>();

export function markConvertedHwpSaveHandle(handle: NamedSaveHandle | null): void {
  if (handle) convertedHwpSaveHandles.add(handle);
}

function saveFormatForFileName(fileName: string): SaveFormat | null {
  const normalized = fileName.trim().toLowerCase();
  if (normalized.endsWith('.hml')) return 'hml';
  if (normalized.endsWith('.hwpx')) return 'hwpx';
  if (normalized.endsWith('.hwp')) return 'hwp';
  return null;
}

export function fileNameForFormat(fileName: string, format: SaveFormat): string {
  const extension = SAVE_FORMAT_DETAILS[format].extension;
  const trimmed = fileName.trim() || `document${extension}`;
  if (/\.(hwp|hwpx|hml|pdf)$/i.test(trimmed)) {
    return trimmed.replace(/\.(hwp|hwpx|hml|pdf)$/i, extension);
  }
  return `${trimmed}${extension}`;
}

export function requiresSaveFormatChoice(target: SaveTarget, hmlEnabled: boolean): boolean {
  return target.forceSaveAs || (target.format === 'hml' && !hmlEnabled);
}

export function resolveSaveTarget(
  sourceFormat: string,
  fileName: string,
  currentHandle?: NamedSaveHandle | null,
): SaveTarget {
  if (sourceFormat === 'pdf') {
    const convertedFormat = currentHandle && convertedPdfSaveHandles.has(currentHandle)
      ? saveFormatForFileName(currentHandle.name)
      : null;
    return {
      format: convertedFormat ?? 'hwpx',
      forceSaveAs: convertedFormat === null,
      suggestedName: fileNameForFormat(currentHandle?.name ?? fileName, convertedFormat ?? 'hwpx'),
    };
  }
  const hasConvertedHmlTarget = sourceFormat === 'hml'
    && currentHandle != null
    && convertedHmlSaveHandles.has(currentHandle);

  if (sourceFormat === 'hml' && !hasConvertedHmlTarget) {
    return {
      format: 'hml',
      forceSaveAs: true,
      suggestedName: fileNameForFormat(fileName, 'hml'),
    };
  }

  const hasConvertedHwpTarget = (sourceFormat === 'hwp' || sourceFormat === 'hwpx')
    && currentHandle != null
    && convertedHwpSaveHandles.has(currentHandle);
  const convertedTarget = currentHandle?.name ?? fileName;
  const convertedFormat = hasConvertedHmlTarget || hasConvertedHwpTarget
    ? saveFormatForFileName(convertedTarget)
    : null;
  const format: SaveFormat = convertedFormat
    ?? (sourceFormat === 'hwpx' ? 'hwpx' : 'hwp');

  return {
    format,
    forceSaveAs: false,
    suggestedName: fileNameForFormat(fileName, format),
  };
}
