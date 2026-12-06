import {useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode} from 'react';
import type {LineIntegrationStatus} from '@casebee/shared';
import {Button} from '../components/ui/Button';
import {connectLine, disconnectGmail, disconnectLine, getGmailAuthUrl, getGmailStatus, getLineStatus, gmailWorkspaceEnabled, lineWorkspaceEnabled, usesSyntheticWorkspace, workspacePreviewEnabled, pollGmail} from '../services/api';

type GmailStatus = Awaited<ReturnType<typeof getGmailStatus>>;
type Status = 'unavailable' | 'loading' | 'unconfigured' | 'pending' | 'connecting' | 'connected' | 'error';
type Feedback = {message: string; error?: boolean; unconfirmed?: boolean};

const statusLabels = {
  unavailable: '尚未開放',
  loading: '檢查中',
  unconfigured: '尚未設定',
  pending: '已設定，尚未授權',
  connecting: '連接中',
  connected: '已連接',
  error: '連線異常',
};
const lineAvailable = !gmailWorkspaceEnabled || lineWorkspaceEnabled;
const emptyCredentials = {channelId: '', channelSecret: '', accessToken: ''};
const lineFields = [
  {name: 'channelId', label: 'Channel ID', placeholder: '輸入 Channel ID', type: 'text'},
  {name: 'channelSecret', label: 'Channel Secret', placeholder: '輸入 Channel Secret', type: 'password'},
  {name: 'accessToken', label: 'Channel Access Token', placeholder: '輸入 Access Token', type: 'password'},
] as const;

function PlatformCard({name, status, description, children}: {name: string; status: Status; description: string; children?: ReactNode}) {
  return <section className="platform-card" aria-label={name}>
    <header className="platform-card__header" data-onboarding-target={name === 'Gmail' ? 'gmail-status' : 'line-status'}>
      <h3>{name}</h3>
      <span className={`platform-badge platform-badge--${status}`} role="status">
        {name === 'LINE' && status === 'pending' ? '已設定，待驗證' : statusLabels[status]}
      </span>
    </header>
    <p className="platform-card__description">{description}</p>
    {children}
  </section>;
}

function OperationFeedback({feedback}: {feedback: Feedback | null}) {
  return feedback ? <p className="platform-feedback" role={feedback.error ? 'alert' : 'status'}>{feedback.message}</p> : null;
}

