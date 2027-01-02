import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { normalizeChartSpec } from '@openartifactsai/slides-core';
import { buildChartXml } from '../src/services/export/chart-pptx.ts';

describe('numbers of an exported chart', () => {
  const months = ['Jan', 'Feb'];
  const formats = (xml: string): string[] => [...xml.matchAll(/<c:formatCode>([^<]*)<\/c:formatCode>/g)].map((match) => match[1]!);

  it('keep the format each series is shown in, the axis format and the slide language', () => {
    const chart = normalizeChartSpec({
      kind: 'column',
      categories: months,
      format: '#,##0.0"%"',
      series: [{ name: 'Margin', values: [12, 7.5] }, { name: 'Sales', values: [1200, 900], labelsFormat: '"$"#,##0' }],
    });
    const xml = buildChartXml(chart, 'rId1', 'de-DE');
    assert.deepEqual(formats(xml), ['#,##0.0&quot;%&quot;', '&quot;$&quot;#,##0']);
    assert.match(xml, /<c:valAx>.*<c:numFmt formatCode="#,##0\.0&quot;%&quot;" sourceLinked="0"\/>.*<\/c:valAx>/s);
    assert.match(xml, /<c:lang val="de-DE"\/>/);
  });

  it('are grouped by thousands where all are whole, else plain, when the chart has no format', () => {
    const written = (values: number[]): string[] =>
      formats(buildChartXml(normalizeChartSpec({ kind: 'column', categories: months, series: [{ name: 'a', values }] }), 'rId1'));
    assert.deepEqual(written([1, 2]), ['#,##0']);
    assert.deepEqual(written([1, 2.5]), ['General']);
  });
});
