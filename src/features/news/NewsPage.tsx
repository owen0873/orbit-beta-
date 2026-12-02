import { useEffect, useMemo, useState } from "react";
import { Button, Card, EmptyState, ErrorState } from "../../components/ui";
import { IconExternal, IconRefresh } from "../../components/icons";
import { timeAgo } from "../../lib/format";
import { NEWS_SECTIONS, type NewsSectionId } from "./sections";
import { useNews, type NewsItem } from "./api";
import { ProviderLogo } from "./ProviderLogo";

function useNow(everyMs: number) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(t);
  }, [everyMs]);
  return now;
}

const fullTime = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: "full", timeStyle: "short" });
const shortTime = (iso: string) => new Date(iso).toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
const sentence = (names: string[]) => new Intl.ListFormat("en", { style: "long", type: "conjunction" }).format(names);

function NewsCard({ item, name, now }: { item: NewsItem; name: string; now: number }) {
  return (
    <article className="news-card">
      <div className="news-top">
        <ProviderLogo id={item.provider} name={name} />
        <div className="news-who">
          <b>{name}</b>
          <time dateTime={item.publishedAt} title={fullTime(item.publishedAt)}>
            {timeAgo(item.publishedAt, now)}<span className="faint"> · {shortTime(item.publishedAt)}</span>
          </time>
        </div>
      </div>
      <h3><a href={item.url} target="_blank" rel="noopener noreferrer">{item.title}<span className="sr-only"> (opens {name} in a new tab)</span></a></h3>
      {item.summary && <p>{item.summary}</p>}
      <div className="news-foot" aria-hidden="true">Read on {name}<IconExternal /></div>
    </article>
  );
}

function NewsSkeleton() {
  return (
    <div className="news-grid" aria-busy="true" aria-label="Loading articles" role="status">
      {Array.from({ length: 6 }, (_, i) => (
        <div key={i} className="news-card">
          <div className="skel" style={{ height: 40, width: "55%" }} />
          <div className="skel" style={{ height: 64 }} />
          <div className="skel" style={{ height: 38 }} />
        </div>
      ))}
    </div>
  );
}

export function NewsPage({ section }: { section: NewsSectionId }) {
  const meta = NEWS_SECTIONS.find((s) => s.id === section) ?? NEWS_SECTIONS[0];
  const q = useNews(section);
  const now = useNow(30_000);
  const [pick, setPick] = useState("all");
  const data = q.data;

  const names = useMemo(() => new Map((data?.providers ?? []).map((p) => [p.id, p.name])), [data]);
  const withArticles = (data?.providers ?? []).filter((p) => p.count > 0);
  const chosen = withArticles.some((p) => p.id === pick) ? pick : "all";
  const shown = (data?.items ?? []).filter((i) => chosen === "all" || i.provider === chosen);
  const down = (data?.providers ?? []).filter((p) => !p.ok).map((p) => p.name);
  const sources = (data?.providers ?? []).filter((p) => p.ok).map((p) => p.name);

  return (
    <div className="page">
      <div className="page-head">
        <div className="grow">
          <h1>{meta.title}</h1>
          <p>{meta.blurb}{sources.length ? `, from ${sentence(sources)}` : ""}. Every headline opens the original article on the publisher's own site.</p>
        </div>
        <div className="row">
          {q.dataUpdatedAt > 0 && <span className="faint" style={{ fontSize: 12.5 }}>Updated {timeAgo(new Date(q.dataUpdatedAt).toISOString(), now)}</span>}
          <Button size="sm" onClick={() => void q.refetch()} loading={q.isFetching}><IconRefresh />Refresh</Button>
        </div>
      </div>

      {q.isLoading ? <NewsSkeleton /> : !data ? (
        <Card><ErrorState error={q.error} onRetry={() => void q.refetch()} /></Card>
      ) : (
        <>
          {withArticles.length > 1 && (
            <div className="filterbar" role="group" aria-label="Show articles from">
              <button type="button" className="chipbtn" aria-pressed={chosen === "all"} onClick={() => setPick("all")}>All<span className="n">{data.items.length}</span></button>
              {withArticles.map((p) => (
                <button key={p.id} type="button" className="chipbtn" aria-pressed={chosen === p.id} onClick={() => setPick(p.id)}>
                  <ProviderLogo id={p.id} name={p.name} size={16} bare />{p.name}<span className="n">{p.count}</span>
                </button>
              ))}
            </div>
          )}
          {shown.length === 0 ? (
            <Card><EmptyState title="No recent articles">Nothing new from these sources in the last two weeks.</EmptyState></Card>
          ) : (
            <div className="news-grid">
              {shown.map((i) => <NewsCard key={i.id} item={i} name={names.get(i.provider) ?? i.provider} now={now} />)}
            </div>
          )}
          <p className="faint news-note">
            Headlines and short summaries come from each publisher's public RSS feed and are refreshed every few minutes.
            {down.length > 0 && <> Couldn't reach {sentence(down)} just now, so {down.length === 1 ? "its" : "their"} articles are missing.</>}
            {q.isError && <> The latest refresh failed; showing what was loaded before.</>}
          </p>
        </>
      )}
    </div>
  );
}
