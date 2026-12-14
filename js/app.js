import * as L from './logic.js';
import * as store from './store.js';
import { buildXlsx } from './xlsx.js';
import { drawChart } from './chart.js';

const LOCK_AFTER_MS = 5 * 60 * 1000;
const BACKUP_EVERY_DAYS = 30;
const MIN_PASSWORD = 8;

const root = document.getElementById('app');
const nav = document.getElementById('nav');

let secret = null; // clé de chiffrement, présente uniquement quand l'application est déverrouillée
let data = null;
let view = 'home';
let range = 30;
let editingId = null;
let timerEnd = 0;
let hiddenAt = 0;
let saving = Promise.resolve();

const emptyData = () => ({
  readings: [],
  settings: { sys: 135, dia: 85, reminders: false, matin: '08:00', soir: '20:00', lastBackup: null },
});

const today = () => L.toDate(new Date());

// --- Construction de la page (tout texte passe par textContent) ---

function h(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (k in node && k !== 'list') node[k] = v;
    else node.setAttribute(k, v);
  }
  node.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
  return node;
}

const card = (title, ...children) => h('section', { className: 'card' }, title && h('h2', {}, title), ...children);
const button = (label, onclick, className = '') => h('button', { type: 'button', className, onclick }, label);
const field = (label, input) => h('label', {}, h('span', {}, label), input);

function toast(message) {
  const box = document.getElementById('toast');
  box.textContent = message;
  box.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { box.hidden = true; }, 4000);
}

function download(blob, name) {
  const link = h('a', { href: URL.createObjectURL(blob), download: name });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 60000);
}

/** Enregistre dans l'ordre des appels ; `data` est chiffré en entier. */
function persist() {
  const current = secret;
  const snapshot = structuredClone(data);
  saving = saving
    .then(async () => store.saveBox(await store.seal(current, snapshot)))
    .catch(() => toast('Échec de l\'enregistrement. Vérifiez l\'espace libre.'));
  return saving;
}

// --- Verrouillage ---

async function showLock() {
  secret = data = null;
  editingId = null;
  nav.hidden = true;
  const box = await store.loadBox();
  const password = h('input', { type: 'password', id: 'password', required: true, autocomplete: box ? 'current-password' : 'new-password' });
  const confirmation = h('input', { type: 'password', id: 'confirmation', required: true, autocomplete: 'new-password' });
  const error = h('p', { className: 'error', role: 'alert' });
  const submit = h('button', { className: 'primary' }, box ? 'Ouvrir' : 'Créer mon carnet');

  const onsubmit = async (event) => {
    event.preventDefault();
    error.textContent = '';
    if (!box && password.value.length < MIN_PASSWORD) return void (error.textContent = `${MIN_PASSWORD} caractères au minimum.`);
    if (!box && password.value !== confirmation.value) return void (error.textContent = 'Les deux mots de passe diffèrent.');
    submit.disabled = true;
    try {
      if (box) {
        const opened = await store.open(password.value, box);
        secret = opened.secret;
        data = opened.value;
      } else {
        secret = await store.deriveKey(password.value);
        data = emptyData();
        await persist();
        navigator.storage?.persist?.();
      }
      view = 'home';
      render();
    } catch {
      submit.disabled = false;
      error.textContent = 'Mot de passe incorrect.';
    }
  };

  root.replaceChildren(card(box ? 'Carnet verrouillé' : 'Bienvenue',
    !box && h('p', {}, 'Choisissez un mot de passe pour chiffrer vos relevés. S\'il est perdu, ils sont irrécupérables.'),
    h('form', { onsubmit },
      field('Mot de passe', password),
      !box && field('Confirmation', confirmation),
      error, submit),
    box && button('Mot de passe oublié : tout effacer', async () => {
      if (prompt('Tous les relevés de ce téléphone seront perdus. Tapez EFFACER pour confirmer.') !== 'EFFACER') return;
      await store.eraseBox();
      showLock();
    }, 'link danger'),
  ));
}

// --- Accueil et saisie ---

function averageBlock(avg, caption) {
  if (!avg) return h('p', { className: 'muted' }, `${caption} : aucune mesure`);
  const lvl = L.level(avg, data.settings);
  return h('div', { className: `average ${lvl}` },
    h('span', { className: 'muted' }, caption),
    h('strong', {}, `${avg.sys}/${avg.dia}`),
    h('span', {}, `mmHg${avg.pulse ? ` · pouls ${avg.pulse}` : ''} · ${avg.n} mesure${avg.n > 1 ? 's' : ''}`),
    lvl !== 'ok' && h('span', { className: 'badge' }, lvl === 'urgent' ? 'Très élevée' : 'Au-dessus du repère'));
}

