"""Merge yearly "Repertuaari koondnimekiri" exports (Eesti Teatri Agentuur) into one JSON file.

Source: https://teater.ee/teatristatistika/

Dev-time helper only; the site itself just fetches the JSON it writes.

    python3 build_dataset.py OUTPUT.json EXPORT.xlsx [EXPORT.xlsx ...]

Each export is one year; the year is read from its "AASTAL YYYY" title row, so file names don't matter.
Requires openpyxl.
"""

import datetime as dt
import difflib
import json
import re
import sys
import unicodedata
from collections import defaultdict

import openpyxl

# --- Estonian source values -> English labels -------------------------------------------

OWNERSHIP = {
    'eraetendusasutus': 'Private',
    'riigi osalusega sihtasutusena tegutsevad etendusasutused': 'State foundation',
    'avalik-õiguslik': 'Public-law body',
    'munitsipaal-etendusasutus': 'Municipal',
}
FORM = {
    'sõnalavastus': 'Drama',
    'mitmeliigilavastus': 'Multi-genre',
    'tantsulavastus': 'Dance',
    'muusikalavastus': 'Music theatre',
    'nuku- ja objektiteater': 'Puppet & object theatre',
    'tsirkus': 'Circus',
}
GENRE = {
    'draama': 'Drama',
    'komöödia': 'Comedy',
    'tragikomöödia': 'Tragicomedy',
    'sõna, muusika, liikumine': 'Word, music & movement',
    'nüüdistants': 'Contemporary dance',
    'nüüdistantsu sari': 'Contemporary dance series',
    'klassikaline tants': 'Classical dance',
    'tänavatants': 'Street dance',
    'nukulavastus': 'Puppet show',
    'nuku- ja objektiteatri lavastus': 'Puppet & object theatre',
    'objektiteatri lavastus': 'Object theatre',
    'ooper': 'Opera',
    'operett': 'Operetta',
    'muusikal': 'Musical',
    'muusika- ja tantsulavastus': 'Music & dance',
    'nüüdismuusikalavastus': 'Contemporary music theatre',
    'kontsertlavastus': 'Concert production',
    'luulelavastus': 'Poetry production',
    'uus tsirkus': 'New circus',
    'muu': 'Other',
}
AUDIENCE = {
    'väikelapsed: kuni 5': 'Toddlers (0–5)',
    'lapsed: 6 - 11': 'Children (6–11)',
    'teismelised: 12 - 16': 'Teens (12–16)',
    'noored: 17 - 20': 'Young people (17–20)',
    'täiskasvanud: 21 - ...': 'Adults (21+)',
}
TEXT_TYPE = {
    'näidend': 'Play',
    'dramatiseering': 'Adaptation',
    'libreto': 'Libretto',
}
COUNTRY = {
    'Eesti': 'Estonia', 'Ameerika Ühendriigid': 'United States', 'Aserbaidžaan': 'Azerbaijan',
    'Austraalia': 'Australia', 'Austria': 'Austria', 'Belgia': 'Belgium', 'Brasiilia': 'Brazil',
    'Bulgaaria': 'Bulgaria', 'Ghana': 'Ghana', 'Gruusia': 'Georgia', 'Hiina': 'China',
    'Hispaania': 'Spain', 'Holland': 'Netherlands', 'Horvaatia': 'Croatia', 'Iirimaa': 'Ireland',
    'Iisrael': 'Israel', 'India': 'India', 'Inglismaa': 'England', 'Iraak': 'Iraq', 'Iraan': 'Iran',
    'Itaalia': 'Italy', 'Jaapan': 'Japan', 'Kanada': 'Canada', 'Kosovo': 'Kosovo', 'Kreeka': 'Greece',
    'Leedu': 'Lithuania', 'Liibanon': 'Lebanon', 'Läti': 'Latvia', 'Lõuna-Aafrika Vabariik': 'South Africa',
    'Lõuna-Korea': 'South Korea', 'Maroko': 'Morocco', 'Moldova': 'Moldova', 'Norra': 'Norway',
    'Peruu': 'Peru', 'Poola': 'Poland', 'Portugal': 'Portugal', 'Prantsusmaa': 'France',
    'Rootsi': 'Sweden', 'Rumeenia': 'Romania', 'Saksamaa': 'Germany', 'Serbia': 'Serbia',
    'Sloveenia': 'Slovenia', 'Soome': 'Finland', 'Süüria': 'Syria', 'Taani': 'Denmark',
    'Tšehhi': 'Czechia', 'Ukraina': 'Ukraine', 'Ungari': 'Hungary', 'Uus-Meremaa': 'New Zealand',
    'Valgevene': 'Belarus', 'Venemaa': 'Russia', '__Muu/erinev': 'Other / mixed', 'Šotimaa': 'Scotland',
    'Šveits': 'Switzerland',
}

# --- Inflation ---------------------------------------------------------------------------
# Estonia, HICP all items (CP00), annual average index, 2015 = 100. Eurostat dataset prc_hicp_aind,
# retrieved 2026-12-02 (Eurostat last updated it 2026-02-06). Extend this table when adding a year.
CPI_URL = ('https://ec.europa.eu/eurostat/api/dissemination/statistics/1.0/data/prc_hicp_aind'
           '?geo=EE&coicop=CP00&unit=INX_A_AVG&sinceTimePeriod=2015')
