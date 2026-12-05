import {useEffect, useRef, useState} from 'react';
import {normalizeDeliverables} from '@casebee/shared';
import type {CaseDetail, CaseRecord, CaseStatus, Deliverable} from '@casebee/shared';
import {getCaseDetail, gmailWorkspaceEnabled, markCaseNonCase, resolveAlert, updateCase} from '../services/api';
import type {NavigateToPage} from '../App';
import {displayText} from '../utils/displayText';
import {CrossPlatformLinkPanel} from './CrossPlatformLinkPanel';
import {SimilarCasesList} from './SimilarCasesList';
import {Button} from './ui/Button';
import {useModalA11y} from '../hooks/useModalA11y';

const caseStatuses: CaseStatus[] = ['潛在詢問', '需求確認中', '已報價', '等待回覆', '已確認合作', '進行中', '等待素材', '待修改', '待交付', '已完成', '已流失'];
const fieldLabels: Record<string, string> = {
  clientName: '客戶名稱', customerName: '客戶名稱', projectItem: '專案項目', project_item: '專案項目',
  quoteAmount: '預算 / 報價金額', quote_amount: '預算 / 報價金額', expectedDeadline: '預期到期時間', expected_deadline: '預期到期時間',
  required_materials: '必要素材', submission_deadline: '交稿期限', publish_deadline: '發布 / 上線期限', next_action: '下一步',
  scope: '工作範圍', deliverables: '交付項目', platform: '聯絡平台',
};

type EditableDeliverable = Deliverable & Record<string, unknown>;

function formatMoney(value: number | null) { return value === null ? '未填' : `NT$ ${value.toLocaleString('zh-TW')}`; }
function formatRiskLevel(level: string) { return ({normal: '一般', warning: '需注意', danger: '高風險'} as Record<string, string>)[level] ?? level; }
function formatDeliverable(item: Deliverable) { return `${item.quantity ?? ''}${item.unit ?? ''}${item.quantity || item.unit ? ' ' : ''}${item.name}`.trim(); }
function formatDeliverables(value: Deliverable[] | null) { return value === null ? '未填' : value.length > 0 ? value.map(formatDeliverable).join('、') : '無交付項目'; }
function copyDeliverables(value: Deliverable[] | null): EditableDeliverable[] { return value?.map((item) => ({...item})) ?? []; }
function normalizeEditedDeliverables(value: EditableDeliverable[]) {
  const normalized = normalizeDeliverables(value);
  return normalized?.map((item, index) => ({...value[index], ...item})) ?? null;
}
function formatBackendText(text: string) { return Object.entries(fieldLabels).reduce((current, [field, label]) => current.replaceAll(field, label), text); }

interface CaseDrawerProps {
  caseId: string;
  initialCase?: CaseRecord;
  guidePreview?: boolean;
  onClose: () => void;
  onNavigate?: NavigateToPage;
  onUpdated?: (updatedCase: CaseRecord) => void;
}

