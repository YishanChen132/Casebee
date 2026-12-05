import {useEffect, useState} from 'react';
import type {CustomerDetail, CustomerSummary} from '@casebee/shared';
import {getCustomerDetail, getCustomers, gmailWorkspaceEnabled} from '../services/api';
import type {NavigateToPage} from '../App';
import {displayText} from '../utils/displayText';
import {CrossPlatformLinkPanel} from '../components/CrossPlatformLinkPanel';
import {CaseDrawer} from '../components/CaseDrawer';
import {Button} from '../components/ui/Button';

function formatDate(value: string | null) {
  return value ? new Date(value).toLocaleString('zh-TW') : '尚無案件';
}

function customerDecision(detail: CustomerDetail) {
  if (detail.customer.activeCaseCount > 0) {
    return '目前有進行中案件，優先回到 Kanban 追蹤交期與狀態。';
  }
  return '目前無進行中案件，可保留為歷史客戶與相似案例參考。';
}

interface CustomersPageProps {
  onNavigate: NavigateToPage;
  targetCustomerId?: string;
  guideView?: 'history' | 'linking';
}

export function CustomersPage({onNavigate, targetCustomerId, guideView}: CustomersPageProps) {
  const [customers, setCustomers] = useState<CustomerSummary[]>([]);
  const [chosenCustomerId, setSelectedCustomerId] = useState<string | null>(null);
  const guideCustomer = guideView ? customers.find((customer) => customer.caseCount > customer.activeCaseCount) ?? customers[0] : undefined;
  const selectedCustomerId = chosenCustomerId ?? guideCustomer?.id ?? null;
  const [selectedCaseId, setSelectedCaseId] = useState<string | null>(null);
  const [customerDetail, setCustomerDetail] = useState<CustomerDetail | null>(null);
  const [error, setError] = useState('');
  const [detailError, setDetailError] = useState('');
  const [searchQuery, setSearchQuery] = useState('');

  useEffect(() => {
    getCustomers()
      .then(setCustomers)
      .catch((caughtError: unknown) => setError(caughtError instanceof Error ? caughtError.message : '客戶資料載入失敗'));
  }, []);

  useEffect(() => {
    if (targetCustomerId && customers.some((customer) => customer.id === targetCustomerId)) {
      setSelectedCustomerId(targetCustomerId);
    }
  }, [customers, targetCustomerId]);

  useEffect(() => {
    if (!selectedCustomerId) {
      setCustomerDetail(null);
      setDetailError('');
      return;
    }

    let isCurrent = true;
    setCustomerDetail(null);
    setDetailError('');
    getCustomerDetail(selectedCustomerId)
      .then((detail) => {
        if (isCurrent) setCustomerDetail(detail);
      })
      .catch((caughtError: unknown) => {
        if (isCurrent) {
          setCustomerDetail(null);
          setDetailError(caughtError instanceof Error ? caughtError.message : '客戶資料載入失敗');
        }
      });

    return () => {
      isCurrent = false;
    };
  }, [selectedCustomerId]);

  const refreshCustomerData = async () => {
    if (!selectedCustomerId) return;
    const [nextCustomers, nextDetail] = await Promise.all([getCustomers(), getCustomerDetail(selectedCustomerId)]);
    setCustomers(nextCustomers);
    setCustomerDetail(nextDetail);
    setDetailError('');
  };

  const filteredCustomers = customers.filter((customer) => `${customer.name} ${customer.contactHandle} ${customer.platform}`.toLocaleLowerCase().includes(searchQuery.trim().toLocaleLowerCase()));
  const activeCases = customerDetail?.cases.filter((item) => item.status !== '已完成' && item.status !== '已流失') ?? [];
  const pastCases = customerDetail?.cases.filter((item) => item.status === '已完成' || item.status === '已流失') ?? [];

  return (
    <div className="page-stack customers-workspace">
      <header className="page-header">
        <div><h1>客戶管理</h1><p>集中查看客戶、聯絡來源、案件數與風險概況。</p></div>
        <span className="status-pill">{customers.length} 位客戶</span>
      </header>
      {error ? <section className="page-card page-card--danger">{error}</section> : null}
      <section className={`customers-layout ${selectedCustomerId ? 'customers-layout--detail-selected' : ''}`}>
        <aside className="customer-list-panel page-card" aria-label="客戶清單">
          <div className="messages-panel-heading"><div><h2>客戶清單</h2><p>{filteredCustomers.length} 位符合條件</p></div><span>{customers.length}</span></div>
          <label className="message-search-field"><span>搜尋客戶</span><input value={searchQuery} onChange={(event) => setSearchQuery(event.target.value)} placeholder="搜尋名稱、平台或聯絡方式" aria-label="搜尋客戶" /></label>
          <div className="customer-list-panel__scroll">
            {filteredCustomers.map((customer) => <button key={customer.id} type="button" className={selectedCustomerId === customer.id ? 'customer-card customer-card--active' : 'customer-card'} onClick={() => setSelectedCustomerId(customer.id)}><div className="customer-card__top"><div><strong>{displayText(customer.name, '未命名客戶')}</strong><span>{customer.platform}・{displayText(customer.contactHandle, '')}</span></div><span>{customer.riskCaseCount > 0 ? `風險 ${customer.riskCaseCount}` : '正常'}</span></div><div className="customer-card__metrics"><div><span>案件總數</span><strong>{customer.caseCount}</strong></div><div><span>進行中</span><strong>{customer.activeCaseCount}</strong></div><div><span>風險案件</span><strong>{customer.riskCaseCount}</strong></div></div><p>最近更新：{formatDate(customer.latestCaseUpdatedAt)}</p></button>)}
            {filteredCustomers.length === 0 ? <p className="empty-state empty-state--compact">沒有符合條件的客戶。</p> : null}
          </div>
        </aside>
        <main className="customer-detail-panel page-card" aria-label="客戶詳情">
          {!selectedCustomerId ? <section className="customer-detail-placeholder"><strong>選取一位客戶</strong><p>從左側清單選擇客戶，查看聯絡身分、案件與訊息。</p></section> : detailError ? <section className="page-card page-card--danger">{detailError}</section> : !customerDetail ? <p className="case-modal__loading">客戶資料載入中...</p> : <>
            <div className="customer-detail-header"><div><span>{customerDetail.customer.platform}</span><h2>{displayText(customerDetail.customer.name, '客戶詳情')}</h2><p>{displayText(customerDetail.customer.contactHandle, '尚無聯絡方式')}</p></div><Button type="button" variant="ghost" size="small" className="customers-mobile-back" onClick={() => setSelectedCustomerId(null)}>返回客戶清單</Button></div>
            <section className="detail-section detail-section--hero"><h3>客戶摘要</h3><div className="detail-grid"><span>來源平台</span><strong>{customerDetail.customer.platform}</strong><span>聯絡方式</span><strong>{displayText(customerDetail.customer.contactHandle, '尚無聯絡方式')}</strong><span>案件總數</span><strong>{customerDetail.customer.caseCount}</strong><span>進行中</span><strong>{customerDetail.customer.activeCaseCount}</strong><span>風險案件</span><strong>{customerDetail.customer.riskCaseCount}</strong></div><p>{customerDecision(customerDetail)}</p></section>
            {!gmailWorkspaceEnabled ? <details className="case-detail-disclosure customer-linking-disclosure" open={guideView !== 'history'}><summary>聯絡身分 <small>管理跨平台客戶身分</small></summary><CrossPlatformLinkPanel key={selectedCustomerId} customerId={selectedCustomerId} hideDemoTechnicalDetails onChanged={refreshCustomerData} /></details> : null}
            <section className="detail-section"><h3>進行中案件</h3>{activeCases.length > 0 ? activeCases.map((item) => <button key={item.id} type="button" className="detail-card detail-card--button" onClick={() => setSelectedCaseId(item.id)}><strong>{displayText(item.title, '未命名案件')}</strong><p>{displayText(item.summary, '尚無摘要')}</p><small>{item.status}・{item.quoteAmount ? `NT$ ${item.quoteAmount.toLocaleString('zh-TW')}` : '未報價'}・{item.expectedDeadline ?? '未填期限'}</small></button>) : <p>目前沒有進行中案件。</p>}</section>
            <section className="detail-section"><h3>過去合作紀錄</h3>{pastCases.length > 0 ? pastCases.map((item) => <button key={item.id} data-onboarding-target={item === pastCases[0] ? 'customer-history' : undefined} type="button" className="detail-card detail-card--button" onClick={() => setSelectedCaseId(item.id)}><strong>{displayText(item.title, '未命名案件')}</strong><p>{displayText(item.summary, '尚無摘要')}</p><small>{item.status}・{item.quoteAmount ? `NT$ ${item.quoteAmount.toLocaleString('zh-TW')}` : '未報價'}</small></button>) : <p>尚無已完成或已流失的合作紀錄。</p>}</section>
            <section className="detail-section"><div className="case-section-heading"><h3>相關訊息</h3><Button type="button" variant="secondary" size="small" disabled={!customerDetail.messages[0]} onClick={() => onNavigate('messages', {messageId: customerDetail.messages[0]?.id})}>在訊息工作區查看</Button></div>{customerDetail.messages.length > 0 ? customerDetail.messages.map((message) => <article key={message.id} className="detail-card"><strong>{message.platform}・{displayText(message.senderName, '未命名')}</strong><p>{displayText(message.text, '', {preserveLines: true})}</p><small>{new Date(message.timestamp).toLocaleString('zh-TW')}</small></article>) : <p>尚無訊息紀錄。</p>}</section>
          </>}
        </main>
      </section>
      {selectedCaseId ? <CaseDrawer caseId={selectedCaseId} initialCase={customerDetail?.cases.find((item) => item.id === selectedCaseId)} onClose={() => setSelectedCaseId(null)} onNavigate={onNavigate} onUpdated={(updatedCase) => setCustomerDetail((current) => current ? {...current, cases: current.cases.map((item) => item.id === updatedCase.id ? updatedCase : item)} : current)} /> : null}
    </div>
  );
}
