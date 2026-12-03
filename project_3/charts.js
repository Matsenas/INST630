// The five D3 charts. Each is a LiveChart: it draws once and then updates in place. resize() refits
// it to its container, update({ lens }) switches what it shows, and every change is a D3 transition.
// MEASURES says what each lens measures, so every chart reads the same field, labels and formats.
// Colours come from CSS classes (style.css), so the palette, and its shift between the visitors
// and revenue lenses, lives in the stylesheet.
import * as d3 from 'https://cdn.jsdelivr.net/npm/d3@7.9.0/+esm';

export const format = {
  count: d3.format(','),
  euros: (value) => `€${d3.format('.3~s')(value)}`,
  percent: (value) => `${Math.round(value)}%`,
};

/** What each lens measures. `field` is the column in the data (revenue is always the
    inflation-adjusted figure); `name` is how the story text calls it, `label` how chart
    descriptions do. `format` writes a bare value, `amount` a value with its unit. */
export const MEASURES = {
  visitors: {
    field: 'visitors',
    title: 'Visitors',
    name: 'visitors',
    label: 'visitors',
    format: format.count,
    amount: (v) => `${format.count(v)} visitors`,
    axisFormat: d3.format('.2~s'),
  },
  revenue: {
    field: 'revenueReal',
    title: 'Revenue',
    name: 'ticket revenue',
    label: 'ticket revenue (2025 €)',
    format: format.euros,
    amount: format.euros,
    axisFormat: (v) => `€${d3.format('.2~s')(v)}`,
  },
};

export const prefersReducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/* ---------- shared pieces ---------- */

export class Tooltip {
  constructor(element) {
    this.element = element;
  }

  /** rows: [[label, value], …]; position follows the pointer, kept inside the viewport. */
  show(event, title, rows) {
    const heading = document.createElement('p');
    heading.className = 'tooltip__title';
    heading.textContent = title;
    const list = document.createElement('dl');
    for (const [label, value] of rows) {
      const term = document.createElement('dt');
      term.textContent = label;
      const detail = document.createElement('dd');
      detail.textContent = value;
      list.append(term, detail);
    }
    this.element.replaceChildren(heading, list);
    this.element.hidden = false;

    // Beside the pointer where there is room (right, then left). On a narrow screen neither side
    // fits, so it goes above the finger (or below, near the top of the screen), clear of the mark.
    const { offsetWidth: w, offsetHeight: h } = this.element;
    const { clientX: x, clientY: y } = event;
    const { innerWidth: screenW, innerHeight: screenH } = window;
    const gap = 14;
    const clamp = (value, max) => Math.min(Math.max(8, value), max);
    let left;
    let top;
    if (x + gap + w <= screenW - 8 || x - gap - w >= 8) {
      left = x + gap + w <= screenW - 8 ? x + gap : x - gap - w;
      top = clamp(y - h / 2, screenH - h - 8);
    } else {
      const lift = 36; // clears a fingertip
      left = clamp(x - w / 2, screenW - w - 8);
      top = y - lift - h >= 8 ? y - lift - h : clamp(y + lift, screenH - h - 8);
    }
    this.element.style.translate = `${left}px ${top}px`;
  }

  hide() {
    this.element.hidden = true;
  }
}

const styleAxis = (selection) => {
  selection.select('.domain').remove();
  selection.selectAll('.tick line').remove();
  selection.attr('class', 'axis');
};

/** Shortens an SVG <text> with an ellipsis until it fits maxWidth. */
const fitText = (textNode, maxWidth) => {
  const full = textNode.textContent;
  if (textNode.getComputedTextLength() <= maxWidth) return;
  let length = full.length;
  while (length > 1 && textNode.getComputedTextLength() > maxWidth) {
    length -= 1;
    textNode.textContent = `${full.slice(0, length).trimEnd()}…`;
  }
};

const HOLD_MS = 350; // a finger held this long without moving starts sliding the pick
const TAP_SLOP = 10; // px a finger may drift and still count as a tap or a hold

/** What every chart has in common: it lives in a container, draws into this.svg, keeps what it
    shows in this.state ({ lens, … }), and redraws with render() whenever the size or state changes.
    A subclass builds its SVG in its constructor and supplies render(), hover() and unhover(), and
    hands its hover targets to listen(). */
class LiveChart {
  static DURATION = 650;

  constructor(container, tooltip, state) {
    this.container = container;
    this.tooltip = tooltip;
    this.state = state;
    this.drawn = false;
    this.touch = null; // the finger on this chart, from touchDown() until it lifts

    // A tap or click anywhere else clears this chart's pick. It listens in the capture phase, so it
    // runs before another chart opens its own details in the shared tooltip.
    document.addEventListener('pointerdown', (event) => {
      if (!container.contains(event.target)) this.unhover();
    }, true);
    window.addEventListener('pointerup', () => this.endTouch());
    window.addEventListener('pointercancel', () => this.endTouch());
    // While a held finger slides, it moves the pick instead of scrolling the page, and a long press
    // never opens the browser's own menu.
    container.addEventListener('touchmove', (event) => {
      if (this.touch?.sliding) event.preventDefault();
    }, { passive: false });
    container.addEventListener('contextmenu', (event) => {
      if (this.touch) event.preventDefault();
    });
  }

