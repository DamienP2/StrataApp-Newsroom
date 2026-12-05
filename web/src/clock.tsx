// L'heure du serveur dans la barre du haut : son nom et son heure à l'image près, dans son fuseau ;
// le dessin est celui de la bibliothèque commune.
import { useEffect, useState } from 'react';
import { ServerClock as Clock, t } from '@strata/ui';
import { serverNow, serverTz, watchServerTime } from './servertime';

export function ServerClock({ name }: { name: string }) {
  const [tz, setTz] = useState(serverTz());
  useEffect(() => watchServerTime(() => setTz(serverTz())), []);
  return <Clock name={name} now={serverNow} tz={tz} title={t('Server time')} />;
}
