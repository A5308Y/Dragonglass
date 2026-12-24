// Standalone concept study. All data belongs to this page and resets on reload.
const stage = document.querySelector('#stage');
const dialog = document.querySelector('dialog');
const notice = document.querySelector('#notice');
const scenes = ['lake', 'table', 'horizon'];
const defaultScene = 'horizon';
const initialScene = location.hash.slice(1);
let scene = scenes.includes(initialScene) ? initialScene : defaultScene;
let day, session, noticeTimeout;

const actions = [
  ['Replace heating system', 'Compare heat pump installers', 'Choose an efficient heating system for the house.'],
  ['Winter gathering', 'Confirm the guest list', 'Bring everyone together before the end of the year.']
];
const reviews = ['Home office', 'Garden redesign', 'Spring trip'];
const views = {
  today: 'Today', next: 'What to do next?', sitting: 'Sitting', board: 'Actions',
  checklists: 'Checklists', inbox: 'Inbox', projects: 'Projects', brainstorm: 'Brainstorm',
  chat: 'Chat', review: 'Project Review', someday: 'Someday/Maybe Review', feeds: 'RSS Feeds',
  statistics: 'Statistics'
};
const examples = {
  checklists: ['Morning routine', 'Close down for the day'],
  brainstorm: ['What would make the house warmer this winter?', 'A quieter home office'],
  chat: ['Compare the two heating proposals', 'Plan a week away in spring'],
  someday: ['Build a reading nook', 'Learn to sail'],
  feeds: ['Passive houses in cold climates', 'A field guide to the northern lakes']
};
const icons = {
  play: '<circle cx="12" cy="12" r="10"/><path fill="currentColor" stroke="none" d="M10 7.5v9l7-4.5z"/>',
  arrow: '<path d="M4 12h16m-7-7 7 7-7 7"/>',
  plus: '<path d="M12 4v16M4 12h16"/>',
  close: '<path d="m5 5 14 14M5 19 19 5"/>',
  focus: '<path d="M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5"/><circle cx="12" cy="12" r="3"/>',
  calendar: '<rect x="3" y="5" width="18" height="16" rx="1"/><path d="M7 3v4m10-4v4M3 10h18"/>'
};
function icon(name) {
  return `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${icons[name]}</svg>`;
}
const brand = `<div class="brand"><svg aria-hidden="true" viewBox="0 0 36 42" fill="currentColor">
  <path d="M18 1 4 25l12 15-6-15zM21 5l-7 21 5 15 1-23 5 9-4 12 11-14z"/></svg>Dragonglass</div>`;
const button = (key, label = views[key], cls = '') => `<button class="${cls}" data-open="${key}">${label}</button>`;
const label = text => `<span class="label">${text}</span>`;
const dot = count => count ? `<span class="dot" aria-label="${count} waiting"></span>` : '';
const escapeText = text => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const pad = n => String(n).padStart(2, '0');
const inbox = () => day.queue.filter(item => item.kind === 'Inbox');
const clear = () => !day.queue.length && !day.review.length;
const estimate = () => `About ${Math.ceil(day.queue.length * 4 / 3)} min`;
const statusText = () => day.queue.length ? `${day.queue.length} ${day.queue.length === 1 ? 'thing' : 'things'} to decide` :
  day.review.length ? `${day.review.length} ${day.review.length === 1 ? 'project' : 'projects'} to review` : 'All clear';
