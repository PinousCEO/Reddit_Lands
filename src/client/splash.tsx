import '@fontsource-variable/fraunces';
import '@fontsource-variable/figtree';
import './styles.css';

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './ui/App';

const root = document.getElementById('root');
if (root) {
  createRoot(root).render(
    <StrictMode>
      <App mode="inline" />
    </StrictMode>
  );
}
