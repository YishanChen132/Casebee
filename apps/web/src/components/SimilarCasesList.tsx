import type {RagExample} from '@casebee/shared';
import {displayText} from '../utils/displayText';

interface SimilarCasesListProps {
  items: RagExample[];
  emptyText?: string;
  error?: string;
}

export function SimilarCasesList({items, emptyText = '目前沒有找到適合的參考案例。', error}: SimilarCasesListProps) {
  return (
    <section className="similar-list" aria-label="相似參考案例">
      <div className="similar-list__header">
        <div>
          <h3>相似參考案例</h3>
          <p>僅供參考，不會自動覆蓋目前案件欄位。</p>
        </div>
        <span>{items.length} 筆</span>
      </div>
      {error ? <p className="similar-list__error" role="alert">{error}</p> : items.length > 0 ? items.map((item) => (
        <details key={item.id} className="similar-card">
          <summary>
            <strong>{displayText(item.title, '未命名案例')}</strong>
            <span>相關性 {item.score}%</span>
          </summary>
          <p>{displayText(item.summary, '尚無摘要')}</p>
          <div className="similar-card__meta">
            <span>平台：{item.platform}</span>
            <span>服務：{displayText(item.projectItem, '未分類')}</span>
            <span>{item.quoteAmount ? `報價 NT$ ${item.quoteAmount.toLocaleString('zh-TW')}` : '未定價'}</span>
            <span>結果：{displayText(item.outcome, '未記錄')}</span>
          </div>
          {item.projectAliases.length > 0 ? <small>匹配別名：{item.projectAliases.join('、')}</small> : null}
          {item.caseType ? <small>案例類型：{item.caseType}</small> : null}
          {item.scoreBreakdown && Object.keys(item.scoreBreakdown).length > 0 ? <small>推薦依據：{Object.entries(item.scoreBreakdown).map(([key, value]) => `${key} ${value}`).join('、')}</small> : null}
          <blockquote>{displayText(item.replyExample, '尚無回覆範例')}</blockquote>
        </details>
      )) : <p className="similar-list__empty">{emptyText}</p>}
    </section>
  );
}