function entryForm() {
  const now = new Date();
  const editing = data.readings.find((r) => r.id === editingId);
  const initial = editing ?? { date: L.toDate(now), time: L.toTime(now), period: now.getHours() < 14 ? 'matin' : 'soir' };
  const number = (name, value, required = true) =>
    h('input', { type: 'number', inputMode: 'numeric', name, required, value: value ?? '', min: L.LIMITS[name][0], max: L.LIMITS[name][1] });
  const error = h('p', { className: 'error', role: 'alert' });

  const onsubmit = (event) => {
    event.preventDefault();
    const f = new FormData(event.target);
    const reading = {
      id: editing?.id ?? L.newId(),
      date: f.get('date'), time: f.get('time'), period: f.get('period'),
      sys: Number(f.get('sys')), dia: Number(f.get('dia')),
      pulse: f.get('pulse') === '' ? null : Number(f.get('pulse')),
    };
    const others = data.readings.filter((r) => r.id !== reading.id);
    let problem = L.validate(reading);
    if (!problem && L.session(others, reading.date, reading.period).length >= L.MAX_PER_SESSION) {
      problem = 'Cette séance a déjà ses 3 mesures. Modifiez-les dans l\'historique.';
    }
    if (problem) return void (error.textContent = problem);
    data.readings = L.sortReadings([...others, reading]);
    persist();
    const count = L.session(data.readings, reading.date, reading.period).length;
    if (editing) {
      editingId = null;
      view = 'history';
    } else if (count < L.MAX_PER_SESSION) {
      timerEnd = Date.now() + 60000;
    } else {
      timerEnd = 0;
    }
    render();
    if (L.level(reading, data.settings) === 'urgent') {
      alert('Valeur très élevée. Reposez-vous 5 minutes puis reprenez la mesure. Si elle reste élevée, contactez un médecin. En cas de douleur dans la poitrine, d\'essoufflement, de trouble de la vue ou de la parole : appelez le 15.');
    } else {
      toast('Mesure enregistrée.');
    }
  };

  return card(editing ? 'Modifier une mesure' : 'Nouvelle mesure',
    h('form', { onsubmit, id: 'entry' },
      h('div', { className: 'row' },
        field('Systolique', number('sys', initial.sys)),
        field('Diastolique', number('dia', initial.dia)),
        field('Pouls', number('pulse', initial.pulse, false))),
      h('div', { className: 'row when' },
        field('Date', h('input', { type: 'date', name: 'date', required: true, value: initial.date, max: today() })),
        field('Heure', h('input', { type: 'time', name: 'time', required: true, value: initial.time })),
        field('Moment', h('select', { name: 'period' },
          Object.entries(L.PERIODS).map(([value, label]) => h('option', { value, selected: value === initial.period }, label))))),
      error,
      h('button', { className: 'primary' }, 'Enregistrer'),
      editing && button('Annuler', () => { editingId = null; view = 'history'; render(); })));
}

function homeView() {
  const s = data.settings;
  const todays = data.readings.filter((r) => r.date === today());
  const progress = Object.entries(L.PERIODS).map(([period, label]) => {
    const count = L.session(todays, today(), period).length;
    return h('div', { className: `progress${count >= L.MAX_PER_SESSION ? ' done' : ''}` }, h('span', {}, label), h('strong', {}, `${count}/${L.MAX_PER_SESSION}`));
  });
  const last = data.readings.at(-1);
  const backupDue = data.readings.length > 0 &&
    (!s.lastBackup || s.lastBackup < L.addDays(today(), -BACKUP_EVERY_DAYS));

  return [
    backupDue && card(null, h('p', {}, 'Pensez à sauvegarder vos relevés.'), button('Aller à la sauvegarde', () => { view = 'settings'; render(); })),
    card('Aujourd\'hui',
      h('div', { className: 'row' }, progress),
      h('p', { id: 'timer', className: 'timer', hidden: true }),
      averageBlock(L.average(todays), 'Moyenne du jour')),
    entryForm(),
    last && card('Dernière séance', averageBlock(L.average(L.session(data.readings, last.date, last.period)),
      `${L.PERIODS[last.period]} du ${L.frDate(last.date)}`)),
  ];
}

function tick() {
  const node = document.getElementById('timer');
  if (!node) return;
  const left = Math.ceil((timerEnd - Date.now()) / 1000);
  node.hidden = !timerEnd;
  node.textContent = left > 0 ? `Mesure suivante dans ${left} s` : 'Vous pouvez prendre la mesure suivante.';
}

// --- Historique ---

