import '@fontsource-variable/bricolage-grotesque';
import '@fontsource-variable/atkinson-hyperlegible-next';
import './style.css';
import { ancestors, inBranch, levels, searchKey, units, unitsById, type Level, type Unit } from './catalog';
import { answerCounts, Game, type AnswerCount, type Mode, type Outcome } from './game';
import { icon } from './icons';
import { TerrainMap, type MapData } from './map';
import mapUrl from './data/map.json?url';
import { emptyProgress, Progress, quizPerformance, recentQuizLimit, type UnitProgress } from './progress';

const modes = {
  find: { label: 'Najdi na mapě', description: 'Vyber správné místo podle názvu' },
  identify: { label: 'Poznej zobrazené', description: 'Pojmenuj zvýrazněný tvar' },
  learn: { label: 'Učení', description: 'Procházej mapu a učivo' },
} as const;

const levelOrder = Object.keys(levels) as Level[];
const primaryLevel = { province: 'Provincie', subprovince: 'Subprovincie', area: 'Oblast', term: 'Pojem' };
const dataSource = 'https://geoportal.gov.cz/php/micka/record/basic/F2A91622-4AF9-41E7-B5DE-E4C2A0905C54';
const settingsKey = 'geofind.settings.v1';
const answerKeys = [...'abcdefghij'];
const questionOrders = {
  random: 'Náhodně',
  hard: 'Nejtěžší první',
  unseen: 'Nejméně procvičené první',
};
type QuestionOrder = keyof typeof questionOrders;

interface Settings {
  mode: Mode;
  level: Level;
  selectedIds: string[] | null;
  length: number;
  attempts: number;
  retry: boolean;
  roundOnly: boolean;
  fadeCompleted: boolean;
  roundOptionsOnly: boolean;
  answerCount: AnswerCount;
  newQuestionsEachRound: boolean;
  questionOrder: QuestionOrder;
  cityNames: boolean;
  autoAdvance: boolean;
  advanceDelay: number;
  centerFind: boolean;
}

function readSettings(): Settings {
  const defaults: Settings = {
    mode: 'find', level: 'term', selectedIds: null, length: 10, attempts: 3,
    retry: false, roundOnly: false, fadeCompleted: false, roundOptionsOnly: false, answerCount: 4, newQuestionsEachRound: true, questionOrder: 'random', cityNames: true,
    autoAdvance: true, advanceDelay: 1500, centerFind: false,
  };
  try {
    const value = JSON.parse(localStorage.getItem(settingsKey) ?? '{}');
    return {
      mode: Object.hasOwn(modes, value.mode) ? value.mode : defaults.mode,
      level: levelOrder.includes(value.level) ? value.level : defaults.level,
      selectedIds: Array.isArray(value.selectedIds)
        ? value.selectedIds.filter((id: string) => unitsById.get(id)?.level === value.level)
        : unitsById.has(value.branch) ? units.filter(unit => unit.level === value.level && inBranch(unit, value.branch)).map(unit => unit.id) : null,
      length: [0, 10, 20].includes(value.length) ? value.length : defaults.length,
      attempts: Number.isInteger(value.attempts) && value.attempts >= 1 && value.attempts <= 5 ? value.attempts : defaults.attempts,
      retry: value.retry === true,
      roundOnly: value.roundOnly === true,
      fadeCompleted: value.fadeCompleted === true,
      roundOptionsOnly: value.roundOptionsOnly === true,
      answerCount: answerCounts.find(count => count === value.answerCount) ?? defaults.answerCount,
      newQuestionsEachRound: value.newQuestionsEachRound !== false,
      questionOrder: Object.hasOwn(questionOrders, value.questionOrder) ? value.questionOrder : defaults.questionOrder,
      cityNames: value.cityNames !== false,
      autoAdvance: value.autoAdvance !== false,
      centerFind: value.centerFind === true,
      advanceDelay: Number.isInteger(value.advanceDelay) && value.advanceDelay >= 0 && value.advanceDelay <= 3000 && value.advanceDelay % 100 === 0
        ? value.advanceDelay : defaults.advanceDelay,
    };
  } catch {
    return defaults;
  }
}

const settings = readSettings();
const stats = new Progress();
type Screen = 'setup' | 'quiz' | 'learn' | 'results';
let screen: Screen = 'setup';
let map: TerrainMap | null = null;
let mapFailed = false;
let game: Game | null = null;
let starting = false;
const usedQuestions = new Set<string>();
let learned: string | null = null;
let learnLevel = settings.level;
let learnSelection: string[] | null = null;
let learnQuery = '';
let learnPerformanceMap = false;
let wrongChoice: string | undefined;
let quizAppearance = '';
let statsData = new Map<string, UnitProgress>();
let statsQuery = '';
let statsLevel: Level | '' = '';
let advancedOpen = false;
let timeStarted: number | null = null;
let timeAccumulated = 0;
let feedbackStarted: number | null = null;
let feedbackElapsed = 0;
let feedbackTimer = 0;
let feedbackAnimation: Animation | undefined;
const wrongAnswerMinimum = 2000;

