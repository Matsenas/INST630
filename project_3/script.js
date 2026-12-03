// Story page: loads the merged repertoire data and draws the five charts, each in its own row
// beside (or, on phones, below) the text that explains it. The whole story is read through one of
// two lenses, visitors or revenue, picked from the sliding switch that sticks to the top of the screen:
// switching it crossfades the text and figures and animates the charts and colour ramp together.
//
// Reading order: helpers, the figures in the text (one function per story row), the lens, then
// loading and drawing.
import { loadRepertoire, yearlyTotals, productionTotals, topProductions, audienceMix, AUDIENCE_ORDER } from './data.js';
import { LensSwitch } from './lens-switch.js';
import {
  MEASURES, TrendChart, SwarmChart, topProductionChart, topThreeShareChart, audienceMixChart,
  Tooltip, format, prefersReducedMotion,
} from './charts.js';

const root = document.documentElement;
const status = document.querySelector('.chart-status');
const lensStatus = document.querySelector('#lens-status');
const tooltip = new Tooltip(document.querySelector('.tooltip'));

// The beeswarm leaves out productions seen by fewer people than this in the chosen year.
const SWARM_MIN_VISITORS = 1000;

/* ---------- Helpers ---------- */

/** Redraws a chart whenever its container changes size (rotation, window resize). */
const keepFitted = (chart) => {
  let lastSize = '';
  new ResizeObserver(([entry]) => {
    const { width, height } = entry.contentRect;
    const size = `${Math.round(width)}×${Math.round(height)}`;
    if (width === 0 || height === 0 || size === lastSize) return;
    lastSize = size;
    chart.resize();
  }).observe(chart.container);
};

/** Writes each figure into its [data-stat] elements. With `animate`, a figure that changes fades in. */
const fillStats = (stats, { animate = false } = {}) => {
  for (const [key, text] of Object.entries(stats)) {
    document.querySelectorAll(`[data-stat="${key}"]`).forEach((element) => {
      if (element.textContent === text) return;
      element.textContent = text;
      if (animate && !prefersReducedMotion()) {
        element.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 450, easing: 'ease-out' });
      }
    });
  }
};

const percentChange = (to, from) => format.percent((100 * to) / from - 100);
const share = (part, whole) => format.percent((100 * part) / whole);
const highest = (list, value) => list.reduce((a, b) => (value(b) > value(a) ? b : a));
const lowest = (list, value) => list.reduce((a, b) => (value(b) < value(a) ? b : a));

/* ---------- The figures in the story text, one function per row ---------- */

/** Row 1, the trend: the latest year, the change since the first, the pandemic low and the recovery. */
const trendFigures = (trend, { field }) => {
  const value = (row) => row[field];
  const [first, last] = [trend[0], trend.at(-1)];
  const low = lowest(trend, value);
  const back = trend.find((row) => row.year > low.year && value(row) >= value(first));
  const perVisitor = (row) => row.revenueReal / row.visitors;
  return {
    trendFirstYear: String(first.year),
    trendLastYear: String(last.year),
    trendTotal: field === 'visitors' ? format.count(last.visitors) : format.euros(last.revenueReal),
    trendChange: percentChange(value(last), value(first)),
    trendLow: share(value(low), value(first)),
    trendLowYear: String(low.year),
    trendBack: String(back?.year ?? '—'),
    trendPerVisitor: percentChange(perVisitor(last), perVisitor(first)),
  };
};

/** Row 2, the beeswarm, for the year on the slider: the share of the lens measure taken by premieres
    from the last three years, how many long runners (premiered at least ten years earlier) were on
    stage, and how many of them, and of recent premieres, were for young audiences (under 21). */
