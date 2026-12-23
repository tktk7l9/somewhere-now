// The right panel. It puts the video of the selected camera next to the "now" of that place.
//
// Rebuilding the iframe on every redraw stops the stream and reconnects it, so the diff is taken by
// camera id and cards that stay are not touched.

import { minutesUntil, nextSunEvent } from "../astro/sunEvents";
import type { Cam, PublicCamState } from "../domain/cams";
import { canPlay, isInOrbit, resolvedVideoId, youtubeLink } from "../domain/cams";
import { focusWasLost } from "../domain/focus";
import { formatLocalTime, utcOffsetLabel } from "../domain/localTime";
import { weatherIcon, weatherLabel, type Lang, type Weather } from "../domain/weather";
import { fetchPlaceOverview, fetchWeather } from "../api/client";
import {
  camName,
  categoryLabel,
  countryName,
  statusLabel,
  sunEventText,
  t,
  viewersText,
} from "./i18n";
import { keyed, rebuildKeepingFocus } from "./keepFocus";
import { mountPinLegend } from "./pin";
import { createFallback, mountPlayer, type PlayerHandle } from "./player";

export interface PanelHandlers {
  onToggleSound(): void;
  onToggleFavorite(camId: string): void;
  onClose(camId: string): void;
  onFocus(camId: string): void;
  onUnplayable(camId: string): void;
  /** Leaves a camera with nothing to play for the nearest live one (SHIG 55, 60). */
  onWatchNearest(camId: string): void;
  /** The way out of an empty result: turns every filter off (SHIG 55, 60). */
  onClearFilters(): void;
  /** Asks for the camera list again after it failed to load. */
  onReload(): void;
}

export interface PanelContext {
  lang: Lang;
  now: Date;
  states: ReadonlyMap<string, PublicCamState>;
  favoriteIds: ReadonlySet<string>;
  /**
   * Whether sound may play. Default is false (it is opened between tasks at work, so avoid
   * accidents).
   */
  soundOn: boolean;
  /** Whether some live camera can stand in for this one. */
  hasLiveNearby(camId: string): boolean;
}

/** A distinction for telling the reason apart when nothing can be shown. */
export type EmptyReason = "none" | "noMatch" | "watching" | "notLoaded";

interface Card {
  root: HTMLElement;
  frame: HTMLElement;
  fallback: HTMLElement | null;
  /** What `fallback` currently says, so a redraw leaves an unchanged one (and its focus) alone. */
  fallbackKey: string;
  /** The player opened before the state was known, so it may be showing a dead stream. */
  unverified: boolean;
  /** The stream the player reported as unplayable. It is not opened again. */
  failedVideoId: string | null;
  title: HTMLElement;
  sub: HTMLElement;
  readout: HTMLElement;
  overview: HTMLElement;
  actions: HTMLElement;
  player: PlayerHandle | null;
  overviewKey: string;
  /** The last weather that arrived, shown until a newer one does. */
  weather: Weather | null;
}

/** The surface when nothing is selected. Holds only what to do next and how to read the pins. */
function emptyState(reason: EmptyReason, lang: Lang, handlers: PanelHandlers): HTMLElement {
  const el = document.createElement("div");
  el.className = "panel__empty";

  if (reason === "noMatch" || reason === "notLoaded") {
    const p = document.createElement("p");
    p.textContent = t(reason === "noMatch" ? "noMatch" : "camsFailed", lang);
    el.append(
      p,
      reason === "noMatch"
        ? chip(t("clearFilters", lang), () => handlers.onClearFilters())
        : chip(t("reload", lang), () => handlers.onReload()),
    );
    return el;
  }

  const h = document.createElement("h2");
  h.textContent = t("emptyTitle", lang);

  const body = document.createElement("p");
  body.textContent = t(reason === "watching" ? "watchingHint" : "emptyBody", lang);

  const legend = document.createElement("div");
  legend.className = "legend legend--panel";
  mountPinLegend(legend, lang);

  el.append(h, body, legend);
  return el;
}

function chip(label: string, onClick: () => void, pressed?: boolean): HTMLButtonElement {
  const button = document.createElement("button");
  button.className = "chip";
  button.type = "button";
  button.textContent = label;
  if (pressed !== undefined) button.setAttribute("aria-pressed", String(pressed));
  button.addEventListener("click", onClick);
  return button;
}

