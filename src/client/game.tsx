import '@fontsource-variable/fraunces';
import '@fontsource-variable/figtree';
import './styles.css';

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './ui/App';
import { Hud } from './ui/Hud';

const root = document.getElementById('root');
if (root) {
  createRoot(root).render(
    <StrictMode>
      <App mode="expanded" hud={Hud} />
    </StrictMode>
  );
}
