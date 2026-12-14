import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import App from './App';
import { I18nProvider } from './i18n';
import { LanguageNotice } from './components/LanguageSwitcher';
import '@fontsource-variable/inter';
import '@fontsource/literata/400.css';
import '@fontsource/literata/500.css';
// The chat's look before the app's own, so a class of Spine's on a chat part wins over the package's (chat-kit's README).
import '@omn-edge/chat-kit/style.css';
import '@omn-edge/scan-kit/style.css';
import './index.css';
import { lockPageZoomOnTouch } from './page-zoom';
import { forgetOldCarried } from './demo-carry';
import { SpineChat } from './components/spine-chat';

lockPageZoomOnTouch();
// Files a visitor kept from the demo are held a day at most, whether or not they ever sign in (demo-carry.ts).
void forgetOldCarried();

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <I18nProvider>
      <LanguageNotice />
      <BrowserRouter>
        <SpineChat>
          <App />
        </SpineChat>
      </BrowserRouter>
    </I18nProvider>
  </React.StrictMode>,
);
