import { routes } from './transport';

const REPORT_DIRECTORY = 'spec/reports/';

function isReportName(name: string) {
  return /^[^/\\\x00-\x1f\x7f]+\.md$/u.test(name) && !name.includes('..');
}

export function reportName(link?: string) {
  if (!link?.startsWith(REPORT_DIRECTORY)) return undefined;
  const name = link.slice(REPORT_DIRECTORY.length);
  return isReportName(name) ? name : undefined;
}

export function reportPath(roomId: string, name: string) {
  if (!isReportName(name)) return undefined;
  return routes.report.path.replace(':id', encodeURIComponent(roomId)).replace(':name', encodeURIComponent(name));
}

export type ReportFile = { name: string; text: string };
export type ReportResult = { file: ReportFile } | { error?: string };
