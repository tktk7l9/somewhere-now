// @vitest-environment jsdom
import { screen, within } from "@testing-library/dom";
import userEvent from "@testing-library/user-event";

import type { PublicCamState } from "../domain/cams";
import type { PlaceOverview } from "../domain/placeOverview";
import type { Weather } from "../domain/weather";
import { KILAUEA, REYKJAVIK, TOKYO, blocked, live, makeCam, offline } from "./__fixtures__/cams";
import { createPanel, type PanelContext, type PanelHandlers } from "./panel";

const api = vi.hoisted(() => ({
  fetchWeather: vi.fn<(lat: number, lng: number) => Promise<Weather | null>>(),
  fetchPlaceOverview: vi.fn<
    (lat: number, lng: number, lang: string, name: { ja: string; en: string }) => Promise<PlaceOverview | null>
  >(),
}));
vi.mock("../api/client", () => api);

const NOW = new Date("2026-06-01T03:00:00Z");

function ctx(overrides: Partial<PanelContext> = {}): PanelContext {
  return {
    lang: "ja",
    now: NOW,
    states: new Map<string, PublicCamState>(),
    favoriteIds: new Set(),
    soundOn: false,
    hasLiveNearby: () => true,
    ...overrides,
  };
}

function setup() {
  document.body.replaceChildren();
  const container = document.createElement("aside");
  document.body.append(container);
  const handlers: { [K in keyof PanelHandlers]: ReturnType<typeof vi.fn> } = {
    onToggleSound: vi.fn(),
    onToggleFavorite: vi.fn(),
    onClose: vi.fn(),
    onFocus: vi.fn(),
    onUnplayable: vi.fn(),
    onWatchNearest: vi.fn(),
    onClearFilters: vi.fn(),
    onReload: vi.fn(),
  };
  const panel = createPanel(container, handlers as unknown as PanelHandlers);
  return { container, panel, handlers };
}

