import { statSync } from 'node:fs';
import type { ReportTool } from '@af/shared';
import type { Repo } from '../store/repo.ts';
import type { EventBus } from '../events/bus.ts';
import { AppError } from '../util/errors.ts';
import { checkReport, reduceReports, statusOf } from './derive-reported.ts';

const isFileOnDisk = (p: string) => { try { return statSync(p).isFile(); } catch { return false; } };

/** `POST /internal/report` (spec reported-line §3): check the main agent's report against its works so far, then store it. */
export class ReportService {
  constructor(private d: { repo: Repo; bus: EventBus; isFile?: (p: string) => boolean }) {}

  handle(sessionId: string, tool: string, input: Record<string, unknown>): { ok: boolean; text: string } {
    if (!this.d.repo.getSession(sessionId)) throw new AppError(404, 'Unknown Agent Factory session.');
    const past = this.d.repo.reportsForSession(sessionId);
    const works = reduceReports(past);
    const err = checkReport(works, tool, input, this.d.isFile ?? isFileOnDisk);
    if (err) return { ok: false, text: `Rejected: ${err}. Now: ${statusOf(works)}` };
    const e = this.d.bus.publish({ t: 'line.reported', sessionId, tool: tool as ReportTool, input });
    return { ok: true, text: statusOf(reduceReports([...past, e])) };
  }
}
