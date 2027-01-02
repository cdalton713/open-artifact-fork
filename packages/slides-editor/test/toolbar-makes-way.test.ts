import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { toolbarMakesWay, useView, type PanelTab } from '../src/state/view.ts';

const TABS: PanelTab[] = ['properties', 'theme', 'animate', 'layers'];
const wide = { compact: false, propertiesPeek: false, showProperties: true };
const compact = { compact: true, propertiesPeek: true, showProperties: true };

describe('the selection’s toolbar beside the properties panel', () => {
  it('makes way for the Properties tab alone beside the slide', () => {
    assert.deepEqual(TABS.filter((panelTab) => toolbarMakesWay({ ...wide, panelTab })), ['properties']);
  });

  it('stays for the Layers tab alone where the panel lies over the slide', () => {
    assert.deepEqual(TABS.filter((panelTab) => toolbarMakesWay({ ...compact, panelTab })), ['properties', 'theme', 'animate']);
  });

  it('stays while the panel is closed', () => {
    for (const panelTab of TABS) {
      assert.equal(toolbarMakesWay({ ...wide, showProperties: false, panelTab }), false);
      assert.equal(toolbarMakesWay({ ...compact, propertiesPeek: false, panelTab }), false);
    }
  });

  it('follows the tab the panel is on', () => {
    useView.setState(wide);
    assert.equal(toolbarMakesWay(useView.getState()), true);
    useView.getState().setPanelTab('layers');
    assert.equal(toolbarMakesWay(useView.getState()), false);
  });
});
