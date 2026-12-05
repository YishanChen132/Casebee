import {useEffect, useRef, useState, type FormEvent} from 'react';
import type {Platform, RagExample} from '@casebee/shared';
import {Button} from '../components/ui/Button';
import {Dialog, DialogClose, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger} from '../components/ui/dialog';
import {createRagExample, deactivateRagExample, gmailWorkspaceEnabled, usesSyntheticWorkspace, workspacePreviewEnabled} from '../services/api';
import {displayText} from '../utils/displayText';

const platforms: Platform[] = ['Manual', 'Gmail', 'LINE', 'Instagram'];
const emptyDraft = {title: '', platform: 'Manual' as Platform, projectItem: '', quoteAmount: '', outcome: '', summary: '', replyExample: '', caseType: '', projectAliases: '', typicalMissingFields: '', quoteRangeMin: '', quoteRangeMax: '', successPattern: ''};
const textFields = [
  ['projectItem', '專案項目', true], ['caseType', '案例類型', false], ['outcome', '結果', true],
  ['projectAliases', '專案別名（逗號分隔）', false], ['typicalMissingFields', '常見缺漏欄位（逗號分隔）', false],
] as const;
const amountFields = [['quoteAmount', '報價'], ['quoteRangeMin', '報價下限'], ['quoteRangeMax', '報價上限']] as const;
const narrativeFields = [['summary', '案例摘要', true], ['replyExample', '建議回覆範例', true], ['successPattern', '成功做法', false]] as const;
const parseAmount = (value: string) => value.trim() ? Number(value) : null;
const parseTags = (value: string) => value.split(/[，,\n]/).map((item) => item.trim()).filter(Boolean);
const formatAmount = (value: number | null) => value === null ? '未填寫' : `NT$ ${value.toLocaleString('zh-TW')}`;

function CreateReferenceCase({onCreated}: {onCreated: (item: RagExample) => void}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(emptyDraft);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const update = <Field extends keyof typeof draft>(field: Field, value: (typeof draft)[Field]) =>
    setDraft((current) => ({...current, [field]: value}));

  function changeOpen(next: boolean) {
    if (saving) return;
    if (!next) {
      setDraft(emptyDraft);
      setError('');
    }
    setOpen(next);
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    const title = draft.title.trim();
    const projectItem = draft.projectItem.trim();
    const outcome = draft.outcome.trim();
    const summary = draft.summary.trim();
    const replyExample = draft.replyExample.trim();
    if (![title, projectItem, outcome, summary, replyExample].every(Boolean)) {
      setError('請填寫所有必填欄位。');
      return;
    }
    const quoteAmount = parseAmount(draft.quoteAmount);
    const quoteRangeMin = parseAmount(draft.quoteRangeMin);
    const quoteRangeMax = parseAmount(draft.quoteRangeMax);
    if ([quoteAmount, quoteRangeMin, quoteRangeMax].some((amount) => amount !== null && (!Number.isFinite(amount) || amount < 0))) {
      setError('金額需為 0 以上的數字，或留空。');
      return;
    }
    if (quoteRangeMin !== null && quoteRangeMax !== null && quoteRangeMin > quoteRangeMax) {
      setError('報價下限不可高於上限。');
      return;
    }
    setSaving(true);
    setError('');
    try {
      const item = await createRagExample({
        title, platform: draft.platform, projectItem, quoteAmount, outcome, summary, replyExample,
        caseType: draft.caseType.trim() || null,
        projectAliases: parseTags(draft.projectAliases),
        typicalMissingFields: parseTags(draft.typicalMissingFields),
        quoteRangeMin, quoteRangeMax, successPattern: draft.successPattern.trim() || null,
      });
      setOpen(false);
      setDraft(emptyDraft);
      onCreated(item);
    } catch {
      setError('無法新增參考案例，請重試。');
    } finally {
      setSaving(false);
    }
  }

  return <Dialog open={open} onOpenChange={changeOpen}>
    <DialogTrigger asChild><Button type="button">新增參考案例</Button></DialogTrigger>
    <DialogContent className="reference-create-dialog">
      <DialogHeader>
        <DialogTitle>新增參考案例</DialogTitle>
        <DialogDescription>提供專案背景與回覆範例，供後續案件比對。</DialogDescription>
      </DialogHeader>
      <form className="reference-create-form" onSubmit={(event) => void save(event)}>
        <label>案例名稱<input required value={draft.title} onChange={(event) => update('title', event.target.value)} /></label>
        <label>平台<select value={draft.platform} onChange={(event) => update('platform', event.target.value as Platform)}>
          {platforms.map((platform) => <option key={platform}>{platform}</option>)}
        </select></label>
        {textFields.map(([field, label, required]) => <label key={field}>{label}
          <input required={required} value={draft[field]} onChange={(event) => update(field, event.target.value)} />
        </label>)}
        {amountFields.map(([field, label]) => <label key={field}>{label}
          <input type="number" min="0" step="any" inputMode="decimal" value={draft[field]} onChange={(event) => update(field, event.target.value)} />
        </label>)}
        {narrativeFields.map(([field, label, required]) => <label className="reference-create-form__wide" key={field}>{label}
          <textarea required={required} value={draft[field]} onChange={(event) => update(field, event.target.value)} />
        </label>)}
        {error ? <p className="reference-error reference-create-form__wide" role="alert">{error}</p> : null}
        <div className="reference-create-form__actions reference-create-form__wide">
          <DialogClose asChild><Button type="button" variant="secondary" disabled={saving}>取消</Button></DialogClose>
          <Button type="submit" disabled={saving}>{saving ? '新增中…' : '儲存案例'}</Button>
        </div>
      </form>
    </DialogContent>
  </Dialog>;
}

