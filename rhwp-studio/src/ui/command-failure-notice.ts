/**
 * [doogle] 명령 실패 이유 알림.
 *
 * 편집 오류 경계(core/command-error.ts)는 실패한 명령을 되돌린 뒤 "명령을 완료하지 못했습니다. 편집 상태를
 * 복구했습니다." 를 띄울 뿐 **왜** 실패했는지는 말하지 않는다(보고 형식에 원인이 없다). 엔진은 거절할 때
 * "붙일 다음 표가 없습니다" 같은 한국어 이유를 던지므로, 명령을 부른 쪽이 잡아 그 이유를 알린다.
 * 이유를 알린 직후의 일반 복구 알림은 겹치지 않게 main.ts 가 건너뛴다(`commandFailureRecentlyExplained`).
 */
import { StudioCommandError } from '@/core/command-error';
import { showToast } from './toast';

let explainedUntil = 0;

/** 실패 원인에서 사람에게 보일 이유 한 줄을 꺼낸다(엔진 오류 이름 접두는 뗀다). */
export function commandFailureReason(error: unknown): string {
  const cause = error instanceof StudioCommandError ? error.cause : error;
  const raw = cause instanceof Error ? cause.message : typeof cause === 'string' ? cause : '';
  // HwpError 의 Display 는 "렌더링 오류: …" 처럼 분류를 앞에 붙인다 — 사용자에겐 뒤의 이유만 보인다
  return raw.replace(/^\s*(\w*Error|HwpError::\w+)\s*[:(]\s*/, '').replace(/^[가-힣 ]{1,12}오류:\s*/, '').trim();
}

/** `label`(예: '표 붙이기')을 하지 못한 이유를 알린다. */
export function explainCommandFailure(label: string, error: unknown): void {
  const reason = commandFailureReason(error);
  explainedUntil = Date.now() + 1500;
  showToast({ message: reason ? `${label}: ${reason}` : `${label}을(를) 하지 못했습니다.`, durationMs: 5000 });
}

export function commandFailureRecentlyExplained(): boolean {
  return Date.now() < explainedUntil;
}
