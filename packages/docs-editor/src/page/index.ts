/** The page's own controls: the fonts at the foot of the page, the zoom in its top right card. */
import { fillSlot } from '../app/slots.ts';
import { FontControl } from './FontControl.tsx';
import { ZoomControl } from './ZoomControl.tsx';

fillSlot('foot', 'page-fonts', FontControl, 10);
fillSlot('pageBar', 'zoom', ZoomControl, 95);
