import { geoArea, geoConicConformal, geoGraticule, geoPath } from 'd3-geo';
import { select, type Selection } from 'd3-selection';
import { zoom, zoomIdentity, type ZoomBehavior, type ZoomTransform } from 'd3-zoom';
import type { Geometry } from 'geojson';
import { unitsById } from './catalog';

export interface MapData {
  outline: Geometry;
  areas: { id: string; color: string; geometry?: Geometry }[];
  units: Record<string, Geometry>;
}

interface MapState {
  ids: readonly string[];
  view: 'atlas' | 'find' | 'identify' | 'learn';
  active?: string;
  tried?: ReadonlySet<string>;
  answer?: 'correct' | 'wrong';
  locked?: boolean;
}

const namespace = 'http://www.w3.org/2000/svg';
function element<K extends keyof SVGElementTagNameMap>(tag: K) {
  return document.createElementNS(namespace, tag);
}

const cities: [string, [number, number]][] = [
  ['Praha', [14.4213, 50.0875]], ['Brno', [16.608, 49.195]],
  ['Ostrava', [18.283, 49.835]], ['Plzeň', [13.378, 49.747]],
  ['Liberec', [15.056, 50.767]], ['České Budějovice', [14.475, 48.975]],
  ['Olomouc', [17.251, 49.594]], ['Hradec Králové', [15.833, 50.211]],
  ['Ústí nad Labem', [14.041, 50.660]], ['Karlovy Vary', [12.873, 50.230]],
];

export class TerrainMap {
  private svg = element('svg');
  private world = element('g');
  private land = element('g');
  private choices = element('g');
  private labels = element('g');
  private markers = element('g');
  private projection = geoConicConformal().parallels([49, 51]).rotate([-15.5, 0]);
  private path = geoPath(this.projection);
  private transform = zoomIdentity;
  private behavior: ZoomBehavior<SVGSVGElement, unknown>;
  private selection: Selection<SVGSVGElement, unknown, null, undefined>;
  private width = 1;
  private height = 1;
  private state: MapState = { ids: [], view: 'atlas' };
  private targets = new Map<string, SVGGElement>();
  private anchors: { node: SVGGElement; xy: [number, number] }[] = [];
  private focused: string | undefined;

  constructor(mount: HTMLElement, private data: MapData, onSelect: (id: string) => void) {
    this.svg.classList.add('terrain');
    this.svg.setAttribute('role', 'group');
    this.svg.setAttribute('aria-label', 'Interaktivní mapa Česka');
    this.land.setAttribute('aria-hidden', 'true');
    this.labels.setAttribute('aria-hidden', 'true');
    this.labels.classList.add('map-labels');
    this.world.append(this.land, this.choices, this.labels, this.markers);
    this.svg.append(this.world);
    mount.replaceChildren(this.svg);

    this.selection = select(this.svg);
    this.behavior = zoom<SVGSVGElement, unknown>()
      .scaleExtent([1, 16])
      .extent(() => [[0, 0], [this.width, this.height]])
      .clickDistance(7)
      .filter(event => !event.button && (!event.ctrlKey || event.type === 'wheel'))
      .on('zoom', event => {
        this.transform = event.transform as ZoomTransform;
        this.world.setAttribute('transform', this.transform.toString());
        this.positionAnchors();
      });
    this.selection.call(this.behavior).on('dblclick.zoom', null);

    this.svg.addEventListener('click', event => {
      const id = (event.target as Element).closest<SVGGElement>('[data-choice]')?.dataset.choice;
      if (id && this.canSelect()) onSelect(id);
    });
    this.svg.addEventListener('keydown', event => {
      const id = (event.target as Element).closest<SVGGElement>('[data-choice]')?.dataset.choice;
      if (event.key === '+' || event.key === '=') { event.preventDefault(); this.scale(1.5); }
      if (event.key === '-') { event.preventDefault(); this.scale(1 / 1.5); }
      if (!id || !this.canSelect()) return;
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        onSelect(id);
      }
      const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
      if (step) {
        event.preventDefault();
        const choices = this.state.ids;
        const next = choices[(choices.indexOf(id) + step + choices.length) % choices.length];
        this.targets.get(next)?.focus({ preventScroll: true });
      }
    });
    this.svg.addEventListener('focusin', event => {
      const id = (event.target as Element).closest<SVGGElement>('[data-choice]')?.dataset.choice;
      if (!id) return;
      this.focused = id;
      this.styleChoices();
      const shape = this.data.units[id];
      const [x, y] = this.transform.apply(this.path.centroid(shape));
      if (x < 15 || x > this.width - 15 || y < 15 || y > this.height - 15) this.focus(id);
    });