  /** Shows details for the marks in `selection`, calling hover(event, datum):
      - mouse and pen: on hover, cleared when the pointer leaves;
      - finger: on tap, kept until a tap elsewhere or a scroll; or press and hold, then slide
        to move the pick across the chart. */
  listen(selection, hover) {
    selection
      .on('pointerdown', (event, d) => {
        if (event.pointerType === 'touch') this.touchDown(event, d, hover);
        else hover(event, d);
      })
      .on('pointermove', (event, d) => {
        if (event.pointerType === 'touch') this.touchMove(event, d, hover);
        else hover(event, d);
      })
      .on('pointerup', (event, d) => {
        const { touch } = this;
        if (event.pointerType !== 'touch' || !touch || touch.sliding || touch.moved) return;
        this.unhover(); // a tap: pick what is under the finger
        hover(event, d);
      })
      .on('pointerleave', (event) => {
        if (event.pointerType !== 'touch') this.unhover();
      });
  }

  /** A finger lands. Nothing is picked yet: lifting it soon is a tap, moving it is a scroll, and
      holding it still starts sliding. */
  touchDown(event, d, hover) {
    const target = event.currentTarget;
    const touch = { id: event.pointerId, startX: event.clientX, startY: event.clientY, x: event.clientX, y: event.clientY };
    touch.timer = setTimeout(() => {
      touch.sliding = true;
      // A touch sticks to the element it landed on; let go of it so later moves reach the mark
      // (a bar row, say) under the finger.
      if (target.hasPointerCapture?.(touch.id)) target.releasePointerCapture(touch.id);
      this.unhover();
      hover({ clientX: touch.x, clientY: touch.y, currentTarget: target }, d);
    }, HOLD_MS);
    this.touch = touch;
  }

  touchMove(event, d, hover) {
    const { touch } = this;
    if (!touch || event.pointerId !== touch.id) return;
    if (touch.sliding) {
      hover(event, d);
      return;
    }
    Object.assign(touch, { x: event.clientX, y: event.clientY });
    if (Math.hypot(touch.x - touch.startX, touch.y - touch.startY) > TAP_SLOP) {
      touch.moved = true; // a scroll, not a tap or a hold
      clearTimeout(touch.timer);
    }
  }

  endTouch() {
    if (!this.touch) return;
    clearTimeout(this.touch.timer);
    this.touch = null;
  }

  /** Refits the chart to its container (called by a ResizeObserver in script.js). */
  resize() {
    const { width, height } = this.container.getBoundingClientRect();
    if (!width || !height) return;
    Object.assign(this, { width, height });
    this.fit();
    this.render();
  }

  /** Sizes the SVG to this.width × this.height. A chart that also rebuilds scales overrides it. */
  fit() {
    const { width, height } = this;
    this.svg.attr('width', width).attr('height', height).attr('viewBox', `0 0 ${width} ${height}`);
  }

  /** Changes what the chart shows, e.g. update({ lens: 'revenue' }), and animates to it. */
  update(changes) {
    Object.assign(this.state, changes);
    this.unhover();
    this.render();
  }

  /** The D3 transition for one render. The first draw, and every draw under reduced motion, is instant. */
  transition(name) {
    const duration = this.drawn && !prefersReducedMotion() ? LiveChart.DURATION : 0;
    this.drawn = true;
    return this.svg.transition(name).duration(duration).ease(d3.easeCubicInOut);
  }

  /** A group that shows only what lies inside `rect` (size it in render()). When an axis animates
      from one lens's scale to the other, D3 slides each new tick in from where its value sat on the
      old scale, often far outside the chart; inside this group the ticks stay within the axis strip. */
  clippedGroup() {
    LiveChart.clipCount = (LiveChart.clipCount ?? 0) + 1;
    const id = `chart-clip-${LiveChart.clipCount}`;
    const rect = this.svg.append('clipPath').attr('id', id).append('rect');
    const group = this.svg.append('g').attr('clip-path', `url(#${id})`);
    return { group, rect };
  }
}

/* ---------- 1. Visitors or revenue per year ---------- */

/** A column from the baseline up to `top`, its top (data) end rounded by r. The path commands stay
    the same at every height, so D3 can animate a column between two lenses. */
const columnPath = (x0, width, base, top, r) => {
  const rr = Math.max(0, Math.min(r, width / 2, base - top));
  return `M${x0},${base}V${top + rr}Q${x0},${top} ${x0 + rr},${top}H${x0 + width - rr}` +
    `Q${x0 + width},${top} ${x0 + width},${top + rr}V${base}Z`;
};

/** One column per year of the lens's measure, with the pandemic years shaded. Switching lens
    rescales the axis and grows or shrinks every column in one transition. */
