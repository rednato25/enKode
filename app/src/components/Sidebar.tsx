import { memo, type RefObject } from "react";
import type { SidebarModel } from "../app/useSidebarModel";
import type { BrokenFilm } from "../lib/bridge";
import { cx } from "../lib/cx";
import { episodeLabels, filmLabel } from "../lib/series";
import type { SidebarGroup } from "../lib/sidebarSections";
import { Button } from "./Button";
import { EmptyState } from "./EmptyState";
import { FilmListItem } from "./FilmListItem";
import { Icon } from "./Icon";
import { BrokenFilms, SidebarNotice } from "./SidebarNotices";

interface SidebarProps {
  model: SidebarModel;
  /** Folders whose film.json cannot be read. */
  broken: BrokenFilm[];
  /** What the last read could not get. */
  notice: string | null;
  onRetry: () => void;
  onOpenFolder: (path: string) => void;
  workDir: string;
  selectedFilmId: string;
  onNewFilm: () => void;
  onCompareSources?: () => void;
  onStorage?: () => void;
  /** Without it films cannot be picked for a batch. */
  onOpenBatch?: (filmIds: string[], intent?: "tests" | "encodes") => void;
  newFilmDisabled: boolean;
  newFilmReason?: string;
  newFilmButtonRef: RefObject<HTMLButtonElement | null>;
  searchInputRef: RefObject<HTMLInputElement | null>;
  dirtyFilmId?: string;
  inert?: boolean;
}

export const Sidebar = memo(function Sidebar({
  model,
  broken,
  notice,
  onRetry,
  onOpenFolder,
  workDir,
  selectedFilmId,
  onNewFilm,
  onCompareSources,
  onStorage,
  onOpenBatch,
  newFilmDisabled,
  newFilmReason,
  newFilmButtonRef,
  searchInputRef,
  dirtyFilmId,
  inert = false,
}: SidebarProps) {
  const { query, sections, picked } = model;
  const batch = (intent?: "tests" | "encodes") => {
    onOpenBatch?.([...picked], intent);
    model.clearPicked();
  };

  const renderGroup = (group: SidebarGroup) => {
    const inSeries = Boolean(group.title);
    const collapsed = model.isCollapsed(group);
    const names = inSeries
      ? episodeLabels(group.rows.map((row) => row.film))
      : group.rows.map((row) => filmLabel(row.film));
    return (
      <div key={group.key} className={inSeries ? "seriesgroup" : undefined}>
        {inSeries ? (
          <button
            type="button"
            className={cx("serieshead", collapsed && "collapsed")}
            aria-expanded={!collapsed}
            title={`${group.title}: ${group.summary}`}
            onClick={() => model.toggleGroup(group)}
          >
            <Icon name="chevron" size={12} />
            <span className="seriestitle">{group.title}</span>
            <span className="seriescount">{collapsed ? group.summary : group.rows.length}</span>
          </button>
        ) : null}
        {group.rows.map(({ film, stage }, index) =>
          collapsed && film.id !== selectedFilmId ? null : (
            <FilmListItem
              key={film.id}
              filmId={film.id}
              name={names[index]}
              year={inSeries ? "" : film.year}
              tooltip={`${film.title}${film.year ? ` (${film.year})` : ""}\n${film.codec}, ${film.subtitle}\n${film.id}`}
              label={stage.label}
              tone={stage.tone}
              percent={stage.percent}
              compact={stage.section === "finished"}
              inSeries={inSeries}
              active={film.id === selectedFilmId}
              picked={picked.has(film.id)}
              dirty={film.id === dirtyFilmId}
              onActivate={model.activate}
            />
          ),
        )}
      </div>
    );
  };

  return (
    <aside className="sidebar" aria-label="Films" inert={inert}>
      <div className="sidehead">
        <div className="sidetitle" title={workDir}>
          Films
        </div>
        <button
          className="newbtn"
          type="button"
          disabled={newFilmDisabled}
          title={newFilmReason ?? "Create film (Ctrl+N)"}
          onClick={onNewFilm}
          ref={newFilmButtonRef}
        >
          <Icon name="plus" size={13} strokeWidth={2.4} />
          Create film
        </button>
      </div>
      <div className="searchwrap">
        <div className="search">
          <Icon name="search" size={13} strokeWidth={2} />
          <input
            ref={searchInputRef}
            type="text"
            value={query}
            onChange={(event) => model.setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") model.openFirst();
              else if (event.key === "Escape" && query) {
                event.stopPropagation();
                model.setQuery("");
              }
            }}
            placeholder="Search films…"
            aria-label="Search films"
            spellCheck={false}
          />
          <kbd>Ctrl K</kbd>
        </div>
      </div>
      <SidebarNotice notice={notice} onRetry={onRetry} />
      <div className="sidelists">
        <BrokenFilms broken={broken} onOpenFolder={onOpenFolder} />
        {!sections.length && query.trim() ? (
          <EmptyState compact icon="search" title="No film matches" description={`Nothing found for “${query.trim()}”.`} />
        ) : null}
        {sections.map((section) => (
          <section key={section.key} aria-label={section.title}>
            <h3 className={cx("sect", section.key === "needsYou" && "attention")}>
              {section.title} <span>{section.count}</span>
            </h3>
            {section.groups.map(renderGroup)}
            {section.hidden ? (
              <button type="button" className="showall" onClick={model.showAllFinished}>
                Show {section.hidden} more
              </button>
            ) : null}
          </section>
        ))}
      </div>
      {onOpenBatch && picked.size ? (
        <div className="pickbar" role="region" aria-label="Selected films">
          <div className="pickhead">
            <strong>
              {picked.size} {picked.size === 1 ? "film" : "films"}
            </strong>
            <button type="button" className="linkbtn" onClick={model.clearPicked}>
              Clear
            </button>
          </div>
          <div className="pickactions">
            <Button size="sm" variant="primary" onClick={() => batch()}>
              Open in Batch
            </Button>
            <Button size="sm" onClick={() => batch("tests")}>
              Queue tests
            </Button>
            <Button size="sm" onClick={() => batch("encodes")}>
              Queue encodes
            </Button>
          </div>
        </div>
      ) : null}
      {onCompareSources || onStorage ? (
        <div className="sidefoot">
          {onCompareSources ? (
            <button
              type="button"
              onClick={onCompareSources}
              title="Compare two or more videos in VSView without creating a film"
            >
              <Icon name="compare" size={13} />
              Compare sources
            </button>
          ) : null}
          {onStorage ? (
            <button type="button" onClick={onStorage} title="Disk space per film, and safe clean-up">
              <Icon name="folder" size={13} />
              Storage
            </button>
          ) : null}
        </div>
      ) : null}
    </aside>
  );
});
