/**
 * 두글(doogle) studio 진입점.
 *
 * upstream `main.ts` 는 이 파일만 정적으로 import 한다 — 그래서 여기에는 가벼운 판정 함수와
 * 플러그인 껍데기만 두고, 화면·hub 클라이언트·실행기는 `activate` 때 동적 import 한다.
 * 두글 모드가 아니면(Tauri 아님 + `?doogle=1` 없음) 아무 것도 올라오지 않는다.
 *
 * 문서는 `PluginHost` 로만 만진다(upstream 플러그인 계약) — 쓰기는 `host.transaction` 이라
 * 도구 호출 1건 = undo 1단계다.
 */
import type { PluginHost, PluginSurface, StudioPlugin } from '@/plugin/types';
import { PLUGIN_API_VERSION } from '@/plugin/types';
// 두글 셸(시안 F) 스타일 — 전부 `:root[data-doogle]` 범위라 비두글 모드에는 영향이 없다.
// 정적 import 로 두어야 upstream 크롬이 잠깐 보였다 사라지는 깜빡임이 없다. JS 는 아래에서 동적 로드.
import './theme/tokens.css';
import './theme/overlays.css';
import './shell/shell.css';

export const DOOGLE_PLUGIN_ID = 'doogle';
export const DOOGLE_PANEL_ID = 'agent';
export const DOOGLE_TOGGLE_COMMAND = 'ext:doogle.toggle-panel';
export const DOOGLE_OPEN_COMMAND = 'ext:doogle.open-native';
export const DOOGLE_SPLIT_RIGHT_COMMAND = 'ext:doogle.split-right';
export const DOOGLE_SPLIT_DOWN_COMMAND = 'ext:doogle.split-down';
/** 사이드바 열림 상태 기억 ('1' | '0'). 없으면 첫 실행 — 그때만 자동으로 연다 (UI_AUDIT §3.5). */
const STORE_PANEL = 'doogle.panel';
/** AI 서비스 연결 상태를 셸(상태 표시줄 등)에 알리는 window 이벤트 */
export const HUB_STATE_EVENT = 'doogle:hub-state';

/**
 * 두글 전용 진입 페이지(doogle.html — `<html data-doogle-entry>`)이거나, 두글 데스크탑(Tauri) 안이거나,
 * URL 에 `?doogle=1` 이 있으면 두글 모드다. 뒤의 둘은 index.html 로 열었을 때의 예전 경로다.
 */
