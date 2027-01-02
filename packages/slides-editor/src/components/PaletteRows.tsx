/** The deck's colors by the role each was read as. Changing one changes it on every slide. */

import { useEffect, type ReactNode } from 'react';
import { uiFormat } from '../i18n/locale.ts';
import { useHeldStep } from '../services/held-step.ts';
import type { PaletteSlot } from '../services/theme/analysis.ts';
import { endPaletteEdit, endPress, recolorSlot, startPress } from '../services/theme/palette-edit.ts';
import { ROLE_LABELS } from '../services/theme/system.ts';
import { ColorField, useColorGroups } from './properties/ColorField.tsx';
import { Row } from './properties/kit.tsx';

/** A slot's role, numbered from the second of its kind. */
function slotName({ id, role }: PaletteSlot): string {
  return `${ROLE_LABELS[role]}${/-\d+$/.test(id) ? ` ${id.split('-').at(-1)}` : ''}`;
}

/** Props of {@link PaletteRows}. */
export interface PaletteRowsProps {
  slots: readonly PaletteSlot[];
  disabled: boolean;
  /** A drag or a held key began on a color or in its picker, and ended. */
  onPress: (down: boolean) => void;
}

export function PaletteRows({ slots, disabled, onPress }: PaletteRowsProps): ReactNode {
  const groups = useColorGroups();
  useEffect(() => endPaletteEdit, []);

  const held = useHeldStep(
    () => {
      startPress();
      onPress(true);
    },
    () => {
      endPress();
      onPress(false);
    },
  );

  return (
    <div {...held}>
      {slots.map((slot) => {
        const name = slotName(slot);
        return (
          <Row key={slot.id} label={name}>
            <ColorField
              aria-label={name}
              value={slot.value}
              groups={groups}
              opaque
              disabled={disabled}
              title={slot.count === 1 ? uiFormat`${name}: 1 use` : uiFormat`${name}: ${slot.count} uses`}
              onCommit={(value) => {
                if (value) recolorSlot(slot.id, value);
              }}
            />
          </Row>
        );
      })}
    </div>
  );
}
