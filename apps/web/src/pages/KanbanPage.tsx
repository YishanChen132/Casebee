import {useEffect, useRef, useState} from 'react';
import type {CaseRecord, CaseStatus} from '@casebee/shared';
import {getCases, updateCaseStatus} from '../services/api';
import type {NavigateToPage} from '../App';
import {truncateDisplayText} from '../utils/displayText';
import {CaseDrawer} from '../components/CaseDrawer';
import {Button} from '../components/ui/Button';

const phaseColumns: Array<{title: string; statuses: CaseStatus[]; dropStatus: CaseStatus; hint: string}> = [
  {title: '詢問中', statuses: ['潛在詢問', '需求確認中'], dropStatus: '需求確認中', hint: '新需求、資料確認'},
  {title: '報價 / 等回覆', statuses: ['已報價', '等待回覆'], dropStatus: '已報價', hint: '已送報價、等待確認'},
  {title: '製作中', statuses: ['已確認合作', '進行中', '等待素材', '待修改'], dropStatus: '進行中', hint: '執行、補素材、修改'},
  {title: '交付 / 結案', statuses: ['待交付', '已完成'], dropStatus: '待交付', hint: '準備交付或已完成'},
  {title: '已流失', statuses: ['已流失'], dropStatus: '已流失', hint: '未成交或停止追蹤'},
];

function formatRiskLevel(level: string) {
  const labels: Record<string, string> = {normal: '一般', warning: '需注意', danger: '高風險', low: '低風險', medium: '中風險', high: '高風險', unverified: '未驗證'};
  return labels[level] ?? level;
}

interface KanbanPageProps {
  onNavigate: NavigateToPage;
  targetCaseId?: string;
  guideView?: 'card' | 'detail';
}

export function KanbanPage({onNavigate, targetCaseId, guideView}: KanbanPageProps) {
  const [cases, setCases] = useState<CaseRecord[]>([]);
  const [draggingCaseId, setDraggingCaseId] = useState<string | null>(null);
  const wasDragged = useRef(false);
  const [selectedCaseId, setSelectedCaseId] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState('');
  const [activePhaseTitle, setActivePhaseTitle] = useState(phaseColumns[0].title);
  const guidePhase = guideView ? phaseColumns.find((column) => cases.some((item) => column.statuses.includes(item.status))) : undefined;
  const visiblePhaseTitle = guidePhase?.title ?? activePhaseTitle;
  const guideCase = guidePhase ? cases.find((item) => guidePhase.statuses.includes(item.status)) : undefined;
  const drawerCaseId = selectedCaseId ?? (guideView === 'detail' ? guideCase?.id : undefined);

  useEffect(() => {
    getCases().then(setCases).catch(() => setCases([]));
  }, []);

  useEffect(() => {
    if (targetCaseId && cases.some((item) => item.id === targetCaseId)) {
      setSelectedCaseId(targetCaseId);
    }
  }, [cases, targetCaseId]);

  const handleDrop = async (status: CaseStatus) => {
    if (!draggingCaseId) {
      return;
    }

    const previousCases = cases;
    const draggedCase = cases.find((item) => item.id === draggingCaseId);
    setDraggingCaseId(null);

    if (!draggedCase || draggedCase.status === status) {
      return;
    }

    setCases((current) => current.map((item) => (item.id === draggingCaseId ? {...item, status} : item)));
    setStatusMessage('更新案件狀態中...');

    try {
      const updatedCase = await updateCaseStatus(draggingCaseId, status);
      setCases((current) => current.map((item) => (item.id === updatedCase.id ? updatedCase : item)));
      setStatusMessage(`已移動到「${status}」`);
    } catch {
      setCases(previousCases);
      setStatusMessage('狀態更新失敗，已還原。');
    }
  };

  return (
    <div className="page-stack">
      <header className="page-header">
        <div>
          <h1>案件看板</h1>
          <p>從訊息自動形成案件卡片，集中追蹤狀態與風險。</p>
        </div>
        <span className="status-pill">{statusMessage || '拖曳卡片即可更新狀態'}</span>
      </header>

      <nav className="kanban-mobile-tabs" aria-label="案件階段">
        {phaseColumns.map((column) => <Button key={column.title} type="button" variant="secondary" size="small" className={visiblePhaseTitle === column.title ? 'kanban-mobile-tabs__button--active' : ''} onClick={() => setActivePhaseTitle(column.title)}>{column.title}</Button>)}
      </nav>
      <section className="kanban-board">
        {phaseColumns.map((column) => {
          const columnCases = cases.filter((item) => column.statuses.includes(item.status));
          return (
          <article
            key={column.title}
             className={`kanban-column ${visiblePhaseTitle === column.title ? 'kanban-column--mobile-active' : ''}`}
            onDragOver={(event) => event.preventDefault()}
            onDrop={() => void handleDrop(column.dropStatus)}
          >
            <div className="kanban-column__header">
              <div>
                <h2>{column.title}</h2>
                <small>{column.hint}</small>
              </div>
              <span>{columnCases.length}</span>
            </div>
            {columnCases.map((item) => (
              <article
                key={item.id}
                data-onboarding-target={guideView === 'card' && item === guideCase ? 'kanban-card' : undefined}
                className={`case-card ${draggingCaseId === item.id ? 'case-card--dragging' : ''}`}
                 draggable
                 role="button"
                 tabIndex={0}
                  onClick={() => { if (wasDragged.current) { wasDragged.current = false; return; } setSelectedCaseId(item.id); }}
                 onKeyDown={(event) => {
                   if (event.key === 'Enter' || event.key === ' ') {
                     event.preventDefault();
                     setSelectedCaseId(item.id);
                   }
                 }}
                 onDragStart={() => { wasDragged.current = true; setDraggingCaseId(item.id); }}
                onDragEnd={() => setDraggingCaseId(null)}
              >
                 <div className="case-card__top">
                   <span>{item.platform}</span>
                   <span className={`risk-badge risk-badge--${item.riskLevel}`}>{formatRiskLevel(item.riskLevel)}</span>
                 </div>
                 <strong>{truncateDisplayText(item.title, 32, '未命名案件')}</strong>
                 <p>{truncateDisplayText(item.customerName, 32, '未命名客戶')}</p>
                 <div className="case-card__meta">
                   <span>{item.status}</span>
                   <span>{item.expectedDeadline ?? '未填期限'}</span>
                 </div>
                 <div className="case-card__bottom">
                   <small>{item.missingFields.length > 0 ? `需補 ${item.missingFields.length} 項資料` : '資料完整'}</small>
                 </div>
                 <div className="detail-action-row">
                   <Button type="button" variant="secondary" size="small" onClick={(event) => { event.stopPropagation(); setSelectedCaseId(item.id); }}>檢視案件</Button>
                 </div>
              </article>
            ))}
            {columnCases.length === 0 ? <p className="kanban-empty">目前沒有案件</p> : null}
          </article>
          );
        })}
      </section>

      {drawerCaseId ? <CaseDrawer caseId={drawerCaseId} guidePreview={guideView === 'detail'} initialCase={cases.find((item) => item.id === drawerCaseId)} onClose={() => setSelectedCaseId(null)} onNavigate={onNavigate} onUpdated={(updatedCase) => setCases((current) => current.map((item) => item.id === updatedCase.id ? updatedCase : item))} /> : null}
    </div>
  );
}
