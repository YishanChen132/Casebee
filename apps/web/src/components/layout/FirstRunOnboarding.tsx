import {useLayoutEffect, useRef, useState, type KeyboardEvent} from 'react';
import type {NavigateToPage, NavigationTarget} from '../../App';
import {Button} from '../ui/Button';
import type {PageId} from './AppShell';
import {gmailWorkspaceEnabled, lineWorkspaceEnabled, workspacePreviewEnabled} from '../../services/api';

const anchor = (name: string) => `[data-onboarding-target="${name}"]`;

interface GuideStep {
  title: string;
  description: string;
  targets: string[];
  overview?: boolean;
  example?: string;
  source?: {label: string; url: string};
  action?: string;
}

const platformGuides: Record<'Gmail' | 'LINE', GuideStep[]> = {
  Gmail: [
    {
      title: '找到 Gmail 連接入口',
      description: '這是設定中的 Gmail 連接入口。CaseBee 登入和讀取郵件是兩項授權，連接 Gmail 無須申請 API Key。',
      targets: [anchor('gmail-connect')],
    },
    {
      title: '用 Google 授權讀取郵件',
      description: '點「操作平台設定」後，在此按 Gmail 授權按鈕。Google 會開啟官方視窗，讓你選擇郵件帳號並檢查讀取權限。',
      targets: [anchor('gmail-connect')],
      action: anchor('gmail-connect'),
      source: {label: 'Google 官方授權說明', url: 'https://support.google.com/accounts/answer/14012355?hl=zh-Hant'},
    },
    {
      title: '回到 CaseBee 確認連線',
      description: '回到此頁後可「重新檢查連線」，確認 Gmail 狀態與授權帳號。也可以先繼續工作區導覽，稍後再完成授權。',
      targets: [anchor('gmail-status')],
      action: anchor('refresh-connection'),
    },
  ],
  LINE: [
    {
      title: '準備 LINE 官方帳號',
      description: 'CaseBee 接收的是送到 LINE 官方帳號的訊息。你可以用個人 LINE 登入 LINE 官方帳號管理後台，但個人聊天室無法串接。已有官方帳號就選擇它，沒有的話請先建立。',
      targets: [anchor('line-status')],
      source: {label: 'LINE 官方帳號管理後台', url: 'https://manager.line.biz/'},
    },
    {
      title: '由管理員啟用訊息整合',
      description: '請官方帳號管理員到 LINE Official Account Manager 的「設定 → Messaging API」啟用訊息整合，LINE 會建立對應的頻道。若已啟用，請沿用原本的頻道。',
      targets: [anchor('line-status')],
      source: {label: 'LINE 官方啟用教學', url: 'https://developers.line.biz/en/docs/messaging-api/getting-started/'},
    },
    {
      title: '取得同一頻道的三項憑證',
      description: '請頻道管理員在 LINE Developers Console 選擇該頻道。「Basic settings（基本設定）」有 Channel ID（頻道編號）和 Channel Secret（頻道密鑰）。在「Messaging API」下方取得或發行長效 Channel Access Token（存取權杖）。三項都要來自同一頻道。',
      targets: [anchor('line-credentials')],
      source: {label: '開啟 LINE Developers Console', url: 'https://developers.line.biz/console/'},
    },
    {
      title: '在 CaseBee 儲存憑證',
      description: '回到 CaseBee，在「設定 → 平台連接 → LINE」填入三項憑證，按「儲存 LINE 憑證」。只在此表單輸入密鑰與權杖。「待驗證」表示已儲存，還要完成下一步才會開始收訊。',
      targets: [anchor('line-verify')],
      action: anchor('line-credentials'),
    },
    {
      title: '設定 LINE 的訊息通知網址',
      description: '複製 CaseBee 的 LINE 區塊顯示的回呼網址（Webhook URL）。請頻道管理員到 LINE Developers Console 的「Messaging API → Webhook settings」，把它貼到「Webhook URL」並儲存。這是 LINE 將新訊息送給 CaseBee 的地址。若已有網址，請先確認原服務是否仍在使用。',
      targets: [anchor('line-webhook-url')],
      action: anchor('line-webhook-url'),
      source: {label: 'LINE 官方回呼設定說明', url: 'https://developers.line.biz/en/docs/messaging-api/building-bot/'},
    },
    {
      title: '驗證後確認「已連接」',
      description: '請頻道管理員在 LINE 按「Verify（驗證）」。驗證成功後，仍要開啟「Use webhook（使用 Webhook）」才能收訊。回 CaseBee 按「重新檢查連線」。收到 LINE 的有效驗證後才會顯示「已連接」。若仍待驗證，請核對網址和同一頻道的 Channel Secret。',
      targets: [anchor('line-status')],
      action: anchor('refresh-connection'),
      source: {label: 'LINE 官方驗證說明', url: 'https://developers.line.biz/en/docs/messaging-api/verify-webhook-url/'},
    },
    {
      title: '傳一則新訊息試收',
      description: '用手機將官方帳號加為好友，傳送一則新文字訊息。在 CaseBee 開啟「訊息整合」，選「LINE」查看。CaseBee 只會接收啟用後送到官方帳號的新訊息，歷史聊天不會匯入。',
      targets: [anchor('line-status')],
    },
  ],
};