export class TrendChart extends LiveChart {
  constructor(container, tooltip, rows, { lens = 'visitors' } = {}) {
    super(container, tooltip, { lens });
    this.rows = rows;

    this.svg = d3.select(container).append('svg').attr('role', 'img');
    this.band = this.svg.append('g').attr('class', 'band');
    this.band.append('rect');
    this.band.append('text').attr('text-anchor', 'middle').text('Pandemic');
    this.grid = this.svg.append('g').attr('class', 'grid');
    const yAxisArea = this.clippedGroup();
    this.yAxisClip = yAxisArea.rect;
    this.yAxis = yAxisArea.group.append('g');
    this.xAxis = this.svg.append('g');
    this.title = this.svg.append('text').attr('class', 'axis-title').attr('x', 0).attr('y', 12);
    this.columns = this.svg.append('g').attr('class', 'trend-columns');
    this.endLabel = this.svg.append('text').attr('class', 'annotation').attr('text-anchor', 'end');
    this.hitArea = this.svg.append('rect').attr('class', 'hit-area');
    this.listen(this.hitArea, (event) => this.hover(event));
  }

  render() {
    if (!this.width) return;
    const { width, height, rows } = this;
    const measure = MEASURES[this.state.lens];
    const value = (d) => d[measure.field];
    const [first, last] = [rows[0], rows.at(-1)];
    const low = d3.least(rows, value);
    const t = this.transition('trend');

    const narrow = width < 480;
    const margin = { top: 34, right: narrow ? 4 : 12, bottom: 28, left: 44 };
    const x = d3.scaleBand().domain(rows.map((r) => r.year))
      .range([margin.left, width - margin.right]).paddingInner(0.3).paddingOuter(0.15);
    const y = d3.scaleLinear().domain([0, d3.max(rows, value)]).nice().range([height - margin.bottom, margin.top]);
    const ticks = y.ticks(5);
    const base = y(0);
    Object.assign(this, { x, margin });

    this.svg.attr('aria-label',
      `Bar chart of ${measure.label} per year from ${first.year} to ${last.year}: ${measure.format(value(first))} in ${first.year}, ` +
      `a low of ${measure.format(value(low))} in ${low.year} during the pandemic, and ${measure.format(value(last))} in ${last.year}.`);

    // The shading runs from the gap before 2020 to the gap after 2023.
    const gap = (x.step() * x.paddingInner()) / 2;
    const bandLeft = x(2020) - gap;
    const bandRight = x(2023) + x.bandwidth() + gap;
    this.band.select('rect')
      .attr('x', bandLeft).attr('width', bandRight - bandLeft)
      .attr('y', margin.top).attr('height', base - margin.top);
    this.band.select('text').attr('x', (bandLeft + bandRight) / 2).attr('y', margin.top - 6);

    // Gridlines are joined by position, so on a switch each one glides to its new height.
    this.grid.selectAll('line')
      .data(ticks)
      .join((enter) => enter.append('line').attr('y1', y).attr('y2', y).style('opacity', 0))
      .classed('grid__baseline', (d) => d === 0)
      .attr('x1', margin.left).attr('x2', width - margin.right)
      .transition(t)
      .attr('y1', y).attr('y2', y)
      .style('opacity', 1);

    // The y-axis labels may use the page margin on the left, but never leave the plot's height.
    this.yAxisClip
      .attr('x', -margin.left).attr('width', 2 * margin.left)
      .attr('y', margin.top - 10).attr('height', base - margin.top + 20);
    this.yAxis.attr('transform', `translate(${margin.left - 8},0)`)
      .transition(t)
      .call(d3.axisLeft(y).tickValues(ticks).tickFormat(measure.axisFormat));
    this.yAxis.call(styleAxis);

    // Every year under its column; on a phone, every other year.
    const years = rows.map((r) => r.year).filter((year, i) => !narrow || i % 2 === 0);
    this.xAxis.attr('transform', `translate(0,${base + 8})`)
      .call(d3.axisBottom(x).tickValues(years).tickFormat(d3.format('d')))
      .call(styleAxis);

    this.title.text(measure.title);

    // Columns are keyed by year, so a lens switch grows or shrinks each one in place.
    this.columns.selectAll('path')
      .data(rows, (d) => d.year)
      .join((enter) => enter.append('path').attr('class', 'bar trend-column')
        .attr('d', (d) => columnPath(x(d.year), x.bandwidth(), base, base, 4)))
      .transition(t)
      .attr('d', (d) => columnPath(x(d.year), x.bandwidth(), base, y(value(d)), 4));

    // The latest figure above the last column, lined up with its right edge so it stays in the panel.
    this.endLabel.text(measure.format(value(last)))
      .transition(t)
      .attr('x', x(last.year) + x.bandwidth()).attr('y', y(value(last)) - 8);

    this.hitArea
      .attr('x', margin.left).attr('width', width - margin.left - margin.right)
      .attr('y', margin.top).attr('height', base - margin.top);
  }

  /** The column nearest the pointer keeps its colour, the others step back, and the tooltip gives
      that year's figures in both lenses. */
  hover(event) {
    const { x, rows } = this;
    const [px] = d3.pointer(event);
    const row = d3.least(rows, (r) => Math.abs(x(r.year) + x.bandwidth() / 2 - px));
    this.columns.classed('has-hover', true)
      .selectAll('path').classed('is-hovered', (d) => d.year === row.year);
    this.tooltip.show(event, String(row.year), [
      ['Visitors', format.count(row.visitors)],
      ['Revenue, adjusted', format.euros(row.revenueReal)],
      ['Revenue, reported', format.euros(row.revenue)],
    ]);
  }