interface SettingsReferenceCasesProps {
  examples: RagExample[];
  loadState: 'loading' | 'ready' | 'error';
  onReload: () => Promise<void>;
  onCreated: (item: RagExample) => void;
  onUpdated: (item: RagExample) => void;
}

export function SettingsReferenceCases({examples, loadState, onReload, onCreated, onUpdated}: SettingsReferenceCasesProps) {
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('all');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [mobileDetail, setMobileDetail] = useState(false);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{text: string; error?: boolean} | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const backPending = useRef(false);
  const needle = query.trim().toLocaleLowerCase();
  const filtered = examples.filter((item) => {
    const matchesStatus = status === 'all' || item.isActive === (status === 'active');
    const searchable = [item.title, item.projectItem, item.caseType, item.platform, ...item.projectAliases].join(' ').toLocaleLowerCase();
    return matchesStatus && searchable.includes(needle);
  });
  const selected = filtered.find((item) => item.id === selectedId) ?? filtered[0];
  const showDetail = mobileDetail && Boolean(selected);
  const activeCount = examples.filter((item) => item.isActive).length;

  useEffect(() => {
    if (!window.matchMedia('(max-width: 760px)').matches) return;
    if (showDetail) heading.current?.focus();
    else if (backPending.current) list.current?.querySelector<HTMLButtonElement>('[aria-current="true"]')?.focus();
    backPending.current = false;
  }, [showDetail, selected?.id]);

  function select(item: RagExample) {
    setSelectedId(item.id);
    setMobileDetail(true);
    setFeedback(null);
  }

  async function deactivate(item: RagExample) {
    if (pendingId) return;
    setPendingId(item.id);
    setFeedback(null);
    try {
      const changed = await deactivateRagExample(item.id);
      onUpdated(changed);
      if (status === 'active') setMobileDetail(false);
      setFeedback({text: `「${displayText(changed.title, '參考案例')}」已停用。`});
    } catch {
      setFeedback({text: '無法停用參考案例，請重試。', error: true});
    } finally {
      setPendingId(null);
    }
  }

  return <article className="page-card settings-section settings-section--rag reference-cases">
    <header className="reference-cases__header">
      <div>
        <h2>參考案例管理</h2>
        {loadState === 'ready' ? <p>{examples.length} 筆案例 · {activeCount} 筆啟用</p> : null}
      </div>
      {!usesSyntheticWorkspace && !gmailWorkspaceEnabled && loadState === 'ready' ? <CreateReferenceCase onCreated={(item) => {
        onCreated(item);
        setQuery('');
        setStatus('all');
        select(item);
        setFeedback({text: '已新增參考案例。'});
      }} /> : null}
    </header>

    {loadState === 'loading' ? <p role="status" className="reference-empty">正在載入參考案例…</p> : null}
    {loadState === 'error' ? <div className="reference-empty">
      <p role="alert">無法載入參考案例。</p><Button type="button" variant="secondary" onClick={() => void onReload()}>重新載入</Button>
    </div> : null}
    {loadState === 'ready' ? <>
      {usesSyntheticWorkspace ? <p>{workspacePreviewEnabled ? '此處提供合成案例供瀏覽。' : '公開 Demo 提供合成案例供瀏覽。'}</p> : null}
      {feedback ? <p className={feedback.error ? 'reference-error' : 'reference-notice'} role={feedback.error ? 'alert' : 'status'}>{feedback.text}</p> : null}
      <div className="reference-workspace" data-detail-open={showDetail}>
        <div className="reference-browser">
          <div className="reference-filters">
            <label>搜尋案例<input type="search" value={query} placeholder="搜尋名稱、類型或專案"
              onChange={(event) => {setQuery(event.target.value); setMobileDetail(false);}} /></label>
            <label>案例狀態<select value={status} onChange={(event) => {setStatus(event.target.value); setMobileDetail(false);}}>
              <option value="all">全部</option><option value="active">已啟用</option><option value="inactive">已停用</option>
            </select></label>
          </div>
          {filtered.length ? <ul className="reference-list" aria-label="參考案例清單" ref={list}>
            {filtered.map((item) => <li key={item.id}>
              <button type="button" className="reference-row" aria-current={selected?.id === item.id} onClick={() => select(item)}>
                <span className="reference-row__content">
                  <strong>{displayText(item.title, '未命名案例')}</strong>
                  <small>{displayText(item.caseType, '未分類')} · {item.platform}</small>
                </span>
                <span className={`platform-badge${item.isActive ? ' platform-badge--connected' : ''}`}>{item.isActive ? '已啟用' : '已停用'}</span>
              </button>
            </li>)}
          </ul> : <p className="reference-empty" role="status">{examples.length ? '找不到符合搜尋或篩選條件的案例。' : '目前沒有參考案例。'}</p>}
        </div>
        {selected ? <section className="reference-detail" aria-labelledby="reference-case-title">
          <Button type="button" variant="secondary" className="reference-back" onClick={() => {
            backPending.current = true;
            setMobileDetail(false);
          }}>返回案例清單</Button>
          <header className="reference-detail__header">
            <div>
              <h3 id="reference-case-title" tabIndex={-1} ref={heading}>{displayText(selected.title, '未命名案例')}</h3>
              <p>{displayText(selected.projectItem, '未命名專案')} · {selected.platform}</p>
            </div>
            {selected.isActive && !usesSyntheticWorkspace && !gmailWorkspaceEnabled ? <Button type="button" variant="secondary" disabled={Boolean(pendingId)}
              onClick={() => void deactivate(selected)}>{pendingId === selected.id ? '停用中…' : '停用案例'}</Button> : null}
          </header>
          <dl className="reference-facts">
            <div><dt>案例類型</dt><dd>{displayText(selected.caseType, '未分類')}</dd></div>
            <div><dt>狀態</dt><dd>{selected.isActive ? '已啟用' : '已停用'}</dd></div>
            <div><dt>結果</dt><dd>{displayText(selected.outcome, '未填寫')}</dd></div>
            <div><dt>報價</dt><dd>{formatAmount(selected.quoteAmount)}</dd></div>
            <div><dt>報價區間</dt><dd>{selected.quoteRangeMin === null && selected.quoteRangeMax === null ? '未填寫' : `${formatAmount(selected.quoteRangeMin)} 至 ${formatAmount(selected.quoteRangeMax)}`}</dd></div>
            <div><dt>專案別名</dt><dd>{selected.projectAliases.join('、') || '未填寫'}</dd></div>
            <div><dt>常見缺漏欄位</dt><dd>{selected.typicalMissingFields.join('、') || '未填寫'}</dd></div>
          </dl>
          <dl className="reference-narrative">
            <div><dt>案例摘要</dt><dd>{displayText(selected.summary, '未填寫', {preserveLines: true})}</dd></div>
            <div><dt>建議回覆範例</dt><dd>{displayText(selected.replyExample, '未填寫', {preserveLines: true})}</dd></div>
            {selected.successPattern ? <div><dt>成功做法</dt><dd>{displayText(selected.successPattern, '未填寫', {preserveLines: true})}</dd></div> : null}
          </dl>
        </section> : null}
      </div>
    </> : null}
    <details className="reference-rules">
      <summary>相似度規則</summary>
      <p>依專案項目、別名、案例類型、金額距離與需求摘要關鍵字比對。停用的案例會保留在清單，並從比對中排除。</p>
    </details>
  </article>;
}
