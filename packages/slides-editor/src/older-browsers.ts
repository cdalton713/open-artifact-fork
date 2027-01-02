/** Loaded before every other module of the page, which may call these as soon as it runs. */
import { fillPageMethods } from './lib/missing-methods.ts';

fillPageMethods(globalThis);
