import { provideListCopies, provideTimeout } from './browser-methods.ts';

provideListCopies(Array.prototype);
provideTimeout(AbortSignal);
