import {useEffect, useRef, useState} from 'react';
import {AppShell, type PageId} from './components/layout/AppShell';
import {FirstRunOnboarding, type GuideStart} from './components/layout/FirstRunOnboarding';
import {AuthLayout, clearGoogleHandoff, LoginScreen, readGoogleHandoff} from './components/layout/LoginScreen';
import {Button} from './components/ui/Button';
import {CustomersPage} from './pages/CustomersPage';
import {DashboardPage} from './pages/DashboardPage';
import {KanbanPage} from './pages/KanbanPage';
import {MessagesPage} from './pages/MessagesPage';
import {SettingsPage, type SettingsSection} from './pages/SettingsPage';
import {authExpiredEvent, authRequired, closeWorkspacePreview, getAuthUser, gmailWorkspaceEnabled, initializeCsrf, isDemoMode, logout, openWorkspacePreview, privateDataAccessEnabled, workspacePreviewEnabled, type AuthUser} from './services/api';

export interface NavigationTarget {
  messageId?: string;
  reviewOnly?: boolean;
  caseId?: string;
  customerId?: string;
  settingsSection?: SettingsSection;
  messageGuideView?: 'reading' | 'analysis' | 'review';
  customerGuideView?: 'history' | 'linking';
  caseGuideView?: 'card' | 'detail';
}

export type NavigateToPage = (page: PageId, target?: NavigationTarget) => void;

type AuthState = {status: 'loading'} | {status: 'anonymous'; notice?: string}
  | {status: 'unavailable'; notice: string} | {status: 'ready'; user: AuthUser};

const expiredNotice = '登入已過期，請重新登入後繼續操作。';
const logoutFailedNotice = '登出未完成，你仍處於登入狀態。請重試登出。';

function getOAuthNotice() {
  switch (new URLSearchParams(window.location.search).get('auth')) {
    case 'start': return '目前無法開啟 Google 登入，請稍後再試。';
    case 'cancelled': return '已取消 Google 登入。準備好後即可再試。';
    case 'error': return 'Google 登入驗證未完成，請重新嘗試。';
    default: return undefined;
  }
}