const swarmFigures = (onStage, year, { field }) => {
  const youngShare = (list) => (list.length
    ? share(list.filter((d) => d.audienceStep >= 1 && d.audienceStep <= 4).length, list.length)
    : 'none');
  const total = (list) => list.reduce((sum, d) => sum + d.season[field], 0);
  const longRunners = onStage.filter((d) => d.premiere.getFullYear() <= year - 10);
  const recent = onStage.filter((d) => d.premiere.getFullYear() >= year - 2);
  return {
    swarmYear: String(year),
    swarmCount: format.count(onStage.length),
    swarmOld: format.count(longRunners.length),
    swarmOldYoung: youngShare(longRunners),
    swarmNewYoung: youngShare(recent),
    swarmRecent: `${year - 2}–${year}`,
    swarmRecentShare: share(total(recent), total(onStage)),
  };
};

/** Row 3, the top production of each year: the biggest of them all. */
const topFigures = (best, { field, amount }) => {
  const record = highest(best, (row) => row.top[0][field]);
  const [champion] = record.top;
  return {
    topMaxTitle: champion.title,
    topMaxTheatre: champion.theatres.join(', '),
    topMaxValue: amount(champion[field]),
    topMaxYear: String(record.year),
  };
};

/** Row 4, the top three against the rest: their largest share, and their share in the latest year. */
const shareFigures = (shares) => {
  const peak = highest(shares, (row) => row.topShare);
  const latest = shares.at(-1);
  return {
    shareMax: `${peak.topShare.toFixed(1)}%`,
    shareMaxYear: String(peak.year),
    shareLatestYear: String(latest.year),
    shareLatest: `${latest.topShare.toFixed(1)}%`,
    shareLatestOthers: format.count(latest.otherCount),
  };
};

/** Row 5, the audience mix: the share taken by shows for adults and for children, first and last year. */
const mixFigures = (mix) => {
  const [first, last] = [mix[0], mix.at(-1)];
  const [adults, children] = [AUDIENCE_ORDER.at(-1), AUDIENCE_ORDER[1]];
  const groupShare = (row, group) => share(row.byGroup.get(group), row.total);
  return {
    mixFirstYear: String(first.year),
    mixLastYear: String(last.year),
    mixAdultsFirst: groupShare(first, adults),
    mixAdultsLast: groupShare(last, adults),
    mixChildrenFirst: groupShare(first, children),
    mixChildrenLast: groupShare(last, children),
  };
};

/** Row 5 again: how many productions played in the first and last year. The same in both lenses. */
const countFigures = (count) => {
  const [first, last] = [count[0], count.at(-1)];
  return {
    countFirst: format.count(first.total),
    countLast: format.count(last.total),
    countFirstYear: String(first.year),
    countLastYear: String(last.year),
    countChange: `${percentChange(last.total, first.total)} more`,
  };
};

/** Every figure in the story text that depends on the lens, for one lens. */
const figuresFor = (lens, { trend, best, share: shares, mix }) => {
  const measure = MEASURES[lens];
  return {
    ...trendFigures(trend, measure),
    ...topFigures(best[lens], measure),
    ...shareFigures(shares[lens]),
    ...mixFigures(mix[lens]),
  };
};

/* ---------- The lens ---------- */

const lensInputs = [...document.querySelectorAll('input[name="lens"]')];
const lensFromHash = () => (Object.hasOwn(MEASURES, location.hash.slice(1)) ? location.hash.slice(1) : 'visitors');

// The story starts in the visitors lens, unless the link names one (…#revenue).
let lens = lensFromHash();
let story = null; // set once the data has loaded: { figures, charts, refreshSwarm }

// Story text blocks and chart captions each crossfade on their own in a lens switch (see the
// view-transition rules in the "Lens switch" section of style.css).
document.querySelectorAll('.about, .story__text, .chart figcaption').forEach((element, i) => {
  element.style.viewTransitionName = `lens-text-${i}`;
});

/** Swaps the text, figures and charts to the current lens. */
const applyLens = ({ animate }) => {
  root.dataset.lens = lens;
  if (!story) return;
  fillStats(story.figures[lens], { animate });
  story.refreshSwarm({ animate });
  story.charts.forEach((chart) => chart.update({ lens }));
};

