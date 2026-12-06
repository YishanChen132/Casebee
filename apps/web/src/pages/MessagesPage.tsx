import {useEffect, useState} from 'react';
import type {AiReviewDetail, AiReviewItem, CaseDetail, CaseRecord, Deliverable, GmailSkippedMessage, MessageEvent, MessageReplyStatusHistoryItem, Platform, ReplyStatus} from '@casebee/shared';
import {excludeMessage, excludeSenderForMessage, getCaseDetail, getGmailAuthUrl, getGmailStatus, getMessageReplyStatusHistory, getMessageReview, getMessages, getSkippedGmailMessages, gmailWorkspaceEnabled, importMessage, importSkippedGmailMessage, usesSyntheticWorkspace, workspacePreviewEnabled, pollGmail, reanalyzeMessage, resolveReview, restoreCase, restoreMessage, updateMessageReplyStatus, type ImportPipelineResult} from '../services/api';
import type {NavigateToPage} from '../App';
import {displayText} from '../utils/displayText';
import {CrossPlatformLinkPanel} from '../components/CrossPlatformLinkPanel';
import {CaseDrawer} from '../components/CaseDrawer';
import {SimilarCasesList} from '../components/SimilarCasesList';
import {Button} from '../components/ui/Button';
import {Dialog, DialogClose, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger} from '../components/ui/dialog';
import {DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger} from '../components/ui/dropdown-menu';
import {Select, SelectContent, SelectItem, SelectTrigger, SelectValue} from '../components/ui/select';

const fieldLabels: Record<string, string> = {
  clientName: '客戶名稱',
  customerName: '客戶名稱',
  projectItem: '專案項目',
  project_item: '專案項目',
  quoteAmount: '預算 / 報價金額',
  quote_amount: '預算 / 報價金額',
  expectedDeadline: '預期到期時間',
  expected_deadline: '預期到期時間',
  intent: '需求目的',
  contactMethod: '聯絡方式',
  contact_method: '聯絡方式',
  reference: '參考資料',
  scope: '工作範圍',
  deliverables: '交付項目',
  required_materials: '必要素材',
  submission_deadline: '交稿期限',
  publish_deadline: '發布 / 上線期限',
  next_action: '下一步',
  requiredMaterials: '必要素材',
  inheritedFields: '沿用欄位',
  changedFields: '變更欄位',
  conflictingFields: '衝突欄位',
  platform: '聯絡平台',
};

function formatField(field: string) {
  return fieldLabels[field] ?? field;
}

function formatRiskLevel(level: string) {
  const labels: Record<string, string> = {normal: '一般', warning: '需注意', danger: '高風險'};
  return labels[level] ?? '需確認';
}

const reviewSourceLabels: Record<string, string> = {changed: '欄位變更', inherited: '沿用資料', conflict: '資料衝突'};
const reviewStatusLabels: Record<string, string> = {pending: '待確認', applied: '已採用', kept: '已保留', edited: '已修改'};

function formatBackendText(text: string) {
  return Object.entries(fieldLabels).reduce((current, [field, label]) => current.replaceAll(field, label), text);
}

function formatReviewValue(value: unknown) {
  if (value === null || value === undefined || value === '') return '未填寫';
  if (typeof value === 'number') return `NT$ ${value.toLocaleString('zh-TW')}`;
  if (Array.isArray(value)) return value.length > 0 ? value.map((item) => typeof item === 'object' ? JSON.stringify(item) : String(item)).join('、') : '無';
  if (typeof value === 'object') return JSON.stringify(value);
  return displayText(String(value), '未填寫');
}

function formatDeliverable(item: Deliverable) {
  return `${item.quantity ?? ''}${item.unit ?? ''}${item.quantity || item.unit ? ' ' : ''}${item.name}`.trim();
}

function formatDeliverables(value: Deliverable[] | null) {
  return value === null ? '未擷取' : value.length > 0 ? value.map(formatDeliverable).join('、') : '無交付項目';
}

function buildMessageNextStep(input: {hasCase: boolean; missingFields: string[]; hasSuggestedReply: boolean; riskLevel?: string}) {
  if (!input.hasCase) {
    return {title: '先建立案件', detail: '這封訊息尚未進入案件流程，先確認是否為案件需求；若不是，直接排除。'};
  }
  if (input.missingFields.length > 0) {
    return {title: '先補齊缺漏資料', detail: `回覆客戶確認 ${input.missingFields.map(formatField).join('、')}，再進入報價或排程。`};
  }
  if (input.riskLevel === 'warning' || input.riskLevel === 'danger') {
    return {title: '先處理風險提醒', detail: '此案件已有提醒或風險標記，先確認期限與範圍。'};
  }
  return {title: input.hasSuggestedReply ? '可回覆並推進案件' : '前往案件看板推進', detail: input.hasSuggestedReply ? '右欄已有回覆草稿，可編輯複製後回信，接著到 Kanban 更新狀態。' : '此案件資料大致完整，可到 Kanban 更新報價、狀態或下一步。'};
}

function splitMailSubject(text: string) {
  const normalized = text.replace(/^Subject:\s*/i, 'Subject: ');
  if (!normalized.startsWith('Subject: ')) {
    return {subject: '', body: text};
  }

  const separatorIndex = normalized.indexOf('\n\n');
  if (separatorIndex === -1) {
    return {subject: normalized.slice('Subject: '.length).trim(), body: ''};
  }

  return {
    subject: normalized.slice('Subject: '.length, separatorIndex).trim(),
    body: normalized.slice(separatorIndex).trimStart(),
  };
}

const platformFilters: Array<Platform | 'All'> = ['All', 'LINE', 'Gmail', 'Manual'];
const lineConversationLabels = {user: '1:1', group: 'group', room: 'room'};
const replyStatusFilters: Array<ReplyStatus | 'All'> = ['All', 'pending_reply', 'replied', 'no_reply_needed'];
const replyStatusLabels: Record<ReplyStatus | 'All', string> = {
  All: '全部回覆狀態',
  pending_reply: '待回覆',
  replied: '已回覆',
  no_reply_needed: '不需回覆',
};

function matchesMessage(message: MessageEvent, activeFilter: Platform | 'All', reviewOnly: boolean, replyStatusFilter: ReplyStatus | 'All', searchQuery: string) {
  const query = searchQuery.trim().toLocaleLowerCase();
  const searchableText = `${message.senderName} ${message.text}`.toLocaleLowerCase();
  return (activeFilter === 'All' || message.platform === activeFilter) &&
    (!reviewOnly || message.reviewStatus === 'pending') &&
    (replyStatusFilter === 'All' || message.replyStatus === replyStatusFilter) &&
    (!query || searchableText.includes(query));
}

const gmailFilterRules = [
  '匯入：看起來像客戶詢價、合作、修改、交期或專案討論的信件',
  '略過：驗證碼、安全通知、Google 日曆邀請、noreply 系統通知',
  '略過：電子報、EDM、取消訂閱郵件、活動公告、競賽徵件通知',
  '略過：已匯入過的 Gmail message id，避免重複建案',
];

const exclusionReasons = [
  '不是客戶或案件相關郵件',
  '電子報 / 行銷郵件',
  '活動公告 / 競賽通知',
  '系統通知 / 驗證碼',
  '行事曆 / 會議邀請',
];

const exclusionSourceLabels: Record<string, string> = {
  manual_message: '單封排除',
  manual_case: '案件手動排除',
  manual_non_case: '手動歸類非商業',
  sender_rule: '寄件者規則',
  system_auto_case: '系統自動隱藏',
  legacy: '舊版紀錄',
};

