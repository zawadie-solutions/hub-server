// "Adult groups & outreach" for one store on the Settings page: review the groups the AI found, use the draft message,
// and record where each conversation stands.
window.BAMOutreach = (() => {
  'use strict';

  function h(tag, props = {}, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat()) if (kid) el.append(kid.nodeType ? kid : document.createTextNode(kid));
    return el;
  }

  const CATEGORY = { hobby_club: 'Hobby club', employer: 'Employer', college: 'College', social_club: 'Social club', community_org: 'Community', other: 'Other' };
  const STATUS = { not_contacted: 'Not contacted', contacted: 'Contacted', replied: 'Replied', booked: 'Booked', not_a_fit: 'Not a fit' };
  let filter = '';   // status shown; '' = everything except "not a fit"

  /** How outreach is going for each kind of group, so the team can see which approach works. */
  function summary(groups) {
    const rows = Object.keys(CATEGORY).map((c) => {
      const of = groups.filter((g) => g.category === c);
      const contacted = of.filter((g) => ['contacted', 'replied', 'booked'].includes(g.status)).length;
      return { c, contacted, replied: of.filter((g) => ['replied', 'booked'].includes(g.status)).length, booked: of.filter((g) => g.status === 'booked').length };
    }).filter((r) => r.contacted);
    if (!rows.length) return null;
    return h('div', { class: 'table-wrap mt-8' }, h('table', { class: 'table' },
      h('caption', { class: 'sr-only', text: 'Outreach results by type of group' }),
      h('thead', {}, h('tr', {}, ['Type', 'Contacted', 'Replied', 'Booked'].map((t) => h('th', { scope: 'col', text: t })))),
      h('tbody', {}, rows.map((r) => h('tr', {}, h('td', { text: CATEGORY[r.c] }), h('td', { text: String(r.contacted) }), h('td', { text: String(r.replied) }), h('td', { text: String(r.booked) }))))));
  }

  function card(g, { api, toast, refresh }) {
    const save = async (body, apply) => {
      try { await api(`api/admin/groups/${g.id}`, { method: 'PATCH', body }); apply(); refresh(); return true; }
      catch (err) { if (err.status !== 401) toast(`Could not update: ${err.message}`, 'error', 7000); refresh(); return false; }
    };
    const reviewed = !!g.reviewed_at;
    const review = h('button', { type: 'button', class: 'link-btn', text: reviewed ? 'Undo review' : 'Mark as reviewed',
      onclick: () => save({ reviewed: !reviewed }, () => { g.reviewed_at = reviewed ? null : new Date().toISOString(); g.is_new = false; }) });

    const status = h('select', { id: `gStatus${g.id}` }, Object.entries(STATUS).map(([v, t]) =>
      h('option', { value: v, text: t, selected: v === g.status, disabled: !reviewed && ['contacted', 'replied', 'booked'].includes(v) })));
    status.addEventListener('change', () => save({ status: status.value }, () => { g.status = status.value; if (status.value !== 'not_contacted' && status.value !== 'not_a_fit') g.contacted_at ||= new Date().toISOString(); }));

    const notes = h('textarea', { id: `gNotes${g.id}`, rows: '2', maxlength: '1000', placeholder: 'e.g. Spoke to the events coordinator, follow up in January.' });
    notes.value = g.notes || '';
    notes.addEventListener('change', () => save({ notes: notes.value }, () => { g.notes = notes.value.trim(); toast('Note saved', 'ok', 2000); }));

    const message = [g.draft_subject && `Subject: ${g.draft_subject}`, g.draft_message].filter(Boolean).join('\n\n');
    const copy = h('button', { type: 'button', class: 'btn btn--sm', text: 'Copy message', onclick: async () => {
      try { await navigator.clipboard.writeText(message); toast('Message copied', 'ok', 2000); }
      catch { toast('Your browser blocked copying. Select the text and copy it manually.', 'error'); }
    } });

    return h('li', { class: 'group' },
      h('div', { class: 'group__head' },
        h('strong', { text: g.name }),
        h('span', { class: 'badge badge--neutral', text: CATEGORY[g.category] || 'Other' }),
        g.check_by_hand && !reviewed && h('span', { class: 'badge badge--warn', text: 'Check source by hand' }),
        g.is_new && h('span', { class: 'badge badge--info', text: 'New' }),
        !g.seen_latest && h('span', { class: 'badge badge--warn', text: 'Not seen in the latest search' })),
      h('p', { class: 'small', text: `Why: ${g.why}` }),
      h('p', { class: 'small', text: `Approach: ${g.approach}` }),
      g.draft_message && h('details', { class: 'group__msg' }, h('summary', { text: 'Draft message' }), h('p', { class: 'small', text: message }), copy),
      h('div', { class: 'kmeta' },
        g.sources.length > 0 && h('span', { class: 'kmeta__src' }, 'Sources: ', g.sources.flatMap((u, i) => {
          if (!/^https?:\/\//i.test(u)) return [];
          return [i ? ', ' : '', h('a', { href: u, target: '_blank', rel: 'noopener noreferrer', text: new URL(u).hostname.replace(/^www\./, '') })];
        })),
        h('span', { class: reviewed ? 'kmeta__ok' : 'kmeta__todo' }, reviewed ? 'Reviewed · used in answers ' : g.check_by_hand ? 'The app could not read this page. Open it and confirm the group is listed before you review it ' : 'Not reviewed yet · check the source before contacting ', review)),
      g.contacted_at && g.status !== 'not_contacted' && h('p', { class: 'small muted', text: `First contacted ${new Date(g.contacted_at).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}` }),
      h('div', { class: 'group__track' },
        h('div', {}, h('label', { for: `gStatus${g.id}`, text: 'Status' }), status),
        h('div', {}, h('label', { for: `gNotes${g.id}`, text: 'Notes' }), notes)));
  }

  function render(store, tools) {
    const groups = store.groups ?? [];
    const shown = groups.filter((g) => (filter ? g.status === filter : g.status !== 'not_a_fit'));
    const count = (v) => groups.filter((g) => g.status === v).length;
    return h('section', { class: 'outreach', 'aria-label': 'Adult groups and outreach' },
      h('div', { class: 'section-head mt-8' }, h('h3', { text: `Adult groups & outreach (${groups.length})` })),
      !groups.length && h('p', { class: 'empty', text: 'No groups yet. They are searched for together with the local research (use "Re-run research" above). This needs web search on the OpenAI account.' }),
      groups.length > 0 && h('div', { class: 'chips', role: 'group', 'aria-label': 'Show groups by status' },
        [['', 'Open', groups.length - count('not_a_fit')], ...Object.entries(STATUS).map(([v, t]) => [v, t, count(v)])]
          .map(([v, t, n]) => h('button', { type: 'button', class: 'chip', 'aria-pressed': String(filter === v), text: `${t} (${n})`, onclick: () => { filter = v; tools.refresh(); } }))),
      summary(groups),
      shown.length ? h('ul', { class: 'glist' }, shown.map((g) => card(g, tools))) : groups.length > 0 && h('p', { class: 'empty', text: 'No groups with this status.' }));
  }

  return { render };
})();
