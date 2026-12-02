/**
 * [doogle] 문서 모델 지문 증인 — 실패한 편집 명령이 문서를 바꾸지 않았음을 증명한다.
 *
 * 편집 오류 경계(command-error.ts)는 명령이 예외를 던졌을 때 문서가 명령 전 그대로임을 증명하지 못하면
 * 그 문서의 편집을 통째로 막는다. 스냅샷 없이 도는 명령(타자·서식 등)은 증명 수단이 없어, 엔진이 인자
 * 검사에서 거절했을 뿐인 실패에도 문서가 잠겼다.
 *
 * 증인은 편집이 멎은 틈에 엔진의 문서 모델 지문(getDocumentModelDigest)을 떠 둔다. 명령이 실패하면 지문을
 * 다시 떠서 견준다 — 같으면 그 명령은 문서를 바꾸지 않았다. 이때 실패한 명령이 조판 캐시를 건드렸을 수
 * 있으니 파생 상태를 모델에서 다시 만든 뒤(rebuildDerivedState) "거절"로 판정한다.
 *
 * 안전한 쪽으로만 틀린다: 지문이 없거나(편집 직후라 아직 못 떴다), 그 사이 경계 밖에서 문서가 바뀌었거나,
 * 엔진이 지문을 지원하지 않으면 증명하지 못한 것으로 보고 종전대로 막는다.
 */
export interface ModelWitnessDocument {
  /** 문서 모델 지문 — 엔진이 지원하지 않으면 null */
  documentModelDigest(): string | null;
  /** 파생 상태를 모델에서 다시 만든다 — 지원하지 않거나 실패하면 false */
  rebuildDerivedState(): boolean;
  readonly documentGeneration: number;
}

/** 마지막 편집 뒤 이만큼 조용하면 지문을 뜬다 */
const SETTLE_MS = 350;
/** 지문 하나가 이보다 오래 걸리는 큰 문서는 뜨는 간격을 늘린다 */
const SLOW_DIGEST_MS = 80;
const MAX_SETTLE_MS = 5000;

export class ModelWitness {
  private digest: string | null = null;
  private digestGeneration = -1;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private settleMs = SETTLE_MS;
  private readonly doc: ModelWitnessDocument;
  /** 지금 지문을 떠도 되는가(조합 중·쪽 나눔이 밀려 있는 동안은 미룬다) */
  private readonly quiet: () => boolean;

  constructor(doc: ModelWitnessDocument, quiet: () => boolean = () => true) {
    this.doc = doc;
    this.quiet = quiet;
  }

  /** 문서가 바뀌었을 수 있다 — 지문을 버리고, 편집이 멎으면 다시 뜬다. */
  touch(): void {
    this.digest = null;
    this.schedule();
  }

  /** 지문이 없으면 뜨도록 예약한다(문서를 막 열었을 때 등). 있는 지문은 건드리지 않는다. */
  ensure(): void {
    if (this.digest !== null && this.digestGeneration === this.doc.documentGeneration) return;
    if (this.timer === null) this.schedule();
  }

  private schedule(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      if (!this.quiet()) { this.schedule(); return; }
      this.capture();
    }, this.settleMs);
  }

  /** 지금 지문을 뜬다. 떴으면 true. */
  capture(): boolean {
    const started = Date.now();
    let digest: string | null = null;
    try { digest = this.doc.documentModelDigest(); } catch { digest = null; }
    this.digest = digest;
    this.digestGeneration = this.doc.documentGeneration;
    const took = Date.now() - started;
    // 큰 문서에서 타자 사이사이 지문을 뜨느라 버벅이지 않게, 걸린 시간의 수십 배만큼은 쉬게 한다
    this.settleMs = took > SLOW_DIGEST_MS ? Math.min(MAX_SETTLE_MS, took * 25) : SETTLE_MS;
    return digest !== null;
  }

  /**
   * 방금 실패한 명령이 문서를 바꾸지 않았는가. 증명되면 파생 상태를 다시 만들고 true.
   * 증명하지 못하면(지문 없음·달라짐·재구성 실패) false — 호출자는 문서를 믿지 않아야 한다.
   */
  proveUnchanged(): boolean {
    const before = this.digest;
    if (before === null || this.digestGeneration !== this.doc.documentGeneration) return false;
    let now: string | null = null;
    try { now = this.doc.documentModelDigest(); } catch { now = null; }
    if (now === null || now !== before) {
      this.digest = null;
      return false;
    }
    let rebuilt = false;
    try { rebuilt = this.doc.rebuildDerivedState(); } catch { rebuilt = false; }
    if (!rebuilt) {
      this.digest = null;
      return false;
    }
    // 재구성이 줄 배치를 다시 썼을 수 있다(모델에 실린다) — 다음 증명을 위해 새로 뜬다
    this.capture();
    return true;
  }

  dispose(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.digest = null;
  }
}