export function App() {
  const [guideReplay, setGuideReplay] = useState<GuideStart | null>(null);
  const [activePage, setActivePage] = useState<PageId>('dashboard');
  const [navigationTarget, setNavigationTarget] = useState<NavigationTarget>({});
  const [auth, setAuth] = useState<AuthState>({status: 'loading'});
  const [authAttempt, setAuthAttempt] = useState(0);
  const [returningFromGoogle] = useState(readGoogleHandoff);
  const [logoutPending, setLogoutPending] = useState(false);
  const [logoutError, setLogoutError] = useState('');
  const logoutInProgress = useRef(false);
  const user = auth.status === 'ready' ? auth.user : null;
  const guideUser = authRequired && !isDemoMode ? user : null;

  useEffect(clearGoogleHandoff, []);

  useEffect(() => {
    if (!authRequired) return;
    let active = true;
    const checkSession = async () => {
      let nextUser: AuthUser | null = null;
      try {
        nextUser = await getAuthUser();
        if (!active) return;
        if (!nextUser) {
          setAuth({status: 'anonymous', notice: getOAuthNotice() ?? (returningFromGoogle && authAttempt === 0
            ? 'Google 登入尚未完成。你可以重新開啟 Google 登入。' : undefined)});
          return;
        }
        const csrfReady = await initializeCsrf();
        if (!active) return;
        if (csrfReady && workspacePreviewEnabled) openWorkspacePreview();
        setAuth(csrfReady ? {status: 'ready', user: nextUser} : {status: 'anonymous', notice: expiredNotice});
      } catch {
        if (active) setAuth({status: 'unavailable', notice: nextUser
          ? '無法完成工作區的安全驗證，請重試。'
          : '無法確認登入狀態，請確認網路連線後再試。'});
      }
    };
    void checkSession();
    return () => {active = false;};
  }, [authAttempt, returningFromGoogle]);

  useEffect(() => {
    if (!authRequired) return;
    const handleAuthExpired = () => {
      closeWorkspacePreview();
      setLogoutError('');
      setGuideReplay(null);
      setActivePage('dashboard');
      setNavigationTarget({});
      setAuth({status: 'anonymous', notice: expiredNotice});
    };
    window.addEventListener(authExpiredEvent, handleAuthExpired);
    return () => window.removeEventListener(authExpiredEvent, handleAuthExpired);
  }, []);

  useEffect(() => {
    if (!workspacePreviewEnabled || !user) return;
    const sessionUser = user;
    let active = true;
    let pending = false;
    const expire = () => window.dispatchEvent(new Event(authExpiredEvent));
    const expiresAt = Date.parse(sessionUser.expiresAt ?? '');
    const timer = Number.isFinite(expiresAt) ? window.setTimeout(expire, Math.max(0, expiresAt - Date.now())) : undefined;
    async function verifySession() {
      if (pending || document.visibilityState !== 'visible' || logoutInProgress.current) return;
      pending = true;
      try {
        const current = await getAuthUser();
        if (!active || logoutInProgress.current) return;
        if (!current) expire();
        else if (current.id !== sessionUser.id || current.workspaceId !== sessionUser.workspaceId || current.expiresAt !== sessionUser.expiresAt) {
          closeWorkspacePreview();
          setGuideReplay(null);
          setActivePage('dashboard');
          setNavigationTarget({});
          setAuth({status: 'loading'});
          setAuthAttempt((attempt) => attempt + 1);
        }
      } catch {
        if (!active || logoutInProgress.current) return;
        closeWorkspacePreview();
        setAuth({status: 'unavailable', notice: '無法確認登入狀態，請確認網路連線後再試。'});
      } finally {
        pending = false;
      }
    }
    void verifySession();
    document.addEventListener('visibilitychange', verifySession);
    window.addEventListener('focus', verifySession);
    return () => {
      active = false;
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', verifySession);
      window.removeEventListener('focus', verifySession);
    };
  }, [user, activePage]);

  const handleNavigate: NavigateToPage = (page, target = {}) => {
    setActivePage(page);
    setNavigationTarget(target);
  };

  const finishLogout = () => {
    closeWorkspacePreview();
    setLogoutError('');
    setGuideReplay(null);
    setActivePage('dashboard');
    setNavigationTarget({});
    setAuth({status: 'anonymous'});
  };

  const handleLogout = async () => {
    if (logoutInProgress.current) return;
    logoutInProgress.current = true;
    setLogoutPending(true);
    setLogoutError('');
    try {
      if (!logoutError || await initializeCsrf()) await logout();
      finishLogout();
    } catch {
      try {
        const currentUser = await getAuthUser();
        if (!currentUser) finishLogout();
        else if (currentUser.id === user?.id && currentUser.workspaceId === user.workspaceId) setLogoutError(logoutFailedNotice);
        else {
          finishLogout();
          setAuth({status: 'loading'});
          setAuthAttempt((current) => current + 1);
        }
      } catch {
        closeWorkspacePreview();
        setLogoutError(logoutFailedNotice);
        setAuth({status: 'unavailable', notice: '無法確認登出結果，請重新確認登入狀態。'});
      }
    } finally {
      logoutInProgress.current = false;
      setLogoutPending(false);
    }
  };

  if (authRequired && auth.status !== 'ready') {
    return <LoginScreen loading={auth.status === 'loading'} returningFromGoogle={returningFromGoogle && authAttempt === 0}
      notice={'notice' in auth ? auth.notice : undefined}
      onRetry={auth.status === 'unavailable' ? () => {
        setAuth({status: 'loading'});
        setAuthAttempt((current) => current + 1);
      } : undefined} />;
  }
  if (user && !privateDataAccessEnabled && !workspacePreviewEnabled && !gmailWorkspaceEnabled) {
    return <AuthLayout>
      <h1 id="login-title">私人工作區已建立</h1>
      <p className="auth-card__description">嗨，{user.displayName}。工作區的資料存取尚未啟用。</p>
      {logoutError ? <p className="auth-card__error" role="alert">{logoutError}</p> : null}
      <Button type="button" disabled={logoutPending} aria-busy={logoutPending} onClick={() => void handleLogout()}>
        {logoutPending ? '正在登出…' : logoutError ? '重試登出' : '登出'}
      </Button>
    </AuthLayout>;
  }

  const workspace = (
    <AppShell activePage={activePage} onNavigate={(page) => handleNavigate(page)}>
      {activePage === 'dashboard' ? <DashboardPage onNavigate={handleNavigate} /> : null}
      {activePage === 'kanban' ? <KanbanPage onNavigate={handleNavigate} targetCaseId={navigationTarget.caseId} guideView={navigationTarget.caseGuideView} /> : null}
      {activePage === 'customers' ? <CustomersPage onNavigate={handleNavigate} targetCustomerId={navigationTarget.customerId} guideView={navigationTarget.customerGuideView} /> : null}
      {activePage === 'messages' ? <MessagesPage onNavigate={handleNavigate} targetMessageId={navigationTarget.messageId} targetReviewOnly={navigationTarget.reviewOnly} guideView={navigationTarget.messageGuideView} /> : null}
      {activePage === 'settings' ? <SettingsPage activeSection={navigationTarget.settingsSection ?? 'platform'}
        onSectionChange={(section) => handleNavigate('settings', {settingsSection: section})}
        onOpenGuide={guideUser ? setGuideReplay : undefined}
        account={authRequired && user ? {user, onLogout: handleLogout, logoutPending, logoutError} : undefined} /> : null}
    </AppShell>
  );

  return <>
    {workspace}
    {guideUser ? <FirstRunOnboarding key={guideUser.id} userId={guideUser.id} replay={guideReplay}
      activePage={activePage} onNavigate={handleNavigate} /> : null}
  </>;
}
