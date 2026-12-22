// Side-by-side viewing mode. Collapses the map and the panel and tiles up to 4 players in a grid.
//
// There are 2 points of care:
//   1. An iframe reloads when removed from the DOM and re-inserted, so existing cells are
//      not touched (otherwise every re-render reconnects all of them).
//   2. Players are started one at a time with a gap. Initialising 4 in the same frame is
//      heavy. Cells must stay registered while waiting, otherwise a re-render during that
//      time creates a duplicate frame for the same camera.

import type { Cam, PublicCamState } from "../domain/cams";
import { canPlay, resolvedVideoId } from "../domain/cams";
import { camName, t } from "./i18n";
import { createFallback, mountPlayer, type PlayerHandle } from "./player";
import type { Lang } from "../domain/weather";

const STAGGER_MS = 1500;

export interface WallHandlers {
  onUnplayable(camId: string): void;
  onBackToMap(): void;
  /** Takes one camera off the wall (the caller pairs it with undo, SHIG 54). */
  onClose(camId: string): void;
  onToggleSound(): void;
}

interface Cell {
  root: HTMLElement;
  caption: HTMLElement;
  /** Shown on the lead cell only: it is the one that can make sound (SHIG 25, 30). */
  sound: HTMLButtonElement;
  close: HTMLButtonElement;
  /** null while waiting to start, and while there is nothing to play. */
  player: PlayerHandle | null;
  fallback: HTMLElement | null;
  fallbackKey: string;
  /** The stream the player reported as unplayable. It is not opened again. */
  failedVideoId: string | null;
  timer: number | null;
}

function tool(className: string): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = `chip wall__tool ${className}`;
  return button;
}

