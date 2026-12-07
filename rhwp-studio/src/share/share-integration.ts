/**
 * [doogle 공유] 앱과 공유 기능을 잇는다 — 명령(공유하기·링크로 열기), 대화창, 링크로 들어온 경우의 자동 참여.
 *
 * main.ts 는 configureShare() 로 "지금 문서" 와 "바이트로 새 탭 열기" 만 알려 준다.
 */

import type { CommandDef } from '../command/types.ts';
import type { WasmBridge } from '../core/wasm-bridge.ts';
import { ModalDialog } from '../ui/dialog.ts';
import { showToast } from '../ui/toast.ts';
import { createShare, parseShareLink, ShareClient, type CreatedShare, type DocFormat } from './share-client.ts';
import { ShareSession, type ShareEditorPort, type ShareSessionStatus } from './share-session.ts';

export interface ShareDocumentHandle {
  /** 문서 탭을 가리키는 열쇠(같은 탭이면 같은 객체) */
  key: object;
  wasm: WasmBridge;
  editor: ShareEditorPort;
  fileName: string;
  format: string;
  /** 남이 문서를 통째로 바꿨을 때 — 엔진 문서는 동기로 갈고 화면은 뒤따라 다시 그린다 */
  reload(bytes: Uint8Array, format: DocFormat): void;
  /** 이 탭이 닫히거나 다른 문서로 바뀔 때 */
  onRelease(fn: () => void): void;
}

export interface ShareHostPort {
  current(): ShareDocumentHandle | null;
  openBytes(bytes: Uint8Array, fileName: string): Promise<ShareDocumentHandle | null>;
}

interface ActiveShare {
  session: ShareSession;
  client: ShareClient;
  links: CreatedShare | null;
  status: ShareSessionStatus;
  listeners: Set<(s: ShareSessionStatus) => void>;
}

const SERVER_KEY = 'doogle.share.serverUrl';
const NAME_KEY = 'doogle.share.displayName';

let host: ShareHostPort | null = null;
const active = new WeakMap<object, ActiveShare>();

export function configureShare(port: ShareHostPort): void { host = port; }

function readSetting(key: string): string {
  try { return localStorage.getItem(key) ?? ''; } catch { return ''; }
}
function writeSetting(key: string, value: string): void {
  try { localStorage.setItem(key, value); } catch { /* 저장 불가 — 이번만 쓴다 */ }
}

/** 공유 서버에서 받아 온 웹 편집기라면 그 서버가 기본값 */
function defaultServerUrl(): string {
  const saved = readSetting(SERVER_KEY);
  if (saved) return saved;
  if (/^https?:$/.test(location.protocol) && !/^(localhost|127\.0\.0\.1|tauri\.localhost)$/.test(location.hostname)) {
    return location.origin;
  }
  return '';
}

function defaultName(): string { return readSetting(NAME_KEY) || '이름 없음'; }

function startSession(doc: ShareDocumentHandle, client: ShareClient, opts: { headSeq: number; format: DocFormat; links: CreatedShare | null }): ActiveShare {
  const existing = active.get(doc.key);
  existing?.session.dispose();
  const entry: ActiveShare = {
    session: null as unknown as ShareSession,
    client,
    links: opts.links,
    status: { connection: 'connecting', role: null, peers: [], pending: 0 },
    listeners: new Set(),
  };
  entry.session = new ShareSession({
    client,
    bridge: doc.wasm,
    editor: doc.editor,
    headSeq: opts.headSeq,
    format: opts.format,
    fileName: doc.fileName,
    displayName: defaultName(),
    reloadDocument: (bytes, format) => doc.reload(bytes, format),
    notify: (message) => showToast({ message, durationMs: 4000 }),
    onStatus: (s) => {
      const was = entry.status.connection;
      entry.status = s;
      if (s.connection === 'ended' && was !== 'ended') {
        showToast({ message: '공유가 끝났습니다. 지금 문서는 이 컴퓨터에만 남습니다.', durationMs: 4000 });
        entry.session.dispose();
        active.delete(doc.key);
      }
      for (const fn of entry.listeners) fn(s);
    },
  });
  active.set(doc.key, entry);
  doc.onRelease(() => {
    if (active.get(doc.key) === entry) { entry.session.dispose(); active.delete(doc.key); }
  });
  entry.session.start();
  return entry;
}

/** 지금 문서를 공유 서버에 올리고 공유를 시작한다 */
async function beginShare(doc: ShareDocumentHandle, serverUrl: string): Promise<ActiveShare> {
  const format: DocFormat = doc.format === 'hwpx' ? 'hwpx' : 'hwp';
  const bytes = format === 'hwpx' ? doc.wasm.exportHwpx() : doc.wasm.exportHwp();
  const links = await createShare(serverUrl, bytes, doc.fileName, format);
  // 참여자는 이 바이트를 열어 시작한다. 내보내고 다시 열면 모델의 숨은 부분(조판 정보 등)이 조금 달라지므로
  // 나도 같은 바이트로 다시 열어야 같은 편집이 모두에게 같은 결과를 낸다.
  doc.reload(bytes, format);
  const client = new ShareClient(serverUrl, links.shareId, links.ownerToken);
  return startSession(doc, client, { headSeq: 0, format, links });
}