CPI = {
    2015: 100.0, 2016: 100.8, 2017: 104.48, 2018: 108.05, 2019: 110.5, 2020: 109.8,
    2021: 114.72, 2022: 137.03, 2023: 149.52, 2024: 155.1, 2025: 162.57,
}
CPI_BASE_YEAR = 2025


def real_euros(amount, year):
    """Nominal euros of `year` -> euros at CPI_BASE_YEAR prices."""
    if year not in CPI:
        raise ValueError(f'No CPI value for {year}; add it to CPI in build_dataset.py')
    return round(amount * CPI[CPI_BASE_YEAR] / CPI[year], 2)


def with_real_revenue(figures, year):
    """Copy of a figures dict with revenueReal placed right after revenue."""
    out = {}
    for key, value in figures.items():
        out[key] = value
        if key == 'revenue':
            out['revenueReal'] = real_euros(value, year)
    return out


LOOKUPS = {
    'ownership': OWNERSHIP, 'form': FORM, 'genre': GENRE, 'audience': AUDIENCE,
    'textType': TEXT_TYPE, 'origin': COUNTRY,
}


def translate(kind, value):
    if value is None or str(value).strip() == '':
        return None
    value = str(value).strip()
    table = LOOKUPS[kind]
    if value not in table:
        raise ValueError(f'No English label for {kind}={value!r}; add it to {kind.upper()} in build_dataset.py')
    return table[value]


# --- Reading -------------------------------------------------------------------------------

def text(value):
    """Cell -> clean string; numeric titles such as 1984 arrive from Excel as 1984.0."""
    if value is None:
        return None
    if isinstance(value, float) and value.is_integer():
        value = int(value)
    value = re.sub(r'\s+', ' ', str(value)).strip()
    return value or None


def fold(title):
    """Matching key for a title: lowercase, accents and punctuation removed."""
    decomposed = unicodedata.normalize('NFKD', title.lower())
    stripped = ''.join(c for c in decomposed if not unicodedata.combining(c))
    return re.sub(r'[\W_]+', ' ', stripped).strip()


def read_export(path):
    rows = list(openpyxl.load_workbook(path, read_only=True, data_only=True).active.iter_rows(values_only=True))
    year = int(re.search(r'\d{4}', str(rows[1][0])).group())
    header = [text(h) for h in rows[2]]
    if header[:13] != ['TEATER', 'Autor / dramatiseerija', 'Autor või teksti päritolumaa', 'Teksti tüüp',
                       'Lavastuse pealkiri', 'Lavastuse liik', 'Žanr', 'Esietendus', 'Sihtgrupp', 'Statsionaar',
                       'Esituskorrad kokku', 'Piletitulu', header[12]]:
        raise ValueError(f'{path}: unexpected header {header}')
    has_web = len(header) > 13

    records, ownership = [], None
    for r in rows[3:]:
        if all(c is None for c in r[1:]):          # ownership group heading row
            ownership = translate('ownership', r[0])
            continue
        venue = text(r[9])
        records.append({
            'year': year,
            'theatre': text(r[0]),
            'ownership': ownership,
            'author': text(r[1]),
            'origin': translate('origin', r[2]),
            'textType': translate('textType', r[3]),
            'title': text(r[4]),
            'form': translate('form', r[5]),
            'genre': translate('genre', r[6]),
            'premiere': dt.datetime.strptime(str(r[7]).strip(), '%d.%m.%Y').date().isoformat(),
            'audience': translate('audience', r[8]),
            'venue': None if venue in (None, '-') else venue,
            'performances': int(r[10] or 0),
            'revenue': round(float(r[11] or 0), 2),
            'visitors': int(r[12] or 0),
            'webVisitors': int(r[13] or 0) if has_web else None,
        })
    return year, records


# --- Identity: which rows are the same production? -----------------------------------------

def assign_production_keys(records):
    """A production is identified by (title, premiere date). That joins a show across years and
    across co-producing theatres. A few titles are re-spelled between years; those are joined to
    last year's row of the same theatre and premiere date when the titles are near-identical."""
    by_theatre_premiere = defaultdict(list)
    for rec in records:
        by_theatre_premiere[(rec['year'], rec['theatre'], rec['premiere'])].append(rec)

    alias = {}
    for rec in sorted(records, key=lambda x: x['year']):
        key = (fold(rec['title']), rec['premiere'])
        rec['_key'] = alias.get(key, key)
        for prev in by_theatre_premiere.get((rec['year'] - 1, rec['theatre'], rec['premiere']), []):
            prev_title = fold(prev['title'])
            same_numbers = re.findall(r'\d+', prev_title) == re.findall(r'\d+', key[0])  # "Balletiõhtu 1" ≠ "… 4"
            if prev_title != key[0] and same_numbers and \
                    difflib.SequenceMatcher(None, prev_title, key[0]).ratio() >= 0.85:
                alias[key] = prev['_key']
                rec['_key'] = prev['_key']


