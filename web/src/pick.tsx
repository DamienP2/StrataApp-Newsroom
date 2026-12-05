// Choisir des personnes dans l'annuaire : une seule (présentateur) ou plusieurs (affectés,
// rédacteurs en chef).
import { X } from 'lucide-react';
import { Dropdown, t, type DropOption } from '@strata/ui';
import { ROLES, useDirectory, type Role } from './directory';

/** Les noms d'une liste écrite « A, B ». */
export const names = (v?: string) =>
  (v ?? '')
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean);

/** Ceux de l'annuaire, ceux du rôle voulu d'abord (groupés par rôle), sans `except`. */
function options(prefer: Role, except: string[]): DropOption[] {
  const people = useDirectory.getState().people.filter((p) => !except.includes(p.name));
  const order = [prefer, ...ROLES.map((r) => r.id).filter((r) => r !== prefer)];
  return order.flatMap((role) =>
    people
      .filter((p) => p.role === role)
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((p) => ({ value: p.name, label: p.name, group: t(ROLES.find((r) => r.id === role)!.label), note: p.title || undefined })),
  );
}

/** Une personne de l'annuaire. */
export function PersonPick({ value, prefer, onChange, disabled, placeholder, className }: { value: string; prefer: Role; onChange: (v: string) => void; disabled?: boolean; placeholder?: string; className?: string }) {
  useDirectory((x) => x.people);
  const list = options(prefer, []);
  const opts: DropOption[] = [{ value: '', label: '—' }, ...(value && !list.some((o) => o.value === value) ? [{ value, label: value }] : []), ...list];
  return <Dropdown value={value} placeholder={placeholder} options={opts} onChange={onChange} disabled={disabled} className={className} />;
}

/** Plusieurs personnes de l'annuaire, en pastilles. */
export function PeoplePick({ list, prefer, onChange, disabled, add = 'Add' }: { list: string[]; prefer: Role; onChange: (v: string[]) => void; disabled?: boolean; add?: string }) {
  useDirectory((x) => x.people);
  const rest = options(prefer, list);
  return (
    <div className="nr-chips">
      {list.map((p) => (
        <span key={p} className="c">
          {p}
          {!disabled && (
            <button type="button" title={t('Remove')} onClick={() => onChange(list.filter((x) => x !== p))}>
              <X size={13} />
            </button>
          )}
        </span>
      ))}
      {!disabled && rest.length > 0 && <Dropdown value="" placeholder={`+ ${t(add)}`} options={rest} onChange={(v) => v && onChange([...list, v])} className="nr-addpres" />}
    </div>
  );
}
