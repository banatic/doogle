/**
 * [doogle] 문서에 담을 그림 바이트를 정한다.
 *
 * 엔진은 받은 바이트와 확장자를 그대로 BinData 에 담는다(변환 없음). WebP 는 HWP 5.0 문서 형식의 그림 형식
 * (BMP·JPG·GIF·PNG·WMF 등)에 없어서, 그대로 저장하면 한컴에서 그림이 열린다는 보장이 없다. 그래서 화면의
 * 모든 넣기 길(리본 그림·붙여 넣기·끌어다 놓기·그림 지정)에서 WebP 는 **PNG 로 바꿔** 담는다. 에이전트 hub
 * (doogle-agent insert-image)는 같은 이유로 WebP 를 거절한다 — 문서에 WebP 가 들어가지 않는다는 점에서 같다.
 */
export function isWebp(data: Uint8Array): boolean {
  return data.length >= 12
    && data[0] === 0x52 && data[1] === 0x49 && data[2] === 0x46 && data[3] === 0x46 // RIFF
    && data[8] === 0x57 && data[9] === 0x45 && data[10] === 0x42 && data[11] === 0x50; // WEBP
}

export async function imageBytesForDocument(
  file: Blob, data: Uint8Array, ext: string,
): Promise<{ data: Uint8Array; ext: string }> {
  if (!(isWebp(data) || ext.toLowerCase() === 'webp' || file.type === 'image/webp')) return { data, ext };
  const bitmap = await createImageBitmap(file);
  try {
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const g = canvas.getContext('2d');
    if (!g) throw new Error('WebP 그림을 PNG 로 바꾸지 못했습니다');
    g.drawImage(bitmap, 0, 0);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (!blob) throw new Error('WebP 그림을 PNG 로 바꾸지 못했습니다');
    return { data: new Uint8Array(await blob.arrayBuffer()), ext: 'png' };
  } finally {
    bitmap.close();
  }
}