describe("createPanel", () => {
  beforeEach(() => {
    api.fetchWeather.mockReset().mockResolvedValue(null);
    api.fetchPlaceOverview.mockReset().mockResolvedValue(null);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("shows what to do next and how to read the pins when nothing is open", () => {
    const { panel } = setup();
    panel.update([], ctx());
    expect(screen.getByRole("heading", { name: "まだ何も選んでいません" })).toBeTruthy();
    expect(screen.getByText(/地図のマーカーを選ぶと/)).toBeTruthy();
    expect(screen.getByRole("note", { name: /琥珀は配信中/ })).toBeTruthy();
    expect(screen.getByText("配信中")).toBeTruthy();
    expect(screen.getByText("止まっている")).toBeTruthy();
  });

  it("points to the list while the list is open", () => {
    const { panel } = setup();
    panel.update([], ctx(), "watching");
    expect(screen.getByText(/一覧から地点を選ぶと/)).toBeTruthy();
  });

  it("offers to clear the filters when they hide everything", async () => {
    const user = userEvent.setup();
    const { panel, handlers } = setup();
    panel.update([], ctx(), "noMatch");
    expect(screen.queryByRole("heading")).toBeNull();
    await user.click(screen.getByRole("button", { name: "絞り込みを解除" }));
    expect(handlers.onClearFilters).toHaveBeenCalledTimes(1);
  });

  it("says the camera list did not load and offers to load it again", async () => {
    const user = userEvent.setup();
    const { panel, handlers } = setup();
    panel.update([], ctx(), "notLoaded");
    expect(screen.getByText(/カメラの一覧を読み込めませんでした/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "もう一度読み込む" }));
    expect(handlers.onReload).toHaveBeenCalledTimes(1);
  });

  it("leaves an unchanged empty surface alone, so its button keeps focus", () => {
    const { panel } = setup();
    panel.update([], ctx(), "noMatch");
    const clear = screen.getByRole("button", { name: "絞り込みを解除" });
    clear.focus();
    panel.update([], ctx({ now: new Date(NOW.getTime() + 60_000) }), "noMatch");
    expect(document.activeElement).toBe(clear);
    panel.update([], ctx({ lang: "en" }), "noMatch");
    expect(screen.getByRole("button", { name: "Clear filters" })).toBeTruthy();
  });

  it("shows when the light changes next at the camera's place, in its local time", () => {
    const { panel } = setup();
    const at = (iso: string, lang: "ja" | "en" = "ja") => ctx({ now: new Date(iso), lang });
    // Noon in Tokyo on 21 June 2026; the sun set there at 19:00.
    panel.update([TOKYO], at("2026-06-21T03:00:00Z"));
    expect(screen.getByText(/^日の入り 19:00（あと7時間）$/)).toBeTruthy();
    panel.update([TOKYO], at("2026-06-21T15:00:00Z", "en"));
    expect(screen.getByText(/^Sunrise 04:26 \(in 4 h 26 min\)$/)).toBeTruthy();
  });

  it("says when the sun does not rise or set in the next 24 hours", () => {
    const { panel } = setup();
    const tromso = makeCam("tromso", { lat: 69.65, lng: 18.96, timeZone: "Europe/Oslo", country: "NO" });
    panel.update([tromso], ctx({ now: new Date("2026-06-21T12:00:00Z") }));
    expect(screen.getByText("24時間以内に日は沈みません")).toBeTruthy();
    panel.update([tromso], ctx({ now: new Date("2026-12-21T12:00:00Z") }));
    expect(screen.getByText("24時間以内に日は昇りません")).toBeTruthy();
  });

  it("leaves the sun out for the space station, which circles the earth every 90 minutes", () => {
    const { panel } = setup();
    panel.update([makeCam("iss-earth", { category: "space" })], ctx());
    expect(screen.queryByText(/日の(出|入り)/)).toBeNull();
  });

  it("plays the lead camera muted and shows its place, time and viewers", () => {
    const { container, panel } = setup();
    panel.update([TOKYO], ctx({ states: new Map([["tokyo", live(4_321, "tok-live")]]) }));

    const frame = container.querySelector("iframe")!;
    expect(new URL(frame.src).pathname).toBe("/embed/tok-live");
    expect(new URL(frame.src).searchParams.get("mute")).toBe("1");
    expect(screen.getByRole("heading", { name: "東京の交差点" })).toBeTruthy();
    expect(screen.getByText("街 · 日本")).toBeTruthy();
    expect(screen.getByText("12:00")).toBeTruthy();
    expect(screen.getByText("UTC+9")).toBeTruthy();
    expect(screen.getByText(/4,321 人が視聴中/)).toBeTruthy();
    const link = screen.getByRole("link", { name: "YouTube で見る" }) as HTMLAnchorElement;
    expect(link.href).toBe("https://www.youtube.com/watch?v=tok-live");
    expect(link.rel).toBe("noopener noreferrer");
  });

  it("groups the viewer count in the UI language, not the browser's", () => {
    // Pretend the browser runs in German: the default locale groups with dots.
    const original = Number.prototype.toLocaleString;
    vi.spyOn(Number.prototype, "toLocaleString").mockImplementation(function (this: number, locale, options) {
      return original.call(this, locale ?? "de-DE", options);
    });
    const { panel } = setup();
    panel.update([TOKYO], ctx({ lang: "en", states: new Map([["tokyo", live(4_321)]]) }));
    expect(screen.getByText(/4,321 watching/)).toBeTruthy();
  });

  it("names the lead frame in the UI language and renames it on switch without remounting", () => {
    const { container, panel } = setup();
    panel.update([TOKYO], ctx({ lang: "en" }));
    const frame = container.querySelector("iframe")!;
    expect(frame.title).toBe("Tokyo Crossing");

    panel.update([TOKYO], ctx({ lang: "ja" }));
    expect(container.querySelector("iframe")).toBe(frame);
    expect(frame.title).toBe("東京の交差点");
  });

  it("starts with sound when the user has turned sound on", () => {
    const { container, panel } = setup();
    panel.update([TOKYO], ctx({ soundOn: true }));
    expect(new URL(container.querySelector("iframe")!.src).searchParams.get("mute")).toBe("0");
    expect(screen.getByRole("button", { name: "音を出す" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("shows why a stopped stream cannot play instead of a player", () => {
    const { container, panel } = setup();
    panel.update([TOKYO], ctx({ states: new Map([["tokyo", offline()]]) }));
    expect(container.querySelector("iframe")).toBeNull();
    expect(screen.getByText("配信していません")).toBeTruthy();
    expect(screen.getByText(/この配信は今止まっています/)).toBeTruthy();
  });

  it("explains a stream that refuses embedding", () => {
    const { container, panel } = setup();
    panel.update([TOKYO], ctx({ states: new Map([["tokyo", blocked()]]) }));
    expect(container.querySelector("iframe")).toBeNull();
    expect(screen.getByText("ここでは再生できません")).toBeTruthy();
    expect(screen.getByText(/外部サイトでの再生を許可していない/)).toBeTruthy();
    // The YouTube link still goes to the recorded video.
    expect((screen.getByRole("link") as HTMLAnchorElement).href).toContain("v=blocked-vid");
  });

  it("offers the nearest live camera and the channel, not sound, for a stopped stream", async () => {
    const user = userEvent.setup();
    const { panel, handlers } = setup();
    panel.update([TOKYO], ctx({ states: new Map([["tokyo", offline()]]) }));

    await user.click(screen.getByRole("button", { name: "近くの配信中のカメラへ" }));
    expect(handlers.onWatchNearest).toHaveBeenCalledWith("tokyo");
    expect(screen.queryByRole("button", { name: "音を出す" })).toBeNull();
    const link = screen.getByRole("link", { name: "YouTube のチャンネルを開く" }) as HTMLAnchorElement;
    expect(link.href).toBe("https://www.youtube.com/channel/ch-tokyo");
  });

  it("does not offer a nearby camera when none is live", () => {
    const { panel } = setup();
    panel.update(
      [TOKYO],
      ctx({ states: new Map([["tokyo", offline()]]), hasLiveNearby: () => false }),
    );
    expect(screen.queryByRole("button", { name: "近くの配信中のカメラへ" })).toBeNull();
  });

  it("keeps the same fallback across redraws, so its button keeps focus", () => {
    const { container, panel } = setup();
    const context = ctx({ states: new Map([["tokyo", offline()]]) });
    panel.update([TOKYO], context);
    const first = container.querySelector(".card__fallback");
    panel.update([TOKYO], context);
    expect(container.querySelector(".card__fallback")).toBe(first);
  });

  it("replaces a player opened on a guess once the state says the stream is gone", () => {
    const { container, panel } = setup();
    panel.update([TOKYO], ctx());
    expect(container.querySelector("iframe")).not.toBeNull();

    panel.update([TOKYO], ctx({ states: new Map([["tokyo", offline()]]) }));
    expect(container.querySelector("iframe")).toBeNull();
    expect(screen.getByText("配信していません")).toBeTruthy();
  });

  it("does not cut a verified stream when the sweep reports it off air", () => {
    const { container, panel } = setup();
    panel.update([TOKYO], ctx());
    panel.update([TOKYO], ctx({ states: new Map([["tokyo", live(1)]]) }));
    const iframe = container.querySelector("iframe");

    panel.update([TOKYO], ctx({ states: new Map([["tokyo", offline()]]) }));
    expect(container.querySelector("iframe")).toBe(iframe);
  });

  it("brings a stopped camera back when it goes live", () => {
    const { container, panel } = setup();
    panel.update([TOKYO], ctx({ states: new Map([["tokyo", offline()]]) }));
    panel.update([TOKYO], ctx({ states: new Map([["tokyo", live(1, "newstream00")]]) }));

    expect(container.querySelector(".card__fallback")).toBeNull();
    expect(container.querySelector("iframe")?.src).toContain("newstream00");
    expect(screen.getByRole("button", { name: "音を出す" })).toBeTruthy();
  });

  it("does not reopen a stream the player reported as unplayable", () => {
    const { container, panel, handlers } = setup();
    const states = new Map([["tokyo", live(1, "deadstream0")]]);
    panel.update([TOKYO], ctx({ states }));
    const iframe = container.querySelector("iframe")!;
    window.dispatchEvent(
      new MessageEvent("message", {
        data: JSON.stringify({ event: "onError", info: 150 }),
        origin: "https://www.youtube-nocookie.com",
        source: iframe.contentWindow,
      }),
    );
    expect(handlers.onUnplayable).toHaveBeenCalledWith("tokyo");

    panel.update([TOKYO], ctx({ states: new Map([["tokyo", { ...blocked(), videoId: "deadstream0" }]]) }));
    expect(container.querySelector("iframe")).toBeNull();

    // The next poll still calls it live; the same stream must not start the reload cycle again.
    panel.update([TOKYO], ctx({ states }));
    expect(container.querySelector("iframe")).toBeNull();
    expect(screen.getByText("ここでは再生できません")).toBeTruthy();
  });

  it("wires sound, favorite and close to the lead camera", async () => {
    const user = userEvent.setup();
    const { panel, handlers } = setup();
    panel.update([TOKYO], ctx({ favoriteIds: new Set(["tokyo"]) }));

    await user.click(screen.getByRole("button", { name: "音を出す" }));
    await user.click(screen.getByRole("button", { name: "お気に入り" }));
    await user.click(screen.getByRole("button", { name: "閉じる" }));

    expect(handlers.onToggleSound).toHaveBeenCalledTimes(1);
    expect(handlers.onToggleFavorite).toHaveBeenCalledWith("tokyo");
    expect(handlers.onClose).toHaveBeenCalledWith("tokyo");
    expect(screen.getByRole("button", { name: "お気に入り" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: "音を出す" }).getAttribute("aria-pressed")).toBe("false");
    // "閉じる" sits last and apart, so the toggles next to it are not mis-tapped into it (SHIG 16, 13).
    const actions = [...document.querySelector(".card__actions")!.children];
    expect(actions.at(-1)!.textContent).toBe("閉じる");
    expect(actions.at(-1)!.classList.contains("chip--close")).toBe(true);
  });

  it("keeps the same player when only the surroundings change", () => {
    const { container, panel } = setup();
    panel.update([TOKYO], ctx());
    const frame = container.querySelector("iframe")!;
    const post = vi.spyOn(frame.contentWindow!, "postMessage").mockImplementation(() => {});

    panel.update([TOKYO, REYKJAVIK], ctx({ lang: "en", soundOn: true }));

    expect(container.querySelector("iframe")).toBe(frame);
    expect(JSON.parse(post.mock.calls.at(-1)![0] as string).func).toBe("unMute");
    expect(screen.getByRole("heading", { name: "Tokyo Crossing" })).toBeTruthy();
    expect(screen.getByText("City · Japan")).toBeTruthy();
  });

  it("swaps the player only when the lead changes", () => {
    const { container, panel } = setup();
    panel.update([TOKYO], ctx());
    const first = container.querySelector("iframe")!;
    panel.update([KILAUEA, TOKYO], ctx());
    expect(first.isConnected).toBe(false);
    expect(container.querySelectorAll("iframe")).toHaveLength(1);
    expect(screen.getByRole("heading", { name: "キラウエア火山" })).toBeTruthy();
  });

  it("stops the player when everything is closed", () => {
    const { container, panel } = setup();
    panel.update([TOKYO], ctx());
    panel.update([], ctx());
    expect(container.querySelector("iframe")).toBeNull();
    expect(screen.getByRole("heading", { name: "まだ何も選んでいません" })).toBeTruthy();
  });

  it("lists the other open cameras with their status in words", async () => {
    const user = userEvent.setup();
    const { panel, handlers } = setup();
    panel.update(
      [TOKYO, REYKJAVIK, KILAUEA],
      ctx({ states: new Map([["reykjavik", live(3)], ["kilauea", offline()]]) }),
    );

    expect(screen.getByRole("heading", { name: "開いているカメラ" })).toBeTruthy();
    const row = screen.getByText("レイキャビクの港").closest<HTMLElement>(".openrow")!;
    expect(within(row).getByText("配信中")).toBeTruthy();
    const other = screen.getByText("キラウエア火山").closest<HTMLElement>(".openrow")!;
    expect(within(other).getByText("配信していません")).toBeTruthy();

    await user.click(within(row).getByRole("button", { name: "これを見る" }));
    await user.click(within(other).getByRole("button", { name: "閉じる" }));
    expect(handlers.onFocus).toHaveBeenCalledWith("reykjavik");
    expect(handlers.onClose).toHaveBeenCalledWith("kilauea");
  });

  it("clears the list of other cameras when only the lead remains", () => {
    const { panel } = setup();
    panel.update([TOKYO, REYKJAVIK], ctx());
    panel.update([TOKYO], ctx());
    expect(screen.queryByRole("heading", { name: "開いているカメラ" })).toBeNull();
  });

  it("fills in the weather when it arrives", async () => {
    api.fetchWeather.mockResolvedValue({ code: 0, isDay: true, temperatureC: 21.6 });
    const { panel } = setup();
    panel.update([TOKYO], ctx());
    expect(await screen.findByText(/快晴 22°C/)).toBeTruthy();
    expect(api.fetchWeather).toHaveBeenCalledWith(TOKYO.lat, TOKYO.lng);
  });

  it("drops weather that arrives after the camera was closed", async () => {
    let resolve: (w: Weather) => void = () => {};
    api.fetchWeather.mockReturnValue(new Promise((r) => (resolve = r)));
    const { container, panel } = setup();
    panel.update([TOKYO], ctx());
    panel.update([], ctx());
    resolve({ code: 0, isDay: true, temperatureC: 20 });
    await Promise.resolve();
    await Promise.resolve();
    expect(container.textContent).not.toContain("20°C");
  });

  it("shows the place overview with its title and source", async () => {
    api.fetchPlaceOverview.mockResolvedValue({
      title: "渋谷",
      extract: "渋谷は東京都の地名。",
      url: "https://ja.wikipedia.org/wiki/example",
    });
    const { panel } = setup();
    panel.update([TOKYO], ctx());

    expect(await screen.findByText("渋谷は東京都の地名。")).toBeTruthy();
    expect(screen.getByText("渋谷")).toBeTruthy();
    const source = screen.getByRole("link", { name: "出典: Wikipedia" }) as HTMLAnchorElement;
    expect(source.href).toBe("https://ja.wikipedia.org/wiki/example");
    expect(source.target).toBe("_blank");
  });

  it("does not repeat a heading that equals the camera name", async () => {
    api.fetchPlaceOverview.mockResolvedValue({
      title: "東京 の交差点",
      extract: "本文",
      url: "https://example.org",
    });
    const { container, panel } = setup();
    panel.update([TOKYO], ctx());
    await screen.findByText("本文");
    expect(container.querySelector(".card__overview-title")).toBeNull();
  });

  it("fetches the overview once per camera and language", async () => {
    api.fetchPlaceOverview.mockResolvedValue({ title: "x", extract: "body", url: "https://example.org" });
    const { panel } = setup();
    panel.update([TOKYO], ctx());
    panel.update([TOKYO], ctx());
    await screen.findByText("body");
    expect(api.fetchPlaceOverview).toHaveBeenCalledTimes(1);

    panel.update([TOKYO], ctx({ lang: "en" }));
    expect(api.fetchPlaceOverview).toHaveBeenCalledTimes(2);
    expect(api.fetchPlaceOverview).toHaveBeenLastCalledWith(TOKYO.lat, TOKYO.lng, "en", TOKYO.name);
  });

  it("ignores an overview that arrives after the language changed", async () => {
    let resolveJa: (p: PlaceOverview) => void = () => {};
    api.fetchPlaceOverview
      .mockReturnValueOnce(new Promise((r) => (resolveJa = r)))
      .mockResolvedValueOnce({ title: "Shibuya", extract: "English body", url: "https://example.org" });
    const { panel } = setup();
    panel.update([TOKYO], ctx());
    panel.update([TOKYO], ctx({ lang: "en" }));
    resolveJa({ title: "渋谷", extract: "日本語の本文", url: "https://example.org" });

    expect(await screen.findByText("English body")).toBeTruthy();
    expect(screen.queryByText("日本語の本文")).toBeNull();
  });

  it("forwards an unplayable report for the lead", () => {
    const { container, panel, handlers } = setup();
    panel.update([KILAUEA], ctx());
    const frame = container.querySelector("iframe")!;
    window.dispatchEvent(
      new MessageEvent("message", {
        data: JSON.stringify({ event: "onError", info: 150 }),
        source: frame.contentWindow as Window,
        origin: "https://www.youtube-nocookie.com",
      }),
    );
    expect(handlers.onUnplayable).toHaveBeenCalledWith("kilauea");
  });

  describe("keyboard focus", () => {
    it("stays on the pressed control across redraws", () => {
      const { panel } = setup();
      panel.update([TOKYO, REYKJAVIK], ctx());
      screen.getByRole("button", { name: "お気に入り" }).focus();
      panel.update([TOKYO, REYKJAVIK], ctx({ favoriteIds: new Set(["tokyo"]) }));
      const favorite = screen.getByRole("button", { name: "お気に入り" });
      expect(document.activeElement).toBe(favorite);
      expect(favorite.getAttribute("aria-pressed")).toBe("true");

      screen.getByRole("button", { name: "これを見る" }).focus();
      panel.update([TOKYO, REYKJAVIK], ctx({ now: new Date(NOW.getTime() + 60_000) }));
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "これを見る" }));
    });

    it("follows to the name of the camera that became the lead", () => {
      const { panel } = setup();
      panel.update([TOKYO, REYKJAVIK], ctx());
      screen.getByRole("button", { name: "これを見る" }).focus();
      panel.update([REYKJAVIK, TOKYO], ctx());
      expect(document.activeElement).toBe(screen.getByRole("heading", { name: "レイキャビクの港" }));
    });

    it("is left to the undo notice after a close", () => {
      const { panel } = setup();
      panel.update([TOKYO, REYKJAVIK], ctx());
      document.querySelector<HTMLElement>(".chip--close")!.focus();
      panel.update([REYKJAVIK], ctx());
      expect(document.activeElement).toBe(document.body);
    });

    it("is not pulled into the panel when a camera is opened from elsewhere", () => {
      const { panel } = setup();
      panel.update([TOKYO], ctx());
      panel.update([REYKJAVIK, TOKYO], ctx());
      expect(document.activeElement).toBe(document.body);
    });
  });

  it("keeps the last weather on screen while a newer reading is on its way", async () => {
    api.fetchWeather.mockResolvedValueOnce({ code: 0, isDay: true, temperatureC: 21 });
    const { panel } = setup();
    panel.update([TOKYO], ctx());
    await screen.findByText(/快晴 21°C/);

    let resolve: (w: Weather | null) => void = () => {};
    api.fetchWeather.mockReturnValueOnce(new Promise((r) => (resolve = r)));
    panel.update([TOKYO], ctx());
    expect(screen.getByText(/快晴 21°C/)).toBeTruthy();
    resolve({ code: 3, isDay: true, temperatureC: 18 });
    expect(await screen.findByText(/曇り 18°C/)).toBeTruthy();
  });

  it("exposes the scroll area for the bottom sheet", () => {
    const { container, panel } = setup();
    expect(container.contains(panel.scroll)).toBe(true);
    expect(panel.scroll.className).toBe("panel__scroll");
  });
});