const primary = () => day.queue.length ? 'decide' : day.review.length ? 'review' : 'next';
const primaryText = () => day.queue.length ? 'Decide now' : day.review.length ? 'Look at Projects' : views.next;
function reset(allClear) {
  day = {
    queue: allClear ? [] : [
      {kind:'Overdue', text:'Send the signed estimate'},
      {kind:'Follow-up', text:'Check with Lena about the floor plan'},
      {kind:'Follow-up', text:'Ask the electrician for an installation date'},
      {kind:'Inbox', text:'Look into attic insulation'},
      {kind:'Inbox', text:'Book a table for Friday'},
      {kind:'Inbox', text:'Read the energy report'}
    ],
    review: allClear ? [] : [...reviews], focus: 0, added: []
  };
  session = null;
  render();
}
function header(nav = '') {
  return `<header>${brand}${nav}<div class="utilities">
    <time datetime="2026-12-24T09:42"><span>Thu 24 Dec</span> 09:42</time>
    ${button('capture', icon('plus') + 'Capture <kbd>C</kbd>', 'capture')}
  </div></header>`;
}
function startButton() {
  return button('start', icon('play') + 'Start 25 minutes', 'start');
}
function lake() {
  const links = [[primary(), primaryText()], ...(clear() ? [] : [['next', views.next]]),
    ['projects', 'Projects'], ['board', 'Actions'], ['inbox', 'Inbox', inbox().length],
    ['review', 'Project Review', day.review.length], ['more', 'More views']];
  return `${header()}<div class="mist" style="--fog:${Math.min(1, (day.queue.length + day.review.length) / 9)}"></div>
    <section class="lake-menu">
      <h1>${clear() ? 'All clear' : 'Today'}</h1>
      <p>${clear() ? 'Everything has its place.' : statusText() + (day.queue.length ? ' &nbsp;·&nbsp; ' + estimate() : '')}</p>
      <nav aria-label="Today menu">${links.filter(([key], i) => !i || key !== primary()).map(([key, text, count], i) =>
        button(key, text + dot(count) + icon('arrow'), i ? '' : 'lead')).join('')}</nav>
    </section>
    <aside class="preview"></aside>
    <section class="lake-bottom">
      ${button('project', label(icon('focus') + 'In focus') + actions[day.focus][1], 'subject')}
      ${startButton()}
      ${button('calendar', label(icon('calendar') + 'Up next') + '<b>11:00</b> Team meeting', 'subject appointment')}
    </section>`;
}
function breakdown() {
  const groups = [['inbox','Inbox','Inbox'],['follow','Follow-ups','Follow-up'],['late','Overdue','Overdue']];
  return groups.map(([key, text, kind]) => {
    const count = day.queue.filter(item => item.kind === kind).length;
    return button(key, text + `<b>${pad(count)}</b>`, count ? 'waiting' : '');
  }).join('');
}
function table() {
  const nav = `<nav aria-label="Main"><span>Today</span>${button('board')}${button('projects')}${button('review','Review')}${button('more','More')}</nav>`;
  const [project, action] = actions[day.focus];
  return `${header(nav)}<div class="console">
    <section class="situation">
      ${label('Situation')}
      <h1>${clear() ? 'All clear' : day.queue.length ? pad(day.queue.length) : '00'}</h1>
      <p>${clear() ? 'Everything has its place.' : day.queue.length ? 'Decisions · ' + estimate() : 'Nothing to decide'}</p>
      <div class="counts">${breakdown()}</div>
      ${button(primary(), primaryText() + icon('arrow'), 'cta')}
      ${button('review', label('Project Review') + (day.review.length ? day.review.length + ' of 12 due for review' : '12 projects reviewed'), 'review')}
    </section>
    <section class="timeline">
      ${label(icon('calendar') + 'Thursday, 24 December')}
      <div class="track">
        <div class="now"><b>09:42</b><strong>Now</strong></div>
        ${button('gap', '78 minutes available' + icon('arrow'), 'gap')}
        ${button('meeting', '<b>11:00</b>Team meeting<small>Until 12:00</small>', 'event')}
        ${button('later', '2h 30m available' + icon('arrow'), 'gap long')}
        ${button('dentist', '<b>14:30</b>Dentist<small>Until 15:30</small>', 'event')}
      </div>
    </section>
    <section class="focus">
      ${label(icon('focus') + 'In focus')}
      <div class="pager">${button('switch', '<span aria-label="Previous project">‹</span>')}<span>0${day.focus + 1} / 02</span>${button('switch', '<span aria-label="Next project">›</span>')}</div>
      ${button('project', project + icon('arrow'), 'project')}
      ${label('Next action')}<h2>${action}</h2>${startButton()}
    </section>
    </div><nav class="dock" aria-label="Quick links">${button('next')}${button('checklists')}${button('inbox')}${button('more', 'All views')}</nav>`;
}
function horizon() {
  const [project, action] = actions[day.focus];
  const nav = `<nav aria-label="Main">${button('board')}${button('projects')}${button('review', 'Review' + dot(day.review.length))}${button('more', 'All views')}</nav>`;
  const line = clear() ? 'Everything has its place.' : statusText() + (day.queue.length ? ' &nbsp;·&nbsp; ' + estimate() : '');
  const slots = [
    ['gap', '09:42', '78 min free', 'free'],
    ['meeting', '11:00', 'Team meeting', 'booked'],
    ['later', '12:00', '2h 30m free', 'free'],
    ['dentist', '14:30', 'Dentist', 'booked']
  ];
  return `${header(nav)}
    <div class="mist" style="--fog:${Math.min(1, (day.queue.length + day.review.length) / 9)}"></div>
    <section class="briefing">
      <h1>${clear() ? 'All clear' : 'Today'}</h1>
      <p>${line}</p>
      ${day.queue.length ? `<div class="tally">${breakdown()}</div>` : ''}
      <div class="choices">
        ${button(primary(), primaryText() + icon('arrow'), 'cta')}
        ${clear() ? button('inbox') : button('next')}
      </div>
    </section>
    <section class="outlook" aria-label="Focus and schedule">
      <div class="current">
        <div>
          <div class="focus-line">${label(icon('focus') + 'In focus')}${button('project',project)}
            ${button('switch', `<span aria-label="Switch project">${day.focus + 1} / 2 &nbsp;›</span>`, 'cycle')}
          </div>
          ${button('project',action,'focus-action')}
        </div>
        ${startButton()}
      </div>
      <nav class="horizon-track" aria-label="Today's schedule">
        ${slots.map(([key, time, title, type]) =>
          button(key, `<span>${time}</span><strong>${title}</strong>`, type)).join('')}
        <span class="finish">15:30</span>
      </nav>
    </section>`;
}
function render() {
  document.body.className = scene + (clear() ? ' clear' : '') + (session ? ' sitting' : '');
  document.querySelectorAll('[data-scene]').forEach(el => el.setAttribute('aria-pressed', el.dataset.scene === scene));
  document.querySelector('[data-open="state"]').setAttribute('aria-pressed', clear());
  stage.innerHTML = session ? sitting() : {lake, table, horizon}[scene]();
  stage.scrollTop = 0;
  updateClock();
}
function sitting() {
  return `${header()}<section class="timer">${label('Sitting')}<h1 id="clock"></h1>
    <h2>${escapeText(session.text)}</h2>
    ${button('pause', session.until ? 'Pause' : 'Resume', 'cta')}${button('end', 'End Sitting')}</section>`;
}
function updateClock() {
  if (!session) return;
  const seconds = Math.max(0, Math.ceil((session.until ? session.until - Date.now() : session.left) / 1000));
  if (!seconds) {
    session = null;
    render();
    showNotice('Sitting complete');
  } else document.querySelector('#clock').textContent = pad(Math.floor(seconds / 60)) + ':' + pad(seconds % 60);
}
setInterval(updateClock, 500);
function showNotice(text) {
  notice.textContent = text;
  clearTimeout(noticeTimeout);
  noticeTimeout = setTimeout(() => notice.textContent = '', 2400);
}