export function SettingsPlatformConnections() {
  const [gmail, setGmail] = useState<GmailStatus | null>();
  const [line, setLine] = useState<LineIntegrationStatus | null>();
  const [checking, setChecking] = useState(false);
  const [gmailOperation, setGmailOperation] = useState<'authorizing' | 'syncing' | 'disconnecting' | null>(null);
  const [gmailAwaitingConsent, setGmailAwaitingConsent] = useState(false);
  const [gmailFeedback, setGmailFeedback] = useState<Feedback | null>(null);
  const [lineCredentials, setLineCredentials] = useState(emptyCredentials);
  const [lineBusy, setLineBusy] = useState<'saving' | 'disconnecting' | null>(null);
  const [lineFeedback, setLineFeedback] = useState<Feedback | null>(null);
  const checkSequence = useRef(0);
  const gmailAuthWindow = useRef<Window | null>(null);

  const refreshConnections = useCallback(async () => {
    const sequence = ++checkSequence.current;
    setChecking(true);
    const [gmailStatus, lineStatus] = await Promise.allSettled([getGmailStatus(), lineAvailable ? getLineStatus() : null]);
    if (sequence !== checkSequence.current) return;
    setGmail(gmailStatus.status === 'fulfilled' ? gmailStatus.value : null);
    setLine(lineStatus.status === 'fulfilled' ? lineStatus.value : null);
    const result = gmailStatus.status === 'fulfilled' ? gmailStatus.value : null;
    const connected = result?.configured && result.connected && !result.lastError;
    const popup = gmailAuthWindow.current;
    if (popup) {
      if (connected || popup.closed) {
        gmailAuthWindow.current = null;
        setGmailAwaitingConsent(false);
        if (!connected) {
          setGmailFeedback({message: '尚未確認 Gmail 授權。若你已同意授權，請重新檢查連線；也可以重新開啟授權。', error: true, unconfirmed: true});
        }
      }
    }
    if (connected) setGmailFeedback((current) => current?.unconfirmed ? null : current);
    setChecking(false);
  }, []);

  useEffect(() => {
    if (usesSyntheticWorkspace) return;
    void refreshConnections();
    const checkAfterAuthorization = () => {
      const popup = gmailAuthWindow.current;
      if (!popup || document.visibilityState !== 'visible') return;
      void refreshConnections();
    };
    window.addEventListener('focus', checkAfterAuthorization);
    document.addEventListener('visibilitychange', checkAfterAuthorization);
    return () => {
      ++checkSequence.current;
      window.removeEventListener('focus', checkAfterAuthorization);
      document.removeEventListener('visibilitychange', checkAfterAuthorization);
    };
  }, [refreshConnections]);

  async function authorizeGmail() {
    if (gmailOperation || !gmail?.configured) return;
    if (gmailAuthWindow.current && !gmailAuthWindow.current.closed) {
      gmailAuthWindow.current.focus();
      return;
    }
    const popup = window.open('about:blank', '_blank');
    if (!popup) {
      setGmailFeedback({message: '瀏覽器已封鎖授權視窗。請允許彈出式視窗後重試。', error: true});
      return;
    }
    popup.opener = null;
    setGmailOperation('authorizing');
    setGmailFeedback(null);
    try {
      const {url} = await getGmailAuthUrl();
      if (popup.closed) {
        setGmailFeedback({message: '授權視窗已關閉。請重新開啟 Gmail 授權。', error: true});
        return;
      }
      popup.location.replace(url);
      gmailAuthWindow.current = popup;
      setGmailAwaitingConsent(true);
      setGmailFeedback({message: '完成 Google 授權後，回到此頁重新檢查連線。', unconfirmed: true});
    } catch {
      popup.close();
      setGmailFeedback({message: '無法開啟 Gmail 授權，請稍後再試。', error: true});
    } finally {
      setGmailOperation(null);
    }
  }

  async function syncGmail(continuePrevious = false) {
    if (gmailOperation || !gmail?.configured || !gmail.connected) return;
    setGmailOperation('syncing');
    setGmailFeedback(null);
    try {
      const {checkedCount, importedCount, skippedCount, emptyCount, failedCount, skipped} = await pollGmail(continuePrevious);
      const categories = new Map<string, number>();
      for (const item of skipped) categories.set(item.category, (categories.get(item.category) ?? 0) + 1);
      const summary = Array.from(categories, ([category, count]) => `${category} ${count}`).join('、');
      setGmailFeedback({message: `同步結果：掃描 ${checkedCount} 則、匯入 ${importedCount} 則、略過 ${skippedCount} 則${summary ? `（${summary}）` : ''}、空內容 ${emptyCount} 則、失敗 ${failedCount} 則。`, error: failedCount > 0});
    } catch (error) {
      setGmailFeedback({message: error instanceof Error ? error.message : 'Gmail 同步失敗。請重新檢查連線後重試。', error: true});
    } finally {
      await refreshConnections();
      setGmailOperation(null);
    }
  }

  const lineReady = Object.values(lineCredentials).every((value) => value.trim());
  async function disconnectGmailAccount() {
    if (gmailOperation) return;
    setGmailOperation('disconnecting');
    setGmailFeedback(null);
    try {
      await disconnectGmail();
      gmailAuthWindow.current?.close();
      gmailAuthWindow.current = null;
      setGmailAwaitingConsent(false);
      setGmailFeedback({message: '已解除 CaseBee 的 Gmail 連線。已同步的訊息與案件會保留。'});
    } catch {
      setGmailFeedback({message: '目前無法解除 Gmail 連線，請稍後重試。', error: true});
    } finally {
      await refreshConnections();
      setGmailOperation(null);
    }
  }
  async function verifyLine(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!lineReady || lineBusy) return;
    setLineBusy('saving');
    setLineFeedback(null);
    try {
      await connectLine({
        channelId: lineCredentials.channelId.trim(),
        channelSecret: lineCredentials.channelSecret.trim(),
        accessToken: lineCredentials.accessToken.trim(),
      });
      setLineCredentials(emptyCredentials);
      await refreshConnections();
      setLineFeedback({message: '已儲存，待驗證。請到 LINE Developers Console 驗證回呼網址，再回來重新檢查連線。'});
    } catch (error) {
      const code = error instanceof Error ? error.message : '';
      const message = code === 'LINE_CHANNEL_ALREADY_REGISTERED' ? '此 LINE 官方帳號已綁定其他工作區。'
        : code === 'LINE_DISCONNECT_EXISTING_FIRST' ? '請先解除目前的 LINE 連線，再連接另一個頻道。'
        : code === 'LINE_PROVIDER_UNAVAILABLE' || code === 'LINE_CONNECTION_UNAVAILABLE' ? '目前無法儲存 LINE 連線，請稍後再試。'
        : '無法驗證 LINE 頻道。請核對 Channel ID 與同一頻道的 Access Token。';
      setLineCredentials(({channelId}) => ({...emptyCredentials, channelId}));
      setLineFeedback({message, error: true});
    } finally {
      setLineBusy(null);
    }
  }
  async function disconnectLineAccount() {
    if (lineBusy) return;
    setLineBusy('disconnecting');
    setLineFeedback(null);
    try {
      await disconnectLine();
      setLineCredentials(emptyCredentials);
      await refreshConnections();
      setLineFeedback({message: '已解除 LINE 連線。CaseBee 已停止接收新訊息，已匯入的資料會保留。'});
    } catch {
      setLineFeedback({message: '目前無法解除 LINE 連線，請稍後再試。', error: true});
    } finally {
      setLineBusy(null);
    }
  }

  const gmailStatus: Status = gmail === undefined ? 'loading' : !gmail || gmail.lastError || (gmail.connected && !gmail.configured)
    ? 'error' : !gmail.configured ? 'unconfigured' : gmail.connected ? 'connected' : 'pending';
  const lineStatus: Status = line === undefined ? 'loading' : !line ? 'error'
    : !line.configured ? 'unconfigured' : lineWorkspaceEnabled ? line.webhookVerified ? 'connected' : 'pending' : line.connectionId ? 'connected' : 'pending';
  const gmailDescription = gmailStatus === 'unconfigured' ? '請由管理者完成 Gmail OAuth 設定，再連接 Gmail。'
    : gmailStatus === 'pending' ? '請使用 Google 帳號完成授權，之後即可同步郵件。'
    : gmailStatus === 'error' ? (!gmail ? '無法讀取 Gmail 狀態，請重新檢查連線。'
      : !gmail.configured ? 'Gmail OAuth 設定已不可用，請由管理者確認。' : 'Gmail 回報連線錯誤，請嘗試重新授權。')
    : '同步已授權帳號的郵件至訊息整合。';
  const lineDescription = lineStatus === 'error' ? '無法讀取 LINE 狀態，請重新檢查連線。'
    : lineStatus === 'connected' ? '透過 Webhook 接收新文字訊息，可在訊息整合查看。'
    : line?.configured ? '已儲存頻道憑證，等待 LINE 驗證回呼網址。若驗證失敗，請核對回呼網址和 Channel Secret。'
    : '填寫 LINE 官方帳號的頻道憑證，即可設定新訊息接收。';

  return <article className="page-card integration-card settings-section settings-section--platform">
    <header className="platform-section__header">
      <h2>平台串接</h2>
      {!usesSyntheticWorkspace ? <Button variant="secondary" type="button" data-onboarding-target="refresh-connection" onClick={() => void refreshConnections()} disabled={checking}>
        {checking ? '正在檢查連線…' : '重新檢查連線'}
      </Button> : null}
    </header>
    {usesSyntheticWorkspace ? <div className="settings-demo-integrations">
      <div className="settings-demo-integrations__row" data-onboarding-target="gmail-status"><strong>Gmail</strong><span>外部同步已停用</span></div>
      <div className="settings-demo-integrations__row" data-onboarding-target="line-status"><strong>LINE</strong><span>{statusLabels.unavailable}</span></div>
      <div className="settings-demo-integrations__row"><strong>AI 與資料儲存</strong><span>使用預先生成的合成資料</span></div>
      <p>{workspacePreviewEnabled ? '已使用 Google 登入。Gmail 郵件授權與 LINE 收訊在登入體驗期間停用。'
        : '公開 Demo 不連接外部平台、不修改正式設定，也不提供 OAuth、密鑰或環境管理操作。'}</p>
    </div> : <div className="platform-cards">
      <PlatformCard name="Gmail" status={gmailOperation === 'authorizing' || (gmailAwaitingConsent && gmailStatus === 'pending')
        ? 'connecting' : gmailStatus} description={gmailDescription}>
        {gmail?.connected ? <dl className="platform-details">
          <div><dt>授權帳號</dt><dd>{gmail.accountEmail ?? '未提供'}</dd></div>
          <div><dt>上次同步</dt><dd>{gmail.lastSyncedAt ? new Date(gmail.lastSyncedAt).toLocaleString('zh-TW') : '尚無紀錄'}</dd></div>
          <div><dt>自動同步</dt><dd>{gmail.configured && gmail.autoPollEnabled ? `每 ${gmail.autoPollIntervalSeconds} 秒` : '停用'}</dd></div>
        </dl> : null}
        <div className="platform-actions">
          {gmail?.connected ? <Button variant={gmailStatus === 'connected' ? 'primary' : 'secondary'} type="button"
            disabled={!gmail.configured || Boolean(gmailOperation)} onClick={() => void syncGmail()}>
            {gmailOperation === 'syncing' ? '同步中…' : '同步 Gmail'}
          </Button> : null}
          {gmail?.connected && gmail.hasMore ? <Button variant="secondary" type="button"
            disabled={!gmail.configured || Boolean(gmailOperation)} onClick={() => void syncGmail(true)}>同步下一批</Button> : null}
          <Button variant={gmailStatus === 'connected' ? 'secondary' : 'primary'} type="button"
            data-onboarding-target="gmail-connect" disabled={!gmail?.configured || Boolean(gmailOperation)} onClick={() => void authorizeGmail()}>
            {gmailOperation === 'authorizing' ? '正在開啟授權…' : gmail?.connected ? '重新授權 Gmail' : '連接 Gmail'}
          </Button>
          {gmailWorkspaceEnabled && gmail?.connectionId ? <Button variant="secondary" type="button" disabled={Boolean(gmailOperation)} onClick={() => void disconnectGmailAccount()}>
            {gmailOperation === 'disconnecting' ? '正在解除連線…' : '解除 Gmail 連線'}
          </Button> : null}
        </div>
        <OperationFeedback feedback={gmailFeedback} />
      </PlatformCard>
      {!lineAvailable ? <PlatformCard name="LINE" status="unavailable" description="此工作區目前無法連接 LINE 或接收 LINE 訊息。" />
        : <PlatformCard name="LINE" status={lineBusy ? 'connecting' : lineStatus} description={lineDescription}>
        {lineWorkspaceEnabled ? <p className="line-connection-form__hint" data-onboarding-target="line-webhook-url" tabIndex={-1}>LINE 回呼網址（Webhook URL，用來接收新訊息） <strong className="line-webhook-url">{window.location.origin}/api/webhooks/line</strong>。請頻道管理員在 <a href="https://developers.line.biz/console/" target="_blank" rel="noreferrer">LINE Developers Console</a> 的 Messaging API 貼上網址並儲存，按「Verify（驗證）」，再開啟「Use webhook（使用 Webhook）」與「Webhook redelivery（重送）」。</p> : null}
        {line?.connectionId ? <dl className="platform-details">
          <div><dt>上次處理 Webhook</dt><dd>{line.lastProcessedAt ? new Date(line.lastProcessedAt).toLocaleString('zh-TW') : '尚無紀錄'}</dd></div>
          <div><dt>事件處理</dt><dd>待處理 {line.pendingCount}・失敗 {line.failedCount}</dd></div>
        </dl> : null}
        <form className="line-connection-form" onSubmit={(event) => void verifyLine(event)} autoComplete="off">
          {lineFields.map(({name, label, placeholder, type}) => <label key={name} data-onboarding-target="line-credentials">
            {label}
            <input required type={type} placeholder={placeholder} spellCheck={false} autoCapitalize="none" autoComplete="off"
              value={lineCredentials[name]} disabled={Boolean(lineBusy)}
              onChange={(event) => setLineCredentials((current) => ({...current, [name]: event.target.value}))} />
          </label>)}
          <p className="line-connection-form__hint">CaseBee 只在驗證時送出憑證。已儲存的密鑰不會顯示在此頁。</p>
          <div className="platform-actions">
            <Button type="submit" data-onboarding-target="line-verify" disabled={!lineReady || Boolean(lineBusy)}>
              {lineBusy === 'saving' ? '儲存中…' : line?.configured ? '更新 LINE 憑證' : '儲存 LINE 憑證'}
            </Button>
            {lineWorkspaceEnabled && line?.connectionId ? <Button variant="secondary" type="button" disabled={Boolean(lineBusy)} onClick={() => void disconnectLineAccount()}>
              {lineBusy === 'disconnecting' ? '正在解除連線…' : '解除 LINE 連線'}
            </Button> : null}
          </div>
        </form>
        <OperationFeedback feedback={lineFeedback} />
      </PlatformCard>}
    </div>}
  </article>;
}