/** Switches lens. The charts and figures follow once the data is in. */
const setLens = (next) => {
  if (next === lens) return;
  lens = next;
  picker.show(lens);
  history.replaceState(null, '', `${location.pathname}${location.search}#${lens}`);
  lensStatus.textContent = `Showing ${MEASURES[lens].name}. The text and charts have been updated.`;
  if (document.startViewTransition && !prefersReducedMotion()) {
    // The browser crossfades each text block from the old lens to the new one; the D3 charts start
    // their own transitions inside the update and play live.
    document.startViewTransition(() => applyLens({ animate: false }));
  } else {
    // Without view transitions, newly shown text and changed figures fade in instead
    // (see .lens-switched in style.css).
    root.classList.add('lens-switched');
    applyLens({ animate: true });
  }
};

const picker = new LensSwitch(document.querySelector('.lens-picker__track'), { onPick: setLens });
picker.show(lens);
applyLens({ animate: false });
lensInputs.forEach((input) => input.addEventListener('change', () => setLens(input.value)));
window.addEventListener('hashchange', () => setLens(lensFromHash()));

/* ---------- Loading and drawing ---------- */

/** Draws the five charts in the current lens and wires up the beeswarm's year slider. */
const drawCharts = ({ trend, items, best, share: shares, mix }) => {
  const at = (selector) => document.querySelector(selector);

  // The beeswarm is updated in place by the year slider as well as the lens.
  const yearInput = at('#swarm-year');
  const yearOutput = at('#swarm-year-output');
  const swarm = new SwarmChart(at('#chart-swarm'), tooltip, items, {
    year: Number(yearInput.value),
    lens,
    minVisitors: SWARM_MIN_VISITORS,
  });

  const charts = [
    new TrendChart(at('#chart-trend'), tooltip, trend, { lens }),
    swarm,
    topProductionChart(at('#chart-top'), tooltip, best, lens),
    topThreeShareChart(at('#chart-share'), tooltip, shares, lens),
    audienceMixChart(at('#chart-mix'), tooltip, mix, AUDIENCE_ORDER, lens),
  ];
  charts.forEach(keepFitted);

  /** Writes the slider's year and that year's figures into the page. */
  const refreshSwarm = ({ animate = false } = {}) => {
    const year = Number(yearInput.value);
    const onStage = swarm.onStage(year);
    yearOutput.textContent = year;
    yearInput.setAttribute('aria-valuetext', `${year}, ${format.count(onStage.length)} shows`);
    fillStats(swarmFigures(onStage, year, MEASURES[lens]), { animate });
  };
  yearInput.addEventListener('input', () => {
    refreshSwarm({ animate: true }); // the year's figures in the text fade in as they change
    swarm.update({ year: Number(yearInput.value) });
  });

  return { charts, refreshSwarm };
};

const main = async () => {
  // The tooltip is fixed to the window, so it would drift off its mark as the page scrolls.
  window.addEventListener('scroll', () => tooltip.hide(), { passive: true });

  try {
    const data = await loadRepertoire();
    // Runs a data function once for each lens, with that lens's field: { visitors: …, revenue: … }.
    const byLens = (make) => Object.fromEntries(Object.entries(MEASURES).map(([name, { field }]) => [name, make(field)]));
    const shaped = {
      trend: yearlyTotals(data),
      items: productionTotals(data),
      best: byLens((field) => topProductions(data, field, 1)),
      share: byLens((field) => topProductions(data, field)),
      mix: byLens((field) => audienceMix(data, field)),
    };

    // Figures that are the same in both lenses are written once.
    fillStats({
      swarmMin: format.count(SWARM_MIN_VISITORS),
      productions: format.count(data.productions.length),
      ...countFigures(audienceMix(data, 'productions')),
    });

    const figures = Object.fromEntries(Object.keys(MEASURES).map((name) => [name, figuresFor(name, shaped)]));
    story = { figures, ...drawCharts(shaped) };
    fillStats(figures[lens]);
    story.refreshSwarm();
    status.hidden = true;
  } catch (error) {
    status.textContent = `The data could not be loaded. ${error.message}`;
    console.error(error);
  }
};

main();
