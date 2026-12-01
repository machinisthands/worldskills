/* Machinist Hands — comments (js/comments.js). One file for the WorldSkills pages and the Mechanical
 * Workshop pages; needs window.MH (js/app.js on WorldSkills, js/engage.js on the Workshop pages) first.
 *
 * Stored in Firebase Firestore (collection "comments"); writing needs Google sign-in.
 * - Comments appear at once. Bad words (English, Malayalam, Manglish) and links are refused here and,
 *   with the same list, by firestore.rules.
 * - Every comment has 👍 / 👎 (one vote per Google account) and Reply. Replies sit under the comment
 *   (one level, like YouTube); a reply to a reply goes under the same comment, starting with @name.
 * - The site owner (the e-mail in firestore.rules) can give a comment a ❤️ and can delete any comment.
 *   Writers can edit and delete their own. Edit / Delete stay hidden until a comment is long-pressed
 *   (phone) or double-clicked (computer), and Delete asks once more.
 * - 🔔 in the header (after signing in once): replies to your comments and ❤️ from the owner; for the
 *   owner, every new comment on the site. "New" = since you last opened the bell (kept in this browser).
 */
(function () {
  'use strict';
  const BASE = (document.currentScript && document.currentScript.src || '').replace(/[^/]*$/, '');
  if (!window.MH) return;
  const { FIREBASE, DOCS, API, post } = window.MH;

  const sheet = document.getElementById('comments');
  const teaser = document.querySelector('.cmt-teaser');
  const hasPanel = Boolean(sheet && teaser);
  const page = hasPanel ? sheet.dataset.page : '';
  const $ = (s) => sheet.querySelector(s);
  const list = hasPanel ? $('.cmt-list') : null;
  const form = hasPanel ? $('.cmt-form') : null;
  const text = hasPanel ? $('#cmt-text') : null;
  const hint = hasPanel ? teaser.querySelector('.cmt-teaser-text').textContent : '';
  const say = (m) => { if (hasPanel) $('.cmt-status').textContent = m || ''; };
  // Same list as in firestore.rules (generated from one list; keep them in sync)
  const BAD = new RegExp("(f+[\\W_]*u+[\\W_]*c+[\\W_]*k|\\bf+[\\W_]*c+[\\W_]*k|\\bfuk|\\bphuck|motherf|\\bsh[i1!]+t|b[i1!]+tch|bastard|a[s$5]{2}hole|\\bcunt|\\bdick(head)?\\b|\\bpussy|\\bslut|\\bwhore|\\bnigg|\\bfag(got)?s?\\b|\\bretard|\\bporn|\\bwtf\\b|\\bmy[iy]?re?\\b|\\bmyr[eu]|\\bmay[iy]r|\\bpooru|\\bpoorimon|\\bkunna\\b|\\bkunne\\b|tha+yo+l+i|pundach|koothich|kazhuver|p[ou]layaa?di|\\boomb|\\bumbi\\b|n[a]+y[iy]nte\\s*mon|theetam|\\bthendi\\b|മൈര|മയിര|പൂറ|കുണ്ണ|തായോളി|പുണ്ടച്ചി|കൂത്തിച്ചി|കഴുവേറി|പൊലയാടി|പുലയാടി|ഊമ്പ|നായിന്റെ മോ|തെണ്ടി|തീട്ടം)", 'u');
  const check = (t) => {
    if (t.length < 2) return 'Please write a little more.';
    if (/https?:|www\./i.test(t)) return 'Please remove the link: comments cannot contain links.';
    if (BAD.test(t.toLowerCase().replace(/[​-‍]/g, ''))) return 'Please keep it friendly: this comment has words that are not allowed.';
    return '';
  };

  let user = null;      // signed-in Firebase user
  let owner = false;    // true when the site owner is signed in
  let fb = null;        // { F, auth } once the sign-in library has loaded
  let comments = [];
  let picked = null;    // id of the comment whose Edit / Delete are showing (kept when the list redraws)
  let replyOpen = null;  // id of the comment whose reply box is open
  let replyDraft = '';   // text typed in that box (kept when the list redraws)
  const expanded = new Set(); // top comments whose replies are showing
  const mine = (c) => Boolean(user && c.uid === user.uid);
  const SIGNED = 'mh-signed-in';
  const SEEN = 'mh-bell-seen';   // older version: everything up to this time counts as read
  const READ = 'mh-bell-read';   // notifications opened at least once (this browser)
  const store = {
    get: (k) => { try { return localStorage.getItem(k); } catch (e) { return null; } },
    set: (k, v) => { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (e) { /* private mode */ } },
  };

  // ---------- Firestore (REST) ----------
  const auth = async () => (user ? { Authorization: `Bearer ${await user.getIdToken()}` } : {});
  const write = async (w) => post('commit', { writes: [w] }, await auth());
  const str = (f, k) => f[k] && (f[k].stringValue ?? f[k].timestampValue);
  const arr = (f, k) => ((f[k] && f[k].arrayValue && f[k].arrayValue.values) || []).map((v) => v.stringValue);
  const parse = ({ document: d }) => {
    const f = d.fields || {};
    return { id: d.name.split('/').pop(), page: str(f, 'page'), text: str(f, 'text') || '', name: str(f, 'name') || 'Visitor',
      photo: str(f, 'photo') || '', uid: str(f, 'uid'), created: str(f, 'created'), edited: str(f, 'edited'),
      parent: str(f, 'parent') || '', parentUid: str(f, 'parentUid') || '',
      likedBy: arr(f, 'likedBy'), dislikedBy: arr(f, 'dislikedBy'),
      hearted: Boolean(f.hearted && f.hearted.booleanValue), heartedAt: str(f, 'heartedAt'),
      likedAt: str(f, 'likedAt'), likedByName: str(f, 'likedByName') || '', likedByUid: str(f, 'likedByUid') || '' };
  };
  const query = (q) => post('runQuery', { structuredQuery: Object.assign({ from: [{ collectionId: 'comments' }] }, q) })
    .then((rows) => rows.filter((r) => r.document).map(parse));
  const eq = (field, value) => ({ where: { fieldFilter: { field: { fieldPath: field }, op: 'EQUAL', value: { stringValue: value } } } });
  const newest = (a, b) => String(b.created).localeCompare(String(a.created));
  const load = () => query(eq('page', page))
    .then((rows) => { comments = rows; render(); })
    .catch(() => { $('.cmt-loading').textContent = 'Comments could not be loaded.'; });

  // ---------- Showing comments ----------
  const el = (tag, cls, txt) => { const e = document.createElement(tag); if (cls) e.className = cls; if (txt) e.textContent = txt; return e; };
  const button = (label, fn, cls = 'cmt-act') => {
    const b = el('button', cls, label);
    b.type = 'button';
    b.addEventListener('click', () => {
      const r = fn();
      if (!r || !r.then) return;
      b.disabled = true;
      r.catch(() => { b.disabled = false; say('That did not work. Please try again.'); });
    });
    return b;
  };
  const rtf = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
  const ago = (iso) => {
    const s = (Date.now() - new Date(iso)) / 1000;
    if (!isFinite(s)) return '';
    for (const [unit, n] of [['year', 31536000], ['month', 2592000], ['week', 604800], ['day', 86400], ['hour', 3600], ['minute', 60]]) {
      if (s >= n) return rtf.format(-Math.floor(s / n), unit);
    }
    return 'just now';
  };
  const ICON = {
    up: '<svg class="cmt-ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 10v12"/><path d="M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2a3.13 3.13 0 0 1 3 3.88Z"/></svg>',
    down: '<svg class="cmt-ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M17 14V2"/><path d="M9 18.12 10 14H4.17a2 2 0 0 1-1.92-2.56l2.33-8A2 2 0 0 1 6.5 2H20a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-2.76a2 2 0 0 0-1.79 1.11L12 22a3.13 3.13 0 0 1-3-3.88Z"/></svg>',
    heart: '<svg class="cmt-ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/></svg>',
  };
  const iconButton = (icon, count, label, pressed, fn, cls = '') => {
    const b = el('button', `cmt-react ${cls}`.trim());
    b.type = 'button';
    b.innerHTML = ICON[icon]; // fixed markup above, never user text
    if (count) b.append(el('span', '', String(count)));
    b.setAttribute('aria-label', label);
    b.setAttribute('aria-pressed', String(pressed));
    b.addEventListener('click', fn);
    return b;
  };

  const needSignIn = (what) => {
    if (user) return false;
    say(`Sign in with Google to ${what}.`);
    $('.cmt-signin').focus();
    return true;
  };
  const vote = (c, kind) => {
    if (needSignIn(kind === 'likedBy' ? 'like' : 'dislike')) return;
    const other = kind === 'likedBy' ? 'dislikedBy' : 'likedBy';
    const on = c[kind].includes(user.uid);
    const me = [{ stringValue: user.uid }];
    // update the screen at once, then save (and undo on the screen if saving fails)
    const before = { likedBy: c.likedBy, dislikedBy: c.dislikedBy };
    c[kind] = on ? c[kind].filter((u) => u !== user.uid) : c[kind].concat(user.uid);
    c[other] = c[other].filter((u) => u !== user.uid);
    render();
    const doc = `${DOCS}/comments/${c.id}`;
    const lists = [{ fieldPath: kind, [on ? 'removeAllFromArray' : 'appendMissingElements']: { values: me } },
      { fieldPath: other, removeAllFromArray: { values: me } }];
    const plain = () => write({ transform: { document: doc, fieldTransforms: lists }, currentDocument: { exists: true } });
    // a new 👍 also records who and when, so the writer of the comment (and the site owner) get a 🔔;
    // if that is not allowed yet (older database rules), the like is still saved without it
    const liking = kind === 'likedBy' && !on;
    (liking ? write({
      update: { name: doc, fields: { likedByName: { stringValue: user.displayName || 'Visitor' }, likedByUid: { stringValue: user.uid } } },
      updateMask: { fieldPaths: ['likedByName', 'likedByUid'] },
      updateTransforms: lists.concat({ fieldPath: 'likedAt', setToServerValue: 'REQUEST_TIME' }),
      currentDocument: { exists: true },
    }).catch(plain) : plain())
      .catch(() => { Object.assign(c, before); render(); say('That did not work. Please try again.'); });
  };
  const heart = (c) => {
    const on = !c.hearted;
    c.hearted = on;
    render();
    write({
      update: { name: `${DOCS}/comments/${c.id}`, fields: { hearted: { booleanValue: on } } },
      updateMask: { fieldPaths: ['hearted'] },
      updateTransforms: [{ fieldPath: 'heartedAt', setToServerValue: 'REQUEST_TIME' }],
      currentDocument: { exists: true },
    }).catch(() => { c.hearted = !on; render(); say('That did not work. Please try again.'); });
  };
  const startReply = (c) => {
    if (needSignIn('reply')) return;
    replyOpen = c.id;
    replyDraft = c.parent ? `@${c.name} ` : '';
    render();
    const ta = list.querySelector('.cmt-reply-box textarea');
    if (ta) { ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); }
  };
  const stopReply = () => { replyOpen = null; replyDraft = ''; };
  const sendReply = (c, t) => {
    const top = c.parent ? comments.find((x) => x.id === c.parent) || c : c;
    const id = crypto.randomUUID().replace(/-/g, '').slice(0, 20);
    return write({
      update: { name: `${DOCS}/comments/${id}`, fields: {
        page: { stringValue: page }, text: { stringValue: t }, name: { stringValue: user.displayName || 'Visitor' },
        photo: { stringValue: user.photoURL || '' }, uid: { stringValue: user.uid },
        parent: { stringValue: top.id }, to: { stringValue: c.id }, parentUid: { stringValue: c.uid } } },
      updateTransforms: [{ fieldPath: 'created', setToServerValue: 'REQUEST_TIME' }],
      currentDocument: { exists: false },
    }).then(() => { say(''); stopReply(); expanded.add(top.id); return load(); });
  };
  const replyBox = (c) => {
    const box = el('div', 'cmt-reply-box');
    const ta = Object.assign(el('textarea'), { maxLength: 1000, rows: 2, value: replyDraft, placeholder: `Reply to ${c.name}…` });
    ta.setAttribute('aria-label', `Reply to ${c.name}`);
    ta.addEventListener('input', () => { replyDraft = ta.value; });
    const row = el('div', 'cmt-actions');
    row.append(
      button('Cancel', () => { stopReply(); render(); }),
      button('Reply', () => {
        const t = ta.value.trim();
        const problem = check(t);
        if (problem) { say(problem); return null; }
        return sendReply(c, t).catch((e) => { say('Your reply could not be posted. Please try again.'); throw e; });
      }, 'cmt-act cmt-save'));
    box.append(ta, row);
    return box;
  };

  const item = (c) => {
    const li = el('li', mine(c) ? 'cmt cmt-mine' : 'cmt');
    li.dataset.id = c.id;
    const avatar = el(c.photo ? 'img' : 'span', 'cmt-avatar', c.photo ? '' : c.name.trim().charAt(0).toUpperCase());
    if (c.photo) Object.assign(avatar, { src: c.photo, alt: '', width: 32, height: 32, referrerPolicy: 'no-referrer', loading: 'lazy' });
    const meta = el('p', 'cmt-meta');
    meta.append(el('b', '', c.name));
    if (mine(c)) meta.append(el('span', 'cmt-you', 'You'));
    const when = el('time', '', c.created ? ago(c.created) : '');
    if (c.created) when.dateTime = c.created;
    meta.append(' ', when, c.edited ? ' · edited' : '');
    const body = el('div', 'cmt-body');
    body.append(meta, el('p', 'cmt-text', c.text)); // plain text only, never HTML

    const me = user && user.uid;
    const bar = el('div', 'cmt-bar');
    bar.append(
      iconButton('up', c.likedBy.length, 'Like', Boolean(me && c.likedBy.includes(me)), () => vote(c, 'likedBy')),
      iconButton('down', c.dislikedBy.length, 'Dislike', Boolean(me && c.dislikedBy.includes(me)), () => vote(c, 'dislikedBy')),
      button('Reply', () => startReply(c), 'cmt-reply'));
    if (owner) bar.append(iconButton('heart', 0, c.hearted ? 'Remove heart' : 'Give a heart', c.hearted, () => heart(c), 'cmt-heart'));
    else if (c.hearted) {
      const h = el('span', 'cmt-hearted');
      h.innerHTML = ICON.heart;
      h.append(el('span', '', 'by Machinist Hands'));
      bar.append(h);
    }
    body.append(bar);
    if (replyOpen === c.id) body.append(replyBox(c));

    if (owner || mine(c)) {
      const box = actions(c);
      if (c.id === picked) { box.hidden = false; li.classList.add('cmt-picked'); }
      body.append(box);
      li.tabIndex = 0;
      li.setAttribute('aria-label', `${c.name}: ${c.text}. Press Enter to edit or delete.`);
    }
    li.append(avatar, body);
    return li;
  };
  const render = () => {
    if (!hasPanel) return;
    const tops = comments.filter((c) => !c.parent || !comments.some((x) => x.id === c.parent)).sort(newest);
    const rows = [];
    tops.forEach((c) => {
      rows.push(item(c));
      const replies = comments.filter((r) => r.parent === c.id).sort((a, b) => -newest(a, b)); // oldest first
      if (replies.length) {
        const wrap = el('li', 'cmt-thread');
        const open = expanded.has(c.id) || replies.some((r) => r.id === replyOpen);
        const n = replies.length;
        const toggle = button(`${open ? '▴ Hide' : '▾'} ${n} ${n === 1 ? 'reply' : 'replies'}`, () => {
          if (expanded.has(c.id)) expanded.delete(c.id); else expanded.add(c.id);
          render();
        }, 'cmt-more');
        toggle.setAttribute('aria-expanded', String(open));
        wrap.append(toggle);
        if (open) {
          const ul = el('ul', 'cmt-replies');
          ul.append(...replies.map(item));
          wrap.append(ul);
        }
        rows.push(wrap);
      }
    });
    list.replaceChildren(...rows);
    $('.cmt-empty').hidden = comments.length > 0;
    $('.cmt-loading').hidden = true;
    document.querySelectorAll('.cmt-count').forEach((e) => { e.textContent = comments.length || ''; });
    const c = tops[0];
    // Teaser: the commenter's photo (or initial) beside the comment, no name
    const tText = teaser.querySelector('.cmt-teaser-text');
    let tRow = teaser.querySelector('.cmt-teaser-row');
    if (!tRow) { tRow = el('span', 'cmt-teaser-row'); tText.before(tRow); tRow.append(tText); }
    tRow.querySelector('.cmt-avatar')?.remove();
    if (c) {
      const initial = () => el('span', 'cmt-avatar', c.name.trim().charAt(0).toUpperCase());
      let av = initial();
      if (c.photo) {
        av = el('img', 'cmt-avatar');
        Object.assign(av, { src: c.photo, alt: '', width: 28, height: 28, referrerPolicy: 'no-referrer', loading: 'lazy' });
        av.onerror = () => av.replaceWith(initial());
      }
      tRow.prepend(av);
    }
    tText.textContent = c ? (c.text.length > 90 ? `${c.text.slice(0, 90)}…` : c.text) : hint;
  };

  // ---------- Edit / Delete (hidden until long-press or double-click) ----------
  const remove = (c) => write({ delete: `${DOCS}/comments/${c.id}` })
    .then(() => { comments = comments.filter((x) => x.id !== c.id); picked = null; render(); });
  const actions = (c) => {
    const box = el('div', 'cmt-actions');
    box.hidden = true;
    const main = [];
    if (mine(c)) main.push(button('Edit', () => edit(c, box.closest('.cmt'))));
    main.push(button('Delete', () => {
      const ask = [el('span', 'cmt-ask', 'Delete this comment?'), button('Yes, delete', () => remove(c), 'cmt-act cmt-danger'),
        button('Cancel', () => { ask.forEach((a) => a.remove()); main.forEach((m) => { m.hidden = false; }); })];
      main.forEach((m) => { m.hidden = true; });
      box.append(...ask);
      ask[1].focus();
    }));
    box.append(...main);
    return box;
  };
  const reveal = (li) => {
    const box = li.querySelector(':scope > .cmt-body > .cmt-actions');
    if (!box || li.querySelector('.cmt-edit')) return;
    const show = box.hidden;
    list.querySelectorAll('.cmt-actions').forEach((a) => { a.hidden = true; });
    list.querySelectorAll('.cmt-picked').forEach((x) => x.classList.remove('cmt-picked'));
    box.hidden = !show;
    li.classList.toggle('cmt-picked', show);
    picked = show ? li.dataset.id : null;
    if (show) box.querySelector('button').focus({ preventScroll: true });
  };

  const edit = (c, li) => {
    const body = li.querySelector('.cmt-body');
    const shown = [body.querySelector('.cmt-text'), body.querySelector('.cmt-actions')];
    const ta = Object.assign(el('textarea', 'cmt-edit'), { maxLength: 1000, value: c.text, rows: 3 });
    ta.setAttribute('aria-label', 'Edit your comment');
    const row = el('div', 'cmt-actions');
    const done = () => { ta.remove(); row.remove(); shown[0].hidden = false; li.classList.remove('cmt-picked'); picked = null; };
    row.append(
      button('Save', () => {
        const t = ta.value.trim();
        const problem = check(t);
        if (problem) { say(problem); return null; }
        if (t === c.text) { done(); return null; }
        return write({
          update: { name: `${DOCS}/comments/${c.id}`, fields: { text: { stringValue: t } } },
          updateMask: { fieldPaths: ['text'] },
          updateTransforms: [{ fieldPath: 'edited', setToServerValue: 'REQUEST_TIME' }],
        }).then(() => { say(''); picked = null; return load(); });
      }, 'cmt-act cmt-save'),
      button('Cancel', done));
    shown.forEach((s) => { s.hidden = true; });
    body.append(ta, row);
    ta.focus();
  };

  // ---------- Sign-in ----------
  const showUser = () => {
    if (!hasPanel) return;
    $('.cmt-signin').hidden = Boolean(user);
    form.hidden = !user;
    $('.cmt-signout').hidden = !user;
    const me = $('.cmt-me');
    me.hidden = !(user && user.photoURL);
    if (!me.hidden) Object.assign(me, { src: user.photoURL, referrerPolicy: 'no-referrer', onerror: () => { me.hidden = true; } });
    if (!user) { stopReply(); render(); }
  };
  // Only the owner may read meta/owner: "not found" (404) means allowed, 403 means a visitor.
  const checkOwner = async () => {
    if (!user) return;
    const r = await fetch(`${API}/meta/owner?key=${FIREBASE.apiKey}`, { headers: await auth() }).catch(() => null);
    owner = Boolean(r && (r.ok || r.status === 404));
    // the 🔔 was already filled when sign-in finished; only the owner sees a different list, so only then fill it again
    if (owner) { render(); bell.refresh(); }
  };
  const loadFirebase = () => (fb ? Promise.resolve(fb) : new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = `${BASE}vendor/firebase-auth.min.js`;
    s.onload = () => {
      const F = window.MH_FB;
      const a = F.initializeAuth(F.initializeApp(FIREBASE), { persistence: F.browserLocalPersistence, popupRedirectResolver: F.browserPopupRedirectResolver });
      fb = { F, auth: a };
      F.onAuthStateChanged(a, (u) => {
        user = u; owner = false;
        store.set(SIGNED, u ? '1' : null);
        showUser(); render(); bell.show(Boolean(u)); checkOwner();
      });
      resolve(fb);
    };
    s.onerror = reject;
    document.head.appendChild(s);
  }));

  // ---------- 🔔 Notifications (header) ----------
  const ONE_YEAR = ['latheRook', 'latheBowl', 'latheBishop', 'edmScooter'];
  // the two pneumatic jobs live in pneumaticCircuit/ (the door keeps its first page id, so its comments stay)
  const PNEUMATIC = { pneumaticCircuit: 'doorOpenClose', parkingGate: 'parkingGate' };
  const PAGE_NAMES = { pneumaticCircuit: 'Pneumatic Circuit – Bus Door Open and Close', parkingGate: 'Pneumatic Circuit – Parking Gate Open and Close' };
  const pageUrl = (p) => {
    if (p === 'home') return '/';
    if (p === 'index') return '/worldskills/index.html';
    if (p.startsWith('worldskills-')) return `/worldskills/${p}.html`;
    const job = p.replace(/^workshop-/, '');
    if (PNEUMATIC[job]) return `/mechanicalworkshop/pneumaticCircuit/${PNEUMATIC[job]}/index.html`;
    return `/mechanicalworkshop/${ONE_YEAR.includes(job) ? '1year/' : ''}${job}/index.html`;
  };
  const pageName = (p) => {
    if (p === 'home') return 'the home page';
    if (p === 'index') return 'WorldSkills home page';
    const ws = p.match(/^worldskills-(\d{4})-test-project-(\d)/);
    if (ws) return `WorldSkills ${ws[1]} · Test Project ${ws[2]}`;
    const job = p.replace(/^workshop-/, '');
    if (PAGE_NAMES[job]) return PAGE_NAMES[job];
    return job.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, (x) => x.toUpperCase());
  };
  const bell = (() => {
    const header = document.querySelector('.site-header');
    let btn = null, panel = null, items = [];
    const short = (t) => (t.length > 80 ? `${t.slice(0, 80)}…` : t);
    const build = () => {
      if (btn || !header) return;
      const wrap = el('div', 'bell');
      btn = el('button', 'bell-btn');
      btn.type = 'button';
      btn.setAttribute('aria-label', 'Notifications');
      btn.setAttribute('aria-expanded', 'false');
      btn.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/></svg><b class="bell-dot" hidden></b>';
      panel = el('div', 'bell-panel');
      panel.hidden = true;
      panel.setAttribute('role', 'dialog');
      panel.setAttribute('aria-label', 'Notifications');
      wrap.append(btn);
      document.body.append(panel); // full screen: outside the header (its blur would trap a fixed panel)
      const nav = header.querySelector('.site-nav');
      if (nav) nav.before(wrap); else header.append(wrap);
      header.classList.add('has-bell');
      draw();
      btn.addEventListener('click', (e) => { e.stopPropagation(); toggle(panel.hidden); });
      document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !panel.hidden) { history.back(); btn.focus(); } });
      // Phone Back button closes the notifications page
      window.addEventListener('popstate', () => { if (!panel.hidden) toggle(false, true); });
    };
    // Unread until that notification is opened once (tapped). Kept in this browser.
    const key = (n) => (n.kind === 'l' ? `l:${n.id}:${n.time}` : `${n.kind}:${n.id}`);   // a later 👍 on the same comment is new again
    const readSet = () => { try { return new Set(JSON.parse(store.get(READ) || '[]')); } catch (e) { return new Set(); } };
    const unread = (n) => !readSet().has(key(n)) && n.time > (store.get(SEEN) || '');
    const markRead = (n) => {
      const r = [...readSet()].filter((k) => k !== key(n));
      r.unshift(key(n));
      store.set(READ, JSON.stringify(r.slice(0, 300)));
      draw();
    };
    const draw = () => {
      const fresh = items.filter(unread).length;
      const dot = btn.querySelector('.bell-dot');
      dot.hidden = !fresh;
      btn.classList.toggle('bell-on', fresh > 0);
      dot.textContent = fresh > 9 ? '9+' : String(fresh);
      btn.setAttribute('aria-label', fresh ? `Notifications: ${fresh} unread` : 'Notifications');
      const ul = el('ul', 'bell-list');
      if (!items.length) ul.append(el('li', 'bell-empty', owner ? 'No comments yet.' : 'Nothing yet. Replies to your comments, 👍 likes and ❤️ from Machinist Hands show here.'));
      items.forEach((n) => {
        const isNew = unread(n);
        const a = el('a', isNew ? 'bell-item bell-new' : 'bell-item bell-read');
        a.href = `${pageUrl(n.page)}#c-${n.id}`;
        a.append(el('b', '', n.title), el('span', 'bell-text', n.text),
          el('small', '', `${isNew ? 'New · ' : 'Opened · '}${pageName(n.page)} · ${ago(n.time)}`));
        a.addEventListener('click', () => markRead(n));
        const li = el('li');
        li.append(a);
        ul.append(li);
      });
      const head = el('div', 'bell-head');
      const back = el('button', 'bell-back');
      back.type = 'button';
      back.setAttribute('aria-label', 'Close notifications');
      back.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 18-6-6 6-6"/></svg>';
      back.addEventListener('click', () => history.back());
      head.append(back, el('h2', '', owner ? 'New comments' : 'Notifications'));
      ul.querySelectorAll('a').forEach((a) => a.addEventListener('click', () => toggle(false, true)));
      panel.replaceChildren(head, ul);
    };
    const toggle = (open, fromHistory) => {
      if (open === !panel.hidden) return;
      panel.hidden = !open;
      btn.setAttribute('aria-expanded', String(open));
      document.documentElement.classList.toggle('bell-open', open);
      if (open && !fromHistory) history.pushState({ bell: 1 }, '');
      if (open) panel.querySelector('.bell-back').focus({ preventScroll: true });
    };
    const refresh = () => {
      if (!btn || !user) return;
      const me = user.uid;
      // 👍 on a comment, by someone else (the latest like on each comment)
      const liked = (c, title) => ({ id: c.id, page: c.page, time: c.likedAt, kind: 'l', title, text: short(c.text) });
      const byOther = (c) => c.likedAt && c.likedByUid && c.likedByUid !== me;
      const jobs = owner
        ? [query({ orderBy: [{ field: { fieldPath: 'created' }, direction: 'DESCENDING' }], limit: 40 })
          .then((rows) => rows.filter((c) => c.uid !== me).map((c) => ({ id: c.id, page: c.page, time: c.created,
            kind: 'c', title: c.parent ? `${c.name} replied` : `${c.name} commented`, text: short(c.text) }))),
          // the owner hears of every like: on their own comments and on everyone else's
          query({ orderBy: [{ field: { fieldPath: 'likedAt' }, direction: 'DESCENDING' }], limit: 30 })
            .then((rows) => rows.filter(byOther).map((c) => liked(c, `👍 ${c.likedByName} liked ${c.uid === me ? 'your' : `${c.name}’s`} comment`)))]
        : [query(eq('parentUid', me)).then((rows) => rows.filter((c) => c.uid !== me).map((c) => ({ id: c.id, page: c.page, time: c.created,
            kind: 'r', title: `${c.name} replied to you`, text: short(c.text) }))),
          query(eq('uid', me)).then((rows) => [
            ...rows.filter((c) => c.hearted && c.heartedAt).map((c) => ({ id: c.id, page: c.page, time: c.heartedAt,
              kind: 'h', title: '❤️ Machinist Hands loved your comment', text: short(c.text) })),
            ...rows.filter(byOther).map((c) => liked(c, `👍 ${c.likedByName} liked your comment`))])];
      Promise.all(jobs)
        .then((parts) => { items = [].concat(...parts).filter((n) => n.time).sort((a, b) => String(b.time).localeCompare(String(a.time))).slice(0, 30); draw(); })
        .catch(() => { /* try again on the next visit */ });
    };
    return {
      show: (on) => { if (on) { build(); refresh(); } else if (btn) { btn.parentNode.remove(); panel.remove(); btn = null; header.classList.remove('has-bell'); } },
      refresh,
    };
  })();
  // Someone who has signed in before: load sign-in so the 🔔 can show – but only after the page itself
  // (pictures, 3D model) has loaded and the browser is idle, so it never slows the page down.
  if (store.get(SIGNED)) {
    const later = () => (window.requestIdleCallback ? requestIdleCallback(() => loadFirebase().catch(() => {}), { timeout: 4000 }) : setTimeout(() => loadFirebase().catch(() => {}), 1500));
    if (document.readyState === 'complete') later(); else window.addEventListener('load', later, { once: true });
  }

  if (!hasPanel) return;

  // ---------- Sign-in / sign-out / posting a new comment ----------
  // keep the box open while it has text (it shrinks back to one line when empty and not in use)
  const sizeBox = () => text.classList.toggle('has-text', text.value.trim() !== '');
  text.addEventListener('input', sizeBox);
  $('.cmt-signin').addEventListener('click', () => {
    say('');
    loadFirebase()
      .then(({ F, auth: a }) => {
        const g = new F.GoogleAuthProvider();
        if (g.setCustomParameters) g.setCustomParameters({ prompt: 'select_account' }); // choose the account every time
        return F.signInWithPopup(a, g);
      })
      .catch((e) => {
        const code = (e && e.code) || '';
        if (/popup-closed|cancelled-popup/.test(code)) return;
        say(code === 'auth/popup-blocked' ? 'Your browser blocked the sign-in window. Please allow pop-ups and try again.' : 'Sign-in did not work. Please try again.');
      });
  });
  $('.cmt-signout').addEventListener('click', () => { if (fb) fb.F.signOut(fb.auth); });

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const t = text.value.trim();
    const problem = check(t);
    if (problem) { say(problem); return; }
    const id = crypto.randomUUID().replace(/-/g, '').slice(0, 20);
    const btn = $('.cmt-post');
    const fields = {
      page: { stringValue: page }, text: { stringValue: t }, name: { stringValue: user.displayName || 'Visitor' },
      photo: { stringValue: user.photoURL || '' }, uid: { stringValue: user.uid } };
    btn.disabled = true;
    say('Posting…');
    write({
      update: { name: `${DOCS}/comments/${id}`, fields },
      updateTransforms: [{ fieldPath: 'created', setToServerValue: 'REQUEST_TIME' }],
      currentDocument: { exists: false },
    })
      .then(() => { text.value = ''; sizeBox(); text.blur(); say(''); return load(); })
      .catch(() => say('Your comment could not be posted. Please try again.'))
      .finally(() => { btn.disabled = false; });
  });

  // Long-press (phone) / double-click (computer) shows Edit / Delete
  const target = (e) => (e.target.closest('button, textarea') ? null : e.target.closest('.cmt'));
  let press = null;
  list.addEventListener('dblclick', (e) => { const li = target(e); if (li) reveal(li); });
  list.addEventListener('touchstart', (e) => {
    const li = target(e);
    if (li) press = setTimeout(() => { press = null; if (navigator.vibrate) navigator.vibrate(15); reveal(li); }, 500);
  }, { passive: true });
  ['touchend', 'touchmove', 'touchcancel'].forEach((ev) => list.addEventListener(ev, () => clearTimeout(press), { passive: true }));
  list.addEventListener('contextmenu', (e) => { if (target(e)) e.preventDefault(); });
  list.addEventListener('keydown', (e) => {
    if (e.target.classList.contains('cmt') && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); reveal(e.target); }
  });

  // ---------- Opening and closing the panel ----------
  // Like YouTube on a phone: the 3D model stays at the top (and can still be turned), and the panel
  // fills the screen below it. The front page has no 3D model: there the panel opens from the bottom.
  const viewer = document.getElementById('viewer') || document.getElementById('lab-box');
  const header = document.querySelector('.site-header');
  const headH = () => (header ? header.offsetHeight : 0);
  const place = () => {
    // Tall enough to read and type comfortably: at least 3/4 of the screen (the 3D model shows above when it fits).
    if (!viewer) { sheet.style.height = `${Math.round(Math.min(window.innerHeight * 0.85, 820))}px`; return; }
    const free = window.innerHeight - headH() - viewer.offsetHeight - 8;
    sheet.style.height = `${Math.round(Math.min(Math.max(free, window.innerHeight * 0.75), window.innerHeight - headH() - 8, 820))}px`;
  };
  const open = () => {
    if (viewer) window.scrollTo({ top: viewer.getBoundingClientRect().top + window.scrollY - headH() - 8 });
    place();
    sheet.show();
    document.documentElement.classList.add('sheet-open');
    $('.sheet-close').focus({ preventScroll: true });
    loadFirebase().catch(() => say('Sign-in is not available right now.'));
    load();
  };
  const close = () => { if (sheet.open) sheet.close(); };
  teaser.addEventListener('click', open);
  let down = null;
  document.addEventListener('pointerdown', (e) => { down = sheet.open && !sheet.contains(e.target) && !teaser.contains(e.target) ? [e.clientX, e.clientY] : null; });
  document.addEventListener('pointerup', (e) => {
    if (down && Math.hypot(e.clientX - down[0], e.clientY - down[1]) < 10 && !e.target.closest('.bell-panel, .bell')) close();
    down = null;
  });
  $('.sheet-close').addEventListener('click', close);
  sheet.addEventListener('close', () => { document.documentElement.classList.remove('sheet-open'); teaser.focus({ preventScroll: true }); });
  window.addEventListener('resize', () => { if (sheet.open) place(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && sheet.open) close(); });
  let y0 = null; // swipe the grip down to close
  $('.sheet-grip').addEventListener('touchstart', (e) => { y0 = e.touches[0].clientY; }, { passive: true });
  $('.sheet-grip').addEventListener('touchend', (e) => { if (y0 !== null && e.changedTouches[0].clientY - y0 > 60) close(); y0 = null; });

  // Opened from a 🔔 notification (page#c-<id>): open the panel and show that comment.
  const jump = () => {
    const m = location.hash.match(/^#c-([A-Za-z0-9]+)$/);
    if (!m && location.hash !== '#comments') return;
    if (!sheet.open) open();
    if (!m) return;
    let tries = 0;
    const find = () => {
      const target = comments.find((x) => x.id === m[1]);
      if (target && target.parent && !expanded.has(target.parent)) { expanded.add(target.parent); render(); }
      const li = list.querySelector(`.cmt[data-id="${m[1]}"]`);
      if (li) { li.scrollIntoView({ block: 'center' }); li.classList.add('cmt-flash'); setTimeout(() => li.classList.remove('cmt-flash'), 2500); }
      else if (++tries < 20) setTimeout(find, 250);
    };
    find();
  };
  setTimeout(jump, 300);
  window.addEventListener('hashchange', jump);

  // Load the comments only when the card comes near the screen (saves a request for quick visits)
  new IntersectionObserver((entries, io) => {
    if (entries.some((x) => x.isIntersecting)) { io.disconnect(); load(); }
  }, { rootMargin: '400px' }).observe(teaser);
})();
