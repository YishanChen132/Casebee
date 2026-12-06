import {useCallback, useEffect, useRef, useState} from 'react';
import type {RagExample, RuleScheduleStatus} from '@casebee/shared';
import {authRequired, getMessageExclusionRules, getRagExamples, getRuleStatus, gmailWorkspaceEnabled, lineWorkspaceEnabled, usesSyntheticWorkspace, workspacePreviewEnabled, runRules, updateMessageExclusionRule, type AuthUser, type MessageExclusionRule} from '../services/api';
import {SettingsReferenceCases} from './SettingsReferenceCases';
import {SettingsPlatformConnections} from './SettingsPlatformConnections';
import {Button} from '../components/ui/Button';
import type {GuideStart} from '../components/layout/FirstRunOnboarding';
import {displayText} from '../utils/displayText';

export type SettingsSection = 'platform' | 'rules' | 'exclusions' | 'rag' | 'guide' | 'account';

export function SettingsPage({activeSection, onSectionChange, onOpenGuide, account}: {
  activeSection: SettingsSection;
  onSectionChange: (section: SettingsSection) => void;
  onOpenGuide?: (start: GuideStart) => void;
  account?: {
    user: Pick<AuthUser, 'displayName' | 'email'>;
    onLogout: () => Promise<void>;
    logoutPending: boolean;
    logoutError: string;
  };
}) {
  const [ruleRunStatus, setRuleRunStatus] = useState('尚未執行');
  const [ruleStatus, setRuleStatus] = useState<RuleScheduleStatus | null>();
  const [ragExamples, setRagExamples] = useState<RagExample[]>([]);
  const [ragLoadState, setRagLoadState] = useState<'loading' | 'ready' | 'error'>('loading');
  const ragRequest = useRef(0);
  const [exclusionRules, setExclusionRules] = useState<MessageExclusionRule[]>([]);
  const [exclusionRuleStatus, setExclusionRuleStatus] = useState('寄件者排除規則讀取中');
  const loadReferenceCases = useCallback(async () => {
    const request = ++ragRequest.current;
    setRagLoadState('loading');
    try {
      const examples = await getRagExamples();
      if (request !== ragRequest.current) return;
      setRagExamples(examples);
      setRagLoadState('ready');
    } catch {
      if (request === ragRequest.current) setRagLoadState('error');
    }
  }, []);

  useEffect(() => {
    void loadReferenceCases();
    getRuleStatus().then(setRuleStatus).catch(() => setRuleStatus(null));
    getMessageExclusionRules()
      .then((items) => {
        setExclusionRules(items);
        setExclusionRuleStatus(`已載入 ${items.length} 筆寄件者排除規則`);
      })
      .catch(() => setExclusionRuleStatus('無法讀取寄件者排除規則'));
  }, [loadReferenceCases]);

  const handleRunRules = async () => {
    try {
      const result = await runRules();
      setRuleRunStatus(`已檢查 ${result.checkedCount} 個需追蹤案件，新增 ${result.createdCount} 則未回覆逾時提醒。`);
      const status = await getRuleStatus();
      setRuleStatus(status);
    } catch (error) {
      setRuleRunStatus(error instanceof Error ? error.message : '規則檢查失敗');
    }
  };

  const handleToggleExclusionRule = async (id: string, isActive: boolean) => {
    setExclusionRuleStatus(isActive ? '啟用寄件者排除規則中...' : '停用寄件者排除規則中...');
    try {
      const rule = await updateMessageExclusionRule(id, isActive);
      setExclusionRules((current) => current.map((item) => (item.id === rule.id ? rule : item)));
      setExclusionRuleStatus(isActive ? '已重新啟用寄件者排除規則。' : '已停用寄件者排除規則；不會自動恢復歷史郵件。');
    } catch (error) {
      setExclusionRuleStatus(error instanceof Error ? error.message : '更新寄件者排除規則失敗');
    }
  };

  const sections: Array<[SettingsSection, string]> = [
    ['platform', '平台連接'], ['rules', '提醒規則'], ['exclusions', '寄件者排除規則'], ['rag', '參考案例管理'],
  ];
  if (onOpenGuide) sections.push(['guide', '使用教學']);
  if (account) sections.push(['account', '帳號']);
  const canRunReplyCheck = !authRequired && !usesSyntheticWorkspace;
  const replyCheckMode = usesSyntheticWorkspace ? '預先產生的示範提醒' : canRunReplyCheck ? '手動檢查' : '尚未開放檢查';
  const replyThreshold = ruleStatus ? `距最後一則訊息滿 ${ruleStatus.thresholdHours} 小時`
    : ruleStatus === null ? '無法讀取提醒門檻' : '讀取提醒門檻中…';

  return (
    <div className="page-stack">
      <header className="page-header">
        <div>
          <h1>設定</h1>
          <p>{usesSyntheticWorkspace ? (workspacePreviewEnabled ? '合成示範：外部整合與持久化設定均已停用。' : '公開 Demo：外部整合與持久化設定均已停用。') : '平台授權、AI Key、提醒規則與部署環境設定。'}</p>
        </div>
      </header>

      <nav className="settings-section-nav" aria-label="設定分類">
        {sections.map(([id, label]) => (
          <button key={id} type="button" className={activeSection === id ? 'settings-section-nav__button settings-section-nav__button--active' : 'settings-section-nav__button'} aria-current={activeSection === id ? 'page' : undefined} onClick={() => onSectionChange(id)}>{label}</button>
        ))}
      </nav>
      <section className="settings-grid" data-settings-section={activeSection}>
        <article className="page-card system-health-card">
          <h2>系統健康總覽</h2>
          <div className="health-grid">
            <div><span>未回覆逾時提醒</span><strong>{replyCheckMode}</strong><span>{replyThreshold}</span></div>
            <div><span>RAG 案例</span><strong>{ragExamples.filter((item) => item.isActive).length} 啟用</strong></div>
          </div>
        </article>
        <SettingsPlatformConnections />
        <article className="page-card knowledge-card settings-section settings-section--rules">
          <h2>提醒規則</h2>
          <p>檢查需追蹤的案件時，如果距最後一則訊息已達門檻，且沒有未處理的同類提醒，系統就會新增提醒。</p>
          <div className="knowledge-list">
            <div>
              <strong>未回覆逾時提醒</strong>
              <span>{replyThreshold}</span>
            </div>
            <div>
              <strong>{replyCheckMode}</strong>
              <span>{usesSyntheticWorkspace ? '目前顯示示範提醒。'
                : canRunReplyCheck ? '沒有自動排程。請點選下方按鈕立即檢查。'
                : '此工作區沒有未回覆逾時的自動排程，也未開放手動檢查。'}</span>
              {gmailWorkspaceEnabled ? <span>同步 Gmail 時仍會檢查缺少資料、交期風險等案件提醒。</span> : null}
            </div>
          </div>
          {canRunReplyCheck ? <div className="integration-actions integration-actions--left">
            <button type="button" onClick={handleRunRules}>檢查未回覆逾時</button>
            <p role="status">{ruleRunStatus}</p>
          </div> : null}
        </article>
        <article className="page-card knowledge-card settings-section settings-section--exclusions">
          <h2>寄件者排除規則</h2>
          <p>{exclusionRuleStatus}</p>
          <p>停用規則只會停止未來自動略過，不會大量恢復歷史郵件。</p>
          <div className="rag-example-list">
            {exclusionRules.length > 0 ? exclusionRules.map((rule) => (
              <article key={rule.id} className={rule.isActive ? '' : 'rag-example--inactive'}>
                <strong>{displayText(rule.matchValue, '未知寄件者')}</strong>
                <span>{rule.platform}・{rule.matchType}・{rule.isActive ? '啟用' : '停用'}</span>
                <small>原因：{displayText(rule.reason, '未記錄原因')}</small>
                <small>來源訊息：{rule.sourceMessageId ?? '未記錄'}・更新 {new Date(rule.updatedAt).toLocaleString('zh-TW')}</small>
                {!usesSyntheticWorkspace ? <button type="button" onClick={() => void handleToggleExclusionRule(rule.id, !rule.isActive)}>{rule.isActive ? '停用規則' : '重新啟用'}</button> : null}
              </article>
            )) : <p>目前沒有寄件者排除規則。</p>}
          </div>
        </article>
        {onOpenGuide ? <article className="page-card settings-section settings-section--guide">
          <h2>使用教學</h2>
          <p>重看平台串接步驟，或直接認識工作區的四個主要頁面。</p>
          <div className="settings-guide-actions">
            <Button variant="secondary" type="button" onClick={() => onOpenGuide({kind: 'platform', platform: 'Gmail'})}>Gmail 串接教學</Button>
            {(!gmailWorkspaceEnabled || lineWorkspaceEnabled) ? <Button variant="secondary" type="button" onClick={() => onOpenGuide({kind: 'platform', platform: 'LINE'})}>LINE 串接教學</Button> : null}
            <Button type="button" onClick={() => onOpenGuide({kind: 'tour'})}>開始工作區導覽</Button>
          </div>
        </article> : null}
        <SettingsReferenceCases examples={ragExamples} loadState={ragLoadState} onReload={loadReferenceCases}
          onCreated={(item) => setRagExamples((current) => [item, ...current])}
          onUpdated={(item) => setRagExamples((current) => current.map((example) => example.id === item.id ? item : example))} />
        {activeSection === 'account' && account ? <article className="page-card settings-account" aria-labelledby="settings-account-title">
          <div className="settings-account__row">
            <div>
              <h2 id="settings-account-title">帳號資訊</h2>
              <strong>{account.user.displayName}</strong>
              {account.user.email ? <p>{account.user.email}</p> : null}
            </div>
            <Button variant="secondary" type="button" disabled={account.logoutPending} aria-busy={account.logoutPending} onClick={() => void account.onLogout()}>
              {account.logoutPending ? '正在登出…' : account.logoutError ? '重試登出' : '登出'}
            </Button>
          </div>
          {account.logoutError ? <p role="alert">{account.logoutError}</p> : null}
        </article> : null}
      </section>
    </div>
  );
}
