/**
 * 두글 에이전트 사이드바 (시안 F) — 오른쪽 도킹 패널(PluginHost.ui.registerSidePanel) 본문.
 *
 * 구성: 머리(대화 제목 ▾ · 문서 갈래 · 대화 기록 · 새 대화 · 닫기) · 대화(사용자 말풍선 / 에이전트 산문,
 * 턴마다 실행 카드 하나, 메시지 동작) · 입력 상자(첨부 · 모델 고르기 · 보내기/중지).
 *
 * 편집은 곧바로 문서에 들어간다(검토 단계 없음). 요청이 문서를 바꾸면 실행 카드 아래에 그 상태의
 * 지점이 붙고, 머리의 "문서 갈래" 에서 git 처럼 갈래와 지점을 보고 아무 지점으로나 되돌아간다.
 *
 * 모델 응답은 upstream `message-render.ts` 로만 그린다 — 이 파일은 HTML 문자열을 다루지 않는다.
 * 검토 상태(지금 보는 변경·행 단위 결정)는 `../review/state.ts` 를 문서 위 검토 막과 함께 쓴다.
 * CSS 접두어는 `dg-`.
 */
import { renderMarkdown } from '@/ai/ui/message-render';
import type { CheckpointNode, HistoryApi, PendingApi, PendingChangeEvent } from '../agent/types.ts';
import {
  newThreadId,
  type AgentEvent,
  type AgentMode,
  type ChatContext,
  type HubClient,
  type HubConnectionState,
  type HubMessage,
  type ProviderInfo,
  type ProviderModel,
  sameDoc,
  type DocIdentity,
  type SavedThreadInfo,
  type SentAttachment,
  type TranscriptEntry,
  type ToolCallMessage,
} from '../hub-client.ts';
import { readAttachment } from '../attach/attach-read.ts';
import { createAttachTray, sentFileChips, type AttachTray } from './attach-tray.ts';
import type { Card, SentCard, ThreadCard } from '../hub-client.ts';
import { CARD_DRAG_TYPE, CardShelf, currentDraggedCard, isCardDrag } from './card-shelf.ts';
import { CardEditor } from './card-editor.ts';
import { createCardAi } from './card-ai.ts';
import { reviewStore, type DecisionReport } from '../review/state.ts';
import { countdownText, describeConnection, userWords, type DeskHubStatus } from './connection.ts';
import type { DeskHubEvent } from './desk-bridge.ts';
import { brandIcon, brandOf } from './brand.ts';
import { icon, type IconName } from './icons.ts';
import { SettingsSheet } from './settings-sheet.ts';
import { BranchPanel, branchName, checkpointNumber, laneOfNode } from './branch-graph.ts';
import {
  describeToolCall, formatToolFailure, needsUserAction, parseBatchFailures, progressText,
  type ToolCallView, type ToolCategory,
} from './tool-presentation.ts';
import './sidebar.css';

export interface SidebarDeps {
  hub: HubClient;
  /** 실행기의 검토 대기 API. 실행기가 없으면 null — 검토 목록을 그리지 않는다. */
  pending: PendingApi | null;
  /** 보낼 때마다 부른다 — 선택 영역·문서 이름 */
  getContext(): ChatContext;
  /** 지금 열린 문서 — 대화는 문서에 딸린다. 문서가 없거나 저장 안 한 새 문서면 null */
  getDoc?(): DocIdentity | null;
  openExternal(url: string): Promise<void>;
  /** 문서 갈래 — 요청마다 남긴 지점과 되돌아가기. 실행기가 없으면 null */
  history?: HistoryApi | null;
  /** 턴을 시작한다 — 문서 탭에서 이 대화의 편집을 지금 초점 문서에 묶는다 */
  onTurnStart?(threadId: string): void;
  /** 문서·선택 상황 — 빈 대화의 상황별 제안과 첫 실행 체크리스트 */
  getDocContext?(): DocContext;
  /** 문서 열기 (체크리스트 ②, "문서를 열면…" 안내) */
  openDocument?(): void;
  /** 데스크탑 앱인가 (연결 카드의 "로그 열기") */
  isDesk?: boolean;
  /** AI 서비스 로그를 연다. 실패하면 reject — 로그 경로 복사로 물러선다. */
  openHubLog?(): Promise<void>;
}

const STORE_PROVIDER = 'doogle.provider';
/** 예전 단일 키 — provider별 키(`doogle.model.<id>`)가 없을 때 한 번 읽는다. */
const STORE_MODEL_LEGACY = 'doogle.model';
const STORE_MODEL_PREFIX = 'doogle.model.';
/** 목록을 받기 전에도 버튼에 보일 마지막 모델 이름 */
const STORE_MODEL_LABEL = 'doogle.modelLabel';

/** 첫 실행 체크리스트를 끝냈다(첫 요청을 보냈다) — 다시 보이지 않는다 */
const STORE_ONBOARDED = 'doogle.onboarded';

/** 문서·선택 상황 (상황별 제안 칩·첫 실행 체크리스트) */
export interface DocContext {
  hasDocument: boolean;
  hasSelection: boolean;
  inTable: boolean;
  /** 누름틀(양식 칸)이 있다 */
  hasFields: boolean;
  /** 문서 이름 (빈 대화의 문서 칩) */
  name?: string;
  /** 쪽 수 (모르면 0) */
  pageCount?: number;
}

/** 최근 대화 줄의 때 — 오늘이면 시각, 어제면 "어제", 그 밖은 "11. 12." */
export function threadWhen(at: number, now = Date.now()): string {
  if (!(at > 0)) return '';
  const day = (t: number) => { const d = new Date(t); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(); };
  const diff = Math.round((day(now) - day(at)) / 86_400_000);
  const d = new Date(at);
  if (diff <= 0) return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  if (diff === 1) return '어제';
  return `${d.getMonth() + 1}. ${d.getDate()}.`;
}

const GENERIC_SUGGESTIONS = ['이 문서를 세 줄로 요약해 줘', '맞춤법과 띄어쓰기를 고쳐 줘'];

/** 상황별 제안: 상황 칩(파란색)이 앞으로, 일반 칩이 뒤로. 문서가 없으면 빈 배열. */
export function suggestionsFor(ctx: DocContext): Array<{ text: string; contextual: boolean }> {
  if (!ctx.hasDocument) return [];
  const out: Array<{ text: string; contextual: boolean }> = [];
  if (ctx.hasSelection) out.push({ text: '선택한 부분을 더 간결하게 다듬어 줘', contextual: true });
  if (ctx.inTable) out.push({ text: '이 표에 합계 행을 추가해 줘', contextual: true });
  if (ctx.hasFields) out.push({ text: '양식의 빈칸을 채워 줘', contextual: true });
  for (const text of GENERIC_SUGGESTIONS) out.push({ text, contextual: false });
  return out.slice(0, 4);
}

/** "2일 3시간 뒤" */
function relativeUntil(at: Date, now = Date.now()): string {
  const min = Math.max(0, Math.round((at.getTime() - now) / 60_000));
  if (min < 1) return '곧';
  if (min < 60) return `${min}분 뒤`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h}시간${min % 60 ? ` ${min % 60}분` : ''} 뒤`;
  const d = Math.floor(h / 24);
  return `${d}일${h % 24 ? ` ${h % 24}시간` : ''} 뒤`;
}

function parseResetAt(value: string | number | undefined): Date | null {
  if (value === undefined || value === null || value === '') return null;
  const date = typeof value === 'number' ? new Date(value < 1e12 ? value * 1000 : value) : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function storeGet(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}

function storeSet(key: string, value: string): void {
  try { localStorage.setItem(key, value); } catch { /* 사생활 보호 모드 등 — 무시 */ }
}

/** 버튼·메뉴에 보일 모델 이름. 'default' 행은 실제 모델 이름을 덧붙인다 (예: "기본 · Opus 5.5"). */
/**
 * "기본값" 이 실제로 가리키는 모델 이름 — "Opus 5.5". 같은 resolvedModel 의 다른 행 이름, 없으면
 * 설명 첫머리("Opus 5.5 · Best for …"). 알 수 없으면(앱 기본 목록) null.
 */
export function resolvedDefaultName(model: Pick<ProviderModel, 'id' | 'resolvedModel' | 'description'>, models: readonly ProviderModel[]): string | null {
  if (model.id !== 'default') return null;
  if (model.resolvedModel) {
    const target = models.find((m) => m.id !== 'default' && (m.id === model.resolvedModel || m.resolvedModel === model.resolvedModel));
    if (target?.label) return target.label.replace(/\s*\(.*\)\s*$/, '').trim();
  }
  const lead = model.description?.split('·')[0]?.trim();
  if (lead && /\d/.test(lead) && lead.length <= 24) return lead;
  return model.resolvedModel ?? null;
}

function modelDisplayName(model: ProviderModel, models: readonly ProviderModel[]): string {
  const resolved = resolvedDefaultName(model, models);
  if (resolved) return `${resolved} (기본값)`;
  return model.label || model.id;
}

/** "Claude (Claude Code 로그인)" → "Claude" */
function providerShortName(label: string): string {
  return label.replace(/\s*\(.*\)\s*$/, '').trim() || label;
}

/**
 * 입력창 단추에 보일 짧은 이름 — "Claude · 기본값", "Claude · Sonnet 5.5".
 * 전체 이름("기본값 (Claude Code 권장)")은 메뉴와 툴팁에서 보인다.
 */
export function modelButtonLabel(
  provider: Pick<ProviderInfo, 'label'>,
  model: Pick<ProviderModel, 'id' | 'label' | 'resolvedModel' | 'description'>,
  models: readonly ProviderModel[] = [],
): string {
  const who = providerShortName(provider.label);
  // 기본값이어도 실제 모델 이름을 보인다("Opus 5.5"). 무엇인지 모를 때만 "기본값"
  let name = model.id === 'default'
    ? resolvedDefaultName(model, models) ?? '기본값'
    : (model.label || model.id).replace(/\s*\(.*\)\s*$/, '').trim();
  // 제공자 이름이 모델 이름 앞에 겹치면 뗀다: "Claude Sonnet 5.5" → "Sonnet 5.5"
  if (name.toLowerCase().startsWith(`${who.toLowerCase()} `)) name = name.slice(who.length + 1).trim();
  return `${who} · ${name || model.id}`;
}

/** "목록 갱신: n분 전" / "기본 목록" */
function modelsFreshnessNote(provider: ProviderInfo, now = Date.now()): string {
  const source = provider.models[0]?.source;
  if (source === 'fallback' || (!provider.modelsUpdatedAt && source !== 'live')) {
    return provider.modelsError ? '기본 목록 (실시간 목록을 받지 못함)' : '기본 목록';
  }
  if (!provider.modelsUpdatedAt) return '';
  const at = Date.parse(provider.modelsUpdatedAt);
  if (!Number.isFinite(at)) return '';
  const min = Math.max(0, Math.floor((now - at) / 60_000));
  const ago = min < 1 ? '방금' : min < 60 ? `${min}분 전` : min < 48 * 60 ? `${Math.floor(min / 60)}시간 전` : `${Math.floor(min / 1440)}일 전`;
  return `목록 갱신: ${ago}`;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(className: string, label: string, onClick: (event: MouseEvent) => void): HTMLButtonElement {
  const node = el('button', className, label);
  node.type = 'button';
  node.addEventListener('click', onClick);
  return node;
}

function iconButton(className: string, name: IconName, ariaLabel: string, onClick: (event: MouseEvent) => void, size = 16): HTMLButtonElement {
  const node = button(className, '', onClick);
  node.setAttribute('aria-label', ariaLabel);
  node.title = ariaLabel;
  node.append(icon(name, size));
  return node;
}

function errorText(error: unknown): string {
  if (typeof error === 'string') return error;
  const message = (error as { message?: unknown } | null | undefined)?.message;
  return typeof message === 'string' ? message : '';
}

function formatResetAt(value: string | number | undefined): string {
  if (value === undefined || value === null || value === '') return '';
  const date = typeof value === 'number' ? new Date(value < 1e12 ? value * 1000 : value) : new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function clipTitle(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > 28 ? `${flat.slice(0, 27)}…` : flat || '새 대화';
}

interface ToolEntry {
  li: HTMLLIElement;
  label: string;
  view: ToolCallView;
  /** 묶음 도구의 하위 항목 줄 (apply_edits.edits[i] 순서) */
  items?: HTMLLIElement[];
  /** 실패 사유 줄 — 에이전트가 이어서 해냈으면 "다시 시도함" 을 덧붙인다 */
  reason?: HTMLElement;
  /** 시작·끝 시각 — 실행 카드의 단계별 걸린 시간 */
  startedAt: number;
  endedAt?: number;
}

/** 질문 카드 (ask_user_question) — 답하면 닫힌다 */
interface AskCard {
  root: HTMLElement;
  options: HTMLButtonElement[];
  other: HTMLButtonElement | null;
  threadId: string;
  answered: boolean;
}

interface TurnView {
  threadId: string;
  root: HTMLElement;
  userText: string;
  /** 이 턴을 보낸 AI 계정 (한도 카드의 "다른 계정으로 보내기") */
  providerId: string;
  /** 실행 카드의 모델 이름 */
  model: string;
  /** 문서 갈래에서 이 턴을 가리키는 열쇠 — 턴이 문서를 바꿨으면 그 상태가 지점으로 남는다 */
  turnKey: string;
  /** 도구 칩 (턴당 하나) */
  chip: HTMLButtonElement | null;
  chipText: HTMLElement | null;
  toolList: HTMLUListElement | null;
  tools: Map<string, ToolEntry>;
  /** 지금 이어 쓰는 산문 블록 */
  text: { node: HTMLElement; raw: string } | null;
  /** 턴의 산문 전체 (복사용) */
  prose: string[];
  thinking: HTMLElement | null;
  actions: HTMLElement | null;
  /** 이 턴이 만든 검토 변경 id */
  changeIds: Set<string>;
  /** 진행 카드 — 단계(살펴보기·고치기·확인) 체크리스트. 도구를 처음 쓸 때 생긴다 */
  steps: StepsView | null;
  /** 턴 시작·끝 시각 (진행 카드의 걸린 시간) */
  startedAt: number;
  endedAt?: number;
  /** 지금 하는 일 한 줄 ("6곳 글자 서식 바꾸는 중") */
  activity: string;
  /** 이미 보인 "사용자가 손써야 하는 실패" 카드 (코드별 한 번) */
  actionCards: Set<string>;
  done: boolean;
  /** hub 에 저장된 기록에서 다시 그린 턴 (검토 대기 변경은 새로고침과 함께 사라졌다) */
  restored?: boolean;
}

/** 실행 카드 DOM */
interface StepsView {
  root: HTMLElement;
  status: HTMLElement;
  /** 머리의 지금 단계 아이콘 */
  glyph: HTMLElement;
  title: HTMLElement;
  time: HTMLElement;
  model: HTMLElement;
  count: HTMLElement;
  /** 단계마다 한 칸씩 — 끝난 칸은 채우고 지금 칸은 흐른다 */
  bar: HTMLElement;
  list: HTMLOListElement;
  rows: Map<ToolCategory, HTMLLIElement>;
  /** 도구가 돌지 않는 동안(생각하는 중·답변 쓰는 중)의 맨 아래 줄 */
  now: HTMLLIElement;
  foot: HTMLElement;
  stop: HTMLButtonElement;
  /** 끝난 턴이 남긴 지점 — 갈래 이름 · 지점 번호 · "이 상태로" */
  commit: HTMLElement;
}

/** 단계 이름 — 도구 종류를 사람이 하는 일로 */
const STEP_LABEL: Record<ToolCategory, string> = {
  read: '문서 살펴보기',
  edit: '고치기',
  check: '결과 확인',
  reference: '참고 파일 읽기',
  other: '그 밖의 작업',
};

/** 단계 아이콘 */
const STEP_ICON: Record<ToolCategory, IconName> = {
  read: 'search',
  edit: 'pen',
  check: 'doc',
  reference: 'file',
  other: 'tool',
};

/** 다 걸린 시간을 말로 — "13초", "1분 5초" */
function spokenDuration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s}초` : `${Math.floor(s / 60)}분${s % 60 ? ` ${s % 60}초` : ''}`;
}