/** When the light changes next at the camera's place, in its local time. */
function sunLine(cam: Cam, ctx: PanelContext): string {
  const { kind, at } = nextSunEvent(ctx.now, cam);
  if (at === null) return t(kind === "sunrise" ? "sunStaysDown" : "sunStaysUp", ctx.lang);
  return sunEventText(kind, formatLocalTime(at, cam.timeZone), minutesUntil(ctx.now, at), ctx.lang);
}

export function createPanel(container: HTMLElement, handlers: PanelHandlers) {
  // Only the 1 lead stream plays. Multi-screen is unified into "並べて見る" (Video wall).
  //
  // Important: an iframe reloads when it is removed from the DOM once and put back. Re-appending on
  // every redraw reconnects the stream, and also becomes an infinite loop of error -> redraw ->
  // reload -> error (measured: the tab crashed). So the position is fixed and it is swapped only
  // when the lead changes.
  const cardHost = document.createElement("div");
  const listHost = document.createElement("div");
  // The width handle should stay fixed to the panel itself, so only the content scrolls.
  const scroll = document.createElement("div");
  scroll.className = "panel__scroll";
  scroll.append(cardHost, listHost);
  container.append(scroll);

  let current: { camId: string; card: Card } | null = null;
  /** The cameras of the last update, to tell a switch of the lead from a close. */
  let shown: readonly string[] = [];
  /** What the empty surface currently says, so a redraw leaves an unchanged one alone. */
  let emptyKey = "";

  function buildCard(cam: Cam, ctx: PanelContext, focused: boolean): Card {
    const root = document.createElement("article");
    root.className = "card";

    const frame = document.createElement("div");
    frame.className = "card__frame";
    root.append(frame);

    const bodyEl = document.createElement("div");
    bodyEl.className = "card__body";

    const title = document.createElement("h2");
    title.className = "card__title";
    title.textContent = camName(cam.name, ctx.lang);
    // Reachable by script only: focus lands here when the lead is switched (see update).
    title.tabIndex = -1;

    const sub = document.createElement("p");
    sub.className = "card__sub";
    sub.textContent = `${categoryLabel(cam.category, ctx.lang)} · ${countryName(cam.country, ctx.lang)}`;

    const readout = document.createElement("div");
    readout.className = "readout";

    const overview = document.createElement("div");
    overview.className = "card__overview";

    const actions = document.createElement("div");
    actions.className = "card__actions";

    bodyEl.append(title, sub, readout, overview, actions);
    root.append(bodyEl);

    const card: Card = {
      root,
      frame,
      fallback: null,
      fallbackKey: "",
      unverified: false,
      failedVideoId: null,
      title,
      sub,
      readout,
      overview,
      actions,
      player: null,
      overviewKey: "",
      weather: null,
    };
    syncFrame(card, cam, ctx, focused);
    return card;
  }

  function startPlayer(card: Card, cam: Cam, ctx: PanelContext, focused: boolean): void {
    const state = ctx.states.get(cam.id);
    const videoId = resolvedVideoId(cam, state);
    card.unverified = state === undefined || state.status === "unknown";
    card.player = mountPlayer(card.frame, cam, state, {
      muted: !(focused && ctx.soundOn),
      lang: ctx.lang,
      onUnplayable: () => {
        card.failedVideoId = videoId;
        handlers.onUnplayable(cam.id);
      },
    });
  }

  function paintFallback(
    card: Card,
    cam: Cam,
    status: "offline" | "blocked",
    ctx: PanelContext,
  ): void {
    const nearby = ctx.hasLiveNearby(cam.id);
    const key = `${status}:${ctx.lang}:${nearby}`;
    if (card.fallbackKey === key) return;
    card.fallbackKey = key;
    card.fallback?.remove();
    const fallback = createFallback(status, ctx.lang);
    if (nearby) fallback.append(chip(t("watchNearest", ctx.lang), () => handlers.onWatchNearest(cam.id)));
    card.frame.append(fallback);
    card.fallback = fallback;
  }

  /**
   * Keeps the frame true to the state, which can arrive or change after the card was built.
   *
   * A running iframe is replaced only when it cannot be showing anything: the player said so, or
   * it was opened on a guess and the state says the stream is gone. Otherwise a stream someone is
   * watching would be cut because the sweep is a step behind.
   */
  function syncFrame(card: Card, cam: Cam, ctx: PanelContext, focused: boolean): void {
    const state = ctx.states.get(cam.id);
    const playable = canPlay(state);

    if (card.player !== null) {
      if (playable) {
        if (state?.status === "live") card.unverified = false;
        return;
      }
      if (state?.status === "offline" && !card.unverified) return;
      card.player.destroy();
      card.player = null;
    }

    if (playable && resolvedVideoId(cam, state) !== card.failedVideoId) {
      card.fallback?.remove();
      card.fallback = null;
      card.fallbackKey = "";
      startPlayer(card, cam, ctx, focused);
      return;
    }
    paintFallback(card, cam, state?.status === "offline" ? "offline" : "blocked", ctx);
  }

  function paintReadout(card: Card, cam: Cam, ctx: PanelContext): void {
    const state = ctx.states.get(cam.id);
    card.readout.replaceChildren();

    const time = document.createElement("span");
    time.className = "readout__time";
    time.textContent = formatLocalTime(ctx.now, cam.timeZone);
    const offset = document.createElement("span");
    offset.textContent = utcOffsetLabel(ctx.now, cam.timeZone);
    card.readout.append(time, offset);

    if (!isInOrbit(cam)) {
      const sun = document.createElement("span");
      sun.textContent = sunLine(cam, ctx);
      card.readout.append(sun);
    }

    if (state?.status === "live" && state.viewers !== null) {
      const viewers = document.createElement("span");
      viewers.className = "readout__live";
      viewers.innerHTML = '<span class="readout__dot"></span>';
      viewers.append(viewersText(state.viewers, ctx.lang));
      card.readout.append(viewers);
    }

    const weatherSlot = document.createElement("span");
    card.readout.append(weatherSlot);
    const paintWeather = (weather: Weather): void => {
      weatherSlot.textContent =
        `${weatherIcon(weather.code, weather.isDay)} ` +
        `${weatherLabel(weather.code, ctx.lang)} ${Math.round(weather.temperatureC)}°C`;
    };
    // The previous reading stays up while a fresh one is on its way, or the line would blink.
    if (card.weather !== null) paintWeather(card.weather);
    void fetchWeather(cam.lat, cam.lng).then((weather) => {
      if (weather === null) return;
      card.weather = weather;
      if (weatherSlot.isConnected) paintWeather(weather);
    });
  }

  function titlesMatch(a: string, b: string): boolean {
    return a.replace(/\s+/g, "").toLowerCase() === b.replace(/\s+/g, "").toLowerCase();
  }

  /**
   * Below the time and weather. Does not touch the iframe. Not refetched for the same camera and
   * language.
   */
  function paintOverview(card: Card, cam: Cam, ctx: PanelContext): void {
    const key = `${cam.id}:${ctx.lang}`;
    if (card.overviewKey === key) return;
    card.overviewKey = key;
    card.overview.replaceChildren();

    void fetchPlaceOverview(cam.lat, cam.lng, ctx.lang, cam.name).then((place) => {
      if (place === null || card.overviewKey !== key) return;

      if (!titlesMatch(place.title, camName(cam.name, ctx.lang))) {
        const heading = document.createElement("p");
        heading.className = "card__overview-title";
        heading.textContent = place.title;
        card.overview.append(heading);
      }

      const body = document.createElement("p");
      body.className = "card__overview-body";
      body.textContent = place.extract;
      card.overview.append(body);

      const source = document.createElement("a");
      source.className = "card__overview-source";
      source.href = place.url;
      source.target = "_blank";
      source.rel = "noopener noreferrer";
      source.textContent = t("placeSource", ctx.lang);
      card.overview.append(source);
    });
  }

  /**
   * An open camera that is not the lead. It does not play; it sits as a row that can be reselected.
   */
  function buildRow(cam: Cam, ctx: PanelContext): HTMLElement {
    const row = document.createElement("div");
    row.className = "openrow";

    const status = ctx.states.get(cam.id)?.status;
    const dot = document.createElement("span");
    dot.className = `openrow__dot${status === "live" ? " openrow__dot--live" : ""}`;
    dot.setAttribute("aria-hidden", "true");
    // The dot tells live from not live by fill alone; screen readers get it in words (SHIG 94).
    const statusText = document.createElement("span");
    statusText.className = "visually-hidden";
    statusText.textContent = statusLabel(status, ctx.lang);

    const name = document.createElement("span");
    name.className = "openrow__name";
    name.textContent = camName(cam.name, ctx.lang);

    const clock = document.createElement("span");
    clock.className = "openrow__time";
    clock.textContent = formatLocalTime(ctx.now, cam.timeZone);

    row.append(dot, name, statusText, clock);
    row.append(
      keyed(chip(t("focusThis", ctx.lang), () => handlers.onFocus(cam.id)), `lead:${cam.id}`),
      keyed(chip(t("removeFromView", ctx.lang), () => handlers.onClose(cam.id)), `close:${cam.id}`),
    );
    return row;
  }

  function paintActions(card: Card, cam: Cam, ctx: PanelContext): void {
    const favorited = ctx.favoriteIds.has(cam.id);
    const target = youtubeLink(cam, ctx.states.get(cam.id));
    const link = document.createElement("a");
    link.className = "chip";
    link.href = target.href;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.textContent = t(target.kind === "watch" ? "watchOnYouTube" : "openChannel", ctx.lang);

    // "閉じる" goes last and apart from the two toggles, so a finger aiming at sound or favorite
    // does not close the camera instead (SHIG 16, 13).
    const close = chip(t("removeFromView", ctx.lang), () => handlers.onClose(cam.id));
    close.classList.add("chip--close");
    rebuildKeepingFocus(card.actions, () =>
      card.actions.replaceChildren(
        // With no player there is nothing for the sound toggle to act on (SHIG 1).
        ...(card.player === null
          ? []
          : [keyed(chip(t("soundOn", ctx.lang), handlers.onToggleSound, ctx.soundOn), "sound")]),
        keyed(
          chip(t("favorite", ctx.lang), () => handlers.onToggleFavorite(cam.id), favorited),
          "favorite",
        ),
        keyed(link, "youtube"),
        keyed(close, "close"),
      ),
    );
  }

  function paintList(rest: readonly Cam[], ctx: PanelContext): void {
    if (rest.length === 0) {
      listHost.replaceChildren();
      return;
    }
    const list = document.createElement("section");
    list.className = "openlist";
    const heading = document.createElement("h3");
    heading.className = "openlist__title";
    heading.textContent = t("alsoOpen", ctx.lang);
    list.append(heading);
    for (const cam of rest) list.append(buildRow(cam, ctx));
    rebuildKeepingFocus(listHost, () => listHost.replaceChildren(list));
  }

  return {
    /** What the sheet rising from the bottom (panelSheet.ts) makes untouchable when collapsing. */
    scroll,
    update(selected: readonly Cam[], ctx: PanelContext, emptyReason: EmptyReason = "none"): void {
      const focused = selected[0];
      const before = shown;
      shown = selected.map((cam) => cam.id);

      if (focused === undefined) {
        const key = `${emptyReason}:${ctx.lang}`;
        if (current === null && emptyKey === key) return;
        current?.card.player?.destroy();
        current = null;
        emptyKey = key;
        cardHost.replaceChildren(emptyState(emptyReason, ctx.lang, handlers));
        listHost.replaceChildren();
        return;
      }

      emptyKey = "";
      const hadFocus = container.contains(document.activeElement);
      if (current !== null && current.camId !== focused.id) {
        current.card.player?.destroy();
        current = null;
      }
      if (current === null) {
        current = { camId: focused.id, card: buildCard(focused, ctx, true) };
        cardHost.replaceChildren(current.card.root);
      }
      syncFrame(current.card, focused, ctx, true);
      // Does not touch the existing lead iframe; repaints only the display around it.
      current.card.player?.setMuted(!ctx.soundOn);
      current.card.player?.setTitle(camName(focused.name, ctx.lang));
      current.card.title.textContent = camName(focused.name, ctx.lang);
      current.card.sub.textContent = `${categoryLabel(focused.category, ctx.lang)} · ${countryName(focused.country, ctx.lang)}`;
      paintReadout(current.card, focused, ctx);
      paintOverview(current.card, focused, ctx);
      paintActions(current.card, focused, ctx);

      paintList(selected.slice(1), ctx);

      // "これを見る" and "近くの配信中のカメラへ" vanish as they are pressed. Focus follows to the
      // name of the camera they opened. After a close it is left alone, because the notice with
      // the undo takes it (notice.ts).
      const closedLead = !shown.includes(before[0] ?? "") && before.includes(focused.id);
      if (
        hadFocus &&
        focused.id !== before[0] &&
        !closedLead &&
        focusWasLost(document.activeElement, document.body)
      ) {
        current.card.title.focus({ preventScroll: true });
      }
    },
  };
}