export function CaseDrawer({caseId, initialCase, guidePreview = false, onClose, onNavigate, onUpdated}: CaseDrawerProps) {
  const [detail, setDetail] = useState<CaseDetail | null>(null);
  const [error, setError] = useState('');
  const [isEditing, setIsEditing] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState('');
  const [alertMessage, setAlertMessage] = useState('');
  const [resolvingAlertId, setResolvingAlertId] = useState<string | null>(null);
  const [editStatus, setEditStatus] = useState<CaseStatus>('潛在詢問');
  const [editQuoteAmount, setEditQuoteAmount] = useState('');
  const [editExpectedDeadline, setEditExpectedDeadline] = useState('');
  const [editDeliverables, setEditDeliverables] = useState<EditableDeliverable[]>([]);
  const [deliverablesTouched, setDeliverablesTouched] = useState(false);
  const [editSummary, setEditSummary] = useState('');
  const panelRef = useRef<HTMLDivElement>(null);

  const resetEditFields = (next: CaseDetail) => {
    setEditStatus(next.case.status);
    setEditQuoteAmount(next.case.quoteAmount === null ? '' : String(next.case.quoteAmount));
    setEditExpectedDeadline(next.case.expectedDeadline ?? '');
    setEditDeliverables(copyDeliverables(next.case.deliverables));
    setDeliverablesTouched(false);
    setEditSummary(displayText(next.case.summary, '', {preserveLines: true}));
  };

  useModalA11y(!guidePreview, panelRef, () => requestClose());

  useEffect(() => {
    let current = true;
    setDetail(null);
    setError('');
    getCaseDetail(caseId).then((next) => {
      if (current) { setDetail(next); resetEditFields(next); }
    }).catch((caughtError: unknown) => {
      if (current) setError(caughtError instanceof Error ? caughtError.message : '案件資料載入失敗');
    });
    return () => { current = false; };
  }, [caseId]);

  function hasUnsavedChanges() {
    if (!detail || !isEditing) return false;
    return editStatus !== detail.case.status || editQuoteAmount !== (detail.case.quoteAmount === null ? '' : String(detail.case.quoteAmount)) ||
      editExpectedDeadline !== (detail.case.expectedDeadline ?? '') || editSummary !== displayText(detail.case.summary, '', {preserveLines: true}) || deliverablesTouched;
  }

  function requestClose() {
    if (!hasUnsavedChanges() || window.confirm('案件仍有未儲存修改，確定關閉並捨棄修改？')) onClose();
  }

  const refreshDetail = async () => {
    const next = await getCaseDetail(caseId);
    setDetail(next);
    resetEditFields(next);
    onUpdated?.(next.case);
  };

  const handleSave = async () => {
    if (!detail) return;
    const quoteAmount = editQuoteAmount.trim() ? Number(editQuoteAmount) : null;
    if (quoteAmount !== null && (!Number.isFinite(quoteAmount) || quoteAmount < 0)) { setSaveMessage('報價金額需為 0 以上數字。'); return; }
    const deliverables = deliverablesTouched ? normalizeEditedDeliverables(editDeliverables) : null;
    if (deliverablesTouched && deliverables === null) { setSaveMessage('請確認每個交付項目都有名稱，數量需為 0 以上數字。'); return; }
    setIsSaving(true);
    setSaveMessage('儲存中...');
    try {
      const updated = await updateCase(caseId, {status: editStatus, quoteAmount, expectedDeadline: editExpectedDeadline.trim() || null, ...(deliverablesTouched ? {deliverables} : {}), summary: editSummary.trim()});
      setDetail((current) => current ? {...current, case: updated} : current);
      onUpdated?.(updated);
      setIsEditing(false);
      setDeliverablesTouched(false);
      setSaveMessage('已儲存案件資料。');
    } catch (caughtError) {
      setSaveMessage(caughtError instanceof Error ? caughtError.message : '儲存失敗。');
    } finally { setIsSaving(false); }
  };

  const handleResolveAlert = async (alertId: string) => {
    setResolvingAlertId(alertId);
    setAlertMessage('處理提醒中...');
    try {
      const updated = await resolveAlert(alertId);
      setDetail((current) => current ? {...current, alerts: current.alerts.map((alert) => alert.id === updated.id ? updated : alert)} : current);
      setAlertMessage('提醒已標記為已處理。');
    } catch (caughtError) { setAlertMessage(caughtError instanceof Error ? caughtError.message : '提醒處理失敗。'); }
    finally { setResolvingAlertId(null); }
  };

  const handleMarkNonCase = async () => {
    if (!detail) return;
    const confirmed = window.confirm(`確認將案件移至非商業信件？\n\n案件：${detail.case.code}\n關聯郵件數量：${detail.messages.length}\n\n不會刪除 Case、Message 或 Extraction。`);
    if (!confirmed) return;
    try { await markCaseNonCase(caseId, '使用者手動歸類為非商業信件'); onUpdated?.(detail.case); onClose(); }
    catch (caughtError) { setSaveMessage(caughtError instanceof Error ? caughtError.message : '移至非商業信件失敗。'); }
  };

  const headerCase = detail?.case ?? initialCase;

  return (
    <aside className={`case-drawer case-modal${guidePreview ? ' case-drawer--guide' : ''}`} inert={guidePreview || undefined} aria-label="案件詳情">
      <button className="case-drawer__backdrop" type="button" onClick={requestClose} aria-label="關閉案件詳情" />
      <div ref={panelRef} className="case-drawer__panel case-modal__panel" role="dialog" aria-modal="true" aria-labelledby="case-drawer-title" tabIndex={-1}>
        <div className="case-drawer__header case-modal__header">
          <div><span>{headerCase?.code ?? '案件詳情'}・{displayText(headerCase?.title, '待釐清需求')}</span><h2 id="case-drawer-title">{displayText(headerCase?.customerName, '案件詳情')}</h2></div>
          <Button variant="ghost" className="case-modal__close" type="button" onClick={requestClose} aria-label="關閉案件詳情">×</Button>
        </div>
        {error ? <p className="case-drawer__error">{error}</p> : null}
        {!detail && !error ? <p className="case-modal__loading">載入案件內容中...</p> : null}
        {detail ? <div className="case-drawer__body case-modal__body">
          <section className="detail-section detail-section--hero">
            <div className="case-overview-heading"><div><h3>案件概況</h3></div><span className={`risk-badge risk-badge--${detail.case.riskLevel}`}>{formatRiskLevel(detail.case.riskLevel)}</span></div>
            <div className="detail-grid" data-onboarding-target={guidePreview ? 'case-overview' : undefined}><span>客戶</span><strong>{displayText(detail.case.customerName, '未命名案件')}</strong><span>階段／狀態</span><strong>{detail.case.caseStage}／{detail.case.status}</strong><span>來源</span><strong>{detail.case.platform}</strong></div>
            <div className="case-overview-facts" data-onboarding-target={guidePreview ? 'case-overview' : undefined}><div><span>摘要</span><p style={{whiteSpace: 'pre-line'}}>{displayText(detail.case.summary, '尚無摘要', {preserveLines: true})}</p></div><div><span>報價</span><strong>{formatMoney(detail.case.quoteAmount)}</strong></div><div><span>期限</span><strong>{detail.case.expectedDeadline ?? '未填'}</strong></div><div><span>交付項目</span><strong>{formatDeliverables(detail.case.deliverables)}</strong></div></div>
            <div className="detail-action-row">
              {onNavigate && detail.messages[0] ? <Button type="button" variant="secondary" size="small" onClick={() => { onClose(); onNavigate('messages', {messageId: detail.messages[0].id}); }}>回看來源訊息</Button> : null}
              {onNavigate ? <Button type="button" variant="secondary" size="small" onClick={() => { onClose(); onNavigate('customers', {customerId: detail.case.customerId}); }}>查看客戶資料</Button> : null}
              <Button type="button" variant="ghost" size="small" className="case-secondary-danger" onClick={() => void handleMarkNonCase()}>移至非商業信件</Button>
            </div>
            {saveMessage && !isEditing ? <p role="status">{saveMessage}</p> : null}
          </section>

          {detail.alerts.filter((alert) => !alert.resolvedAt).length > 0 ? <section className="detail-section case-pending-section"><h3>待處理事項</h3>{detail.alerts.filter((alert) => !alert.resolvedAt).map((alert) => <article key={alert.id} className={`pending-item pending-item--${alert.severity}`}><div><strong>{alert.title}</strong><p>{formatBackendText(alert.message)}</p></div><Button type="button" variant="secondary" size="small" onClick={() => void handleResolveAlert(alert.id)} disabled={resolvingAlertId === alert.id}>{resolvingAlertId === alert.id ? '處理中...' : '標記已處理'}</Button></article>)}{alertMessage ? <p role="status">{alertMessage}</p> : null}</section> : null}

          {isEditing ? <section className="detail-section detail-edit-section"><h3>編輯案件</h3>
            <label>狀態<select value={editStatus} onChange={(event) => setEditStatus(event.target.value as CaseStatus)}>{caseStatuses.map((status) => <option key={status} value={status}>{status}</option>)}</select></label>
            <label>預算 / 報價金額<input inputMode="numeric" value={editQuoteAmount} onChange={(event) => setEditQuoteAmount(event.target.value)} /></label>
            <label>預期到期時間<input value={editExpectedDeadline} onChange={(event) => setEditExpectedDeadline(event.target.value)} /></label>
            <div className="deliverables-field"><span>交付項目</span><div className="deliverables-editor">{editDeliverables.length > 0 ? editDeliverables.map((item, index) => <div key={index} className="deliverable-editor-row"><label>名稱<input value={item.name} onChange={(event) => { setDeliverablesTouched(true); setEditDeliverables((current) => current.map((entry, entryIndex) => entryIndex === index ? {...entry, name: event.target.value} : entry)); }} /></label><label>數量<input type="number" min="0" value={item.quantity ?? ''} onChange={(event) => { setDeliverablesTouched(true); setEditDeliverables((current) => current.map((entry, entryIndex) => entryIndex === index ? {...entry, quantity: event.target.value === '' ? null : Number(event.target.value)} : entry)); }} /></label><label>單位<input value={item.unit ?? ''} onChange={(event) => { setDeliverablesTouched(true); setEditDeliverables((current) => current.map((entry, entryIndex) => entryIndex === index ? {...entry, unit: event.target.value || null} : entry)); }} /></label><Button type="button" variant="ghost" size="small" onClick={() => { setDeliverablesTouched(true); setEditDeliverables((current) => current.filter((_, entryIndex) => entryIndex !== index)); }}>移除</Button></div>) : <p>尚未設定交付項目。</p>}<Button type="button" variant="secondary" size="small" onClick={() => { setDeliverablesTouched(true); setEditDeliverables((current) => [...current, {name: '', quantity: null, unit: null}]); }}>新增項目</Button></div></div>
            <label>案件摘要<textarea value={editSummary} onChange={(event) => setEditSummary(event.target.value)} /></label>
            <div className="detail-action-row detail-edit-actions"><Button type="button" onClick={() => void handleSave()} disabled={isSaving}>{isSaving ? '儲存中...' : '儲存案件資料'}</Button><Button type="button" variant="secondary" onClick={() => { resetEditFields(detail); setIsEditing(false); setSaveMessage(''); }}>取消</Button></div>{saveMessage ? <p role="status">{saveMessage}</p> : null}
          </section> : <div className="case-edit-entry"><Button type="button" variant="secondary" onClick={() => { setSaveMessage(''); setIsEditing(true); }}>編輯案件</Button></div>}

          {!gmailWorkspaceEnabled ? <details className="case-detail-disclosure case-detail-disclosure--linking"><summary>跨平台關聯與審核 <small>低頻操作，展開後管理連結</small></summary><CrossPlatformLinkPanel key={caseId} caseId={caseId} hideDemoTechnicalDetails onChanged={() => void refreshDetail()} /></details> : null}
          <details className="case-detail-disclosure"><summary>訊息紀錄 <small>{detail.messages.length} 則</small></summary>{detail.messages.length > 0 ? detail.messages.map((message) => <article key={message.id} className="detail-card"><strong>{displayText(message.senderName, '未命名')}・{message.platform}</strong><p style={{whiteSpace: 'pre-line'}}>{displayText(message.text, '', {preserveLines: true})}</p><small>{new Date(message.timestamp).toLocaleString('zh-TW')}</small></article>) : <p>尚無訊息紀錄。</p>}</details>
          <details className="case-detail-disclosure"><summary>AI 擷取與建議回覆 <small>{detail.aiExtractions.length} 筆</small></summary>{detail.aiExtractions.length > 0 ? detail.aiExtractions.map((extraction, index) => <article key={`${extraction.intent}-${index}`} className="detail-card"><strong>{extraction.intent}</strong><p>交付項目：{formatDeliverables(extraction.deliverables)}</p><p style={{whiteSpace: 'pre-line'}}>{displayText(extraction.summary, '尚無摘要', {preserveLines: true})}</p><blockquote>{displayText(extraction.suggestedReply, '', {preserveLines: true})}</blockquote></article>) : <p>尚無 AI 擷取資料。</p>}</details>
          <SimilarCasesList items={detail.similarCases} />
        </div> : null}
      </div>
    </aside>
  );
}
