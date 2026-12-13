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
    const ofYear = productions.flatMap(({ title, theatres, genre, seasons }) =>
      seasons.filter((s) => s.year === year)
        .map(({ visitors, revenue, revenueReal, performances }) => ({
          title, theatres, genre, visitors, revenue, revenueReal, performances,
        })));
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

/** The source's bucket for project-based productions: a catch-all, not an organization. */
export const PROJECT_BUCKET = 'Lavastusprojektid';

/** For each year, the `count` theatres (organizations) with the most visitors (or the most ticket
    revenue, with measure 'revenueReal'), and every other organization summed as "others". Each
    theatre is credited with its own published report (byTheatre), so a co-production counts toward
    every partner; the year's total is the sum of those reports. The project bucket is never ranked
    and stays in "others". */
export const topTheatres = ({ meta, productions }, measure = 'visitors', count = 3) =>
  meta.years.map((year) => {
    const byTheatre = new Map();
    for (const { seasons } of productions) {
      const season = seasons.find((s) => s.year === year);
      for (const { theatre, ownership, visitors, revenue, revenueReal, performances } of season?.byTheatre ?? []) {
        const row = byTheatre.get(theatre) ?? {
          theatre, ownership, visitors: 0, revenue: 0, revenueReal: 0, performances: 0, productions: 0,
        };
        byTheatre.set(theatre, {
          ...row,
          visitors: row.visitors + visitors,
          revenue: row.revenue + revenue,
          revenueReal: row.revenueReal + revenueReal,
          performances: row.performances + performances,
          productions: row.productions + 1,
        });
      }
    }
    const all = [...byTheatre.values()];
    const ranked = all.filter(({ theatre }) => theatre !== PROJECT_BUCKET)
      .sort((a, b) => b[measure] - a[measure]);
    const top = ranked.slice(0, count);
    const total = sum(all, (t) => t[measure]);
    const topTotal = sum(top, (t) => t[measure]);
    return {
      year,
      total,
      top,
      others: total - topTotal,
      otherCount: all.length - top.length,
      topShare: (topTotal / total) * 100,
    };
  });

/** For each year, visitors (or, with measure 'revenueReal', ticket revenue in 2025 euros) summed by
    the audience age group of each production, every group listed youngest first. */
export const audienceMix = ({ meta, productions }, measure = 'visitors') =>
  meta.years.map((year) => {
    const byGroup = new Map(AUDIENCE_ORDER.map((group) => [group, 0]));
    for (const { audience, seasons } of productions) {
      const season = seasons.find((s) => s.year === year);
      if (season) byGroup.set(audience, (byGroup.get(audience) ?? 0) + season[measure]);
    }
    return { year, byGroup, total: [...byGroup.values()].reduce((a, b) => a + b, 0) };
  });
