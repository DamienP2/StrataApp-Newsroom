// L'annuaire : présentateurs, journalistes, invités, équipe ; leur fonction sert aux synthés.
import { useEffect, useState } from 'react';
import { BookUser, Pencil, Plus, Search, Trash2 } from 'lucide-react';
import { Dropdown, Empty, Modal, Segmented, confirmDialog, openContextMenu, t, toast, type MenuEntry } from '@strata/ui';
import { api } from './api';
import { ROLES, useDirectory, watchDirectory, type Contact, type Role } from './directory';
import { can } from './live';
import { Avatar } from './parts';

const ROLE_ONE: Record<Role, string> = { presenter: 'Presenter', journalist: 'Journalist', guest: 'Guest', crew: 'Crew member' };

function ContactDialog({ edit, onClose }: { edit?: Contact; onClose: () => void }) {
  const [name, setName] = useState(edit?.name ?? '');
  const [role, setRole] = useState<Role>(edit?.role ?? 'guest');
  const [title, setTitle] = useState(edit?.title ?? '');
  const [phone, setPhone] = useState(edit?.phone ?? '');
  const [email, setEmail] = useState(edit?.email ?? '');
  const [notes, setNotes] = useState(edit?.notes ?? '');
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    if (!name.trim() || busy) return;
    setBusy(true);
    const body = { name: name.trim(), role, title, phone, email: email.trim(), notes };
    try {
      await (edit ? api('PUT', `/api/people/${edit.id}`, body) : api('POST', '/api/people', body));
      onClose();
    } catch (e) {
      toast(String((e as Error).message), 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title={edit ? edit.name : t('New person')}
      icon={<BookUser size={16} />}
      wide
      onClose={onClose}
      onSubmit={submit}
      footer={
        <>
          <button type="button" className="st-btn" onClick={onClose}>
            {t('Cancel')}
          </button>
          <button type="submit" className="st-btn primary" disabled={!name.trim() || busy}>
            {edit ? t('Save') : t('Create')}
          </button>
        </>
      }
    >
      <div className="nr-form">
        <label>
          {t('Name')}
          <input autoFocus value={name} placeholder="Claire Martin" onChange={(x) => setName(x.target.value)} />
        </label>
        <label>
          {t('Role')}
          <Dropdown value={role} options={ROLES.map((r) => ({ value: r.id, label: t(ROLE_ONE[r.id]) }))} onChange={(v) => setRole(v as Role)} />
        </label>
        <label>
          {t('Title')}
          <input value={title} placeholder={t('Minister of the Economy')} onChange={(x) => setTitle(x.target.value)} />
        </label>
        <label>
          {t('Phone')}
          <input value={phone} onChange={(x) => setPhone(x.target.value)} />
        </label>
        <label>
          {t('E-mail')}
          <input type="email" value={email} onChange={(x) => setEmail(x.target.value)} />
        </label>
        <label className="top">
          {t('Notes')}
          <textarea rows={4} value={notes} onChange={(x) => setNotes(x.target.value)} />
        </label>
      </div>
    </Modal>
  );
}

export function PeopleView() {
  const people = useDirectory((s) => s.people);
  const [q, setQ] = useState('');
  const [role, setRole] = useState<'' | Role>('');
  const [dialog, setDialog] = useState<{ edit?: Contact } | null>(null);
  const edit = can('newsroom.people');
  const mayDelete = can('newsroom.people.delete');
  useEffect(watchDirectory, []);
  const needle = q.trim().toLowerCase();
  const list = people.filter((p) => (!role || p.role === role) && (!needle || `${p.name} ${p.title}`.toLowerCase().includes(needle)));
  const menu = (e: React.MouseEvent, p: Contact) => {
    if (!edit && !mayDelete) return;
    e.preventDefault();
    const items: MenuEntry[] = [];
    if (edit) items.push({ label: t('Edit'), icon: <Pencil size={14} />, onClick: () => setDialog({ edit: p }) });
    if (edit && mayDelete) items.push('sep');
    if (mayDelete)
      items.push({
        label: t('Delete'),
        icon: <Trash2 size={14} />,
        danger: true,
        onClick: async () => {
          if (await confirmDialog({ title: t('Delete {name}?', { name: p.name }), confirm: t('Delete'), danger: true })) await api('DELETE', `/api/people/${p.id}`).catch(() => {});
        },
      });
    openContextMenu(e, items);
  };
  return (
    <div className="nr-page">
      <div className="nr-page-head">
        <div className="nr-search">
          <Search size={14} />
          <input value={q} placeholder={t('Search')} onChange={(e) => setQ(e.target.value)} />
        </div>
        <Segmented value={role} options={[{ value: '', label: t('All') }, ...ROLES.map((r) => ({ value: r.id, label: t(r.label) }))]} onChange={(v) => setRole(v as '' | Role)} />
        <span className="st-spacer" />
        {edit && (
          <button type="button" className="st-btn small" onClick={() => setDialog({})}>
            <Plus size={14} /> {t('Person')}
          </button>
        )}
      </div>
      {list.length ? (
        <div className="nr-people">
          {list.map((p) => (
            <div key={p.id} className="nr-person" onContextMenu={(e) => menu(e, p)} onDoubleClick={() => edit && setDialog({ edit: p })}>
              <Avatar id={p.name} name={p.name} size={30} />
              <div>
                <b>{p.name}</b>
                <small>{p.title}</small>
              </div>
              <span className="role">{t(ROLE_ONE[p.role])}</span>
              <span className="phone">{p.phone}</span>
            </div>
          ))}
        </div>
      ) : (
        <Empty icon={BookUser} text={t('Nobody')} />
      )}
      {dialog && <ContactDialog edit={dialog.edit} onClose={() => setDialog(null)} />}
    </div>
  );
}