/** 공유 링크로 들어간다 — 서버의 지금 문서를 새 탭에 열고 편집 흐름에 붙는다 */
export async function joinShare(link: string): Promise<boolean> {
  const parsed = parseShareLink(link);
  if (!parsed || !host) return false;
  const client = new ShareClient(parsed.baseUrl, parsed.shareId, parsed.token);
  const snap = await client.fetchSnapshot();
  const doc = await host.openBytes(snap.bytes, snap.fileName);
  if (!doc) { client.close(); return false; }
  startSession(doc, client, { headSeq: snap.seq, format: snap.format, links: null });
  if (!readSetting(SERVER_KEY)) writeSetting(SERVER_KEY, parsed.baseUrl);
  return true;
}

/** 주소가 `/s/<id>#t=<token>` 이면(공유 서버가 준 웹 편집기) 바로 참여한다 */
export async function joinShareFromLocation(): Promise<boolean> {
  if (!/\/s\/[A-Za-z0-9_-]{8,}\/?$/.test(location.pathname)) return false;
  // 토큰은 주소 표시줄·방문 기록에 남기지 않는다 — 이 탭의 sessionStorage 에만 둬 새로 고침에 쓴다
  const tokenKey = `doogle.share.t:${location.pathname}`;
  let href = location.href;
  if (location.hash.includes('t=')) {
    try { sessionStorage.setItem(tokenKey, location.hash); } catch { /* 저장 못 해도 이번엔 연다 */ }
    history.replaceState(history.state, '', location.pathname + location.search);
  } else {
    let saved: string | null = null;
    try { saved = sessionStorage.getItem(tokenKey); } catch { /* 없음 */ }
    if (!saved) return false;
    href = location.origin + location.pathname + location.search + saved;
  }
  try {
    return await joinShare(href);
  } catch (error) {
    showToast({ message: error instanceof Error ? error.message : '공유 문서를 열지 못했습니다.', durationMs: 5000 });
    return false;
  }
}

// ─── 대화창 ─────────────────────────────────────────────

function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}, children: (Node | string)[] = []): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  Object.assign(node, props);
  for (const c of children) node.append(c);
  return node;
}

function linkRow(label: string, url: string, hint: string): HTMLElement {
  const input = el('input', { type: 'text', value: url, readOnly: true, className: 'share-link-input' });
  input.style.cssText = 'flex:1;min-width:0;font-size:12px;padding:4px 6px';
  const copy = el('button', { className: 'dialog-btn', textContent: '복사' });
  copy.addEventListener('click', () => {
    void navigator.clipboard?.writeText(url).then(
      () => showToast({ message: `${label}를 복사했습니다.`, durationMs: 1800 }),
      () => { input.select(); },
    );
  });
  const row = el('div', {}, [input, copy]);
  row.style.cssText = 'display:flex;gap:6px;align-items:center';
  const wrap = el('div', {}, [el('div', { textContent: label }), row, el('div', { textContent: hint })]);
  wrap.style.cssText = 'display:grid;gap:4px;margin-bottom:12px';
  (wrap.lastChild as HTMLElement).style.cssText = 'font-size:11px;opacity:.7';
  return wrap;
}

const CONNECTION_TEXT: Record<ShareSessionStatus['connection'], string> = {
  connecting: '연결 중…', online: '연결됨', offline: '연결 끊김 — 다시 연결하는 중', ended: '공유 끝남',
};

class ShareDialog extends ModalDialog {
  private readonly doc: ShareDocumentHandle;
  private body!: HTMLElement;
  private serverInput: HTMLInputElement | null = null;
  private nameInput: HTMLInputElement | null = null;
  private busy = false;
  private unlisten: (() => void) | null = null;

  constructor(doc: ShareDocumentHandle) {
    super('공유', 480);
    this.doc = doc;
  }

  protected createBody(): HTMLElement {
    this.body = el('div');
    this.render();
    return this.body;
  }

