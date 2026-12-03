import {useEffect, useRef, useState} from 'react';
import {normalizeDeliverables} from '@casebee/shared';
import type {CrossPlatformLinkContext, MessageEvent} from '@casebee/shared';
import {authRequired, usesSyntheticWorkspace, workspacePreviewEnabled, linkingApi} from '../services/api';

interface CrossPlatformLinkPanelProps {
  customerId?: string;
  caseId?: string;
  messageId?: string;
  onChanged?: () => void | Promise<void>;
  hideDemoTechnicalDetails?: boolean;
}

function formatReviewField(field: string) {
  const labels: Record<string, string> = {
    quoteAmount: '報價',
    deliverables: '交付項目',
    missingFields: '缺少資料',
    caseStatus: '案件狀態',
    requiredMaterials: '必要素材',
  };
  return labels[field] ?? field;
}

export function CrossPlatformLinkPanel({customerId, caseId, messageId, onChanged, hideDemoTechnicalDetails = false}: CrossPlatformLinkPanelProps) {
  const [token, setToken] = useState('');
  const [ctx, setContext] = useState<CrossPlatformLinkContext | null>(null);
  const [sourceId, setSourceId] = useState('');
  const [customerTargetId, setCustomerTargetId] = useState(customerId ?? '');
  const [caseTargetId, setCaseTargetId] = useState(caseId ?? '');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [edit, setEdit] = useState<{id: string; version: number; value: string} | null>(null);
  const generation = useRef(0);

  useEffect(() => {
    generation.current += 1;
    setContext(null);
    setSourceId('');
    setCustomerTargetId(customerId ?? '');
    setCaseTargetId(caseId ?? '');
    setNotice('');
    setEdit(null);
    setBusy(false);
    if (usesSyntheticWorkspace || authRequired) {
      let active = true;
      void linkingApi.context(usesSyntheticWorkspace ? 'demo' : undefined).then((next) => {
        if (active) setContext(next);
      }).catch(() => {
        if (active) setNotice(authRequired ? '登入狀態已失效，請重新登入後再操作。' : 'Demo 連結資料載入失敗。');
      });
      return () => {active = false; generation.current += 1;};
    }
    return () => { generation.current += 1; };
  }, [customerId, caseId, messageId]);

  const source = ctx?.messages.find((message) => !message.excludedAt && message.id === (messageId ?? sourceId));
  const customerTarget = ctx?.customers.find((customer) => customer.id === customerTargetId);
  const caseTarget = ctx?.cases.find((item) => !item.excludedAt && item.id === caseTargetId);
  const showTechnicalDetails = !(usesSyntheticWorkspace && hideDemoTechnicalDetails);
  const caseLabel = (id: string | null | undefined) => {
    if (!id) return '無';
    const item = ctx?.cases.find((candidate) => candidate.id === id);
    return item ? (showTechnicalDetails ? `${item.platform} / ${item.code} / ${item.title} (${item.id})` : `${item.platform} / ${item.title}`) : '不在授權資料範圍';
  };
  const customerLabel = (id: string | null) => {
    if (!id) return '無';
    const item = ctx?.customers.find((candidate) => candidate.id === id);
    return item ? (showTechnicalDetails ? `${item.platform} / ${item.name} (${item.id})` : `${item.platform} / ${item.name}`) : '不在授權資料範圍';
  };
  const sourceLabel = (message: MessageEvent) =>
    showTechnicalDetails
      ? `${message.platform} / 寄件者 ID：${message.senderId} / 連線：${message.connectionId ?? '無'} / 對話：${message.conversationType ?? '未記錄'} ${message.externalConversationId ?? message.threadId} / 訊息：${message.id}`
      : `${message.platform} / 對話：${message.conversationType ?? '未記錄'}`;
  const preview = (message: MessageEvent) => (
    <div>
      <span className="status-pill">{message.platform}</span>
      <p>{sourceLabel(message)}</p>
      <p>原始案件（不變）：{caseLabel(message.caseId)}</p>
      <p>{message.text.slice(0, 500)}</p>
    </div>
  );

  const run = async (operation?: () => Promise<unknown>, refreshParent = false) => {
    if (busy || (!usesSyntheticWorkspace && !authRequired && !token.trim())) return;
    const current = ++generation.current;
    setBusy(true);
    setNotice('');
    try {
      if (operation) await operation();
      if (generation.current !== current) return;
      const next = await linkingApi.context(usesSyntheticWorkspace ? 'demo' : authRequired ? undefined : token);
      if (generation.current !== current) return;
      setContext(next);
      setEdit(null);
      setNotice(operation ? '已儲存並重新載入授權資料。' : '已載入授權資料。');
      if (operation && refreshParent) await onChanged?.();
    } catch (error) {
      if (generation.current !== current) return;
      setContext(null);
      setEdit(null);
      setNotice(error instanceof Error ? `連結操作失敗：${token ? error.message.replaceAll(token, '[已隱藏]') : error.message}` : '連結操作失敗。');
    } finally {
      if (generation.current === current) setBusy(false);
    }
  };

  const confirm = (action: string, details: string) => window.confirm(
    `${action}\n\n${details}\n\n別名與附加連結不會覆寫欄位、搬移 ${showTechnicalDetails ? 'message.caseId（case_id）' : '原始案件歸屬'}，也不會合併原始客戶卡片或變更原始統計；目標客戶可檢視關聯訊息。提出佐證後仍須人工審核，採用時才更新目標欄位。解除連結不會還原人工已採用的欄位。`,
  );
  const identityLinks = ctx?.identityLinks.filter((link) => {
    if (customerId) return link.targetCustomerId === customerId || link.originalCustomerId === customerId;
    if (messageId) return link.sourceMessageId === messageId;
    return false;
  }) ?? [];
  const caseLinks = ctx?.caseLinks.filter((link) => {
    if (messageId) return link.messageId === messageId;
    if (caseId) return link.targetCaseId === caseId || link.originalCaseId === caseId;
    return false;
  }) ?? [];
  const observedIdentityLink = source && customerTarget ? ctx?.identityLinks.find((link) =>
    link.platform === source.platform && link.connectionId === (source.connectionId ?? null) &&
    link.senderId === source.senderId && link.targetCustomerId === customerTarget.id) : undefined;
  const observedCaseLink = source && caseTarget ? ctx?.caseLinks.find((link) =>
    link.messageId === source.id && link.targetCaseId === caseTarget.id) : undefined;
  const identityValid = Boolean(source?.senderId.trim() && customerTarget &&
    ctx?.cases.find((item) => item.id === source.caseId)?.customerId !== customerTarget.id &&
    !(customerTarget.platform === source.platform && (customerTarget.connectionId ?? null) === (source.connectionId ?? null) && customerTarget.externalSenderId === source.senderId) &&
    !observedIdentityLink?.active);
  const caseValid = Boolean(source && caseTarget && source.caseId !== caseTarget.id &&
    !observedCaseLink?.active);

  const credential = usesSyntheticWorkspace ? 'demo' : authRequired ? undefined : token;
  return (
    <section className="detail-section cross-platform-link-panel">
       <h3>Linking：客戶身分與案件關聯</h3>
       <p>{usesSyntheticWorkspace ? (workspacePreviewEnabled ? '此處使用合成連結資料；操作只保留在目前分頁，重新整理即恢復。' : '公開 Demo 使用合成連結資料；所有建立、解除與審核操作只保留在目前分頁，重新整理即恢復。') : authRequired ? '已使用目前登入者與 Workspace 權限。關聯資料會由伺服器自動載入，切換客戶、案件或訊息後會重新驗證。' : '須由伺服器啟用並授權操作人員。權杖僅保留於此面板的記憶體，不會儲存。'}</p>
       <p>{showTechnicalDetails ? '別名與附加連結保留原始客戶卡片、case_id 與原始統計，目標客戶可檢視關聯訊息。解除連結不會還原人工已採用的欄位。' : '別名與附加連結保留原始客戶卡片與原始統計，目標客戶可檢視關聯訊息。解除連結不會還原人工已採用的欄位。'}</p>
       {!usesSyntheticWorkspace && !authRequired ? <>
        <label>操作人員權杖
          <input type="password" autoComplete="off" spellCheck={false} value={token} onChange={(event) => {
            generation.current += 1;
            setToken(event.target.value);
            setContext(null);
            setSourceId('');
            setCustomerTargetId(customerId ?? '');
            setCaseTargetId(caseId ?? '');
            setNotice('');
            setEdit(null);
            setBusy(false);
          }} />
        </label>
             <button type="button" disabled={busy || !token.trim()} onClick={() => void run()}>{busy ? '處理中...' : '載入授權資料'}</button>
      </> : null}
      {notice ? <p role="status">{notice}</p> : null}
      {ctx ? <>
         {showTechnicalDetails ? <p>操作人員：{ctx.operatorId}</p> : null}
        {!messageId ? <label>實際來源訊息（不依名稱或 AI 配對）
          <select disabled={busy} value={sourceId} onChange={(event) => setSourceId(event.target.value)}>
            <option value="">選擇已授權訊息</option>
            {ctx.messages.filter((message) => !message.excludedAt).map((message) => <option key={message.id} value={message.id}>{sourceLabel(message)} / {message.text.slice(0, 80)}</option>)}
          </select>
        </label> : null}
        {source ? preview(source) : <p>請選擇已授權且未排除的來源訊息；範圍外或已排除的訊息無法新增連結。</p>}
         {customerId || messageId ? <div className="detail-card" data-onboarding-target={customerId ? 'customer-link-content' : undefined}>
           <h4>關聯客戶身分</h4>
           <p>確認不同平台的實際聯絡人屬於同一客戶；不會自動搬移訊息，也不會改寫原始案件。</p>
          <label>附加目標客戶
            <select disabled={busy} value={customerTargetId} onChange={(event) => setCustomerTargetId(event.target.value)}>
              <option value="">選擇已授權客戶</option>
               {ctx.customers.map((customer) => <option key={customer.id} value={customer.id}>{customer.platform} / {customer.name} / {customer.contactHandle}{showTechnicalDetails ? ` (${customer.id})` : ''}</option>)}
            </select>
          </label>
          <button type="button" disabled={busy || !identityValid} onClick={() => {
            if (!source || !customerTarget || !identityValid) return;
            if (confirm('確認建立寄件者身分連結？', `來源：${sourceLabel(source)}\n原始案件：${caseLabel(source.caseId)}\n目標客戶：${customerLabel(customerTarget.id)}`)) {
               void run(() => linkingApi.linkIdentity(credential, {sourceMessageId: source.id, targetCustomerId: customerTarget.id, expectedSourceCaseId: source.caseId ?? null, ...(observedIdentityLink ? {expectedLinkVersion: observedIdentityLink.version} : {}), confirmed: true}));
            }
          }}>確認身分連結</button>
        </div> : null}
         {caseId || messageId ? <div className="detail-card">
           <h4>關聯案件</h4>
           <p>將這一則訊息附加到既有案件；不會搬移原始訊息的案件歸屬，也不會合併案件。</p>
          <label>附加目標案件（不搬移）
            <select disabled={busy} value={caseTargetId} onChange={(event) => setCaseTargetId(event.target.value)}>
              <option value="">選擇已授權的既有案件</option>
              {ctx.cases.filter((item) => !item.excludedAt).map((item) => <option key={item.id} value={item.id}>{caseLabel(item.id)}</option>)}
            </select>
          </label>
          <button type="button" disabled={busy || !caseValid} onClick={() => {
            if (!source || !caseTarget || !caseValid) return;
            if (confirm('確認新增案件連結？', `來源：${sourceLabel(source)}\n原始案件：${caseLabel(source.caseId)}\n附加目標：${caseLabel(caseTarget.id)}`)) {
               void run(() => linkingApi.linkCase(credential, {messageId: source.id, targetCaseId: caseTarget.id, expectedSourceCaseId: source.caseId ?? null, ...(observedCaseLink ? {expectedLinkVersion: observedCaseLink.version} : {}), confirmed: true}));
            }
          }}>確認案件連結</button>
        </div> : null}
        <h4>身分連結（生效與已解除）</h4>
        {identityLinks.length === 0 ? <p>目前沒有身分連結。</p> : identityLinks.map((link) => {
          const messages = ctx.messages.filter((message) => message.platform === link.platform &&
            (message.connectionId ?? null) === link.connectionId && message.senderId === link.senderId);
          const actualSource = ctx.messages.find((message) => message.id === link.sourceMessageId);
          const actionable = Boolean(actualSource && ctx.customers.some((customer) => customer.id === link.targetCustomerId));
          return <article key={link.id} className="detail-card">
            <span className="status-pill">{link.platform}</span>
             <strong>{link.active ? '生效中' : '已解除'}{showTechnicalDetails ? ` / ${link.id} / 版本 ${link.version}` : ''}</strong>
             {showTechnicalDetails ? <p>寄件者 ID：{link.senderId} / 連線：{link.connectionId ?? '無'}</p> : null}
             <p>原始客戶：{customerLabel(link.originalCustomerId)} / 附加目標：{customerLabel(link.targetCustomerId)}</p>
             {showTechnicalDetails ? <p>建立：{link.createdBy} / {link.createdAt}；啟用：{link.activatedBy} / {link.activatedAt}；解除：{link.revokedBy ?? '無'} / {link.revokedAt ?? '無'}</p> : null}
            <button type="button" disabled={busy || !link.active || !actionable} onClick={() => {
               if (actualSource && confirm('解除寄件者身分連結？', `來源：${sourceLabel(actualSource)}\n目標：${customerLabel(link.targetCustomerId)}\n連結：${link.id}，版本 ${link.version}`)) void run(() => linkingApi.unlinkIdentity(credential, link.id, link.version));
            }}>解除身分連結</button>
            {link.active ? <details><summary>此寄件者的已授權關聯訊息（{messages.length}）</summary>{messages.map((message) => <article key={message.id}>{preview(message)}</article>)}</details> : null}
          </article>;
        })}
        <h4>案件連結（生效與已解除）</h4>
        {caseLinks.length === 0 ? <p>目前沒有附加案件連結。</p> : caseLinks.map((link) => {
          const message = ctx.messages.find((item) => item.id === link.messageId);
          const actionable = Boolean(message && ctx.cases.some((item) => item.id === link.targetCaseId));
          const details = `來源：${message ? sourceLabel(message) : '未授權'}\n原始案件：${caseLabel(link.originalCaseId)}\n附加目標：${caseLabel(link.targetCaseId)}\n連結：${link.id}，版本 ${link.version}`;
          const reviews = ctx.reviews.filter((review) => review.contextLinkId === link.id && review.caseId === link.targetCaseId && review.messageId === link.messageId);
          return <article key={link.id} className="detail-card">
             <strong>{link.active ? '生效中' : '已解除'}{showTechnicalDetails ? ` / ${link.id} / 版本 ${link.version}` : ''}</strong>
             {message ? preview(message) : <p>來源訊息不在授權資料範圍。</p>}
             <p>原始案件：{caseLabel(link.originalCaseId)} / 附加目標：{caseLabel(link.targetCaseId)}</p>
             {showTechnicalDetails ? <p>建立：{link.createdBy} / {link.createdAt}；啟用：{link.activatedBy} / {link.activatedAt}；解除：{link.revokedBy ?? '無'} / {link.revokedAt ?? '無'}</p> : null}
            <button type="button" disabled={busy || !link.active || !actionable} onClick={() => {
               if (confirm('解除附加案件連結？', details)) void run(() => linkingApi.unlinkCase(credential, link.id, link.version));
            }}>解除案件連結</button>
            <button type="button" disabled={busy || !link.active || !actionable} onClick={() => {
               if (confirm('將連結佐證送交既有 AI 審核？若有已過期的待審項目，此次明確重新提出會以目前資料重設審核基準，並將前後值與擷取資訊封存至操作紀錄；連結版本也會更新。不會自動採用或更新案件欄位，仍須另行人工確認。', details)) void run(() => linkingApi.propose(credential, link.id, link.version));
            }}>提出佐證供審核</button>
            <p>此連結可處理的待審項目：{link.active && actionable ? reviews.filter((review) => review.status === 'pending' && !review.isStale).length : 0}。已過期項目須重新載入並明確重新提出佐證後審核。</p>
            {reviews.map((review) => {
              const target = ctx.cases.find((item) => item.id === review.caseId);
              const currentValue = target?.[review.field === 'caseStatus' ? 'status' : review.field as keyof typeof target];
              const disabled = busy || !link.active || !actionable || review.isStale;
              return <div key={review.id} className="detail-card">
               <strong>{formatReviewField(review.field)} / {review.status === 'pending' ? '待確認' : review.status}{review.isStale ? ' / 已過期' : ''}</strong>
               {showTechnicalDetails ? <p>審核：{review.id} / 擷取：{review.extractionId ?? '無'}</p> : null}
              <p>既有值：{JSON.stringify(review.existingValue) ?? '無'}</p>
              <p>目前案件欄位值：{JSON.stringify(currentValue) ?? '無'}</p>
              <p>建議值：{JSON.stringify(review.suggestedValue) ?? '無'}</p>
               <p>決策狀態：{review.status === 'pending' ? '待確認' : review.status === 'applied' ? '已採用' : review.status === 'kept' ? '已保留' : review.status}</p>
              {review.status === 'pending' ? <>
              {(['apply', 'keep'] as const).map((action) => <button key={action} type="button" disabled={disabled} onClick={() => {
                 if (confirm(action === 'apply' ? '將審核建議值套用至目標欄位？' : '保留目標欄位既有值？', `${details}\n欄位：${review.field}\n既有值：${JSON.stringify(review.existingValue)}\n建議值：${JSON.stringify(review.suggestedValue)}`)) void run(() => linkingApi.resolve(credential, review.id, action, link.version), true);
              }}>{action === 'apply' ? '採用建議值' : '保留目前值'}</button>)}
              <button type="button" disabled={disabled} onClick={() => {
                setEdit({id: review.id, version: link.version, value: typeof review.suggestedValue === 'string' ? review.suggestedValue : JSON.stringify(review.suggestedValue, null, 2) ?? ''});
              }}>修改後採用</button>
              {edit?.id === review.id ? <div className="linked-review-editor">
                 <label>修改後的值（{formatReviewField(review.field)}）
                   <textarea value={edit.value} disabled={disabled} inputMode={review.field === 'quoteAmount' ? 'numeric' : undefined} onChange={(event) => setEdit({...edit, value: event.target.value})} />
                 </label>
                 {review.field === 'deliverables' || review.field === 'missingFields' ? <p>{showTechnicalDetails ? '請輸入 JSON；交付項目使用 name、quantity、unit，null 表示清除。' : '請輸入更新後的內容；送出前系統會檢查格式。'}</p> : null}
                <button type="button" disabled={disabled || !edit.value.trim()} onClick={() => {
                  let value: unknown = edit.value;
                  try {
                    if (review.field === 'quoteAmount') {
                      value = Number(edit.value);
                      if (!Number.isSafeInteger(value) || Number(value) < 0) throw new Error('報價必須為非負安全整數。');
                    } else if (review.field === 'deliverables') {
                      const parsed: unknown = JSON.parse(edit.value);
                      value = normalizeDeliverables(parsed);
                      if (parsed !== null && value === null) throw new Error('交付項目格式不正確，請檢查 name、quantity、unit。');
                    } else if (review.field === 'missingFields') {
                      value = JSON.parse(edit.value);
                      if (!Array.isArray(value) || !value.every((item) => typeof item === 'string')) throw new Error('缺少欄位必須為字串陣列。');
                    }
                  } catch (error) {
                    setNotice(error instanceof SyntaxError ? 'JSON 格式不正確。' : error instanceof Error ? error.message : '修改值格式不正確。');
                    return;
                  }
                  if (confirm('確認修改後採用至目標欄位？', `${details}\n欄位：${review.field}\n目前案件欄位值：${JSON.stringify(currentValue)}\nAI 建議值：${JSON.stringify(review.suggestedValue)}\n修改後的值：${JSON.stringify(value)}`)) {
                     void run(() => linkingApi.resolve(credential, review.id, 'edit', edit.version, value), true);
                  }
                }}>送出修改</button>
                <button type="button" disabled={busy} onClick={() => setEdit(null)}>取消修改</button>
              </div> : null}
              </> : null}
            </div>;})}
          </article>;
        })}
        <h4>連結操作紀錄</h4>
        {ctx.history.filter((entry) => identityLinks.some((link) => link.id === entry.identityLinkId) || caseLinks.some((link) => link.id === entry.caseLinkId)).map((entry) =>
          <article key={entry.id}>
           <p>{{linked: '建立連結', unlinked: '解除連結', proposed: '提出佐證'}[entry.action]} / {showTechnicalDetails ? `操作人員：${entry.actor} / ` : ''}{entry.createdAt}{showTechnicalDetails ? ` / 版本 ${entry.version} / 連結：${entry.identityLinkId ?? entry.caseLinkId}` : ''}</p>
            {entry.action === 'proposed' && entry.details != null ? <pre>{JSON.stringify(entry.details, null, 2)}</pre> : null}
          </article>)}
      </> : null}
    </section>
  );
}