def combine_coproduction(rows):
    """One production listed under several theatres in the same year. The partners usually all
    report the full audience, while ticket revenue is either split between them or reported by
    one partner only. So: performances and visitors = the largest partner figure; revenue = the
    shared figure when every non-zero report is identical, otherwise the sum of the reports."""
    revenues = {r['revenue'] for r in rows if r['revenue']}
    web = [r['webVisitors'] for r in rows if r['webVisitors'] is not None]
    return {
        'performances': max(r['performances'] for r in rows),
        'visitors': max(r['visitors'] for r in rows),
        'revenue': round(next(iter(revenues)) if len(revenues) == 1 else sum(revenues), 2),
        'webVisitors': max(web) if web else None,
    }


def build(records):
    assign_production_keys(records)
    groups = defaultdict(list)
    for rec in records:
        groups[rec['_key']].append(rec)

    productions = []
    for rows in groups.values():
        rows.sort(key=lambda r: (r['year'], r['theatre']))
        latest = rows[-1]                      # descriptive fields: most recent report wins
        seasons = []
        for year in sorted({r['year'] for r in rows}):
            listed = [r for r in rows if r['year'] == year]
            season = {'year': year}
            if len(listed) == 1:
                r = listed[0]
                season.update({k: r[k] for k in ('performances', 'visitors', 'revenue', 'webVisitors')})
            else:
                season.update(combine_coproduction(listed))
            season['byTheatre'] = [
                with_real_revenue(
                    {k: r[k] for k in ('theatre', 'ownership', 'venue', 'performances', 'visitors', 'revenue', 'webVisitors')},
                    year)
                for r in listed
            ]
            seasons.append(with_real_revenue(season, year))
        theatres = list(dict.fromkeys(r['theatre'] for r in rows))
        productions.append({
            'title': latest['title'],
            'author': latest['author'],
            'origin': latest['origin'],
            'textType': latest['textType'],
            'form': latest['form'],
            'genre': latest['genre'],
            'audience': latest['audience'],
            'premiere': latest['premiere'],
            'theatres': theatres,
            'coproduction': len(theatres) > 1,
            'seasons': seasons,
        })

    productions.sort(key=lambda p: (p['premiere'], p['title'].lower()))
    for i, p in enumerate(productions, 1):
        p['id'] = i
    return [{'id': p.pop('id'), **p} for p in productions]


def main():
    out_path, paths = sys.argv[1], sys.argv[2:]
    by_year = {}
    for path in paths:
        year, records = read_export(path)
        if year in by_year:
            raise ValueError(f'Two exports for {year}; pass one file per year')
        by_year[year] = records
    records = [r for year in sorted(by_year) for r in by_year[year]]
    productions = build(records)
    years = sorted(by_year)

    data = {
        'meta': {
            'title': 'Estonian theatre repertoire, yearly statistics',
            'source': 'Eesti Teatri Agentuur, "Repertuaari koondnimekiri" (yearly exports)',
            'sourceUrl': 'https://teater.ee/teatristatistika/',
            'years': years,
            'generated': dt.date.today().isoformat(),
            'counts': {'sourceRows': len(records), 'productions': len(productions)},
            'notes': [
                'Each season holds one calendar year of figures for a production, not lifetime totals.',
                'A production is matched across years and theatres by its title and premiere date.',
                'Co-productions appear in the source under every partner theatre. byTheatre keeps each '
                'partner\'s report as published; the season-level figures count the production once '
                '(performances and visitors = largest partner report; revenue = the shared figure if all '
                'non-zero reports agree, otherwise their sum). Use season-level figures for totals.',
                'revenue is ticket revenue in nominal euros, as reported for that year. revenueReal is the '
                f'same amount in {CPI_BASE_YEAR} euros: revenue × cpi[{CPI_BASE_YEAR}] / cpi[year], using '
                'the HICP index in meta.cpi.',
                'webVisitors exists only from 2020; it is null for earlier years.',
                '"Lavastusprojektid" is the source\'s bucket for project-based productions, not a theatre.',
                'Category values are English translations; labels maps them back to the Estonian source terms.',
            ],
            'cpi': {
                'description': 'Estonia, harmonised index of consumer prices (HICP), all items, '
                               'annual average, 2015 = 100',
                'source': 'Eurostat, dataset prc_hicp_aind (coicop CP00, unit INX_A_AVG)',
                'url': CPI_URL,
                'baseYear': CPI_BASE_YEAR,
                'index': {str(y): CPI[y] for y in years},
            },
            'labels': {kind: {en: et for et, en in table.items()} for kind, table in LOOKUPS.items()},
        },
        'productions': productions,
    }
    with open(out_path, 'w', encoding='utf-8') as fh:
        json.dump(data, fh, ensure_ascii=False, indent=2)
        fh.write('\n')

    for year in years:
        rows = by_year[year]
        print(year, f'{len(rows):4} rows', f'{sum(r["visitors"] for r in rows):>9,} visitors (as listed)')
    print(f'{len(records)} rows -> {len(productions)} productions -> {out_path}')


if __name__ == '__main__':
    main()
