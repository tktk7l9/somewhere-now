// The map. It is the lead, and at the same time the only guide.
//
// Plain OSM is too bright for the shadow of night to show, so the tiles are moved toward chart
// colors with CSS (.leaflet-tile-pane in styles.css). On top of that goes the night-side polygon
// cut along the line of solar altitude 0° = the signature of this app.

import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { MarkerClusterGroup } from "leaflet.markercluster";

import type { Cam, PublicCamState } from "../domain/cams";
import { coalesced, sameItems } from "../domain/coalesce";
import { coveringZoom, INITIAL_VIEW, type MapViewport } from "../domain/mapView";
import { nightPolygon, terminatorLine } from "../domain/terminator";
import { camName, clusterLabel } from "./i18n";
import { pinHtml } from "./pin";
import type { Lang } from "../domain/weather";

/** The duration over which night flows in during the intro, and how far it rewinds. */
const INTRO_MS = 1100;
const INTRO_LOOKBACK_HOURS = 6;
/** Hit box of a single pin. The visible dot is centered inside it (`.leaflet-marker-icon > .pin`). */
const PIN_TARGET_PX = 24;

export interface MapView {
  setStates(states: ReadonlyMap<string, PublicCamState>): void;
  setVisible(cams: readonly Cam[]): void;
  setSelected(camIds: readonly string[]): void;
  setLang(lang: Lang): void;
  focus(cam: Cam): void;
  goTo(view: MapViewport): void;
  drawTerminator(at: Date): void;
  playIntro(now: Date): void;
  invalidate(): void;
}