  unhover() {
    this.columns.classed('has-hover', false).selectAll('path').classed('is-hovered', false);
    this.tooltip.hide();
  }
}

/* ---------- 2. Beeswarm of productions by premiere date ---------- */

const SWARM_START = new Date(2000, 0, 1);
const SWARM_END = new Date(2026, 0, 1);

/** Exact beeswarm: every bubble keeps its x and takes the free y closest to the centre line
    (y = 0). Larger bubbles are placed first so they sit near the middle. */
const dodge = (nodes, padding = 0.6) => {
  const sorted = [...nodes].sort((a, b) => b.r - a.r);
  const maxR = sorted[0]?.r ?? 0;
  const bucketWidth = 2 * maxR + padding;
  const buckets = new Map();

  for (const node of sorted) {
    const bucket = Math.floor(node.x / bucketWidth);
    const near = [bucket - 1, bucket, bucket + 1]
      .flatMap((b) => buckets.get(b) ?? [])
      .filter((m) => Math.abs(m.x - node.x) < node.r + m.r + padding);

    const candidates = [0];
    for (const m of near) {
      const distance = node.r + m.r + padding;
      const dy = Math.sqrt(distance ** 2 - (m.x - node.x) ** 2);
      candidates.push(m.y + dy, m.y - dy);
    }
    candidates.sort((a, b) => Math.abs(a) - Math.abs(b));
    node.y = candidates.find((y) => near.every((m) =>
      (m.x - node.x) ** 2 + (m.y - y) ** 2 >= (node.r + m.r + padding) ** 2 - 1e-6));

    if (!buckets.has(bucket)) buckets.set(bucket, []);
    buckets.get(bucket).push(node);
  }
  return sorted;
};

/** Beeswarm of the productions on stage in one year, drawn once and then updated in place.
    Changing the year, the lens or the container size moves every bubble with a D3 transition;
    a new change mid-way picks up from wherever the bubbles are at that moment. */
export class SwarmChart extends LiveChart {
  static LABEL_COUNT = 2;

  constructor(container, tooltip, items, { year, lens = 'visitors', minVisitors = 1000 } = {}) {
    const years = d3.sort(new Set(items.flatMap((d) => [...d.byYear.keys()])));
    super(container, tooltip, { year: year ?? years.at(-1), lens });
    this.items = items;
    this.years = years;
    this.minVisitors = minVisitors;
    this.layouts = new Map(); // one finished layout of every year per lens, cleared on resize
    this.nodes = [];

    this.svg = d3.select(container).append('svg')
      .attr('role', 'img')
      .attr('preserveAspectRatio', 'xMidYMid meet');
    this.future = this.svg.append('g').attr('class', 'band swarm-future');
    this.future.append('rect');
    this.future.append('text').attr('text-anchor', 'middle').text('Not yet premiered');
    this.axis = this.svg.append('g');
    this.dots = this.svg.append('g');
    this.labels = this.svg.append('g');
    this.highlight = this.svg.append('circle').attr('class', 'dot-highlight').style('display', 'none');

    this.listen(this.svg, (event) => this.hover(event));
  }

  /** Productions that drew at least `minVisitors` in the given year, with that season's figures. */
  onStage(year) {
    return this.items
      .filter((d) => (d.byYear.get(year)?.visitors ?? 0) >= this.minVisitors)
      .map((d) => ({ ...d, season: d.byYear.get(year) }));
  }

  /** Lays out every year for one lens on a shared radius scale, so a bubble's size means the
      same in every year, and shrinks that scale until the most crowded year fits the height. */
  layoutsFor(lens) {
    if (this.layouts.has(lens)) return this.layouts.get(lens);
    const { field } = MEASURES[lens];
    const value = (season) => season[field];
    const { x, innerHeight, centre } = this;
    const byYear = new Map(this.years.map((year) => [year, this.onStage(year)]));
    const all = [...byYear.values()].flat();

    // Starting guess: bubbles of the densest premiere-year column fill most of its area.
    const columnWidth = x(new Date(2001, 0, 1)) - x(SWARM_START);
    const densest = d3.max(byYear.values(), (list) =>
      d3.max(d3.rollup(list, (v) => d3.sum(v, (d) => value(d.season)),
        (d) => Math.max(SWARM_START.getFullYear(), d.premiere.getFullYear())).values()));
    const maxValue = d3.max(all, (d) => value(d.season));
    const r = d3.scaleSqrt().domain([0, maxValue])
      .range([0, Math.sqrt((0.8 * columnWidth * innerHeight * maxValue) / (Math.PI * densest))]);

    let laidOut;
    for (let attempt = 0; attempt < 6; attempt += 1) {
      laidOut = new Map([...byYear].map(([year, list]) => [year, dodge(list.map((d) => ({
        ...d, value: value(d.season), x: x(d.premiere), r: Math.max(1.2, r(value(d.season))),
      })))]));
      const spread = 2 * d3.max([...laidOut.values()].flat(), (n) => Math.abs(n.y) + n.r);
      if (spread <= innerHeight) break;
      r.range([0, r.range()[1] * Math.sqrt(innerHeight / spread) * 0.97]);
    }
    laidOut.forEach((nodes) => nodes.forEach((n) => { n.y += centre; }));

    // If the swarm still spills over on a very short plot, widen the viewBox to keep it visible.
    const flat = [...laidOut.values()].flat();
    const top = Math.min(this.margin.top, d3.min(flat, (n) => n.y - n.r) - 4);
    const axisY = Math.max(this.height - this.margin.bottom, d3.max(flat, (n) => n.y + n.r) + 6);
    const layout = { byYear: laidOut, top, axisY, bottom: axisY + this.margin.bottom - 6 };
    this.layouts.set(lens, layout);
    return layout;
  }

