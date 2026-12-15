import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { RadioTower } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { api } from "@/lib/apiClient";

interface Feed {
  stationId: string;
  obs: { windSpeed: number | null; windGust: number | null; direction: string | null; stationName: string | null; timestamp: string } | null;
  health: { state: 'ok' | 'recovering' | 'down'; fault?: 'silent' | 'stuck' | 'zero'; since?: number | null };
}
interface SiteFeeds { siteId: string; siteName: string; main: Feed; backup: Feed | null; using: 'main' | 'backup' | 'none' }

const FAULT = { silent: 'No readings', stuck: 'Stuck', zero: 'Only zeros' };
const USING = {
  main: { text: 'OK', cls: 'bg-green-100 text-green-800' },
  backup: { text: 'On backup', cls: 'bg-amber-100 text-amber-800' },
  none: { text: 'Down, showing forecast', cls: 'bg-red-100 text-red-800' },
};
const time = (t: string | number) => new Date(t).toLocaleString('en-AU', { timeZone: 'Australia/Melbourne', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

function FeedCell({ feed }: { feed: Feed | null }) {
  if (!feed) return <span className="text-muted-foreground">None</span>;
  const { obs, health } = feed;
  return (
    <div>
      <div className="font-medium text-ink">{obs?.stationName || feed.stationId}</div>
      {obs && <div className="text-xs text-muted-foreground">{obs.windSpeed}G{obs.windGust} {obs.direction} · {time(obs.timestamp)}</div>}
      {health.state === 'down' && <div className="text-xs font-semibold text-red-600">{FAULT[health.fault ?? 'silent']}{health.since ? ` since ${time(health.since)}` : ''}</div>}
      {health.state === 'recovering' && <div className="text-xs font-semibold text-amber-700">Coming back</div>}
    </div>
  );
}

/** Admin → Weather: every site's live wind station and its backup. */
export function LiveFeedsCard({ token }: { token: string | null }) {
  const { data, error } = useQuery({
    queryKey: ['admin', 'live-feeds'],
    queryFn: () => api.get<SiteFeeds[]>('/api/weather/feeds', token ?? undefined),
    enabled: !!token,
    refetchInterval: 60_000,
  });
  const rank = { none: 0, backup: 1, main: 2 };
  const rows = [...(data ?? [])].sort((a, b) => rank[a.using] - rank[b.using] || a.siteName.localeCompare(b.siteName));
  const count = (u: SiteFeeds['using']) => rows.filter(r => r.using === u).length;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center text-ink"><RadioTower className="w-5 h-5 mr-2 text-accent" />Live wind stations</CardTitle>
        <CardDescription>
          {data ? `${count('main')} OK, ${count('backup')} on backup, ${count('none')} down. ` : ''}
          A site switches to its backup when the main station stops, sticks on one reading or sends only zeros for 24 hours, and switches back after three good readings.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {error && <p className="text-sm text-red-600">Could not load the stations.</p>}
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead><tr className="text-xs text-muted-foreground border-b"><th className="py-2 pr-4">Site</th><th className="py-2 pr-4">Status</th><th className="py-2 pr-4">Main station</th><th className="py-2">Backup</th></tr></thead>
            <tbody>
              {rows.map(r => (
                <tr key={r.siteId} className="border-b align-top">
                  <td className="py-2 pr-4"><Link to={`/admin/sites/${r.siteId}/edit`} className="text-accent hover:underline">{r.siteName}</Link></td>
                  <td className="py-2 pr-4"><span className={`inline-block rounded-full px-2 py-0.5 text-xs font-semibold whitespace-nowrap ${USING[r.using].cls}`}>{USING[r.using].text}</span></td>
                  <td className="py-2 pr-4"><FeedCell feed={r.main} /></td>
                  <td className="py-2"><FeedCell feed={r.backup} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </CardContent>
    </Card>
  );
}