const alertTypeLabels: Record<string, string> = {
  reply_overdue: '未回覆逾時提醒',
  missing_fields: '缺少資料',
  risk: '風險提醒',
  conflict: '資料衝突',
};

interface MessagesPageProps {
  onNavigate: NavigateToPage;
  targetMessageId?: string;
  targetReviewOnly?: boolean;
  guideView?: 'reading' | 'analysis' | 'review';
}

type MessageTool = 'ai' | 'case' | 'organize';

export function MessagesPage({onNavigate, targetMessageId, targetReviewOnly = false, guideView}: MessagesPageProps) {
  const [messages, setMessages] = useState<MessageEvent[]>([]);
  const [excludedMessages, setExcludedMessages] = useState<MessageEvent[]>([]);
  const [skippedGmailMessages, setSkippedGmailMessages] = useState<GmailSkippedMessage[]>([]);
  const [platform, setPlatform] = useState<Platform>('Manual');
  const [senderName, setSenderName] = useState('測試客戶');
  const [text, setText] = useState('你好，想詢問 Logo + 名片設計費用，預算 8000，月底前完成');
  const [importStatus, setImportStatus] = useState('');
  const [lastResult, setLastResult] = useState<ImportPipelineResult | null>(null);
  const [selectedCaseDetail, setSelectedCaseDetail] = useState<CaseDetail | null>(null);
  const [caseDetailError, setCaseDetailError] = useState('');
  const [selectedMessageId, setSelectedMessageId] = useState<string | null>(null);
  const [caseDrawerId, setCaseDrawerId] = useState<string | null>(null);
  const [isMessageLinkingOpen, setIsMessageLinkingOpen] = useState(false);
  const [showAiWorkspace, setShowAiWorkspace] = useState(false);
  const [activeTool, setActiveTool] = useState<MessageTool>('ai');
  const [mobileReading, setShowMobileReading] = useState(false);
  const showMobileReading = mobileReading || Boolean(guideView);
  const showAnalysis = showAiWorkspace || guideView === 'analysis' || guideView === 'review';
  const [activeFilter, setActiveFilter] = useState<Platform | 'All'>('All');
  const [draftReply, setDraftReply] = useState('');
  const [gmailAssistantStatus, setGmailAssistantStatus] = useState('Gmail 尚未同步。');
  const [gmailConfigured, setGmailConfigured] = useState(false);
  const [gmailConnected, setGmailConnected] = useState(false);
  const [gmailHasMore, setGmailHasMore] = useState(false);
  const [isSyncingGmail, setIsSyncingGmail] = useState(false);
  const [excludeReason, setExcludeReason] = useState(exclusionReasons[0]);
  const [excludeStatus, setExcludeStatus] = useState('');
  const [lastExcludedMessageId, setLastExcludedMessageId] = useState<string | null>(null);
  const [isRestoringExcluded, setIsRestoringExcluded] = useState(false);
  const [restoreStatus, setRestoreStatus] = useState('');
  const [skippedGmailStatus, setSkippedGmailStatus] = useState('');
  const [reanalyzeStatus, setReanalyzeStatus] = useState('');
  const [isReanalyzing, setIsReanalyzing] = useState(false);
  const [reviewOnly, setReviewOnly] = useState(false);
  const [replyStatusFilter, setReplyStatusFilter] = useState<ReplyStatus | 'All'>('All');
  const [searchQuery, setSearchQuery] = useState('');
  const [isManualImportOpen, setIsManualImportOpen] = useState(false);
  const [isNonCaseOpen, setIsNonCaseOpen] = useState(false);
  const [isOtherExcludedOpen, setIsOtherExcludedOpen] = useState(false);
  const [isSingleExclusionOpen, setIsSingleExclusionOpen] = useState(false);
  const [isSenderExclusionOpen, setIsSenderExclusionOpen] = useState(false);
  const [replyStatusUpdateStatus, setReplyStatusUpdateStatus] = useState('');
  const [replyStatusHistory, setReplyStatusHistory] = useState<MessageReplyStatusHistoryItem[]>([]);
  const [reviewDetail, setReviewDetail] = useState<AiReviewDetail | null>(null);
  const [reviewStatus, setReviewStatus] = useState('');
  const [manualReviewValues, setManualReviewValues] = useState<Record<string, string>>({});
  const [copyStatus, setCopyStatus] = useState('');

  const refreshMessageLists = async () => {
    const [active, excluded, skipped] = await Promise.all([getMessages('active'), getMessages('excluded'), getSkippedGmailMessages('pending')]);
    setMessages(active);
    setExcludedMessages(excluded);
    setSkippedGmailMessages(skipped);
    return active;
  };

  useEffect(() => {
    refreshMessageLists().catch(() => {
      setMessages([]);
      setExcludedMessages([]);
      setSkippedGmailMessages([]);
    });
  }, []);

  useEffect(() => {
    const timer = window.setInterval(() => {
      refreshMessageLists().catch(() => undefined);
    }, 30_000);

    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    getGmailStatus()
      .then((status) => {
        setGmailConfigured(status.configured);
        setGmailConnected(status.connected);
        setGmailHasMore(status.hasMore === true);
        const autoPollText = status.autoPollEnabled ? `，自動同步每 ${status.autoPollIntervalSeconds} 秒` : '，自動同步關閉';
        setGmailAssistantStatus(status.connected ? `Gmail 已連接：${status.accountEmail ?? 'unknown'}${status.lastSyncedAt ? `，上次同步 ${new Date(status.lastSyncedAt).toLocaleString('zh-TW')}` : ''}${autoPollText}` : 'Gmail 尚未連接，請到 Settings 完成授權。');
      })
      .catch(() => setGmailAssistantStatus('無法讀取 Gmail 狀態。'));
  }, []);

  useEffect(() => {
    if (!targetReviewOnly) return;
    setActiveFilter('All');
    setReplyStatusFilter('All');
    setSearchQuery('');
    setReviewOnly(true);
  }, [targetReviewOnly, targetMessageId]);

  useEffect(() => {
    const visible = messages.filter((message) => matchesMessage(message, activeFilter, reviewOnly, replyStatusFilter, searchQuery));
    if (targetMessageId && visible.some((message) => message.id === targetMessageId)) {
      setSelectedMessageId(targetMessageId);
      return;
    }
    if (!visible.some((message) => message.id === selectedMessageId)) {
      setSelectedMessageId(visible[0]?.id ?? null);
    }
  }, [activeFilter, messages, replyStatusFilter, reviewOnly, searchQuery, selectedMessageId, targetMessageId]);

  useEffect(() => {
    if (lastResult) {
      setDraftReply(lastResult.extraction.suggestedReply);
      return;
    }

    setDraftReply(selectedCaseDetail?.aiExtractions[0]?.suggestedReply ?? '');
  }, [lastResult, selectedCaseDetail]);

  const filteredMessages = messages.filter((message) => matchesMessage(message, activeFilter, reviewOnly, replyStatusFilter, searchQuery));
  const guideReviewMessage = guideView === 'review'
    ? filteredMessages.find((message) => message.reviewStatus === 'pending' && message.caseId) : undefined;
  const guideCaseMessage = guideView === 'analysis' ? filteredMessages.find((message) => message.caseId) : undefined;
  const selectedMessage = guideReviewMessage ?? guideCaseMessage ?? filteredMessages.find((message) => message.id === selectedMessageId) ?? filteredMessages[0] ?? null;
  const guideReviewItem = guideView === 'review' ? reviewDetail?.items.find((item) => item.status === 'pending' && !item.isStale) : undefined;
  const gmailMessages = messages.filter((message) => message.platform === 'Gmail');
  const selectedMessageIsGmail = selectedMessage?.platform === 'Gmail';
  const manuallyClassifiedNonCaseMessages = excludedMessages.filter((message) => message.exclusionSource === 'manual_non_case');
  const otherExcludedMessages = excludedMessages.filter((message) => message.exclusionSource !== 'manual_non_case');
  const selectedMailContent = selectedMessage ? splitMailSubject(selectedMessage.text) : {subject: '', body: ''};
  const visibleExtraction = lastResult?.extraction ?? selectedCaseDetail?.aiExtractions[0] ?? null;
  const visibleCase = lastResult?.case ?? selectedCaseDetail?.case ?? null;
  const visibleAlerts = (lastResult?.alerts ?? selectedCaseDetail?.alerts ?? []).filter((alert) => alert.type !== 'missing_fields');
  const visibleSimilarCases = lastResult?.similarCases ?? selectedCaseDetail?.similarCases ?? [];
  const canShowAiWorkspace = Boolean(selectedMessage?.caseId || visibleExtraction || reviewDetail?.items.some((item) => item.status === 'pending' && !item.isStale));
  const canManageCase = Boolean(selectedMessage?.caseId || visibleCase);
  const canShowMessageLinking = !gmailWorkspaceEnabled && Boolean(selectedMessage);
  const messageNextStep = buildMessageNextStep({
    hasCase: Boolean(visibleCase),
    missingFields: visibleExtraction?.missingFields ?? [],
    hasSuggestedReply: Boolean(visibleExtraction?.suggestedReply),
    riskLevel: visibleCase?.riskLevel,
  });

  useEffect(() => {
    setShowAiWorkspace(false);
    setCopyStatus('');
    if (targetReviewOnly && targetMessageId && selectedMessage?.id === targetMessageId) {
      setActiveTool('ai');
      setShowAiWorkspace(true);
    }
  }, [selectedMessage?.id, targetMessageId, targetReviewOnly]);

  useEffect(() => {
    if (!selectedMessage?.caseId) {
      setSelectedCaseDetail(null);
      setCaseDetailError('');
      return;
    }

    let isCurrent = true;
    setSelectedCaseDetail(null);
    setCaseDetailError('');
    setDraftReply('');
    getCaseDetail(selectedMessage.caseId, {includeExcluded: true})
      .then((detail) => {
        if (isCurrent) {
          setSelectedCaseDetail(detail);
          setCaseDetailError('');
        }
      })
      .catch(() => {
        if (isCurrent) {
          setSelectedCaseDetail(null);
          setCaseDetailError('案件資料載入失敗，無法判斷相似參考案例。請重新選取訊息再試。');
        }
      });

    return () => {
      isCurrent = false;
    };
  }, [selectedMessage?.caseId]);

  useEffect(() => {
    if (!selectedMessage) {
      setReviewDetail(null);
      setReplyStatusHistory([]);
      return;
    }

    let isCurrent = true;
    Promise.all([getMessageReview(selectedMessage.id), getMessageReplyStatusHistory(selectedMessage.id)])
      .then(([detail, history]) => {
        if (isCurrent) {
          setReviewDetail(detail);
          setReplyStatusHistory(history);
          const linkedCaseId = !selectedMessage.caseId ? detail.items.find((item) => item.caseId)?.caseId : null;
          if (linkedCaseId) {
            getCaseDetail(linkedCaseId, {includeExcluded: true}).then((caseDetail) => {
              if (isCurrent) {
                setSelectedCaseDetail(caseDetail);
                setCaseDetailError('');
              }
            }).catch(() => {
              if (isCurrent) setCaseDetailError('案件資料載入失敗，無法判斷相似參考案例。請重新選取訊息再試。');
            });
          }
        }
      })
      .catch(() => {
        if (isCurrent) {
          setReviewDetail(null);
          setReplyStatusHistory([]);
        }
      });
    return () => {
      isCurrent = false;
    };
  }, [selectedMessage?.id]);

  const handleGmailSync = async (continuePrevious = false) => {
    setIsSyncingGmail(true);
    setGmailAssistantStatus('正在同步 Gmail 並套用分類篩選...');

    try {
      const result = await pollGmail(continuePrevious);
      setGmailHasMore(result.hasMore === true);
      const skippedSummary = result.skipped.reduce<Record<string, number>>((summary, item) => {
        summary[item.category] = (summary[item.category] ?? 0) + 1;
        return summary;
      }, {});
      const skippedText = Object.entries(skippedSummary).map(([category, count]) => `${category} ${count}`).join('、') || '無';
      setGmailAssistantStatus(`Gmail 同步完成：掃描 ${result.checkedCount}，匯入 ${result.importedCount}，略過 ${result.skippedCount}（${skippedText}），失敗 ${result.failedCount}`);
      await refreshMessageLists();
      setActiveFilter('Gmail');
    } catch (error) {
      setGmailAssistantStatus(error instanceof Error ? error.message : 'Gmail 同步失敗。');
    } finally {
      setIsSyncingGmail(false);
    }
  };

  const handleGmailConnect = async () => {
    try {
      const {url} = await getGmailAuthUrl();
      window.open(url, '_blank', 'noopener,noreferrer');
      setGmailAssistantStatus('已開啟 Gmail 授權頁，完成後回到 Casebee 即可同步。');
    } catch (error) {
      setGmailAssistantStatus(error instanceof Error ? error.message : '無法開啟 Gmail 授權頁。');
    }
  };

  const handleImport = async () => {
    if (!senderName.trim() || !text.trim()) {
      setImportStatus('請填寫客戶名稱與訊息內容');
      return;
    }

    try {
      const result = await importMessage({platform, senderName, text});
      setImportStatus(`已建立案件：${displayText(result.case.title, '未命名案件')}，提醒 ${result.alerts.length} 則`);
      setLastResult(result);
      await refreshMessageLists();
    } catch (error) {
      setImportStatus(error instanceof Error ? error.message : '匯入失敗');
    }
  };

  const filterVisibleMessages = (items: MessageEvent[]) => items.filter((message) => matchesMessage(message, activeFilter, reviewOnly, replyStatusFilter, searchQuery));

  const handleExcludeSelectedMessage = async () => {
    if (!selectedMessage) {
      return;
    }

    const excludedId = selectedMessage.id;
    const previousIndex = filteredMessages.findIndex((message) => message.id === excludedId);
    try {
      setLastExcludedMessageId(null);
      setExcludeStatus('排除郵件中...');
      const result = await excludeMessage(selectedMessage.id, excludeReason);
      const activeMessages = await refreshMessageLists();
      const nextVisible = filterVisibleMessages(activeMessages);
      const nextMessage = nextVisible[previousIndex] ?? nextVisible[previousIndex - 1] ?? nextVisible[0] ?? null;
      setSelectedMessageId(nextMessage?.id ?? null);
      setLastResult((current) => (current?.message.id === result.message.id ? null : current));
      setLastExcludedMessageId(result.message.id);
      setExcludeStatus(result.excludedCaseId ? '已排除單封郵件，並隱藏其自動建立的案件。' : '已排除單封郵件。');
    } catch (error) {
      setExcludeStatus(error instanceof Error ? error.message : '排除郵件失敗。');
    }
  };

  const handleExcludeSelectedSender = async () => {
    if (!selectedMessage) {
      return;
    }

    const excludedId = selectedMessage.id;
    const previousIndex = filteredMessages.findIndex((message) => message.id === excludedId);
    try {
      setLastExcludedMessageId(null);
      setExcludeStatus('建立寄件者排除規則中...');
      const result = await excludeSenderForMessage(selectedMessage.id, excludeReason);
      const activeMessages = await refreshMessageLists();
      const nextVisible = filterVisibleMessages(activeMessages);
      const nextMessage = nextVisible[previousIndex] ?? nextVisible[previousIndex - 1] ?? nextVisible[0] ?? null;
      setSelectedMessageId(nextMessage?.id ?? null);
      setLastResult((current) => (current?.message.id === result.message.id ? null : current));
      setLastExcludedMessageId(null);
      setExcludeStatus(result.learnedRule ? `${result.excludedCaseId ? '已排除郵件並隱藏其自動建立的案件；' : ''}已建立 Gmail 寄件者排除規則，未來同寄件者會自動略過。` : '已排除這封訊息；此平台沒有建立寄件者規則。');
    } catch (error) {
      setExcludeStatus(error instanceof Error ? error.message : '寄件者排除失敗。');
    }
  };

  const handleRestoreLastExcluded = async () => {
    if (!lastExcludedMessageId) return;
    setIsRestoringExcluded(true);
    setExcludeStatus('復原訊息中...');
    try {
      const result = await restoreMessage(lastExcludedMessageId);
      await refreshMessageLists();
      setSelectedMessageId(result.message.id);
      setLastExcludedMessageId(null);
      setExcludeStatus(result.restoredCaseId ? '已復原訊息與自動隱藏的案件。' : '已復原訊息。');
    } catch (error) {
      setExcludeStatus(error instanceof Error ? error.message : '復原訊息失敗。');
    } finally {
      setIsRestoringExcluded(false);
    }
  };

  const handleRestoreExcludedMessage = async (messageId: string) => {
    try {
      setRestoreStatus('恢復郵件中...');
      const result = await restoreMessage(messageId);
      await refreshMessageLists();
      setSelectedMessageId(result.message.id);
      setRestoreStatus(result.restoredCaseId ? '已恢復郵件與系統自動隱藏的案件。' : '已恢復郵件。');
    } catch (error) {
      setRestoreStatus(error instanceof Error ? error.message : '恢復郵件失敗。');
    }
  };

  const handleRestoreNonCase = async (caseId: string) => {
    try {
      setRestoreStatus('恢復手動歸類案件中...');
      const result = await restoreCase(caseId);
      await refreshMessageLists();
      const restoredMessageId = result.caseDetail?.messages[0]?.id;
      if (restoredMessageId) {
        setSelectedMessageId(restoredMessageId);
      }
      setRestoreStatus('已恢復案件與手動歸類的關聯郵件；未建立新案件。');
    } catch (error) {
      setRestoreStatus(error instanceof Error ? error.message : '恢復手動歸類案件失敗。');
    }
  };

  const handleViewExcludedCase = async (caseId: string) => {
    try {
      setRestoreStatus('讀取非商業案件關聯郵件中...');
      const detail = await getCaseDetail(caseId, {includeExcluded: true});
      setLastResult(null);
      setSelectedCaseDetail(detail);
      setSelectedMessageId(detail.messages[0]?.id ?? null);
      setRestoreStatus('已載入非商業案件與關聯郵件。');
    } catch (error) {
      setRestoreStatus(error instanceof Error ? error.message : '讀取非商業案件失敗。');
    }
  };

  const handleImportSkippedGmail = async (skippedId: string) => {
    try {
      setSkippedGmailStatus('重新匯入 Gmail 略過郵件中...');
      const result = await importSkippedGmailMessage(skippedId);
      await refreshMessageLists();
      if (result.result?.message.id) {
        setSelectedMessageId(result.result.message.id);
        setSkippedGmailStatus('已重新匯入並進入既有分析流程。');
      } else if (result.existingMessage?.id) {
        setSelectedMessageId(result.existingMessage.id);
        setSkippedGmailStatus(result.alreadyRestored ? '此 Gmail 已恢復過，已開啟既有訊息。' : '此 Gmail 已匯入過，未建立重複訊息。');
      } else {
        setSkippedGmailStatus('重新匯入完成，但沒有建立新訊息。');
      }
    } catch (error) {
      setSkippedGmailStatus(error instanceof Error ? error.message : '重新匯入 Gmail 略過郵件失敗。');
      await refreshMessageLists().catch(() => undefined);
    }
  };

  const handleReanalyzeSelectedMessage = async () => {
    if (!selectedMessage) {
      return;
    }

    setIsReanalyzing(true);
    setReanalyzeStatus('正在用新版擷取流程重新分析...');
    try {
      const result = await reanalyzeMessage(selectedMessage.id);
      setLastResult(result.case ? result : null);
      setSelectedCaseDetail(result.caseDetail);
      await refreshMessageLists();
      setReviewDetail(await getMessageReview(selectedMessage.id));
      setReanalyzeStatus(`重新分析完成：${displayText(result.extraction.projectItem, '未擷取專案')}，模型 ${result.modelName}`);
    } catch (error) {
      setReanalyzeStatus(error instanceof Error ? error.message : '重新分析失敗。');
    } finally {
      setIsReanalyzing(false);
    }
  };

  const refreshSelectedReview = async () => {
    if (!selectedMessage) return;
    const [nextMessages, nextReview] = await Promise.all([getMessages('active'), getMessageReview(selectedMessage.id)]);
    setMessages(nextMessages);
    setReviewDetail(nextReview);
    if (selectedMessage.caseId) {
      setSelectedCaseDetail(await getCaseDetail(selectedMessage.caseId));
    }
  };

  const handleResolveReview = async (item: AiReviewItem, action: 'apply' | 'keep' | 'edit') => {
    setReviewStatus('更新人工確認結果中...');
    try {
      const rawValue = manualReviewValues[item.id];
      const value = action === 'edit'
        ? item.field === 'quoteAmount'
          ? Number(rawValue)
          : item.field === 'deliverables'
            ? JSON.parse(rawValue)
            : rawValue
        : undefined;
      await resolveReview(item.id, {action, value});
      await refreshSelectedReview();
      setReviewStatus(action === 'apply' ? '已採用建議值並更新案件。' : action === 'keep' ? '已保留目前值。' : '已修改並保存案件。');
    } catch (error) {
      setReviewStatus(error instanceof Error ? error.message : '人工確認更新失敗。');
      await refreshSelectedReview().catch(() => undefined);
    }
  };

  const handleReplyStatusUpdate = async (replyStatus: ReplyStatus) => {
    if (!selectedMessage) return;
    setReplyStatusUpdateStatus('更新回覆狀態中...');
    try {
      const updated = await updateMessageReplyStatus(selectedMessage.id, replyStatus);
      setMessages((current) => current.map((message) => (message.id === updated.id ? updated : message)));
      setReplyStatusHistory(await getMessageReplyStatusHistory(selectedMessage.id));
      setReplyStatusUpdateStatus(`已標記為${replyStatusLabels[replyStatus]}。`);
    } catch (error) {
      setReplyStatusUpdateStatus(error instanceof Error ? error.message : '回覆狀態更新失敗。');
    }
  };

  const handleCopyDraft = async () => {
    try {
      await navigator.clipboard?.writeText(draftReply);
      setCopyStatus('已複製回覆草稿，尚未寄出。');
    } catch {
      setCopyStatus('無法複製，請手動選取草稿內容。');
    }
  };

  const selectReplyStatusFilter = (status: ReplyStatus | 'All') => {
    setReplyStatusFilter(status);
  };

  const exclusionControls = selectedMessageIsGmail && selectedMessage ? (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild><Button type="button" variant="secondary" size="small">更多操作</Button></DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={() => setIsSingleExclusionOpen(true)}>排除這封訊息</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => setIsSenderExclusionOpen(true)}>排除整個寄件者</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <Dialog open={isSingleExclusionOpen} onOpenChange={setIsSingleExclusionOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>排除這封訊息</DialogTitle>
            <DialogDescription>只處理目前訊息{selectedMessage.caseId ? '；若案件沒有其他 active 訊息，也會隱藏案件' : ''}。請先選擇原因。</DialogDescription>
          </DialogHeader>
          <label className="message-dialog-field">
            排除原因
            <Select value={excludeReason} onValueChange={setExcludeReason}>
              <SelectTrigger aria-label="排除原因"><SelectValue /></SelectTrigger>
              <SelectContent>{exclusionReasons.map((reason) => <SelectItem key={reason} value={reason}>{reason}</SelectItem>)}</SelectContent>
            </Select>
          </label>
          <DialogClose asChild><Button type="button" variant="danger" size="small" onClick={handleExcludeSelectedMessage}>確認排除這封訊息</Button></DialogClose>
        </DialogContent>
      </Dialog>
      <Dialog open={isSenderExclusionOpen} onOpenChange={setIsSenderExclusionOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>確認排除整個寄件者</DialogTitle>
            <DialogDescription>只會建立 Gmail 寄件者規則，影響未來同寄件者郵件；不會批次修改歷史郵件，也沒有自動復原寄件者規則。</DialogDescription>
          </DialogHeader>
          <DialogClose asChild><Button type="button" variant="danger" size="small" onClick={handleExcludeSelectedSender}>確認排除寄件者</Button></DialogClose>
        </DialogContent>
      </Dialog>
    </>
  ) : null;

  return (
    <div className="page-stack messages-workspace">
      <header className="page-header">
        <div>
          <h1>訊息整合</h1>
          <p>把跨平台訊息集中成可判讀、可建案、可回覆的工作台。</p>
        </div>
          <span className="status-pill">{usesSyntheticWorkspace ? (workspacePreviewEnabled ? '合成示範資料' : '合成資料 Demo') : gmailWorkspaceEnabled ? (gmailConnected ? 'Gmail 已連接' : 'Gmail 尚未連接') : 'Gmail 已就緒'}</span>
      </header>

      <section className="gmail-assistant-panel gmail-assistant-panel--compact" aria-label="Gmail 輔助操作">
        <div className="gmail-assistant-panel__main">
           <span>Gmail</span>
           <div>
             <h2>同步狀態</h2>
            <p>{usesSyntheticWorkspace ? (workspacePreviewEnabled ? '此處的 Gmail／LINE 訊息為合成情境，外部平台同步已停用。' : '公開 Demo 使用預先生成的 Gmail／LINE 情境，不連線外部服務。') : gmailAssistantStatus}</p>
          </div>
        </div>
        <div className="gmail-assistant-panel__metrics">
          <div><strong>{gmailMessages.length}</strong><span>Gmail 訊息</span></div>
          <div><strong>{messages.filter((message) => message.platform === 'Gmail' && message.caseId).length}</strong><span>已建案</span></div>
        </div>
        <div className="gmail-assistant-panel__actions">
          {!usesSyntheticWorkspace && !gmailConnected ? <Button type="button" onClick={handleGmailConnect} disabled={!gmailConfigured}>連接 Gmail</Button> : null}
          {!usesSyntheticWorkspace ? <Button type="button" onClick={() => void handleGmailSync()} disabled={isSyncingGmail || !gmailConnected}>{isSyncingGmail ? '同步中...' : '同步並分類 Gmail'}</Button> : <span className="status-pill">外部同步已停用</span>}
          {gmailConnected && gmailHasMore ? <Button type="button" variant="secondary" onClick={() => void handleGmailSync(true)} disabled={isSyncingGmail}>同步下一批</Button> : null}
          <Button type="button" variant="secondary" size="small" onClick={() => setActiveFilter('Gmail')}>只看 Gmail</Button>
          <Button type="button" variant="secondary" size="small" onClick={() => onNavigate('settings')}>查看同步設定</Button>
        </div>
        <details className="gmail-filter-rules">
          <summary>目前篩選標準</summary>
          <ul>
            {gmailFilterRules.map((rule) => <li key={rule}>{rule}</li>)}
          </ul>
        </details>
       </section>
      {excludeStatus ? <div className="message-operation-status" role="status">
        <span>{excludeStatus}</span>
        {lastExcludedMessageId ? <Button type="button" variant="secondary" size="small" onClick={() => void handleRestoreLastExcluded()} disabled={isRestoringExcluded}>{isRestoringExcluded ? '復原中...' : '復原這封訊息'}</Button> : null}
      </div> : null}

      <section className="messages-layout messages-layout--integrated">
        <aside className={`page-card message-list messages-inbox-panel ${showMobileReading ? 'messages-inbox-panel--mobile-hidden' : ''}`}>
          <div className="messages-panel-heading">
            <div>
              <h2>訊息串流</h2>
              <p>{filteredMessages.length} 則訊息</p>
            </div>
            <span>即時</span>
          </div>

          <label className="message-search-field">
            <span>搜尋訊息</span>
            <input value={searchQuery} onChange={(event) => setSearchQuery(event.target.value)} placeholder="搜尋寄件者或內容" aria-label="搜尋訊息" />
          </label>
          <div className="messages-filter-tabs" role="tablist" aria-label="訊息平台篩選">
            {platformFilters.map((filter) => (
              <button key={filter} type="button" className={activeFilter === filter ? 'messages-filter-tabs__button messages-filter-tabs__button--active' : 'messages-filter-tabs__button'} onClick={() => setActiveFilter(filter)}>
                {filter === 'All' ? '全部' : filter}
              </button>
            ))}
          </div>
          <button type="button" className={reviewOnly ? 'messages-filter-tabs__button messages-filter-tabs__button--active' : 'messages-filter-tabs__button'} onClick={() => setReviewOnly((current) => !current)}>
            待人工確認 {messages.filter((message) => message.reviewStatus === 'pending').length}
          </button>
          <Select value={replyStatusFilter} onValueChange={(value) => selectReplyStatusFilter(value as ReplyStatus | 'All')}>
            <SelectTrigger aria-label="回覆狀態"><SelectValue /></SelectTrigger>
            <SelectContent>{replyStatusFilters.map((status) => <SelectItem key={status} value={status}>{replyStatusLabels[status]}</SelectItem>)}</SelectContent>
          </Select>

          <DropdownMenu>
            <DropdownMenuTrigger asChild><Button type="button" variant="secondary" size="small">收件匣管理</Button></DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              {!gmailWorkspaceEnabled ? <DropdownMenuItem onSelect={() => setIsManualImportOpen(true)}>手動匯入</DropdownMenuItem> : null}
              <DropdownMenuItem onSelect={() => setIsNonCaseOpen(true)}>非商業信件 {manuallyClassifiedNonCaseMessages.length + skippedGmailMessages.length}</DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setIsOtherExcludedOpen(true)}>其他已排除郵件 {otherExcludedMessages.length}</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>

          {!gmailWorkspaceEnabled ? <details className="message-action-box" open={isManualImportOpen} onToggle={(event) => setIsManualImportOpen((event.currentTarget as HTMLDetailsElement).open)}>
            <summary>手動匯入</summary>
            <label>
              平台
              <Select value={platform} onValueChange={(value) => setPlatform(value as Platform)}>
                <SelectTrigger aria-label="平台"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="Manual">Manual</SelectItem>
                  <SelectItem value="LINE">LINE</SelectItem>
                  <SelectItem value="Gmail">Gmail</SelectItem>
                </SelectContent>
              </Select>
            </label>
            <label>
              客戶名稱
              <input value={senderName} onChange={(event) => setSenderName(event.target.value)} />
            </label>
            <label>
              訊息內容
              <textarea value={text} onChange={(event) => setText(event.target.value)} />
            </label>
            <Button type="button" onClick={handleImport}>匯入並自動建案</Button>
            {importStatus ? <p className="import-form__status">{importStatus}</p> : null}
          </details> : null}

          <div className="message-list__scroll">
            {filteredMessages.map((message) => (
                <button key={message.id} type="button" className={selectedMessage?.id === message.id ? 'message-thread-card message-thread-card--active' : 'message-thread-card'} onClick={() => { setSelectedMessageId(message.id); setLastResult(null); setExcludeStatus(''); setLastExcludedMessageId(null); setIsMessageLinkingOpen(false); setShowMobileReading(true); }}>
              <div className="message-thread-card__top">
                <span>{message.platform}</span>
                <small>{new Date(message.timestamp).toLocaleString('zh-TW', {month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit'})}</small>
              </div>
              <strong>{displayText(message.senderName, '未命名')}</strong>
              {message.platform === 'LINE' ? <small>LINE · {message.conversationType ? lineConversationLabels[message.conversationType] : '對話類型未記錄'}</small> : null}
              <p>{displayText(splitMailSubject(message.text).subject || message.text, '無主旨')}</p>
              <small>{message.caseId ? '已連結案件' : '尚未建案'}</small>
              <small>{replyStatusLabels[message.replyStatus]}</small>
              {message.reviewStatus === 'pending' ? <small>需人工確認</small> : null}
            </button>
          ))}
          {filteredMessages.length === 0 ? (
            <section className="empty-state empty-state--compact">
              <strong>沒有符合條件的訊息</strong>
              <p>請切換平台篩選、等待 Gmail 自動同步，或使用手動匯入建立測試訊息。</p>
            </section>
          ) : null}

           <details className="message-action-box" open={isNonCaseOpen} onToggle={(event) => setIsNonCaseOpen((event.currentTarget as HTMLDetailsElement).open)}>
            <summary>非商業信件 {manuallyClassifiedNonCaseMessages.length + skippedGmailMessages.length}</summary>
            {restoreStatus ? <p className="import-form__status">{restoreStatus}</p> : null}
            <p>包含已匯入後手動歸類的訊息，以及 Gmail 同步時自動略過且尚未匯入的郵件。</p>
            {manuallyClassifiedNonCaseMessages.length > 0 ? manuallyClassifiedNonCaseMessages.map((message) => (
              <article key={message.id} className="message-thread-card">
                <div className="message-thread-card__top">
                  <span>{message.platform}</span>
                  <small>{new Date(message.timestamp).toLocaleString('zh-TW', {month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit'})}</small>
                </div>
                <strong>{displayText(message.senderName, '未命名')}</strong>
                <p>{displayText(splitMailSubject(message.text).subject || message.text, '無主旨')}</p>
                <small>{exclusionSourceLabels[message.exclusionSource ?? 'legacy'] ?? message.exclusionSource ?? '舊版紀錄'}・{displayText(message.excludedReason, '未記錄原因')}</small>
                <small>已匯入 Message・Case ID {message.caseId ?? '無'}</small>
                <div className="detail-action-row">
                  {message.caseId ? <button type="button" onClick={() => void handleRestoreNonCase(message.caseId!)}>恢復案件</button> : <button type="button" onClick={() => void handleRestoreExcludedMessage(message.id)}>恢復郵件</button>}
                  {message.caseId ? <button type="button" onClick={() => void handleViewExcludedCase(message.caseId!)}>檢視關聯郵件</button> : null}
                </div>
              </article>
            )) : <p>目前沒有手動歸類的非商業案件。</p>}
            <h3>Gmail 自動略過</h3>
            {skippedGmailStatus ? <p className="import-form__status">{skippedGmailStatus}</p> : null}
            {skippedGmailMessages.length > 0 ? skippedGmailMessages.map((item) => (
              <article key={item.id} className="message-thread-card">
                <div className="message-thread-card__top">
                  <span>{item.category}</span>
                  <small>{new Date(item.skippedAt).toLocaleString('zh-TW', {month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit'})}</small>
                </div>
                <strong>{displayText(item.sender, '未知寄件者')}</strong>
                <p>{displayText(item.subject || item.snippet, '無主旨')}</p>
                <small>{displayText(item.reason, '未記錄原因')}・來源 {displayText(item.source, 'unknown')}</small>
                {item.lastError ? <small>上次失敗：{displayText(item.lastError, '')}</small> : null}
                 <Button type="button" variant="secondary" size="small" onClick={() => void handleImportSkippedGmail(item.id)}>重新匯入</Button>
              </article>
            )) : <p>目前沒有待處理的 Gmail 自動略過紀錄。</p>}
          </details>
           <details className="message-action-box" open={isOtherExcludedOpen} onToggle={(event) => setIsOtherExcludedOpen((event.currentTarget as HTMLDetailsElement).open)}>
            <summary>其他已排除郵件 {otherExcludedMessages.length}</summary>
            {otherExcludedMessages.length > 0 ? otherExcludedMessages.map((message) => (
              <article key={message.id} className="message-thread-card">
                <div className="message-thread-card__top">
                  <span>{message.platform}</span>
                  <small>{new Date(message.timestamp).toLocaleString('zh-TW', {month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit'})}</small>
                </div>
                <strong>{displayText(message.senderName, '未命名')}</strong>
                <p>{displayText(splitMailSubject(message.text).subject || message.text, '無主旨')}</p>
                <small>{exclusionSourceLabels[message.exclusionSource ?? 'legacy'] ?? message.exclusionSource ?? '舊版紀錄'}・{displayText(message.excludedReason, '未記錄原因')}</small>
                <button type="button" onClick={() => void handleRestoreExcludedMessage(message.id)}>恢復郵件</button>
              </article>
            )) : <p>目前沒有其他已排除郵件。</p>}
           </details>
          </div>
        </aside>

        <section className={`message-chat-panel ${showMobileReading ? 'message-chat-panel--mobile-visible' : ''}`}>
          <article className="page-card message-chat-card">
            <div className="messages-panel-heading">
              <div>
                <Button type="button" variant="ghost" size="small" className="messages-mobile-back" onClick={() => setShowMobileReading(false)}>返回訊息清單</Button>
                <h2>{displayText(selectedMessage?.senderName, '尚無訊息')}</h2>
                <p>{selectedMessage ? `${selectedMessage.platform}・${new Date(selectedMessage.timestamp).toLocaleString('zh-TW')}` : '等待訊息'}</p>
                {selectedMailContent.subject ? <p className="message-chat-subject">主旨：{displayText(selectedMailContent.subject, '')}</p> : null}
                {selectedMessage?.platform === 'LINE' ? (
                  <>
                    <p>LINE 對話：{selectedMessage.conversationType ? lineConversationLabels[selectedMessage.conversationType] : '類型未記錄'}</p>
                  </>
                ) : null}
              </div>
              <div className="message-chat-header-actions">
                {canShowAiWorkspace ? <Button type="button" variant="secondary" size="small" onClick={() => { setActiveTool('ai'); setShowAiWorkspace((current) => !current); }}>{showAiWorkspace ? '收合 AI 面板' : '開啟 AI 工作面板'}</Button> : null}
                <span>{selectedMessage?.caseId ? '已建案' : '待處理'}</span>
                {exclusionControls}
              </div>
            </div>
            <div className="message-conversation">
              {selectedMessage ? (
                <article className="message-bubble" data-onboarding-target="conversation">
                   <pre>{displayText(selectedMailContent.body || selectedMessage.text, '', {preserveLines: true})}</pre>
                  <small>{new Date(selectedMessage.timestamp).toLocaleString('zh-TW')}</small>
                </article>
              ) : <p>目前沒有訊息。</p>}
              {showAiWorkspace && visibleExtraction?.suggestedReply ? (
                <article className="message-bubble message-bubble--ai">
                  <p>{displayText(visibleExtraction.suggestedReply, '', {preserveLines: true})}</p>
                  <small>AI 建議回覆</small>
                </article>
              ) : null}
            </div>
            <nav className="message-tool-tabs" aria-label="訊息工作工具">
              <button type="button" className={activeTool === 'ai' ? 'message-tool-tabs__button message-tool-tabs__button--active' : 'message-tool-tabs__button'} onClick={() => { setActiveTool('ai'); setShowAiWorkspace(true); }}>AI 協助</button>
              <button type="button" className={activeTool === 'case' ? 'message-tool-tabs__button message-tool-tabs__button--active' : 'message-tool-tabs__button'} onClick={() => { setActiveTool('case'); setShowAiWorkspace(false); }}>案件管理</button>
              <button type="button" className={activeTool === 'organize' ? 'message-tool-tabs__button message-tool-tabs__button--active' : 'message-tool-tabs__button'} onClick={() => { setActiveTool('organize'); setShowAiWorkspace(false); }}>訊息整理</button>
            </nav>
            {activeTool === 'case' ? <section className="message-tool-panel">
              <h3>案件管理</h3>
              {visibleCase ? <>
                <div className="message-tool-panel__summary"><strong>{displayText(visibleCase.title, '未命名案件')}</strong><span>{visibleCase.customerName}・{visibleCase.status}</span><span>{visibleCase.quoteAmount ? `報價 NT$ ${visibleCase.quoteAmount.toLocaleString('zh-TW')}` : '尚未報價'}・{visibleCase.expectedDeadline ?? '未填期限'}</span></div>
                <Button type="button" variant="secondary" size="small" onClick={() => setCaseDrawerId(visibleCase.id)}>查看案件詳情</Button>
              </> : <p>這封訊息目前尚未關聯案件。可從下方「管理關聯」選擇既有案件；目前沒有安全的既有 Message 建案 API。</p>}
            </section> : null}
            {activeTool === 'organize' ? <section className="message-tool-panel">
              <h3>訊息整理</h3>
              {selectedMessage ? <>
                {selectedMessage.caseId ? <div className="reply-status-actions"><span>回覆狀態：{replyStatusLabels[selectedMessage.replyStatus]}</span><Button type="button" size="small" onClick={() => void handleReplyStatusUpdate('replied')}>標記為已回覆</Button><Button type="button" variant="secondary" size="small" onClick={() => void handleReplyStatusUpdate('pending_reply')}>標記為待回覆</Button></div> : null}
                <p>單封排除只處理目前訊息；寄件者排除會建立 Gmail 規則，影響未來符合條件的郵件。</p>
              </> : <p>尚未選取訊息。</p>}
            </section> : null}
            {activeTool === 'case' && selectedMessage && !canManageCase ? <section className="message-case-guidance">
              <strong>尚未建案</strong>
              <p>先判斷是否為案件需求；目前保留原始訊息閱讀，低頻整理操作在可用時會出現在右上角「更多操作」。</p>
            </section> : null}
            {activeTool === 'case' && selectedMessage && canShowMessageLinking ? <details className="message-linking-disclosure" open={isMessageLinkingOpen} onToggle={(event) => setIsMessageLinkingOpen(event.currentTarget.open)}>
              <summary>{selectedMessage.caseId ? '跨平台關聯與審核' : '建立案件關聯'} <small>需要時展開管理</small></summary>
              {isMessageLinkingOpen ? <CrossPlatformLinkPanel key={selectedMessage.id} messageId={selectedMessage.id} hideDemoTechnicalDetails onChanged={refreshSelectedReview} /> : null}
            </details> : null}
          </article>

          {showAnalysis && canShowAiWorkspace ? <section className="message-analysis-stack">
            <article className="page-card message-analysis">
              <div className="messages-panel-heading">
                <div>
                  <h2>AI 判讀與下一步</h2>
                  <p>{lastResult ? `剛匯入完成｜模型 ${lastResult.modelName}` : visibleExtraction ? '已讀取此案件的 AI 判讀結果' : '此訊息尚未產生 AI 判讀'}</p>
                </div>
              </div>
            {visibleExtraction ? (
              <>
                {visibleCase ? (
                  <section className="analysis-case-summary">
                     <span className={`risk-badge risk-badge--${visibleCase.riskLevel}`}>{formatRiskLevel(visibleCase.riskLevel)}</span>
                    <div>
                      <strong>{displayText(visibleCase.title, '未命名案件')}</strong>
                      <p>{visibleCase.code}｜{visibleCase.status}{visibleCase.excludedAt ? `｜${exclusionSourceLabels[visibleCase.exclusionSource ?? 'legacy'] ?? visibleCase.exclusionSource ?? '已排除'}` : ''}</p>
                    </div>
                    <Button type="button" variant="secondary" size="small" onClick={() => setCaseDrawerId(visibleCase.id)}>查看案件詳情</Button>
                     {visibleCase.exclusionSource === 'manual_non_case' ? <Button type="button" variant="secondary" size="small" onClick={() => void handleRestoreNonCase(visibleCase.id)}>恢復案件</Button> : null}
                  </section>
                ) : null}
                 <div className="entity-grid entity-grid--summary" data-onboarding-target="message-analysis">
                   <span>客戶名稱</span><strong>{displayText(visibleExtraction.clientName, '未擷取')}</strong>
                   <span>專案項目</span><strong>{displayText(visibleExtraction.projectItem, '未擷取')}</strong>
                   <span>預算 / 報價金額</span><strong>{visibleExtraction.quoteAmount ? `$${visibleExtraction.quoteAmount.toLocaleString()}` : '未擷取'}</strong>
                   <span>需求目的</span><strong>{visibleExtraction.intent}</strong>
                   <span>案件狀態</span><strong>{visibleExtraction.caseStatus}</strong>
                 </div>
                 <span className="analysis-label">案件摘要</span>
                 <p className="analysis-text" data-onboarding-target="message-analysis" style={{whiteSpace: 'pre-line'}}>{displayText(visibleExtraction.summary, '尚無摘要', {preserveLines: true})}</p>
                 <details className="analysis-detail-disclosure">
                   <summary>查看 AI 擷取明細</summary>
                   <div className="entity-grid">
                     <span>交付項目</span><strong>{formatDeliverables(visibleExtraction.deliverables)}</strong>
                     <span>預期到期時間</span><strong>{visibleExtraction.expectedDeadline ?? '未擷取'}</strong>
                     <span>缺少資料</span><strong>{visibleExtraction.missingFields.length > 0 ? visibleExtraction.missingFields.map(formatField).join('、') : '無'}</strong>
                   </div>
                 </details>
                 {reviewDetail && reviewDetail.items.length > 0 ? (
                   <section className="review-workflow-card">
                     <div className="messages-panel-heading">
                       <div>
                         <h3>AI 人工確認</h3>
                         <p>確認前不會覆寫案件關鍵欄位。請比較既有值與 AI 建議值後決定。</p>
                         <small>來源訊息：{selectedMessage?.platform ?? '未知平台'}／{displayText(selectedMessage?.senderName, '未知寄件者')}・對應案件：{displayText(visibleCase?.title, '尚未建立案件')}</small>
                       </div>
                      <span>{reviewDetail.items.filter((item) => item.status === 'pending' && !item.isStale).length} 待處理</span>
                    </div>
                    {reviewDetail.items.map((item) => (
                      <article key={item.id} data-onboarding-target={item === guideReviewItem ? 'review-actions' : undefined}
                        className={item.status === 'pending' ? 'review-field-row' : 'review-field-row review-field-row--resolved'}>
                        <div>
                          <strong>{formatField(item.field)}</strong>
                           <small>{item.isConflict ? '衝突' : reviewSourceLabels[item.source] ?? '欄位變更'}・{item.isStale ? '案件已更新，此建議已過期' : reviewStatusLabels[item.status] ?? '待確認'}</small>
                        </div>
                        <div><span>既有值</span><p>{formatReviewValue(item.existingValue)}</p></div>
                        <div><span>建議值</span><p>{formatReviewValue(item.suggestedValue)}</p></div>
                        {item.status === 'pending' && !item.isStale ? (
                          <div className="review-field-actions">
                            <Button type="button" size="small" onClick={() => void handleResolveReview(item, 'apply')}>採用建議值</Button>
                            <Button type="button" variant="secondary" size="small" onClick={() => void handleResolveReview(item, 'keep')}>保留目前值</Button>
                            <input value={manualReviewValues[item.id] ?? ''} onChange={(event) => setManualReviewValues((current) => ({...current, [item.id]: event.target.value}))} placeholder={item.field === 'deliverables' ? '[{"name":"品牌短影音","quantity":3,"unit":"支"}]' : '手動修改值'} />
                             <Button type="button" variant="secondary" size="small" onClick={() => void handleResolveReview(item, 'edit')} disabled={!manualReviewValues[item.id]?.trim()}>修改後採用</Button>
                          </div>
                        ) : null}
                      </article>
                    ))}
                    {reviewDetail.history.length > 0 ? <small>已建立 {reviewDetail.history.length} 筆 review history。</small> : null}
                    {reviewStatus ? <p>{reviewStatus}</p> : null}
                  </section>
                ) : null}
                <section className="next-step-card">
                  <span>下一步</span>
                  <strong>{messageNextStep.title}</strong>
                  <p>{messageNextStep.detail}</p>
                  <Button type="button" variant="secondary" size="small" onClick={handleReanalyzeSelectedMessage} disabled={isReanalyzing}>{isReanalyzing ? '重新分析中...' : '用新版 AI 流程重新分析'}</Button>
                  {reanalyzeStatus ? <small>{reanalyzeStatus}</small> : null}
                </section>
             {selectedMessage?.caseId ? (
                  <section className="reply-status-card">
                    <span>回覆狀態</span>
                    <strong>{replyStatusLabels[selectedMessage.replyStatus]}</strong>
                    <p>來源：{selectedMessage.replyStatusSource === 'user' ? '人工設定' : '系統預設'}｜更新時間：{new Date(selectedMessage.replyStatusUpdatedAt).toLocaleString('zh-TW')}</p>
                    <div className="reply-status-actions">
                       <Button type="button" size="small" onClick={() => void handleReplyStatusUpdate('replied')}>標記為已回覆</Button>
                       <Button type="button" variant="secondary" size="small" onClick={() => void handleReplyStatusUpdate('pending_reply')}>標記為待回覆</Button>
                       <Button type="button" variant="secondary" size="small" onClick={() => void handleReplyStatusUpdate('no_reply_needed')}>標記為不需回覆</Button>
                    </div>
                    {replyStatusUpdateStatus ? <small>{replyStatusUpdateStatus}</small> : null}
                    {replyStatusHistory.length > 0 ? (
                      <div className="reply-status-history">
                        <strong>狀態紀錄</strong>
                        {replyStatusHistory.slice(0, 4).map((item) => (
                          <small key={item.id}>{replyStatusLabels[item.previousStatus ?? 'All']} → {replyStatusLabels[item.newStatus]}・{item.source === 'user' ? '人工' : '系統'}・{new Date(item.changedAt).toLocaleString('zh-TW')}</small>
                        ))}
                      </div>
                    ) : <small>尚無狀態變更紀錄。</small>}
                  </section>
                ) : null}
                {visibleAlerts.length > 0 ? <div className="alerts-list">
                  <h3>規則提醒</h3>
                  {visibleAlerts.map((alert) => (
                    <article key={alert.id} className={`alert-card alert-card--${alert.severity}`}>
                      <div className="alert-card__top">
                        <strong>{alert.title}</strong>
                        <span>{alertTypeLabels[alert.type] ?? '規則提醒'}</span>
                      </div>
                      <p>{formatBackendText(alert.message)}</p>
                    </article>
                  ))}
                </div> : null}
                 <SimilarCasesList items={visibleSimilarCases} error={caseDetailError} />
              </>
             ) : selectedMessage ? (
               <>
                 <section className="analysis-empty-state">
                   <strong>{caseDetailError ? '案件資料載入失敗' : selectedMessage.caseId ? 'AI 判讀資料載入中' : '尚未建案'}</strong>
                   <p>{caseDetailError || (selectedMessage.caseId ? '正在讀取此案件既有的 AI 擷取資料。' : '這封訊息還沒有進入建案流程，因此中間欄不顯示原信，只保留給分析結果。')}</p>
                </section>
              </>
            ) : (
              <p>目前沒有訊息。</p>
            )}
            </article>

          </section> : null}

            {showAiWorkspace && (selectedMessage?.caseId || visibleExtraction?.suggestedReply) ? <article className="page-card message-reply-card">
            <div className="messages-panel-heading">
              <div>
                <h2>AI 回覆草稿</h2>
                <p>可直接編輯後複製使用</p>
              </div>
            </div>
            <textarea value={draftReply} onChange={(event) => setDraftReply(event.target.value)} placeholder="匯入訊息後會產生建議回覆" />
             <Button type="button" onClick={() => void handleCopyDraft()}>複製回覆</Button>
             {copyStatus ? <small role="status">{copyStatus}</small> : null}
           </article> : null}
        </section>
      </section>
      {caseDrawerId ? <CaseDrawer caseId={caseDrawerId} initialCase={visibleCase ?? undefined} onClose={() => setCaseDrawerId(null)} onNavigate={onNavigate} onUpdated={(updatedCase) => {
        setSelectedCaseDetail((current) => current?.case.id === updatedCase.id ? {...current, case: updatedCase} : current);
        setLastResult((current) => current?.case.id === updatedCase.id ? {...current, case: updatedCase} : current);
      }} /> : null}
    </div>
  );
}