    new ResizeObserver(() => {
      const { width, height } = mount.getBoundingClientRect();
      if (width < 2 || height < 2 || (width === this.width && height === this.height)) return;
      this.resize(width, height);
    }).observe(mount);
  }

  private resize(width: number, height: number) {
    this.width = width;
    this.height = height;
    this.svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
    this.behavior.translateExtent([[-width / 4, -height / 4], [width * 1.25, height * 1.25]]);
    const inset = width < 600 ? 17 : 42;
    this.projection.fitExtent([[inset, 40], [width - inset, height - 44]], this.data.outline);
    this.drawLand();
    this.drawChoices();
    if (this.state.active && this.state.view !== 'find') this.focus(this.state.active);
    else this.reset();
  }

  private drawLand() {
    const graticule = element('path');
    const latLon = geoGraticule().extent([[9, 46], [22, 54]]).step([1, 1]);
    graticule.setAttribute('d', this.path(latLon()) ?? '');
    graticule.classList.add('map-grid');

    const outline = element('path');
    outline.setAttribute('d', this.path(this.data.outline) ?? '');
    outline.classList.add('map-outline');
    const areas = this.data.areas.map(area => {
      const path = element('path');
      path.setAttribute('d', this.path(area.geometry ?? this.data.units[area.id]) ?? '');
      path.setAttribute('fill', area.color);
      path.classList.add('map-area');
      return path;
    });
    this.land.replaceChildren(graticule, outline, ...areas);
    this.labels.replaceChildren();
    for (const [name, position] of cities) {
      const anchor = element('g');
      anchor.classList.add('map-city');
      if (['Hradec Králové', 'Ústí nad Labem', 'Karlovy Vary'].includes(name)) anchor.classList.add('map-city-extra');
      this.labels.append(anchor);
      anchor.dataset.coordinates = position.join(',');
      const dot = element('circle');
      dot.setAttribute('r', '2.7');
      const label = element('text');
      label.setAttribute('x', '6');
      label.setAttribute('y', '-4');
      if (name === 'Ostrava') { label.setAttribute('x', '-6'); label.setAttribute('text-anchor', 'end'); }
      label.textContent = name;
      anchor.append(dot, label);
    }
  }

  private canSelect() {
    return !this.state.locked && (this.state.view === 'find' || this.state.view === 'learn');
  }

  render(state: MapState) {
    const redraw = state.ids.length !== this.state.ids.length || state.ids.some((id, index) => id !== this.state.ids[index]);
    this.state = state;
    this.svg.dataset.view = state.view;
    if (redraw) this.drawChoices();
    else this.styleChoices();
  }

  private drawChoices() {
    this.choices.replaceChildren();
    this.markers.replaceChildren();
    this.targets.clear();
    const span = this.state.ids.map(id => [id, this.data.units[id]] as const);
    const polygons = span.filter(([, shape]) => shape.type !== 'Point').sort((a, b) => geoArea(b[1]) - geoArea(a[1]));
    for (const [id, geometry] of polygons) {
      const group = this.makeTarget(id);
      const path = this.path(geometry) ?? '';
      const fill = element('path');
      fill.setAttribute('d', path);
      fill.classList.add('choice-fill');
      const stroke = element('path');
      stroke.setAttribute('d', path);
      stroke.classList.add('choice-stroke');
      group.append(fill, stroke);
      this.choices.append(group);
    }
    for (const [id, geometry] of span) {
      if (geometry.type !== 'Point') continue;
      const group = this.makeTarget(id);
      group.classList.add('choice-pin');
      group.dataset.coordinates = geometry.coordinates.join(',');
      const hit = element('circle');
      hit.classList.add('pin-hit');
      hit.setAttribute('r', '22');
      const ring = element('circle');
      ring.classList.add('pin-ring');
      ring.setAttribute('r', '9');
      const dot = element('circle');
      dot.classList.add('pin-dot');
      dot.setAttribute('r', '3');
      group.append(hit, ring, dot);
      this.markers.append(group);
    }
    this.anchors = [...this.labels.children, ...this.markers.children].map(child => {
      const node = child as SVGGElement;
      const position = node.dataset.coordinates!.split(',').map(Number) as [number, number];
      return { node, xy: this.projection(position)! };
    });
    this.positionAnchors();
    this.styleChoices();
  }

  private makeTarget(id: string) {
    const group = element('g');
    const unit = unitsById.get(id)!;
    group.style.setProperty('--unit-color', unit.color);
    group.classList.add('map-choice');
    group.dataset.choice = id;
    group.dataset.level = unit.level;
    this.targets.set(id, group);
    return group;
  }

  private styleChoices() {
    const select = this.canSelect();
    const focus = this.focused && this.targets.has(this.focused) ? this.focused : this.state.ids[0];
    this.state.ids.forEach((id, index) => {
      const node = this.targets.get(id);
      if (!node) return;
      const active = this.state.active === id;
      node.classList.toggle('is-active', active);
      node.classList.toggle('is-tried', this.state.tried?.has(id) ?? false);
      node.classList.toggle('is-correct', active && this.state.answer === 'correct');
      node.classList.toggle('is-revealed', active && this.state.answer === 'wrong');
      node.classList.toggle('is-interactive', select);
      if (select) {
        node.setAttribute('tabindex', focus === id ? '0' : '-1');
        node.setAttribute('role', 'button');
        node.setAttribute('aria-label', this.state.view === 'learn' ? unitsById.get(id)!.name : `Tvar ${index + 1}`);
      } else {
        node.removeAttribute('tabindex');
        node.removeAttribute('role');
        node.removeAttribute('aria-label');
      }
    });
  }

  private positionAnchors() {
    for (const { node, xy: [x, y] } of this.anchors) {
      node.setAttribute('transform', `translate(${x},${y}) scale(${1 / this.transform.k})`);
    }
  }

  scale(amount: number) {
    this.selection.call(this.behavior.scaleBy, amount);
  }

  reset() {
    this.selection.call(this.behavior.transform, zoomIdentity);
  }

  focus(id: string) {
    const geometry = this.data.units[id];
    if (!geometry || this.width <= 1) return;
    const [[x0, y0], [x1, y1]] = this.path.bounds(geometry);
    const scale = Math.max(1, Math.min(7, 0.6 / Math.max((x1 - x0) / this.width, (y1 - y0) / this.height, 0.09)));
    const target = zoomIdentity.translate(this.width / 2, this.height / 2)
      .scale(scale).translate(-(x0 + x1) / 2, -(y0 + y1) / 2);
    this.selection.call(this.behavior.transform, scale === 1 ? zoomIdentity : target);
  }
}
