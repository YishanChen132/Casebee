import {businessTaxIdCandidates} from './businessTaxIdCandidates';

const cases: Array<{texts: string[]; expected: string[]}> = [
  {texts: ['統編：12345678', '統一編號 87654321', '公司統編: 01234567'], expected: ['12345678', '87654321', '01234567']},
  {texts: ['統編12345678，統一編號：12345678'], expected: ['12345678']},
  {texts: ['日期 20261118 電話 23456789 訂單 12345678'], expected: []},
  {texts: ['統編：123456789 統編：1234567 統編：12345678x'], expected: []},
  {texts: ['統編：2026/11/18 統編：02-12345678 統編：12345678-9'], expected: []},
  {texts: ['統編：請洽 12345678 統編：\n12345678'], expected: []},
  {texts: [], expected: []},
];

for (const {texts, expected} of cases) {
  const actual = businessTaxIdCandidates(texts);
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(`Candidate mismatch: ${JSON.stringify({texts, expected, actual})}`);
  }
}
