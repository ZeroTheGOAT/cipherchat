import '@astryxdesign/core/reset.css';
import '@astryxdesign/core/astryx.css';
import './styles.css';

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { Theme } from '@astryxdesign/core/theme';
import { themes, defaultThemeSlug } from './astryx-themes.ts';
import { App } from './App.tsx';
import { controller } from './lib/controller.ts';
import { bootAppTheme, getAppTheme, subscribeAppTheme } from './lib/appTheme.ts';
import { useSyncExternalStore } from 'react';

bootAppTheme();

void controller.bootstrap();

function Root() {
  const settings = useSyncExternalStore(subscribeAppTheme, getAppTheme, getAppTheme);
  return (
    <Theme theme={themes[defaultThemeSlug]} mode={settings.mode}>
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </Theme>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Root />
  </StrictMode>,
);