  /** Rebuilds the scale for the new size; render() then glides the bubbles to their new places.
      The viewBox is left to render(), which fits it to the swarm. */
  fit() {
    const { width, height } = this;
    this.margin = { top: 16, right: 14, bottom: 30, left: 14 };
    // Never let the height reach zero or below: bubble sizes are a square root of it.
    this.innerHeight = Math.max(40, height - this.margin.top - this.margin.bottom);
    this.centre = this.margin.top + this.innerHeight / 2;
    this.x = d3.scaleTime().domain([SWARM_START, SWARM_END])
      .range([this.margin.left, width - this.margin.right]).clamp(true);
    this.layouts.clear();
    this.svg.attr('width', width).attr('height', height);
  }

  render() {
    if (!this.x) return;
    const { year, lens } = this.state;
    const { width, x } = this;
    const layout = this.layoutsFor(lens);
    const nodes = layout.byYear.get(year) ?? [];
    this.nodes = nodes;
    this.delaunay = d3.Delaunay.from(nodes, (n) => n.x, (n) => n.y);

    const t = this.transition('swarm');

    this.svg
      .attr('aria-label',
        `Beeswarm of the ${format.count(nodes.length)} productions that drew at least ${format.count(this.minVisitors)} ` +
        `visitors in ${year}, placed by premiere date from 2000 to ${year} and sized by that year's ` +
        `${MEASURES[lens].label}. Colour shows audience age, from amber for toddlers through red, ` +
        'magenta and violet to blue for adults.')
      .transition(t)
      .attr('viewBox', `0 ${layout.top} ${width} ${layout.bottom - layout.top}`);

    // Shade the premiere dates that lie after the chosen year.
    const futureX = x(new Date(year + 1, 0, 1));
    const futureWidth = Math.max(0, width - this.margin.right - futureX);
    this.future.select('rect').transition(t)
      .attr('x', futureX).attr('width', futureWidth)
      .attr('y', layout.top + 4).attr('height', layout.axisY - layout.top - 10);
    this.future.select('text').transition(t)
      .attr('x', futureX + futureWidth / 2).attr('y', layout.top + 18)
      .style('opacity', futureWidth > 110 ? 1 : 0);

    this.axis.attr('transform', `translate(0,${layout.axisY})`)
      .call(d3.axisBottom(x)
        .ticks(d3.timeYear.every(width < 520 ? 5 : 2))
        .tickFormat((d) => (d.getFullYear() === SWARM_START.getFullYear() ? `≤${d.getFullYear()}` : d.getFullYear())))
      .call(styleAxis);

    // Bubbles: keyed by production, so the same show moves rather than being redrawn.
    this.dots.selectAll('circle')
      .data(nodes, (d) => d.id)
      .join(
        (enter) => enter.append('circle')
          .attr('cx', (d) => d.x).attr('cy', (d) => d.y).attr('r', 0),
        (update) => update,
        // A bubble re-joining mid-exit is matched again, and its new transition cancels the removal.
        (exit) => exit.call((leaving) => leaving.transition(t).attr('r', 0).remove()),
      )
      .attr('class', (d) => `dot audience-${d.audienceStep}`)
      .order() // larger bubbles first, so smaller ones stay on top and reachable
      .transition(t)
      .attr('cx', (d) => d.x)
      .attr('cy', (d) => d.y)
      .attr('r', (d) => d.r);

    this.renderLabels(nodes, t);
  }

  /** Names the largest bubbles; a label that would collide with an earlier one fades out. */
  renderLabels(nodes, t) {
    const labelled = d3.sort(nodes, (d) => -d.value).slice(0, SwarmChart.LABEL_COUNT);
    const texts = this.labels.selectAll('text')
      .data(labelled, (d) => d.id)
      .join(
        (enter) => enter.append('text').attr('class', 'annotation').style('opacity', 0)
          .attr('x', (d) => d.x).attr('y', (d) => d.y - d.r - 6),
        (update) => update,
        (exit) => exit.call((leaving) => leaving.transition(t).style('opacity', 0).remove()),
      )
      .text((d) => d.title);

    // Work out each label's box at its destination, so the check doesn't depend on the animation.
    const boxes = [];
    const { width } = this;
    texts.each(function place(d) {
      const w = this.getComputedTextLength();
      const left = Math.min(Math.max(d.x - w / 2, 2), width - w - 2);
      const box = { left, right: left + w, top: d.y - d.r - 18, bottom: d.y - d.r - 4 };
      const gap = 8;
      d.labelX = left;
      d.labelVisible = boxes.every((b) => box.left > b.right + gap || b.left > box.right + gap ||
        box.top > b.bottom + gap || b.top > box.bottom + gap);
      if (d.labelVisible) boxes.push(box);
    });
    texts.transition(t)
      .attr('x', (d) => d.labelX)
      .attr('y', (d) => d.y - d.r - 6)
      .style('opacity', (d) => (d.labelVisible ? 1 : 0));
  }

