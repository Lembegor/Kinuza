import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";
import {
  Check,
  CheckCheck,
  CircleCheck,
  Clapperboard,
  Cloud,
  Download,
  LoaderCircle,
  Eye,
  EyeOff,
  FolderOpen,
  ListChecks,
  Play,
  Plus,
  Search,
  Star,
  Trash2,
  X,
} from "lucide-react";
import { CatalogError, PosterRow, typeLabel } from "../components/Cards";
import { AnimeOrder } from "../components/AnimeOrder";
import { FranchiseRow } from "../components/Franchise";
import { Gallery } from "../components/Gallery";
import { RatingStars, StatusMenu } from "../components/TrackControls";
import { TitleTime } from "../components/profile/TitleTime";
import { TrailerOverlay } from "../components/TrailerOverlay";
import { ShareButton } from "../components/ShareButton";
import { WatchTogetherButton } from "../components/party/WatchTogether";
import { backend, describeError, isDesktop } from "../lib/backend";
import { formatBytes, formatDate, formatRuntime, formatSpeed } from "../lib/format";
import { t, useT } from "../lib/i18n";
import { arcOf, episodeLayout, inLayout, type Arc, type EpisodeLayout } from "../lib/episodeLayout";
import { localizedTexts, needsLocalizing } from "../lib/localized";
import { imageUrl, tmdb, type Details, type Episode, type MediaType } from "../lib/tmdb";
import { fallbackRating, noteTitleRating } from "../lib/imdbRatings";
import { cutLabel } from "../lib/releaseNames";
import { tagLabel } from "../lib/tags";
import { useAsync } from "../lib/useAsync";
import { checkAvailability, checkedOf, useAvailability } from "../state/availability";
import { localDay } from "../state/calendar";
import { isWatched, toTitleRef, unitKey, useLibrary, type Source, type TitleRef } from "../state/library";
import { useSettings } from "../state/settings";
import { fileOf, fileProgress, useTorrents } from "../state/torrents";
import { useUi, type AddSourceTarget } from "../state/ui";
import { recordActivity, titleOf } from "../state/activity";
import { sortSources } from "../lib/sources";
import { useHoverWarm, warmTitleResume } from "../state/warmup";
import { TitleLogoImage, type LogoFit } from "../components/TitleLogo";
import { useTitleLogo } from "../lib/titleLogo";
import { PickNote, PlayerStage, StageEpisodes, playOnStage, useStagePick, useStageSession } from "../components/PlayerStage";
import { autoPlay, commitPick, forgetPicks, preparePick, type PickEntry, type PickTarget } from "../state/autoPick";
import { qualityRank } from "../lib/parse";

type EpisodePickBase = Omit<PickTarget, "season" | "episode">;

const specialsSeason = 0;
const shownTagLimit = 6;
const titleLogoFit: LogoFit = { area: 50_000, maxWidth: 560, maxHeight: 160 };
const minViewSeconds = 3;
const namedDirectorCount = 4;

export { sortSources };

async function revealFile(source: Source): Promise<void> {
  try {
    const path = await backend.fileLocation(source.infoHash, source.fileIndex);
    if (!isDesktop) return;
    const { revealItemInDir } = await import("@tauri-apps/plugin-opener");
    await revealItemInDir(path);
  } catch (error) {
    useUi.getState().toast(describeError(error), "error");
  }
}

async function downloadSource(source: Source): Promise<void> {
  try {
    await backend.selectFiles(source.infoHash, [source.fileIndex], useSettings.getState().downloadDir || null);
    await useTorrents.getState().refresh();
    useUi.getState().toast(t("title.downloadStarted"), "success");
  } catch (error) {
    useUi.getState().toast(describeError(error), "error");
  }
}

function removeSourceWithUndo(key: string, source: Source): void {
  const { removeSource, addSources } = useLibrary.getState();
  removeSource(key, source.id);
  useUi.getState().toast(t("title.source.removed", { quality: source.quality || t("common.video") }), "info", {
    label: t("feed.dismissed.undo"),
    run: () => addSources([{ unitKey: key, source }]),
  });
}

function SourceStatus({ source }: { source: Source }) {
  const torrent = useTorrents((state) => state.byHash[source.infoHash]);
  const { t } = useT();
  if (!torrent) return <span className="source-status source-status--missing">{t("title.source.missing")}</span>;

  const progress = fileProgress(torrent, source.fileIndex);
  if (progress >= 1) {
    return (
      <span className="source-status source-status--done">
        <CircleCheck size={14} />
        {t("common.downloaded")}
      </span>
    );
  }
  if (fileOf(torrent, source.fileIndex)?.included === false) {
    return (
      <span className="source-status source-status--online" title={t("title.source.online.note")}>
        <Cloud size={14} />
        {t("title.source.online")}
        <button className="button button--small" onClick={() => void downloadSource(source)}>
          <Download size={13} />
          {t("common.download")}
        </button>
      </span>
    );
  }
  const speed = torrent.state === "live" && torrent.downloadSpeed > 0 ? ` · ${formatSpeed(torrent.downloadSpeed)}` : "";
  const label = torrent.state === "paused" ? t("title.source.paused") : `${Math.floor(progress * 100)}%${speed}`;
  return (
    <span className="source-status">
      <span className="bar bar--inline">
        <i style={{ width: `${progress * 100}%` }} />
      </span>
      {label}
    </span>
  );
}

function QualityChip({ source, onRemove }: { source: Source; onRemove: () => void }) {
  const progress = useTorrents((state) => fileProgress(state.byHash[source.infoHash], source.fileIndex));
  const onlineOnly = useTorrents((state) => fileOf(state.byHash[source.infoHash], source.fileIndex)?.included === false);
  const { t } = useT();
  return (
    <span className={`quality-chip ${progress >= 1 ? "is-ready" : ""}`} title={source.fileName}>
      {source.quality || t("common.video")}
      {progress < 1 && !onlineOnly && <small>{Math.floor(progress * 100)}%</small>}
      {progress < 1 && onlineOnly && (
        <>
          <small>{t("title.source.online")}</small>
          <button aria-label={t("title.episode.download")} title={t("title.source.saveToDisk")} onClick={() => void downloadSource(source)}>
            <Download size={11} />
          </button>
        </>
      )}
      <button className="quality-chip__remove" aria-label={t("title.source.remove")} title={t("title.source.remove")} onClick={onRemove}>
        <X size={13} />
      </button>
    </span>
  );
}