export function createWall(
  container: HTMLElement,
  { onUnplayable, onBackToMap, onClose, onToggleSound }: WallHandlers,
) {
  const cells = new Map<string, Cell>();

  /**
   * Puts in the cell what the state calls for. A dead stream gets the same words as in the panel
   * rather than YouTube's error frame (SHIG 55). A running player is replaced only when it cannot
   * be showing anything, so the sweep running a step behind does not cut a stream.
   */
  function syncCell(
    cell: Cell,
    cam: Cam,
    state: PublicCamState | undefined,
    index: number,
    lang: Lang,
    soundOn: boolean,
  ): void {
    if (cell.player !== null) {
      if (state?.status !== "blocked") return;
      cell.player.destroy();
      cell.player = null;
    }
    const videoId = resolvedVideoId(cam, state);
    if (canPlay(state) && videoId !== cell.failedVideoId) {
      cell.fallback?.remove();
      cell.fallback = null;
      cell.fallbackKey = "";
      cell.sound.hidden = index !== 0;
      cell.player = mountPlayer(cell.root, cam, state, {
        // Only the first 1 player makes sound, and only when the user has allowed sound.
        muted: !(soundOn && index === 0),
        lang,
        onUnplayable: () => {
          cell.failedVideoId = videoId;
          onUnplayable(cam.id);
        },
      });
      return;
    }
    const status = state?.status === "offline" ? "offline" : "blocked";
    const key = `${status}:${lang}`;
    if (cell.fallbackKey === key) return;
    cell.fallbackKey = key;
    cell.fallback?.remove();
    cell.fallback = createFallback(status, lang);
    cell.root.prepend(cell.fallback);
    cell.sound.hidden = true;
  }

  /** The bar under the video: name, and the cell's own controls (SHIG 8, 23). */
  function paintBar(cell: Cell, cam: Cam, index: number, lang: Lang, soundOn: boolean): void {
    cell.caption.textContent = camName(cam.name, lang);
    cell.sound.textContent = t("soundOn", lang);
    cell.sound.setAttribute("aria-pressed", String(soundOn));
    // With no player there is nothing for it to act on.
    cell.sound.hidden = index !== 0 || cell.fallback !== null;
    cell.close.textContent = t("removeFromView", lang);
  }

  // With nothing open, the wall used to be a blank dark stage. Say what fills it and give the
  // way back (SHIG 32, 55, 60).
  const empty = document.createElement("div");
  empty.className = "wall__empty";
  const emptyTitle = document.createElement("h2");
  const emptyBody = document.createElement("p");
  const back = document.createElement("button");
  back.type = "button";
  back.className = "chip";
  back.addEventListener("click", onBackToMap);
  empty.append(emptyTitle, emptyBody, back);

  function paintEmpty(lang: Lang): void {
    emptyTitle.textContent = t("wallEmptyTitle", lang);
    emptyBody.textContent = t("wallEmptyBody", lang);
    back.textContent = t("backToMap", lang);
    if (!empty.isConnected) container.append(empty);
  }

  function drop(camId: string): void {
    const cell = cells.get(camId);
    if (cell === undefined) return;
    if (cell.timer !== null) clearTimeout(cell.timer);
    cell.player?.destroy();
    cell.root.remove();
    cells.delete(camId);
  }

  /** What the last update asked for. A cell that starts later must follow this, not its own past. */
  let latest: {
    selected: readonly Cam[];
    states: ReadonlyMap<string, PublicCamState>;
    lang: Lang;
    soundOn: boolean;
  } = { selected: [], states: new Map(), lang: "ja", soundOn: false };

  return {
    update(
      selected: readonly Cam[],
      states: ReadonlyMap<string, PublicCamState>,
      lang: Lang,
      soundOn: boolean,
    ): void {
      latest = { selected, states, lang, soundOn };
      const keep = new Set(selected.map((cam) => cam.id));
      for (const camId of [...cells.keys()]) {
        if (!keep.has(camId)) drop(camId);
      }
      container.dataset["count"] = String(selected.length);
      container.setAttribute("aria-label", t("wall", lang));
      if (selected.length === 0) paintEmpty(lang);
      else empty.remove();

      let newcomers = 0;
      selected.forEach((cam, index) => {
        const existing = cells.get(cam.id);
        if (existing !== undefined) {
          existing.root.style.order = String(index);
          paintBar(existing, cam, index, lang, soundOn);
          existing.player?.setTitle(camName(cam.name, lang));
          existing.player?.setMuted(!(soundOn && index === 0));
          if (existing.timer === null) {
            syncCell(existing, cam, states.get(cam.id), index, lang, soundOn);
          }
          return;
        }

        // Place the frame and caption immediately, and start only the videos one after another.
        const root = document.createElement("div");
        root.className = "wall__cell";
        // A camera taken back with undo returns to its old place. Cells are ordered by style
        // because moving one in the DOM would reload its player.
        root.style.order = String(index);
        const bar = document.createElement("div");
        bar.className = "wall__bar";
        const caption = document.createElement("span");
        caption.className = "wall__caption";
        const sound = tool("wall__tool--sound");
        sound.addEventListener("click", onToggleSound);
        const close = tool("wall__tool--close");
        close.addEventListener("click", () => onClose(cam.id));
        bar.append(caption, sound, close);
        root.append(bar);
        container.append(root);

        const cell: Cell = {
          root,
          caption,
          sound,
          close,
          player: null,
          fallback: null,
          fallbackKey: "",
          failedVideoId: null,
          timer: null,
        };
        paintBar(cell, cam, index, lang, soundOn);
        // Register first, so a re-render during the wait does not create a duplicate.
        cells.set(cam.id, cell);

        cell.timer = window.setTimeout(() => {
          cell.timer = null;
          if (!root.isConnected) return;
          // By now the lead may have been closed (making this the one with sound), or the sound or
          // the language switched.
          const at = latest.selected.findIndex((item) => item.id === cam.id);
          syncCell(cell, cam, latest.states.get(cam.id), at, latest.lang, latest.soundOn);
        }, newcomers * STAGGER_MS);
        newcomers += 1;
      });
    },

    teardown(): void {
      for (const camId of [...cells.keys()]) drop(camId);
      container.replaceChildren();
      delete container.dataset["count"];
    },
  };
}
