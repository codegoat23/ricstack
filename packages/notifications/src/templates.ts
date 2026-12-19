import type { ApprovalCheckpoint, JobRecord } from '@ricstack/core';

function esc(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function wrapEmail(title: string, bodyHtml: string): string {
  return `<!doctype html>
<html>
<body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; color: #0f172a; line-height: 1.5; max-width: 640px; margin: 0 auto; padding: 24px;">
  <div style="border-bottom: 2px solid #2563eb; padding-bottom: 12px; margin-bottom: 20px;">
    <strong style="font-size: 18px; color: #0f172a;">RicStack AI Software Factory</strong>
    <div style="color: #64748b; font-size: 13px;">${esc(title)}</div>
  </div>
  ${bodyHtml}
  <hr style="border: 0; border-top: 1px solid #e2e8f0; margin: 28px 0 12px;" />
  <p style="font-size: 12px; color: #64748b;">Sent autonomously by RicStack. Approval links are single-use and time-limited.</p>
</body>
</html>`;
}

export function renderJobStartedEmail(job: JobRecord, dashboardUrl: string): { subject: string; html: string } {
  const subject = `[RicStack] Started: ${job.issueTitle} (${job.id})`;
  const html = wrapEmail(
    `Job Started — ${job.id}`,
    `<p>RicStack has started processing <strong>${esc(job.issueTitle)}</strong>.</p>
     <ul>
       <li><strong>Job ID:</strong> <code>${esc(job.id)}</code></li>
       <li><strong>Source:</strong> ${esc(job.source)}</li>
       ${job.figmaUrl ? `<li><strong>Figma Design:</strong> <a href="${esc(job.figmaUrl)}">${esc(job.figmaUrl)}</a></li>` : ''}
       ${job.targetRepo ? `<li><strong>Target Repository:</strong> ${esc(job.targetRepo)} (${esc(job.repoMode)})</li>` : ''}
     </ul>
     <p><a href="${esc(dashboardUrl)}" style="display:inline-block;background:#2563eb;color:#fff;padding:10px 16px;border-radius:6px;text-decoration:none;">Open RicStack Dashboard</a></p>`,
  );
  return { subject, html };
}

const CHECKPOINT_LABELS: Record<ApprovalCheckpoint, string> = {
  plan: 'Specification & Architecture Approval Required',
  escalation: 'Human Escalation Decision Required',
  delivery: 'Final Delivery Approval Required',
};

export function renderApprovalRequestEmail(
  job: JobRecord,
  checkpoint: ApprovalCheckpoint,
  summaryBullets: string[],
  approvalUrl: string,
  details: string,
): { subject: string; html: string } {
  const label = CHECKPOINT_LABELS[checkpoint];
  const subject = `[RicStack] Action Required (${checkpoint}): ${job.issueTitle}`;
  const bulletsHtml =
    summaryBullets.length > 0
      ? `<ul>${summaryBullets.map((b) => `<li>${esc(b)}</li>`).join('')}</ul>`
      : '';

  const html = wrapEmail(
    `${label} — ${job.id}`,
    `<p><strong>${esc(label)}</strong> for <strong>${esc(job.issueTitle)}</strong> (<code>${esc(job.id)}</code>).</p>
     ${bulletsHtml}
     ${details ? `<pre style="background:#f8fafc;border:1px solid #e2e8f0;padding:12px;border-radius:6px;white-space:pre-wrap;font-size:13px;">${esc(details.slice(0, 2000))}</pre>` : ''}
     ${job.prUrl ? `<p>Pull Request: <a href="${esc(job.prUrl)}">${esc(job.prUrl)}</a></p>` : ''}
     <p style="margin-top:20px;">
       <a href="${esc(approvalUrl)}" style="display:inline-block;background:#16a34a;color:#fff;padding:12px 18px;border-radius:6px;text-decoration:none;font-weight:600;">Review &amp; Approve / Request Changes</a>
     </p>`,
  );
  return { subject, html };
}

export function renderDeliveryEmail(job: JobRecord, dashboardUrl: string): { subject: string; html: string } {
  const subject = `[RicStack] Delivered: ${job.issueTitle} (${job.id})`;
  const html = wrapEmail(
    `Application Delivered — ${job.id}`,
    `<p><strong>${esc(job.issueTitle)}</strong> has passed all deterministic checks, reviews, and approvals, and has been merged.</p>
     <ul>
       <li><strong>Job ID:</strong> <code>${esc(job.id)}</code></li>
       <li><strong>Rounds:</strong> ${job.round}</li>
       <li><strong>Total API Cost:</strong> $${job.costUsd.toFixed(4)}</li>
       ${job.targetRepo ? `<li><strong>Repository:</strong> ${esc(job.targetRepo)}</li>` : ''}
       ${job.prUrl ? `<li><strong>Pull Request:</strong> <a href="${esc(job.prUrl)}">${esc(job.prUrl)}</a></li>` : ''}
     </ul>
     <p><a href="${esc(dashboardUrl)}" style="display:inline-block;background:#2563eb;color:#fff;padding:10px 16px;border-radius:6px;text-decoration:none;">View Delivery Artifacts</a></p>`,
  );
  return { subject, html };
}

export function renderRejectedEmail(job: JobRecord, reason: string): { subject: string; html: string } {
  const subject = `[RicStack] Closed/Rejected: ${job.issueTitle} (${job.id})`;
  const html = wrapEmail(
    `Job Rejected — ${job.id}`,
    `<p>Job <strong>${esc(job.issueTitle)}</strong> (<code>${esc(job.id)}</code>) was closed as rejected.</p>
     <p><strong>Reason:</strong> ${esc(reason)}</p>`,
  );
  return { subject, html };
}
