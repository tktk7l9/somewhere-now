// The globe. Separate from the flat map (Leaflet), it puts the same day/night boundary on a sphere.
//
// Uses the MapLibre globe projection. The flat map gets its chart colors from OSM raster + a CSS
// filter. A CSS filter over the whole canvas would invert even the shadow of night, so it cannot be
// used. Country names and borders are drawn from the bundled Natural Earth GeoJSON. Relying on
// place in vector tiles loses them to collisions and glyphs.
// MapLibre itself is a dynamic import. Loaded up front, it crashes at module evaluation in
// unsupported environments and never reaches the code that shows the notice.

import type { GeoJSONSource, StyleSpecification } from "maplibre-gl";

import type { Cam, PublicCamState } from "../domain/cams";
import { coalesced, sameItems } from "../domain/coalesce";
import { GLOBE_MIN_ZOOM, globeZoomFor, INITIAL_VIEW, type MapViewport } from "../domain/mapView";
import { nightPolygonGeoJSON, terminatorLineGeoJSON } from "../domain/terminator";
import type { Lang } from "../domain/weather";
import { globeStyle, LABEL_LAYER_IDS, placeNameField, type GlobeStyleJson } from "./globeStyle";
import { t } from "./i18n";

/** The layers a camera is drawn on: the dot, and the glow around a live one. */
const PIN_LAYER_IDS = ["cams-point", "cams-glow"];

export interface GlobeView {
  setStates(states: ReadonlyMap<string, PublicCamState>): void;
  setVisible(cams: readonly Cam[]): void;
  setSelected(camIds: readonly string[]): void;
  setLang(lang: Lang): void;
  focus(cam: Cam): void;
  goTo(view: MapViewport): void;
  drawTerminator(at: Date): void;
  invalidate(): void;
}

function isGpuFailure(error: unknown): boolean {
  return error instanceof Error && /WebGL2 is required|GPUNotInitialized|GPUInitialization/i.test(
    error.message,
  );
}

export function createUnsupportedView(container: HTMLElement, lang: Lang): GlobeView {
  let currentLang = lang;
  const paint = (): void => {
    const message = document.createElement("p");
    message.className = "globe__unsupported";
    message.textContent = t("globeUnsupported", currentLang);
    container.replaceChildren(message);
  };
  paint();
  return {
    setStates() {},
    setVisible() {},
    setSelected() {},
    setLang(next) {
      currentLang = next;
      paint();
    },
    focus() {},
    goTo() {},
    drawTerminator() {},
    invalidate() {},
  };
}

export function prefetchGlobeRuntime(): void {
  if (document.querySelector("link[data-globe-preconnect]") === null) {
    const link = document.createElement("link");
    link.rel = "preconnect";
    link.href = "https://tiles.openfreemap.org";
    link.crossOrigin = "anonymous";
    link.dataset["globePreconnect"] = "1";
    document.head.appendChild(link);
  }
  void import("maplibre-gl");
  void import("maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url");
  void import("maplibre-gl/dist/maplibre-gl.css");
}

export async function createGlobeView(
  container: HTMLElement,
  cams: readonly Cam[],
  lang: Lang,
  onSelect: (camId: string) => void,
  /**
   * The height (px) by which the panel rising from the bottom covers the lower edge of the sphere.
   * 0 on screens laid out side by side.
   */
  obscuredBottom: () => number = () => 0,
): Promise<GlobeView> {
  try {
    const maplibre = await import("maplibre-gl");
    // Vite cannot resolve the file next to the worker from import.meta.url. GeoJSON (pins, night)
    // stays waiting for the worker and only the sphere remains, empty.
    const { default: workerUrl } = await import("maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url");
    maplibre.setWorkerUrl(workerUrl);
    await import("maplibre-gl/dist/maplibre-gl.css");
    container.replaceChildren();
    return mountGlobe(maplibre, container, cams, lang, onSelect, globeStyle(lang), obscuredBottom);
  } catch {
    return createUnsupportedView(container, lang);
  }
}

