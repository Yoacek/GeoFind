import { geoArea, geoConicConformal, geoGraticule, geoPath } from 'd3-geo';
import { select, type Selection } from 'd3-selection';
import 'd3-transition';
import { zoom, zoomIdentity, type ZoomBehavior, type ZoomTransform } from 'd3-zoom';
import type { Geometry } from 'geojson';
import { unitsById } from './catalog';

export interface MapData {
  outline: Geometry;
  labels: Record<string, [number, number]>;
  areas: { id: string; color: string; geometry?: Geometry }[];
  units: Record<string, Geometry>;
}

interface MapState {
  ids: readonly string[];
  view: 'atlas' | 'find' | 'identify' | 'learn';
  active?: string;
  tried?: ReadonlySet<string>;
  completed?: ReadonlySet<string>;
  answer?: 'correct' | 'wrong';
  locked?: boolean;
  performance?: ReadonlyMap<string, number>;
}

interface UnitLabel {
  node: SVGTextElement;
  xy: [number, number];
  id: string;
  shape: SVGPathElement | null;
  width?: number;
  fit?: { scale: number; inside: boolean };
}

function fitsLabel(label: UnitLabel, width: number, zoomLevel: number, fittedScale: number) {
  const { shape } = label;
  if (!shape) return zoomLevel >= 4;
  // Reuse the containment check while panning and between small zoom changes.
  const step = Math.floor(zoomLevel * 4) / 4 * fittedScale;
  if (label.fit?.scale === step) return label.fit.inside;
  const [x, y] = label.xy;
  const halfWidth = (width / 2 + 3) / step;
  const halfHeight = 10 / step;
  const samples = Math.ceil((width + 6) / 12);
  const point = new DOMPoint();
  const rows = [-halfHeight, 0, halfHeight];
  let inside = true;
  for (let index = 0; index <= samples && inside; index++) {
    point.x = x - halfWidth + 2 * halfWidth * index / samples;
    inside = rows.every(offset => {
      point.y = y + offset;
      return shape.isPointInFill(point);
    });
  }
  label.fit = { scale: step, inside };
  return inside;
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
  private foreground = element('g');
  private names = element('g');
  private nameAnchors: UnitLabel[] = [];
  private frame = { left: 0, top: 0, right: 1, bottom: 1 };
  // Keep the paths in a fixed coordinate system so panel resizing only changes the viewport transform.
  private projection = geoConicConformal().parallels([49, 51]).rotate([-15.5, 0]).scale(10000).translate([0, 0]);
  private path = geoPath(this.projection);
  private outlineBounds: [[number, number], [number, number]];
  private fit = zoomIdentity;
  private transform = zoomIdentity;
  private behavior: ZoomBehavior<SVGSVGElement, unknown>;
  private selection: Selection<SVGSVGElement, unknown, null, undefined>;
  private width = 1;
  private height = 1;
  private state: MapState = { ids: [], view: 'atlas' };
  private targets = new Map<string, SVGGElement>();
  private anchors: { node: SVGGElement; xy: [number, number] }[] = [];
  private anchorScale = NaN;
  private focused: string | undefined;
  private raised?: { node: SVGGElement; layer: SVGGElement; next: Element | null };

  constructor(mount: HTMLElement, private data: MapData, onSelect: (id: string) => void) {
    this.outlineBounds = this.path.bounds(data.outline);
    this.svg.classList.add('terrain');
    this.svg.setAttribute('role', 'group');
    this.svg.setAttribute('aria-label', 'Interaktivní mapa Česka');
    this.land.setAttribute('aria-hidden', 'true');
    this.labels.setAttribute('aria-hidden', 'true');
    this.labels.classList.add('map-labels');
    this.foreground.classList.add('map-foreground');
    this.world.append(this.land, this.choices, this.markers, this.foreground, this.labels, this.names);
    this.names.classList.add('unit-names');
    this.names.setAttribute('aria-hidden', 'true');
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
        const view = this.transform.translate(this.fit.x, this.fit.y).scale(this.fit.k);
        this.world.setAttribute('transform', view.toString());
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
      const [x, y] = this.transform.apply(this.fit.apply(this.projection(this.data.labels[id])!));
      const { left, right, top, bottom } = this.frame;
      if (event.target instanceof SVGElement && event.target.matches(':focus-visible') &&
        (x < left || x > right || y < top || y > bottom)) this.focus(id);
    });

    this.drawLand();
    this.drawChoices();
    const observer = new ResizeObserver(() => this.refreshLayout());
    observer.observe(mount);
    observer.observe(document.querySelector('#panel')!);
    observer.observe(document.querySelector('.topbar')!);
  }

  private refreshLayout() {
    const { width, height } = this.svg.getBoundingClientRect();
    if (width < 2 || height < 2) return;
    const panel = document.querySelector('#panel')!.getBoundingClientRect();
    const header = document.querySelector('.topbar')!.getBoundingClientRect();
    const mobile = matchMedia('(max-width: 830px) and (orientation: portrait)').matches;
    const frame = {
      left: mobile ? 10 : 28, top: header.bottom + (mobile ? 57 : 24),
      right: mobile ? width - 10 : Math.max(70, panel.left - 24),
      bottom: mobile ? Math.max(header.bottom + 60, panel.top - 10) : height - 44,
    };
    if (this.width === width && this.height === height && Object.entries(frame).every(([key, value]) => this.frame[key as keyof typeof frame] === value)) return;
    const sameViewport = this.width === width && this.height === height;
    const oldFit = this.fit;
    this.frame = frame;
    this.width = width;
    this.height = height;
    this.svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
    this.behavior.translateExtent([[-width, -height], [width * 2, height * 2]]);
    const [[x0, y0], [x1, y1]] = this.outlineBounds;
    const fittedScale = Math.min((frame.right - frame.left) / (x1 - x0), (frame.bottom - frame.top) / (y1 - y0));
    this.fit = zoomIdentity.translate(
      (frame.left + frame.right - fittedScale * (x0 + x1)) / 2,
      (frame.top + frame.bottom - fittedScale * (y0 + y1)) / 2,
    ).scale(fittedScale);
    if (sameViewport && (this.state.view === 'identify' || this.state.view === 'find')) {
      // Keep the current map position when feedback changes the height of the quiz panel.
      const scale = this.transform.k * oldFit.k / this.fit.k;
      const [originX, originY] = this.transform.apply([oldFit.x, oldFit.y]);
      this.selection.call(this.behavior.transform, zoomIdentity.translate(originX - this.fit.x * scale, originY - this.fit.y * scale).scale(scale));
    } else if (this.state.active && (this.state.view === 'identify' || this.state.answer === 'wrong')) {
      this.focus(this.state.active);
    } else this.reset();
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
    this.svg.classList.toggle('performance-map', !!state.performance);
    if (redraw) this.drawChoices();
    else { this.styleChoices(); this.positionAnchors(); }
  }

  private drawChoices() {
    this.choices.replaceChildren();
    this.markers.replaceChildren();
    this.foreground.replaceChildren();
    this.raised = undefined;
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
    this.anchorScale = NaN;
    this.names.replaceChildren();
    this.nameAnchors = this.state.ids.map(id => {
      const node = element('text');
      node.textContent = unitsById.get(id)!.name;
      this.names.append(node);
      const shape = this.targets.get(id)!.querySelector<SVGPathElement>('.choice-fill');
      return { node, id, shape, xy: this.projection(this.data.labels[id])! };
    });
    this.positionAnchors();
    this.styleChoices();
  }

  private makeTarget(id: string) {
    const group = element('g');
    const unit = unitsById.get(id)!;
    group.style.setProperty('--catalog-color', unit.color);
    group.classList.add('map-choice');
    group.dataset.choice = id;
    group.dataset.level = unit.level;
    this.targets.set(id, group);
    return group;
  }

  private styleChoices() {
    const select = this.canSelect();
    const performance = this.state.performance;
    const focus = this.focused && this.targets.has(this.focused) ? this.focused : this.state.ids[0];
    this.state.ids.forEach((id, index) => {
      const node = this.targets.get(id);
      if (!node) return;
      const active = this.state.active === id;
      const accuracy = performance?.get(id);
      if (performance) node.style.setProperty('--performance-color', accuracy === undefined ? 'var(--performance-unknown)' : `hsl(${accuracy * 1.35} 66% 49%)`);
      else node.style.removeProperty('--performance-color');
      node.classList.toggle('is-active', active);
      node.classList.toggle('is-tried', this.state.tried?.has(id) ?? false);
      node.classList.toggle('is-completed', !active && (this.state.completed?.has(id) ?? false));
      node.classList.toggle('is-correct', active && this.state.answer === 'correct');
      node.classList.toggle('is-revealed', active && this.state.answer === 'wrong');
      node.classList.toggle('is-interactive', select);
      if (select) {
        node.setAttribute('tabindex', focus === id ? '0' : '-1');
        node.setAttribute('role', 'button');
        const label = this.state.view === 'learn' ? unitsById.get(id)!.name : `Tvar ${index + 1}`;
        const progress = accuracy === undefined ? 'bez odpovědí v posledních pěti výskytech' : `${accuracy} % za posledních pět výskytů`;
        node.setAttribute('aria-label', performance ? `${label}, ${progress}` : label);
      } else {
        node.removeAttribute('tabindex');
        node.removeAttribute('role');
        node.removeAttribute('aria-label');
      }
    });
    const foregroundId = this.state.active ?? Array.from(this.state.tried ?? []).at(-1);
    const foreground = foregroundId ? this.targets.get(foregroundId) : undefined;
    if (foreground === this.raised?.node) return;
    if (this.raised) {
      const { node, layer, next } = this.raised;
      layer.insertBefore(node, next);
      this.raised = undefined;
    }
    if (foreground) {
      const layer = foreground.classList.contains('choice-pin') ? this.markers : this.choices;
      this.raised = { node: foreground, layer, next: foreground.nextElementSibling };
      this.foreground.append(foreground);
    }
  }

  private positionAnchors() {
    const scale = this.transform.k * this.fit.k;
    if (this.anchorScale !== scale) {
      for (const { node, xy: [x, y] } of this.anchors) {
        node.setAttribute('transform', `translate(${x},${y}) scale(${1 / scale})`);
      }
      this.anchorScale = scale;
    }
    const visible = this.state.view === 'learn' && this.transform.k >= 3.25;
    this.names.style.visibility = visible ? 'visible' : 'hidden';
    if (!visible) return;
    const occupied: { x: number; y: number; width: number }[] = [];
    const active = this.state.active;
    const anchors = active ? [...this.nameAnchors].sort((a, b) => Number(b.id === active) - Number(a.id === active)) : this.nameAnchors;
    for (const label of anchors) {
      const { node, xy, shape } = label;
      const width = label.width ??= node.getComputedTextLength();
      const [x, y] = this.transform.apply(this.fit.apply(xy));
      const offset = shape ? 0 : -16;
      const baseline = y + offset;
      const hidden = x < -width || x > this.width + width || baseline < 0 || baseline > this.height ||
        occupied.some(other => Math.abs(baseline - other.y) < 17 && Math.abs(x - other.x) < (width + other.width) / 2 + 5) ||
        !fitsLabel(label, width, this.transform.k, this.fit.k);
      node.style.display = hidden ? 'none' : '';
      if (hidden) continue;
      occupied.push({ x, y: baseline, width });
      node.setAttribute('transform', `translate(${xy}) scale(${1 / scale}) translate(0,${offset})`);
    }
  }

  setCityNames(visible: boolean) {
    this.svg.dataset.cityNames = String(visible);
  }

  scale(amount: number) {
    const { left, right, top, bottom } = this.frame;
    this.selection.call(this.behavior.scaleBy, amount, [(left + right) / 2, (top + bottom) / 2]);
  }

  reset() {
    this.selection.call(this.behavior.transform, zoomIdentity);
  }

  showQuestion(id: string) {
    this.refreshLayout();
    this.focus(id, true);
  }

  prepareFindQuestion(center: boolean) {
    this.refreshLayout();
    if (center) this.reset();
    else this.selection.interrupt();
  }

  focus(id: string, animate = false) {
    const geometry = this.data.units[id];
    if (!geometry || this.width <= 1) return;
    const [start, end] = this.path.bounds(geometry);
    const [x0, y0] = this.fit.apply(start);
    const [x1, y1] = this.fit.apply(end);
    const { left, top, right, bottom } = this.frame;
    const scale = Math.max(1, Math.min(7, 0.6 / Math.max((x1 - x0) / (right - left), (y1 - y0) / (bottom - top), 0.09)));
    const target = zoomIdentity.translate((left + right) / 2, (top + bottom) / 2)
      .scale(scale).translate(-(x0 + x1) / 2, -(y0 + y1) / 2);
    const destination = scale === 1 ? zoomIdentity : target;
    if (animate && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      this.selection.interrupt().transition().duration(780).call(this.behavior.transform, destination, [(left + right) / 2, (top + bottom) / 2]);
    } else this.selection.call(this.behavior.transform, destination);
  }
}