function historyView() {
  const days = L.byDay(data.readings).reverse();
  if (!days.length) return [card('Historique', h('p', {}, 'Aucune mesure pour le moment.'))];
  return days.map((day) => card(L.frDate(day.date),
    averageBlock(day.all, 'Moyenne du jour'),
    h('ul', { className: 'readings' }, day.readings.map((r) => h('li', {},
      h('span', {}, `${r.time} · ${L.PERIODS[r.period]}`),
      h('strong', {}, `${r.sys}/${r.dia}`),
      h('span', {}, r.pulse ? `♥ ${r.pulse}` : ''),
      button('Modifier', () => { editingId = r.id; view = 'home'; render(); }, 'link'),
      button('Supprimer', () => {
        if (!confirm(`Supprimer la mesure ${r.sys}/${r.dia} du ${L.frDate(r.date)} à ${r.time} ?`)) return;
        data.readings = data.readings.filter((x) => x.id !== r.id);
        persist();
        render();
      }, 'link danger'))))));
}

// --- Statistiques ---

function statsView() {
  const period = L.lastDays(data.readings, range, today());
  const days = L.byDay(period);
  const three = L.ruleOfThree(data.readings, today());
  const tabs = [7, 30, 90].map((n) => button(`${n} jours`, () => { range = n; render(); }, n === range ? 'active' : ''));
  return [
    h('div', { className: 'row tabs' }, tabs),
    card('Évolution',
      days.length
        ? [drawChart(days, data.settings), h('p', { className: 'legend' },
          h('span', { className: 'key sys' }, 'Systolique'), h('span', { className: 'key dia' }, 'Diastolique'),
          h('span', { className: 'muted' }, `Pointillés : repère ${data.settings.sys}/${data.settings.dia}`))]
        : h('p', {}, 'Aucune mesure sur cette période.')),
    card(`Moyennes sur ${range} jours`,
      averageBlock(L.average(period), 'Toutes les mesures'),
      averageBlock(L.average(period.filter((r) => r.period === 'matin')), 'Matins'),
      averageBlock(L.average(period.filter((r) => r.period === 'soir')), 'Soirs')),
    three && card('Bilan consultation (règle des 3)',
      h('p', {}, `Du ${L.frDate(three.from)} au ${L.frDate(three.to)} : ${three.count} mesures sur ${three.expected}.`),
      averageBlock(three.average, three.count === three.expected ? 'Bilan complet' : 'Bilan incomplet')),
  ];
}

// --- Réglages ---

function remindersCard() {
  const s = data.settings;
  const toggle = h('input', {
    type: 'checkbox', checked: s.reminders, id: 'reminders',
    onchange: (e) => {
      if (!e.target.checked && !confirm('L\'application ne peut pas supprimer les rappels de votre agenda. Supprimez-y les deux séries « Tension : mesures du matin » et « Tension : mesures du soir » (tous les événements). Marquer les rappels comme désactivés ?')) {
        e.target.checked = true;
        return;
      }
      s.reminders = e.target.checked;
      persist();
      render();
    },
  });
  const time = (period) => h('input', {
    type: 'time', value: s[period], required: true,
    onchange: (e) => {
      if (!e.target.value) return;
      s[period] = e.target.value;
      persist();
      if (s.reminders) toast('Supprimez les anciens rappels de l\'agenda, puis ajoutez les nouveaux.');
      render();
    },
  });
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return card('Rappels dans l\'agenda',
    h('label', { className: 'switch' }, toggle, h('span', {}, 'Rappels activés')),
    h('div', { className: 'row' }, field('Matin', time('matin')), field('Soir', time('soir'))),
    s.reminders && [
      h('p', {}, 'Ajoutez les rappels une seule fois, par l\'une des deux méthodes.'),
      h('p', {}, h('strong', {}, 'Google Agenda (connexion nécessaire) : ')),
      h('div', { className: 'row' }, Object.entries(L.PERIODS).map(([period, label]) =>
        h('a', { className: 'button', target: '_blank', rel: 'noopener noreferrer', href: L.googleCalendarUrl(period, s[period], today(), zone) }, `Ajouter : ${label.toLowerCase()}`))),
      h('p', {}, h('strong', {}, 'Autre agenda : ')),
      button('Télécharger le fichier .ics', () =>
        download(new Blob([L.toIcs({ matin: s.matin, soir: s.soir }, today())], { type: 'text/calendar' }), 'rappels-tension.ics')),
    ]);
}

function exportCard() {
  const none = !data.readings.length;
  const excel = () => {
    const readings = [['Date', 'Heure', 'Moment', 'Systolique', 'Diastolique', 'Pouls'],
      ...data.readings.map((r) => [{ date: r.date }, r.time, L.PERIODS[r.period], r.sys, r.dia, r.pulse])];
    const cells = (a) => [a?.sys, a?.dia];
    const days = [['Date', 'Sys. matin', 'Dia. matin', 'Sys. soir', 'Dia. soir', 'Sys. jour', 'Dia. jour', 'Pouls', 'Mesures'],
      ...L.byDay(data.readings).map((d) => [{ date: d.date }, ...cells(d.matin), ...cells(d.soir), ...cells(d.all), d.all.pulse, d.all.n])];
    download(buildXlsx([{ name: 'Relevés', rows: readings }, { name: 'Moyennes par jour', rows: days }]), `tension-${today()}.xlsx`);
  };
  const csv = () => download(new Blob([L.toCsv(data.readings)], { type: 'text/csv;charset=utf-8' }), `tension-${today()}.csv`);
  return card('Export',
    h('p', { className: 'muted' }, 'Les fichiers exportés ne sont pas chiffrés.'),
    h('div', { className: 'row' },
      h('button', { type: 'button', onclick: excel, disabled: none }, 'Excel'),
      h('button', { type: 'button', onclick: csv, disabled: none }, 'CSV')));
}

