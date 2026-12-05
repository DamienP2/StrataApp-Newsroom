// Strata Newsroom : la rédaction, derrière le Core (qui dit qui est connecté).
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@strata/ui/styles.css';
import './newsroom.css';
import { ContextMenuHost, DialogHost, Toasts, addTranslations, installEscape, installTooltips } from '@strata/ui';
import { fr } from './fr';
import { App } from './App';

addTranslations('fr', fr);
installTooltips();
installEscape();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
    <Toasts />
    <DialogHost />
    <ContextMenuHost />
  </StrictMode>,
);