const delayFormatter = new Intl.NumberFormat('cs', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const delayLabel = () => `${delayFormatter.format(settings.advanceDelay / 1000)} s`;

const app = document.querySelector<HTMLDivElement>('#app')!;
app.innerHTML = `
  <header class="topbar">
    <div class="topbar-inner">
      <h1><button type="button" class="brand" data-action="home" aria-label="GeoFind, geomorfologie Česka, úvodní obrazovka">
        <img src="/geofind.svg" alt="" width="36" height="36" /> <span>GeoFind</span> <span class="subject">Geomorfologie Česka</span>
      </button></h1>
      <div class="topbar-actions">
        <button type="button" class="text-button topbar-action" data-action="stats">Statistiky</button>
        <button type="button" class="text-button topbar-action" data-action="settings" aria-haspopup="dialog">Nastavení</button>
      </div>
    </div>
  </header>
  <main class="main">

    <div class="workspace" data-screen="setup">
      <section class="map-card" aria-label="Mapa Česká republika">
        <div class="map-shell">
          <div id="map-canvas"><p class="map-loading" role="status">Načítám mapu…</p></div>
          <div class="map-tools" role="group" aria-label="Ovládání mapy">
            <button class="map-tool" type="button" data-action="zoom-in" aria-label="Přiblížit" title="Přiblížit">${icon('plus')}</button>
            <button class="map-tool" type="button" data-action="zoom-out" aria-label="Oddálit" title="Oddálit">${icon('minus')}</button>
            <button class="map-tool" type="button" data-action="zoom-reset" aria-label="Zobrazit celé Česko" title="Zobrazit celé Česko">${icon('reset')}</button>
            <button class="map-tool" type="button" data-action="city-names" aria-label="Názvy měst" title="Názvy měst" aria-pressed="${settings.cityNames}">${icon('city')}</button>
          </div>
          <div class="map-corner"><span class="compass" aria-hidden="true"><i></i>S</span>
            <a href="${dataSource}" target="_blank" rel="noopener" class="attribution">AOPK ČR · CC BY 4.0</a>
          </div>
        </div>
      </section>
      <aside id="panel" class="panel" aria-label="Ovládání GeoFind"></aside>
    </div>
  </main>
  <dialog id="stats" aria-labelledby="stats-title">
    <div class="dialog-heading">
      <div><h2 id="stats-title">Statistiky</h2><p>Pokrok v tomto prohlížeči</p></div>
      <button type="button" class="icon-button" data-action="close-stats" aria-label="Zavřít statistiky">${icon('close')}</button>
    </div>
    <div id="stats-overview" class="stats-overview"></div>
    <div class="stats-filters">
      <label class="search-field">${icon('search')}<input id="stats-search" type="search" placeholder="Najít pojem…" aria-label="Vyhledat ve statistikách" /></label>
      <label class="select-field"><select id="stats-level" aria-label="Úroveň ve statistikách"><option value="">Všechny úrovně</option>${levelOrder.map(level => `<option value="${level}">${levels[level]}</option>`).join('')}</select>${icon('chevron')}</label>
    </div>
    <div id="stats-rows" class="stats-table"></div>
    <details id="reset-stats" class="reset-stats"><summary>Vymazat statistiky</summary><p>Počty zobrazení, výsledky i časy se vynulují.</p><button class="button button-danger" type="button" data-action="reset-stats">Potvrdit vymazání</button></details>
  </dialog>
  <dialog id="settings" aria-labelledby="settings-title">
    <div class="dialog-heading">
      <h2 id="settings-title">Nastavení</h2>
      <button type="button" class="icon-button" data-action="close-settings" aria-label="Zavřít nastavení">${icon('close')}</button>
    </div>
    <div class="advance-settings">
      <label class="advance-toggle"><span>Automaticky přejít na další otázku</span>
        <input type="checkbox" role="switch" id="auto-advance" ${settings.autoAdvance ? 'checked' : ''}>
      </label>
      <div class="advance-delay">
        <div><label for="advance-delay">Prodleva mezi otázkami</label><output id="advance-delay-value" for="advance-delay">${delayLabel()}</output></div>
        <input type="range" id="advance-delay" min="0" max="3" step="0.1" value="${settings.advanceDelay / 1000}"
          aria-valuetext="${delayLabel()}" ${settings.autoAdvance ? '' : 'disabled'}>
      </div>
      <label class="advance-toggle find-center-toggle"><span>Vycentrovat mapu mezi otázkami v Najdi na mapě</span>
        <input type="checkbox" role="switch" id="center-find" ${settings.centerFind ? 'checked' : ''}>
      </label>
    </div>
  </dialog>`;

const panel = document.querySelector<HTMLElement>('#panel')!;
const workspace = document.querySelector<HTMLElement>('.workspace')!;
const dialog = document.querySelector<HTMLDialogElement>('#stats')!;
const settingsDialog = document.querySelector<HTMLDialogElement>('#settings')!;
const delayInput = document.querySelector<HTMLInputElement>('#advance-delay')!;
const delayValue = document.querySelector<HTMLOutputElement>('#advance-delay-value')!;
const mapCanvas = document.querySelector<HTMLElement>('#map-canvas')!;

const escape = (value: string) => value.replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!);
const itemsAt = (level: Level, selection: string[] | null = null) => units.filter(unit => unit.level === level && (!selection || selection.includes(unit.id)));
const timeLabel = (ms: number) => {
  const seconds = Math.floor(ms / 1000);
  return seconds >= 60 ? `${Math.floor(seconds / 60)} min ${seconds % 60} s` : `${seconds} s`;
};
const clockLabel = (ms: number) => {
  const seconds = Math.floor(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
};
const average = (ms: number, count: number) => count ? `${(ms / 1000 / count).toLocaleString('cs', { maximumFractionDigits: 1 })} s` : '—';
const sorted = (items: Unit[]) => [...items].sort((a, b) => a.name.localeCompare(b.name, 'cs'));

function rememberSettings() {
  try { localStorage.setItem(settingsKey, JSON.stringify(settings)); } catch { /* Settings are still available in this tab. */ }
}

function branchMembers(level: Level, branch: Unit) {
  return itemsAt(level).filter(unit => inBranch(unit, branch.id));
}

function branchSelect(level: Level, selected: string[] | null, id: string) {
  const all = itemsAt(level);
  const active = itemsAt(level, selected);
  const branches = level === 'province' ? all : units.filter(unit =>
    levelOrder.indexOf(unit.level) < levelOrder.indexOf(level) && branchMembers(level, unit).length);
  const summary = active.length === all.length ? 'Celé Česko' : active.length ? `Vybráno ${active.length} z ${all.length}` : 'Žádná větev';
  return `<details class="branch-picker" id="${id}"><summary>Větve <strong>${summary}</strong>${icon('chevron')}</summary>
    <div class="branch-actions"><button type="button" data-action="branches-all">Zaškrtnout vše</button><button type="button" data-action="branches-none">Odškrtnout vše</button></div>
    <div class="branch-list">${branches.map(branch => {
      const members = branchMembers(level, branch);
      const count = members.filter(unit => !selected || selected.includes(unit.id)).length;
      return `<label style="--depth:${ancestors(branch).length};--branch-color:${branch.color}"><input type="checkbox" data-branch="${branch.id}" ${count === members.length ? 'checked' : ''} ${count && count < members.length ? 'data-partial' : ''}> ${escape(branch.name)}</label>`;
    }).join('')}</div></details>`;
}

function updateBranches(selected: string[] | null, branch?: string) {
  const learning = screen === 'learn';
  const picker = panel.querySelector<HTMLDetailsElement>('.branch-picker')!;
  const scroll = picker.querySelector('.branch-list')!.scrollTop;
  const panelScroll = panel.scrollTop;
  if (learning) {
    learnSelection = selected;
    settings.level = learnLevel;
    if (learned && selected && !selected.includes(learned)) learned = null;
  }
  settings.selectedIds = selected;
  rememberSettings();
  render();
  const updated = panel.querySelector<HTMLDetailsElement>('.branch-picker')!;
  updated.open = true;
  updated.querySelector('.branch-list')!.scrollTop = scroll;
  panel.scrollTop = panelScroll;
  focus(branch ? `[data-branch="${branch}"]` : `[data-action="branches-${selected ? 'none' : 'all'}"]`);
}

function levelButtons(selected: Level, action: string) {
  return `<div class="level-buttons" aria-label="Úroveň členění">${levelOrder.map(level =>
    `<button type="button" data-action="${action}" data-value="${level}" aria-pressed="${selected === level}">${levels[level]}</button>`).join('')}</div>`;
}

function renderSetup() {
  const available = itemsAt(settings.level, settings.selectedIds).length;
  const count = settings.length ? Math.min(settings.length, available) : available;
  return `<div class="panel-body setup-panel">
    <h2>Vyber režim</h2>
    <div class="mode-buttons">${(Object.keys(modes) as Mode[]).map(mode => {
      const item = modes[mode];
      return `<button class="mode-button" aria-pressed="${settings.mode === mode}" type="button" data-action="mode" data-value="${mode}">
        <span class="mode-copy"><strong>${item.label}</strong><small>${item.description}</small></span><span class="mode-indicator" aria-hidden="true"></span></button>`;
    }).join('')}</div>
    <div class="setup-options">
      <p class="field-label">Úroveň členění</p>
      ${levelButtons(settings.level, 'quiz-level')}
      ${branchSelect(settings.level, settings.selectedIds, 'quiz-branch')}
    </div>
    <details class="round-settings" id="round-settings" ${advancedOpen ? 'open' : ''}>
      <summary>${icon('settings')} <span>Nastavení kola</span> ${icon('chevron')}</summary>
      <div class="round-fields">
        <label class="field"><span>Otázky v kole</span><span class="select-field"><select id="round-length">
          ${[[10, '10 otázek'], [20, '20 otázek'], [0, 'Všechny']].map(([value, name]) => `<option value="${value}" ${value === settings.length ? 'selected' : ''}>${name}</option>`).join('')}
        </select>${icon('chevron')}</span></label>
        ${settings.mode === 'find' ? `<label class="field"><span>Pokusy na otázku</span><span class="select-field"><select id="round-attempts">
          ${[1, 2, 3, 4, 5].map(num => `<option value="${num}" ${num === settings.attempts ? 'selected' : ''}>${num}</option>`).join('')}
        </select>${icon('chevron')}</span></label>` : ''}
        ${settings.mode === 'identify' ? `<label class="field"><span>Počet možností</span><span class="select-field"><select id="answer-count">
          ${answerCounts.map(count => `<option value="${count}" ${count === settings.answerCount ? 'selected' : ''}>${count}</option>`).join('')}
        </select>${icon('chevron')}</span></label>` : ''}
        <label class="check-field"><input type="checkbox" id="round-only" ${settings.roundOnly ? 'checked' : ''} /> Na mapě jen položky z tohoto kola</label>
        ${settings.mode === 'identify' && settings.roundOnly ? `<label class="check-field round-subsetting"><input type="checkbox" id="round-options-only" ${settings.roundOptionsOnly ? 'checked' : ''} /> Také v možnostech odpovědí</label>` : ''}
        ${settings.mode !== 'learn' ? `<label class="check-field"><input type="checkbox" id="fade-completed" ${settings.fadeCompleted ? 'checked' : ''} /> Schovat ty, co již v kole byly</label>` : ''}
        ${settings.mode !== 'learn' ? `<label class="check-field"><input type="checkbox" id="new-questions" ${settings.newQuestionsEachRound ? 'checked' : ''} /> Každé kolo nové pojmy</label>` : ''}
        ${settings.mode !== 'learn' ? `<label class="field question-order"><span>Pořadí otázek</span><span class="select-field"><select id="question-order">
          ${Object.entries(questionOrders).map(([value, label]) => `<option value="${value}" ${value === settings.questionOrder ? 'selected' : ''}>${label}</option>`).join('')}
        </select>${icon('chevron')}</span></label>` : ''}
        <label class="check-field"><input type="checkbox" id="round-retry" ${settings.retry ? 'checked' : ''} /> Na konci zopakovat chyby</label>
      </div>
    </details>
    <button type="button" class="button button-primary start-button" data-action="start" ${!map || !count ? 'disabled' : ''}>${icon(settings.mode === 'learn' ? 'book' : 'play')}
      ${settings.mode === 'learn' ? 'Otevřít učení' : 'Spustit kvíz'}${settings.mode === 'learn' ? '' : `<span class="button-count">${count} ot.</span>`}</button>
  </div>`;
}

function renderQuiz() {
  const session = game!;
  const current = unitsById.get(session.current)!;
  const result = session.result;
  const progress = (session.number - Number(!result)) / session.total;
  const score = (session.isRetry ? session.retries : session.main).filter(answer => answer.correct).length;
  const missed = wrongChoice ? unitsById.get(wrongChoice) : null;
  const prompt = session.mode === 'find' ? 'Kde leží' : 'Jak se jmenuje zvýrazněný tvar?';
  const feedback = result ? `${icon(result.correct ? 'check' : 'pin')} <span><strong>${result.correct ? 'Správně!' : 'Správná odpověď'}</strong><br><span class="feedback-name">${escape(current.name)}</span></span>` :
    missed ? `${icon('close')} <span>To je ${escape(missed.name)}. Zkus jiné místo.</span>` :
    session.mode === 'find' ? `${icon('target')} <span>Vyber tvar přímo na mapě.</span>` : '';
  const feedbackType = result?.correct ? 'feedback-correct' : result || missed ? 'feedback-wrong' : '';
  return `<div class="panel-top quiz-top">
    <div class="round-top"><button type="button" class="text-button" data-action="home">Ukončit kolo</button><span class="round-tag">${session.isRetry ? 'Opravné kolo' : modes[session.mode].label}</span></div>
    <div class="question-progress" role="progressbar" aria-label="Průběh kola" aria-valuemin="0" aria-valuenow="${session.number - Number(!result)}" aria-valuemax="${session.total}"><i style="width:${progress * 100}%"></i></div>
    <div class="round-meta"><span>Otázka ${session.number} / ${session.total}</span><span aria-label="${score} správně">${icon('check')} ${score}</span><span aria-label="Čas na otázku">${icon('clock')} <span id="quiz-timer">${clockLabel(elapsed())}</span></span></div>
    <div class="prompt">
      ${session.mode === 'find' ? `<p class="field-label">${prompt}</p><h2 id="question" tabindex="-1">${escape(current.name)}?</h2>` : `<h2 id="question" tabindex="-1">${prompt}</h2>`}
    </div>
  </div>
  <div class="panel-body quiz-body">
    ${session.mode === 'identify' ? `<div class="answers" aria-label="Možnosti odpovědi">${session.options.map((id, index) => {
      const isCorrect = result && id === current.id;
      const isWrong = result && wrongChoice === id && !result.correct;
      return `<button type="button" class="answer ${isCorrect ? 'answer-correct' : ''} ${isWrong ? 'answer-wrong' : ''}" data-action="answer" data-value="${id}" ${result ? 'disabled' : ''}>
        <span class="answer-key" aria-hidden="true">${answerKeys[index].toUpperCase()}</span><span class="answer-label">${escape(unitsById.get(id)!.name)}</span>${isCorrect ? icon('check') : isWrong ? icon('close') : ''}</button>`;
    }).join('')}</div>` : ''}
    <div class="quiz-feedback">
      <div class="feedback ${feedbackType}" role="status">${feedback}</div>
      ${!result && session.mode === 'find' ? `<p class="attempts">Zbývá pokusů <strong>${session.attemptsLeft}</strong></p>` : ''}
      ${result ? `<button type="button" class="button ${result.correct ? 'button-primary' : 'button-wrong-next'} full" data-action="next" ${result.correct ? '' : 'disabled'}>${session.number === session.total ? 'Zobrazit výsledek' : 'Další otázka'}</button>` :
        `<button type="button" class="button button-quiet reveal" data-action="reveal">${icon('eye')} Ukázat řešení</button>`}
    </div>
  </div>${result ? `<div class="advance-outline${result.correct ? '' : ' advance-outline-wrong'}" aria-hidden="true" hidden></div>` : ''}`;
}

function renderResults() {
  const session = game!;
  const correct = session.main.filter(item => item.correct).length;
  const total = session.main.length;
  const duration = session.main.reduce((sum, item) => sum + item.durationMs, 0);
  const retryCorrect = session.retries.filter(item => item.correct).length;
  const canContinue = canStartRound(itemsAt(settings.level, settings.selectedIds));
  return `<div class="panel-body results-panel">
    <div class="result-icon">${icon('trophy')}</div>
    <h2 id="result-title" tabindex="-1">Kolo dokončeno</h2>
    <p class="result-score">${correct}<span> / ${total}</span></p>
    <p class="result-score-label">Správné odpovědi</p>
    <div class="result-metrics"><div><span>Úspěšnost</span><strong>${total ? Math.round(100 * correct / total) : 0} %</strong></div>
      <div><span>Čas odpovědí</span><strong>${timeLabel(duration)}</strong></div><div><span>Průměr na otázku</span><strong>${average(duration, total)}</strong></div></div>
    ${session.isRetry ? `<p class="retry-result">Opravné kolo <strong>${retryCorrect} / ${session.retries.length}</strong></p>` : ''}
    ${!canContinue ? '<p class="result-score-label">Prošel jsi všechny vybrané položky.</p>' : ''}
    ${settings.retry && !session.isRetry && session.missed.length ? `<button type="button" class="button button-primary full" data-action="retry">${icon('replay')} Zopakovat chyby <span class="button-count">${session.missed.length}</span></button>` :
      canContinue ? `<button type="button" class="button button-primary full" data-action="start">${icon('replay')} ${settings.newQuestionsEachRound ? 'Další kolo' : 'Hrát znovu'}</button>` : ''}
    <button type="button" class="button button-quiet full" data-action="home">Zpět k nastavení</button>
  </div>`;
}

function learnItems() {
  const needle = searchKey(learnQuery);
  return sorted(itemsAt(learnLevel, learnSelection).filter(unit => searchKey(unit.name).includes(needle)));
}

function renderLearnList() {
  const root = document.querySelector('#learn-list');
  if (!root) return;
  const list = learnItems();
  root.innerHTML = list.length ? list.map(unit => `<button type="button" class="learn-row" data-action="learn-unit" data-value="${unit.id}" aria-pressed="${unit.id === learned}">
    <span class="swatch" style="--swatch:${unit.color}" aria-hidden="true"></span><span>${escape(unit.name)}</span>${learnQuery ? `<small>${primaryLevel[unit.level]}</small>` : ''}</button>`).join('') : '<p class="empty">Žádný pojem neodpovídá hledání.</p>';
}

const accuracyLabel = (value: number | null) => value === null ? '—' : `${value} %`;

function learnProgressDetails(id: string) {
  const item = statsData.get(id) ?? emptyProgress(id);
  const quiz = quizPerformance(item);
  return `${icon('eye')} <span>Zobrazeno <strong id="learn-seen">${item.seen}</strong> · v kvízech <strong>${quiz.seen}</strong><br>
    Úspěšnost <strong>${accuracyLabel(quiz.accuracy)}</strong> (posledních ${recentQuizLimit}: <strong>${accuracyLabel(quiz.recentAccuracy)}</strong>)</span>`;
}

function paintLearnProgress() {
  const detail = panel.querySelector('#learn-progress');
  if (detail && learned) detail.innerHTML = learnProgressDetails(learned);
  if (learnPerformanceMap) renderMap();
}

async function refreshLearnProgress() {
  const snapshot = await stats.snapshot();
  if (screen !== 'learn') return;
  statsData = snapshot;
  paintLearnProgress();
}

function renderLearn() {
  const unit = learned ? unitsById.get(learned) : undefined;
  const children = unit ? units.filter(child => child.parentId === unit.id) : [];
  return `<div class="panel-top learn-top"><button class="text-button" type="button" data-action="home">Zpět k nastavení</button><h2 id="learn-title" tabindex="-1">Učení</h2></div>
    <div class="panel-body learn-body">
      <label class="search-field">${icon('search')}<input id="learn-search" type="search" placeholder="Najít pojem…" aria-label="Vyhledat pojem" value="${escape(learnQuery)}" /></label>
      <div class="learn-filters">${levelButtons(learnLevel, 'learn-level')}${branchSelect(learnLevel, learnSelection, 'learn-branch')}</div>
      <button type="button" class="button button-quiet learn-map-mode" data-action="learn-performance" aria-pressed="${learnPerformanceMap}">${icon('layers')} Mapa úspěšnosti</button>
      ${learnPerformanceMap ? `<div class="performance-legend"><p>Posledních ${recentQuizLimit} výskytů v kvízech</p>
        <p class="performance-scale"><span>0 %</span><i aria-hidden="true"></i><span>100 %</span>
          <span class="performance-empty"><span aria-hidden="true"></span> Bez odpovědi</span></p></div>` : ''}
      ${unit ? `<article class="unit-detail" style="--swatch:${unit.color}">
        <div class="detail-top"><span>${primaryLevel[unit.level]}</span><button class="icon-button detail-close" type="button" data-action="close-unit" aria-label="Zavřít detail">${icon('close')}</button></div>
        <h3 id="unit-name" tabindex="-1">${escape(unit.name)}</h3>
        ${ancestors(unit).length ? `<p class="breadcrumb">${ancestors(unit).map(parent => `<button type="button" class="text-button" data-action="learn-unit" data-value="${parent.id}">${escape(parent.name)}</button>`).join('<span aria-hidden="true">/</span>')}</p>` : ''}
        ${unit.note ? `<p class="unit-note">${escape(unit.note)}</p>` : ''}
        ${unit.location ? `<p class="unit-location">${icon('pin')} <a href="${unit.source}" target="_blank" rel="noopener">Výchoz · ${escape(unit.location)}</a></p>` : ''}
        <p class="detail-seen" id="learn-progress">${learnProgressDetails(unit.id)}</p>
        ${children.length ? `<div class="unit-children"><p>V této jednotce</p>${children.map(child => `<button type="button" class="text-button" data-action="learn-unit" data-value="${child.id}">${escape(child.name)}</button>`).join('')}</div>` : ''}
      </article>` : ''}
      <div id="learn-list" class="learn-list" aria-label="Pojmy v učivu"></div>
    </div>`;
}

function renderMap() {
  const quiz = screen === 'quiz' && game;
  if (quiz) {
    const answer = quiz.result ? quiz.result.correct ? 'correct' : 'wrong' : undefined;
    const candidates = settings.roundOnly ? quiz.roundIds : itemsAt(settings.level, settings.selectedIds).map(unit => unit.id);
    const completed = settings.fadeCompleted ? new Set((quiz.isRetry ? quiz.retries : quiz.main).map(item => item.id)) : undefined;
    map?.render({ ids: candidates, view: quiz.mode, active: quiz.mode === 'identify' || quiz.result ? quiz.current : undefined, tried: quiz.wrongGuesses, completed, answer, locked: !!quiz.result });
  } else if (screen === 'learn') {
    const candidates = new Set(itemsAt(learnLevel, learnSelection).map(unit => unit.id));
    if (learned) candidates.add(learned);
    const performance = learnPerformanceMap ? new Map<string, number>() : undefined;
    if (performance) {
      for (const [id, item] of statsData) {
        const accuracy = quizPerformance(item).recentAccuracy;
        if (accuracy !== null) performance.set(id, accuracy);
      }
    }
    map?.render({ ids: [...candidates], view: 'learn', active: learned ?? undefined, performance });
  } else {
    map?.render({ ids: itemsAt(settings.level, settings.selectedIds).map(unit => unit.id), view: 'atlas' });
  }
}

function render() {
  workspace.dataset.screen = screen;
  document.body.dataset.screen = screen;
  panel.classList.toggle('quiz-dense', screen === 'quiz' && (game?.options.length ?? 0) > 4);
  panel.innerHTML = screen === 'setup' ? renderSetup() : screen === 'quiz' ? renderQuiz() : screen === 'learn' ? renderLearn() : renderResults();
  panel.querySelectorAll<HTMLInputElement>('input[data-partial]').forEach(input => { input.indeterminate = true; });
  const details = panel.querySelector<HTMLDetailsElement>('#round-settings');
  details?.addEventListener('toggle', () => { advancedOpen = details.open; });
  if (screen === 'learn') renderLearnList();
  renderMap();
}

function focus(selector: string) {
  document.querySelector<HTMLElement>(selector)?.focus({ preventScroll: true });
}

function startOfScreen() {
  panel.scrollTop = 0;
}

function elapsed() {
  return timeAccumulated + (timeStarted === null ? 0 : performance.now() - timeStarted);
}

function syncClock() {
  const run = screen === 'quiz' && game && !game.result && !quizPaused();
  if (run && timeStarted === null) timeStarted = performance.now();
  if (!run && timeStarted !== null) {
    timeAccumulated += performance.now() - timeStarted;
    timeStarted = null;
  }
}

function quizPaused() {
  return dialog.open || settingsDialog.open || document.hidden;
}

function resetAdvance() {
  clearTimeout(feedbackTimer);
  feedbackTimer = 0;
  feedbackAnimation?.cancel();
  feedbackAnimation = undefined;
  feedbackStarted = null;
  feedbackElapsed = 0;
}

function syncAdvance() {
  const result = game?.result;
  if (screen !== 'quiz' || !result || (result.correct && !settings.autoAdvance)) {
    resetAdvance();
    const outline = panel.querySelector<HTMLElement>('.advance-outline');
    if (outline) outline.hidden = true;
    return;
  }
  clearTimeout(feedbackTimer);
  if (feedbackStarted !== null) feedbackElapsed += performance.now() - feedbackStarted;
  feedbackStarted = null;

  const wrong = !result.correct;
  const delay = wrong ? wrongAnswerMinimum : settings.advanceDelay;
  if (wrong && feedbackElapsed >= wrongAnswerMinimum) {
    const next = panel.querySelector<HTMLButtonElement>('[data-action="next"]');
    if (next) next.disabled = false;
  }
  const paused = quizPaused();
  if (!paused && feedbackElapsed >= delay && !wrong) {
    advanceQuestion();
    return;
  }
  const outline = panel.querySelector<HTMLElement>('.advance-outline');
  feedbackAnimation?.cancel();
  feedbackAnimation = undefined;
  if (outline) {
    outline.hidden = delay < 1000;
    if (!outline.hidden) {
      const duration = delay - 200;
      feedbackAnimation = outline.animate([{ clipPath: 'inset(100% 0 0)' }, { clipPath: 'inset(0% 0 0)' }], { duration, fill: 'both' });
      if (paused) feedbackAnimation.pause();
      feedbackAnimation.currentTime = Math.min(feedbackElapsed, duration);
    }
  }
  if (paused || feedbackElapsed >= delay) return;
  feedbackStarted = performance.now();
  feedbackTimer = window.setTimeout(syncAdvance, Math.ceil(delay - feedbackElapsed));
}

function advanceQuestion() {
  if (screen !== 'quiz' || !game?.result) return;
  resetAdvance();
  if (game.next()) newQuestion();
  else if (game.complete) showResults();
}

function syncQuizTimers() {
  syncClock();
  syncAdvance();
}

function newQuestion(firstInRound = false) {
  timeStarted = null;
  timeAccumulated = 0;
  wrongChoice = undefined;
  quizAppearance = stats.seenInQuiz(game!.current);
  syncClock();
  render();
  if (game!.mode === 'identify') map?.showQuestion(game!.current);
  else map?.prepareFindQuestion(firstInRound || settings.centerFind);
  startOfScreen();
  focus('#question');
}

function showLearn() {
  if (!map) return;
  screen = 'learn';
  learnLevel = settings.level;
  learnSelection = settings.selectedIds;
  learned = null;
  learnQuery = '';
  syncClock();
  render();
  void refreshLearnProgress();
  map.reset();
  startOfScreen();
  focus('#learn-title');
}

function canStartRound(pool: readonly Unit[]) {
  return pool.some(unit => !settings.newQuestionsEachRound || !usedQuestions.has(unit.id));
}

async function start() {
  if (!map || starting) return;
  if (settings.mode === 'learn') { showLearn(); return; }
  let priority: ((id: string) => number) | undefined;
  const order = settings.questionOrder;
  if (order !== 'random') {
    const originalScreen = screen;
    const originalGame = game;
    starting = true;
    const snapshot = await stats.snapshot().finally(() => { starting = false; });
    if (screen !== originalScreen || game !== originalGame || settings.questionOrder !== order) return;
    const ranks = new Map<string, number>();
    for (const [id, item] of snapshot) {
      const quiz = quizPerformance(item);
      ranks.set(id, order === 'unseen' ? quiz.seen : quiz.recentAccuracy ?? quiz.accuracy ?? 101);
    }
    priority = id => ranks.get(id) ?? (order === 'unseen' ? 0 : 101);
  }
  if (screen === 'setup') usedQuestions.clear();
  const pool = itemsAt(settings.level, settings.selectedIds);
  if (!canStartRound(pool)) return;
  game = new Game(settings.mode, itemsAt(settings.level).map(unit => unit.id), pool.map(unit => unit.id), settings.length, settings.attempts, {
    roundOptionsOnly: settings.roundOnly && settings.roundOptionsOnly,
    answerCount: settings.answerCount,
    usedQuestions: settings.newQuestionsEachRound ? usedQuestions : undefined,
    priority,
  });
  if (settings.newQuestionsEachRound) {
    for (const id of game.roundIds) usedQuestions.add(id);
  }
  screen = 'quiz';
  newQuestion(true);
}

function finishAnswer(outcome: Outcome) {
  syncClock();
  stats.record(outcome, quizAppearance, game!.isRetry);
  render();
  if (!outcome.correct && game!.mode === 'find') map?.showQuestion(outcome.id);
  focus('[data-action="next"]');
  syncAdvance();
}

function answer(id: string) {
  if (!game || screen !== 'quiz') return;
  const outcome = game.answer(id, elapsed());
  if (!outcome) return;
  wrongChoice = outcome === 'wrong-attempt' || !outcome.correct ? id : undefined;
  if (outcome === 'wrong-attempt') render();
  else finishAnswer(outcome);
}

function showResults() {
  screen = 'results';
  syncClock();
  render();
  map?.reset();
  startOfScreen();
  focus('#result-title');
}

function openUnit(id: string) {
  const unit = unitsById.get(id);
  if (learned === id || !unit) return;
  learned = id;
  if (unit.level !== learnLevel || (learnSelection !== null && !learnSelection.includes(id))) {
    learnLevel = unit.level;
    learnSelection = null;
  }
  stats.seen(id);
  render();
  void refreshLearnProgress();
  const detail = panel.querySelector<HTMLElement>('.unit-detail');
  if (detail && detail.getBoundingClientRect().bottom > panel.getBoundingClientRect().bottom) {
    panel.scrollTop += detail.getBoundingClientRect().top - panel.getBoundingClientRect().top - 8;
  }
  focus('#unit-name');
}

function renderStatsRows() {
  const root = document.querySelector('#stats-rows')!;
  const needle = searchKey(statsQuery);
  const list = sorted(units.filter(unit => (!statsLevel || statsLevel === unit.level) && searchKey(unit.name).includes(needle)));
  root.innerHTML = list.length ? `<table><thead><tr><th scope="col">Položka</th><th scope="col">Zobrazeno</th><th scope="col" title="V hlavních kolech">Správně</th><th scope="col" title="V hlavních kolech">Chybně</th></tr></thead><tbody>
    ${list.map(unit => {
      const item = statsData.get(unit.id) ?? emptyProgress(unit.id);
      const quiz = quizPerformance(item);
      return `<tr><th scope="row"><span class="swatch" style="--swatch:${unit.color}" aria-hidden="true"></span><span>${escape(unit.name)}<small>${primaryLevel[unit.level]}</small></span></th>
        <td>${item.seen}<small>v kvízech ${quiz.seen}</small><small>Úspěšnost ${accuracyLabel(quiz.accuracy)}<br>(posledních ${recentQuizLimit}: ${accuracyLabel(quiz.recentAccuracy)})</small></td><td>${item.correct}</td><td>${item.wrong}</td></tr>`;
    }).join('')}
  </tbody></table>` : '<p class="empty">Žádná odpovídající položka.</p>';
}

async function paintStats() {
  statsData = await stats.snapshot();
  if (screen === 'learn') paintLearnProgress();
  if (!dialog.open) return;
  const total = [...statsData.values()].reduce((sum, row) => ({ correct: sum.correct + row.correct, wrong: sum.wrong + row.wrong, duration: sum.duration + row.durationMs }), { correct: 0, wrong: 0, duration: 0 });
  const answered = total.correct + total.wrong;
  const fields = [
    ['Zodpovězeno', answered], ['Správně', total.correct], ['Chybně', total.wrong],
    ['Úspěšnost', answered ? `${Math.round(total.correct / answered * 100)} %` : '—'],
    ['Čas odpovědí', timeLabel(total.duration)], ['Průměr na otázku', average(total.duration, answered)],
  ];
  document.querySelector('#stats-overview')!.innerHTML = `${fields.map(([label, value]) => `<div class="metric"><span>${label}</span><strong>${value}</strong></div>`).join('')}
    ${stats.unavailable ? '<p class="storage-note">Prohlížeč blokuje ukládání. Statistiky jsou dostupné v této kartě.</p>' : ''}`;
  renderStatsRows();
}

function showStats() {
  if (dialog.open) return;
  dialog.showModal();
  syncQuizTimers();
  void paintStats();
}

app.addEventListener('click', event => {
  const button = (event.target as Element).closest<HTMLButtonElement>('button[data-action]');
  if (!button || button.disabled) return;
  const { action, value = '' } = button.dataset;
  switch (action) {
    case 'home':
      resetAdvance();
      screen = 'setup';
      syncClock();
      game = null;
      render();
      map?.reset();
      startOfScreen();
      focus('[data-action="start"]');
      break;
    case 'stats': showStats(); break;
    case 'settings':
      settingsDialog.showModal();
      syncQuizTimers();
      break;
    case 'close-settings': settingsDialog.close(); break;
    case 'close-stats': dialog.close(); break;
    case 'reset-stats': {
      const reset = stats.reset();
      if (screen === 'quiz' && game && !game.result) quizAppearance = stats.seenInQuiz(game.current);
      void reset.then(() => {
        document.querySelector<HTMLDetailsElement>('#reset-stats')!.open = false;
        void paintStats();
        focus('[data-action="close-stats"]');
      });
      break;
    }
    case 'zoom-in': map?.scale(1.5); break;
    case 'zoom-out': map?.scale(1 / 1.5); break;
    case 'zoom-reset': map?.reset(); break;
    case 'city-names':
      settings.cityNames = !settings.cityNames;
      rememberSettings();
      button.setAttribute('aria-pressed', String(settings.cityNames));
      map?.setCityNames(settings.cityNames);
      break;
    case 'reload-map': void loadMap(); break;
    case 'mode':
      settings.mode = value as Mode;
      rememberSettings();
      if (settings.mode === 'learn' && map) showLearn();
      else { render(); focus(`[data-action="mode"][data-value="${value}"]`); }
      break;
    case 'quiz-level':
      settings.level = value as Level;
      settings.selectedIds = null;
      rememberSettings();
      render();
      focus(`[data-action="quiz-level"][data-value="${value}"]`);
      break;
    case 'branches-all': updateBranches(null); break;
    case 'branches-none': updateBranches([]); break;
    case 'start': void start(); break;
    case 'answer': answer(value); break;
    case 'reveal': {
      const result = game?.reveal(elapsed());
      if (result) finishAnswer(result);
      break;
    }
    case 'next': advanceQuestion(); break;
    case 'retry':
      if (game?.startRetry()) { screen = 'quiz'; newQuestion(); }
      break;
    case 'learn-level':
      learnLevel = value as Level;
      learnQuery = '';
      learnSelection = null;
      settings.level = learnLevel;
      settings.selectedIds = null;
      rememberSettings();
      learned = null;
      render();
      map?.reset();
      focus(`[data-action="learn-level"][data-value="${value}"]`);
      break;
    case 'learn-unit': openUnit(value); break;
    case 'learn-performance':
      learnPerformanceMap = !learnPerformanceMap;
      render();
      focus('[data-action="learn-performance"]');
      if (learnPerformanceMap) void refreshLearnProgress();
      break;
    case 'close-unit':
      learned = null;
      render();
      focus('#learn-title');
      break;
  }
});

app.addEventListener('change', event => {
  const input = event.target as HTMLInputElement | HTMLSelectElement;
  if (input instanceof HTMLInputElement && input.dataset.branch) {
    const level = screen === 'learn' ? learnLevel : settings.level;
    const selected = new Set(itemsAt(level, screen === 'learn' ? learnSelection : settings.selectedIds).map(unit => unit.id));
    const branch = unitsById.get(input.dataset.branch)!;
    for (const unit of branchMembers(level, branch)) {
      if (input.checked) selected.add(unit.id);
      else selected.delete(unit.id);
    }
    updateBranches(selected.size === itemsAt(level).length ? null : [...selected], branch.id);
    return;
  }
  switch (input.id) {
    case 'auto-advance':
      settings.autoAdvance = (input as HTMLInputElement).checked;
      delayInput.disabled = !settings.autoAdvance;
      rememberSettings();
      syncAdvance();
      return;
    case 'center-find':
      settings.centerFind = (input as HTMLInputElement).checked;
      rememberSettings();
      return;
    case 'round-length': settings.length = Number(input.value); break;
    case 'question-order': settings.questionOrder = input.value as QuestionOrder; break;
    case 'round-attempts': settings.attempts = Number(input.value); break;
    case 'answer-count': settings.answerCount = answerCounts.find(count => count === Number(input.value)) ?? settings.answerCount; break;
    case 'round-retry': settings.retry = (input as HTMLInputElement).checked; break;
    case 'round-only': settings.roundOnly = (input as HTMLInputElement).checked; break;
    case 'fade-completed': settings.fadeCompleted = (input as HTMLInputElement).checked; break;
    case 'round-options-only': settings.roundOptionsOnly = (input as HTMLInputElement).checked; break;
    case 'new-questions': settings.newQuestionsEachRound = (input as HTMLInputElement).checked; break;
    case 'stats-level': statsLevel = input.value as Level | ''; renderStatsRows(); return;
    default: return;
  }
  rememberSettings();
  render();
  focus(`#${input.id}`);
});

app.addEventListener('input', event => {
  const input = event.target as HTMLInputElement;
  if (input === delayInput) {
    settings.advanceDelay = Math.round(input.valueAsNumber * 10) * 100;
    delayValue.value = delayLabel();
    delayInput.setAttribute('aria-valuetext', delayLabel());
    rememberSettings();
    syncAdvance();
  }
  if (input.id === 'learn-search') { learnQuery = input.value; renderLearnList(); renderMap(); }
  if (input.id === 'stats-search') { statsQuery = input.value; renderStatsRows(); }
});

dialog.addEventListener('close', syncQuizTimers);
settingsDialog.addEventListener('close', syncQuizTimers);
document.addEventListener('visibilitychange', syncQuizTimers);
document.addEventListener('keydown', event => {
  if (screen !== 'quiz' || quizPaused() || game?.mode !== 'identify' || game.result) return;
  const index = answerKeys.indexOf(event.key.toLowerCase());
  if (index >= 0 && game.options[index] && !event.altKey && !event.ctrlKey && !event.metaKey) answer(game.options[index]);
});
window.setInterval(() => {
  const timer = document.querySelector('#quiz-timer');
  if (timer) timer.textContent = clockLabel(elapsed());
}, 300);

async function loadMap() {
  if (mapFailed) mapCanvas.innerHTML = '<p class="map-loading" role="status">Načítám mapu…</p>';
  try {
    const response = await fetch(mapUrl);
    if (!response.ok) throw new Error(`Map request failed: ${response.status}`);
    const data: MapData = await response.json();
    map = new TerrainMap(mapCanvas, data, id => { if (screen === 'learn') openUnit(id); else answer(id); });
    map.setCityNames(settings.cityNames);
    mapFailed = false;
    render();
  } catch {
    mapFailed = true;
    mapCanvas.innerHTML = '<div class="map-loading" role="status"><p>Mapu se nepodařilo načíst.</p><button type="button" class="button button-quiet" data-action="reload-map">Načíst znovu</button></div>';
  }
}

render();
void loadMap();
