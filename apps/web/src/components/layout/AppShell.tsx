import type {ReactNode} from 'react';
import casebeeLogo from '../../assets/casebee.png';
import {isDemoMode, workspacePreviewEnabled} from '../../services/api';
import type {AuthUser} from '../../services/api';
import {Button} from '../ui/Button';

export type PageId = 'dashboard' | 'kanban' | 'customers' | 'messages' | 'settings';

const navigationItems = [
  {id: 'kanban', label: '案件看板'},
  {id: 'customers', label: '客戶管理'},
  {id: 'messages', label: '訊息整合'},
  {id: 'dashboard', label: '統計分析'},
  {id: 'settings', label: '設定'},
] satisfies Array<{id: PageId; label: string}>;

interface AppShellProps {
  activePage: PageId;
  children: ReactNode;
  onNavigate: (page: PageId) => void;
  user?: AuthUser | null;
  onLogout?: () => void | Promise<void>;
  logoutPending?: boolean;
  logoutError?: string;
}

const platformConnections = [
  {label: 'Gmail', status: '待串接'},
  {label: 'LINE', status: '待串接'},
  {label: 'Instagram', status: '保留'},
];

export function AppShell({activePage, children, onNavigate, user, onLogout, logoutPending, logoutError}: AppShellProps) {
  return (
    <div className="app-shell">
      <div className="app-shell__frame">
        <aside className="app-shell__sidebar">
          <div className="app-shell__brand">
            <img className="app-shell__brand-image" src={casebeeLogo} alt="Casebee" />
          </div>
          {user && onLogout ? <div className="app-shell__account">
            <span>{user.displayName}</span>
            <div className="app-shell__account-actions">
              <Button variant="secondary" size="small" type="button" disabled={logoutPending} aria-busy={logoutPending} onClick={() => void onLogout()}>
                {logoutPending ? '正在登出…' : logoutError ? '重試登出' : '登出'}
              </Button>
            </div>
            {logoutError ? <p role="alert">{logoutError}</p> : null}
          </div> : null}

          <div className="app-shell__section">
            <span className="app-shell__section-label">主選單</span>
            <nav className="app-shell__nav" aria-label="Primary navigation">
              {navigationItems.map((item) => (
                <button key={item.id} type="button" className={activePage === item.id ? 'app-shell__nav-link app-shell__nav-link--active' : 'app-shell__nav-link'} onClick={() => onNavigate(item.id)}>
                  {item.label}
                </button>
              ))}
            </nav>
          </div>

          <div className="app-shell__section">
            <span className="app-shell__section-label">平台連接</span>
            <div className="app-shell__platforms">
              {platformConnections.map((item) => (
                <div key={item.label} className="app-shell__platform-row">
                  <span>{item.label}</span>
                  {activePage !== 'settings' || item.label === 'Instagram' ?
                    <span className="app-shell__platform-status">{workspacePreviewEnabled && item.label !== 'Instagram' ? '停用' : item.status}</span> : null}
                </div>
              ))}
            </div>
          </div>
        </aside>

        <main className="app-shell__main">
          {workspacePreviewEnabled ? <div className="demo-banner" role="status">
            登入體驗 · 合成示範資料。畫面中的 Gmail／LINE 訊息為示意，平台連線已停用。操作只保留在此分頁，請勿輸入私人資料。
          </div> : null}
          {isDemoMode ? <div className="demo-banner" role="status">公開互動式 Demo｜合成資料，只保留目前分頁狀態；不連線正式 API、資料庫或外部服務。</div> : null}
          {children}
        </main>
      </div>
    </div>
  );
}
