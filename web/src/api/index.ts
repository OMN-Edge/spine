/**
 * What the screens ask the server and the cores, as one object (`api.documents.get(id)`), with the shapes it answers with. The calls are kept by subject
 * beside this file; every import of `../api` reads this one.
 */
import { accountApi } from './account';
import { billingApi } from './billing';
import { adminApi } from './admin';
import { chatApi } from './chat';
import { shareApi } from './share';
import { recordsApi } from './records';
import { practiceApi } from './practices';
import { appsApi } from './apps';

export * from './types';
export type * from './practices';
export type * from './apps';
export { APP_SCOPES, APP_METRICS } from './apps';
export { ApiError, path } from './http';
export { demoLanguageOf } from './records';

export const api = {
  ...accountApi,
  ...billingApi,
  ...adminApi,
  ...chatApi,
  ...shareApi,
  ...recordsApi,
  ...practiceApi,
  ...appsApi,
};
