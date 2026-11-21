import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import App from './App';
import { I18nProvider } from './i18n';
import { LanguageNotice } from './components/LanguageSwitcher';
import '@fontsource-variable/inter';
import '@fontsource/literata/400.css';
import '@fontsource/literata/500.css';
import './index.css';
import { lockPageZoomInInstalledApp } from './page-zoom';

lockPageZoomInInstalledApp();

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <I18nProvider>
      <LanguageNotice />
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </I18nProvider>
  </React.StrictMode>,
);