  private render(): void {
    this.body.replaceChildren();
    this.unlisten?.();
    this.unlisten = null;
    const entry = active.get(this.doc.key);
    const confirmBtn = this.dialog?.querySelector('.dialog-btn-primary') as HTMLButtonElement | null;
    if (!entry) {
      if (confirmBtn) confirmBtn.textContent = '공유 시작';
      this.serverInput = el('input', { type: 'url', value: defaultServerUrl(), placeholder: 'https://내-나스-주소' });
      this.nameInput = el('input', { type: 'text', value: readSetting(NAME_KEY), placeholder: '다른 사람에게 보일 이름' });
      for (const i of [this.serverInput, this.nameInput]) i.style.cssText = 'width:100%;padding:4px 6px';
      this.body.append(
        el('p', { textContent: '이 문서를 공유 서버에 올리고 링크를 만듭니다. 링크가 있는 사람은 누구나 웹 브라우저나 두글에서 함께 고칠 수 있습니다.' }),
        el('label', { textContent: '공유 서버' }), this.serverInput,
        el('label', { textContent: '내 이름' }), this.nameInput,
      );
      this.body.style.cssText = 'display:grid;gap:6px';
      return;
    }
    if (confirmBtn) confirmBtn.textContent = '닫기';
    const status = el('div');
    const update = (s: ShareSessionStatus) => {
      const names = s.peers.map((p) => p.name).filter(Boolean);
      status.textContent = `${CONNECTION_TEXT[s.connection]} · 함께 보는 사람 ${s.peers.length}명${names.length ? ` (${names.join(', ')})` : ''}`
        + (s.pending ? ` · 보내는 중 ${s.pending}` : '');
    };
    update(entry.status);
    entry.listeners.add(update);
    this.unlisten = () => entry.listeners.delete(update);
    this.body.style.cssText = '';
    this.body.append(status, el('br'));
    if (entry.links) {
      this.body.append(
        linkRow('편집 링크', entry.links.editUrl, '이 링크가 있는 사람은 문서를 고칠 수 있습니다.'),
        linkRow('보기 링크', entry.links.viewUrl, '이 링크로는 읽기만 합니다.'),
      );
    }
    this.body.append(el('p', { textContent: '다른 사람의 편집이 들어오면 내 실행 취소 기록은 비워집니다.' }));
    if (entry.status.role === 'owner' || entry.links) {
      const end = el('button', { className: 'dialog-btn', textContent: '공유 끝내기' });
      end.addEventListener('click', () => {
        end.disabled = true;
        void entry.client.endShare().then(
          () => { entry.session.dispose(); active.delete(this.doc.key); this.hide(); showToast({ message: '공유를 끝냈습니다.', durationMs: 2500 }); },
          (error) => { end.disabled = false; showToast({ message: error instanceof Error ? error.message : '공유를 끝내지 못했습니다.', durationMs: 4000 }); },
        );
      });
      this.body.append(end);
    }
  }

  override show(): void {
    super.show();
    this.render(); // 버튼 이름 맞추기(본문은 show 에서 처음 만들어진다)
  }

  override hide(): void {
    this.unlisten?.();
    this.unlisten = null;
    super.hide();
  }

  protected onConfirm(): boolean | void {
    if (active.get(this.doc.key)) return true;
    if (this.busy) return false;
    const server = (this.serverInput?.value ?? '').trim().replace(/\/+$/, '');
    if (!/^https?:\/\/[^/]+/.test(server)) {
      showToast({ message: '공유 서버 주소를 https://… 로 적어 주세요.', durationMs: 3000 });
      return false;
    }
    const name = (this.nameInput?.value ?? '').trim();
    writeSetting(SERVER_KEY, server);
    if (name) writeSetting(NAME_KEY, name);
    this.busy = true;
    void beginShare(this.doc, server).then(
      () => { this.busy = false; this.render(); },
      (error) => {
        this.busy = false;
        showToast({ message: error instanceof Error ? error.message : '공유를 시작하지 못했습니다.', durationMs: 5000 });
      },
    );
    return false;
  }
}

class JoinDialog extends ModalDialog {
  private input!: HTMLInputElement;
  constructor() { super('공유 링크로 열기', 460); }
  protected createBody(): HTMLElement {
    this.input = el('input', { type: 'url', placeholder: 'https://…/s/…#t=…' });
    this.input.style.cssText = 'width:100%;padding:4px 6px';
    return el('div', {}, [el('p', { textContent: '받은 공유 링크를 붙여 넣으세요.' }), this.input]);
  }
  protected onConfirm(): boolean | void {
    const link = this.input.value.trim();
    if (!parseShareLink(link)) {
      showToast({ message: '공유 링크 모양이 아닙니다.', durationMs: 2500 });
      return false;
    }
    void joinShare(link).catch((error) => {
      showToast({ message: error instanceof Error ? error.message : '공유 문서를 열지 못했습니다.', durationMs: 5000 });
    });
    return true;
  }
}

export const shareCommands: CommandDef[] = [
  {
    id: 'file:share',
    label: '공유',
    opensDialog: true,
    canExecute: () => host?.current() !== null,
    execute() {
      const doc = host?.current();
      if (!doc) return;
      if (doc.format !== 'hwp' && doc.format !== 'hwpx' && !active.get(doc.key)) {
        showToast({ message: 'HWP·HWPX 문서만 공유할 수 있습니다.', durationMs: 3000 });
        return;
      }
      new ShareDialog(doc).show();
    },
  },
  {
    id: 'file:share-join',
    label: '공유 링크로 열기',
    opensDialog: true,
    execute() { new JoinDialog().show(); },
  },
];