const previewPlatformDescriptions = {
  Gmail: [
    'Google 登入用於確認身分。日後連接 Gmail 時，需要另外授權讀取郵件。',
    '正式連接 Gmail 時，會由 Google 顯示帳號選擇與郵件讀取權限。登入體驗期間維持停用。',
    '完成授權後，可在平台設定確認授權帳號與連線狀態。此處顯示的是停用中的示範平台。',
  ],
  LINE: [
    '正式串接時，請先準備 LINE 官方帳號。這裡只展示教學步驟。',
    '正式串接時，由官方帳號管理員在 LINE 後台啟用訊息整合。',
    '正式設定需要同一頻道的三項憑證。請勿在體驗版輸入任何憑證。',
    '正式設定會在 CaseBee 的平台連接頁儲存憑證，再進行驗證。',
    '正式設定需由頻道管理員在 LINE 填入訊息通知網址。',
    '收到 LINE 的正式驗證後才會顯示已連接。體驗版維持停用。',
    '正式連線後，可在訊息整合查看官方帳號收到的新訊息。',
  ],
};

type TourStep = GuideStep & {page: PageId; navigation?: NavigationTarget};
const scenes: TourStep[] = [
  {page: 'dashboard', title: '工作概況', description: '從案件總數、進行中案件與今日訊息掌握工作量。這裡也列出未關聯訊息和需要補資料的案件。', overview: true, targets: ['.metric-grid']},
  {page: 'dashboard', title: '找出今天要處理的事項', description: '從「待人工確認」找到需要你判斷的建議，開啟訊息後先核對客戶原文。', targets: [anchor('dashboard')]},
  {page: 'messages', title: '訊息整合', description: '在同一個工作台閱讀 Gmail 和 LINE 的對話原文。依訊息內容判斷要跟進、建案，還是附加到既有案件。', targets: [anchor('conversation')], navigation: {messageGuideView: 'reading'}, example: 'Gmail｜想詢問品牌短片的報價和交付日期。'},
  {page: 'messages', title: '核對 AI 整理結果', description: '對照原文，檢查 AI 整理出的專案、預算、需求與案件摘要。若欄位有衝突，交由人工確認。', targets: [anchor('message-analysis')], navigation: {messageGuideView: 'analysis'}, example: '專案：品牌短片。預算：NT$30,000。案件摘要：客戶詢價，交付日期尚待確認。'},
  {page: 'kanban', title: '案件看板', description: '把案件依詢問、製作和交付等階段排列。桌面可並排比較，手機可用上方階段按鈕切換。', overview: true, targets: ['.kanban-board']},
  {page: 'kanban', title: '從案件卡片追蹤進度', description: '卡片顯示案件目前的狀態、期限與資料缺漏。桌面可以把卡片拖到下一階段，手機可在案件詳情編輯狀態。', targets: [anchor('kanban-card')], navigation: {caseGuideView: 'card'}, example: '品牌短片｜詢問中｜待確認交付期限。'},
  {page: 'kanban', title: '從案件詳情確認交付', description: '打開案件可核對狀態、報價、期限及交付項目。新需求可從訊息的「手動匯入」建案，已收到的訊息可在「案件管理」附加到既有案件。', targets: [anchor('case-overview')], navigation: {caseGuideView: 'detail'}, example: '品牌短片｜進行中｜報價 NT$30,000｜交付一支 30 秒影片。'},
  {page: 'customers', title: '客戶管理', description: '把客戶的聯絡來源、合作概況與歷史案件集中在同一處，收到新訊息時可以回看合作背景。', overview: true, targets: ['.customer-list-panel']},
  {page: 'customers', title: '查看過去的合作案件', description: '開啟客戶的「過去合作紀錄」，可按案件查看交付內容與結果，再決定是否沿用之前的合作方式。', targets: [anchor('customer-history')], navigation: {customerGuideView: 'history'}, example: '晴天工作室｜品牌短片｜已完成｜上次合作交付一支 30 秒影片。'},
  {page: 'customers', title: '關聯 Gmail 與 LINE 的聯絡身分', description: '在「聯絡身分」核對來源訊息與目標客戶。確認是同一人再關聯，錯誤可解除，原始資料會保留。訊息與案件也可各自附加或解除連結。', targets: [anchor('customer-link-content')], navigation: {customerGuideView: 'linking'}, example: '同一位客戶先用 Gmail 詢價，再用 LINE 傳檔，可關聯這兩個聯絡身分。'},
  {page: 'messages', title: '人工確認 AI 建議', description: '比對既有值與建議值，選擇「採用建議值」、「保留目前值」或「修改後採用」。AI 不會直接覆寫已確認欄位，過期建議須重新核對。', targets: [anchor('review-actions')], navigation: {messageGuideView: 'review'}, example: '既有報價 NT$30,000，建議 NT$31,000。可在核對原信後採用、保留原值，或改成雙方已確認的金額。'},
];

