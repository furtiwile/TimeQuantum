import type { HostSnapshot, VisualToggles } from '../../domain/types';
import type { AnalyticsResult } from '../../domain/interfaces';
import { $, SectionDiffer, el } from './dom';

export function renderReportCard(
  snapshot: HostSnapshot,
  res: AnalyticsResult,
  toggles: VisualToggles,
  differ: SectionDiffer,
  onNotify: (msg: string, type: 'SUCCESS' | 'WARNING') => void,
): void {
  const hidden =
    !toggles.showInsightMarkdownReport ||
    snapshot.prefs.activeTab === 'habits' ||
    snapshot.prefs.activeTab === 'activity';
  if (!differ.shouldUpdate('reportCard', hidden ? null : res.insights.markdownReport)) return;

  const host = $('tiReportCard');
  if (hidden) {
    host.classList.add('hidden');
    host.replaceChildren();
    return;
  }
  host.classList.remove('hidden');
  host.replaceChildren();

  const head = el('div', 'ti-card-head');
  head.append(el('h2', '', 'Markdown Summary Report'));
  const copyBtn = el('button', 'btn-outline', 'Copy Markdown');
  copyBtn.type = 'button';
  copyBtn.addEventListener('click', async () => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(res.insights.markdownReport);
      } else {
        const ta = el('textarea');
        ta.value = res.insights.markdownReport;
        document.body.append(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
      }
      onNotify('Markdown report copied to clipboard.', 'SUCCESS');
    } catch {
      onNotify('Could not copy report automatically.', 'WARNING');
    }
  });
  head.append(copyBtn);

  const pre = el('pre', 'text-sm', res.insights.markdownReport);
  pre.style.margin = '0';
  pre.style.whiteSpace = 'pre-wrap';
  host.append(head, pre);
}