export function isDoogleMode(): boolean {
  if (typeof window === 'undefined') return false;
  if (typeof document !== 'undefined' && document.documentElement.hasAttribute('data-doogle-entry')) return true;
  if ((window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__) return true;
  try {
    return new URLSearchParams(window.location.search).get('doogle') === '1';
  } catch {
    return false;
  }
}

// 두글 모드면 문서 로드 전부터 셸(제목 막대·리본)을 세운다. host 가 필요한 부분은 initDoogle 에서 잇는다.
if (isDoogleMode()) {
  document.documentElement.setAttribute('data-doogle', '');
  void import('./shell/index.ts')
    .then((shell) => shell.mountShell())
    .catch((error) => console.error('[doogle] 셸을 올리지 못했습니다', error))
    // 부팅 가림막(public/theme-init.js)을 걷는다 — 셸이 붙은 뒤 첫 프레임에서. 실패해도 걷는다.
    .finally(() => requestAnimationFrame(() => document.documentElement.removeAttribute('data-doogle-booting')));
}

export const dooglePlugin: StudioPlugin = {
  id: DOOGLE_PLUGIN_ID,
  apiVersion: PLUGIN_API_VERSION,
  activate: (host) => initDoogle(host),
  deactivate: () => {
    activeDispose?.();
    activeDispose = null;
  },
};

let activeDispose: (() => void) | null = null;

/**
 * 실행기(agent E) + hub 클라이언트 + 사이드바를 잇는다. 플러그인 활성화 때 한 번 부른다.
 */
export async function initDoogle(host: PluginHost): Promise<PluginSurface> {
  const [{ HubClient, endpointFromUrl }, { DoogleSidebar }, desk, { createRuntime }, shell] = await Promise.all([
    import('./hub-client.ts'),
    import('./ui/sidebar.ts'),
    import('./ui/desk-bridge.ts'),
    import('./ui/runtime-wiring.ts'),
    import('./shell/index.ts'),
  ]);
  shell.attachShellHost(host);

  const runtime = await createRuntime(host);
  // e2e·개발 확인용 — 실행기를 직접 불러 본다(개발 빌드 전용)
  if (import.meta.env.DEV) (window as unknown as { __doogleRuntime?: unknown }).__doogleRuntime = runtime;

  // eslint-disable-next-line prefer-const
  let sidebar: InstanceType<typeof DoogleSidebar>;
  const hub = new HubClient({
    resolveEndpoint: async () => (desk.isDesk() ? desk.hubInfo() : endpointFromUrl()),
    onToolCall: async (call) => {
      sidebar?.noteExternalTool(call);
      // 질문 카드는 문서 실행기가 아니라 사이드바가 그린다 — 띄우고 곧바로 돌아온다(답은 다음 메시지)
      if (call.name === 'ask_user_question' || call.name.endsWith('__ask_user_question')) {
        return sidebar.showQuestion(call);
      }
      if (!runtime) {
        return { ok: false, error: { code: 'NOT_IMPLEMENTED', message: '두글 문서 실행기가 아직 없습니다' } };
      }
      // 검토 단계는 없다 — 편집은 곧바로 문서에 들어가고, 되돌리기는 문서 갈래(지점)가 맡는다.
      return runtime.executeTool(call.name, call.args, {
        origin: call.origin,
        ...(call.threadId ? { threadId: call.threadId } : {}),
        mode: 'full',
      });
    },
  });

  const openDocument = () => {
    const id = desk.isDesk() ? DOOGLE_OPEN_COMMAND : 'file:open';
    try {
      host.automation.execute(id, {}, { allowDialog: true });
    } catch (error) {
      console.error('[doogle] 열기를 실행하지 못했습니다', error);
    }
  };

  sidebar = new DoogleSidebar({
    hub,
    pending: runtime?.pending ?? null,
    history: runtime?.history ?? null,
    getDocContext: () => docContext(host),
    openDocument,
    isDesk: desk.isDesk(),
    openHubLog: () => desk.openHubLog(),
    getContext: () => {
      const selection = host.getSelectionText();
      const documentName = currentDocumentName();
      return {
        ...(selection?.text ? { selection: selection.text } : {}),
        ...(documentName ? { documentName } : {}),
      };
    },
    // 대화는 문서에 딸린다 — 경로를 알면 경로, 아니면 파일 이름. 저장 안 한 새 문서는 null
    getDoc: () => {
      const s = shell.getDocState();
      if (!s.hasDocument || !s.name) return null;
      if (!s.path && /^새 문서\.(hwp|hwpx)$/i.test(s.name)) return null;
      const key = s.path
        ? (/^[a-z]:[\\/]|^\\\\/i.test(s.path) ? s.path.replace(/\//g, '\\').toLowerCase() : s.path)
        : '';
      return { key, name: s.name };
    },
    openExternal: (url) => desk.openExternal(url),
    // 문서 탭: 이 대화의 편집을 지금 초점 문서에 묶는다 — 답을 만드는 중에 탭을 바꿔도 다른 문서로 새지 않는다
    onTurnStart: (threadId) => { (runtime as { bindThread?: (id: string) => void } | null)?.bindThread?.(threadId); },
  });

  // e2e·개발 확인용 — 사이드바 화면을 가짜 이벤트로 그려 본다(개발 빌드 전용)
  if (import.meta.env.DEV) (window as unknown as { __doogleSidebar?: unknown }).__doogleSidebar = sidebar;

  host.ui.registerSidePanel({
    id: DOOGLE_PANEL_ID,
    title: 'AI 도우미',
    defaultWidth: 420,
    mount: (container) => sidebar.mount(container),
    unmount: () => sidebar.dispose(),
    onVisibilityChange: (open) => {
      storeSet(STORE_PANEL, open ? '1' : '0');
      sidebar.setVisible(open);
    },
  });
  host.automation.registerCommand({
    id: DOOGLE_TOGGLE_COMMAND,
    label: 'AI 도우미',
    execute: () => { host.ui.toggleSidePanel(DOOGLE_PANEL_ID); },
  });
  host.automation.addMenuItem({ menuId: 'tool', commandId: DOOGLE_TOGGLE_COMMAND, position: 'top' });

  const offs: Array<() => void> = [];
  // 상황별 제안 칩: 문서·선택·커서가 바뀌면 사이드바가 (빈 대화일 때만) 다시 고른다
  fieldsCache = null;
  const refreshContext = () => sidebar.refreshContext();
  offs.push(host.onDocumentSwap(() => { fieldsCache = null; refreshContext(); sidebar.noteDocumentSwap(); }));
  // 문서 탭: 초점 문서가 바뀌는 것도 사이드바에는 "다른 문서를 열었다"와 같다 — 대화는 문서에 딸린다
  let clearSwarm = () => {};
  const onDocFocus = () => { fieldsCache = null; refreshContext(); sidebar.noteDocumentSwap(); clearSwarm(); };
  window.addEventListener(shell.DOC_FOCUS_EVENT, onDocFocus);
  offs.push(() => window.removeEventListener(shell.DOC_FOCUS_EVENT, onDocFocus));
  for (const name of ['command-state-changed', 'cursor-format-changed', 'field-info-changed']) {
    offs.push(host.events.on(name, refreshContext));
  }
  offs.push(host.events.on('document-changed', () => { fieldsCache = null; refreshContext(); }));
  // 셸이 내는 문서 상태(dirty·형식·경로) — 문서가 바뀌었을 수 있다
  // 문서가 바뀌면 사이드바 대화도 그 문서의 것으로 (대화는 문서에 딸린다)
  // 셸이 문서 교체 때 상태를 먼저 낸다 — 한 틱 미뤄 교체 알림(noteDocumentSwap)이 먼저 닿게 한다
  const onDocState = () => { refreshContext(); window.setTimeout(() => sidebar.syncDocument(), 0); };
  window.addEventListener('doogle:doc-state', onDocState);
  offs.push(() => window.removeEventListener('doogle:doc-state', onDocState));
  sidebar.syncDocument();
  // 연결 상태를 셸 표면(상태 표시줄 점 등)에 알린다 — 상태는 한 곳(HubClient)에서 여러 표면으로
  offs.push(hub.onState((state, detail) => {
    window.dispatchEvent(new CustomEvent(HUB_STATE_EVENT, { detail: { state, detail } }));
  }));
  // 문서 탭·화면 나누기 명령 — 명령 입력(Ctrl+/)과 리본 「보기」에서 쓴다. 단축키는 workspace.ts 가 직접 받는다.
  {
    const { getWorkspace } = await import('./workspace/workspace.ts');
    const workspace = getWorkspace();
    if (workspace) {
      const split = (side: 'right' | 'down') => {
        if (!workspace.splitFocused(side)) shell.announceStatus('문서를 둘 이상 열면 화면을 나눌 수 있습니다');
      };
      const commands: Array<[`ext:${string}`, string, () => void]> = [
        [DOOGLE_SPLIT_RIGHT_COMMAND, '화면 나누기: 오른쪽으로', () => split('right')],
        [DOOGLE_SPLIT_DOWN_COMMAND, '화면 나누기: 아래로', () => split('down')],
        ['ext:doogle.tab-close', '탭 닫기', () => { void workspace.closeFocused(); }],
        ['ext:doogle.tab-next', '다음 탭', () => workspace.cycle(1)],
        ['ext:doogle.tab-prev', '이전 탭', () => workspace.cycle(-1)],
        ['ext:doogle.glass-toggle', '유리 리본(실험) 켜기/끄기', () => {
          void import('./workspace/glass.ts').then(({ toggleGlass }) => {
            shell.announceStatus(toggleGlass() ? '유리 리본을 켰습니다' : '유리 리본을 껐습니다');
          });
        }],
      ];
      for (const [id, label, execute] of commands) host.automation.registerCommand({ id, label, execute });
    }
  }
  // 문서가 없을 때의 캔버스 빈 상태
  const { mountEmptyCanvas } = await import('./ui/empty-canvas.ts');
  offs.push(mountEmptyCanvas(host, { openDocument, openRecent: (fileName) => shell.openRecentByKnownPath(fileName) }));
  // 에이전트가 문서를 고치면 커서 무리가 그 자리로 간다 (실행기의 doogle:agent-edit)
  const { mountEditSwarm } = await import('./ui/edit-swarm.ts');
  const swarm = mountEditSwarm();
  clearSwarm = () => swarm.clear();
  offs.push(() => swarm.dispose(), host.onDocumentSwap(() => swarm.clear()));
  // 메모 말풍선: 쪽 오른쪽에 메모를 띄운다 (보기 탭 「메모」로 켜고 끈다)
  const { mountMemoBalloons } = await import('./ui/memo-balloons.ts');
  const { MEMO_TOGGLE_COMMAND } = await import('./ui/memo-state.ts');
  const memos = mountMemoBalloons(host);
  host.automation.registerCommand({
    id: MEMO_TOGGLE_COMMAND,
    label: '메모 보기',
    execute: () => { memos.toggle(); },
  });
  host.automation.addMenuItem({ menuId: 'view', commandId: MEMO_TOGGLE_COMMAND });
  offs.push(() => memos.dispose());

  if (desk.isDesk()) {
    // 데스크탑 앱은 서비스 워커를 쓰지 않는다. 예전 빌드가 남긴 sw·캐시가 있으면 지운다
    // (vite.config.ts 의 자기 삭제 sw.js 와 같은 일 — 그쪽이 먼저 처리하지 못한 경우의 안전망).
    void (async () => {
      if (!('serviceWorker' in navigator)) return;
      for (const reg of await navigator.serviceWorker.getRegistrations()) await reg.unregister();
      if (typeof caches !== 'undefined') for (const key of await caches.keys()) await caches.delete(key);
    })().catch((error) => console.warn('[doogle] 서비스 워커 정리 실패', error));
    host.automation.registerCommand({
      id: DOOGLE_OPEN_COMMAND,
      label: '열기(두글)…',
      opensDialog: true,
      execute: async () => {
        const path = await desk.pickOpenFile();
        if (path) await openPath(host, desk, shell, path);
      },
    });
    host.automation.addMenuItem({ menuId: 'file', commandId: DOOGLE_OPEN_COMMAND, position: 'top' });
    // Ctrl+O 도 두글의 열기로 — upstream 의 열기(WebView 파일 대화상자)로 열면 경로를 몰라
    // 제목 막대 경로·「폴더에서 보기」·최근 문서 바로 열기가 빠진다.
    const onOpenKey = (e: KeyboardEvent) => {
      if (e.code !== 'KeyO' || !(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey) return;
      if (document.querySelector('.modal-overlay, dialog[open]')) return;
      e.preventDefault();
      e.stopPropagation();
      openDocument();
    };
    window.addEventListener('keydown', onOpenKey, true);
    offs.push(() => window.removeEventListener('keydown', onOpenKey, true));
    // hub.rs: ready · exited{restartInMs} · failed{message} — 연결 카드가 원인·카운트다운을 보인다
    offs.push(await desk.onHubEvent((event) => {
      sidebar.noteDeskHubEvent(event);
      if (event?.state === 'ready') hub.reconnectNow();
    }));
    const drainOpens = async () => {
      const paths = await desk.takeOpenRequests().catch(() => [] as string[]);
      // 문서 탭: 온 것을 차례로 모두 연다. 탭이 없는 구성(한 창에 문서 하나)이면 마지막 것만 연다.
      const { getDocHub } = await import('./workspace/doc-hub.ts');
      for (const path of getDocHub() ? paths : paths.slice(-1)) await openPath(host, desk, shell, path);
    };
    shell.setBackstagePathOpener((path) => openPath(host, desk, shell, path));
    offs.push(await desk.onOpenRequest(() => void drainOpens()));
    void drainOpens();
  }

  hub.start();
  // 화면이 사라질 때(새로고침·닫힘)는 연결을 스스로 닫는다 — hub 가 "뜻밖에 끊김" 으로 보고
  // 같은 화면이 돌아오길 기다리지 않게 (hub.mjs: 1000·1001 로 닫히면 진행 중 응답을 바로 멈춘다)
  const onPageHide = (event: PageTransitionEvent) => { if (!event.persisted) hub.stop(); };
  window.addEventListener('pagehide', onPageHide);
  offs.push(() => window.removeEventListener('pagehide', onPageHide));
  // 첫 실행에만 자동으로 열고, 이후에는 마지막 열림 상태를 따른다.
  // AI 를 쓸 수 없는 곳(공유 링크로 연 웹 편집기 등 — 데스크탑도 아니고 ?hubPort 도 없음)에서는 저절로 열지 않는다.
  const aiReachable = Boolean((window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__) || endpointFromUrl() !== null;
  const remembered = storeGet(STORE_PANEL);
  if (aiReachable && (remembered === null || remembered === '1')) host.ui.toggleSidePanel(DOOGLE_PANEL_ID, true);

  activeDispose = () => {
    for (const off of offs) off();
    hub.stop();
    runtime?.dispose();
  };

  return {
    /** 패널 열림 여부 — e2e 가 화면 대신 상태로 확인하는 자리 */
    isPanelOpen: () => host.ui.isSidePanelOpen(DOOGLE_PANEL_ID),
    togglePanel: (open?: boolean) => host.ui.toggleSidePanel(DOOGLE_PANEL_ID, open),
    hubState: () => ({ state: hub.state, detail: hub.detail, version: hub.version }),
    sidebarState: () => sidebar.state,
    hasRuntime: () => runtime !== null,
  };
}

function storeGet(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}

function storeSet(key: string, value: string): void {
  try { localStorage.setItem(key, value); } catch { /* 무시 */ }
}

/** 누름틀 유무 — 문서가 바뀔 때만 다시 센다 */
let fieldsCache: boolean | null = null;

function hasFields(host: PluginHost): boolean {
  if (fieldsCache !== null) return fieldsCache;
  try {
    fieldsCache = host.read((doc) => {
      const raw = (doc as unknown as { getFieldList?: () => unknown }).getFieldList?.();
      const list = typeof raw === 'string' ? (raw ? JSON.parse(raw) : []) : raw;
      return Array.isArray(list) && list.length > 0;
    });
  } catch {
    fieldsCache = false;
  }
  return fieldsCache;
}

/** 상황별 제안 칩의 입력 — automation 게이트와 같은 EditorContext 를 읽는다 */
function docContext(host: PluginHost): { hasDocument: boolean; hasSelection: boolean; inTable: boolean; hasFields: boolean; name?: string; pageCount?: number } {
  const lease = host.borrowDocument();
  const hasDocument = lease !== null;
  if (!hasDocument) return { hasDocument, hasSelection: false, inTable: false, hasFields: false };
  let pageCount = 0;
  try {
    pageCount = Number((lease.handle as { pageCount?: () => number }).pageCount?.()) || 0;
  } catch { /* 쪽 수를 모르면 칩에 적지 않는다 */ }
  let ctx: { hasSelection?: boolean; inTable?: boolean } = {};
  try { ctx = host.automation.getContext(); } catch { /* 화면 없는 구성 */ }
  return {
    hasDocument,
    hasSelection: !!ctx.hasSelection && !!host.getSelectionText()?.text,
    inTable: !!ctx.inTable,
    hasFields: hasFields(host),
    name: currentDocumentName(),
    pageCount,
  };
}

function currentDocumentName(): string {
  const title = document.title.replace(/ - rhwp-studio$/, '');
  return title === 'rhwp-studio' ? '' : title;
}

/**
 * 디스크의 문서를 연다(데스크탑: 열기 대화상자 · 탐색기에서 열기 · 최근 문서).
 *  - 지금 문서에 저장 안 한 변경·검토 대기 변경이 있으면 먼저 묻는다. 취소하면 열지 않는다.
 *  - 저장 손잡이를 함께 넘겨, 「저장」이 대화상자 없이 이 경로에 쓰게 한다.
 *  - 읽지 못하면(파일 없음·잠김) 알린다. 파싱 실패는 host.loadDocument 가 알리고 이전 문서 화면을 되살린다.
 */
async function openPath(
  host: PluginHost,
  desk: typeof import('./ui/desk-bridge.ts'),
  shell: typeof import('./shell/index.ts'),
  path: string,
): Promise<boolean> {
  // 문서 탭: 이미 열린 파일이면 그 탭으로 간다
  const { getWorkspace } = await import('./workspace/workspace.ts');
  if (getWorkspace()?.focusPath(path)) return true;
  return shell.replaceDocument(async () => {
    const bytes = await desk.readFile(path);
    try {
      await host.loadDocument(bytes, desk.baseName(path), { fileHandle: shell.deskFileHandle(path) });
    } catch (error) {
      throw Object.assign(error instanceof Error ? error : new Error(String(error)), { doogleShown: true });
    }
    // shell 의 제목 표시줄·최근 문서 카드·「폴더에서 보기」가 경로를 알 수 있게 알린다.
    window.dispatchEvent(new CustomEvent('doogle:doc-path', { detail: { path } }));
  });
}
