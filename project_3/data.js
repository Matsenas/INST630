// Loading and shaping the merged repertoire dataset (data/theatre-repertoire.json).
// Season-level figures already count co-productions once, so totals are plain sums.

export const loadRepertoire = async (url = 'data/theatre-repertoire.json') => {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Could not load ${url} (HTTP ${response.status})`);
  return response.json();
};

/** Audience groups from youngest to oldest; the beeswarm colours them warm (young) to cool (adult). */
export const AUDIENCE_ORDER = ['Toddlers (0–5)', 'Children (6–11)', 'Teens (12–16)', 'Young people (17–20)', 'Adults (21+)'];

const sum = (items, pick) => items.reduce((total, item) => total + pick(item), 0);

/** One row per year: visitors and revenue, plus both indexed to the first year = 100. */
export const yearlyTotals = ({ meta, productions }) => {
  const seasons = productions.flatMap(({ seasons }) => seasons);
  const rows = meta.years.map((year) => {
    const ofYear = seasons.filter((season) => season.year === year);
    return {
      year,
      visitors: sum(ofYear, (s) => s.visitors),
      revenue: sum(ofYear, (s) => s.revenue),
      revenueReal: sum(ofYear, (s) => s.revenueReal),
    };
  });
  const [base] = rows;
  return rows.map((row) => ({
    ...row,
    visitorsIndex: (row.visitors / base.visitors) * 100,
    revenueIndex: (row.revenueReal / base.revenueReal) * 100,
  }));
};

/** One item per production with its visitors summed over every season in the data, plus each
    season's own figures in `byYear` (year → { visitors, revenueReal, performances }). */
export const productionTotals = ({ productions }) =>
  productions.map(({ id, title, theatres, premiere, audience, form, genre, seasons }) => ({
    byYear: new Map(seasons.map(({ year, visitors, revenueReal, performances }) =>
      [year, { visitors, revenueReal, performances }])),
    id,
    title,
    theatres,
    audience,
    form,
    genre,
    premiere: new Date(`${premiere}T00:00:00`),
    audienceStep: AUDIENCE_ORDER.indexOf(audience) + 1,
    visitors: sum(seasons, (s) => s.visitors),
    revenueReal: sum(seasons, (s) => s.revenueReal),
    seasonCount: seasons.length,
    firstYear: seasons[0].year,
    lastYear: seasons.at(-1).year,
  }));

/** For each year, the `count` productions with the most visitors (or the most ticket revenue, with
    measure 'revenueReal'), and everything else summed as "others", all in that measure. */
export const topProductions = ({ meta, productions }, measure = 'visitors', count = 3) =>
  meta.years.map((year) => {
    const ofYear = productions.flatMap(({ title, theatres, seasons }) =>
      seasons.filter((s) => s.year === year)
        .map(({ visitors, revenue, revenueReal, performances }) => ({ title, theatres, visitors, revenue, revenueReal, performances })));
    const ranked = [...ofYear].sort((a, b) => b[measure] - a[measure]);
    const top = ranked.slice(0, count);
    const total = sum(ofYear, (s) => s[measure]);
    const topTotal = sum(top, (s) => s[measure]);
    return {
      year,
      total,
      top,
      others: total - topTotal,
      otherCount: ranked.length - top.length,
      topShare: (topTotal / total) * 100,
    };
  });

/** For each year, visitors (or, with measure 'revenueReal', ticket revenue in 2025 euros, or with
    'productions', the number of productions on stage) summed by the audience age group of each
    production, every group listed youngest first. */
export const audienceMix = ({ meta, productions }, measure = 'visitors') =>
  meta.years.map((year) => {
    const value = measure === 'productions' ? () => 1 : (season) => season[measure];
    const byGroup = new Map(AUDIENCE_ORDER.map((group) => [group, 0]));
    for (const { audience, seasons } of productions) {
      const season = seasons.find((s) => s.year === year);
      if (season) byGroup.set(audience, (byGroup.get(audience) ?? 0) + value(season));
    }
    return { year, byGroup, total: [...byGroup.values()].reduce((a, b) => a + b, 0) };
  });
