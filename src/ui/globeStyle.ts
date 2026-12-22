// The map style of the globe. The flat map has place names and borders baked into the OSM raster.
// On the globe, relying on place in vector tiles loses names to collisions and glyphs. Borders,
// country names and major cities are always drawn from GeoJSON bundled from Natural Earth.

import type { ExpressionSpecification } from "maplibre-gl";

import atlas from "../data/globeAtlas.json";
import type { Lang } from "../domain/weather";

const LIT = "#ffb94a";
const INK = "#0b1620";
const INK_2 = "#132532";
const NIGHT = "#050c14";
const SPACE = "#02080c";
const BONE = "#e8e2d4";
const DIM = "#7e9099";
const PIN_RING = "#d8e0e4";
const HALO = "rgba(11, 22, 32, 0.82)";

export const GLOBE_TILES_ORIGIN = "https://tiles.openfreemap.org";
export const LABEL_LAYER_IDS = ["label-country", "label-city"] as const;

const GLOBE_SKY = {
  "sky-color": "#6a93a8",
  "horizon-color": "#b7cdd4",
  "fog-color": SPACE,
  "atmosphere-blend": ["interpolate", ["linear"], ["zoom"], 0, 0.28, 3, 0.16, 6, 0],
};

const GLOBE_LIGHT = {
  anchor: "viewport",
  color: "#e8e2d4",
  intensity: 0.28,
  position: [1.15, 210, 30],
};

export type GlobeStyleJson = {
  version: 8;
  sources: Record<string, Record<string, unknown>>;
  layers: Array<Record<string, unknown> & { id: string; paint?: Record<string, unknown> }>;
  [key: string]: unknown;
};

function emptyCollection(): { type: "FeatureCollection"; features: never[] } {
  return { type: "FeatureCollection", features: [] };
}

/** The bundled GeoJSON has ja / en. Falls back to the language that exists. */
export function placeNameField(lang: Lang): ExpressionSpecification {
  if (lang === "ja") {
    return ["coalesce", ["get", "ja"], ["get", "en"]];
  }
  return ["coalesce", ["get", "en"], ["get", "ja"]];
}

const labelPaint = {
  "text-color": BONE,
  "text-opacity": 0.62,
  "text-halo-color": HALO,
  "text-halo-width": 1.05,
  "text-halo-blur": 0.4,
};