function mountGlobe(
  maplibre: typeof import("maplibre-gl"),
  container: HTMLElement,
  cams: readonly Cam[],
  lang: Lang,
  onSelect: (camId: string) => void,
  style: GlobeStyleJson,
  obscuredBottom: () => number,
): GlobeView {
  const [lat, lng] = INITIAL_VIEW.center;
  const MapLibreMap = maplibre.Map;
  const { NavigationControl } = maplibre;

  const map = new MapLibreMap({
    container,
    style: style as StyleSpecification,
    center: [lng, lat],
    // Fit the size of the sphere to the short edge of the screen. With a fixed zoom, on a narrow
    // screen the sphere gets bigger than the screen and does not look like a globe.
    zoom: globeZoomFor(
      container.clientWidth || window.innerWidth,
      container.clientHeight || window.innerHeight,
    ),
    pitch: 18,
    minZoom: GLOBE_MIN_ZOOM,
    maxZoom: 16,
    fadeDuration: 0,
    localIdeographFontFamily: false,
    refreshExpiredTiles: false,
    attributionControl: { compact: true },
    maplibreLogo: false,
    renderWorldCopies: false,
    canvasContextAttributes: {
      antialias: true,
      failIfMajorPerformanceCaveat: false,
    },
  });

  map.addControl(new NavigationControl({ showCompass: true, visualizePitch: false }), "top-right");

  let states: ReadonlyMap<string, PublicCamState> = new Map();
  let selected: ReadonlySet<string> = new Set();
  let currentLang = lang;
  let visible: readonly Cam[] = cams;
  let ready = false;
  let failed = false;
  const queued: Array<() => void> = [];

  function whenReady(fn: () => void): void {
    if (failed) return;
    if (ready) fn();
    else queued.push(fn);
  }

  /** Raise the aim by only half the covered height = it comes to the middle of the visible side. */
  function aimOffset(): [number, number] {
    const hidden = obscuredBottom();
    return hidden < 8 ? [0, 0] : [0, -hidden / 2];
  }

  function markReady(): void {
    if (failed || ready) return;
    ready = true;
    for (const fn of queued) fn();
    queued.length = 0;
    syncSize();
    requestAnimationFrame(syncSize);
  }

  function failGpu(): void {
    if (failed) return;
    failed = true;
    queued.length = 0;
    try {
      map.remove();
    } catch {
      // If the context is already dead, showing the message is enough.
    }
    createUnsupportedView(container, currentLang);
  }

  map.on("style.load", () => {
    map.setProjection({ type: "globe" });
    // On the globe, `load` sometimes never comes while waiting for raster tiles. The sources are
    // usable once the style is in, so the pins go in here.
    markReady();
  });
  map.on("load", markReady);
  if (map.isStyleLoaded()) markReady();

  map.on("error", (event) => {
    if (isGpuFailure(event.error)) failGpu();
  });

  function source(id: "night" | "terminator" | "cams"): GeoJSONSource {
    return map.getSource(id) as GeoJSONSource;
  }

  function paintCams(): void {
    source("cams").setData({
      type: "FeatureCollection",
      features: visible.map((cam) => ({
        type: "Feature" as const,
        properties: {
          id: cam.id,
          status: states.get(cam.id)?.status ?? "",
          selected: selected.has(cam.id) ? 1 : 0,
        },
        geometry: { type: "Point" as const, coordinates: [cam.lng, cam.lat] },
      })),
    });
  }

  function paintTerminator(at: Date): void {
    source("night").setData({
      type: "Feature",
      properties: {},
      geometry: nightPolygonGeoJSON(at, 1),
    });
    source("terminator").setData({
      type: "Feature",
      properties: {},
      geometry: terminatorLineGeoJSON(at, 1),
    });
  }

  function syncSize(): void {
    if (failed) return;
    map.resize();
    map.triggerRepaint();
  }

  // One listener over both layers. With one per layer, a press on a live pin (dot and glow) ran
  // onSelect twice: the camera opened and closed again, or a neighbour's glow closed it instead.
  // features[0] is the topmost hit, so the dot wins over the glow.
  map.on("click", PIN_LAYER_IDS, (event) => {
    const id = event.features?.[0]?.properties?.["id"];
    if (typeof id === "string") onSelect(id);
  });
  map.on("mouseenter", PIN_LAYER_IDS, () => {
    map.getCanvas().style.cursor = "pointer";
  });
  map.on("mouseleave", PIN_LAYER_IDS, () => {
    map.getCanvas().style.cursor = "";
  });

  // Same as the map side: coalesce setters called in a row into 1 repaint.
  const requestPaint = coalesced(() => whenReady(paintCams));

  whenReady(() => {
    paintCams();
    paintTerminator(new Date());
  });

  return {
    // Every screen update calls all the setters. Without a change there is nothing to repaint, so
    // the clock tick does not send 5,700 points to the worker again.
    setStates(next) {
      if (next === states) return;
      states = next;
      requestPaint();
    },
    setVisible(next) {
      if (sameItems(visible, next)) return;
      visible = next;
      requestPaint();
    },
    setSelected(camIds) {
      if (sameItems([...selected], camIds)) return;
      selected = new Set(camIds);
      requestPaint();
    },
    setLang(next) {
      if (next === currentLang) return;
      currentLang = next;
      if (failed) createUnsupportedView(container, currentLang);
      else {
        whenReady(() => {
          const field = placeNameField(currentLang);
          for (const id of LABEL_LAYER_IDS) {
            if (map.getLayer(id)) map.setLayoutProperty(id, "text-field", field);
          }
        });
      }
    },
    focus(cam) {
      whenReady(() => {
        // Same rule as goTo: no flight under prefers-reduced-motion.
        const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
        map.flyTo({
          center: [cam.lng, cam.lat],
          zoom: Math.max(map.getZoom(), 4),
          offset: aimOffset(),
          duration: reduced ? 0 : 800,
        });
      });
    },
    goTo(view) {
      whenReady(() => {
        const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
        map.flyTo({
          center: [view.center[1], view.center[0]],
          zoom: view.zoom,
          offset: aimOffset(),
          duration: reduced ? 0 : 800,
        });
      });
    },
    drawTerminator(at) {
      whenReady(() => paintTerminator(at));
    },
    invalidate() {
      syncSize();
    },
  };
}
