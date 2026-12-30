/** The services the daemon can send to, one per entry of the protocol's `SEND_PROVIDERS`. */
import type { SendProvider } from '../provider.ts';
import { feishu } from './feishu.ts';
import { google } from './google.ts';
import { micropub } from './micropub.ts';
import { wechat } from './wechat.ts';

export const sendProviders: readonly SendProvider[] = [wechat, feishu, google, micropub];
