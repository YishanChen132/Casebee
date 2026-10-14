# P6-D Deliverables Design Audit

Status: read-only design audit. No schema or runtime implementation was added in P6-D1.

## Current Schema

- `deliverables` and `scope` currently exist as missing-field names only.
- Shared definitions are in `packages/shared/src/index.ts` as `MissingFieldName` values and stage requirements.
- `cases` has no `deliverables` or `scope` persisted fact column.
- `ai_extractions` has no `deliverables` or `scope` persisted fact column.
- Existing JSONB fact columns are `required_materials`, `provided_materials`, and review/thread metadata such as `extracted_fields`, `field_sources`, and `conflicting_fields`.
- UI labels for `deliverables` and `scope` exist for missing-field display, not for concrete extracted values.

## Current Data Flow

1. Extraction
   - `extractMessage` returns `AiExtraction` with `projectItem`, amounts, deadlines, `nextAction`, materials, intent, status, missing fields, summary, and suggested reply.
   - `deliverables` and `scope` can be added to `missingFields`, but no extracted value is returned.

2. Shared Types
   - `AiExtraction` and `CaseRecord` do not contain `deliverables` or `scope` value fields.
   - `ThreadAwareField` cannot compare, inherit, or flag conflicts for deliverables/scope values today.

3. Repository
   - `createAiExtraction` persists only the existing `AiExtraction` columns.
   - `createCaseFromExtraction`, `updateCaseFromThreadExtraction`, and `updateCaseFromReanalysis` persist only existing case fields.
   - `mapCase` maps no deliverables/scope values.

4. API
   - Case detail and import responses expose `CaseRecord` and `AiExtraction` as typed in shared.
   - No endpoint accepts or returns concrete deliverables/scope values today.

5. UI
   - Kanban and Messages pages display `projectItem` as the project/category field.
   - Missing-field labels render `deliverables` and `scope`, but there is no separate value display or editor.

## Migration Need

Persisting deliverables/scope as first-class facts requires a migration.

Recommended columns if implemented in P6-D2:

- `ai_extractions.deliverables JSONB NOT NULL DEFAULT '[]'::jsonb`
- `cases.deliverables JSONB NOT NULL DEFAULT '[]'::jsonb`
- Optional later: `ai_extractions.scope TEXT` and `cases.scope TEXT`, or `scope JSONB` if scope needs structured included/excluded work.

No migration is needed if deliverables remain summary-only or missing-field-only.

## P0 Field Merge Compatibility

- Deliverables should follow the same thread-aware rules as critical factual fields.
- New message with empty deliverables should inherit existing deliverables.
- New non-empty deliverables should be compared item-by-item against existing deliverables.
- Additive deliverables can be merged when compatible.
- Conflicting quantities, units, or item types should set `needsHumanReview` instead of silently overwriting.
- Terminal events should not erase deliverables; cancellation/completion may clear open actions/materials but should preserve historical scope facts.

## Suggested Representation

Use structured arrays instead of overloading `projectItem`.

```ts
interface DeliverableItem {
  item: string;
  quantity: number | null;
  unit: string | null;
  detail: string | null;
}
```

Examples:

- `{item: '品牌短影音', quantity: 3, unit: '支', detail: null}`
- `{item: 'IG 貼文', quantity: 6, unit: '張', detail: '風格參考品牌 IG'}`
- `{item: 'Instagram Reels', quantity: 1, unit: '支', detail: '30-60 秒'}`

For multiple deliverables, store one object per deliverable. Avoid storing a single display string as the only canonical value.

## ProjectItem Separation

Keep `projectItem` as the normalized category/service field.

Display deliverables separately from `projectItem`:

- Project: `短影音`
- Deliverables: `3 支品牌短影音`

This preserves existing search, RAG examples, Kanban grouping, and field merge behavior while allowing concrete output details to be displayed accurately.

## Next Action Deadline

P6-D1 intentionally does not add `nextActionDeadline`.

Observed R02 text includes an action deadline: `2026/10/20 前回覆合作意願`. Current deadline fields represent production/submission/publish timing, not response/action timing.

Recommendation for P6-D2 decision:

- Add `nextActionDeadline TEXT` only if UI needs due-date sorting, overdue alerts, or reminders for action items.
- If added, include it in `AiExtraction`, `CaseRecord`, `ThreadAwareField`, repositories, API responses, alerts, and UI.
- Do not overload `expectedDeadline`, `submissionDeadline`, or `publishDeadline` with reply/action deadlines.

## P6-D2 Scope Recommendation

Minimal P6-D2 implementation should be one of these explicit scopes:

1. Display-only: improve summaries to mention deliverable strings without persistence. No migration.
2. Persisted deliverables: add structured `deliverables` JSONB to `ai_extractions` and `cases`, update shared types, repositories, thread merge, API, UI, and tests. Migration required.
3. Full scope model: add both structured `deliverables` and scope metadata. Migration required and higher conflict-resolution complexity.

Recommended next step: implement option 2 before adding broader `scope`, because R02's observed gap is concrete deliverable quantity/detail rather than a full scope boundary problem.