  hover(event) {
    const [px, py] = d3.pointer(event);
    const node = this.nodes[this.delaunay?.find(px, py)];
    if (!node || Math.hypot(node.x - px, node.y - py) > node.r + 8) {
      this.unhover();
      return;
    }
    const { year } = this.state;
    this.highlight.style('display', null).attr('cx', node.x).attr('cy', node.y).attr('r', node.r + 2);
    this.tooltip.show(event, node.title, [
      ['Theatre', node.theatres.join(', ')],
      ['Premiere', node.premiere.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })],
      ['Type', node.form],
      ['Genre', node.genre ?? '—'],
      ['Audience', node.audience],
      [`Visitors in ${year}`, format.count(node.season.visitors)],
      [`Revenue in ${year}, adjusted`, format.euros(node.season.revenueReal)],
      [`Performances in ${year}`, format.count(node.season.performances)],
      ['Seasons played', node.firstYear === node.lastYear
        ? String(node.firstYear)
        : `${node.seasonCount} (${node.firstYear}–${node.lastYear})`],
    ]);
  }

  unhover() {
    this.highlight.style('display', 'none');
    this.tooltip.hide();
  }
}

/* ---------- 3, 4 and 5. Bars of each year ---------- */

/** Rectangle with its right-hand (data) end rounded by r. */
const barPath = (x0, x1, y0, h, r) => {
  const rr = Math.min(r, h / 2, x1 - x0);
  return `M${x0},${y0}H${x1 - rr}Q${x1},${y0} ${x1},${y0 + rr}V${y0 + h - rr}Q${x1},${y0 + h} ${x1 - rr},${y0 + h}H${x0}Z`;
};

/** A bar segment: rounded at its end when it is the last one in the bar, square otherwise. Both
    shapes keep the same path commands as the size changes, so D3 can interpolate between them. */
const segmentPath = (x0, x1, y0, h, round) => (round ? barPath(x0, x1, y0, h, 4) : `M${x0},${y0}H${x1}V${y0 + h}H${x0}Z`);

/** One horizontal stacked bar per year, kept on screen and animated between lenses and sizes.
    Options:
    - `rowsFor(lens)` returns [{ year, total, parts: [{ key, name, value }] }], parts listed left to
      right; each segment gets the class `bar--{key}` and the right-most one a rounded end.
    - `describe(lens, rows)` returns the chart's text alternative.
    - `rowLabel(row)`, when given, writes a fixed label in a slot of its own above each bar.
    - `tooltipRows(row)` → { title, rows }, when given, opens the tooltip on hovering a row.
      Without it, hovering a segment names it and its value just above the bar instead. */
export class StackedBarChart extends LiveChart {
  constructor(container, tooltip, { lens = 'visitors', rowsFor, describe, rowLabel = null, tooltipRows = null }) {
    super(container, tooltip, { lens });
    Object.assign(this, { rowsFor, describe, rowLabel, tooltipRows });

    this.svg = d3.select(container).append('svg').attr('role', 'img');
    this.grid = this.svg.append('g').attr('class', 'grid');
    const axisArea = this.clippedGroup();
    this.axisClip = axisArea.rect;
    this.axis = axisArea.group.append('g');
    this.rowsLayer = this.svg.append('g');
  }