export function globeStyle(lang: Lang): GlobeStyleJson {
  const names = placeNameField(lang);
  return {
    version: 8,
    glyphs: `${GLOBE_TILES_ORIGIN}/fonts/{fontstack}/{range}.pbf`,
    projection: { type: "globe" },
    sky: GLOBE_SKY,
    light: GLOBE_LIGHT,
    sources: {
      ne2_shaded: {
        type: "raster",
        tiles: [`${GLOBE_TILES_ORIGIN}/natural_earth/ne2sr/{z}/{x}/{y}.png`],
        tileSize: 256,
        maxzoom: 6,
        attribution:
          '<a href="https://www.naturalearthdata.com/" target="_blank" rel="noopener">Natural Earth</a> <a href="https://openfreemap.org" target="_blank" rel="noopener">OpenFreeMap</a> Data from <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>',
      },
      openmaptiles: {
        type: "vector",
        url: `${GLOBE_TILES_ORIGIN}/planet`,
      },
      atlasBorders: { type: "geojson", data: atlas.borders },
      atlasCountries: { type: "geojson", data: atlas.countries },
      atlasCities: { type: "geojson", data: atlas.cities },
      night: { type: "geojson", data: emptyCollection() },
      terminator: { type: "geojson", data: emptyCollection() },
      cams: { type: "geojson", data: emptyCollection() },
    },
    layers: [
      {
        id: "background",
        type: "background",
        paint: { "background-color": INK_2 },
      },
      {
        id: "natural_earth",
        type: "raster",
        source: "ne2_shaded",
        paint: {
          "raster-opacity": ["interpolate", ["exponential", 1.5], ["zoom"], 0, 0.78, 6, 0.22],
          "raster-saturation": -0.22,
          "raster-contrast": 0.22,
          "raster-brightness-min": 0,
          "raster-brightness-max": 0.58,
          "raster-fade-duration": 0,
        },
      },
      {
        id: "water",
        type: "fill",
        source: "openmaptiles",
        "source-layer": "water",
        paint: { "fill-color": INK, "fill-antialias": false },
      },
      {
        id: "boundary-state",
        type: "line",
        source: "openmaptiles",
        "source-layer": "boundary",
        minzoom: 3,
        filter: [
          "all",
          ["match", ["to-number", ["get", "admin_level"]], [3, 4], true, false],
          ["!=", ["coalesce", ["to-number", ["get", "maritime"]], 0], 1],
        ],
        paint: {
          "line-color": DIM,
          "line-opacity": ["interpolate", ["linear"], ["zoom"], 3, 0.22, 6, 0.38],
          "line-width": ["interpolate", ["linear"], ["zoom"], 3, 0.35, 8, 0.7],
          "line-dasharray": [3, 2],
        },
      },
      {
        id: "boundary-city",
        type: "line",
        source: "openmaptiles",
        "source-layer": "boundary",
        minzoom: 6,
        filter: [
          "all",
          ["match", ["to-number", ["get", "admin_level"]], [5, 6, 7, 8, 9], true, false],
          ["!=", ["coalesce", ["to-number", ["get", "maritime"]], 0], 1],
        ],
        paint: {
          "line-color": DIM,
          "line-opacity": ["interpolate", ["linear"], ["zoom"], 6, 0.18, 10, 0.32],
          "line-width": ["interpolate", ["linear"], ["zoom"], 6, 0.3, 11, 0.55],
          "line-dasharray": [1.5, 2],
        },
      },
      {
        id: "night-shade",
        type: "fill",
        source: "night",
        paint: {
          "fill-color": NIGHT,
          "fill-opacity": 0.5,
          "fill-antialias": false,
        },
      },
      {
        id: "terminator",
        type: "line",
        source: "terminator",
        paint: {
          "line-color": LIT,
          "line-width": 1.15,
          "line-opacity": 0.45,
        },
      },
      {
        id: "boundary-country",
        type: "line",
        source: "atlasBorders",
        paint: {
          "line-color": DIM,
          "line-opacity": 0.42,
          "line-width": ["interpolate", ["linear"], ["zoom"], 0, 0.45, 3, 0.7, 6, 1],
        },
      },
      {
        id: "label-country",
        type: "symbol",
        source: "atlasCountries",
        maxzoom: 7,
        filter: ["<=", ["get", "rank"], 5],
        layout: {
          "text-field": names,
          "text-font": ["Noto Sans Regular"],
          "text-size": ["interpolate", ["linear"], ["zoom"], 0, 10, 2.8, 12.5, 5, 15],
          "text-max-width": 8,
          "text-padding": 4,
          "text-letter-spacing": 0.04,
          "text-anchor": "center",
          "text-pitch-alignment": "viewport",
          "text-allow-overlap": true,
          "symbol-sort-key": ["get", "rank"],
        },
        paint: labelPaint,
      },
      {
        id: "label-city",
        type: "symbol",
        source: "atlasCities",
        minzoom: 3,
        maxzoom: 12,
        filter: ["any", ["<=", ["get", "rank"], 2], ["==", ["get", "capital"], 1]],
        layout: {
          "text-field": names,
          "text-font": ["Noto Sans Regular"],
          "text-size": ["interpolate", ["linear"], ["zoom"], 3, 10, 6, 12, 9, 14],
          "text-max-width": 8,
          "text-padding": 4,
          "text-offset": [0, 0.85],
          "text-anchor": "top",
          "text-pitch-alignment": "viewport",
          "symbol-sort-key": ["get", "rank"],
        },
        paint: { ...labelPaint, "text-opacity": 0.55 },
      },
      {
        id: "cams-glow",
        type: "circle",
        source: "cams",
        filter: ["==", ["get", "status"], "live"],
        paint: {
          "circle-pitch-alignment": "viewport",
          "circle-radius": ["interpolate", ["linear"], ["zoom"], 0.6, 7, 2.8, 11, 8, 14],
          "circle-color": LIT,
          "circle-opacity": 0.22,
          "circle-stroke-width": 0,
        },
      },
      {
        id: "cams-point",
        type: "circle",
        source: "cams",
        // Many cameras share one coordinate and the globe has no clusters. The one that is open,
        // then the live ones, are drawn on top, so a press on the pile reaches something to watch.
        layout: {
          "circle-sort-key": [
            "case",
            [">", ["get", "selected"], 0],
            2,
            ["==", ["get", "status"], "live"],
            1,
            0,
          ],
        },
        paint: {
          "circle-pitch-alignment": "viewport",
          "circle-radius": [
            "interpolate",
            ["linear"],
            ["zoom"],
            0.6,
            ["case", [">", ["get", "selected"], 0], 5.5, 3.5],
            2.8,
            ["case", [">", ["get", "selected"], 0], 10, 6.5],
            8,
            ["case", [">", ["get", "selected"], 0], 12, 7],
          ],
          "circle-color": ["case", ["==", ["get", "status"], "live"], LIT, INK],
          "circle-stroke-width": 1.75,
          "circle-stroke-color": ["case", ["==", ["get", "status"], "live"], LIT, PIN_RING],
          "circle-opacity": [
            "case",
            ["any", ["==", ["get", "status"], "offline"], ["==", ["get", "status"], "blocked"]],
            0.42,
            1,
          ],
          "circle-stroke-opacity": [
            "case",
            ["any", ["==", ["get", "status"], "offline"], ["==", ["get", "status"], "blocked"]],
            0.55,
            1,
          ],
        },
      },
    ],
  };
}
