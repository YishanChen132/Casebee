export function businessTaxIdCandidates(texts: string[]): string[] {
  const candidates = new Set<string>();
  for (const text of texts) {
    for (const match of text.matchAll(/(?:公司統編|統一編號|統編)[ \t]*(?:[:：][ \t]*)?([0-9]{8})(?![0-9A-Za-z]|[-/][0-9])/g)) {
      candidates.add(match[1]);
    }
  }
  return [...candidates];
}
