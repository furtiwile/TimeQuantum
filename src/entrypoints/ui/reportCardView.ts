import type { HostSnapshot, VisualToggles } from '../../domain/types';
import type { AnalyticsResult } from '../../domain/interfaces';
import { $, SectionDiffer, copyTextToClipboard, el, iconEl } from './dom';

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
  const titleGroup = el('div', 'ti-card-title-group');
  titleGroup.append(
    el('h2', '', 'Markdown Summary Report'),
    el('div', 'ti-card-sub', 'Ready to paste into notes, standups, or journals'),
  );
  head.append(titleGroup);
  const copyBtn = el('button', 'ti-pill-btn');
  copyBtn.type = 'button';
  copyBtn.append(iconEl('content_copy'), document.createTextNode('Copy Markdown'));
  copyBtn.addEventListener('click', async () => {
    try {
      await copyTextToClipboard(res.insights.markdownReport);
      onNotify('Markdown report copied to clipboard.', 'SUCCESS');
    } catch {
      onNotify('Could not copy report automatically.', 'WARNING');
    }
  });
  head.append(copyBtn);

  const pre = el('pre', 'ti-report-pre', res.insights.markdownReport);
  host.append(head, pre);
}
