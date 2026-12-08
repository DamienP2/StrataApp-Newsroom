// L'historique d'un conducteur ou d'un sujet : qui a changé quoi, et quand (le plus récent en haut).
import { useEffect, useState } from 'react';
import { History as HistoryIcon } from 'lucide-react';
import { Empty, Modal, t } from '@strata/ui';
import { api } from './api';
import { useLive } from './live';
import { Avatar, STATUS_LABEL } from './parts';
import { serverTz } from './servertime';
import { fmt } from './time';

export interface Entry {
  id: number;
  at: number;
  story: string;
  slug: string;
  by: string;
  what: string;
  detail: Record<string, unknown> | null;
}

const KINDS: Record<string, string> = { VIDEO: 'Video', CG: 'Graphic', LIVE: 'Live', AUDIO: 'Sound' };

/** Ce qu'une ligne dit, en clair. */
export function says(e: Entry): string {
  const d = (e.detail ?? {}) as Record<string, string | number | boolean>;
  const item = String(d.item ?? '');
  switch (e.what) {
    case 'story.add':
      return d.brk ? t('Added a break') : d.seq ? t('Added a sequence') : d.jingle ? t('Added a media item') : t('Created the story');
    case 'story.delete':
      return t('Deleted the story');
    case 'story.move':
      return t('Moved the story');
    case 'story.copy':
      return t('Copied from {name}', { name: String(d.from ?? '') });
    case 'text':
      return t('Edited the text');
    case 'item.add':
      return t('Added {name}', { name: item });
    case 'item.replace':
      return t('Replaced by {name}', { name: item });
    case 'item.remove':
      return t('Removed {name}', { name: item });
    case 'element.add':
      return `${t('Added')} ${t(KINDS[String(d.kind)] ?? 'Element').toLowerCase()} ${item}`.trim();
    case 'element.set':
      return t('Changed {name}', { name: item });
    case 'room.send':
      return t('Sent to the control room');
    case 'room.unsend':
      return t('Removed from the control room');
    case 'rundown.create':
      return t('Created the rundown');
    case 'rundown.patch':
      return t('Changed the rundown');
    case 'air.start':
      return t('Went on air');
    case 'air.next':
      return t('Next story on air');
    case 'air.set':
      return t('Put on air');
    case 'air.stop':
      return t('End of broadcast');
    case 'story.patch': {
      const out: string[] = [];
      if ('slug' in d) out.push(`${t('Title')} : ${d.slug}`);
      if ('status' in d) out.push(`${t('Status')} : ${t(STATUS_LABEL[d.status as keyof typeof STATUS_LABEL] ?? String(d.status))}`);
      if ('kind' in d) out.push(`${t('Type')} : ${d.kind}`);
      if ('presenter' in d && !('onAir' in d)) out.push(`${t('Presenter')} : ${d.presenter || '—'}`);
      if ('assignee' in d && !('crew' in d)) out.push(`${t('Assigned')} : ${d.assignee || '—'}`);
      const who = (v: unknown) => (Array.isArray(v) ? v.map((p) => (p as { name?: string }).name).filter(Boolean).join(', ') : '') || '—';
      if ('onAir' in d) out.push(`${t('On-air people')} : ${who(d.onAir)}`);
      if ('crew' in d) out.push(`${t('Team')} : ${who(d.crew)}`);
      if ('plan' in d) out.push(`${t('Planned')} : ${fmt(Number(d.plan))}`);
      if ('float' in d) out.push(d.float ? t('Left out of the timing') : t('Counted in the timing'));
      if ('hold' in d) out.push(d.hold ? t('Held duration') : t('Measured duration'));
      if ('prep' in d) out.push(d.prep ? t('Moved to preparation') : t('Back in the rundown'));
      return out.join(' · ') || t('Changed the story');
    }
    default:
      return e.what;
  }
}

function when(ms: number): string {
  const tz = serverTz();
  const day = (x: number) => new Date(x).toLocaleDateString('fr-FR', { timeZone: tz });
  const time = new Date(ms).toLocaleTimeString('fr-FR', { timeZone: tz, hour: '2-digit', minute: '2-digit', second: '2-digit' });
  return day(ms) === day(Date.now()) ? time : `${new Date(ms).toLocaleDateString('fr-FR', { timeZone: tz, day: 'numeric', month: 'short' })} ${time}`;
}

export function HistoryDialog({ story, title, onClose }: { story?: string; title: string; onClose: () => void }) {
  const rd = useLive((s) => s.rd);
  const stories = useLive((s) => s.stories);
  const rev = rd?.rev;
  const [list, setList] = useState<Entry[] | null>(null);
  useEffect(() => {
    if (!rd) return;
    let live = true;
    void api<{ entries: Entry[] }>('GET', `/api/rundowns/${rd.id}/history${story ? `?story=${encodeURIComponent(story)}` : ''}`)
      .then((r) => live && setList(r.entries))
      .catch(() => live && setList([]));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rd?.id, story, rev]);
  return (
    <Modal title={title} icon={<HistoryIcon size={16} />} wide onClose={onClose}>
      {list && !list.length ? (
        <Empty icon={HistoryIcon} text={t('No change')} />
      ) : (
        <div className="nr-hist">
          {(list ?? []).map((e) => (
            <div key={e.id} className="nr-hrow">
              <span className="at">{when(e.at)}</span>
              <span className="by">
                <Avatar id={e.by} name={e.by} />
                {e.by}
              </span>
              {!story && <span className="slug">{e.slug || stories.find((x) => x.id === e.story)?.slug}</span>}
              <span className="what">{says(e)}</span>
            </div>
          ))}
        </div>
      )}
    </Modal>
  );
}