export function createMapView(
  container: HTMLElement,
  cams: readonly Cam[],
  lang: Lang,
  onSelect: (camId: string) => void,
  /**
   * The height (px) by which the panel rising from the bottom covers the lower edge of the map. 0
   * on screens laid out side by side.
   */
  obscuredBottom: () => number = () => 0,
): MapView {
  // The lowest zoom at which one copy of the world covers the box. Without this floor, wide
  // screens show a band of background colour left and right of the map (top and bottom when
  // portrait). While the box is still display:none and has no size, it starts at
  // INITIAL_VIEW.zoom and invalidate() corrects it.
  const initialZoom = coveringZoom(container.clientWidth, container.clientHeight);

  const map = L.map(container, {
    // index.html preloads the tiles of this initial view (domain/mapView.ts). Zooming to fit the
    // box keeps the tile level at round(zoom), so a stage up to 1,448px stays at z2 = the preload
    // still applies.
    center: INITIAL_VIEW.center,
    zoom: initialZoom,
    minZoom: initialZoom,
    maxZoom: 16,
    // The top left is the place of the signature (share of night), so the controls move to the top
    // right.
    zoomControl: false,
    worldCopyJump: false,
    // The night polygon covers only a single world, so the map stays at a single world too.
    maxBounds: L.latLngBounds([-85, -180], [85, 180]),
    maxBoundsViscosity: 1,
  });

  L.control.zoom({ position: "topright" }).addTo(map);

  L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
    maxZoom: 19,
    // Stay at a single world. Without cutting bounds it fetches nonexistent tiles at the edges and
    // 400s line up.
    noWrap: true,
    bounds: L.latLngBounds([-85.06, -180], [85.06, 180]),
  }).addTo(map);

  const shade = L.polygon([], {
    className: "night-shade",
    stroke: false,
    fillColor: "#050c14",
    fillOpacity: 0.6,
    interactive: false,
  }).addTo(map);

  // The shadow alone blurs the boundary, so the sunrise/sunset line itself is drawn thin.
  const line = L.polyline([], {
    className: "terminator",
    color: "#ffb94a",
    weight: 1,
    opacity: 0.42,
    interactive: false,
  }).addTo(map);

  let currentLang = lang;

  // markercluster 2 animates in script, so there is no stylesheet to import; the default icon
  // styles (MarkerCluster.Default.css) are not needed because iconCreateFunction draws our own.
  const cluster = new MarkerClusterGroup({
    maxClusterRadius: 44,
    showCoverageOnHover: false,
    // The cluster is a button named for screen readers; the default name is English ("N markers").
    clusterLabel: (group) => clusterLabel(group.getChildCount(), currentLang),
    iconCreateFunction: (group) => {
      const children = group.getAllChildMarkers();
      const live = children.some((m) => m.options.icon?.options.className === "is-live");
      return L.divIcon({
        html: `<span class="cluster${live ? " cluster--live" : ""}">${children.length}</span>`,
        className: "",
        iconSize: [30, 30],
      });
    },
  });
  // markercluster 2 ships types written for Leaflet 2, which do not line up with @types/leaflet
  // 1.9 at the Layer boundary; at runtime it supports Leaflet 1.9 (its README), so cast there only.
  map.addLayer(cluster as unknown as L.Layer);

  const markers = new Map<string, { cam: Cam; marker: L.Marker }>();
  let states: ReadonlyMap<string, PublicCamState> = new Map();
  let selected: ReadonlySet<string> = new Set();
  let visible: readonly Cam[] = cams;

  function iconFor(cam: Cam): L.DivIcon {
    const status = states.get(cam.id)?.status;
    return L.divIcon({
      html: pinHtml(status, selected.has(cam.id)),
      // To change the cluster look by whether it has live cameras, carry the state on the icon.
      className: status === "live" ? "is-live" : "",
      // The dot stays 13px; the box around it is the 24px minimum target (WCAG 2.2 2.5.8, SHIG 78).
      // Two single pins are never closer than the 44px cluster radius, so boxes do not overlap.
      iconSize: [PIN_TARGET_PX, PIN_TARGET_PX],
      iconAnchor: [PIN_TARGET_PX / 2, PIN_TARGET_PX / 2],
    });
  }

  // Even when the 4 setters are called in a row, there is 1 redraw. Rebuilding the markers for
  // 5,720 cameras every time means discarding and creating over 20,000 in a single update.
  const requestRender = coalesced(() => render());

  /** The camera whose pin has keyboard focus, so a rebuild can hand focus to its new pin. */
  function focusedCamId(): string | undefined {
    const active = document.activeElement;
    if (active === null) return undefined;
    for (const [id, { marker }] of markers) if (marker.getElement() === active) return id;
    return undefined;
  }

  function render(): void {
    // Rebuilding swaps every pin element. Pressing Enter on a pin selects it and triggers this
    // rebuild, which used to drop focus to <body> and send a keyboard user back to the top of
    // the page (WCAG 2.4.3, SHIG 94).
    const refocus = focusedCamId();
    cluster.clearLayers();
    markers.clear();
    // Calling addLayer one camera at a time rebuilds the clusters each time, which at 5,720 cameras
    // becomes a freeze of several hundred ms. Passing them together lets it build in one batch
    // internally.
    const batch: L.Marker[] = [];
    for (const cam of visible) {
      const marker = L.marker([cam.lat, cam.lng], {
        icon: iconFor(cam),
        title: camName(cam.name, currentLang),
        alt: camName(cam.name, currentLang),
        keyboard: true,
      });
      marker.on("click", () => onSelect(cam.id));
      // Leaflet gives the pin tabindex and role="button" but never turns Enter into a click
      // (only clusters handle keypress). Without this, a keyboard user can reach every pin and
      // open none of them (SHIG 94).
      marker.on("keydown", (event) => {
        const key = (event as L.LeafletKeyboardEvent).originalEvent.key;
        if (key !== "Enter" && key !== " ") return;
        (event as L.LeafletKeyboardEvent).originalEvent.preventDefault();
        onSelect(cam.id);
      });
      markers.set(cam.id, { cam, marker });
      batch.push(marker);
    }
    cluster.addLayers(batch);
    if (refocus !== undefined) markers.get(refocus)?.marker.getElement()?.focus({ preventScroll: true });
  }

  render();

  let here: L.Marker | null = null;

  function paintHere(lat: number, lng: number): void {
    if (here !== null) {
      here.setLatLng([lat, lng]);
      return;
    }
    here = L.marker([lat, lng], {
      icon: L.divIcon({
        html: '<span class="here"></span>',
        className: "here-wrap",
        iconSize: [15, 15],
        iconAnchor: [7.5, 7.5],
      }),
      interactive: false,
      keyboard: false,
      zIndexOffset: 400,
    }).addTo(map);
  }

  /**
   * Shift the map center south by only half the covered height = the aim comes to the middle of the
   * visible side. Adding in latitude drifts at high latitudes, so convert to pixels first and add
   * there.
   */
  function aimAt(lat: number, lng: number, zoom: number): L.LatLng {
    const hidden = obscuredBottom();
    if (hidden < 8) return L.latLng(lat, lng);
    const point = map.project([lat, lng], zoom).add(new L.Point(0, hidden / 2));
    return map.unproject(point, zoom);
  }

  function fly(lat: number, lng: number, zoom: number): void {
    // No flight under prefers-reduced-motion, and none while the map is hidden behind the globe:
    // flyTo has no size to animate over there and throws "Invalid LatLng (NaN, NaN)" on every
    // frame ("Where I am" on the globe after a window resize).
    const still =
      container.clientWidth === 0 || matchMedia("(prefers-reduced-motion: reduce)").matches;
    const target = aimAt(lat, lng, zoom);
    if (still) map.setView(target, zoom, { animate: false });
    else map.flyTo(target, zoom, { duration: 0.8 });
  }

  return {
    // Every screen update calls all the setters. Rebuilding 5,700 pins freezes a phone for a
    // moment and folds an opened-up cluster, so it happens only when something changed: the clock
    // tick, the sound switch and a favorite leave the pins alone.
    setStates(next) {
      if (next === states) return;
      states = next;
      requestRender();
    },
    setVisible(next) {
      if (sameItems(visible, next)) return;
      visible = next;
      requestRender();
    },
    setSelected(camIds) {
      const next = new Set(camIds);
      const changed = [...selected, ...next].filter((id) => selected.has(id) !== next.has(id));
      selected = next;
      // Only the pins that gain or lose the ring are repainted, in place.
      for (const id of changed) {
        const entry = markers.get(id);
        if (entry !== undefined) entry.marker.setIcon(iconFor(entry.cam));
      }
    },
    setLang(next) {
      if (next === currentLang) return;
      currentLang = next;
      requestRender();
    },
    focus(cam) {
      fly(cam.lat, cam.lng, Math.max(map.getZoom(), 6));
    },
    goTo(view) {
      const [lat, lng] = view.center;
      paintHere(lat, lng);
      fly(lat, lng, view.zoom);
    },
    drawTerminator(at) {
      shade.setLatLngs(nightPolygon(at, 1));
      line.setLatLngs(terminatorLine(at, 1));
    },
    playIntro(now) {
      const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
      if (reduced) {
        this.drawTerminator(now);
        return;
      }
      // Show night flowing in from the east, then settle at the current position.
      const from = now.getTime() - INTRO_LOOKBACK_HOURS * 3_600_000;
      const start = performance.now();
      const step = (frame: number): void => {
        const progress = Math.min(1, (frame - start) / INTRO_MS);
        // Decelerate more toward the end so it eases into the current time.
        const eased = 1 - (1 - progress) ** 3;
        this.drawTerminator(new Date(from + (now.getTime() - from) * eased));
        if (progress < 1) requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    },
    invalidate() {
      map.invalidateSize();
      // Recompute the floor when the box changes size. setMinZoom zooms in by itself when the
      // current zoom is below it.
      const size = map.getSize();
      const min = coveringZoom(size.x, size.y);
      if (min !== map.getMinZoom()) map.setMinZoom(min);
    },
  };
}