function MovieSources({ title, target, hideEmpty }: { title: TitleRef; target: AddSourceTarget; hideEmpty: boolean }) {
  const key = unitKey("movie", title.id);
  const stored = useLibrary((state) => state.sources[key]);
  const sources = useMemo(() => sortSources(stored ?? []), [stored]);
  const { openAddSource } = useUi.getState();
  const { t } = useT();
  if (hideEmpty && sources.length === 0) return null;

  return (
    <section className="section">
      <div className="section__head">
        <h2>{t("title.sources")}</h2>
        <button className="button" onClick={() => openAddSource({ target })}>
          <Plus size={16} />
          {t("common.addTorrent")}
        </button>
      </div>
      {sources.length === 0 ? (
        <div className="hint-card">
          <Clapperboard size={22} />
          <div>
            <strong>{t("title.sources.empty.title")}</strong>
            <p>{t("title.sources.empty.text")}</p>
          </div>
        </div>
      ) : (
        <div className="source-list">
          {sources.map((source) => (
            <div key={source.id} className="source-row">
              <button className="round-button" aria-label={t("title.watch")} onClick={() => playOnStage({ title, unitKey: key, preferredSourceId: source.id })}>
                <Play size={16} fill="currentColor" />
              </button>
              <div className="source-row__main">
                <div className="source-row__title">
                  <span className="quality-tag">{source.quality || t("common.video")}</span>
                  {cutLabel(source.torrentName, source.fileName) && <span className="tag tag--cut">{cutLabel(source.torrentName, source.fileName)}</span>}
                  {source.tags.map((tag) => (
                    <span key={tag} className="tag">
                      {tag}
                    </span>
                  ))}
                  <span className="source-row__size">{formatBytes(source.size)}</span>
                </div>
                <div className="source-row__file">{source.fileName}</div>
              </div>
              <SourceStatus source={source} />
              <button data-opens-folder className="icon-button" aria-label={t("title.source.reveal")} onClick={() => void revealFile(source)}>
                <FolderOpen size={16} />
              </button>
              <button className="icon-button" aria-label={t("title.source.remove")} title={t("title.source.remove")} onClick={() => removeSourceWithUndo(key, source)}>
                <Trash2 size={16} />
              </button>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

function SeasonSources({ title, season }: { title: TitleRef; season: number }) {
  const prefix = unitKey("tv", title.id, season, 0).slice(0, -1);
  const all = useLibrary((state) => state.sources);
  const groups = useMemo(() => {
    const byHash = new Map<string, { source: Source; units: { key: string; source: Source }[] }>();
    for (const [key, list] of Object.entries(all)) {
      if (!key.startsWith(prefix)) continue;
      for (const source of list) {
        const group = byHash.get(source.infoHash) ?? { source, units: [] };
        group.units.push({ key, source });
        byHash.set(source.infoHash, group);
      }
    }
    return [...byHash.values()].sort((a, b) => b.units.length - a.units.length || b.source.addedAt - a.source.addedAt);
  }, [all, prefix]);
  const { t, tn } = useT();
  if (groups.length === 0) return null;

  const removeRelease = (units: { key: string; source: Source }[], quality: string) => {
    const { removeSource, addSources } = useLibrary.getState();
    for (const unit of units) removeSource(unit.key, unit.source.id);
    forgetPicks(units.map((unit) => unit.key));
    useUi.getState().toast(t("title.source.removed", { quality: quality || t("common.video") }), "info", {
      label: t("feed.dismissed.undo"),
      run: () => addSources(units.map((unit) => ({ unitKey: unit.key, source: unit.source }))),
    });
  };

  return (
    <section className="section">
      <div className="section__head">
        <h2>{t("title.sources")}</h2>
      </div>
      <div className="source-list">
        {groups.map(({ source, units }) => (
          <div key={source.infoHash} className="source-row">
            <div className="source-row__main">
              <div className="source-row__title">
                <span className="quality-tag">{source.quality || t("common.video")}</span>
                {source.tags.map((tag) => (
                  <span key={tag} className="tag">
                    {tag}
                  </span>
                ))}
                <span className="source-row__size">{tn("common.episodes", units.length)}</span>
              </div>
              <div className="source-row__file">{source.torrentName || source.fileName}</div>
            </div>
            <button data-opens-folder className="icon-button" aria-label={t("title.source.reveal")} title={t("title.source.reveal")} onClick={() => void revealFile(source)}>
              <FolderOpen size={16} />
            </button>
            <button
              className="icon-button"
              aria-label={t("title.source.removeSeason")}
              title={t("title.source.removeSeason")}
              onClick={() => removeRelease(units, source.quality)}
            >
              <Trash2 size={16} />
            </button>
          </div>
        ))}
      </div>
    </section>
  );
}

function Overview({ text }: { text: string }) {
  const { t } = useT();
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);
  const textRef = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    const element = textRef.current;
    if (!element || expanded) return;
    const measure = () => setOverflows(element.scrollHeight > element.clientHeight + 1);
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [expanded, text]);

  return (
    <>
      <p ref={textRef} className={`title-hero__overview ${expanded ? "is-expanded" : ""}`}>
        {text}
      </p>
      {(overflows || expanded) && (
        <button className="text-button title-hero__more" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {expanded ? t("person.bio.less") : t("person.bio.more")}
        </button>
      )}
    </>
  );
}

function EpisodeRow({
  title,
  episode,
  target,
  pickBase,
  onMarkUpTo,
}: {
  title: TitleRef;
  episode: Episode;
  target: AddSourceTarget;
  pickBase: EpisodePickBase | null;
  onMarkUpTo: (() => void) | null;
}) {
  const key = unitKey("tv", title.id, episode.season, episode.episode);
  const stored = useLibrary((state) => state.sources[key]);
  const progress = useLibrary((state) => state.progress[key]);
  const { setWatched } = useLibrary.getState();
  const openAddSource = useUi((state) => state.openAddSource);
  const spoilerDescriptions = useSettings((state) => state.spoilerDescriptions);
  const spoilerStills = useSettings((state) => state.spoilerStills);
  const [revealed, setRevealed] = useState(false);
  const { t } = useT();

  const sources = useMemo(() => sortSources(stored ?? []), [stored]);
  const watched = isWatched(progress);
  const guarded = !watched && !revealed && spoilerDescriptions !== "show";
  const stillGuarded = !watched && !revealed && spoilerStills;
  const playable = sources.length > 0;
  const aired = episode.airDate !== "" && episode.airDate <= localDay(new Date());
  const findSource = () => openAddSource({ target: { ...target, defaultSeason: episode.season, defaultEpisode: episode.episode } });
  const [picking, setPicking] = useState(false);
  const autoPickable = !playable && aired && pickBase !== null;
  const still = imageUrl(episode.still, "w300");
  const hoverWarm = useHoverWarm(playable ? key : null);
  const watchedShare = progress && progress.duration > 0 ? Math.min(1, progress.position / progress.duration) : 0;

  const start = (preferredSourceId?: string) =>
    playOnStage({
      title,
      unitKey: key,
      season: episode.season,
      episode: episode.episode,
      episodeName: episode.name,
      preferredSourceId,
    });

  const pickAndPlay = () => {
    if (!pickBase || picking) return;
    setPicking(true);
    autoPlay({ ...pickBase, season: episode.season, episode: episode.episode })
      .then((found) => (found ? start() : findSource()))
      .catch(() => findSource())
      .finally(() => setPicking(false));
  };

  return (
    <div data-episode={episode.episode} className={`episode ${playable || autoPickable ? "is-playable" : ""} ${picking ? "is-picking" : ""} ${watched ? "is-watched" : ""} ${!playable && !aired ? "is-upcoming" : ""}`}>
      <div className="episode__media">
        <button
          className="episode__still"
          {...hoverWarm}
          disabled={!playable && !aired}
          onClick={() => (playable ? start() : autoPickable ? pickAndPlay() : findSource())}
          aria-label={playable || autoPickable ? t("title.episode.watch") : t("title.episode.find")}
        >
          {still ? (
            <img src={still} alt="" loading="lazy" draggable={false} className={stillGuarded ? "is-spoiler" : ""} />
          ) : (
            <div className="episode__blank" />
          )}
          {(playable || autoPickable) && (
            <span className="episode__play">
              {picking ? <LoaderCircle size={20} className="spin" /> : <Play size={20} fill="currentColor" />}
            </span>
          )}
          {!playable && !autoPickable && aired && (
            <span className="episode__find">
              <Search size={15} />
              {t("title.episode.find")}
            </span>
          )}
          {!playable && !aired && (
            <span className="episode__airs">{episode.airDate ? t("title.episode.airs", { date: formatDate(episode.airDate) }) : t("title.episode.airsUnknown")}</span>
          )}
          {watchedShare > 0 && !watched && (
            <div className="bar bar--thin">
              <i style={{ width: `${watchedShare * 100}%` }} />
            </div>
          )}
          {watched && (
            <span className="episode__seen">
              <Check size={13} />
            </span>
          )}
        </button>
        {still && stillGuarded && (
          <button className="episode__unveil" onClick={() => setRevealed(true)}>
            <Eye size={13} />
            <span>{t("title.episode.showStill")}</span>
          </button>
        )}
      </div>
      <div className="episode__body">
        <div className="episode__title">
          <span className="episode__number">{episode.episode}</span>
          {episode.name}
        </div>
        <div className="episode__meta">
          {[formatDate(episode.airDate), formatRuntime(episode.runtimeMinutes)].filter(Boolean).join(" · ")}
        </div>
        {episode.overview &&
          (guarded && spoilerDescriptions === "hide" ? (
            <button className="episode__reveal" onClick={() => setRevealed(true)}>
              <Eye size={13} />
              {t("title.episode.showDescription")}
            </button>
          ) : (
            <p
              className={`episode__overview ${guarded ? "is-veiled" : ""}`}
              role={guarded ? "button" : undefined}
              tabIndex={guarded ? 0 : undefined}
              aria-label={guarded ? t("title.episode.spoiler") : undefined}
              data-hint={guarded ? t("title.episode.spoilerHint") : undefined}
              onClick={guarded ? () => setRevealed(true) : undefined}
              onKeyDown={
                guarded
                  ? (event) => {
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        setRevealed(true);
                      }
                    }
                  : undefined
              }
            >
              {episode.overview}
            </p>
          ))}
      </div>
      <div className="episode__side">
        <div className="episode__chips">
          {sources.map((source) => (
            <QualityChip key={source.id} source={source} onRemove={() => removeSourceWithUndo(key, source)} />
          ))}
        </div>
        {onMarkUpTo && !watched && (
          <button className="icon-button" aria-label={t("title.episode.markUpTo")} title={t("title.episode.markUpTo")} onClick={onMarkUpTo}>
            <ListChecks size={16} />
          </button>
        )}
        <button
          className="icon-button"
          aria-label={watched ? t("title.episode.markUnwatched") : t("title.episode.markWatched")}
          title={watched ? t("title.episode.markUnwatched") : t("title.episode.markWatched")}
          onClick={() =>
            setWatched(key, !watched, { title, season: episode.season, episode: episode.episode, episodeName: episode.name })
          }
        >
          {watched ? <EyeOff size={16} /> : <Eye size={16} />}
        </button>
      </div>
    </div>
  );
}

function arcLabel(arc: Arc, details: Details): string {
  const name = arc.chunk ? "" : (details.seasons.find((item) => item.seasonNumber === arc.season)?.name ?? arc.name);
  return name ? `${name} · ${arc.first}-${arc.last}` : `${arc.first}-${arc.last}`;
}

function SeriesEpisodes({
  details,
  title,
  season,
  layout,
  focusEpisode,
  scrollToFocus,
  onSeasonChange,
  target,
  pickBase,
}: {
  details: Details;
  title: TitleRef;
  season: number;
  layout: EpisodeLayout | null;
  focusEpisode: number | null;
  scrollToFocus: boolean;
  onSeasonChange: (season: number, episode?: number) => void;
  target: AddSourceTarget;
  pickBase: EpisodePickBase | null;
}) {
  const seasonEpisodes = useAsync(() => tmdb.season(details.id, season), [details.id, season]);
  const sectionRef = useRef<HTMLElement>(null);
  const [jump, setJump] = useState("");
  const long = layout !== null && inLayout(layout, season);
  const seasonArcs = long ? layout!.arcs.filter((arc) => arc.season === season) : [];
  const [chunkFirst, setChunkFirst] = useState<number | null>(null);
  const currentArc =
    seasonArcs.length > 1
      ? (seasonArcs.find((arc) => arc.first === chunkFirst) ??
        (focusEpisode !== null ? seasonArcs.find((arc) => focusEpisode >= arc.first && focusEpisode <= arc.last) : undefined) ??
        seasonArcs[0])
      : null;
  const episodes = useMemo(
    () => ({
      ...seasonEpisodes,
      data:
        seasonEpisodes.data && currentArc
          ? seasonEpisodes.data.filter((episode) => episode.episode >= currentArc.first && episode.episode <= currentArc.last)
          : seasonEpisodes.data,
    }),
    [seasonEpisodes, currentArc],
  );

  useEffect(() => {
    const bar = sectionRef.current?.querySelector<HTMLElement>(".arc-bar__chips");
    const chip = bar?.querySelector<HTMLElement>(".chip.is-active");
    if (bar && chip) bar.scrollTo({ left: chip.offsetLeft - bar.clientWidth / 2 + chip.clientWidth / 2, behavior: "smooth" });
  }, [season, currentArc?.first, layout]);

  useEffect(() => {
    if (!scrollToFocus || focusEpisode === null || !episodes.data?.some((episode) => episode.episode === focusEpisode)) return;
    const row = sectionRef.current?.querySelector(`[data-episode="${focusEpisode}"]`);
    row?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [focusEpisode, scrollToFocus, episodes.data]);

  const goTo = (event: React.FormEvent) => {
    event.preventDefault();
    if (!layout) return;
    const number = Number.parseInt(jump, 10);
    const arc = Number.isFinite(number) ? arcOf(layout, number) : null;
    if (!arc) return;
    setChunkFirst(arc.chunk ? arc.first : null);
    onSeasonChange(arc.season, number);
    setJump("");
  };
  const sources = useLibrary((state) => state.sources);
  const progress = useLibrary((state) => state.progress);
  const openAddSource = useUi((state) => state.openAddSource);
  const { t, tn } = useT();

  const keyOf = (episode: Episode) => unitKey("tv", details.id, episode.season, episode.episode);
  const list = episodes.data ?? [];
  const total = list.length;
  const available = list.filter((episode) => sources[keyOf(episode)]).length;
  const watched = list.filter((episode) => isWatched(progress[keyOf(episode)])).length;
  const seasonWatched = total > 0 && watched === total;

  const note = [
    tn("common.episodes", total),
    available > 0 ? t("title.episodes.added", { count: available }) : "",
    watched > 0 ? t("title.episodes.watched", { count: watched }) : "",
  ]
    .filter(Boolean)
    .join(" · ");

  const markUpTo = async (until: Episode) => {
    const today = localDay(new Date());
    const earlierSeasons = details.seasons.filter((item) => item.seasonNumber !== specialsSeason && item.seasonNumber < until.season);
    const earlier = await Promise.all(earlierSeasons.map((item) => tmdb.season(details.id, item.seasonNumber).catch(() => [] as Episode[])));
    const chosen = [...earlier.flat(), ...list.filter((episode) => episode.episode <= until.episode)].filter(
      (episode) => episode.airDate !== "" && episode.airDate <= today,
    );
    const known = useLibrary.getState().progress;
    const fresh = chosen.filter((episode) => !isWatched(known[keyOf(episode)]));
    if (fresh.length === 0) return;
    const entries = fresh.map((episode) => ({
      unitKey: keyOf(episode),
      context: { title, season: episode.season, episode: episode.episode, episodeName: episode.name },
    }));
    useLibrary.getState().setManyWatched(entries, true);
    useUi.getState().toast(t("title.episode.markedUpTo", { count: fresh.length }), "success", {
      label: t("feed.dismissed.undo"),
      run: () => useLibrary.getState().setManyWatched(entries, false),
    });
  };

  const toggleSeasonWatched = () =>
    useLibrary.getState().setManyWatched(
      list.map((episode) => ({
        unitKey: keyOf(episode),
        context: { title, season: episode.season, episode: episode.episode, episodeName: episode.name },
      })),
      !seasonWatched,
    );

  return (
    <section className="section" ref={sectionRef}>
      <div className="section__head">
        <h2>{t("title.episodes")}</h2>
        {total > 0 && <span className="section__note">{note}</span>}
        <div className="section__actions">
          {total > 0 && (
            <button className="button" onClick={toggleSeasonWatched}>
              <CheckCheck size={16} />
              {seasonWatched ? t("title.season.unmark") : long ? t("title.arc.markWatched") : t("title.season.markWatched")}
            </button>
          )}
          <button className="button" onClick={() => openAddSource({ target })}>
            <Plus size={16} />
            {t("common.addTorrent")}
          </button>
        </div>
      </div>

      {layout ? (
        <div className="arc-bar">
          <form className="arc-bar__jump" onSubmit={goTo}>
            <input
              className="input arc-bar__input"
              inputMode="numeric"
              aria-label={t("title.arcs.jump")}
              placeholder={t("title.arcs.jump")}
              value={jump}
              onChange={(event) => setJump(event.target.value.replace(/\D/g, "").slice(0, 4))}
            />
            <button className="button button--small" type="submit" disabled={!jump}>
              {t("title.arcs.go")}
            </button>
          </form>
          <div className="chips chips--scroll arc-bar__chips" role="tablist" aria-label={t("title.arcs")}>
            {layout.arcs.map((arc) => {
              const active = arc.season === season && (!currentArc || currentArc.first === arc.first);
              return (
                <button
                  key={`${arc.season}:${arc.first}`}
                  role="tab"
                  aria-selected={active}
                  className={`chip ${active ? "is-active" : ""}`}
                  onClick={() => {
                    setChunkFirst(arc.chunk ? arc.first : null);
                    onSeasonChange(arc.season);
                  }}
                >
                  {arcLabel(arc, details)}
                </button>
              );
            })}
            {details.seasons
              .filter((item) => !inLayout(layout, item.seasonNumber))
              .map((item) => (
                <button
                  key={item.seasonNumber}
                  role="tab"
                  aria-selected={item.seasonNumber === season}
                  className={`chip ${item.seasonNumber === season ? "is-active" : ""}`}
                  onClick={() => onSeasonChange(item.seasonNumber)}
                >
                  {item.seasonNumber === specialsSeason ? t("common.specials") : item.name || t("common.season", { season: item.seasonNumber })}
                </button>
              ))}
          </div>
        </div>
      ) : (
        details.seasons.length > 1 && (
          <div className="chips chips--scroll">
            {details.seasons.map((item) => (
              <button
                key={item.seasonNumber}
                className={`chip ${item.seasonNumber === season ? "is-active" : ""}`}
                onClick={() => onSeasonChange(item.seasonNumber)}
              >
                {item.seasonNumber === specialsSeason ? t("common.specials") : t("common.season", { season: item.seasonNumber })}
              </button>
            ))}
          </div>
        )
      )}

      {episodes.error ? (
        <CatalogError onRetry={episodes.reload} />
      ) : episodes.loading ? (
        <div className="episode-list">
          {Array.from({ length: 5 }, (_, index) => (
            <div key={index} className="episode episode--skeleton" />
          ))}
        </div>
      ) : (
        <div className="episode-list">
          {(episodes.data ?? []).map((episode) => (
            <EpisodeRow
              key={episode.episode}
              title={title}
              episode={episode}
              target={target}
              pickBase={pickBase}
              onMarkUpTo={season !== specialsSeason && (episode.episode > 1 || season > 1) ? () => void markUpTo(episode) : null}
            />
          ))}
        </div>
      )}
    </section>
  );
}

function useResumeEpisode(details: Details | null): { season: number; episode: number; name?: string; resumed: boolean } | null {
  const progress = useLibrary((state) => state.progress);
  const sources = useLibrary((state) => state.sources);
  return useMemo(() => {
    if (!details || details.type !== "tv") return null;
    const prefix = `tv:${details.id}:`;

    const inProgress = Object.entries(progress)
      .filter(([key, item]) => key.startsWith(prefix) && !isWatched(item) && sources[key])
      .sort(([, a], [, b]) => b.updatedAt - a.updatedAt)[0];
    if (inProgress) {
      const [, item] = inProgress;
      return { season: item.season ?? 1, episode: item.episode ?? 1, name: item.episodeName, resumed: true };
    }

    const candidates = Object.keys(sources)
      .filter((key) => key.startsWith(prefix) && !isWatched(progress[key]))
      .map((key) => key.slice(prefix.length).split(":").map(Number))
      .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const first = candidates.find(([seasonNumber]) => seasonNumber !== specialsSeason) ?? candidates[0];
    return first ? { season: first[0], episode: first[1], resumed: false } : null;
  }, [details, progress, sources]);
}

function TrackerHint({ details, picked, onFind }: { details: Details; picked: PickEntry | undefined; onFind: () => void }) {
  const { t, tn } = useT();
  const background = useAvailability((state) => checkedOf(state.known, details));

  useEffect(() => {
    checkAvailability([details], true);
  }, [details]);

  const found = picked?.status === "ready" ? picked.candidates : [];
  const checked =
    found.length > 0
      ? {
          found: true,
          quality: [background?.found ? background.quality : "", ...found.map((candidate) => candidate.resolution || candidate.quality)].reduce(
            (best, quality) => (qualityRank(quality) > qualityRank(best) ? quality : best),
            "",
          ),
          seeds: Math.max(background?.found ? background.seeds : 0, ...found.map((candidate) => candidate.seeds)),
        }
      : background;
  if (!checked) return null;
  if (!checked.found) return <div className="title-hero__tracker is-missing">{t("title.tracker.none")}</div>;
  return (
    <div className="title-hero__tracker">
      <CircleCheck size={15} />
      {checked.quality ? t("title.tracker.found", { quality: checked.quality }) : t("title.tracker.foundPlain")}
      <span>· {tn("cards.available.seeds", checked.seeds)}</span>
      <button onClick={onFind}>{t("title.episode.find")}</button>
    </div>
  );
}

function TitleRating({ type, id, imdbId, catalogRating }: { type: MediaType; id: number; imdbId: string | null; catalogRating: number }) {
  useEffect(() => noteTitleRating(type, id, catalogRating, imdbId), [type, id, catalogRating, imdbId]);
  const imdb = useAsync(() => (imdbId ? backend.imdbRating(imdbId) : Promise.resolve(null)), [imdbId]);
  const fallback = useAsync(
    () => (imdb.loading || imdb.data ? Promise.resolve(null) : fallbackRating(type, id, catalogRating)),
    [type, id, catalogRating, imdb.loading, imdb.data],
  );
  const { t, tn, locale } = useT();
  if (imdb.loading) return null;
  if (imdb.data) {
    return (
      <span className="rating" title={tn("title.rating.imdb", imdb.data.votes, { votes: imdb.data.votes.toLocaleString(locale) })}>
        <Star size={13} fill="currentColor" />
        {imdb.data.rating.toFixed(1)}
      </span>
    );
  }
  if (!fallback.data) return null;
  return (
    <span className="rating" title={t("title.rating.tmdb")}>
      <Star size={13} fill="currentColor" />
      {fallback.data.toFixed(1)}
    </span>
  );
}

export default function TitlePage() {
  const params = useParams();
  const type = params.type as MediaType;
  const id = Number(params.id);
  const [searchParams, setSearchParams] = useSearchParams();
  const { t, tn, language } = useT();
  const navigate = useNavigate();
  const [trailerTitleId, setTrailerTitleId] = useState<number | null>(null);

  const details = useAsync(() => tmdb.details(type, id), [type, id]);
  const data = details.data && details.data.id === id ? details.data : null;
  const title = useMemo(() => (data ? toTitleRef(data) : null), [data]);

  useEffect(() => {
    if (title) recordActivity("title.open", { title: titleOf(title) });
  }, [title?.type, title?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const location = useLocation();
  const pageShown = location.pathname === `/title/${type}/${id}`;
  useEffect(() => {
    if (!title || !pageShown) return;
    const shownAt = Date.now();
    const viewed = titleOf(title);
    return () => {
      const seconds = Math.round((Date.now() - shownAt) / 1000);
      if (seconds >= minViewSeconds) recordActivity("title.view", { title: viewed, seconds });
    };
  }, [title?.type, title?.id, pageShown]); // eslint-disable-line react-hooks/exhaustive-deps
  const localized = useAsync(
    async () => (data && needsLocalizing(data, language) ? { id: data.id, type: data.type, ...(await localizedTexts(data, language)) } : null),
    [data, language],
  );
  const texts = localized.data && data && localized.data.id === data.id && localized.data.type === data.type ? localized.data : null;
  const shownTitle = texts?.title || data?.title || "";
  const logo = useTitleLogo(data ? type : null, data ? id : null, data?.language ?? "");
  const shownOverview = texts?.overview || data?.overview || "";
  const shownGenres = texts?.genres ?? data?.genres ?? [];
  const genreIds = data && data.genreIds.length === shownGenres.length ? data.genreIds : [];
  const shownTags = useMemo(() => {
    const seen = new Set(shownGenres.map((genre) => genre.toLowerCase()));
    const tags: { id: number; name: string; label: string }[] = [];
    for (const keyword of data?.keywords ?? []) {
      const label = tagLabel(keyword.name, language);
      if (!label || seen.has(label.toLowerCase())) continue;
      seen.add(label.toLowerCase());
      tags.push({ id: keyword.id, name: keyword.name, label });
      if (tags.length >= shownTagLimit) break;
    }
    return tags;
  }, [data, shownGenres, language]);
  const browseKind = data?.isAnime ? "anime" : type;
  const shownRef = useMemo(() => (title ? { ...title, title: shownTitle || title.title } : null), [title, shownTitle]);

  const movieSources = useLibrary((state) => state.sources[unitKey("movie", id)]);
  const resume = useResumeEpisode(data);
  const layoutState = useAsync(
    () => (data && type === "tv" ? episodeLayout(data.id, data.seasons, data.isAnime) : Promise.resolve(null)),
    [data?.id, data?.seasons, type],
  );
  const layout = layoutState.data ?? null;
  const [focusEpisode, setFocusEpisode] = useState<number | null>(() => {
    const asked = Number(searchParams.get("e"));
    return Number.isInteger(asked) && asked > 0 ? asked : null;
  });
  const { openAddSource, setPageTarget } = useUi.getState();

  const firstSeason = data?.seasons.find((season) => season.seasonNumber !== specialsSeason)?.seasonNumber ?? data?.seasons[0]?.seasonNumber ?? 1;
  const requestedSeason = searchParams.get("s");
  const season = requestedSeason !== null ? Number(requestedSeason) : (resume?.season ?? firstSeason);

  const target = useMemo<AddSourceTarget | null>(
    () =>
      data && title
        ? {
            title,
            originalTitle: data.originalTitle,
            originalLanguage: data.language,
            seasons: data.seasons,
            defaultSeason: season,
            ...(layoutState.loading ? {} : { layout }),
          }
        : null,
    [data, title, season, layout, layoutState.loading],
  );

  useEffect(() => {
    setPageTarget(target);
    return () => setPageTarget(null);
  }, [target, setPageTarget]);

  // The page may stay alive hidden in the page stack: a trailer must not keep playing behind it.
  useEffect(() => () => setTrailerTitleId(null), []);

  useEffect(() => {
    if (!data || !shownRef || localized.loading) return;
    const regularEpisodes = data.seasons
      .filter((item) => item.seasonNumber !== specialsSeason)
      .reduce((sum, item) => sum + item.episodeCount, 0);
    useLibrary.getState().noteTitleDetails(shownRef, data.type === "tv" ? regularEpisodes : undefined, data.runtimeMinutes);
  }, [data, shownRef, localized.loading]);

  const heroUnit = type === "movie" ? unitKey("movie", id) : resume ? unitKey("tv", id, resume.season, resume.episode) : null;
  const heroWarm = useHoverWarm(heroUnit);
  const stageSession = useStageSession(title);
  const stageOnPage = useSettings((state) => state.playerPlacement === "page");
  const autoPickOn = useSettings((state) => state.autoPick);
  const episodePickBase = useMemo<EpisodePickBase | null>(
    () =>
      data && shownRef && autoPickOn && !layoutState.loading
        ? { title: shownRef, originalTitle: data.originalTitle, originalLanguage: data.language, seasons: data.seasons, layout: layoutState.data ?? null, anime: data.isAnime }
        : null,
    [data, shownRef, autoPickOn, layoutState.loading, layoutState.data],
  );
  const libraryProgress = useLibrary((state) => state.progress);
  const pickSeason = useAsync(
    () => (data && type === "tv" && !resume ? tmdb.season(data.id, season) : Promise.resolve([])),
    [data?.id, type, season, resume === null],
  );
  const pickTarget = useMemo<PickTarget | null>(() => {
    if (!data || !shownRef || !stageOnPage || !autoPickOn || layoutState.loading) return null;
    const base = { title: shownRef, originalTitle: data.originalTitle, originalLanguage: data.language, seasons: data.seasons, anime: data.isAnime };
    if (type === "movie") return movieSources?.length ? null : { ...base, runtimeMinutes: data.runtimeMinutes };
    if (resume) return null;
    const today = localDay(new Date());
    const aired = (pickSeason.data ?? []).filter((episode) => episode.airDate !== "" && episode.airDate <= today);
    const next = aired.find((episode) => !isWatched(libraryProgress[unitKey("tv", data.id, episode.season, episode.episode)])) ?? aired[0];
    return next ? { ...base, season: next.season, episode: next.episode, layout: layoutState.data ?? null } : null;
  }, [data, shownRef, stageOnPage, autoPickOn, type, movieSources, resume, pickSeason.data, libraryProgress, layoutState.loading, layoutState.data]);
  const pick = useStagePick(pickTarget);
  const [pickBusy, setPickBusy] = useState(false);

  useEffect(() => {
    if (data) warmTitleResume(type, data.id);
  }, [type, data?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  if (details.error) {
    return (
      <div className="page">
        <CatalogError onRetry={details.reload} />
      </div>
    );
  }
  if (!data || !title || !shownRef || !target) return <div className="page page--flush"><div className="title-hero title-hero--skeleton" /></div>;

  const backdrop = imageUrl(data.backdrop, "w1280");
  const regularSeasons = data.seasons.filter((item) => item.seasonNumber !== specialsSeason).length;
  const seasonPoster = type === "tv" && regularSeasons > 1 && season !== specialsSeason ? data.seasons.find((item) => item.seasonNumber === season)?.poster : null;
  const poster = imageUrl(seasonPoster ?? data.poster, "w500");
  const bestMovieSource = type === "movie" && movieSources?.length ? sortSources(movieSources)[0] : null;

  const meta = [
    data.year,
    typeLabel(data),
    type === "movie"
      ? formatRuntime(data.runtimeMinutes)
      : layout
        ? tn("common.episodes", layout.last)
        : data.seasons.length > 0
          ? tn("title.seasons", data.seasons.filter((s) => s.seasonNumber !== specialsSeason).length || 1)
          : "",
    data.countries.slice(0, 2).join(", "),
  ].filter(Boolean);

  const playResume = () => {
    if (bestMovieSource) {
      playOnStage({ title: shownRef, unitKey: unitKey("movie", id) });
      return;
    }
    if (resume) {
      playOnStage({
        title: shownRef,
        unitKey: unitKey("tv", id, resume.season, resume.episode),
        season: resume.season,
        episode: resume.episode,
        episodeName: resume.name,
      });
    }
  };
  const canPlay = Boolean(bestMovieSource || resume);
  const startPick = () => {
    if (!pick.key || !pickTarget || pickBusy) return;
    if (pick.entry?.status === "none" || pick.entry?.status === "failed") {
      openAddSource({ target: pickTarget.season !== undefined ? { ...target, defaultSeason: pickTarget.season, defaultEpisode: pickTarget.episode } : target });
      return;
    }
    setPickBusy(true);
    commitPick(pick.key)
      .then((ready) => {
        if (!ready) {
          useUi.getState().toast(t("stage.pick.noFile"), "error");
          return;
        }
        playOnStage({
          title: shownRef,
          unitKey: unitKey(type, id, pickTarget.season, pickTarget.episode),
          season: pickTarget.season,
          episode: pickTarget.episode,
        });
      })
      .catch((error) => useUi.getState().toast(describeError(error), "error"))
      .finally(() => setPickBusy(false));
  };
  const playLabel = resume
    ? `${resume.resumed ? t("title.resume") : t("title.watch")} · ${layout && inLayout(layout, resume.season) ? t("tracker.long.single", { episode: resume.episode }) : t("title.episodeShort", { season: resume.season, episode: resume.episode })}`
    : t("title.watch");

  return (
    <div className="page page--flush">
      <section className="title-hero">
        {backdrop && <img className="title-hero__backdrop" src={backdrop} alt="" draggable={false} />}
        <div className="title-hero__shade" />
        <div className="title-hero__body">
          <div className="title-hero__poster">{poster && <img src={poster} alt="" draggable={false} />}</div>
          <div className="title-hero__info">
            <h1 className={logo ? "has-logo" : ""}>
              {logo ? <TitleLogoImage key={logo.url} logo={logo} title={shownTitle} originalTitle={data.originalTitle} fit={titleLogoFit} /> : shownTitle}
            </h1>
            {(!logo || logo.native) && data.originalTitle && data.originalTitle !== shownTitle && <div className="title-hero__original">{data.originalTitle}</div>}
            <div className="title-hero__meta">
              <TitleRating type={data.type} id={data.id} imdbId={data.imdbId} catalogRating={data.rating} />
              {meta.map((item) => (
                <span key={item}>{item}</span>
              ))}
            </div>
            {(shownGenres.length > 0 || shownTags.length > 0) && (
              <div className="title-hero__genres">
                {shownGenres.map((genre, index) =>
                  genreIds[index] ? (
                    <button
                      key={genre}
                      className="tag tag--link"
                      title={t("title.genre.browse", { genre })}
                      onClick={() => navigate(`/browse?${new URLSearchParams({ kind: browseKind, genres: String(genreIds[index]) })}`)}
                    >
                      {genre}
                    </button>
                  ) : (
                    <span key={genre} className="tag">
                      {genre}
                    </span>
                  ),
                )}
                {shownTags.map((tag) => (
                  <button
                    key={tag.id}
                    className="tag tag--link tag--theme"
                    title={t("title.genre.browse", { genre: tag.label })}
                    onClick={() => navigate(`/browse?${new URLSearchParams({ kind: browseKind, tag: String(tag.id), tagName: tag.name })}`)}
                  >
                    {tag.label}
                  </button>
                ))}
              </div>
            )}
            {data.directors.length > 0 && (
              <div className="title-hero__crew">
                <span>{tn(type === "movie" ? "person.directors" : "person.creators", Math.min(data.directors.length, namedDirectorCount))}</span>
                {data.directors.slice(0, namedDirectorCount).map((person) => (
                  <Link key={person.id} to={`/person/${person.id}`}>
                    {person.name}
                  </Link>
                ))}
              </div>
            )}
            {data.tagline && <div className="title-hero__tagline">{data.tagline}</div>}
            <Overview text={shownOverview || t("title.noOverview")} />
            <div className="title-hero__actions">
              {canPlay ? (
                <button className="button button--primary button--large" {...heroWarm} onClick={playResume}>
                  <Play size={18} fill="currentColor" />
                  {playLabel}
                </button>
              ) : (
                <button className="button button--primary button--large" onClick={() => openAddSource({ target })}>
                  <Plus size={18} />
                  {t("common.addTorrent")}
                </button>
              )}
              <WatchTogetherButton title={shownRef} canPlay={canPlay} onPlay={playResume} />
              <StatusMenu title={shownRef} />
              {data.videos.length > 0 && (
                <button className="button button--large" aria-haspopup="dialog" onClick={() => setTrailerTitleId(id)}>
                  <Clapperboard size={18} />
                  {t("title.trailer")}
                </button>
              )}
              <ShareButton type={type} id={id} name={shownTitle} />
            </div>
            {(type === "tv" || !bestMovieSource) && <TrackerHint details={data} picked={pick.entry} onFind={() => openAddSource({ target })} />}
            <RatingStars title={shownRef} />
            <TitleTime title={shownRef} />
          </div>
        </div>
      </section>

      <div className="page__rows">
        {stageOnPage && (canPlay || stageSession || pickTarget) && (
          <PlayerStage
            title={shownRef}
            backdrop={data.backdrop}
            playUnit={canPlay ? heroUnit : null}
            playLabel={
              canPlay || !pickTarget || pickTarget.season === undefined
                ? playLabel
                : `${t("title.watch")} · ${layout && inLayout(layout, pickTarget.season) ? t("tracker.long.single", { episode: pickTarget.episode ?? "" }) : t("title.episodeShort", { season: pickTarget.season, episode: pickTarget.episode ?? "" })}`
            }
            busy={pickBusy}
            onIntent={!canPlay && pick.key ? () => void preparePick(pick.key!, true).catch(() => undefined) : undefined}
            note={!canPlay && pickTarget ? <PickNote entry={pick.entry} chosen={pick.chosen} /> : undefined}
            onPlay={canPlay ? playResume : startPick}
            side={
              type === "tv" ? (
                <StageEpisodes
                  details={data}
                  title={shownRef}
                  season={season}
                  layout={layout}
                  pickBase={episodePickBase}
                  onSeasonChange={(next) => setSearchParams({ s: String(next) }, { replace: true })}
                  onFind={(nextSeason, episode) => openAddSource({ target: { ...target, defaultSeason: nextSeason, defaultEpisode: episode } })}
                />
              ) : undefined
            }
          />
        )}
        {type === "tv" && <SeasonSources title={shownRef} season={season} />}
        {type === "movie" ? (
          <MovieSources title={shownRef} target={target} hideEmpty={Boolean(pickTarget) && stageOnPage} />
        ) : (
          <SeriesEpisodes
            details={data}
            title={shownRef}
            season={season}
            layout={layout}
            focusEpisode={focusEpisode ?? (resume && resume.season === season ? resume.episode : null)}
            scrollToFocus={focusEpisode !== null || !stageOnPage}
            target={target}
            pickBase={episodePickBase}
            onSeasonChange={(next, episode) => {
              setFocusEpisode(episode ?? null);
              setSearchParams({ s: String(next) }, { replace: true });
            }}
          />
        )}

        {data.cast.length > 0 && (
          <section className="section">
            <div className="section__head">
              <h2>{t("title.cast")}</h2>
            </div>
            <div className="cast">
              {data.cast.map((person) => {
                const photo = imageUrl(person.photo, "w185");
                return (
                  <Link key={person.id} className="cast__person" to={`/person/${person.id}`} draggable={false}>
                    <div className="cast__photo">{photo ? <img src={photo} alt="" loading="lazy" draggable={false} /> : person.name.slice(0, 1)}</div>
                    <strong>{person.name}</strong>
                    <span>{person.character}</span>
                  </Link>
                );
              })}
            </div>
          </section>
        )}

        <Gallery type={type} id={id} />

        {data.collection && <FranchiseRow collection={data.collection} currentId={id} />}

        {data.isAnime && <AnimeOrder names={[data.originalTitle, data.title]} type={type} year={Number(data.year) || null} />}

        {data.recommendations.length > 0 && <PosterRow title={t("title.similar")} items={data.recommendations} />}
      </div>

      {trailerTitleId === id && data.videos.length > 0 && (
        <TrailerOverlay
          title={data.title}
          videos={data.videos}
          onClose={() => setTrailerTitleId(null)}
          onWatched={(watch) => {
            if (title) recordActivity("trailer", { title: titleOf(title), ...watch });
          }}
        />
      )}
    </div>
  );
}