type Platform = keyof typeof platformGuides;
export type GuideStart = {kind: 'platform'; platform: Platform} | {kind: 'tour'};
type Progress = {kind: 'choose'} | (GuideStart & {index: number});
const choose: Progress = {kind: 'choose'};

function hasCompleted(key: string) {
  try {return window.localStorage.getItem(key) === 'true';}
  catch {return false;}
}

function findTargets(selectors: string[]) {
  for (const selector of selectors) {
    const visible = Array.from(document.querySelectorAll<HTMLElement>(selector)).filter((target) => target.getClientRects().length);
    if (visible.length) return visible;
  }
  return [];
}

function targetBounds(targets: HTMLElement[]) {
  const boxes = targets.map((target) => target.getBoundingClientRect());
  return {
    left: Math.min(...boxes.map((box) => box.left)),
    top: Math.min(...boxes.map((box) => box.top)),
    right: Math.max(...boxes.map((box) => box.right)),
    bottom: Math.max(...boxes.map((box) => box.bottom)),
  };
}

function scrollContainers(target: HTMLElement) {
  const containers: HTMLElement[] = [];
  for (let parent = target.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
    if (/auto|scroll|hidden/.test(getComputedStyle(parent).overflowY) && parent.scrollHeight > parent.clientHeight) {
      containers.push(parent);
    }
  }
  return containers;
}

function revealAboveDock(targets: HTMLElement[], dockTop: number) {
  targets[0].scrollIntoView({block: 'nearest', inline: 'nearest', behavior: 'instant'});
  const bounds = targetBounds(targets);
  const top = 10;
  const bottom = dockTop - 10;
  let distance = bounds.bottom > bottom ? bounds.bottom - bottom : Math.min(0, bounds.top - top);
  for (const container of scrollContainers(targets[0])) {
    if (Math.abs(distance) < 1) break;
    const bounds = targetBounds(targets);
    const area = container.getBoundingClientRect();
    const allowed = distance > 0 ? Math.max(0, bounds.top - area.top - 2) : Math.min(0, bounds.bottom - area.bottom + 2);
    const before = container.scrollTop;
    container.scrollTop += distance > 0 ? Math.min(distance, allowed) : Math.max(distance, allowed);
    distance -= container.scrollTop - before;
  }
  if (Math.abs(distance) >= 1) window.scrollBy({top: distance, behavior: 'instant'});
}

