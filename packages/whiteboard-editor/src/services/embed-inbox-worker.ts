import { joinInbox } from '../lib/embed-inbox.ts';

addEventListener('message', (event: MessageEvent<unknown>) => {
  const [frame, board] = event.ports;
  if (event.data === 'connect' && frame && board) joinInbox(frame, board);
}, { once: true });
postMessage('ready');