  render() {
    if (!this.width) return;
    const { width, height } = this;
    const { lens } = this.state;
    const { amount: formatValue, axisFormat } = MEASURES[lens];
    const rows = this.rowsFor(lens);
    const t = this.transition('bars');

    const margin = { top: 4, right: 16, bottom: 28, left: 44 };
    const y = d3.scaleBand().domain(rows.map((r) => r.year)).range([margin.top, height - margin.bottom]);
    const x = d3.scaleLinear().domain([0, d3.max(rows, (r) => r.total)]).nice().range([margin.left, width - margin.right]);
    const ticks = x.ticks(width < 480 ? 3 : 5);
    const row = y.step();
    const labelSize = Math.max(11, Math.min(13, row * 0.34));
    // A constant row label gets its own slot above the bar. Hover labels instead sit in the gap
    // above a bar (with a surface halo), so no row space is kept for them.
    const { rowLabel } = this;
    const barTop = rowLabel ? labelSize + 5 : row * 0.18;
    const barHeight = Math.max(4, rowLabel ? row - barTop - 6 : row * 0.64);
    const gap = 2;
    Object.assign(this, { x, margin, labelSize, barTop, formatValue });

    this.svg.attr('aria-label', this.describe(lens, rows));

    // Gridlines and axis follow the scale, so switching lens rescales them in step with the bars.
    this.grid.selectAll('line')
      .data(ticks, (d) => d)
      .join(
        (enter) => enter.append('line').attr('x1', x).attr('x2', x).style('opacity', 0),
        (update) => update,
        (exit) => exit.transition(t).style('opacity', 0).remove(),
      )
      .classed('grid__baseline', (d) => d === 0)
      .attr('y1', margin.top).attr('y2', height - margin.bottom)
      .transition(t)
      .attr('x1', x).attr('x2', x)
      .style('opacity', 1);

    // The x-axis labels may reach a little past either end of the plot, but no further.
    this.axisClip
      .attr('x', margin.left - 40).attr('width', width - margin.left - margin.right + 80)
      .attr('y', height - margin.bottom).attr('height', margin.bottom + 10);
    this.axis.attr('transform', `translate(0,${height - margin.bottom + 8})`)
      .transition(t)
      .call(d3.axisBottom(x).tickValues(ticks).tickFormat(axisFormat));
    this.axis.call(styleAxis);

    // Running offsets along the bar, with a 2px surface gap between neighbouring segments.
    const segments = (d) => {
      let start = 0;
      return d.parts.map((part, i) => {
        const x0 = x(start) + (i ? gap / 2 : 0);
        start += part.value;
        const x1 = x(start) - (i < d.parts.length - 1 ? gap / 2 : 0);
        return { ...part, year: d.year, total: d.total, x0, x1: Math.max(x0 + 1, x1), last: i === d.parts.length - 1 };
      });
    };

    const groups = this.rowsLayer.selectAll('g.bar-row')
      .data(rows, (d) => d.year)
      .join((enter) => {
        const g = enter.append('g').attr('class', 'bar-row');
        g.append('text').attr('class', 'axis-label').attr('text-anchor', 'end').attr('dy', '0.32em');
        g.append('g').attr('class', 'bar-row__segments');
        g.append('text').attr('class', 'bar-label bar-row__label');
        g.append('text').attr('class', 'bar-label bar-row__name');
        this.listen(g.append('rect').attr('class', 'hit-area'), (event, d) => this.hover(event, d));
        return g;
      })
      .attr('transform', (d) => `translate(0,${y(d.year)})`);

    groups.select('.axis-label')
      .attr('x', margin.left - 10).attr('y', barTop + barHeight / 2)
      .text((d) => d.year);

    groups.select('.bar-row__label')
      .attr('y', barTop - 4)
      .style('font-size', `${labelSize}px`);

    if (rowLabel) {
      // Indented a little from the baseline, so the name doesn't touch the axis line.
      const indent = 6;
      const maxWidth = width - margin.right - x(0) - indent;
      groups.select('.bar-row__name')
        .attr('x', x(0) + indent).attr('y', labelSize)
        .style('font-size', `${labelSize}px`)
        .each(function name(d) {
          const text = rowLabel(d);
          const changed = this.dataset.full !== undefined && this.dataset.full !== text;
          this.dataset.full = text;
          this.textContent = text;
          fitText(this, maxWidth);
          // A new name fades in while its bar moves.
          if (changed && t.duration()) this.animate([{ opacity: 0 }, { opacity: 1 }], { duration: t.duration(), easing: 'ease-out' });
        });
    }

    groups.select('.hit-area')
      .attr('x', margin.left - 40).attr('width', width - margin.left - margin.right + 40)
      .attr('height', row);

    groups.select('.bar-row__segments').selectAll('path')
      .data(segments, (s) => s.key)
      .join((enter) => enter.append('path').attr('d', (s) => segmentPath(x(0), x(0) + 1, barTop, barHeight, s.last)))
      .attr('class', (s) => `bar bar--${s.key}`)
      .transition(t)
      .attr('d', (s) => segmentPath(s.x0, s.x1, barTop, barHeight, s.last));
  }

  /** The segment under the pointer. Thin segments get a hit zone at least 16px wide, so the
      slivers at the end of a long bar can still be picked. */
  segmentAt(event, row) {
    const [px] = d3.pointer(event, this.rowsLayer.node());
    const list = d3.select(event.currentTarget.parentNode).selectAll('.bar-row__segments path').data();
    const zone = (s) => {
      const pad = Math.max(0, (16 - (s.x1 - s.x0)) / 2);
      return [s.x0 - pad, s.x1 + pad];
    };
    const hits = list.filter((s) => { const [a, b] = zone(s); return px >= a && px <= b; });
    if (hits.length) return d3.least(hits, (s) => Math.abs((s.x0 + s.x1) / 2 - px));
    return px > d3.max(list, (s) => s.x1) ? list.at(-1) : list[0] ?? row.parts[0];
  }