/** 글이 바뀔 때 새 글이 아래에서 살짝 올라오며 나타난다 (움직임 줄이기 설정이면 그냥 바뀐다) */
const lastSwap = new WeakMap<HTMLElement, number>();
function swapIn(node: HTMLElement): void {
  if (typeof node.animate !== 'function') return;
  if (globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
  // 글이 잇달아 바뀌면(진행 상황이 빠르게 오가면) 매번 처음부터 다시 흐려지지 않게 — 0.4초에 한 번만
  const now = Date.now();
  if (now - (lastSwap.get(node) ?? 0) < 400) return;
  lastSwap.set(node, now);
  node.animate(
    [{ opacity: 0.35, transform: 'translateY(4px)' }, { opacity: 1, transform: 'none' }],
    { duration: 240, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' },
  );
}

/** 단계 하나에 걸린 시간 — "1.9초", 1분 넘으면 "1:05" */
function stepDuration(ms: number): string {
  if (!(ms > 0)) return '';
  if (ms < 60_000) return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)}초`;
  return elapsed(ms);
}

function elapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** 편집 도구 하나가 고친 곳 수 (묶음 편집은 항목 수) */
function editSpots(view: ToolCallView): number {
  return view.items && view.items.length > 0 ? view.items.length : 1;
}

interface ThreadView {
  id: string;
  title: string;
  log: HTMLElement;
  turns: TurnView[];
  createdAt: number;
  /** 이 대화가 딸린 문서 (null = 문서 없음·저장 안 한 새 문서) */
  doc: DocIdentity | null;
  /** 이 대화에 붙어 있는 카드 (hub thread.cards) — 떼기 전까지 매 턴 에이전트가 쓴다 */
  cards: ThreadCard[];
}

type MenuKind = 'threads' | 'model';

/** 글 없이 파일만 보냈을 때의 요청 글 (doogle-agent hub.mjs 의 기본 글과 같다) */
const FILES_ONLY_TEXT = '첨부한 파일을 확인해 주세요.';
/** 글 없이 카드만 붙여 보냈을 때의 요청 (hub 의 기본 글과 같다) */
const CARDS_ONLY_TEXT = '붙인 카드를 확인해 주세요.';
/** 다시 해도 같은 결과인 도구 실패 — "끝내지 못한 작업만 다시 시도" 를 띄우지 않는다 */
const NO_RETRY_CODES = new Set(['NOT_AVAILABLE']);
/** 한 번에 붙일 수 있는 카드 수 (hub CARD_REFS_PER_MESSAGE 와 같다) */
const CARD_REFS_MAX = 5;

/** 카드 칩 — 입력 상자와 보낸 메시지에서 같이 쓴다 */
function cardChip(card: { name: string; icon?: Card['icon']; fields?: Card['fields'] }): HTMLElement {
  const node = el('span', 'dg-card-chip');
  node.dataset.tone = card.icon ?? 'card';
  node.append(el('span', 'dg-file-name', card.name));
  if (card.fields?.some((f) => f.sensitive)) node.append(el('span', 'dg-card-lock', '민감'));
  node.title = `카드: ${card.name}`;
  return node;
}

/** 보낸 메시지에 붙는 카드 칩 줄 */
function sentCardChips(cards: ReadonlyArray<SentCard>): HTMLElement {
  const row = el('div', 'dg-user-cards');
  row.setAttribute('role', 'list');
  row.setAttribute('aria-label', `붙인 카드 ${cards.length}개`);
  for (const card of cards) {
    const chip = cardChip(card);
    chip.setAttribute('role', 'listitem');
    row.append(chip);
  }
  return row;
}

/**
 * 응답 도중 연결이 끊겼을 때 화면이 기다리는 시간 — hub 가 기다리는 시간(hub.mjs DEFAULT_RECONNECT_GRACE_MS,
 * 10초)보다 조금 길게 잡아, hub 가 포기하기 전에 화면이 먼저 포기하지 않게 한다.
 */
const RECONNECT_WAIT_MS = 12_000;

export class DoogleSidebar {
  private readonly deps: SidebarDeps;
  private root: HTMLElement | null = null;
  private offs: Array<() => void> = [];

  private providers: ProviderInfo[] = [];
  private providerId = storeGet(STORE_PROVIDER) ?? '';
  private model = storeGet(`${STORE_MODEL_PREFIX}${storeGet(STORE_PROVIDER) ?? ''}`) ?? storeGet(STORE_MODEL_LEGACY) ?? '';
  /** models_refresh 를 보내고 새 목록을 기다리는 provider */
  private readonly refreshingModels = new Set<string>();
  /** 편집은 언제나 곧바로 적용한다 — 되돌리기는 문서 갈래가 맡는다 */
  private readonly mode: AgentMode = 'full';
  private busy = false;
  private turn: TurnView | null = null;
  private loginPending: string | null = null;
  private readonly threads = new Map<string, ThreadView>();
  private thread!: ThreadView;
  private readonly changeTurn = new Map<string, TurnView>();
  private renderFrame = 0;
  private openMenuKind: MenuKind | null = null;
  private menuTrigger: HTMLElement | null = null;
  /** 데스크 hub 이벤트(hub.rs)로 안 원인·재시작 예정 */
  private readonly desk: DeskHubStatus = { failure: '', restartAt: 0 };
  private connTimer: ReturnType<typeof setInterval> | null = null;
  private contextFrame = 0;
  private sheet!: SettingsSheet;
  private gearBtn!: HTMLButtonElement;
  /** 카드 서랍 · 편집 화면 · 머리의 카드 단추 */
  private shelf!: CardShelf;
  private cardEditor!: CardEditor;
  private cardsBtn!: HTMLButtonElement;
  /** 입력 상자에 붙인 카드 (보내면 비운다) */
  private cardRefs: Card[] = [];
  private cardRow!: HTMLElement;
  /** 이 대화에 붙어 있는 카드 줄 (떼기 단추) */
  private threadCardRow!: HTMLElement;

  // 화면 부품
  private titleBtn!: HTMLButtonElement;
  private titleText!: HTMLElement;
  private historyBtn!: HTMLButtonElement;
  private branchBtn!: HTMLButtonElement;
  private branches!: BranchPanel;
  private threadMenu!: HTMLElement;
  private conn!: HTMLElement;
  private scroller!: HTMLElement;
  /** 진행 카드의 걸린 시간을 1초마다 고친다 (진행 중인 턴이 있을 때만) */
  private clock: ReturnType<typeof setInterval> | null = null;
  /** 지금 문서의 저장된 대화 목록 (아직 화면에 불러오지 않은 것 포함) */
  private savedThreads: SavedThreadInfo[] = [];
  /** 입력 상자의 첨부 줄 — 올린 참고 파일 */
  private tray!: AttachTray;
  private attachBtn!: HTMLButtonElement;
  /** 대화 목록에서 "지울까요?" 를 묻고 있는 대화 */
  private confirmDeleteId: string | null = null;
  /** 응답 도중 "새 대화" 를 눌렀다 — 응답이 끝나면 새 대화로 옮긴다 */
  private newThreadDeferred = false;
  /** 연결이 끊겨 응답을 잠시 붙들고 있는 동안의 타이머 — 같은 화면으로 다시 붙으면 이어 간다 */
  private suspendTimer: ReturnType<typeof setTimeout> | null = null;
  /** 지금 문서 — 대화 목록·새 대화가 이 문서를 따른다 */
  private doc: DocIdentity | null = null;
  /** 문서 교체(열기·새 문서)를 알려 온 시각 — 이어지는 이름 변화를 "다른 문서" 로 본다 */
  private docSwapAt = 0;
  /** 응답 중에 문서가 바뀌었다 — 응답이 끝나면 대화를 그 문서로 옮긴다 */
  private docChangeDeferred = false;
  /** [doogle] 저장된 지점을 읽어 되돌아가는 중 — 끝날 때까지 새 요청을 막는다 */
  private checkingOut = false;
  /** 저장된 기록을 다시 그리는 중 — 알림·검토 이동을 하지 않는다 */
  private replaying = false;
  private loadingThread = false;
  /** 대화 끝을 따라가는 중 (사용자가 위로 올려 읽으면 false) */
  private stick = true;
  private onShowThread: (() => void) | null = null;
  private readonly askCards: AskCard[] = [];
  /** "직접 입력" 을 눌러 답을 기다리는 중 — 입력창 안내문이 바뀐다 */
  private awaitingAnswer = false;
  private live!: HTMLElement;
  private input!: HTMLTextAreaElement;
  private modelBtn!: HTMLButtonElement;
  private modelText!: HTMLElement;
  private modelBrand!: HTMLElement;
  private modelMenu!: HTMLElement;
  private sendBtn!: HTMLButtonElement;

  constructor(deps: SidebarDeps) {
    this.deps = deps;
    this.thread = this.createThread();
  }

  get state(): { busy: boolean; threadId: string; providerId: string; mode: AgentMode; providers: number } {
    return { busy: this.busy, threadId: this.thread.id, providerId: this.providerId, mode: this.mode, providers: this.providers.length };
  }

  mount(container: HTMLElement): void {
    const root = el('div', 'dg-panel');
    this.root = root;
    this.sheet = this.buildSheet();
    this.buildCards();
    root.append(this.buildHead(), this.shelf.root, this.buildBody(), this.buildComposer(), this.sheet.root, this.cardEditor.root);
    container.append(root);
    this.showThread(this.thread);
    // 문서에 카드를 놓았다 (main.ts 가 캐럿을 놓은 자리로 옮긴 뒤 알린다)
    const onCardDrop = (event: Event) => {
      const { cardId, placed } = (event as CustomEvent<{ cardId?: string; placed?: boolean }>).detail ?? {};
      const card = (cardId && (this.shelf.find(cardId) ?? (currentDraggedCard()?.id === cardId ? currentDraggedCard() : null))) || null;
      if (card) this.fillWithCard(card, placed === true);
    };
    window.addEventListener('doogle:card-drop', onCardDrop);
    this.offs.push(() => window.removeEventListener('doogle:card-drop', onCardDrop));

    root.addEventListener('keydown', (event) => this.onPanelKey(event));
    const onDocPointer = (event: PointerEvent) => {
      if (this.branches?.isOpen) {
        const target = event.target as Node;
        if (!this.branches.root.contains(target) && !this.branchBtn.contains(target)) this.closeBranches(false);
      }
      if (!this.openMenuKind) return;
      const menu = this.openMenuKind === 'threads' ? this.threadMenu : this.modelMenu;
      const target = event.target as Node;
      if (!menu.contains(target) && !this.menuTrigger?.contains(target)) this.closeMenu(false);
    };
    document.addEventListener('pointerdown', onDocPointer, true);
    this.offs.push(() => document.removeEventListener('pointerdown', onDocPointer, true));

    const hub = this.deps.hub;
    this.offs.push(
      hub.onState((state) => { if (state === 'open' && this.shelf.isOpen) void this.shelf.refresh(); }),
      hub.onState((state, detail) => this.renderConnection(state, detail)),
      hub.on('providers', (message) => this.setProviders((message as { list?: ProviderInfo[] }).list ?? [])),
      hub.on('agent_event', (message) => this.handleAgentEvent(message)),
      hub.on('auth_url', (message) => this.handleAuthUrl(message)),
      hub.on('auth_done', (message) => this.handleAuthDone(message)),
      hub.on('auth_logout_done', (message) => {
        const { ok, error } = message as { ok?: unknown; error?: unknown };
        if (this.sheet.isOpen) this.announce(ok === true ? '로그아웃했습니다' : `로그아웃하지 못했습니다: ${errorText(error)}`);
        else this.addNotice(ok === true ? '로그아웃했습니다.' : `로그아웃하지 못했습니다: ${errorText(error)}`, ok === true ? 'info' : 'error');
      }),
    );
    // 열려 있는 동안 선택·커서가 바뀌면 빈 대화의 제안 칩을 다시 고른다
    const onFocusIn = () => {
      this.refreshContext();
      // 적용 뒤 되돌리기는 문서가 그대로일 때만 — 패널로 돌아올 때 다시 확인한다
      for (const t of this.thread?.turns ?? []) if (t.done) this.renderTurnActions(t);
    };
    root.addEventListener('pointerenter', onFocusIn);
    root.addEventListener('focusin', onFocusIn);
    // 브라우저 로그인 뒤 두글 창으로 돌아오면 다시 묻는다 — 끝 알림(auth_done)을 놓쳐도 로그인 상태가 보이게
    const onWindowFocus = () => { if (this.loginPending) void this.recheckPendingLogin(); };
    window.addEventListener('focus', onWindowFocus);
    this.offs.push(() => window.removeEventListener('focus', onWindowFocus));
    this.offs.push(() => {
      if (this.connTimer) clearInterval(this.connTimer);
      this.connTimer = null;
      if (this.contextFrame) cancelAnimationFrame(this.contextFrame);
    });
    if (this.deps.pending) {
      // 실행기가 있으면 검토 막(runtime-wiring)이 이미 붙였다. 없을 때를 대비해 여기서도 붙인다.
      if (!reviewStore.pending) reviewStore.attach(this.deps.pending);
      this.offs.push(this.deps.pending.onChange((e) => this.onPendingChange(e)));
    }
    this.offs.push(
      reviewStore.onChange(() => this.renderTurnSummaries()),
      this.deps.history?.onChange(() => {
        this.renderTurnSummaries();
        this.branches?.render();
      }) ?? (() => {}),
      reviewStore.onDecision((report) => this.onDecision(report)),
      reviewStore.onExplain((id) => this.explain(id)),
    );
    this.renderConnection(hub.state, hub.detail);
    this.renderModelButton();
    this.renderComposer();
  }

  setVisible(open: boolean): void {
    if (open) {
      if (this.deps.hub.state === 'open' && this.providers.length === 0) void this.refreshProviders();
      this.refreshContext();
      requestAnimationFrame(() => this.input?.focus());
    } else {
      this.closeMenu(false);
    }
  }

  /** 문서·선택이 바뀌었다 — 빈 대화의 제안 칩·체크리스트를 다시 그린다(한 프레임에 한 번). */
  refreshContext(): void {
    if (this.contextFrame || !this.root) return;
    this.contextFrame = requestAnimationFrame(() => {
      this.contextFrame = 0;
      this.renderEmpty();
    });
  }

  /** doogle-desk `doogle://hub` 이벤트 (hub.rs: ready · exited{restartInMs} · failed{message}) */
  noteDeskHubEvent(event: DeskHubEvent): void {
    if (!event) return;
    if (event.state === 'ready') {
      this.desk.failure = '';
      this.desk.restartAt = 0;
    } else if (event.state === 'exited') {
      this.desk.restartAt = Date.now() + Math.max(0, Number(event.restartInMs) || 0);
    } else if (event.state === 'failed') {
      this.desk.failure = String(event.message ?? '');
      this.desk.restartAt = 0;
    }
    this.renderConnection(this.deps.hub.state, this.deps.hub.detail);
  }

  dispose(): void {
    for (const off of this.offs) off();
    this.offs = [];
    this.stopClock();
    if (this.renderFrame) cancelAnimationFrame(this.renderFrame);
    this.root?.remove();
    this.root = null;
  }

  /** MCP 로 들어온 외부 에이전트의 도구 호출 — 대화에 조용한 한 줄로 남긴다. */
  noteExternalTool(call: ToolCallMessage): void {
    if (call.origin !== 'mcp' || !this.scroller) return;
    const view = describeToolCall(call.name, call.args);
    const row = el('div', 'dg-notice dg-notice-external');
    row.append(icon('tool', 13), el('span', '', `외부 에이전트 · ${view.label}${view.summary ? ` · ${view.summary}` : ''}`));
    this.appendToLog(row);
  }

  /** 설정 시트 (AI 계정 · 기본 적용 방식 · AI 서비스 · 데이터 안내) */
  openSettings(focus?: 'accounts' | 'api'): void {
    if (!this.sheet) return;
    this.closeMenu(false);
    this.sheet.open(focus);
    this.gearBtn?.setAttribute('aria-expanded', 'true');
  }

  private buildSheet(): SettingsSheet {
    return new SettingsSheet({
      hub: this.deps.hub,
      providers: () => this.providers,
      busy: () => this.busy,
      loginPending: () => this.loginPending,
      startLogin: (id) => {
        this.startLogin(id);
        this.sheet.render();
      },
      cancelLogin: (id) => {
        this.deps.hub.cancelLogin(id);
        this.loginPending = null;
        this.sheet.render();
      },
      refreshProviders: () => this.refreshProviders(),
      announce: (text) => this.announce(text),
      connection: () => {
        const state = this.deps.hub.state;
        if (state === 'open') return { ok: true, text: `연결됨${this.deps.hub.version ? ` · v${this.deps.hub.version}` : ''}` };
        const view = describeConnection(state, this.deps.hub.detail, this.desk, { isDesk: !!this.deps.isDesk, nextRetryAt: 0 });
        return { ok: false, text: view?.title ?? '연결되지 않음' };
      },
      retryConnection: () => this.retryConnection(),
      onClosed: () => {
        this.gearBtn?.setAttribute('aria-expanded', 'false');
        this.gearBtn?.focus();
      },
    });
  }

  // ─── 카드 ──────────────────────────────────────────────

  private buildCards(): void {
    this.shelf = new CardShelf({
      hub: this.deps.hub,
      attach: (card) => this.attachCard(card),
      insert: (card) => this.fillWithCard(card, false),
      edit: (card) => {
        this.closeMenu(false);
        this.cardEditor.open(card);
      },
      onToggle: (open) => this.cardsBtn?.setAttribute('aria-pressed', String(open)),
    });
    this.cardEditor = new CardEditor({
      hub: this.deps.hub,
      ai: createCardAi({
        hub: this.deps.hub,
        provider: () => {
          const provider = this.currentProvider();
          return provider ? { id: provider.id, available: provider.available, label: provider.label, model: this.model } : null;
        },
      }),
      saved: (card) => {
        this.shelf.noteSaved(card);
        // 붙여 둔 카드도 새 내용으로
        this.cardRefs = this.cardRefs.map((c) => (c.id === card.id ? card : c));
        this.renderCardRow();
      },
      deleted: (id) => {
        this.shelf.noteDeleted(id);
        this.cardRefs = this.cardRefs.filter((c) => c.id !== id);
        // 지운 카드는 hub 가 대화에서도 빼고 본다
        for (const view of this.threads.values()) view.cards = view.cards.filter((c) => c.id !== id);
        this.renderCardRow();
        this.renderThreadCards();
      },
      announce: (text) => this.announce(text),
      onClosed: () => (this.shelf.isOpen ? this.root?.querySelector<HTMLElement>('.dg-shelf-new') : this.cardsBtn)?.focus(),
    });
  }

  /** 이 대화에 붙어 있는 카드 — 떼면 다음 턴부터 에이전트가 쓰지 않는다 */
  private renderThreadCards(): void {
    const row = this.threadCardRow;
    if (!row) return;
    const cards = this.thread?.cards ?? [];
    row.hidden = cards.length === 0;
    const label = el('span', 'dg-thread-cards-label', '이 대화의 카드');
    label.title = '이 대화에서 AI 도우미가 쓰는 카드입니다. 민감 항목이 있는 카드가 붙어 있으면 민감 값은 AI 도우미에게 가려지고 쪽 그림은 만들지 않습니다.';
    row.replaceChildren(label, ...cards.map((card) => {
      const chip = el('span', 'dg-thread-card');
      chip.dataset.tone = card.icon ?? 'card';
      chip.append(el('span', '', card.name));
      if (card.sensitive) chip.append(el('span', 'dg-card-lock', '민감'));
      const remove = el('button', 'dg-thread-card-remove');
      remove.type = 'button';
      remove.setAttribute('aria-label', `${card.name} 카드를 이 대화에서 떼기`);
      remove.title = '이 대화에서 떼기';
      remove.append(icon('close', 10, 2.4));
      remove.disabled = this.busy;
      remove.addEventListener('click', () => void this.detachThreadCard(card));
      chip.append(remove);
      return chip;
    }));
  }

  private async detachThreadCard(card: ThreadCard): Promise<void> {
    const view = this.thread;
    if (this.busy) return;
    try {
      view.cards = await this.deps.hub.detachThreadCard(view.id, card.id);
      if (this.thread === view) this.renderThreadCards();
      this.announce(`${card.name} 카드를 이 대화에서 뗐습니다`);
    } catch (error) {
      this.addNotice(`카드를 떼지 못했습니다: ${error instanceof Error ? error.message : String(error)}`, 'error');
    }
  }

  /** 입력 상자에 카드를 붙인다 (같은 카드는 한 번만) */
  private attachCard(card: Card): void {
    if (!this.cardRefs.some((c) => c.id === card.id)) {
      if (this.cardRefs.length >= CARD_REFS_MAX) {
        this.addNotice(`카드는 한 번에 ${CARD_REFS_MAX}개까지 붙일 수 있습니다.`, 'info');
        return;
      }
      this.cardRefs.push(card);
    }
    this.renderCardRow();
    this.renderComposer();
    this.input?.focus();
  }

  private renderCardRow(): void {
    if (!this.cardRow) return;
    this.cardRow.hidden = this.cardRefs.length === 0;
    this.cardRow.replaceChildren(...this.cardRefs.map((card) => {
      const chip = cardChip(card);
      chip.setAttribute('role', 'listitem');
      const remove = el('button', 'dg-file-remove');
      remove.type = 'button';
      remove.setAttribute('aria-label', `${card.name} 카드 빼기`);
      remove.title = '빼기';
      remove.append(icon('close', 11, 2.2));
      remove.addEventListener('click', () => {
        this.cardRefs = this.cardRefs.filter((c) => c.id !== card.id);
        this.renderCardRow();
        this.renderComposer();
      });
      chip.append(remove);
      return chip;
    }));
  }

  /**
   * 카드로 문서를 채운다 — 에이전트 턴 하나를 보낸다. placed: 사용자가 문서에 끌어 놓아 캐럿이 그 자리에 있다.
   * 어느 칸에 무엇을 넣을지는 에이전트가 정하고, 값은 자리표시자로 넣어 hub 가 바꿔 끼운다.
   */
  private fillWithCard(card: Card, placed: boolean): void {
    if (this.busy) {
      this.addNotice('지금 답변을 만드는 중입니다. 끝난 뒤 다시 놓아 주세요.', 'info');
      return;
    }
    if (this.deps.getDocContext && !this.deps.getDocContext().hasDocument) {
      this.addNotice('카드를 채울 문서를 먼저 열어 주세요.', 'info');
      return;
    }
    const where = placed ? '카드를 놓은 자리(지금 커서 위치)' : '지금 커서 위치';
    this.submit(`「${card.name}」 카드로 문서의 ${where}를 채워 줘.`, [card]);
  }
  private retryConnection(): void {
    this.desk.failure = '';
    this.desk.restartAt = 0;
    this.deps.hub.reconnectNow();
    this.renderConnection(this.deps.hub.state, this.deps.hub.detail);
  }

  // ─── 머리 ──────────────────────────────────────────────

  private buildHead(): HTMLElement {
    const head = el('header', 'dg-head');
    this.titleBtn = button('dg-title', '', () => this.toggleMenu('threads', this.titleBtn));
    this.titleBtn.setAttribute('aria-haspopup', 'menu');
    this.titleBtn.setAttribute('aria-expanded', 'false');
    this.titleText = el('span', 'dg-title-text', '새 대화');
    this.titleBtn.append(this.titleText, icon('chevronDown', 12, 2));

    this.historyBtn = iconButton('dg-icon-btn', 'history', '대화 기록', () => this.toggleMenu('threads', this.historyBtn), 17);
    this.historyBtn.setAttribute('aria-haspopup', 'menu');
    this.historyBtn.setAttribute('aria-expanded', 'false');

    this.threadMenu = el('div', 'dg-menu dg-thread-menu');
    this.threadMenu.dataset.dgFloating = '';
    this.threadMenu.setAttribute('role', 'menu');
    this.threadMenu.setAttribute('aria-label', '대화 목록');
    this.threadMenu.hidden = true;

    this.branches = new BranchPanel({
      nodes: () => this.deps.history?.nodes() ?? [],
      head: () => this.deps.history?.head() ?? null,
      dirty: () => this.deps.history?.dirty() ?? false,
      checkout: (id) => this.checkoutTo(id),
      busy: () => this.busy || this.checkingOut,
    });
    this.branchBtn = iconButton('dg-icon-btn', 'branch', '문서 갈래', () => this.toggleBranches(), 17);
    this.branchBtn.title = '문서 갈래 — 요청마다 남긴 지점으로 되돌아가기';
    this.branchBtn.setAttribute('aria-expanded', 'false');
    this.branchBtn.hidden = !this.deps.history;

    this.cardsBtn = iconButton('dg-icon-btn', 'cards', '내 카드', () => this.shelf.toggle(), 17);
    this.cardsBtn.setAttribute('aria-pressed', 'false');
    this.cardsBtn.title = '내 카드 — 끌어서 문서나 입력 상자에 놓기';

    head.append(
      this.titleBtn,
      el('div', 'dg-grow'),
      this.branchBtn,
      this.cardsBtn,
      this.historyBtn,
      iconButton('dg-icon-btn', 'compose', '새 대화', () => this.newThread(), 17),
      iconButton('dg-icon-btn', 'panelRight', '사이드바 접기', () => this.closePanel(), 17),
      this.threadMenu,
      this.branches.root,
    );
    return head;
  }

  private closePanel(): void {
    // 패널 껍데기(side-panel-host)의 닫기 단추를 누른다 — 호스트 상태와 포커스 복귀를 그쪽이 맡는다.
    let node: HTMLElement | null = this.root;
    while (node) {
      const close = node.querySelector<HTMLButtonElement>(':scope > .spl-header .spl-close');
      if (close) {
        close.click();
        return;
      }
      node = node.parentElement;
    }
  }

  /** 이 문서의 대화 — 화면에 있는 것 + hub 에 저장된 것(새로고침 전). 최근에 쓴 것부터 */
  private docThreadRows(): Array<{ id: string; title: string; at: number }> {
    const rows = new Map<string, { id: string; title: string; at: number }>();
    for (const t of this.savedThreads) rows.set(t.id, { id: t.id, title: t.title, at: Date.parse(t.updatedAt) || 0 });
    for (const t of this.threads.values()) {
      if (t !== this.thread && (t.turns.length === 0 || !this.doc || !sameDoc(t.doc, this.doc))) continue;
      const lastTurn = t.turns[t.turns.length - 1];
      const at = Math.max(rows.get(t.id)?.at ?? 0, lastTurn?.endedAt ?? lastTurn?.startedAt ?? t.createdAt);
      rows.set(t.id, { id: t.id, title: t.title, at });
    }
    return [...rows.values()].sort((a, b) => b.at - a.at);
  }

  private renderThreadMenu(): void {
    const items: HTMLElement[] = [];
    const fresh = button('dg-menu-item', '', () => { this.closeMenu(true); this.newThread(); });
    fresh.setAttribute('role', 'menuitem');
    fresh.append(icon('compose', 14), el('span', '', '새 대화'));
    items.push(fresh);
    const list = this.docThreadRows().slice(0, 20);
    if (!this.doc) {
      // 대화는 문서에 딸린다 — 문서를 열어야 그 문서의 지난 대화가 보인다
      items.push(el('div', 'dg-menu-note', '문서를 열면 그 문서의 지난 대화를 고를 수 있습니다.'));
    } else if (list.length > 0) {
      items.push(el('div', 'dg-menu-heading', `${this.doc.name.replace(/\.(hwpx|hwp|hml)$/i, '')}의 대화`));
      for (const t of list) {
        const current = t.id === this.thread.id;
        const row = el('div', 'dg-menu-row');
        if (this.confirmDeleteId === t.id) {
          // 지우기는 되돌릴 수 없다 — 그 줄에서 한 번 더 묻는다
          row.classList.add('dg-menu-confirm');
          const ask = el('span', 'dg-menu-label', `“${t.title}” 지울까요?`);
          const yes = button('dg-menu-yes', '지우기', () => { void this.deleteThread(t.id); });
          yes.setAttribute('role', 'menuitem');
          const no = button('dg-menu-no', '취소', () => {
            this.confirmDeleteId = null;
            this.renderThreadMenu();
            this.threadMenu.querySelector<HTMLElement>(`[data-del="${CSS.escape(t.id)}"]`)?.focus();
          });
          no.setAttribute('role', 'menuitem');
          row.append(ask, yes, no);
          items.push(row);
          continue;
        }
        const item = button('dg-menu-item', '', () => {
          this.closeMenu(true);
          this.switchThread(t.id);
        });
        item.setAttribute('role', 'menuitemradio');
        item.setAttribute('aria-checked', String(current));
        item.disabled = this.busy && !current;
        item.append(el('span', 'dg-menu-check', current ? '✓' : ''), el('span', 'dg-menu-label', t.title));
        const del = iconButton('dg-menu-del', 'close', `대화 지우기: ${t.title}`, () => {
          this.confirmDeleteId = t.id;
          this.renderThreadMenu();
          this.threadMenu.querySelector<HTMLElement>('.dg-menu-no')?.focus();
        }, 12);
        del.setAttribute('role', 'menuitem');
        del.dataset.del = t.id;
        // 지금 보는 대화는 응답 중이거나 검토할 변경이 남아 있으면 지우지 않는다
        if (current && (this.busy || reviewStore.count > 0)) {
          del.disabled = true;
          del.title = this.busy ? '답변을 만드는 중에는 지울 수 없습니다' : '검토할 변경을 먼저 처리해 주세요';
        }
        row.append(item);
        // 아직 아무것도 보내지 않은 빈 대화는 지울 것이 없다
        if (!(current && this.thread.turns.length === 0)) row.append(del);
        items.push(row);
      }
    }
    this.threadMenu.replaceChildren(...items);
  }

  /** 대화를 지운다 — hub 의 저장 파일과 화면의 대화 모두. 지금 보던 대화면 새 빈 대화로 바꾼다 */
  private async deleteThread(id: string): Promise<void> {
    this.confirmDeleteId = null;
    try {
      await this.deps.hub.deleteThread(id);
    } catch (error) {
      this.closeMenu(false);
      this.addNotice(`대화를 지우지 못했습니다: ${error instanceof Error ? error.message : String(error)}`, 'error');
      return;
    }
    this.savedThreads = this.savedThreads.filter((t) => t.id !== id);
    this.renderEmpty();
    const view = this.threads.get(id);
    if (view) {
      this.threads.delete(id);
      if (view === this.thread) {
        this.turn = null;
        this.showThread(this.createThread());
      }
    }
    if (this.openMenuKind === 'threads') {
      this.renderThreadMenu();
      this.menuItems(this.threadMenu)[0]?.focus();
    }
    this.announce('대화를 지웠습니다');
  }

  // ─── 메뉴 공통 ─────────────────────────────────────────

  private toggleMenu(kind: MenuKind, trigger: HTMLElement): void {
    if (this.openMenuKind === kind && this.menuTrigger === trigger) this.closeMenu(true);
    else this.openMenu(kind, trigger);
  }

  private openMenu(kind: MenuKind, trigger: HTMLElement): void {
    this.closeMenu(false);
    this.openMenuKind = kind;
    this.menuTrigger = trigger;
    const menu = kind === 'threads' ? this.threadMenu : this.modelMenu;
    this.confirmDeleteId = null;
    if (kind === 'threads') this.renderThreadMenu();
    else this.renderModelMenu();
    menu.hidden = false;
    trigger.setAttribute('aria-expanded', 'true');
    requestAnimationFrame(() => {
      const current = menu.querySelector<HTMLElement>('[aria-checked="true"]:not(:disabled)');
      (current ?? this.menuItems(menu)[0])?.focus();
    });
  }

  private closeMenu(restoreFocus: boolean): void {
    if (!this.openMenuKind) return;
    const menu = this.openMenuKind === 'threads' ? this.threadMenu : this.modelMenu;
    menu.hidden = true;
    this.menuTrigger?.setAttribute('aria-expanded', 'false');
    if (restoreFocus) this.menuTrigger?.focus();
    this.openMenuKind = null;
    this.menuTrigger = null;
  }

  private menuItems(menu: HTMLElement): HTMLElement[] {
    return [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled), [role="menuitemradio"]:not(:disabled), input')];
  }

  private onPanelKey(event: KeyboardEvent): void {
    if (this.branches?.isOpen && event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      this.closeBranches(true);
      return;
    }
    if (this.openMenuKind) {
      const menu = this.openMenuKind === 'threads' ? this.threadMenu : this.modelMenu;
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        this.closeMenu(true);
        return;
      }
      if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && menu.contains(event.target as Node)) {
        const items = this.menuItems(menu);
        if (items.length === 0) return;
        event.preventDefault();
        const index = items.indexOf(document.activeElement as HTMLElement);
        const next = event.key === 'ArrowDown' ? (index + 1) % items.length : (index - 1 + items.length) % items.length;
        items[next].focus();
        return;
      }
    }
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.isComposing && reviewStore.count > 0) {
      event.preventDefault();
      this.decideAll('accept');
    }
  }

  // ─── 본문 ──────────────────────────────────────────────

  private buildBody(): HTMLElement {
    const body = el('div', 'dg-body');
    this.conn = el('div', 'dg-conn');
    this.conn.hidden = true;
    this.conn.setAttribute('role', 'status');
    this.scroller = el('div', 'dg-scroll');
    this.scroller.setAttribute('role', 'log');
    this.scroller.setAttribute('aria-label', '대화');

    this.live = el('div', 'dg-sr-only');
    this.live.setAttribute('aria-live', 'polite');
    this.live.setAttribute('aria-atomic', 'true');

    body.append(this.conn, this.scroller, this.live);
    this.watchScroll();
    return body;
  }

  /**
   * 자동 스크롤 — 새 내용(글 조각·도구·카드·알림)이 붙으면 맨 아래로 따라간다.
   * 사용자가 위로 올려 읽는 중이면 따라가지 않고, 다시 맨 아래로 내리거나 새 요청을 보내면 다시 따라간다.
   */
  private watchScroll(): void {
    const scroller = this.scroller;
    let lastTop = 0;
    scroller.addEventListener('scroll', () => {
      const near = this.isNearBottom();
      // 위로 움직였고 바닥에서 멀어졌으면 사용자가 읽는 중이다. 바닥 가까이 오면 다시 따라간다
      if (near) this.stick = true;
      else if (scroller.scrollTop < lastTop - 2) this.stick = false;
      lastTop = scroller.scrollTop;
    }, { passive: true });
    let frame = 0;
    const follow = () => {
      if (frame || !this.stick) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        if (this.stick) {
          this.scrollToBottom(); // 빈 대화의 시작 화면이면 맨 위에 둔다
          lastTop = scroller.scrollTop;
        }
      });
    };
    const mo = new MutationObserver(follow);
    mo.observe(scroller, { childList: true, subtree: true, characterData: true });
    // 글꼴·그림이 늦게 그려져 높이가 바뀌는 경우
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(follow) : null;
    const observeLog = () => { ro?.disconnect(); if (this.thread?.log) ro?.observe(this.thread.log); };
    this.onShowThread = observeLog;
    this.offs.push(() => { mo.disconnect(); ro?.disconnect(); if (frame) cancelAnimationFrame(frame); });
  }

  private createThread(id = newThreadId(), title = '새 대화', createdAt = Date.now()): ThreadView {
    const log = el('div', 'dg-log');
    const view: ThreadView = { id, title, log, turns: [], createdAt, doc: this.doc, cards: [] };
    log.append(this.buildEmpty());
    this.threads.set(view.id, view);
    return view;
  }

  private buildEmpty(): HTMLElement {
    const box = el('div', 'dg-empty');
    this.fillEmpty(box);
    return box;
  }

  /** 지금 대화가 비어 있으면 그 빈 상태를 상황에 맞게 다시 채운다 */
  private renderEmpty(): void {
    const box = this.thread?.log.querySelector<HTMLElement>(':scope > .dg-empty');
    if (box) this.fillEmpty(box);
  }

  private docContext(): DocContext {
    try {
      return this.deps.getDocContext?.() ?? { hasDocument: true, hasSelection: false, inTable: false, hasFields: false };
    } catch {
      return { hasDocument: true, hasSelection: false, inTable: false, hasFields: false };
    }
  }

  /**
   * 빈 대화의 시작 화면 — 가운데에 물음과 문서 칩, 그 아래 이 문서의 최근 대화 세 개.
   * 지난 대화가 없으면 그 자리에 예시 요청 칩을 둔다. 첫 요청 전에는 시작하기 체크리스트도 보인다.
   */
  private fillEmpty(box: HTMLElement): void {
    const ctx = this.docContext();
    const onboarded = storeGet(STORE_ONBOARDED) === '1';
    const account = this.providers.find((p) => p.available)?.id ?? '';
    const recents = ctx.hasDocument ? this.docThreadRows().filter((t) => t.id !== this.thread?.id).slice(0, 3) : [];
    const name = ctx.hasDocument ? (ctx.name ?? this.doc?.name ?? '') : '';
    // 바뀐 것이 없으면 다시 그리지 않는다 — 칩에 있던 키보드 포커스를 잃지 않게
    const sig = [
      ctx.hasDocument, ctx.hasSelection, ctx.inTable, ctx.hasFields, onboarded, account, this.providerId, this.deps.hub.state,
      name, ctx.pageCount ?? 0, ...recents.map((t) => `${t.id}:${t.title}:${t.at}`),
    ].join('|');
    if (box.dataset.sig === sig) return;
    box.dataset.sig = sig;

    const head = el('div', 'dg-empty-head');
    head.append(el('p', 'dg-empty-title', ctx.hasDocument ? '이 문서에서 무엇을 고칠까요?' : '문서를 열면 시작할 수 있어요'));
    if (name) {
      const chip = el('div', 'dg-doc-chip');
      chip.title = name;
      chip.append(icon('file', 14), el('span', 'dg-doc-chip-name', name));
      if ((ctx.pageCount ?? 0) > 0) chip.append(el('span', 'dg-doc-chip-pages', `· ${ctx.pageCount}쪽`));
      head.append(chip);
    }
    if (!ctx.hasDocument && this.deps.openDocument) {
      const open = button('dg-btn', '', () => this.deps.openDocument?.());
      open.append(icon('folder', 13), el('span', '', '문서 열기…'));
      head.append(open);
    }
    const parts: HTMLElement[] = [head];
    // 지난 대화가 있으면 이미 써 본 사람이다 — 시작하기 체크리스트는 띄우지 않는다
    if (!onboarded && recents.length === 0) parts.push(this.buildChecklist(ctx));

    if (recents.length > 0) {
      const section = el('div', 'dg-recents');
      const title = el('div', 'dg-recent-head');
      const all = button('dg-recent-all', '모두 보기', () => this.toggleMenu('threads', this.historyBtn));
      title.append(el('span', 'dg-recent-heading', '이 문서의 최근 대화'), all);
      section.append(title);
      for (const t of recents) {
        const row = button('dg-recent', '', () => { void this.openSavedThread(t.id); });
        row.append(icon('chat', 15), el('span', 'dg-recent-title', t.title), el('span', 'dg-recent-when', threadWhen(t.at)));
        section.append(row);
      }
      parts.push(section);
    } else if (ctx.hasDocument) {
      const chips = el('div', 'dg-suggest');
      for (const item of suggestionsFor(ctx)) {
        chips.append(button(`dg-suggest-chip${item.contextual ? ' dg-suggest-ctx' : ''}`, item.text, () => {
          this.input.value = item.text;
          this.renderComposer();
          if (!this.sendBtn.disabled) this.submit();
          else this.input.focus();
        }));
      }
      parts.push(chips);
    }
    box.replaceChildren(...parts);
  }

  /** 첫 실행 체크리스트: ① AI 계정 연결 → ② 문서 열기 → ③ 첫 요청. 첫 요청을 보내면 다시 보이지 않는다. */
  private buildChecklist(ctx: DocContext): HTMLElement {
    const card = el('div', 'dg-card dg-start');
    card.append(el('div', 'dg-card-title', '시작하기'));
    const account = this.providers.find((p) => p.available && p.id === this.providerId) ?? this.providers.find((p) => p.available);
    const steps: Array<{ done: boolean; title: string; sub: string; act?: () => void }> = [
      {
        done: !!account,
        title: 'AI 계정 연결',
        sub: account ? `${account.label} 사용 가능` : this.deps.hub.state === 'open' ? 'Claude Code · ChatGPT · API 키 중 하나' : 'AI 서비스에 연결되면 확인합니다',
        act: () => this.openSettings('accounts'),
      },
      {
        done: ctx.hasDocument,
        title: '문서 열기',
        sub: ctx.hasDocument ? '문서가 열려 있습니다' : '파일 › 열기 또는 끌어다 놓기',
        ...(this.deps.openDocument ? { act: () => this.deps.openDocument?.() } : {}),
      },
      { done: false, title: '첫 요청 보내기', sub: '예: "맞춤법을 고쳐 줘"', act: () => this.input.focus() },
    ];
    const ol = el('ol', 'dg-steps');
    let current = steps.findIndex((s) => !s.done);
    if (current === -1) current = steps.length - 1;
    steps.forEach((step, index) => {
      const li = el('li', '');
      const row = button('dg-step', '', () => step.act?.());
      row.dataset.state = step.done ? 'done' : index === current ? 'now' : 'todo';
      row.disabled = step.done || !step.act;
      row.setAttribute('aria-label', `${index + 1}단계 ${step.title}${step.done ? ' (완료)' : ''}`);
      const text = el('span', 'dg-step-text');
      text.append(el('span', 'dg-step-title', step.title), el('span', 'dg-step-sub', step.sub));
      row.append(el('span', 'dg-step-n', step.done ? '✓' : String(index + 1)), text);
      li.append(row);
      ol.append(li);
    });
    card.append(ol);
    return card;
  }

  private showThread(view: ThreadView): void {
    this.thread = view;
    this.scroller?.replaceChildren(view.log);
    if (this.titleText) this.titleText.textContent = view.title;
    if (this.titleBtn) this.titleBtn.setAttribute('aria-label', `대화: ${view.title}`);
    this.awaitingAnswer = false;
    // 빈 대화면 시작 화면을 지금 대화 기준으로 다시 채운다 (만들 때는 아직 앞 대화를 보고 있었다)
    this.renderEmpty();
    this.renderPlaceholder();
    this.renderThreadCards();
    // 다른 대화를 열면 그 끝에서 시작해 따라간다
    this.stick = true;
    this.onShowThread?.();
    requestAnimationFrame(() => this.scrollToBottom());
  }

  private newThread(): void {
    if (this.busy) {
      // 응답을 멈추고, 끝났다는 신호(turn_end)가 온 뒤에 새 대화로 옮긴다. 먼저 옮기면 그 신호가
      // "보고 있지 않은 대화의 것" 이라 버려져, 보내기 단추가 계속 "중지" 로 남는다(endTurn 이 옮긴다).
      this.newThreadDeferred = true;
      this.cancel();
      return;
    }
    if (this.thread.turns.length === 0) {
      this.input?.focus();
      return;
    }
    this.turn = null;
    this.showThread(this.createThread());
    this.input?.focus();
  }

  private switchThread(id: string): void {
    const view = this.threads.get(id);
    if (!view) {
      // 저장만 되어 있고 아직 화면에 없는 대화 — hub 에서 불러와 다시 그린다
      void this.openSavedThread(id);
      return;
    }
    if (view === this.thread || this.busy) return;
    this.turn = null;
    this.showThread(view);
  }

  // ─── 문서에 딸린 대화 ─────────────────────────────────

  /** 문서 교체(열기·새 문서)가 일어났다 — 곧 이어지는 문서 이름 변화를 "다른 문서" 로 본다 */
  noteDocumentSwap(): void {
    this.docSwapAt = Date.now();
    this.syncDocument();
  }

  /**
   * 열린 문서가 바뀌었는지 본다(문서 상태가 바뀔 때마다 불린다). 대화는 문서에 딸린다:
   *  - 다른 문서를 열면 → 새 빈 대화(시작 화면)로 바꾸고, 그 문서의 지난 대화를 목록으로 보인다.
   *  - 문서를 닫았거나 저장 안 한 새 문서면 → 새 빈 대화. 지난 대화는 보이지 않는다.
   *  - 같은 문서에 경로가 늦게 붙거나 다른 이름으로 저장하면(교체 없음) → 지금 대화가 새 이름을 따른다.
   */
  syncDocument(): void {
    const next = this.currentDoc();
    if (sameDoc(next, this.doc) && (next?.key ?? '') === (this.doc?.key ?? '')) return;
    const swapped = Date.now() - this.docSwapAt < 3000;
    const samePathLater = !!next && !!this.doc && !this.doc.key && !!next.key && sameDoc(next, this.doc);
    if (samePathLater || (!swapped && this.thread.turns.length > 0)) {
      // 같은 문서(경로가 늦게 붙음)이거나 다른 이름으로 저장 — 지금 대화가 새 이름을 따른다
      this.doc = next;
      this.thread.doc = next;
      void this.loadDocThreads(false);
      return;
    }
    if (this.busy) {
      // 응답이 끝난 뒤 옮긴다 — 진행 중인 대화를 끊지 않는다
      this.docChangeDeferred = true;
      return;
    }
    this.applyDocument(next);
  }

  private currentDoc(): DocIdentity | null {
    try { return this.deps.getDoc?.() ?? null; } catch { return null; }
  }

  private applyDocument(next: DocIdentity | null): void {
    this.docChangeDeferred = false;
    this.docSwapAt = 0;
    this.doc = next;
    this.savedThreads = [];
    // 그 문서의 새 빈 대화에서 시작한다. 쓰던 빈 대화는 버린다
    const before = this.thread;
    this.turn = null;
    this.showThread(this.createThread());
    if (before.turns.length === 0) this.threads.delete(before.id);
    void this.loadDocThreads(true);
  }

  /**
   * 지금 문서의 저장된 대화 목록을 받아 시작 화면에 보인다. resumeRunning 이면 (빈 대화를 보고 있을 때) 답을 만드는 중인 대화를 연다.
   * hub 는 응답 도중에도 기록을 저장하므로 새로고침·재시작 뒤 문서를 다시 열면 대화가 그대로 있다.
   */
  private async loadDocThreads(resumeRunning: boolean): Promise<void> {
    const doc = this.doc;
    if (!doc) {
      this.savedThreads = [];
      return;
    }
    let list: SavedThreadInfo[];
    try {
      list = await this.deps.hub.listThreads(doc);
    } catch {
      return; // 예전 hub(목록 요청을 모름)·연결 전 — 연결되면 다시 부른다
    }
    if (!sameDoc(doc, this.doc)) return; // 그새 다른 문서로 바뀌었다
    this.savedThreads = list;
    this.renderEmpty();
    // 문서를 열면 시작 화면(최근 대화 목록)을 먼저 보인다 — 지난 대화는 거기서 고른다.
    // 아직 hub 에서 답을 만들고 있는 대화만은 바로 연다(새로고침·재시작 뒤 그 답이 이어 붙게).
    const running = list.find((t) => t.running);
    if (resumeRunning && running && !this.busy && this.thread.turns.length === 0) {
      await this.openSavedThread(running.id);
    }
  }

  private async openSavedThread(id: string): Promise<void> {
    if (this.busy || this.loadingThread) return;
    const existing = this.threads.get(id);
    if (existing) {
      this.switchThread(id);
      return;
    }
    this.loadingThread = true;
    try {
      const saved = await this.deps.hub.loadThread(id);
      if (this.busy || this.threads.has(id)) return;
      const before = this.thread;
      const view = this.createThread(saved.threadId, saved.title || '대화', Date.parse(saved.createdAt) || Date.now());
      view.cards = saved.cards;
      this.replay(view, saved.transcript, saved.running);
      // "다시 시도" 는 마지막 턴에서만
      for (const t of view.turns.slice(0, -1)) t.actions?.querySelector('.dg-act-retry')?.setAttribute('hidden', '');
      // 빈 새 대화 하나만 있던 자리면 그 빈 대화는 지운다
      if (before.turns.length === 0 && before !== view) this.threads.delete(before.id);
      this.turn = view.turns.find((t) => !t.done) ?? null;
      this.showThread(view);
      requestAnimationFrame(() => this.scrollToBottom());
    } catch (error) {
      this.addNotice(`대화를 불러오지 못했습니다: ${error instanceof Error ? error.message : String(error)}`, 'error');
    } finally {
      this.loadingThread = false;
    }
  }

  /**
   * 저장된 기록을 지금 화면 그리기 길(handleAgentEvent)로 다시 흘려 같은 모양으로 그린다.
   * 아직 hub 에서 도는 턴(running)은 열어 둔다 — 이어지는 agent_event 가 그 턴에 붙는다.
   */
  private replay(view: ThreadView, transcript: TranscriptEntry[], running: boolean): void {
    const shown = this.thread;
    this.replaying = true;
    this.thread = view;
    this.turn = null;
    try {
      for (const entry of transcript) {
        if (!entry || typeof entry !== 'object') continue;
        if (entry.kind === 'user') {
          if (this.turn) this.handleAgentEvent({ type: 'agent_event', threadId: view.id, event: { kind: 'turn_end', reason: 'interrupted' } });
          this.appendUserMessage(entry.text, Array.isArray(entry.attachments) ? entry.attachments : [], Array.isArray(entry.cards) ? entry.cards : []);
          this.startTurn(entry.text, entry.providerId ?? this.providerId);
          const turn = this.turn as TurnView | null;
          if (turn) {
            turn.restored = true;
            const at = entry.at ? Date.parse(entry.at) : NaN;
            if (Number.isFinite(at)) turn.startedAt = at;
          }
          continue;
        }
        if (!this.turn) continue;
        this.handleAgentEvent({ type: 'agent_event', threadId: view.id, event: entry });
      }
      if (this.turn && !running) {
        this.handleAgentEvent({ type: 'agent_event', threadId: view.id, event: { kind: 'turn_end', reason: 'interrupted' } });
      }
    } finally {
      this.replaying = false;
      if (!this.turn) this.thread = shown;
    }
  }

  private appendToLog(node: HTMLElement): void {
    const nearBottom = this.isNearBottom();
    this.thread.log.querySelector(':scope > .dg-empty')?.remove();
    this.thread.log.append(node);
    if (nearBottom) this.scrollToBottom();
  }

  private isNearBottom(): boolean {
    const s = this.scroller;
    return !s || s.scrollHeight - s.scrollTop - s.clientHeight < 96;
  }

  private scrollToBottom(): void {
    if (!this.scroller) return;
    // 빈 대화의 시작 화면은 위에서부터 읽는다 — 물음과 문서 칩이 가려지지 않게
    const empty = this.thread?.turns.length === 0 && !!this.thread.log.querySelector(':scope > .dg-empty');
    this.scroller.scrollTop = empty ? 0 : this.scroller.scrollHeight;
  }

  private announce(text: string): void {
    if (!this.live || this.replaying) return;
    this.live.textContent = '';
    requestAnimationFrame(() => { this.live.textContent = text; });
  }

  private addNotice(text: string, kind: 'info' | 'error' | 'limit'): void {
    if (!this.scroller) return;
    const node = el('div', `dg-notice dg-notice-${kind}`);
    node.setAttribute('role', kind === 'error' ? 'alert' : 'status');
    if (kind !== 'info') node.append(icon('alert', 13));
    node.append(el('span', '', text));
    this.placeInTurn(node);
  }

  /** 진행 중인 턴이 있으면 그 안(생각 중 줄 앞)에, 아니면 대화 끝에 */
  private placeInTurn(node: HTMLElement, turn: TurnView | null = this.turn): void {
    if (turn && !turn.done) {
      // 대화 끝을 보고 있었으면 새로 들어온 카드·알림이 보이게 따라 내려간다
      const follow = turn === this.turn && this.isNearBottom();
      turn.root.insertBefore(node, this.tail(turn));
      if (turn === this.turn) turn.text = null;
      if (follow) this.scrollToBottom();
    } else {
      this.appendToLog(node);
    }
  }

  /** 턴에 새 내용을 넣을 자리: 진행 줄 앞, 없으면 맨 끝 */
  private tail(turn: TurnView): HTMLElement | null {
    return turn.thinking;
  }

  /**
   * 오류 카드 — 무엇이(제목) + 왜(한 문장) + 다음 행동(단추). 코드는 "자세히"에만 (UI_AUDIT §3.12).
   */
  private buildCard(spec: {
    tone: 'warn' | 'bad';
    iconName: IconName;
    title: string;
    body?: string;
    code?: string;
    actions?: Array<{ label: string; primary?: boolean; run: () => void }>;
  }): HTMLElement {
    const card = el('div', 'dg-card');
    card.dataset.tone = spec.tone;
    card.setAttribute('role', spec.tone === 'bad' ? 'alert' : 'status');
    const title = el('div', 'dg-card-title');
    title.append(icon(spec.iconName, 14, 2), el('span', '', spec.title));
    card.append(title);
    if (spec.body) card.append(el('p', 'dg-card-sub', spec.body));
    if (spec.actions?.length) {
      const acts = el('div', 'dg-card-acts');
      for (const action of spec.actions) {
        acts.append(button(action.primary ? 'dg-btn dg-btn-primary' : 'dg-btn', action.label, action.run));
      }
      card.append(acts);
    }
    if (spec.code) {
      const details = el('details', '');
      details.append(el('summary', '', '자세히'), el('code', '', spec.code));
      card.append(details);
    }
    return card;
  }

  // ─── 연결 / provider / 로그인 ──────────────────────────

  private renderConnection(state: HubConnectionState, detail: string): void {
    if (!this.conn) return;
    const view = describeConnection(state, detail, this.desk, {
      isDesk: !!this.deps.isDesk,
      nextRetryAt: this.deps.hub.nextRetryAt,
    });
    if (this.connTimer) {
      clearInterval(this.connTimer);
      this.connTimer = null;
    }
    if (!view) {
      this.conn.hidden = true;
      this.conn.replaceChildren();
    } else {
      this.conn.hidden = false;
      this.conn.dataset.state = state;
      this.conn.dataset.tone = view.tone;
      if (view.tone === 'quiet') {
        this.conn.className = 'dg-conn';
        this.conn.replaceChildren(el('span', '', view.title));
      } else {
        this.conn.className = 'dg-conn dg-card';
        const title = el('div', 'dg-card-title');
        title.append(icon('alert', 14, 2), el('span', '', view.title));
        const parts: HTMLElement[] = [title];
        if (view.body) parts.push(el('p', 'dg-card-sub', view.body));
        let countdown: HTMLElement | null = null;
        if (view.retryAt) {
          countdown = el('p', 'dg-card-sub dg-countdown', countdownText(view.retryAt));
          parts.push(countdown);
        }
        const acts = el('div', 'dg-card-acts');
        if (view.canRetry) acts.append(button('dg-btn dg-btn-primary', '다시 시도', () => this.retryConnection()));
        if (view.canOpenLog) acts.append(button('dg-btn', '로그 열기', () => this.openLog(view.logPath)));
        if (view.help) {
          const help = view.help;
          acts.append(button('dg-btn dg-btn-quiet', help.label, () => { void this.deps.openExternal(help.url); }));
        }
        if (acts.childElementCount) parts.push(acts);
        if (view.raw && view.tone === 'bad') {
          const details = el('details', '');
          details.append(el('summary', '', '자세히'), el('code', '', userWords(view.raw)));
          parts.push(details);
        }
        this.conn.replaceChildren(...parts);
        if (countdown && view.retryAt > Date.now()) {
          const node = countdown;
          const at = view.retryAt;
          this.connTimer = setInterval(() => {
            node.textContent = countdownText(at);
            if (Date.now() >= at && this.connTimer) {
              clearInterval(this.connTimer);
              this.connTimer = null;
            }
          }, 1000);
        }
      }
    }
    if (state === 'open') {
      void this.refreshProviders();
      // 연결되면 지금 문서의 대화 목록을 받는다(문서가 먼저 열려 있었으면 그 문서의 최근 대화를 연다)
      void this.loadDocThreads(this.thread.turns.length === 0);
    }
    this.renderModelButton();
    if (state !== 'open' && this.busy) this.suspendTurn();
    else if (state === 'open' && this.suspendTimer !== null) this.resumeTurn();
    this.renderComposer();
    this.sheet?.render();
    this.refreshContext();
  }

  /**
   * 응답 도중 연결이 끊겼다 — 곧바로 끝내지 않고 잠깐 붙든다. hub 도 같은 화면이 돌아오길 기다리며
   * 그사이 일을 모아 두므로(hub.mjs detached), 제때 다시 붙으면 응답이 그대로 이어진다.
   */
  private suspendTurn(): void {
    if (this.suspendTimer !== null) return;
    if (this.turn) this.setActivity(this.turn, '연결이 끊겨 다시 연결하는 중');
    this.suspendTimer = setTimeout(() => this.dropSuspendedTurn(), RECONNECT_WAIT_MS);
  }

  /** 다시 붙었다 — hub 가 응답을 붙들고 있었으면(resumed) 이어 가고, 아니면(hub 가 다시 떴다) 끝낸다 */
  private resumeTurn(): void {
    if (this.suspendTimer !== null) clearTimeout(this.suspendTimer);
    this.suspendTimer = null;
    if (!this.busy) return;
    if (this.deps.hub.resumed) {
      if (this.turn) this.setActivity(this.turn, '이어서 작업하는 중');
      return;
    }
    this.dropSuspendedTurn();
  }

  private dropSuspendedTurn(): void {
    if (this.suspendTimer !== null) clearTimeout(this.suspendTimer);
    this.suspendTimer = null;
    if (!this.busy) return;
    this.addNotice('AI 서비스 연결이 끊겨 응답을 더 받지 못했습니다.', 'error');
    this.endTurn();
  }

  private openLog(logPath: string): void {
    const fallback = () => {
      if (logPath && navigator.clipboard?.writeText) {
        navigator.clipboard.writeText(logPath).then(
          () => this.addNotice(`로그를 열지 못해 파일 경로를 복사했습니다: ${logPath}`, 'info'),
          () => this.addNotice(`로그 파일: ${logPath}`, 'info'),
        );
      } else {
        this.addNotice('로그를 열지 못했습니다. 앱 로그 폴더의 hub.log 를 확인하세요.', 'error');
      }
    };
    if (!this.deps.openHubLog) {
      fallback();
      return;
    }
    this.deps.openHubLog().catch(fallback);
  }

  private async refreshProviders(): Promise<void> {
    try {
      this.setProviders(await this.deps.hub.queryProviders());
    } catch (error) {
      if (this.deps.hub.state !== 'open') return; // 연결 카드가 이미 말한다
      this.addNotice(`AI 계정 목록을 받지 못했습니다: ${userWords(error instanceof Error ? error.message : String(error))}`, 'error');
    }
  }

  private setProviders(list: ProviderInfo[]): void {
    this.providers = Array.isArray(list) ? list.map((p) => ({ ...p, models: Array.isArray(p.models) ? p.models : [] })) : [];
    this.refreshingModels.clear();
    const current = this.providers.find((p) => p.id === this.providerId);
    if (!current || (!current.available && this.providers.some((p) => p.available))) {
      const pick = this.providers.find((p) => p.available) ?? this.providers[0];
      if (pick && pick.id !== this.providerId) {
        this.providerId = pick.id;
        this.model = storeGet(`${STORE_MODEL_PREFIX}${pick.id}`) ?? '';
      }
    }
    this.normalizeModel();
    this.renderModelButton();
    if (this.openMenuKind === 'model') this.renderModelMenu();
    this.renderComposer();
    this.sheet?.render();
    this.refreshContext();
  }

  private currentProvider(): ProviderInfo | undefined {
    return this.providers.find((p) => p.id === this.providerId);
  }

  /** 저장된 선택을 현재 목록으로 검증: 저장값 → provider defaultModel → 첫 항목 */
  private normalizeModel(): void {
    const provider = this.currentProvider();
    if (!provider) return; // 목록을 받기 전 — 저장값을 그대로 둔다
    const models = provider.models;
    const has = (id: string | null | undefined): id is string => !!id && models.some((m) => m.id === id);
    if (has(this.model)) return;
    const stored = storeGet(`${STORE_MODEL_PREFIX}${provider.id}`);
    this.model = has(stored) ? stored : has(provider.defaultModel) ? provider.defaultModel : models[0]?.id ?? '';
  }

  private selectModel(providerId: string, modelId: string): void {
    this.providerId = providerId;
    this.model = modelId;
    storeSet(STORE_PROVIDER, providerId);
    storeSet(`${STORE_MODEL_PREFIX}${providerId}`, modelId);
    this.renderModelButton();
    this.renderComposer();
  }

  private requestModelRefresh(providerId: string): void {
    if (!this.deps.hub.refreshModels(providerId)) {
      this.addNotice('AI 서비스에 연결되어 있지 않습니다.', 'error');
      return;
    }
    this.refreshingModels.add(providerId);
    if (this.openMenuKind === 'model') this.renderModelMenu();
  }

  /** 버튼 글자: 고른 모델 이름. 목록 전에는 마지막으로 본 이름, 그것도 없으면 상태 안내. */
  private renderModelButton(): void {
    if (!this.modelText) return;
    const provider = this.currentProvider();
    const model = provider?.models.find((m) => m.id === this.model);
    let label: string;
    let full = '';
    const brand = brandOf(provider?.id);
    if (model && provider) {
      label = modelButtonLabel(provider, model, provider.models);
      full = modelDisplayName(model, provider.models);
      storeSet(STORE_MODEL_LABEL, label);
      // 로고가 있으면 "Claude · " 를 떼고 모델 이름만 — 계정은 로고가 말한다
      if (brand) label = label.replace(/^[^·]+·\s*/, '');
    } else if (provider) {
      label = provider.available ? '모델 고르기' : 'AI 계정 연결 필요';
    } else {
      label = storeGet(STORE_MODEL_LABEL) || (this.deps.hub.state === 'open' ? '모델 불러오는 중…' : '연결 대기 중');
    }
    this.modelText.textContent = label;
    this.modelBrand.replaceChildren(...(brand && provider ? [brandIcon(brand, 14)] : []));
    this.modelBrand.hidden = !(brand && provider);
    const title = provider ? (provider.available ? `${provider.label} · ${full || label}` : `${provider.label}: 연결되지 않음`) : label;
    this.modelBtn.title = title;
    this.modelBtn.setAttribute('aria-label', `모델: ${title}`);
    this.modelBtn.classList.toggle('dg-warn', !!provider && !provider.available);
  }

  /** 모델 메뉴: 쓸 수 있는 AI 계정의 모델 + 새로고침. 계정 연결·키·로그아웃은 설정 시트에서. */
  private renderModelMenu(): void {
    const parts: HTMLElement[] = [];
    const usable = this.providers.filter((p) => p.available);
    if (this.providers.length === 0) {
      parts.push(el('p', 'dg-menu-hint', this.deps.hub.state === 'open' ? '모델 목록을 받는 중…' : 'AI 서비스에 연결되면 모델을 고를 수 있습니다.'));
    } else if (usable.length === 0) {
      parts.push(el('p', 'dg-menu-hint', '사용할 수 있는 AI 계정이 없습니다. 설정에서 계정을 연결하세요.'));
    }
    for (const provider of usable) {
      const group = el('div', 'dg-menu-group');
      group.setAttribute('role', 'group');
      group.setAttribute('aria-label', provider.label);
      const heading = el('div', 'dg-menu-heading');
      const groupBrand = brandOf(provider.id);
      if (groupBrand) heading.append(brandIcon(groupBrand, 13));
      heading.append(el('span', '', provider.label));
      group.append(heading);
      for (const model of provider.models) {
        const on = provider.id === this.providerId && model.id === this.model;
        const item = button('dg-menu-item dg-model-item', '', () => {
          this.selectModel(provider.id, model.id);
          this.closeMenu(true);
        });
        item.setAttribute('role', 'menuitemradio');
        item.setAttribute('aria-checked', String(on));
        item.disabled = this.busy;
        const text = el('span', 'dg-model-item-text');
        const name = modelDisplayName(model, provider.models);
        text.append(el('span', 'dg-menu-label', name));
        let desc = model.description || (model.id !== name && model.id !== 'default' ? model.id : '');
        // 기본값 설명 첫머리("Opus 5.5 · …")는 이름과 겹친다 — 떼어 낸다
        const resolved = resolvedDefaultName(model, provider.models);
        if (resolved && desc.startsWith(resolved)) desc = desc.slice(resolved.length).replace(/^\s*·\s*/, '');
        if (desc) text.append(el('span', 'dg-menu-desc', desc));
        item.title = model.resolvedModel && model.resolvedModel !== model.id ? `${name} → ${model.resolvedModel}` : model.id;
        item.append(el('span', 'dg-menu-check', on ? '✓' : ''), text);
        group.append(item);
      }
      const refreshing = this.refreshingModels.has(provider.id);
      const foot = el('div', 'dg-models-foot');
      const note = modelsFreshnessNote(provider);
      if (note) {
        const noteEl = el('span', 'dg-models-note', note);
        if (provider.modelsError) noteEl.title = provider.modelsError;
        foot.append(noteEl);
      }
      const refresh = button('dg-models-refresh', refreshing ? '새로고침 중…' : '새로고침', () => this.requestModelRefresh(provider.id));
      refresh.setAttribute('role', 'menuitem');
      refresh.disabled = refreshing;
      refresh.setAttribute('aria-label', `${provider.label} 모델 목록 새로고침`);
      foot.append(refresh);
      group.append(foot);
      parts.push(group);
    }
    const manage = button('dg-menu-item dg-menu-minor', '', () => this.openSettings('accounts'));
    manage.setAttribute('role', 'menuitem');
    manage.append(icon('gear', 13), el('span', '', 'AI 계정 관리…'));
    const foot = el('div', usable.length ? 'dg-menu-foot' : '');
    foot.append(manage);
    parts.push(foot);
    this.modelMenu.replaceChildren(...parts);
  }

  private startLogin(providerId: string): void {
    if (!this.deps.hub.startLogin(providerId)) {
      this.addNotice('AI 서비스에 연결되어 있지 않아 로그인을 시작할 수 없습니다.', 'error');
      return;
    }
    this.loginPending = providerId;
  }

  private handleAuthUrl(message: HubMessage): void {
    const { url, providerId } = message as { url?: unknown; providerId?: unknown };
    if (typeof url !== 'string') return;
    this.loginPending = typeof providerId === 'string' ? providerId : this.loginPending;
    this.sheet?.render();
    this.deps.openExternal(url).catch((error) => {
      this.addNotice(`브라우저를 열지 못했습니다: ${error instanceof Error ? error.message : String(error)}`, 'error');
    });
  }

  /** 로그인 대기 중 — 계정 목록을 다시 받아 이미 쓸 수 있게 됐으면 대기를 끝낸다 */
  private async recheckPendingLogin(): Promise<void> {
    const providerId = this.loginPending;
    if (!providerId) return;
    await this.refreshProviders();
    if (this.loginPending !== providerId) return; // 그새 auth_done 이 왔다
    if (this.providers.find((p) => p.id === providerId)?.available) {
      this.loginPending = null;
      if (this.sheet?.isOpen) this.announce('로그인했습니다.');
      else this.addNotice('로그인했습니다.', 'info');
      this.sheet?.render();
    }
  }

  private handleAuthDone(message: HubMessage): void {
    const { ok, error } = message as { ok?: unknown; error?: unknown };
    this.loginPending = null;
    const text = ok === true ? '로그인했습니다.' : `로그인하지 못했습니다: ${errorText(error) || '알 수 없는 오류'}`;
    if (this.sheet?.isOpen) this.announce(text);
    else this.addNotice(text, ok === true ? 'info' : 'error');
    this.sheet?.render();
    // hub 가 새 providers 를 보내지만, 놓쳤을 때를 대비해 한 번 더 묻는다.
    void this.refreshProviders();
  }

  // ─── 입력 상자 ─────────────────────────────────────────

  private buildComposer(): HTMLElement {
    const wrap = el('div', 'dg-composer-wrap');
    const box = el('div', 'dg-composer');
    const label = el('label', 'dg-sr-only', '두글에게 요청');
    label.htmlFor = 'dg-msg';
    this.input = el('textarea', 'dg-input');
    this.input.id = 'dg-msg';
    this.input.rows = 2;
    this.renderPlaceholder();
    this.input.addEventListener('keydown', (event) => {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
        if (reviewStore.count > 0) {
          event.preventDefault();
          event.stopPropagation();
          this.decideAll('accept');
        }
        return;
      }
      if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault();
        if (!this.busy) this.submit();
      }
    });
    this.input.addEventListener('input', () => {
      this.autosize();
      this.renderComposer();
    });

    // 참고 파일: '+' 단추·끌어다 놓기·붙여 넣기로 올리면 칩으로 쌓이고, 보낼 때 함께 간다
    this.tray = createAttachTray({
      read: readAttachment,
      onChange: () => this.renderComposer(),
      notify: (text) => this.addNotice(text, 'info'),
    });
    if (this.root) this.offs.push(this.tray.bind(this.root, this.input), () => this.tray.dispose());

    const row = el('div', 'dg-composer-row');
    const attach = iconButton('dg-comp-btn dg-comp-square', 'plus', '참고 파일 붙이기', () => this.tray.pick());
    attach.title = '참고 파일 붙이기 — 한글·PDF·Word·Excel·PowerPoint·그림·글 (끌어다 놓아도 됩니다)';
    this.attachBtn = attach;

    this.modelBtn = button('dg-model-btn', '', () => this.toggleMenu('model', this.modelBtn));
    this.modelBtn.setAttribute('aria-haspopup', 'menu');
    this.modelBtn.setAttribute('aria-expanded', 'false');
    this.modelText = el('span', 'dg-model-text', '연결 대기 중');
    // 어느 AI 계정인지는 글자 대신 로고로 (renderModelButton)
    this.modelBrand = el('span', 'dg-model-brand');
    this.modelBrand.hidden = true;
    this.modelBtn.append(this.modelBrand, this.modelText, icon('chevronDown', 12, 2));

    this.modelMenu = el('div', 'dg-menu dg-model-menu');
    this.modelMenu.dataset.dgFloating = '';
    this.modelMenu.setAttribute('role', 'menu');
    this.modelMenu.setAttribute('aria-label', '모델 고르기');
    this.modelMenu.hidden = true;

    this.gearBtn = iconButton('dg-gear', 'gear', '설정 (AI 계정)', () => {
      if (this.sheet.isOpen) this.sheet.close();
      else this.openSettings();
    }, 16);
    this.gearBtn.setAttribute('aria-expanded', 'false');

    this.sendBtn = button('dg-send', '', () => (this.busy ? this.cancel() : this.submit()));

    row.append(attach, el('div', 'dg-grow'), this.modelBtn, this.gearBtn, this.sendBtn);
    // 붙인 카드 줄 — 파일 칩 줄 위
    this.cardRow = el('div', 'dg-attach-row dg-card-row');
    this.cardRow.setAttribute('role', 'list');
    this.cardRow.setAttribute('aria-label', '붙인 카드');
    this.cardRow.hidden = true;
    this.threadCardRow = el('div', 'dg-thread-cards');
    this.threadCardRow.hidden = true;
    box.append(label, this.threadCardRow, this.cardRow, this.tray.root, this.input, row);
    wrap.append(this.modelMenu, box);

    // 서랍에서 카드를 끌어 입력 상자에 놓으면 대화에 붙는다
    let depth = 0;
    wrap.addEventListener('dragenter', (event) => {
      if (!isCardDrag(event)) return;
      depth++;
      box.classList.add('dg-card-over');
    });
    wrap.addEventListener('dragleave', (event) => {
      if (!isCardDrag(event)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) box.classList.remove('dg-card-over');
    });
    wrap.addEventListener('dragover', (event) => {
      if (!isCardDrag(event)) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
    });
    wrap.addEventListener('drop', (event) => {
      if (!isCardDrag(event)) return;
      event.preventDefault();
      event.stopPropagation();
      depth = 0;
      box.classList.remove('dg-card-over');
      const id = event.dataTransfer?.getData(CARD_DRAG_TYPE) ?? '';
      const card = this.shelf.find(id) ?? (currentDraggedCard()?.id === id ? currentDraggedCard() : null);
      if (card) this.attachCard(card);
    });
    return wrap;
  }

  /** 새 대화면 무엇을 적을지, 이어지는 대화면 이어서 요청하라고 알린다 */
  private renderPlaceholder(): void {
    if (!this.input) return;
    this.input.placeholder = this.awaitingAnswer
      ? '답을 적어 주세요'
      : this.thread && this.thread.turns.length > 0 ? '이어서 요청하기' : '문서에서 바꿀 내용을 적어 주세요';
  }

  private autosize(): void {
    const input = this.input;
    input.style.height = 'auto';
    input.style.height = `${Math.min(input.scrollHeight, 180)}px`;
  }

  private renderComposer(): void {
    // 응답 중에는 카드를 뗄 수 없다 — 떼기 단추 상태도 함께
    this.renderThreadCards();
    if (!this.sendBtn) return;
    const provider = this.currentProvider();
    const ready = this.deps.hub.state === 'open' && !!provider?.available;
    if (this.busy) {
      this.sendBtn.replaceChildren(icon('stop', 14, 2.4));
      this.sendBtn.setAttribute('aria-label', '중지');
      this.sendBtn.title = '중지';
      this.sendBtn.disabled = false;
      this.sendBtn.classList.add('dg-send-stop');
    } else {
      this.sendBtn.replaceChildren(icon('send', 16, 2.2));
      this.sendBtn.setAttribute('aria-label', '보내기');
      this.sendBtn.title = ready ? '보내기 (Enter)' : this.deps.hub.state !== 'open' ? 'AI 서비스에 연결되어 있지 않습니다' : provider ? `${provider.label}: AI 계정을 연결하세요` : '모델을 고르세요';
      // 파일만 붙여 보내도 된다. 파일을 아직 읽는 중이면 기다린다
      const nothing = this.input.value.trim() === '' && this.tray.count === 0 && this.cardRefs.length === 0;
      this.sendBtn.disabled = !ready || nothing || this.tray.busy;
      if (ready && this.tray.busy) this.sendBtn.title = '붙인 파일을 읽는 중입니다';
      this.sendBtn.classList.remove('dg-send-stop');
    }
  }

  // ─── 보내기 / 턴 ───────────────────────────────────────

  /**
   * textOverride: 다시 시도·카드 채우기처럼 입력 상자를 거치지 않고 보내는 글.
   * withCards: 그 글과 함께 붙일 카드 (입력 상자로 보낼 때는 붙여 둔 카드를 쓴다)
   */
  private submit(textOverride?: string, withCards?: Card[]): void {
    // 다시 시도(textOverride)는 글만 다시 보낸다 — 붙였던 파일·카드는 이미 그 대화에 있다
    const files = textOverride === undefined ? this.tray.payloads() : [];
    const cards = textOverride === undefined ? [...this.cardRefs] : (withCards ?? []);
    const typed = (textOverride ?? this.input.value).trim();
    if ((!typed && files.length === 0 && cards.length === 0) || this.busy) return;
    if (textOverride === undefined && this.tray.busy) return;
    if (this.checkingOut) {
      this.addNotice('저장된 지점으로 되돌아가는 중입니다. 끝난 뒤 보내 주세요.', 'info');
      return;
    }
    if (files.length > 0 && this.tray.tooLarge) {
      this.addNotice('붙인 파일이 한 번에 보내기에는 너무 큽니다. 몇 개를 빼고 나눠서 보내 주세요.', 'error');
      return;
    }
    // 글 없이 파일만 보냈으면 이 한 줄이 요청이 된다 (hub 의 기본 글과 같다)
    const text = typed || (files.length > 0 ? FILES_ONLY_TEXT : CARDS_ONLY_TEXT);
    const provider = this.currentProvider();
    if (!provider?.available) {
      if (this.providers.some((p) => p.available)) {
        this.addNotice('사용할 수 있는 모델을 고르세요.', 'error');
        this.openMenu('model', this.modelBtn);
      } else {
        this.openSettings('accounts');
      }
      return;
    }
    const sent = this.deps.hub.sendChat({
      threadId: this.thread.id,
      providerId: provider.id,
      ...(this.model ? { model: this.model } : {}),
      text,
      mode: this.mode,
      context: this.deps.getContext(),
      doc: this.doc,
      ...(files.length > 0 ? { attachments: files as unknown as Array<Record<string, unknown>> } : {}),
      ...(cards.length > 0 ? { cards: cards.map((c) => c.id) } : {}),
    });
    if (!sent) {
      this.addNotice('AI 서비스에 연결되어 있지 않습니다.', 'error');
      return;
    }
    storeSet(STORE_ONBOARDED, '1');
    this.thread.doc = this.doc;
    for (const c of cards) {
      if (!this.thread.cards.some((t) => t.id === c.id)) this.thread.cards.push({ id: c.id, name: c.name, icon: c.icon, sensitive: c.fields.some((f) => f.sensitive) });
    }
    this.renderThreadCards();
    this.stick = true; // 새 요청을 보내면 다시 끝을 따라간다
    // 어떤 답이든 보내면 열려 있던 질문 카드는 답한 것이 된다
    this.closeAskCards(this.thread.id, text);
    if (textOverride === undefined) {
      this.input.value = '';
      this.autosize();
      this.tray.clear();
      this.cardRefs = [];
      this.renderCardRow();
    }
    if (this.thread.turns.length === 0) {
      this.thread.title = clipTitle(text);
      this.titleText.textContent = this.thread.title;
      this.titleBtn.setAttribute('aria-label', `대화: ${this.thread.title}`);
    }
    // 이전 턴의 "다시 시도" 는 마지막 턴에서만
    for (const t of this.thread.turns) t.actions?.querySelector('.dg-act-retry')?.setAttribute('hidden', '');
    this.appendUserMessage(text, files, cards.map((c) => ({ id: c.id, name: c.name, icon: c.icon })));
    this.scrollToBottom();
    this.startTurn(text, provider.id);
  }

  /** 사용자 말풍선 — 붙인 파일이 있으면 그 위에 파일 칩 줄 */
  private appendUserMessage(text: string, files: ReadonlyArray<SentAttachment>, cards: ReadonlyArray<SentCard> = []): void {
    if (cards.length > 0) this.appendToLog(sentCardChips(cards));
    if (files.length > 0) this.appendToLog(sentFileChips(files));
    const bubble = el('div', 'dg-user', text);
    bubble.classList.add('dg-keep-all');
    this.appendToLog(bubble);
  }

  private cancel(): void {
    if (!this.busy) return;
    this.deps.hub.cancelChat(this.thread.id);
    if (this.turn?.thinking) this.turn.thinking.textContent = '중지하는 중…';
  }

  private startTurn(userText: string, providerId = this.providerId): void {
    const root = el('div', 'dg-turn');
    // 진행 줄은 새 내용이 들어갈 자리 표시로만 쓴다 — 지금 하는 일은 진행 카드가 보인다
    const thinking = el('div', 'dg-thinking', '생각하는 중…');
    thinking.hidden = true;
    // 진행 카드는 요청을 보낸 즉시 — "생각하는 중" 에서도 시간이 흐르고 맥박이 뛰어 멈춘 것이 아님을 보인다
    const steps = this.buildSteps();
    root.append(steps.root, thinking);
    const turn: TurnView = {
      threadId: this.thread.id, root, userText, providerId,
      model: this.modelText?.textContent?.trim() ?? '',
      turnKey: `turn-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
      chip: null, chipText: null, toolList: null, tools: new Map(),
      text: null, prose: [], thinking, actions: null, changeIds: new Set(), steps, startedAt: Date.now(),
      activity: '생각하는 중', actionCards: new Set(), done: false,
    };
    this.turn = turn;
    this.thread.turns.push(turn);
    this.appendToLog(root);
    this.renderPlaceholder();
    this.busy = true;
    try { this.deps.onTurnStart?.(turn.threadId); } catch (error) { console.error('[doogle] onTurnStart 실패', error); }
    // 문서 갈래: 지금 지점을 이 턴의 부모로 잡는다(기록에서 다시 그리는 턴은 빼고)
    if (!this.replaying) {
      try { this.deps.history?.beginTurn(turn.threadId, turn.turnKey, clipTitle(userText) || '요청'); } catch (error) { console.error('[doogle] 지점을 잡지 못했습니다', error); }
    }
    reviewStore.setBusy(true);
    this.announce('응답을 작성하는 중');
    this.renderComposer();
    this.renderSteps(turn);
    this.startClock();
  }

  private endTurn(): void {
    const turn = this.turn;
    const follow = this.isNearBottom();
    if (turn) {
      this.closeTextBlock();
      turn.thinking?.remove();
      turn.thinking = null;
      turn.done = true;
      turn.endedAt = Date.now();
      if (!turn.restored) {
        try { this.deps.history?.endTurn(turn.turnKey); } catch (error) { console.error('[doogle] 지점을 남기지 못했습니다', error); }
      }
      let unresolved = 0;
      for (const entry of turn.tools.values()) {
        entry.endedAt ??= turn.endedAt;
        if (entry.li.dataset.state === 'running') entry.li.dataset.state = 'done';
        // 끝까지 다시 해내지 못한 실패만 오류로 남긴다
        if (entry.li.dataset.state === 'failed') {
          entry.li.dataset.state = 'error';
          unresolved++;
        }
      }
      this.updateChip(turn);
      if (unresolved > 0 && turn.chip && turn.toolList) {
        turn.chip.setAttribute('aria-expanded', 'true');
        turn.toolList.hidden = false;
      }
      turn.actions = this.buildActions(turn);
      turn.root.append(turn.actions);
      if (turn.tools.size === 0 && turn.steps) {
        // 도구 없이 답만 한 턴 — 끝나면 진행 카드는 거둔다(답이 곧 결과다)
        turn.steps.root.remove();
        turn.steps = null;
      }
      this.renderSteps(turn);
    }
    this.stopClock();
    if (this.suspendTimer !== null) clearTimeout(this.suspendTimer);
    this.suspendTimer = null;
    this.turn = null;
    this.busy = false;
    reviewStore.setBusy(false);
    this.renderComposer();
    this.renderAskCards();
    // 턴 끝에 붙는 것(동작 줄·검토 목록·펼친 실패 사유)까지 보이게 한다
    if (follow) requestAnimationFrame(() => this.scrollToBottom());
    const count = reviewStore.count;
    this.announce(count > 0 ? `응답 완료. 검토할 변경 ${count}건` : '응답 완료');
    if (this.newThreadDeferred) {
      this.newThreadDeferred = false;
      if (!this.replaying) this.newThread();
    }
    if (turn && count > 0 && !this.replaying) {
      const first = reviewStore.rows().find((r) => turn.changeIds.has(r.id)) ?? reviewStore.rows()[0];
      if (first) reviewStore.focus(first.id, true);
    }
    // 응답 중에 다른 문서로 바뀌었으면 이제 그 문서의 대화로 옮긴다
    if (this.docChangeDeferred && !this.replaying) {
      const next = this.currentDoc();
      if (sameDoc(next, this.doc)) this.docChangeDeferred = false;
      else requestAnimationFrame(() => this.applyDocument(next));
    }
  }

  private ensureTurn(): TurnView {
    if (!this.turn) this.startTurn('');
    return this.turn!;
  }

  private flushText(final = false): void {
    const turn = this.turn;
    if (!turn?.text) return;
    renderMarkdown(turn.text.node, turn.text.raw);
    if (final) turn.text.node.classList.remove('dg-streaming');
  }

  private scheduleTextRender(): void {
    if (this.renderFrame) return;
    this.renderFrame = requestAnimationFrame(() => {
      this.renderFrame = 0;
      const near = this.isNearBottom();
      this.flushText();
      if (near) this.scrollToBottom();
    });
  }

  private closeTextBlock(): void {
    const turn = this.turn;
    if (!turn?.text) return;
    this.flushText(true);
    turn.prose.push(turn.text.raw);
    turn.text = null;
  }

  private handleAgentEvent(message: HubMessage): void {
    const { threadId, event } = message as { threadId?: string; event?: AgentEvent };
    if (!event || threadId !== this.thread.id) return;
    switch (event.kind) {
      case 'status': {
        const turn = this.ensureTurn();
        if (turn.thinking && event.text) turn.thinking.textContent = event.text;
        if (event.text) this.setActivity(turn, event.text.replace(/…$/, ''));
        break;
      }
      case 'text_delta': {
        const turn = this.ensureTurn();
        if (!turn.text) {
          const node = el('div', 'dg-prose dg-keep-all dg-streaming');
          turn.root.append(node);
          turn.text = { node, raw: '' };
          this.setActivity(turn, '답변 쓰는 중');
        }
        turn.text.raw += event.text;
        if (turn.thinking) {
          turn.thinking.remove();
          turn.thinking = null;
        }
        this.scheduleTextRender();
        break;
      }
      case 'text_done': {
        this.closeTextBlock();
        break;
      }
      case 'tool_use': {
        const turn = this.ensureTurn();
        this.closeTextBlock();
        const view = describeToolCall(event.name, event.args);
        this.addTool(turn, event.callId, view);
        if (!turn.thinking) {
          turn.thinking = el('div', 'dg-thinking');
          turn.root.append(turn.thinking);
        }
        // 진행 줄에 지금 하는 일을 적는다 — "문서 구조 읽는 중…", "6곳 글자 서식 바꾸는 중…".
        // 진행 카드가 같은 말을 보이므로 줄은 숨겨 둔다(새 내용이 들어갈 자리 표시로만 쓴다).
        turn.thinking.textContent = `${progressText(view)}…`;
        turn.thinking.hidden = true;
        this.setActivity(turn, progressText(view));
        this.announce(progressText(view));
        break;
      }
      case 'tool_result': {
        const turn = this.turn;
        const entry = turn?.tools.get(event.callId);
        if (turn && entry) {
          // 실패는 일단 "넘어간 실패"로 둔다 — 에이전트가 스스로 다시 해내는 일이 많다.
          // 턴이 끝날 때까지 같은 종류의 일을 해내지 못한 것만 오류로 올린다(endTurn).
          entry.li.dataset.state = event.ok ? 'done' : 'failed';
          entry.endedAt = Date.now();
          // hub 요약은 "CODE: 사유" — 다시 해도 같은 결과인 실패(NOT_AVAILABLE)는 다시 시도를 권하지 않는다
          if (!event.ok) entry.li.dataset.code = /^([A-Z_]+):/.exec(event.summary ?? '')?.[1] ?? '';
          const status = entry.li.querySelector('.dg-tool-status');
          if (status) status.setAttribute('aria-label', event.ok ? '완료' : '실패');
          if (event.ok) {
            this.markRecovered(turn, entry);
          } else {
            this.showToolFailure(turn, entry, event.summary);
          }
          this.updateChip(turn);
        }
        if (turn?.thinking) turn.thinking.textContent = '생각하는 중…';
        if (turn) this.setActivity(turn, '생각하는 중');
        break;
      }
      case 'usage': {
        const parts = [
          event.inputTokens !== undefined ? `입력 ${event.inputTokens.toLocaleString()}` : '',
          event.outputTokens !== undefined ? `출력 ${event.outputTokens.toLocaleString()}` : '',
        ].filter(Boolean);
        if (parts.length && this.turn) this.turn.root.dataset.usage = `토큰 ${parts.join(' · ')}`;
        break;
      }
      case 'limit': {
        this.addLimitCard(this.turn, event.message, event.resetAt);
        break;
      }
      case 'error': {
        this.addErrorCard(this.turn, event.code, event.message);
        break;
      }
      case 'turn_end': {
        const ending = this.turn;
        if (event.reason === 'cancelled') {
          if (ending) ending.root.dataset.cancelled = '1';
          this.addNotice('중지했습니다.', 'info');
        } else if (event.reason === 'interrupted') {
          if (ending) ending.root.dataset.interrupted = '1';
          this.addNotice('화면을 다시 불러오면서 이 응답은 중단됐습니다. 이어서 하려면 다시 요청하세요.', 'info');
        }
        this.endTurn();
        // 저장된 기록이면 실제로 끝난 시각으로 걸린 시간을 다시 쓴다
        const at = event.at ? Date.parse(event.at) : NaN;
        if (ending && Number.isFinite(at)) {
          ending.endedAt = at;
          this.renderSteps(ending);
        }
        break;
      }
      default:
        break;
    }
  }

  // ─── 한도·오류 카드 (UI_AUDIT §3.12) ───────────────────

  private addLimitCard(turn: TurnView | null, message: string, resetAt: string | number | undefined): void {
    const providerId = turn?.providerId ?? this.providerId;
    const provider = this.providers.find((p) => p.id === providerId);
    const reset = parseResetAt(resetAt);
    const body = reset
      ? `${formatResetAt(resetAt)}에 다시 쓸 수 있습니다 (${relativeUntil(reset)}).`
      : '한도가 다시 채워지면 이어서 쓸 수 있습니다.';
    const actions: Array<{ label: string; primary?: boolean; run: () => void }> = [];
    const userText = turn?.userText ?? '';
    if (userText) {
      const others = this.providers.filter((p) => p.available && p.id !== providerId).slice(0, 2);
      others.forEach((other, index) => {
        actions.push({ label: `${other.label}로 보내기`, primary: index === 0, run: () => this.resendWith(other.id, userText) });
      });
    }
    if (!this.providers.some((p) => p.available && (p.id === 'anthropic-api' || p.id === 'openai-api'))) {
      actions.push({ label: 'API 키 추가', run: () => this.openSettings('api') });
    }
    const title = message?.trim() || `${provider?.label ?? 'AI 계정'} 사용 한도를 다 썼습니다`;
    this.placeInTurn(this.buildCard({ tone: 'warn', iconName: 'clock', title, body, actions }), turn);
  }

  private addErrorCard(turn: TurnView | null, code: string, message: string): void {
    const actions: Array<{ label: string; primary?: boolean; run: () => void }> = [];
    if (turn?.userText) actions.push({ label: '다시 시도', run: () => this.retry(turn) });
    this.placeInTurn(this.buildCard({
      tone: 'bad',
      iconName: 'alert',
      title: '요청을 끝내지 못했습니다',
      body: message ? userWords(message) : '잠시 뒤 다시 시도하세요.',
      ...(code ? { code } : {}),
      actions,
    }), turn);
  }

  /** 한도 카드: 같은 요청을 다른 AI 계정으로 다시 보낸다 */
  private resendWith(providerId: string, text: string): void {
    if (this.busy) {
      this.announce('응답이 끝난 뒤 다시 누르세요');
      return;
    }
    const provider = this.providers.find((p) => p.id === providerId && p.available);
    if (!provider) return;
    const stored = storeGet(`${STORE_MODEL_PREFIX}${provider.id}`);
    const model = provider.models.some((m) => m.id === stored)
      ? stored!
      : provider.defaultModel && provider.models.some((m) => m.id === provider.defaultModel)
        ? provider.defaultModel
        : provider.models[0]?.id ?? '';
    this.selectModel(provider.id, model);
    this.submit(text);
  }

  // ─── 도구 칩 ───────────────────────────────────────────

  /**
   * 도구 실패 — 영어 원문(에이전트에게 주는 안내)은 접어 두고 한국어 한 줄만 보인다.
   * 사용자가 손써야 풀리는 실패(문서 없음·편집기 멈춤·다른 대화의 검토 대기)만 강조 카드로 올린다.
   */
  private showToolFailure(turn: TurnView, entry: ToolEntry, summary: string | undefined): void {
    const failure = formatToolFailure(summary);
    const byItem = entry.items ? parseBatchFailures(summary) : new Map<number, { code: string; text: string; raw: string }>();
    const reason = el('span', 'dg-tool-reason', byItem.size > 0
      ? `${entry.items!.length}곳 중 ${byItem.size}곳을 끝내지 못해 하나도 적용하지 않았습니다.`
      : failure.text);
    entry.reason = reason;
    // 사유 줄은 하위 항목 목록보다 위에 둔다
    const list = entry.li.querySelector('.dg-tool-items');
    if (list) list.before(reason); else entry.li.append(reason);
    for (const [index, item] of byItem) {
      const row = entry.items?.[index];
      if (!row) continue;
      row.dataset.state = 'failed';
      const why = el('span', 'dg-tool-reason', item.text);
      why.title = item.raw;
      row.append(why);
    }
    if (failure.raw) {
      const details = el('details', 'dg-tool-raw');
      details.append(el('summary', '', '자세히'), el('code', '', failure.raw.length > 700 ? `${failure.raw.slice(0, 700)}…` : failure.raw));
      entry.li.append(details);
    }
    const codes = new Set<string>([failure.code ?? '', ...[...byItem.values()].map((item) => item.code)]);
    for (const code of codes) if (needsUserAction(code)) this.addActionCard(turn, code);
  }

  /** 같은 종류의 일이 뒤에서 성공했다 — 앞서 넘어간 실패에 "다시 시도함" 을 붙인다 */
  private markRecovered(turn: TurnView, done: ToolEntry): void {
    for (const entry of turn.tools.values()) {
      if (entry === done || entry.li.dataset.state !== 'failed' || entry.view.category !== done.view.category) continue;
      entry.li.dataset.state = 'retried';
      if (entry.reason && !entry.reason.dataset.retried) {
        entry.reason.dataset.retried = '1';
        entry.reason.textContent = `${(entry.reason.textContent ?? '').replace(/[.。]\s*$/, '')} · 다시 시도함`;
      }
      entry.li.querySelector('.dg-tool-status')?.setAttribute('aria-label', '다시 시도함');
    }
  }

  /** 사용자가 손써야 하는 실패 — 무엇을 하면 되는지 단추로 준다 (코드별 한 번) */
  private addActionCard(turn: TurnView, code: string): void {
    if (turn.actionCards.has(code)) return;
    turn.actionCards.add(code);
    const spec: { title: string; body: string; actions: Array<{ label: string; primary?: boolean; run: () => void }> } = (() => {
      switch (code) {
        case 'NO_DOCUMENT':
          return {
            title: '열린 문서가 없습니다',
            body: '문서를 열면 이어서 요청할 수 있습니다.',
            actions: this.deps.openDocument ? [{ label: '문서 열기…', primary: true, run: () => this.deps.openDocument?.() }] : [],
          };
        case 'DOCUMENT_WRITER_BUSY':
          return {
            title: '다른 대화가 이 문서를 고치는 중입니다',
            body: '그 대화가 끝난 뒤 다시 요청하세요.',
            actions: [],
          };
        case 'STAGING_BASELINE_LOST':
          return {
            title: '변경을 되돌릴 기준을 잃었습니다',
            body: '되돌리려면 실행 취소(Ctrl+Z)를 쓰세요.',
            actions: [],
          };
        default:
          return {
            title: '편집기가 편집을 멈췄습니다',
            body: '실행 취소(Ctrl+Z)하거나 문서를 다시 연 뒤 다시 요청하세요.',
            actions: [],
          };
      }
    })();
    this.placeInTurn(this.buildCard({ tone: 'warn', iconName: 'alert', ...spec }), turn);
  }

  private addTool(turn: TurnView, callId: string, view: ToolCallView): void {
    const { label, summary, items } = view;
    if (!turn.chip) {
      const chip = button('dg-tools-chip', '', () => {
        const open = chip.getAttribute('aria-expanded') !== 'true';
        chip.setAttribute('aria-expanded', String(open));
        if (turn.toolList) turn.toolList.hidden = !open;
      });
      chip.setAttribute('aria-expanded', 'false');
      const text = el('span', 'dg-tools-text');
      const chev = icon('chevronRight', 12, 2);
      chev.classList.add('dg-tools-chev');
      chip.append(icon('tool', 14, 2), text, chev);
      const list = el('ul', 'dg-tools-list');
      list.hidden = true;
      list.id = `dg-tools-${Math.random().toString(36).slice(2, 9)}`;
      chip.setAttribute('aria-controls', list.id);
      turn.chip = chip;
      turn.chipText = text;
      turn.toolList = list;
      // 도구 기록(칩·목록)은 화면에 두지 않는다 — 진행 카드의 단계 줄("N개 끝내지 못함")과
      // 손써야 하는 실패 카드로 충분하다. 상태 계산용으로만 들고 있는다.
    }
    const li = el('li', 'dg-tool');
    li.dataset.state = 'running';
    const status = el('span', 'dg-tool-status');
    status.setAttribute('role', 'img');
    status.setAttribute('aria-label', '진행 중');
    li.append(status, el('span', 'dg-tool-label', label));
    if (summary) li.append(el('span', 'dg-tool-summary', summary));
    // 묶음 편집은 무엇을 바꾸려는지 항목마다 한 줄씩 보인다
    let itemRows: HTMLLIElement[] | undefined;
    if (items && items.length > 0) {
      const ol = el('ol', 'dg-tool-items');
      itemRows = items.map((item) => {
        const row = el('li', 'dg-tool-item');
        row.append(el('span', 'dg-tool-label', item.label));
        if (item.summary) row.append(el('span', 'dg-tool-summary', item.summary));
        ol.append(row);
        return row;
      });
      li.append(ol);
    }
    turn.toolList!.append(li);
    turn.tools.set(callId, { li, label, view, startedAt: Date.now(), ...(itemRows ? { items: itemRows } : {}) });
    this.updateChip(turn);
  }

  private updateChip(turn: TurnView): void {
    if (!turn.chipText) return;
    const entries = [...turn.tools.values()];
    const labels = [...new Set(entries.map((e) => e.label))];
    const shown = labels.slice(0, 3).join(', ') + (labels.length > 3 ? ` 외 ${labels.length - 3}개` : '');
    const running = entries.some((e) => e.li.dataset.state === 'running');
    // 다시 해낸 실패(retried)는 세지 않는다 — 끝내 못 한 것만 알린다
    const failed = entries.filter((e) => e.li.dataset.state === 'error').length;
    turn.chipText.textContent = `도구 ${entries.length}개 사용 · ${shown}${failed ? ` · ${failed}개 끝내지 못함` : ''}`;
    turn.chip!.dataset.state = running ? 'running' : failed ? 'error' : 'done';
    turn.chip!.title = failed ? `${failed}개를 끝내지 못했습니다` : '';
    this.renderSteps(turn);
  }

  // ─── 진행 카드 (단계 체크리스트) ─────────────────────────

  private buildSteps(): StepsView {
    const root = el('section', 'dg-progress dg-run');
    root.setAttribute('aria-label', '진행 상황');
    const head = el('div', 'dg-progress-head dg-run-head');
    // 상태 자리에는 체크·돌림표 대신 이 턴을 맡은 AI 의 로고 — 일하는 동안 돌고, 끝나면 멈춘다
    const status = el('span', 'dg-run-logo');
    status.setAttribute('aria-hidden', 'true');
    const glyph = el('span', 'dg-run-glyph');
    glyph.setAttribute('aria-hidden', 'true');
    const title = el('span', 'dg-progress-title dg-run-title');
    const time = el('span', 'dg-progress-time dg-tnum');
    head.append(status, glyph, title, time);
    const meta = el('div', 'dg-run-meta');
    const model = el('span', 'dg-run-model');
    const count = el('span', 'dg-run-count dg-tnum');
    meta.append(model, count);
    const bar = el('div', 'dg-run-bar');
    bar.setAttribute('aria-hidden', 'true');
    const list = el('ol', 'dg-progress-list dg-run-list');
    const now = el('li', 'dg-pstep dg-pstep--now');
    now.dataset.state = 'running';
    const nowGlyph = el('span', 'dg-pstep-glyph');
    now.append(nowGlyph, el('span', 'dg-pstep-label'));
    list.append(now);
    const foot = el('div', 'dg-run-foot');
    const stop = button('dg-run-btn', '', () => this.cancel());
    stop.append(icon('stop', 13, 2), el('span', '', '중지'));
    stop.title = '응답 중지';
    const commit = el('div', 'dg-run-commit');
    commit.hidden = true;
    foot.append(stop, commit);
    // 머리 한 줄(알약)로 나타났다가 아래 몸통이 펼쳐진다 — 몸통은 0fr → 1fr 칸 안에 둔다
    const body = el('div', 'dg-run-body');
    const inner = el('div', 'dg-run-inner');
    inner.append(meta, bar, list, foot);
    body.append(inner);
    root.append(head, body);
    if (!this.replaying) root.classList.add('dg-run--enter');
    return { root, status, glyph, title, time, model, count, bar, list, rows: new Map(), now, foot, stop, commit };
  }

  /** 지금 하는 일 — 진행 카드의 진행 중 단계 옆에 보인다 */
  private setActivity(turn: TurnView, text: string): void {
    turn.activity = text;
    this.renderSteps(turn);
  }

  private startClock(): void {
    this.stopClock();
    this.clock = setInterval(() => {
      const turn = this.turn;
      if (turn?.steps && !turn.done) turn.steps.time.textContent = elapsed(Date.now() - turn.startedAt);
    }, 1000);
  }

  private stopClock(): void {
    if (this.clock) clearInterval(this.clock);
    this.clock = null;
  }

  /**
   * 실행 카드를 다시 그린다. 단계는 도구 종류(살펴보기·고치기·확인)가 최근에 쓰인 순서대로 쌓이고,
   * 단계마다 아이콘 · 이름 · 고친 곳 수 · 걸린 시간을 보인다. 머리는 지금 하는 일과 흐르는 시간,
   * 그 아래 모델 이름 · 도구 횟수와 단계 칸 막대. 끝나면 머리가 "완료 · N곳 고침" 으로 바뀌고
   * 바닥에 이 턴이 남긴 지점(갈래 · 지점 번호 · "이 상태로")이 붙는다.
   */
  private renderSteps(turn: TurnView): void {
    const steps = turn.steps;
    if (!steps) return;
    const entries = [...turn.tools.values()];
    // 단계는 처음 나온 순서대로 쌓고 자리를 옮기지 않는다 — 줄이 위아래로 뛰지 않게(참고 시안과 같다)
    const order: ToolCategory[] = [];
    for (const e of entries) if (!order.includes(e.view.category)) order.push(e.view.category);
    const anyRunning = entries.some((e) => e.li.dataset.state === 'running');
    const failedAll = entries.filter((e) => e.li.dataset.state === 'error').length;
    const nowMs = Date.now();
    let currentCat: ToolCategory | null = null;
    let spotsAll = 0;
    for (const cat of order) {
      let row = steps.rows.get(cat);
      if (!row) {
        row = el('li', 'dg-pstep');
        const glyph = el('span', 'dg-pstep-glyph');
        glyph.append(icon(STEP_ICON[cat], 15, 1.8));
        row.append(glyph, el('span', 'dg-pstep-label', STEP_LABEL[cat]), el('span', 'dg-pstep-note'), el('span', 'dg-pstep-dur dg-tnum'));
        if (!this.replaying && !turn.done) {
          row.classList.add('dg-pstep--enter');
          // 다시 붙일 때 애니메이션이 처음부터 돌지 않게 끝나면 뗀다
          row.addEventListener('animationend', () => row!.classList.remove('dg-pstep--enter'), { once: true });
        }
        steps.rows.set(cat, row);
      }
      // 새 줄만 "지금" 줄 앞에 붙인다 — 이미 있는 줄은 움직이지 않는다
      if (!row.isConnected) steps.list.insertBefore(row, steps.now);
      const mine = entries.filter((e) => e.view.category === cat);
      const failed = mine.filter((e) => e.li.dataset.state === 'error').length;
      // 도구가 실제로 도는 단계만 진행 중 — 생각·답변 쓰기는 아래 "지금" 줄이 맡는다
      const current = !turn.done && mine.some((e) => e.li.dataset.state === 'running');
      if (current) currentCat = cat;
      row.dataset.state = current ? 'running' : failed > 0 ? 'error' : 'done';
      const note = row.querySelector('.dg-pstep-note')!;
      const spots = cat === 'edit' ? mine.filter((e) => e.li.dataset.state === 'done').reduce((n, e) => n + editSpots(e.view), 0) : 0;
      spotsAll += spots;
      if (current) note.textContent = turn.activity;
      else if (failed > 0) note.textContent = `${failed}개 끝내지 못함`;
      else if (spots > 0) note.textContent = `${spots}곳`;
      else note.textContent = mine.length > 1 ? `${mine.length}회` : '';
      const ms = mine.reduce((n, e) => n + Math.max(0, (e.endedAt ?? nowMs) - e.startedAt), 0);
      row.querySelector('.dg-pstep-dur')!.textContent = current ? `${Math.floor(ms / 1000)}초` : stepDuration(ms);
    }
    // "지금" 줄 — 도구가 돌지 않는 동안 무엇을 하는지(생각하는 중·답변 쓰는 중). 끝나면 숨긴다
    steps.now.hidden = turn.done || anyRunning;
    if (steps.list.lastElementChild !== steps.now) steps.list.appendChild(steps.now);
    steps.now.querySelector('.dg-pstep-label')!.textContent = turn.activity;
    steps.list.hidden = turn.done && order.length === 0;
    const cancelled = turn.done && turn.root.dataset.cancelled === '1';
    const interrupted = turn.done && turn.root.dataset.interrupted === '1';
    steps.root.dataset.state = !turn.done ? 'running' : cancelled || interrupted ? 'stopped' : failedAll > 0 ? 'error' : 'done';
    const brand = brandOf(turn.providerId);
    if (steps.status.dataset.brand !== (brand ?? 'none')) {
      steps.status.dataset.brand = brand ?? 'none';
      steps.status.replaceChildren(...(brand ? [brandIcon(brand, 16)] : []));
      steps.status.hidden = !brand;
    }

    // 머리 — 일하는 동안은 지금 하는 일, 끝나면 결과 한 줄
    // 끝나면 머리는 짧게("완료") — 걸린 시간은 오른쪽에 회색으로
    const doneText = interrupted ? '중단됨' : cancelled ? '중지함' : failedAll > 0 ? `끝냄 · ${failedAll}개 못 함` : '완료';
    const titleText = !turn.done ? (turn.activity || '작업 중') : doneText;
    if (steps.title.textContent !== titleText) {
      const had = steps.title.textContent !== '';
      steps.title.textContent = titleText;
      if (had && !this.replaying) swapIn(steps.title);
    }
    steps.glyph.replaceChildren(...(currentCat ? [icon(STEP_ICON[currentCat], 15, 1.8)] : []));
    steps.glyph.hidden = turn.done || !currentCat;
    const spent = (turn.done && turn.endedAt ? turn.endedAt : nowMs) - turn.startedAt;
    steps.time.textContent = turn.done ? spokenDuration(spent) : elapsed(spent);

    // 모델 · 도구 횟수
    steps.model.textContent = turn.model;
    const stepCount = Math.max(order.length, turn.done ? 0 : 1);
    steps.count.textContent = !turn.done ? `단계 ${stepCount}` : order.length > 0 ? `${order.length}단계 · 도구 ${entries.length}회` : '';

    // 단계 칸 막대 — 끝난 단계는 채운 칸, 지금 단계는 흐르는 칸, 못 끝낸 단계는 빨간 칸
    const segs: string[] = order.map((cat) => steps.rows.get(cat)!.dataset.state ?? 'done');
    if (!turn.done && !anyRunning) segs.push('running');
    if (segs.length === 0) segs.push(turn.done ? 'done' : 'running');
    while (steps.bar.childElementCount > segs.length) steps.bar.lastElementChild!.remove();
    while (steps.bar.childElementCount < segs.length) steps.bar.append(el('span', 'dg-run-seg'));
    segs.forEach((state, i) => { (steps.bar.children[i] as HTMLElement).dataset.state = state; });

    this.renderRunFoot(turn);
  }

  /**
   * 실행 카드 바닥. 일하는 동안은 "중지", 끝나면 이 턴이 남긴 지점 — 갈래 이름(누르면 문서 갈래가 열린다) ·
   * 지점 번호 · "이 상태로"(지금 그 지점이면 "지금 여기"). 문서를 바꾸지 않은 턴은 바닥이 없다.
   */
  private renderRunFoot(turn: TurnView): void {
    const steps = turn.steps;
    if (!steps) return;
    steps.stop.hidden = turn.done;
    steps.stop.disabled = this.turn !== turn;
    const history = this.deps.history;
    let node: CheckpointNode | null = null;
    try { node = turn.done && history ? history.turnNode(turn.turnKey) : null; } catch { node = null; }
    if (!node || !history) {
      steps.commit.hidden = true;
      steps.commit.replaceChildren();
    } else {
      const nodes = history.nodes();
      const lane = laneOfNode(nodes, node.id);
      const here = history.head() === node.id && !history.dirty();
      const id = node.id;
      const chip = button('dg-run-branch', '', () => this.openBranches(id));
      chip.append(
        icon('branch', 13, 2),
        el('span', `dg-run-lane dg-lane-${lane % 6}`, branchName(lane)),
        el('span', 'dg-run-branch-sep', '·'),
        el('span', 'dg-tnum', `지점 ${checkpointNumber(nodes, id)}`),
      );
      chip.title = '문서 갈래에서 보기';
      let tail: HTMLElement;
      if (node.lost) {
        tail = el('span', 'dg-run-note', '되돌릴 수 없음');
        tail.title = '너무 오래된 지점이라 스냅샷이 남아 있지 않습니다. 실행 취소(Ctrl+Z)를 쓰세요.';
      } else if (here) {
        tail = el('span', 'dg-run-here');
        const dot = el('span', `dg-run-dot dg-lane-${lane % 6}`);
        dot.setAttribute('aria-hidden', 'true');
        tail.append(dot, el('span', '', '지금 여기'));
      } else {
        const go = button('dg-run-go', '', () => this.checkoutTo(id));
        go.append(el('span', '', '이 상태로'), icon('undo', 13, 2));
        go.title = '문서를 이 요청이 끝난 상태로 되돌립니다 (실행 취소로 다시 돌아올 수 있습니다)';
        go.disabled = this.busy;
        tail = go;
      }
      steps.commit.replaceChildren(chip, el('div', 'dg-grow'), tail);
      steps.commit.hidden = false;
    }
    steps.foot.hidden = turn.done && steps.commit.hidden;
  }

  private renderTurnSummaries(): void {
    for (const view of this.threads?.values() ?? []) {
      for (const t of view.turns) {
        this.renderRunFoot(t);
        if (t.done) this.renderTurnActions(t);
      }
    }
  }

  // ─── 문서 갈래 ─────────────────────────────────────────

  private toggleBranches(): void {
    if (this.branches.isOpen) this.closeBranches(true);
    else this.openBranches();
  }

  private openBranches(focusId?: string): void {
    this.closeMenu(false);
    this.branches.open(focusId);
    this.branchBtn.setAttribute('aria-expanded', 'true');
  }

  private closeBranches(restoreFocus: boolean): void {
    if (!this.branches.isOpen) return;
    this.branches.close();
    this.branchBtn.setAttribute('aria-expanded', 'false');
    if (restoreFocus) this.branchBtn.focus();
  }

  /** 지점으로 되돌아간다 — 실행기가 스냅샷으로 복원한다(실행 취소 한 단계) */
  private checkoutTo(id: string): void {
    const history = this.deps.history;
    if (!history || this.busy || this.checkingOut) return;
    try {
      const target = history.nodes().find((n) => n.id === id);
      const name = target?.kind === 'origin' ? '처음' : `지점 ${checkpointNumber(history.nodes(), id)}`;
      const done = (r: { changed: boolean; savedManual: boolean }) => {
        if (!r.changed) return;
        this.addNotice(
          `${name} 상태로 되돌아갔습니다.${r.savedManual ? ' 그 전에 직접 고친 내용은 "직접 고침" 지점으로 남겼습니다.' : ''} 실행 취소(Ctrl+Z)로 다시 돌아올 수 있습니다.`,
          'info',
        );
      };
      const r = history.checkout(id);
      if (r.pending) {
        // [doogle] 메모리 스냅샷이 없는 지점(오래됐거나 새로고침 뒤)은 저장된 바이트를 읽은 뒤 되돌아간다.
        // 전에는 이 결과를 버려, 누른 뒤 아무 알림이 없고 실패해도 콘솔에만 남았다. 읽는 동안은 새 요청을 막는다 —
        // 응답 도중에 되돌아가면 에이전트가 쓰던 문서를 통째로 바꿔 버린다.
        this.checkingOut = true;
        this.renderComposer();
        void r.pending.then((out) => {
          this.checkingOut = false;
          this.renderComposer();
          if (out.error) this.addNotice(out.error, 'error');
          else done({ changed: out.changed, savedManual: out.savedManual || r.savedManual });
          this.renderTurnSummaries();
        });
        return;
      }
      done(r);
    } catch (error) {
      this.addNotice(error instanceof Error ? error.message : String(error), 'error');
    }
  }

  // ─── 메시지 동작 ───────────────────────────────────────

  private buildActions(turn: TurnView): HTMLElement {
    const row = el('div', 'dg-actions');
    const copy = iconButton('dg-act', 'copy', '복사', () => {
      const text = turn.prose.join('\n\n').trim();
      navigator.clipboard?.writeText(text).then(
        () => this.announce('복사했습니다'),
        () => this.announce('복사하지 못했습니다'),
      );
    }, 15);
    const retry = iconButton('dg-act dg-act-retry', 'retry', '다시 시도', () => this.retry(turn), 15);
    if (!turn.userText) retry.hidden = true;
    row.append(copy, retry);
    // 실패한 도구가 있으면 그것만 다시 해 달라고 요청한다(도구 재생은 프로토콜에 없어 같은 대화의 새 요청으로)
    const failed = [...new Set([...turn.tools.values()]
      .filter((e) => e.li.dataset.state === 'error' && !NO_RETRY_CODES.has(e.li.dataset.code ?? ''))
      .map((e) => e.label))];
    if (failed.length > 0 && turn.userText) {
      const again = button('dg-act dg-act-text dg-act-failed', '', () => {
        if (this.busy) return;
        this.submit(`방금 실패한 작업(${failed.join(', ')})만 원인을 확인해 다시 시도해 줘.`);
      });
      again.append(icon('retry', 14), el('span', '', '끝내지 못한 작업만 다시 시도'));
      row.append(again);
    }
    this.renderTurnActions(turn, row);
    return row;
  }

  /** 끝난 턴의 동작 단추 — 응답 중에는 누를 수 없다. (되돌리기는 실행 카드의 지점 "이 상태로" 가 맡는다) */
  private renderTurnActions(turn: TurnView, row = turn.actions): void {
    for (const b of row?.querySelectorAll<HTMLButtonElement>('.dg-act-retry, .dg-act-failed') ?? []) b.disabled = this.busy;
  }

  private pendingIdsOf(turn: TurnView): string[] {
    const all = reviewStore.pending?.list() ?? [];
    return all.filter((c) => turn.changeIds.has(c.id)).map((c) => c.id);
  }

  private revertTurn(turn: TurnView): boolean {
    const ids = this.pendingIdsOf(turn);
    if (ids.length === 0 || this.busy) return false;
    try {
      reviewStore.decide('reject', ids[0]);
      return true;
    } catch (error) {
      this.addNotice(`되돌리지 못했습니다: ${error instanceof Error ? error.message : String(error)}`, 'error');
      return false;
    }
  }

  private retry(turn: TurnView): void {
    if (this.busy || !turn.userText) return;
    // 다시 시도는 같은 요청을 처음부터 — 이 턴의 검토 대기 변경은 먼저 되돌린다
    this.revertTurn(turn);
    this.submit(turn.userText);
  }

  // ─── 검토 ──────────────────────────────────────────────

  private onPendingChange(e: PendingChangeEvent): void {
    if (e.kind === 'added') {
      const turn = this.turn && !this.turn.done && e.threadId === this.turn.threadId ? this.turn : null;
      for (const cs of e.changeSets) {
        if (!turn) continue;
        turn.changeIds.add(cs.id);
        this.changeTurn.set(cs.id, turn);
      }
    }
    // 변경 내용은 대화에 그리지 않는다 — 문서 위 검토 막(overlay)이 보인다. 여기서는 건수 줄만 고친다
    this.renderTurnSummaries();
  }

  private decideAll(kind: 'accept' | 'reject'): void {
    if (this.busy || reviewStore.count === 0) return;
    try {
      reviewStore.decide(kind);
    } catch (error) {
      this.addNotice(`검토를 처리하지 못했습니다: ${error instanceof Error ? error.message : String(error)}`, 'error');
    }
  }

  private onDecision(report: DecisionReport): void {
    if (report.count === 0) return;
    const decision = report.scope === 'all' ? (report.kind === 'accept' ? 'accept_all' : 'reject_all') : 'partial';
    const note = report.scope === 'one'
      ? report.kind === 'accept'
        ? `사용자가 변경 ${report.count}건을 적용했습니다.`
        : `사용자가 최근 변경 ${report.count}건을 거절해 그 전 상태로 되돌렸습니다.`
      : undefined;
    for (const threadId of report.threads) this.deps.hub.reviewDecision(threadId, decision, note);
    if (report.scope === 'all') {
      this.addNotice(
        report.kind === 'accept'
          ? `변경 ${report.count}건을 적용했습니다.`
          : `변경 ${report.count}건을 거절했습니다.${report.userEditsReverted ? ' 그 사이 직접 고친 내용도 함께 되돌아갔습니다.' : ''}`,
        'info',
      );
    } else if (report.kind === 'reject') {
      this.announce(`변경 ${report.count}건을 되돌렸습니다`);
      if (report.userEditsReverted) this.addNotice('그 사이 직접 고친 내용도 함께 되돌아갔습니다.', 'info');
    } else {
      this.announce('변경을 적용했습니다');
    }
  }

  // ─── 질문 카드 (ask_user_question) ─────────────────────

  /**
   * 에이전트의 되묻기를 선택 단추로 보인다. 기다리지 않고 곧바로 돌아온다 —
   * 사용자가 고른 답(또는 직접 적은 답)은 다음 메시지로 간다.
   */
  showQuestion(call: ToolCallMessage): { ok: true; result: unknown } | { ok: false; error: { code: string; message: string } } {
    const args = (call.args && typeof call.args === 'object' ? call.args : {}) as Record<string, unknown>;
    const question = typeof args['question'] === 'string' ? args['question'].trim() : '';
    const options = (Array.isArray(args['options']) ? args['options'] : [])
      .map((raw) => (raw && typeof raw === 'object' ? raw as Record<string, unknown> : {}))
      .map((o) => ({ label: typeof o['label'] === 'string' ? o['label'].trim() : '', description: typeof o['description'] === 'string' ? o['description'].trim() : '' }))
      .filter((o) => o.label);
    const turn = this.turn;
    if (call.origin !== 'agent' || !turn || turn.done || (call.threadId && call.threadId !== turn.threadId)) {
      return { ok: false, error: { code: 'NOT_AVAILABLE', message: 'ask_user_question works only during a turn of the doogle sidebar chat — ask in prose instead.' } };
    }
    if (!question || options.length < 2) {
      return { ok: false, error: { code: 'INVALID_ARGS', message: 'ask_user_question needs a question and at least 2 options with labels' } };
    }
    if (this.askCards.some((card) => !card.answered && card.threadId === turn.threadId)) {
      return { ok: false, error: { code: 'INVALID_ARGS', message: 'A question is already on screen. Ask one question per turn — end your turn now and wait for the answer.' } };
    }
    const card = el('div', 'dg-card dg-ask');
    card.setAttribute('role', 'group');
    card.setAttribute('aria-label', `질문: ${question}`);
    card.append(el('div', 'dg-card-title dg-keep-all', question));
    const list = el('div', 'dg-ask-opts');
    const entry: AskCard = { root: card, options: [], other: null, threadId: turn.threadId, answered: false };
    for (const option of options) {
      const b = button('dg-ask-opt', '', () => this.answerQuestion(entry, b, option.label));
      b.append(el('span', 'dg-ask-label dg-keep-all', option.label));
      if (option.description) b.append(el('span', 'dg-ask-desc dg-keep-all', option.description));
      entry.options.push(b);
      list.append(b);
    }
    if (args['allowOther'] !== false) {
      entry.other = button('dg-ask-opt dg-ask-other', '직접 입력…', () => {
        this.awaitingAnswer = true;
        this.renderPlaceholder();
        this.input.focus();
      });
      list.append(entry.other);
    }
    card.append(list, el('p', 'dg-ask-wait', '응답이 끝나면 고를 수 있습니다.'));
    this.askCards.push(entry);
    this.placeInTurn(card, turn);
    this.renderAskCards();
    this.announce(`질문: ${question}`);
    return {
      ok: true,
      result: {
        shown: true,
        note: 'The question card is on screen. End your turn now — no more tool calls, at most one short sentence. The user\'s choice arrives as their next message.',
      },
    };
  }

  private answerQuestion(card: AskCard, picked: HTMLButtonElement, label: string): void {
    if (card.answered || this.busy) return;
    if (this.thread.id !== card.threadId) return;
    picked.setAttribute('aria-pressed', 'true');
    this.submit(label);
    // 보내지 못했으면(연결 끊김 등) 다시 고를 수 있게 둔다
    if (!card.answered) picked.removeAttribute('aria-pressed');
  }

  /** 이 대화의 열린 질문 카드를 닫는다 — 고른 단추만 남기고 나머지는 흐리게 */
  private closeAskCards(threadId: string, answer: string): void {
    for (const card of this.askCards) {
      if (card.answered || card.threadId !== threadId) continue;
      card.answered = true;
      card.root.dataset.answered = '1';
      const picked = card.options.find((b) => b.getAttribute('aria-pressed') === 'true');
      if (!picked && card.other) {
        card.other.textContent = `직접 입력: ${clipTitle(answer)}`;
        card.other.setAttribute('aria-pressed', 'true');
      }
    }
    this.awaitingAnswer = false;
    this.renderPlaceholder();
    this.renderAskCards();
  }

  /** 응답 중이거나 이미 답한 카드의 단추는 누를 수 없다 */
  private renderAskCards(): void {
    for (const card of this.askCards) {
      const locked = card.answered || this.busy;
      for (const b of [...card.options, ...(card.other ? [card.other] : [])]) b.disabled = locked;
      card.root.dataset.waiting = !card.answered && this.busy ? '1' : '';
    }
  }

  /** "왜 바꿨나요?" — 그 변경을 만든 턴의 설명으로 스크롤하고 잠깐 강조한다 */
  private explain(id: string): void {
    const turn = this.changeTurn.get(id);
    if (!turn) return;
    const view = [...this.threads.values()].find((t) => t.turns.includes(turn));
    if (view && view !== this.thread && !this.busy) this.showThread(view);
    if (this.root && this.root.offsetParent === null) {
      try {
        (window as unknown as { rhwpStudio?: { automation?: { execute(id: string): unknown } } })
          .rhwpStudio?.automation?.execute('ext:doogle.toggle-panel');
      } catch { /* 패널을 못 열어도 스크롤은 시도 */ }
    }
    const target = turn.root.querySelector<HTMLElement>('.dg-prose') ?? turn.root;
    requestAnimationFrame(() => {
      target.scrollIntoView({ block: 'center', behavior: 'smooth' });
      target.classList.remove('dg-flash');
      void target.offsetWidth;
      target.classList.add('dg-flash');
    });
  }
}