export function FirstRunOnboarding({userId, replay, activePage, onNavigate}: {
  userId: string;
  replay: GuideStart | null;
  activePage: PageId;
  onNavigate: NavigateToPage;
}) {
  const completionKey = `casebee:onboarding-complete:v2:${userId}`;
  const [progress, setProgress] = useState<Progress | null>(() => hasCompleted(completionKey) ? null : choose);
  const [paused, setPaused] = useState(false);
  const [positioned, setPositioned] = useState(false);
  const [showExample, setShowExample] = useState(false);
  const previousReplay = useRef(replay);
  const fromSettings = useRef(false);
  const tourReturn = useRef<Progress>(choose);
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const coach = useRef<HTMLElement>(null);
  const resume = useRef<HTMLButtonElement>(null);
  const open = progress !== null && !paused;
  const tour = progress?.kind === 'tour' ? scenes[progress.index] : undefined;
  const platform = progress?.kind === 'platform' ? platformGuides[progress.platform] : undefined;
  const step = tour ?? (platform && progress?.kind === 'platform' ? platform[progress.index] : undefined);
  const previewPlatform = workspacePreviewEnabled && progress?.kind === 'platform' ? progress.platform : undefined;
  const stepPage = tour?.page ?? (platform ? 'settings' : undefined);

  useLayoutEffect(() => {
    if (progress?.kind === 'choose' && !fromSettings.current && activePage !== 'dashboard') onNavigate('dashboard');
  }, [progress, activePage, onNavigate]);

  useLayoutEffect(() => {
    if (!replay || previousReplay.current === replay) return;
    previousReplay.current = replay;
    fromSettings.current = true;
    tourReturn.current = choose;
    setPaused(false);
    setProgress({...replay, index: 0});
    if (replay.kind === 'tour') onNavigate('dashboard');
    else onNavigate('settings', {settingsSection: 'platform'});
  }, [replay, onNavigate]);

  useLayoutEffect(() => {
    const element = dialog.current;
    if (!open || !element) return;
    element.showModal();
    return () => {element.close();};
  }, [open]);

  useLayoutEffect(() => {
    if (!paused) return;
    const area = step?.action ? findTargets([step.action])[0] : undefined;
    const control = area?.matches('input, button') ? area : area?.querySelector<HTMLElement>('input, button');
    if (control && !control.matches(':disabled')) control.focus();
    else if (area?.hasAttribute('tabindex')) area.focus();
    else resume.current?.focus({preventScroll: true});
  }, [paused, step]);

  useLayoutEffect(() => {
    if (!open) return;
    heading.current?.focus({preventScroll: true});
    const element = dialog.current;
    const card = coach.current;
    setPositioned(false);
    setShowExample(false);
    if (!step || stepPage !== activePage || !element || !card) return;
    if (step.overview) {
      findTargets(step.targets)[0]?.scrollIntoView({block: 'start', behavior: 'instant'});
      return;
    }
    let targets: HTMLElement[] = [];
    let frame = 0;

    const position = () => {
      if (!targets.length) return;
      const {left, top, right, bottom} = targetBounds(targets);
      const width = document.documentElement.clientWidth;
      const withinContainers = scrollContainers(targets[0]).every((container) => {
        const area = container.getBoundingClientRect();
        return top >= area.top - 1 && bottom <= area.bottom + 1;
      });
      const visible = withinContainers && left >= -1 && top >= 5 && right <= width + 1 && bottom <= card.getBoundingClientRect().top - 5;
      setPositioned(visible);
      setShowExample(!visible && Boolean(step.example));
      if (!visible) return;

      const bounds = {left: Math.max(0, left - 4), top: top - 4, width: Math.min(width, right + 4) - Math.max(0, left - 4), height: bottom - top + 8};
      for (const [key, value] of Object.entries(bounds)) element.style.setProperty(`--guide-target-${key}`, `${value}px`);
    };
    const resize = new ResizeObserver(() => {
      if (targets.length) revealAboveDock(targets, card.getBoundingClientRect().top);
      position();
    });
    const refresh = (reveal = false) => {
      const next = findTargets(previewPlatform ? [anchor(previewPlatform === 'Gmail' ? 'gmail-status' : 'line-status')] : step.targets);
      if (!next.length) {
        targets.forEach((target) => resize.unobserve(target));
        targets = [];
        setPositioned(false);
        setShowExample(Boolean(step.example));
        return;
      }
      if (next.some((target, index) => target !== targets[index]) || next.length !== targets.length) {
        targets.forEach((target) => resize.unobserve(target));
        targets = next;
        targets.forEach((target) => resize.observe(target));
        reveal = true;
      }
      const dockTop = card.getBoundingClientRect().top;
      const bounds = targetBounds(targets);
      if (reveal || bounds.top < 5 || bounds.bottom > dockTop - 5) revealAboveDock(targets, dockTop);
      position();
    };
    const reveal = () => refresh(true);
    const mutations = new MutationObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => refresh());
    });
    const workspace = document.querySelector('.app-shell__main');
    if (workspace) mutations.observe(workspace, {childList: true, characterData: true, subtree: true});
    resize.observe(card);
    reveal();
    window.addEventListener('resize', reveal);
    window.addEventListener('scroll', position, true);
    return () => {
      cancelAnimationFrame(frame);
      mutations.disconnect();
      resize.disconnect();
      window.removeEventListener('resize', reveal);
      window.removeEventListener('scroll', position, true);
    };
  }, [open, step, stepPage, activePage, previewPlatform]);

  const go = (next: Progress) => {
    setProgress(next);
    if (next.kind === 'tour') {
      const scene = scenes[next.index];
      onNavigate(scene.page, scene.navigation);
    } else if (next.kind === 'platform') onNavigate('settings', {settingsSection: 'platform'});
    else if (fromSettings.current) onNavigate('settings', {settingsSection: 'guide'});
    else onNavigate('dashboard');
  };
  const recordCompletion = () => {
    try {window.localStorage.setItem(completionKey, 'true');}
    catch { /* Completion still applies while this workspace is open. */ }
    dialog.current?.close();
    setProgress(null);
    if (fromSettings.current) {
      onNavigate('settings', {settingsSection: 'guide'});
      requestAnimationFrame(() => document.querySelector<HTMLButtonElement>('.settings-section-nav [aria-current="page"]')?.focus());
    } else {
      onNavigate('dashboard');
      window.scrollTo(0, 0);
      document.querySelector('.app-shell__main')?.scrollTo(0, 0);
    }
    fromSettings.current = false;
    tourReturn.current = choose;
  };
  const startTour = () => {
    tourReturn.current = progress ?? choose;
    go({kind: 'tour', index: 0});
  };
  const previous = () => {
    if (!progress || progress.kind === 'choose') return;
    if (progress.index > 0) go({...progress, index: progress.index - 1});
    else go(progress.kind === 'tour' ? tourReturn.current : choose);
  };
  const platformLast = progress?.kind === 'platform' && progress.index === platformGuides[progress.platform].length - 1;
  const tourLast = progress?.kind === 'tour' && progress.index === scenes.length - 1;
  const next = () => {
    if (!progress || progress.kind === 'choose' || tourLast) return;
    if (platformLast) startTour();
    else go({...progress, index: progress.index + 1});
  };
  const keyboard = (event: KeyboardEvent<HTMLDialogElement>) => {
    if (!step || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    if (event.key === 'ArrowLeft') previous();
    else next();
  };

  if (!progress) return null;
  if (paused) return <div className="onboarding-resume">
    <button ref={resume} className="ui-button ui-button--primary" type="button" onClick={() => {
      onNavigate('settings', {settingsSection: 'platform'});
      setPaused(false);
    }}>返回使用教學</button>
  </div>;

  const title = step?.title ?? '歡迎使用 CaseBee';
  return <dialog ref={dialog} className={`onboarding-dialog onboarding-card${step?.overview ? ' onboarding-dialog--overview' : positioned ? ' onboarding-dialog--anchored' : ''}`}
    aria-labelledby="onboarding-title" onCancel={(event) => {event.preventDefault(); recordCompletion();}} onKeyDown={keyboard}>
    {positioned && !step?.overview ? <div className="onboarding-spotlight" aria-hidden="true" /> : null}
    <section className={progress.kind === 'choose' ? 'onboarding-panel onboarding-panel--choose' : 'onboarding-panel'} ref={coach}>
      <header className="onboarding-panel__header">
        <p>{progress.kind === 'tour' ? `工作區導覽 · ${progress.index + 1} / ${scenes.length}`
          : progress.kind === 'platform' ? `${progress.platform} 教學 · ${progress.index + 1} / ${platformGuides[progress.platform].length}` : '首次使用教學'}</p>
      </header>
      <div className="onboarding-panel__body" key={title}>
        <h2 id="onboarding-title" tabIndex={-1} ref={heading}>{title}</h2>
        {progress.kind === 'choose' ? <>
          <p>{workspacePreviewEnabled ? '這個工作區使用合成示範資料。你可以先了解 Gmail／LINE 如何連接，或直接開始工作區導覽。'
            : gmailWorkspaceEnabled && !lineWorkspaceEnabled ? '連接 Gmail 後，可手動同步郵件至私人工作區。你也可以先開始工作區導覽。'
            : 'CaseBee 將 Gmail 郵件和 LINE 官方帳號的訊息集中到工作區。你想先連接哪一個平台？'}</p>
          <Button className="onboarding-panel__start" type="button" onClick={startTour}>稍後連接，開始導覽</Button>
          <div className="onboarding-platforms">
            <button type="button" className="onboarding-platform" onClick={() => go({kind: 'platform', platform: 'Gmail', index: 0})}>
              <strong>Gmail</strong><span>授權讀取郵件</span>
            </button>
            {(!gmailWorkspaceEnabled || lineWorkspaceEnabled) ? <button type="button" className="onboarding-platform" onClick={() => go({kind: 'platform', platform: 'LINE', index: 0})}>
              <strong>LINE</strong><span>串接官方帳號</span>
            </button> : null}
          </div>
        </> : <p>{previewPlatform && progress.kind === 'platform' ? previewPlatformDescriptions[previewPlatform][progress.index] : step?.description}</p>}
        {showExample && step?.example ? <div className="onboarding-example"><strong>教學示意</strong><p>{step.example}</p></div> : null}
        {platform ? <div className="onboarding-inline-actions">
          {step?.source && !workspacePreviewEnabled ? <a href={step.source.url} target="_blank" rel="noreferrer">{step.source.label} ↗</a> : null}
          {step?.action && !workspacePreviewEnabled ? <Button variant="secondary" type="button" onClick={() => {
            dialog.current?.close();
            setPaused(true);
          }}>操作平台設定</Button> : null}
          <Button variant="ghost" type="button" onClick={startTour}>稍後連接</Button>
        </div> : null}
      </div>
      <footer className="onboarding-panel__actions">
        <Button className="onboarding-panel__skip" variant="ghost" type="button" onClick={recordCompletion}>跳過全部教學</Button>
        {step ? <>
          <Button className="onboarding-panel__back" variant="secondary" type="button" onClick={previous}>上一步</Button>
          <Button className="onboarding-panel__next" type="button" onClick={tourLast ? recordCompletion : next}>
            {tourLast ? '完成教學' : platformLast ? '開始工作區導覽' : '下一步'}
          </Button>
        </> : null}
      </footer>
    </section>
  </dialog>;
}
