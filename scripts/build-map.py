"""Regenerate the GeoFind catalog and SVG map data from the source document and AOPK."""

import json
import re
import unicodedata
from collections import Counter, defaultdict
from pathlib import Path
from urllib.parse import urlencode
from urllib.request import urlopen
from xml.etree import ElementTree
from zipfile import ZipFile

from shapely import make_valid, union_all
from shapely.geometry import MultiPolygon, mapping, shape
from shapely.geometry.polygon import orient


ROOT = Path(__file__).resolve().parents[1]
AOPK = 'https://gis.nature.cz/arcgis/rest/services/PrirodniPomery/Geomorfologie/MapServer/4/query'
NAMESPACE = {'w': 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'}

# Resolved swatches from the legend in word/media/image1.png, in legend order.
COLORS = {
    'Českoleská oblast': '#8f0060',
    'Šumavská hornatina': '#8f478f',
    'Středočeská pahorkatina': '#e0e74f',
    'Jihočeské pánve': '#ffff90',
    'Českomoravská vrchovina': '#afb000',
    'Brněnská vrchovina': '#e0ff00',
    'Krušnohorská hornatina': '#2f3060',
    'Podkrušnohorská oblast': '#5f6090',
    'Karlovarská vrchovina': '#9097c0',
    'Krkonošská oblast': '#ff7f7f',
    'Orlická oblast': '#b04700',
    'Jesenická oblast': '#ff3060',
    'Krkonošsko-jesenické podhůří': '#d02000',
    'Brdská oblast': '#4f1800',
    'Plzeňská pahorkatina': '#7f4810',
    'Severočeská tabule': '#7fa740',
    'Středočeská tabule': '#508020',
    'Východočeská tabule': '#004740',
    'Slezská nížina': '#bfbfbf',
    'Západní Vněkarpatské sníženiny': '#0097ff',
    'Severní Vněkarpatské sníženiny': '#903060',
    'Jihomoravské Karpaty': '#9060c0',
    'Středomoravské Karpaty': '#40b7b0',
    'Slovensko-moravské Karpaty': '#00ffff',
    'Západobeskydské podhůří': '#0097ff',
    'Západní Beskydy': '#0000ff',
    'Jihomoravská pánev': '#00ff00',
    'Záhorská nížina': '#7fa740',
}

AREA_ALIASES = {
    'Brdská oblast': 'Brdská podsoustava',
    'Českoleská oblast': 'Českoleská podsoustava',
    'Jesenická oblast': 'Jesenická podsoustava',
    'Krkonošská oblast': 'Krkonošská podsoustava',
    'Orlická oblast': 'Orlická podsoustava',
    'Podkrušnohorská oblast': 'Podkrušnohorská podsoustava',
    'Slovensko-moravské Karpaty': 'Moravsko-slovenské Karpaty',
}

PROVINCES = (
    'Česká vysočina', 'Středoevropská nížina', 'Západní Karpaty', 'Západopanonská pánev',
)

POINTS = {
    'Středočeský pluton': {
        'coordinates': [14.8529714, 49.8897],
        'location': 'Stříbrná Skalice',
        'source': 'https://www.ugn.cas.cz/other/map/azrock/lokalita/stribrna_skalice.html',
    },
    'Brněnský pluton': {
        'coordinates': [16 + 35.598 / 60, 49 + 14.519 / 60],
        'location': 'Brno–Královo Pole',
        'source': 'https://pruvodce.geol.morava.sci.muni.cz/seznam_GPS.htm',
    },
}


def slug(name):
    normalized = unicodedata.normalize('NFKD', name.lower()).encode('ascii', 'ignore').decode()
    return re.sub(r'[^a-z0-9]+', '-', normalized).strip('-')


def document_lines():
    with ZipFile(ROOT / 'Geomorfologie Česka.docx') as document:
        root = ElementTree.fromstring(document.read('word/document.xml'))
    for paragraph in root.findall('.//w:body//w:p', NAMESPACE):
        text = ''.join(run.text or '' for run in paragraph.findall('.//w:t', NAMESPACE))
        line = ' '.join(text.split())
        if line:
            yield line


def terms_from_line(text):
    if text.startswith('Středočeský pluton, Blanická brázda'):
        return [('Středočeský pluton', ''), ('Blanická brázda', 'Tektonicky podmíněná sníženina.')]
    if text.startswith('Českobudějovická a Třeboňská'):
        note = 'Tektonicky podmíněná pánev s křídovými sedimenty.'
        return [('Českobudějovická pánev', note), ('Třeboňská pánev', note)]
    if text.startswith('brněnský pluton obklopený'):
        return [('Brněnský pluton', 'Obklopený vápenci, pískovci, drobami a břidlicemi.')]
    name, *rest = re.split(r'(?=[:(→])', text, maxsplit=1)
    return [(name.strip().replace('Dyjskosvartecký', 'Dyjsko-svratecký'),
             rest[0].lstrip(': ').strip() if rest else '')]


def catalog():
    entries = []
    province = branch = area = None
    province_names = {name.upper(): name for name in PROVINCES}

    def add(name, level, parent=None, color='#c4ef8e'):
        entry = {'id': slug(name), 'name': name, 'level': level, 'color': color,
                 'parentId': parent['id'] if parent else None}
        entries.append(entry)
        return entry

    for line in document_lines():
        if line in province_names:
            province = add(province_names[line], 'province')
            branch = area = None
            continue
        if province is None:
            continue
        branch_heading = re.match(r'^[IVX]+\.\s*(.+)', line)
        if branch_heading:
            branch = add(branch_heading[1], 'subprovince', province)
            area = None
            continue
        if line.startswith('-'):
            following = line[1:].strip()
        else:
            heading = re.sub(r'^\d+\.\s*', '', line)
            name, *details = re.split(r'\s*-\s+', heading, maxsplit=1)
            name, following = name.strip(), details[0].strip() if details else ''
            if name == 'Vídeňská pánev':
                branch = add(name, 'subprovince', province)
                area = None
            else:
                area = add(name, 'area', branch, COLORS[name])

        if following and following[0].islower() and not following.startswith('brněnský pluton'):
            assert area, line
            area['note'] = following.rstrip(')') if area['name'] == 'Severočeská tabule' else following
            continue
        if following:
            for term, note in terms_from_line(following):
                color = area['color'] if area else COLORS[term]
                entry = add(term, 'term', area or branch, color)
                if note:
                    entry['note'] = note.replace('sklaní', 'skalní').replace('težba', 'těžba')
                if term in POINTS:
                    entry['location'] = POINTS[term]['location']
                    entry['source'] = POINTS[term]['source']

    assert Counter(e['level'] for e in entries) == {'province': 4, 'subprovince': 10, 'area': 25, 'term': 61}
    assert len({e['id'] for e in entries}) == len(entries)
    return entries


def request(**parameters):
    with urlopen(f'{AOPK}?{urlencode(parameters)}', timeout=60) as response:
        data = json.load(response)
    if 'error' in data:
        raise ValueError(data['error'])
    return data


def read_geometries():
    total = request(f='json', where='1=1', returnCountOnly='true')['count']
    features = []
    for offset in range(0, total, 500):
        page = request(f='geojson', where='1=1', outFields='SOUSTAVA,PODSOUSTAVA,CELEK,OKRSEK',
                       outSR=4326, geometryPrecision=6, orderByFields='OBJECTID',
                       resultOffset=offset, resultRecordCount=500)
        features.extend(page['features'])
    assert len(features) == total, (len(features), total)
    return features


def parts(geometry):
    if geometry.geom_type == 'Polygon':
        yield geometry
    elif hasattr(geometry, 'geoms'):
        for part in geometry.geoms:
            yield from parts(part)


def compact(geometry):
    simplified = geometry.simplify(tolerance=0.00045, preserve_topology=True)
    # d3-geo uses clockwise exterior rings for shapes smaller than a hemisphere.
    polygons = [orient(part, sign=-1) for part in parts(simplified) if not part.is_empty]
    assert polygons, 'Missing polygon'
    result = polygons[0] if len(polygons) == 1 else MultiPolygon(polygons)
    data = mapping(result)

    def round_coordinates(value):
        return [round_coordinates(v) for v in value] if isinstance(value, (list, tuple)) else round(value, 5)

    return {'type': data['type'], 'coordinates': round_coordinates(data['coordinates'])}


def build_geometries(entries, features):
    grouped = defaultdict(list)
    for feature in features:
        geometry = shape(feature['geometry'])
        if not geometry.is_valid:
            geometry = make_valid(geometry)
        polygons = list(parts(geometry))
        assert polygons, feature['properties']
        for field, name in feature['properties'].items():
            if field in ('SOUSTAVA', 'PODSOUSTAVA', 'CELEK', 'OKRSEK') and name and name.strip():
                grouped[(field, name.strip())].extend(polygons)

    def dissolve(field, name):
        members = grouped[(field, name)]
        assert members, (field, name)
        return union_all(members)

    lookup = {e['id']: e for e in entries}
    areas = {source: name for name, source in AREA_ALIASES.items()}
    base_areas = []
    for field, source in grouped:
        if field == 'PODSOUSTAVA':
            name = areas.get(source, source)
            item = {'id': slug(name), 'color': COLORS[name]}
            if item['id'] not in lookup:
                item['geometry'] = compact(dissolve(field, source))
            base_areas.append(item)

    output = {}
    for entry in entries:
        name, level = entry['name'], entry['level']
        if level == 'province':
            branches = [e['name'] for e in entries if e['parentId'] == entry['id']]
            geometry = union_all([dissolve('SOUSTAVA', source_branch(n)) for n in branches])
        elif level == 'subprovince':
            geometry = dissolve('SOUSTAVA', source_branch(name))
        elif level == 'area':
            geometry = dissolve('PODSOUSTAVA', AREA_ALIASES.get(name, name))
        elif name in POINTS:
            output[entry['id']] = {'type': 'Point', 'coordinates': POINTS[name]['coordinates']}
            continue
        elif name == 'Blanická brázda':
            geometry = dissolve('OKRSEK', name)
        elif name == 'Jihomoravská pánev':
            geometry = dissolve('PODSOUSTAVA', name)
        else:
            geometry = dissolve('CELEK', name)
        output[entry['id']] = compact(geometry)

    outline = union_all([dissolve('SOUSTAVA', source_branch(e['name']))
                         for e in lookup.values() if e['level'] == 'subprovince'])
    return {'outline': compact(outline), 'areas': base_areas, 'units': output, 'labels': label_positions(output)}


def label_positions(units):
    from shapely.ops import polylabel
    positions = {}
    for unit_id, geometry in units.items():
        feature = shape(geometry)
        if feature.geom_type == 'Point':
            positions[unit_id] = geometry['coordinates']
            continue
        polygon = max(parts(feature), key=lambda part: part.area)
        anchor = polylabel(polygon, tolerance=0.001)
        positions[unit_id] = [round(anchor.x, 5), round(anchor.y, 5)]
    return positions


def source_branch(name):
    return 'Česko-moravská soustava' if name == 'Českomoravská soustava' else name


def main():
    entries = catalog()
    map_data = build_geometries(entries, read_geometries())
    output = ROOT / 'src' / 'data'
    output.mkdir(parents=True, exist_ok=True)
    for name, data in [('catalog', entries), ('map', map_data)]:
        path = output / f'{name}.json'
        path.write_text(json.dumps(data, ensure_ascii=False, separators=(',', ':')) + '\n', encoding='utf-8')
        print(f'{path.name}: {path.stat().st_size:,} bytes')


if __name__ == '__main__':
    main()
