/** The link card whose page the person is working in (`@openartifactsai/editor-kit/card-in-use` has the rules). */

import { create } from 'zustand';

export const useCardInUse = create<{ card: { id: string; done(): void } | null }>()(() => ({ card: null }));
