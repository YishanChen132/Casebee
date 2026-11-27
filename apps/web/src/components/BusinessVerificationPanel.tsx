import {useEffect, useRef, useState} from 'react';
import type {BusinessVerificationRequest, BusinessVerificationResult} from '@casebee/shared';
import {enrichBusinessRisk, getBusinessVerification} from '../services/api';
import {businessTaxIdCandidates} from './businessTaxIdCandidates';

interface BusinessVerificationPanelProps {
  customerId: string | null;
  customerName: string | null;
  texts: string[];
  context?: BusinessVerificationRequest['context'];
  disabledReason?: string;
}

const outcomeLabels = {
  success: '官方登記查詢成功',
  not_found: '官方查無資料',
  error: '查詢失敗',
  not_queried: '未執行查詢',
  mock: '模擬結果（非官方）',
};

function formatTime(value: string | null | undefined) {
  return value ? new Date(value).toLocaleString('zh-TW') : '無紀錄';
}

export function BusinessVerificationPanel(props: BusinessVerificationPanelProps) {
  // A new owner/context must never inherit a previous operator confirmation or pending result.
  return <VerificationForm key={JSON.stringify([props.customerId, props.customerName, props.context])} {...props} />;
}

function VerificationForm({customerId, customerName, texts, context, disabledReason}: BusinessVerificationPanelProps) {
  const [taxId, setTaxId] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [result, setResult] = useState<BusinessVerificationResult | null>(null);
  const [status, setStatus] = useState('');
  const [pending, setPending] = useState(false);
  const active = useRef(false);
  const requestVersion = useRef(0);
  const candidates = businessTaxIdCandidates(texts);
  const enabled = Boolean(customerId && customerName && !disabledReason);

  useEffect(() => {
    active.current = true;
    const version = ++requestVersion.current;
    if (customerId && enabled) {
      setStatus('讀取既有驗證紀錄中...');
      getBusinessVerification(customerId).then((value) => {
        if (active.current && version === requestVersion.current) {
          setResult(value);
          setStatus('');
        }
      }).catch((error: unknown) => {
        if (active.current && version === requestVersion.current) {
          setStatus(error instanceof Error ? error.message : '驗證紀錄讀取失敗，可手動重試查詢。');
        }
      });
    }
    return () => { active.current = false; ++requestVersion.current; };
  }, [customerId, enabled]);

  const submit = async () => {
    if (!enabled || !customerId || !confirmed || !/^[0-9]{8}$/.test(taxId) || pending) return;
    const version = ++requestVersion.current;
    setPending(true);
    setConfirmed(false);
    setStatus('查詢中...');
    try {
      const value = await enrichBusinessRisk({customerId, taxId, confirmed: true, ...(context ? {context} : {})});
      if (active.current && version === requestVersion.current) {
        setResult(value);
        setStatus('查詢已完成，請確認下方結果與資料來源。');
      }
    } catch (error) {
      if (active.current && version === requestVersion.current) {
        setStatus(error instanceof Error ? error.message : '查詢失敗，請重新確認後重試。');
      }
    } finally {
      if (active.current && version === requestVersion.current) setPending(false);
    }
  };

  const attempt = result?.attempt;
  const profile = result?.profile;
  const changeTaxId = (value: string) => { setTaxId(value); setConfirmed(false); };

  return (
    <section className="detail-section detail-edit-section business-verification-panel">
      <h3>商工登記查詢</h3>
      <div className="detail-grid">
        <span>原始客戶</span><strong>{customerName ?? '尚無原始客戶'}</strong>
        <span>Customer ID</span><strong>{customerId ?? '未指派'}</strong>
      </div>
      <p>僅查詢此原始客戶，不沿用身分別名或額外案件連結的客戶。</p>
      {!enabled ? <p>{disabledReason || '無法確認原始客戶，暫停查詢。'}</p> : null}
      <fieldset disabled={!enabled || pending}>
        <legend>人工確認統編與客戶歸屬</legend>
        {candidates.length > 0 ? (
          <label>訊息中有標示的候選統編（不代表此客戶）
            <select value={candidates.includes(taxId) ? taxId : ''} onChange={(event) => changeTaxId(event.target.value)}>
              <option value="">請自行選擇候選或手動輸入</option>
              {candidates.map((candidate) => <option key={candidate} value={candidate}>{candidate}</option>)}
            </select>
          </label>
        ) : <p>無標示統編的候選資料，請向客戶確認後手動輸入。</p>}
        <label>欲確認的統編（八位數字）
          <input inputMode="numeric" value={taxId} onChange={(event) => changeTaxId(event.target.value)} placeholder="請輸入八位統編" />
        </label>
        {taxId && !/^[0-9]{8}$/.test(taxId) ? <p>統編必須為八位數字。</p> : null}
        <label className="business-verification-panel__confirmation">
          <input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} />
          我已人工確認統編 {taxId || '（尚未輸入）'} 屬於上述客戶 {customerName}（{customerId}），同意查詢並儲存結果。
        </label>
        <button type="button" disabled={!confirmed || !/^[0-9]{8}$/.test(taxId)} onClick={() => void submit()}>{pending ? '查詢中...' : '確認並查詢 / 重試'}</button>
      </fieldset>
      {status ? <p role="status">{status}</p> : null}
      <div className="detail-grid">
        <span>最近確認查詢的統編</span><strong>{attempt?.taxId ?? '尚無確認紀錄'}</strong>
        <span>最近查詢結果</span><strong>{attempt ? outcomeLabels[attempt.outcome] : '尚無查詢紀錄（不代表已驗證）'}</strong>
        <span>要求來源</span><strong>{attempt?.requestedProvider === 'mock' ? 'mock 模擬（非官方）' : attempt?.requestedProvider ?? '無紀錄'}</strong>
        <span>是否實際發出請求</span><strong>{attempt ? (attempt.requestOccurred ? '是' : '否') : '無紀錄'}</strong>
        <span>查詢開始時間</span><strong>{formatTime(attempt?.startedAt)}</strong>
        <span>查詢完成時間</span><strong>{formatTime(attempt?.completedAt)}</strong>
        <span>錯誤代碼</span><strong>{attempt?.errorCode ?? '無'}</strong>
      </div>
      {attempt?.retained ? <p><strong>保留上次已知資料：以下登記資料不是本次查詢的新結果，可能已過期，且可能與本次統編不同。</strong></p> : null}
      {profile ? (
        <div className="detail-grid">
          <span>登記名稱</span><strong>{profile.businessName}</strong>
          <span>登記統編</span><strong>{profile.businessAccountingNo ?? '未提供'}</strong>
          <span>登記狀態</span><strong>{profile.statusDesc ?? '未提供'}</strong>
          <span>登記資料來源</span><strong>{profile.source === 'mock' ? 'mock 模擬（非官方）' : 'GCIS 官方登記資料'}</strong>
          <span>資料擷取時間 fetchedAt</span><strong>{formatTime(profile.fetchedAt)}</strong>
          <span>登記最後異動日 lastChangeDate</span><strong>{profile.lastChangeDate ?? '未提供'}</strong>
        </div>
      ) : <p>目前沒有可顯示的登記資料。</p>}
      {attempt?.outcome === 'mock' || profile?.source === 'mock' ? <p><strong>模擬資料僅供測試，不是官方驗證結果。</strong></p> : null}
      <p>商工登記資料不代表聯絡人身分、客戶歸屬、付款能力或交易安全已獲驗證。擷取時間不等於官方資料更新日期。</p>
    </section>
  );
}