function backupCard() {
  const file = h('input', { type: 'file', accept: '.tension,application/json', id: 'restore-file' });
  const password = h('input', { type: 'password', autocomplete: 'off', id: 'restore-password' });

  const backup = async () => {
    data.settings.lastBackup = today();
    await persist();
    const box = await store.seal(secret, data);
    download(new Blob([JSON.stringify(box)], { type: 'application/json' }), `sauvegarde-${today()}.tension`);
    render();
  };

  const restore = async () => {
    if (!file.files[0] || !password.value) return toast('Choisissez le fichier et saisissez son mot de passe.');
    let restored;
    try {
      restored = (await store.open(password.value, JSON.parse(await file.files[0].text()))).value;
    } catch {
      return toast('Mot de passe incorrect ou fichier illisible.');
    }
    const valid = (restored.readings ?? []).filter((r) => typeof r?.id === 'string' && !L.validate(r));
    const merged = new Map(data.readings.map((r) => [r.id, r]));
    const added = valid.filter((r) => !merged.has(r.id));
    if (!confirm(`${valid.length} mesures dans la sauvegarde, dont ${added.length} absentes du téléphone. Les ajouter ?`)) return;
    // Téléphone neuf : reprendre aussi les repères et les heures de rappel.
    if (!data.readings.length && restored.settings) {
      const { sys, dia, matin, soir } = restored.settings;
      const s = data.settings;
      if (Number.isInteger(sys) && Number.isInteger(dia)) Object.assign(s, { sys, dia });
      if (/^\d{2}:\d{2}$/.test(matin) && /^\d{2}:\d{2}$/.test(soir)) Object.assign(s, { matin, soir });
    }
    for (const r of added) merged.set(r.id, r);
    data.readings = L.sortReadings([...merged.values()]);
    await persist();
    toast(`${added.length} mesures restaurées.`);
    render();
  };

  return card('Sauvegarde et restauration',
    h('p', {}, `Dernière sauvegarde : ${data.settings.lastBackup ? L.frDate(data.settings.lastBackup) : 'jamais'}. Le fichier est chiffré avec votre mot de passe actuel.`),
    button('Sauvegarder', backup, 'primary'),
    h('h3', {}, 'Restaurer'),
    field('Fichier de sauvegarde', file),
    field('Mot de passe de la sauvegarde', password),
    button('Restaurer', restore));
}

function thresholdsCard() {
  const s = data.settings;
  const input = (key, min, max) => h('input', {
    type: 'number', inputMode: 'numeric', value: s[key], min, max,
    onchange: (e) => {
      const v = Number(e.target.value);
      if (Number.isInteger(v) && v >= min && v <= max) { s[key] = v; persist(); toast('Repère enregistré.'); }
      else { e.target.value = s[key]; toast(`Entre ${min} et ${max}.`); }
    },
  });
  return card('Repères',
    h('p', { className: 'muted' }, 'Moyenne habituelle en automesure : 135/85. Ne les changez que sur avis médical.'),
    h('div', { className: 'row' }, field('Systolique', input('sys', 100, 180)), field('Diastolique', input('dia', 60, 110))));
}

const settingsView = () => [
  remindersCard(), exportCard(), backupCard(), thresholdsCard(),
  card(null, button('Verrouiller maintenant', showLock)),
  h('p', { className: 'muted' }, 'Cette application aide au suivi. Elle ne pose pas de diagnostic.'),
];

const views = { home: homeView, history: historyView, stats: statsView, settings: settingsView };

function render() {
  nav.hidden = false;
  for (const b of nav.querySelectorAll('button')) b.classList.toggle('active', b.dataset.view === view);
  root.replaceChildren(...views[view]().flat().filter(Boolean));
  tick();
}

nav.addEventListener('click', (e) => {
  const next = e.target.dataset.view;
  if (!next) return;
  view = next;
  editingId = null;
  render();
  window.scrollTo(0, 0);
});

document.addEventListener('visibilitychange', () => {
  if (document.hidden) hiddenAt = Date.now();
  else if (secret && Date.now() - hiddenAt > LOCK_AFTER_MS) showLock();
});

setInterval(tick, 500);

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');

showLock();
