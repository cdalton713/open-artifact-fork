/** Registers spaces around Latin text under More, below the spelling check. */
import { fillSlot } from '../app/slots.ts';
import { SpacingMenuItem } from './SpacingItem.tsx';

fillSlot('more', 'spacing', SpacingMenuItem, 94);