  hover(event, row) {
    const group = d3.select(event.currentTarget.parentNode);
    if (this.tooltipRows) {
      // The hovered row keeps its colour; the others step back (see .has-hover in style.css).
      this.rowsLayer.classed('has-hover', true);
      this.rowsLayer.selectAll('.bar-row').classed('is-hovered', false);
      group.classed('is-hovered', true);
      const { title, rows } = this.tooltipRows(row);
      this.tooltip.show(event, title, rows);
      return;
    }
    const segment = this.segmentAt(event, row);
    this.rowsLayer.selectAll('.bar-row').classed('has-focus', false);
    this.rowsLayer.selectAll('.bar-row__label').classed('is-visible', false);
    group.classed('has-focus', true);
    group.selectAll('.bar-row__segments path').classed('is-focused', (s) => s.key === segment.key);

    // Name and value above the bar, centred on the segment but kept inside the plot.
    const label = group.select('.bar-row__label').text(`${segment.name}: ${this.formatValue(segment.value)}`);
    const textWidth = label.node().getComputedTextLength();
    const centre = (segment.x0 + segment.x1) / 2;
    const left = Math.max(this.margin.left, Math.min(centre - textWidth / 2, this.width - this.margin.right - textWidth));
    label.attr('x', left).classed('is-visible', true);
  }

  unhover() {
    this.rowsLayer.classed('has-hover', false);
    this.rowsLayer.selectAll('.bar-row').classed('is-hovered has-focus', false);
    this.rowsLayer.selectAll('.bar-row__label').classed('is-visible', false);
    this.rowsLayer.selectAll('.bar-row__segments path').classed('is-focused', false);
    this.tooltip.hide();
  }
}

/* The three bar charts. Each takes `byLens`, the rows of its data function for each lens. */

const percentOf = (value, total) => `${((value / total) * 100).toFixed(1)}%`;

/** Chart 3: each year's top production on its own, named above its bar.
    byLens: topProductions(…, 1) rows for each lens. */
export const topProductionChart = (container, tooltip, byLens, lens) => new StackedBarChart(container, tooltip, {
  lens,
  rowsFor: (l) => byLens[l].map(({ year, top: [best] }) => ({
    year,
    total: best[MEASURES[l].field],
    best,
    parts: [{ key: 'rank-1', value: best[MEASURES[l].field], name: best.title }],
  })),
  rowLabel: ({ best }) => `${best.title} (${best.theatres.join(', ')})`,
  tooltipRows: ({ best }) => ({
    title: best.title,
    rows: [
      ['Theatre', best.theatres.join(', ')],
      ['Genre', best.genre ?? '—'],
      ['Visitors', format.count(best.visitors)],
      ['Revenue, adjusted', format.euros(best.revenueReal)],
      ['Revenue, reported', format.euros(best.revenue)],
      ['Performances', format.count(best.performances)],
    ],
  }),
  describe: (l, rows) => {
    const record = d3.greatest(rows, (r) => r.total);
    return `Bar chart of the production with the most ${MEASURES[l].label} in each year from ${rows[0].year} to ` +
      `${rows.at(-1).year}. The largest is ${record.best.title} in ${record.year} with ${MEASURES[l].amount(record.total)}.`;
  },
});

/** Chart 4: "others" from the baseline, then the year's 3rd, 2nd and 1st production at the end.
    byLens: topProductions() rows for each lens. */
export const topThreeShareChart = (container, tooltip, byLens, lens) => new StackedBarChart(container, tooltip, {
  lens,
  rowsFor: (l) => byLens[l].map((d) => ({
    year: d.year,
    total: d.total,
    parts: [
      { key: 'others', value: d.others, name: `Others (${format.count(d.otherCount)} productions)` },
      ...d.top.map((p, i) => ({ key: `rank-${i + 1}`, value: p[MEASURES[l].field], name: p.title })).reverse(),
    ],
  })),
  describe: (l, rows) => {
    const shares = byLens[l].map((d) => d.topShare);
    return `Stacked bar chart of ${MEASURES[l].label} per year from ${rows[0].year} to ${rows.at(-1).year}: ` +
      `all other productions, then the year's third, second and most successful production. The top three took ` +
      `between ${d3.min(shares).toFixed(1)}% and ${d3.max(shares).toFixed(1)}% of a year's ${MEASURES[l].label}.`;
  },
});

/** Chart 5: each year's visitors or revenue split by the audience age group the productions were
    made for, youngest at the baseline. byLens: audienceMix() rows for each lens. */
export const audienceMixChart = (container, tooltip, byLens, groups, lens) => new StackedBarChart(container, tooltip, {
  lens,
  rowsFor: (l) => byLens[l].map((d) => ({
    year: d.year,
    total: d.total,
    parts: groups.map((group, i) => ({ key: `audience-${i + 1}`, value: d.byGroup.get(group) ?? 0, name: group })),
  })),
  describe: (l) => {
    const rows = byLens[l];
    const [first, last] = [rows[0], rows.at(-1)];
    const adults = groups.at(-1);
    return `Stacked bar chart of ${MEASURES[l].label} per year from ${first.year} to ${last.year}, split by the ` +
      `audience age group each production was made for. Productions for ${adults.toLowerCase()} took ` +
      `${percentOf(first.byGroup.get(adults), first.total)} in ${first.year} and ` +
      `${percentOf(last.byGroup.get(adults), last.total)} in ${last.year}.`;
  },
});
