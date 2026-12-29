import type {Lead, Snapshot} from './inbox.ts';

function esc(value: string | number): string {
  return String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

const icons = {
  inbox: '<path d="M3 13 6 5h12l3 8v6H3zM3 13h5l2 3h4l2-3h5"/>',
  log: '<path d="M3 5v5h5M3 10a9 9 0 1 1 2 8M12 7v5l4 2"/>',
  mail: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m4 7 8 6 8-6"/>',
  pen: '<path d="m15 5 4 4M4 20l5-1L21 7a2 2 0 0 0 0-3l-1-1a2 2 0 0 0-3 0L5 15z"/>',
  check: '<path d="m5 12 5 5L20 7"/>',
  send: '<path d="M21 3 3 10l8 3 3 8zM11 13 21 3"/>',
  back: '<path d="M4 12h16M10 6l-6 6 6 6"/>',
  next: '<path d="M4 12h16M14 6l6 6-6 6"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
};

function icon(name: keyof typeof icons): string {
  return `<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none"
    stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${icons[name]}</svg>`;
}

const stages = { new: 'New', contacted: 'Contacted', qualified: 'Qualified', closed: 'Closed' };
const states = { pending: 'Pending review', approved: 'Approved', rejected: 'Rejected', sent: 'Mock sent' };
const dateFormat = new Intl.DateTimeFormat('en-US', {
  month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit',
});

function timestamp(ms: number): string {
  return `<time datetime="${new Date(ms).toISOString()}">${esc(dateFormat.format(ms))}</time>`;
}

function avatar(lead: Lead): string {
  const parts = lead.name.trim().split(/\s+/);
  const initials = [parts[0], ...(parts.length > 1 ? [parts.at(-1)] : [])]
    .map(part => Array.from(part ?? '')[0] ?? '').join('').toUpperCase();
  return `<span class="avatar tone-${lead.id % 6}" aria-hidden="true">${esc(initials)}</span>`;
}

function summary(data: Snapshot): string {
  return `<section class="summary" aria-label="Pipeline">
    <dl>${Object.entries(stages).map(([stage, label]) => `
      <div><dt><i class="${stage}"></i>${label}</dt>
        <dd>${data.leads.filter(lead => lead.stage === stage).length}</dd></div>`).join('')}</dl>
    <div class="quota">${icon('clock')} Mock sends in the last hour
      <strong>${esc(data.sentLastHour)} / ${esc(data.limit)}</strong>
      <span class="meter" aria-hidden="true">${Array.from({ length: data.limit }, (_, i) =>
        `<span class="${i < data.sentLastHour ? 'used' : ''}"></span>`).join('')}</span>
    </div>
  </section>`;
}

function leadList(data: Snapshot, selected?: Lead): string {
  return `<nav id="leads" tabindex="-1" aria-labelledby="list-title">
    <header><h2 id="list-title">All leads <span>${data.leads.length}</span></h2>
      ${selected ? '<a class="jump" href="#review">View selected ' + icon('next') + '</a>' : ''}
      <span>Score</span></header>
    <ul>${data.leads.map(lead => `
      <li><a href="/?lead=${esc(lead.id)}#review"${lead.id === selected?.id ? ' aria-current="true"' : ''}>
        ${avatar(lead)}
        <span class="who"><strong>${esc(lead.name)}</strong>
          <small>${esc(stages[lead.stage])} <span>·</span> ${esc(states[lead.status])}</small>
        </span>
        <span class="score ${lead.score >= 75 ? 'high' : lead.score >= 45 ? 'medium' : 'low'}">
          <span class="sr">Lead score </span>${esc(lead.score)}</span>
      </a></li>`).join('')}</ul>
  </nav>`;
}

function form(lead: Lead, contents: string): string {
  return `<form method="post" action="/action">
    <input type="hidden" name="id" value="${esc(lead.id)}">
    <input type="hidden" name="version" value="${esc(lead.version)}">
    ${contents}
  </form>`;
}

function reject(lead: Lead): string {
  return form(lead, '<button name="action" value="reject" class="reject">Reject</button>');
}

function editor(lead: Lead): string {
  const approved = lead.status === 'approved';
  return `<div class="editor"${approved ? ' id="edit-draft" tabindex="-1"' : ''}>
    ${form(lead, `
      <label for="draft" class="sr">Reply draft</label>
      <textarea id="draft" name="draft" required maxlength="4000" rows="6" dir="auto">
${esc(lead.draft)}</textarea>
      ${approved ? '<p class="note">Saving changes returns this draft to pending review.</p>' : ''}
      <div class="actions">
        ${approved ? '<a href="#review">Cancel</a>' : ''}
        <button name="action" value="edit">Save draft</button>
        ${approved ? '' : `<button class="primary" name="action" value="approve">${icon('check')} Approve</button>`}
      </div>`)}
    ${approved ? '' : reject(lead)}
  </div>`;
}

function reply(lead: Lead, atLimit: boolean): string {
  if (lead.status === 'pending') return editor(lead);
  const frozen = `<div class="frozen" dir="auto">${esc(lead.draft)}</div>`;
  if (lead.status === 'approved') {
    return `${editor(lead)}
      <div class="approved-view">${frozen}
        ${atLimit ? '<p class="note">Hourly mock send limit reached. Refresh later to check availability.</p>' : ''}
        <div class="actions">
          ${reject(lead)}
          <a class="button" href="#edit-draft">Edit draft</a>
          ${form(lead, `<button class="primary" name="action" value="send"${atLimit ? ' disabled' : ''}>
            ${icon('send')} Mock send</button>`)}
        </div>
      </div>`;
  }
  const next = lead.stage === 'contacted' ? 'qualified' : lead.stage === 'qualified' ? 'closed' : null;
  return frozen + (lead.status === 'sent' && next
    ? form(lead, `<div class="actions"><button class="primary" name="action" value="advance">
        Mark as ${next} ${icon('next')}</button></div>`) : '');
}

function review(lead: Lead, data: Snapshot): string {
  return `<header class="person">
      ${avatar(lead)}
      <div><h2 dir="auto">${esc(lead.name)}</h2><p>${esc(lead.email)}</p></div>
      <span class="stage"><i class="${esc(lead.stage)}"></i>${esc(stages[lead.stage])}</span>
    </header>
    <div class="assessment">
      <div><span>Lead score</span><strong>${esc(lead.score)}<small> / 100</small></strong></div>
      <p dir="auto">${esc(lead.reason)}</p>
    </div>
    <div class="section-title"><h3>${icon('mail')} Inquiry</h3>${timestamp(lead.createdAt)}</div>
    <p class="message" dir="auto">${esc(lead.message)}</p>
    <section class="reply" aria-labelledby="reply-title">
      <div class="section-title"><h3 id="reply-title">${icon('pen')} Reply draft</h3>
        <span class="state ${esc(lead.status)}">${esc(states[lead.status])}</span>
      </div>
      ${reply(lead, data.sentLastHour >= data.limit)}
    </section>`;
}

function auditLog(data: Snapshot): string {
  const names = new Map(data.leads.map(lead => [lead.id, lead.name]));
  return `<section class="panel audit" id="audit" tabindex="-1" aria-labelledby="audit-title">
    <header><h2 id="audit-title">${icon('log')} Audit log</h2><a href="#leads">Back to inbox</a></header>
    <ol>${data.audit.map(event => `<li>
      ${timestamp(event.at)}
      <strong>${esc(event.action)}</strong>
      ${event.leadId !== null && names.has(event.leadId)
        ? `<a href="/?lead=${esc(event.leadId)}#review">${esc(names.get(event.leadId)!)}</a>`
        : '<span>System</span>'}
    </li>`).join('')}</ol>
    ${data.audit.length ? '' : '<p>No activity yet.</p>'}
  </section>`;
}

export function renderPage(data: Snapshot, selectedId?: number, notice?: string): string {
  const selected = data.leads.find(lead => lead.id === selectedId) ?? data.leads[0];
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Lead Inbox</title>
  <link rel="stylesheet" href="/style.css">
</head>
<body>
  <a href="#review" class="skip">Skip to review</a>
  <header class="top"><div class="wrap">
    <h1><span class="logo">${icon('inbox')}</span>Lead Inbox</h1>
    <span class="demo"><i></i>Local demo</span>
    <a href="#audit">${icon('log')} Audit log</a>
  </div></header>
  <main class="wrap">
    ${summary(data)}
    ${notice ? `<p class="notice" role="alert">${esc(notice)}</p>` : ''}
    <div class="panel workspace">
      ${leadList(data, selected)}
      <article id="review" tabindex="-1" aria-label="Lead review">
        <a class="jump" href="#leads">${icon('back')} All leads</a>
        ${selected ? review(selected, data) : '<h2>No leads yet</h2><p>New inquiries will appear here.</p>'}
      </article>
    </div>
    <p class="footnote">Fictional sample leads. Mock sends are logged locally. No email is sent.</p>
    ${auditLog(data)}
  </main>
</body>
</html>`;
}