function panel(title, body, eyebrow = 'Dragonglass') {
  dialog.innerHTML = button('close', icon('close'), 'close') + label(eyebrow) +
    `<h2 id="heading">${title}</h2>` + body;
  dialog.querySelector('.close').setAttribute('aria-label', 'Close');
  if (!dialog.open) dialog.showModal();
  dialog.scrollTop = 0;
  dialog.querySelector('input, button:not(.close)')?.focus({preventScroll:true});
}
const rows = items => items.map(text => `<p class="row">${escapeText(text)}</p>`).join('');
const link = (key, text = views[key]) => button(key, text + icon('arrow'), 'link');
const links = keys => keys.map(key => link(key)).join('');
function openView(key) {
  if (Object.hasOwn(examples, key)) {
    panel(views[key], rows(examples[key]), 'Sample view');
  } else if (['inbox','follow','late'].includes(key)) {
    const kind = {inbox:'Inbox', follow:'Follow-up', late:'Overdue'}[key];
    const items = day.queue.filter(item => item.kind === kind);
    panel({inbox:'Inbox', follow:'Follow-ups', late:'Overdue'}[key],
      (items.length ? rows(items.map(i => i.text)) + link('decide', 'Decide now') : '<p>Nothing waiting.</p>') +
      (key === 'inbox' ? link('capture', 'Capture something') : ''));
  } else if (key === 'decide') {
    const item = day.queue[0];
    if (!item) return openView(primary());
    panel(escapeText(item.text), link('add', 'Make a Next Action') + link('done', 'Already done'),
      item.kind + ' · ' + day.queue.length + ' left');
  } else if (key === 'review') {
    panel('Project Review', day.review.length ? rows([day.review[0]]) + link('reviewed', 'Mark reviewed') :
      '<p>All 12 active projects reviewed.</p>', day.review.length + ' remaining');
  } else if (key === 'capture') {
    panel('Quick Capture', `<form><input aria-label="Inbox item" placeholder="What’s on your mind?" maxlength="500" required autocomplete="off">
      <button class="cta" type="submit">Add to Inbox ${icon('arrow')}</button></form><small>Saved only for this preview.</small>`);
  } else if (key === 'help') {
    panel('Try the menus', `<p>Explore the same sample day in three settings. Changes stay in this tab until you reset or reload. All clear loads a fresh sample.</p>
      ${rows(['1 / 2 / 3    Switch concept', 'A    Toggle All clear', 'C    Capture', 'D    Decide or review', 'S    Start a Sitting', 'M    All views', 'Esc    Close preview'])}`, 'Concept study');
  } else if (key === 'more') {
    panel('All views', links(Object.keys(views)));
  } else if (key === 'today') {
    panel(statusText(), link(primary(), primaryText()) + link('calendar', 'Fixed today') + links(['next','sitting'].filter(k => k !== primary())));
  } else if (key === 'survey') {
    panel('Measure the attic for insulation', '<p>Allow 90 minutes before the dentist appointment.</p>' +
      button('surveyStart', icon('play') + 'Start 90 minutes', 'start'), 'Home improvements');
  } else if (['board','gap','later','next','sitting'].includes(key)) {
    const title = {gap:'78 minutes available', later:'2h 30m available'}[key] || views[key];
    const timed = key === 'gap' || key === 'later';
    panel(title, actions.map(([,text], i) => link('action' + i, text + (timed ? ' · 25 min' : ''))).join('') +
      (key === 'later' || key === 'board' ? link('survey', 'Measure the attic for insulation · 90 min') : '') +
      day.added.map((text, i) => link('added' + i, escapeText(text))).join(''), 'Choose an action');
  } else if (key === 'projects') {
    panel('Projects', actions.map(([text], i) => link('action' + i, text)).join('') + link('review'), 'In focus');
  } else if (key === 'project') {
    const [project, text, outcome] = actions[day.focus];
    panel(project, `<p>${outcome}</p>${label('Next action')}${rows([text])}${startButton()}`, 'In focus');
  } else if (key === 'statistics') {
    panel('Statistics', rows([`${12 - day.review.length} of 12 projects reviewed`, `${day.added.length} actions added this session`]));
  } else if (['meeting','dentist','calendar'].includes(key)) {
    panel('Fixed today', rows([...(key === 'dentist' ? [] : ['11:00 – 12:00   Team meeting']),
      ...(key === 'meeting' ? [] : ['14:30 – 15:30   Dentist'])]), 'Thursday, 24 December');
  }
}
function selectScene(name) {
  scene = name;
  location.hash = name;
  render();
}
window.addEventListener('hashchange', () => {
  const name = location.hash.slice(1) || defaultScene;
  if (name !== scene && scenes.includes(name)) {
    dialog.close();
    scene = name;
    render();
  }
});
function command(key) {
  if (key === 'close') return dialog.close();
  if (key === 'reset' || key === 'state') {
    reset(key === 'state' && !clear());
    showNotice(clear() ? 'All clear sample loaded' : 'Sample day reset');
  } else if (key === 'add' || key === 'done' || key === 'reviewed') {
    if (key === 'reviewed') day.review.shift();
    else {
      const item = day.queue.shift();
      if (key === 'add') day.added.push(item.text);
    }
    render();
    if (key === 'reviewed' && day.review.length) return openView('review');
    if (key !== 'reviewed' && day.queue.length) return openView('decide');
    dialog.close();
    showNotice(clear() ? 'All clear' : statusText());
  } else if (key === 'switch' || key.startsWith('action')) {
    const scrollTop = stage.scrollTop;
    day.focus = key === 'switch' ? 1 - day.focus : Number(key.slice(6));
    render();
    stage.scrollTop = scrollTop;
    if (key !== 'switch') openView('project');
    else stage.querySelector('.pager button, .cycle')?.focus({preventScroll:true});
  } else if (key === 'start' || key === 'surveyStart' || key.startsWith('added')) {
    const text = key === 'surveyStart' ? 'Measure the attic for insulation' :
      key === 'start' ? actions[day.focus][1] : day.added[Number(key.slice(5))];
    dialog.close();
    session = {text, until:Date.now() + (key === 'surveyStart' ? 90 : 25) * 60000};
    render();
  } else if (key === 'pause') {
    if (session.until) {
      session.left = session.until - Date.now();
      session.until = null;
    } else session.until = Date.now() + session.left;
    render();
  } else if (key === 'end') {
    session = null;
    render();
  } else openView(key);
}
document.addEventListener('click', event => {
  const target = event.target.closest('button');
  if (target?.dataset.scene) selectScene(target.dataset.scene);
  else if (target?.dataset.open) command(target.dataset.open);
  else if (event.target === dialog) {
    const box = dialog.getBoundingClientRect();
    if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) dialog.close();
  }
});
dialog.addEventListener('submit', event => {
  event.preventDefault();
  const field = dialog.querySelector('input');
  if (!field.value.trim()) return field.focus();
  day.queue.push({kind:'Inbox', text:field.value.trim()});
  dialog.close();
  render();
  showNotice('Added to sample Inbox');
});
document.addEventListener('keydown', event => {
  if (dialog.open || event.altKey || event.ctrlKey || event.metaKey || event.repeat) return;
  const key = event.key.toLowerCase();
  if (['1','2','3'].includes(key)) selectScene(scenes[Number(key) - 1]);
  else if (key === 'c') command('capture');
  else if (key === 'a') command('state');
  else if (key === '?') command('help');
  else if (!session) {
    if (key === 's') command('start');
    if (key === 'd') command(primary());
    if (key === 'm') command('more');
    if (key === 'arrowdown' || key === 'arrowup') {
      event.preventDefault();
      const items = [...stage.querySelectorAll('button')].filter(el => el.offsetWidth);
      const index = items.indexOf(document.activeElement);
      const next = index < 0 && key === 'arrowup' ? items.length - 1 :
        (index + (key === 'arrowdown' ? 1 : -1) + items.length) % items.length;
      items[next]?.focus();
    }
  }
});
function preview(event) {
  const aside = stage.querySelector('.preview');
  if (!aside) return;
  const key = event.target.closest('.lake-menu button')?.dataset.open;
  const content = {
    next:actions[day.focus][1], projects:actions.map(([name]) => name).join(' · '),
    board:'Compare heat pump installers · Confirm the guest list',
    inbox:inbox()[0]?.text || 'Nothing waiting.', review:day.review[0] || 'All projects reviewed.',
    more:'Sitting · Checklists · Brainstorm · Chat · RSS Feeds · Statistics'
  };
  aside.innerHTML = content[key] ? label(views[key] || 'More views') + escapeText(content[key]) : '';
}
stage.addEventListener('pointerover', preview);
stage.addEventListener('focusin', preview);
stage.addEventListener('pointerleave', () => stage.querySelector('.preview')?.replaceChildren());
reset(false);
